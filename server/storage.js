// Where the songs are: the Pi's own music folder, pendrives (mounted by themselves at /media/bk/<label>) and
// NAS shares (SMB = Windows / Synology / QNAP shares, or NFS), mounted at /mnt/bk-nas/<name>.
// Mounting needs system rights: that is done by the small helper script (deploy/bk-helper, run with sudo,
// allowed only for this player). The NAS password goes to the helper on stdin and is kept by it in a file
// only the system can read — it is never stored here and never sent back to a page.
const { EventEmitter } = require('events');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { withTimeout } = require('./util');

const HOST_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9-]{1,63})*$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const SMB_SHARE_RE = /^[^\\/\x00-\x1f"'`$;|&<>*?]{1,80}(?:\/[^\\\x00-\x1f"'`$;|&<>*?]{1,200})?$/;
const NFS_EXPORT_RE = /^\/[^\x00-\x1f"'`$;|&<>*?\\]{0,250}$/;
const USER_RE = /^[\w.@-]{1,64}$/;

function slug(s) { return String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'nas'; }

class Storage extends EventEmitter {
  // opts: cfg, musicDir, mediaRoot, nasRoot, helper (path), run (tests: fake helper), youtube (pending info)
  constructor(opts) {
    super();
    this.cfg = opts.cfg;
    this.musicDir = opts.musicDir;
    this.linux = opts.linux !== undefined ? opts.linux : process.platform === 'linux';
    this.mediaRoot = opts.mediaRoot || process.env.BKP_MEDIA_DIR || '/media/bk';
    this.nasRoot = opts.nasRoot || process.env.BKP_NAS_DIR || '/mnt/bk-nas';
    this.helper = opts.helper || process.env.BKP_HELPER || '/usr/lib/bk-video-player/bk-helper';
    if (opts.run) this.runHelper = opts.run;
    this.youtube = opts.youtube || null;
    this.version = 0; this.sig = ''; this.timer = null;
    this.status = new Map();     // nas id → { connected, error }
  }
  start() {
    fs.mkdirSync(this.musicDir, { recursive: true });
    this.poll();
    this.timer = setInterval(() => this.poll(), 10000);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); }
  bump() { this.version++; this.emit('change', this.version); }
  nas() { return this.cfg.get('nas', []); }
  isRemote(p) { const r = path.resolve(p); return r === this.nasRoot || r.startsWith(this.nasRoot + path.sep); }
  remoteRoots() { return [this.nasRoot]; }
  // a folder on a NAS share: is the share really connected? (when it is not, its mount-point folder is an
  // empty folder on the Pi's own card, and nothing may be saved there)
  async mountedFor(p) {
    if (!this.linux || !this.isRemote(p)) return true;
    const name = path.relative(this.nasRoot, path.resolve(p)).split(path.sep)[0];
    if (!name) return false;
    const dir = path.join(this.nasRoot, name);
    await withTimeout(fsp.readdir(dir).catch(() => null), 5000, null);      // wakes the automount
    return (await this.mounts()).some(m => m.dir === dir && m.type !== 'autofs');
  }

  // ---------- what is connected (checked every 10 s; pendrive in / out, NAS on / off) ----------
  async mounts() {
    if (!this.linux) return [];
    try {
      return (await fsp.readFile('/proc/mounts', 'utf8')).split('\n').map(l => l.split(' ')).filter(a => a.length > 3)
        .map(([dev, dir, type]) => ({ dev, dir: dir.replace(/\\040/g, ' '), type }));
    } catch { return []; }
  }
  async drives() {
    const out = [];
    let dirs = [];
    try { dirs = (await fsp.readdir(this.mediaRoot, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => path.join(this.mediaRoot, d.name)); } catch {}
    const m = await this.mounts();
    for (const dir of dirs) {
      const mt = m.find(x => x.dir === dir);
      if (this.linux && !mt) continue;              // an empty folder left behind, not a pendrive
      const st = await withTimeout(fsp.statfs(dir).catch(() => null), 3000, null);
      out.push({ name: path.basename(dir), label: path.basename(dir), path: dir, fs: mt ? mt.type : '', size: st ? st.blocks * st.bsize : 0, free: st ? st.bavail * st.bsize : 0 });
    }
    return out;
  }
  async nasStatus(n) {
    if (!this.linux) return { connected: false, error: 'NAS shares are connected on the Raspberry Pi' };
    // a NAS that hangs: its last look is still waiting — don't start another (each one would hold a file
    // thread until the NAS answers, and file reads everywhere would queue behind them)
    this.looking = this.looking || new Map();
    let look = this.looking.get(n.id);
    if (!look) {
      look = fsp.readdir(n.path).then(() => true, () => false).finally(() => this.looking.delete(n.id));
      look.since = Date.now();
      this.looking.set(n.id, look);
    }
    // hanging for 45 s (its connection broke: the Pi's address changed, the NAS restarted…): the helper lets
    // go of it, and the next look connects again — at most once in 3 minutes
    if (Date.now() - look.since > 45000 && Date.now() - (this.reconnectedAt || 0) > 180000) {
      this.reconnectedAt = Date.now();
      this.runHelper(['nas-reconnect']).then((r) => this.emit('log', `NAS “${n.name}” did not answer for 45 s — reconnecting${r.code === 0 ? '' : ': ' + String(r.err || '').trim()}`));
    }
    const ok = await withTimeout(look, 6000, false);
    const prev = this.status.get(n.id) || {};
    return { connected: ok, error: ok ? '' : prev.error || 'Not reachable — is the NAS switched on?' };
  }
  async poll() {
    const drives = await this.drives();
    const nas = await Promise.all(this.nas().map(async n => ({ id: n.id, ...(await this.nasStatus(n)) })));
    for (const s of nas) this.status.set(s.id, { ...(this.status.get(s.id) || {}), connected: s.connected });
    const sig = JSON.stringify([drives.map(d => d.path), nas.map(s => s.id + s.connected)]);
    if (sig !== this.sig) {
      const first = !this.sig;
      this.sig = sig;
      this.bump();
      if (!first) this.emit('connected');          // something came or went: library + pending moves look again
    }
  }
  async info() {
    const st = await withTimeout(fsp.statfs(this.musicDir).catch(() => null), 3000, null);
    const drives = await this.drives();
    const nas = await Promise.all(this.nas().map(async n => ({
      id: n.id, name: n.name, type: n.type, host: n.host, share: n.share, path: n.path, user: n.user || '', guest: !!n.guest, ...(await this.nasStatus(n)),
    })));
    return { music: { path: this.musicDir, size: st ? st.blocks * st.bsize : 0, free: st ? st.bavail * st.bsize : 0 }, drives, nas, pending: this.youtube ? this.youtube.pendingInfo() : { count: 0, bytes: 0 } };
  }
  async places() {
    const p = [{ name: 'Music on the Pi', path: this.musicDir, kind: 'music' }];
    for (const d of await this.drives()) p.push({ name: d.label, path: d.path, kind: 'usb' });
    for (const n of this.nas()) p.push({ name: n.name, path: n.path, kind: 'nas' });
    return p;
  }
  // folders a page may look into / save into: the music folder, pendrives, NAS shares, library folders
  allowedRoots(extra = []) { return [this.musicDir, this.mediaRoot, this.nasRoot, ...extra].map(p => path.resolve(p)); }

  // ---------- the helper (sudo) ----------
  // ms: how long it may take (adding a NAS: the sign-in, two tries to connect and a first look — up to two minutes)
  runHelper(args, input, ms = 90000) {
    return new Promise((resolve) => {
      if (!this.linux) return resolve({ code: 1, out: '', err: 'This works on the Raspberry Pi only' });
      let p;
      try { p = spawn('sudo', ['-n', this.helper, ...args], { stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch (e) { return resolve({ code: 1, out: '', err: e.message }); }
      let out = '', err = '';
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, ms);
      p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { if (err.length < 4000) err += d; });
      p.on('error', (e) => { clearTimeout(t); resolve({ code: 1, out, err: e.message }); });
      p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
      p.stdin.end(input || '');
    });
  }
  helperError(r, fallback) { return (String(r.err || '').trim().split('\n').filter(Boolean).pop() || fallback).replace(/^bk-helper:\s*/, ''); }

  async eject(p) {
    const d = (await this.drives()).find(x => x.path === path.resolve(String(p)));
    if (!d) return { ok: false, error: 'That pendrive is not connected' };
    const r = await this.runHelper(['usb-eject', d.path]);
    await this.poll();
    return r.code === 0 ? { ok: true, msg: `“${d.label}” can be pulled out now` } : { ok: false, error: this.helperError(r, 'Could not remove it safely — is a song from it still playing?') };
  }

  // ---------- NAS ----------
  check(o) {
    const type = o.type === 'nfs' ? 'nfs' : 'smb';
    const host = String(o.host || '').trim().replace(/^\\\\|^smb:\/\/|^nfs:\/\//i, '').replace(/[\\/].*$/, '');
    let share = String(o.share || '').trim().replace(/\\/g, '/');
    if (type === 'smb') share = share.replace(/^\/+|\/+$/g, '');
    if (!HOST_RE.test(host)) return { error: 'Type the NAS name or its address (for example 192.168.1.20 or DS220)' };
    if (type === 'smb' && !SMB_SHARE_RE.test(share)) return { error: 'Type the share name (for example Music)' };
    if (type === 'nfs' && !NFS_EXPORT_RE.test(share)) return { error: 'Type the NFS export path (for example /volume1/Music)' };
    const guest = !!o.guest || type === 'nfs';
    const user = guest ? '' : String(o.user || '').trim();
    if (!guest && !USER_RE.test(user)) return { error: 'Type the NAS user name (letters, numbers, . _ - @)' };
    const password = guest ? '' : String(o.password || '');
    if (/[\r\n\x00]/.test(password)) return { error: 'The password has a character that can’t be used' };
    return { type, host, share, guest, user, password };
  }
  async nasAdd(o) {
    const c = this.check(o);
    if (c.error) return { ok: false, error: c.error };
    const list = this.nas();
    if (list.some(n => n.host.toLowerCase() === c.host.toLowerCase() && n.share === c.share)) return { ok: false, error: 'That share is already connected' };
    let name = slug(o.name || c.share.split('/').pop() || c.host);
    for (let k = 2; list.some(n => n.name === name); k++) name = slug(o.name || c.share) + '-' + k;
    const id = 'n' + Date.now().toString(36);
    const where = path.join(this.nasRoot, name);
    const r = await this.runHelper(['nas-add', id, c.type, c.host, c.share, where, c.guest ? 'guest' : c.user], c.password + '\n', 150000);
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not connect to the NAS') };
    const entry = { id, name, type: c.type, host: c.host, share: c.share, path: where, user: c.user, guest: c.guest };
    this.cfg.set({ nas: [...list, entry] });
    this.status.set(id, { connected: true, error: '' });
    await this.poll(); this.bump();
    return { ok: true, nas: entry, msg: `Connected to \\\\${c.host}\\${c.share.replace(/\//g, '\\')}` };
  }
  async nasRemove(id) {
    const n = this.nas().find(x => x.id === id);
    if (!n) return { ok: false, error: 'That NAS is not in the list' };
    const r = await this.runHelper(['nas-remove', n.id, n.path]);
    if (r.code !== 0 && this.linux) return { ok: false, error: this.helperError(r, 'Could not disconnect it — is a song from it playing?') };
    this.cfg.set({ nas: this.nas().filter(x => x.id !== id) });
    this.status.delete(id);
    await this.poll(); this.bump();
    return { ok: true, msg: `Disconnected “${n.name}”`, path: n.path };
  }
  async nasRetry(id) {
    const n = this.nas().find(x => x.id === id);
    if (!n) return { ok: false, error: 'That NAS is not in the list' };
    const r = await this.runHelper(['nas-retry', n.id, n.path]);
    const s = await this.nasStatus(n);
    this.status.set(id, { connected: s.connected, error: s.connected ? '' : this.helperError(r, 'Still not reachable') });
    await this.poll(); this.bump();
    return s.connected ? { ok: true, msg: `“${n.name}” is connected` } : { ok: false, error: this.status.get(id).error };
  }
  // NAS boxes and computers that announce file sharing on the network (Synology, QNAP, macOS, Linux…)
  async discover() {
    if (!this.linux) return { ok: true, items: [] };
    const out = await runCmd('avahi-browse', ['-rtp', '_smb._tcp'], 8000);
    const nfs = await runCmd('avahi-browse', ['-rtp', '_nfs._tcp'], 6000);
    const items = new Map();
    for (const [txt, kind] of [[out, 'smb'], [nfs, 'nfs']]) {
      for (const l of txt.split('\n')) {
        const a = l.split(';');
        if (a[0] !== '=' || a[2] !== 'IPv4') continue;
        const name = avahiText(a[3]), host = a[6] || a[7];
        if (!items.has(host)) items.set(host, { host, name, ip: a[7], kind });
      }
    }
    return { ok: true, items: [...items.values()] };
  }
  async shares(o) {
    const host = String(o.host || '').trim().replace(/^\\\\/, '').replace(/[\\/].*$/, '');
    if (!HOST_RE.test(host)) return { ok: false, error: 'Type the NAS name or its address' };
    if (!this.linux) return { ok: false, error: 'This works on the Raspberry Pi only' };
    if (o.type === 'nfs') {
      const t = await runCmd('showmount', ['-e', '--no-headers', host], 10000);
      return { ok: true, items: t.split('\n').map(l => l.trim().split(/\s+/)[0]).filter(x => x && x.startsWith('/')).map(name => ({ name, comment: '' })) };
    }
    const guest = !!o.guest || !o.user;
    if (!guest && !USER_RE.test(String(o.user))) return { ok: false, error: 'Type the NAS user name' };
    const password = String(o.password || '');
    if (/[\r\n\x00]/.test(password)) return { ok: false, error: 'The password has a character that can’t be used' };
    const args = ['-L', '//' + host, '-g', '-t', '10'];
    // the password goes in a sign-in file only this player can read (not on the command line, which others can see)
    let auth = null;
    if (guest) args.push('-N');
    else {
      const dir = fs.mkdtempSync(path.join(process.env.RUNTIME_DIRECTORY || require('os').tmpdir(), 'bk-smb-'));
      auth = path.join(dir, 'auth');
      fs.writeFileSync(auth, `username = ${o.user}\npassword = ${password}\n`, { mode: 0o600 });
      args.push('-A', auth);
    }
    let t;
    try { t = await runCmd('smbclient', args, 15000); }
    finally { if (auth) fs.rmSync(path.dirname(auth), { recursive: true, force: true }); }
    const items = t.split('\n').map(l => l.split('|')).filter(a => a[0] === 'Disk' && a[1] && !/\$$/.test(a[1])).map(a => ({ name: a[1], comment: a[2] || '' }));
    if (items.length) return { ok: true, items };
    if (/LOGON_FAILURE|WRONG_PASSWORD|NO_SUCH_USER/.test(t)) return { ok: false, error: 'The NAS says the user name or password is not right' };
    if (/ACCESS_DENIED/.test(t)) return { ok: false, error: `The NAS accepted the password but does not let "${o.user}" use file sharing (SMB). On a Synology: Control Panel › User & Group › ${o.user} › Edit › Applications › SMB › Allow` };
    if (/ACCOUNT_(DISABLED|LOCKED_OUT|EXPIRED)|PASSWORD_EXPIRED/.test(t)) return { ok: false, error: 'The NAS says this account is disabled, locked or its password has expired' };
    if (/IO_TIMEOUT|HOST_UNREACHABLE|CONNECTION_REFUSED/.test(t)) return { ok: false, error: 'The NAS did not answer — is it switched on, and is the name or address right?' };
    return { ok: false, error: 'No shares found for this user — check the name, user name and password' };
  }
}
// avahi-browse writes special characters as \DDD (decimal bytes of UTF-8): "Srinivas\226\128\153s\032Mac" → "Srinivas’s Mac"
function avahiText(s) {
  const bytes = [];
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    const m = /^\\(\d{3})/.exec(str.slice(i));
    if (m) { bytes.push(+m[1]); i += 3; } else bytes.push(...Buffer.from(str[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}
function runCmd(cmd, args, ms, env) {
  return new Promise((resolve) => {
    let out = '', p;
    try { p = spawn(cmd, args, { env: env || process.env }); } catch { return resolve(''); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, ms);
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('error', () => { clearTimeout(t); resolve(out); });
    p.on('close', () => { clearTimeout(t); resolve(out); });
  });
}

module.exports = { Storage, slug, avahiText, HOST_RE, SMB_SHARE_RE, NFS_EXPORT_RE, USER_RE };
