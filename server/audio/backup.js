// Backup to the NAS (Settings › Backup). The Pi keeps everything on its SD card, and SD cards fail.
//
// Player backup: settings, schedules, playlists, favourites… (config.json + the app's playlists) as one JSON
// file, plus a copy of the Scheduled songs folder and of the TV screen's pictures. Every day at a set time and/or a few minutes after a change;
// the newest N are kept. Restore from the NAS or from a file on this computer.
//
// Full SD card image: the whole Pi as a bootable .img on the NAS (made by the root helper while the music
// plays on); written to a new SD card with Raspberry Pi Imager, the Pi starts as it was. Every week / month;
// the newest N are kept.
//
// On the NAS:  <folder>/<hostname>/settings/bk-backup-YYYY-MM-DD_HHMM.json
//              <folder>/<hostname>/Scheduled/…              (the Scheduled songs)
//              <folder>/<hostname>/TV/…                     (the TV screen's pictures)
//              <folder>/<hostname>/images/<hostname>-YYYY-MM-DD_HHMM.img
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { isInside, withTimeout } = require('./util');

const APP = 'BK Audio Player for Raspberry Pi';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
const hostName = () => os.hostname().replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40) || 'pi';
const DEFAULTS = { folder: '', daily: true, time: '03:00', afterChange: true, keep: 14, imageAuto: 'off', imageDay: 0, imageTime: '03:30', imageKeep: 2 };
// these stay as they are on this Pi when a backup is put back (the NAS connections need their passwords on
// this Pi; the backup settings themselves are what made the restore possible)
const KEEP_ON_RESTORE = ['nas', 'backup', 'backupLast', 'backupImageLast'];

class Backup {
  // opts: cfg, dataDir, musicDir, storage, system, player, log, now (tests), statusFile (tests)
  constructor(opts) {
    Object.assign(this, { cfg: opts.cfg, dataDir: opts.dataDir, musicDir: opts.musicDir, storage: opts.storage, system: opts.system, player: opts.player });
    this.log = opts.log || (() => {});
    this.paths = opts.paths || {};
    this.tvDir = opts.tvDir || path.join(opts.musicDir, 'TV');      // (BK (Pi) Player: the TV's folders are shared, in the video folder)
    this.now = opts.now || (() => new Date());
    this.statusFile = opts.statusFile || '/run/bk-image/status';
    this.busy = null;               // 'backup' while a player backup runs
    this.changeTimer = null; this.timer = null; this.retryAt = 0;
  }
  opts() { return { ...DEFAULTS, ...this.cfg.get('backup', {}) }; }
  folder() {
    const f = this.opts().folder;
    if (f) return f;
    const nas = this.storage.nas()[0];
    return nas ? path.join(nas.path, 'BK-Audio-Player-Backup') : '';
  }
  hostDir(host = hostName()) { const f = this.folder(); return f ? path.join(f, host) : ''; }
  start() { this.timer = setInterval(() => this.tick().catch(() => {}), 60000); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); clearTimeout(this.changeTimer); }

  async reachable(dir) {
    if (!dir) return false;
    return withTimeout((async () => {
      if (this.storage.mountedFor && !(await this.storage.mountedFor(dir))) return false;
      await fsp.mkdir(dir, { recursive: true });
      await fsp.access(dir, fs.constants.W_OK);
      return true;
    })().catch(() => false), 10000, false);
  }

  // ---------- settings (Settings › Backup) ----------
  set(x = {}) {
    const o = this.opts();
    if (x.folder !== undefined) o.folder = String(x.folder || '');
    if (x.daily !== undefined) o.daily = !!x.daily;
    if (x.time !== undefined) { if (!TIME_RE.test(x.time)) return { ok: false, error: 'Choose a time' }; o.time = x.time; }
    if (x.afterChange !== undefined) o.afterChange = !!x.afterChange;
    if (x.keep !== undefined) o.keep = Math.max(1, Math.min(60, Math.round(+x.keep) || 14));
    if (x.imageAuto !== undefined) { if (!['off', 'weekly', 'monthly'].includes(x.imageAuto)) return { ok: false, error: 'unknown setting' }; o.imageAuto = x.imageAuto; }
    if (x.imageDay !== undefined) o.imageDay = Math.max(0, Math.min(6, Math.round(+x.imageDay) || 0));
    if (x.imageTime !== undefined) { if (!TIME_RE.test(x.imageTime)) return { ok: false, error: 'Choose a time' }; o.imageTime = x.imageTime; }
    if (x.imageKeep !== undefined) o.imageKeep = Math.max(1, Math.min(10, Math.round(+x.imageKeep) || 2));
    this.cfg.set({ backup: o });
    return { ok: true };
  }
  async info() {
    const folder = this.folder();
    const image = await this.imageStatus();        // first: a finished image becomes the "last image"
    return {
      ok: true, ...this.opts(), folder, hostDir: this.hostDir(), host: hostName(), nasShares: this.storage.nas().map(n => ({ name: n.name, path: n.path })),
      last: this.cfg.get('backupLast', null), lastImage: this.cfg.get('backupImageLast', null), busy: this.busy,
      image, backups: await this.list(), images: await this.listImages(),
    };
  }
  brief() {   // for the pages' state: what is running
    const s = this.imageNow;
    return this.busy || (s && s.state === 'running') ? { busy: this.busy, image: s && s.state === 'running' ? { pct: s.pct || 0, step: s.step || '' } : null } : null;
  }

  // ---------- player backup ----------
  snapshot() {
    this.player.saveNow?.();
    const config = JSON.parse(JSON.stringify(this.cfg.data));
    const playlists = {};
    const dir = path.join(this.dataDir, 'playlists');
    try { for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) playlists[f] = fs.readFileSync(path.join(dir, f), 'utf8'); } catch {}
    return { app: APP, version: this.player.version, host: hostName(), made: this.now().toISOString(), config, playlists };
  }
  async backupNow(reason = 'by hand') {
    if (this.busy) return { ok: false, error: 'A backup is already running' };
    const dir = this.hostDir();
    if (!dir) return this.done({ ok: false, error: 'Add a NAS first (Settings › Pendrives and NAS), or choose a backup folder' });
    this.busy = 'backup'; this.player.changed();
    try {
      if (!(await this.reachable(path.join(dir, 'settings')))) return this.done({ ok: false, error: 'The NAS is not reachable — is it switched on?' });
      const snap = this.snapshot();
      const name = `bk-backup-${stamp(this.now())}.json`;
      const file = path.join(dir, 'settings', name);
      await fsp.writeFile(file + '.part', JSON.stringify(snap, null, 1));
      await fsp.rename(file + '.part', file);
      const songs = await this.mirror(this.paths.scheduled || path.join(this.musicDir, 'Scheduled'), path.join(dir, 'Scheduled'));
      const pictures = await this.mirror(this.paths.pictures || path.join(this.tvDir, 'Image'), path.join(dir, 'TV'))
        + await this.mirror(this.paths.loops || path.join(this.tvDir, 'Videos', 'Loops'), path.join(dir, 'TV', 'Videos'))
        + await this.mirror(this.paths.slides || path.join(this.tvDir, 'Slideshow'), path.join(dir, 'TV', 'Slideshow'))  //  the slideshow
        + await this.mirror(this.paths.music || path.join(this.tvDir, 'Slideshow', 'Music'), path.join(dir, 'TV', 'Slideshow', 'Music'));   //  and its music)
      await this.prune(path.join(dir, 'settings'), /^bk-backup-.*\.json$/, this.opts().keep);
      this.log(`backup: ${file} (${reason})`);
      const extra = [songs ? `${songs} new scheduled song${songs === 1 ? '' : 's'}` : '', pictures ? `${pictures} new TV picture${pictures === 1 ? '' : 's'}` : ''].filter(Boolean);
      return this.done({ ok: true, file, songs, pictures, msg: `Backed up to the NAS (${[name, ...extra].join(', ')})` });
    } catch (e) {
      return this.done({ ok: false, error: 'The backup failed: ' + e.message });
    } finally { this.busy = null; this.player.changed(); }
  }
  done(r) {
    this.cfg.set({ backupLast: { at: Date.now(), ok: r.ok, file: r.file ? path.basename(r.file) : '', error: r.error || '' } });
    this.retryAt = r.ok ? 0 : Date.now() + 30 * 60000;
    return r;
  }
  // copy new / changed songs (by size) from the Pi to the NAS — nothing is deleted on the NAS
  async mirror(from, to) {
    let n = 0, names = [];
    try { names = (await fsp.readdir(from, { withFileTypes: true })).filter(d => d.isFile() && !d.name.startsWith('.')).map(d => d.name); } catch { return 0; }
    if (!names.length) return 0;
    await fsp.mkdir(to, { recursive: true });
    for (const name of names) {
      const a = path.join(from, name), b = path.join(to, name);
      const sa = await fsp.stat(a); const sb = await fsp.stat(b).catch(() => null);
      if (sb && sb.size === sa.size) continue;
      await fsp.copyFile(a, b + '.part'); await fsp.rename(b + '.part', b); n++;
    }
    return n;
  }
  async prune(dir, re, keep) {
    const files = (await fsp.readdir(dir).catch(() => [])).filter(f => re.test(f)).sort().reverse();
    for (const f of files.slice(keep)) await fsp.unlink(path.join(dir, f)).catch(() => {});
  }
  // backups on the NAS: this Pi's and other Pis' (to set up a new Pi from an old one's)
  async list() {
    const f = this.folder(); if (!f || !(await withTimeout(fsp.access(f).then(() => true, () => false), 6000, false))) return [];
    const out = [];
    for (const host of await fsp.readdir(f).catch(() => [])) {
      const dir = path.join(f, host, 'settings');
      for (const name of await fsp.readdir(dir).catch(() => [])) {
        if (!/^bk-backup-\d{4}-\d\d-\d\d_\d{4}\.json$/.test(name)) continue;
        const st = await fsp.stat(path.join(dir, name)).catch(() => null);
        if (st) out.push({ host, name, size: st.size, at: st.mtimeMs, file: path.join(dir, name) });
      }
    }
    return out.sort((a, b) => b.name.localeCompare(a.name) || a.host.localeCompare(b.host)).slice(0, 100);
  }
  // ---------- restore ----------
  async readBackup(file) {
    const f = path.resolve(String(file || ''));
    if (!this.folder() || !isInside(f, this.folder()) || !/\.json$/.test(f)) return { error: 'Choose a backup from the list' };
    try { return { data: JSON.parse(await fsp.readFile(f, 'utf8')), host: path.basename(path.dirname(path.dirname(f))) }; }
    catch { return { error: 'That backup could not be read' }; }
  }
  // → the new settings; the caller restarts the player
  async restore(data, { host } = {}) {
    if (!data || data.app !== APP || !data.config || typeof data.config !== 'object') return { ok: false, error: 'That is not a BK Audio Player (Pi) backup' };
    const cur = this.cfg.data, next = { ...data.config };
    for (const k of KEEP_ON_RESTORE) { if (cur[k] === undefined) delete next[k]; else next[k] = cur[k]; }
    next.remote = { ...(cur.remote || {}), ...(data.config.remote && data.config.remote.key ? { key: data.config.remote.key } : {}) };
    // the app's playlists
    const pdir = path.join(this.dataDir, 'playlists');
    await fsp.mkdir(pdir, { recursive: true });
    for (const [name, text] of Object.entries(data.playlists || {})) {
      if (/^[^/\\]+\.json$/.test(name) && typeof text === 'string') await fsp.writeFile(path.join(pdir, name), text);
    }
    // the Scheduled songs and the TV pictures, from that Pi's copy on the NAS (only the ones missing here)
    const back = async (sub, field, tvTarget) => {
      let n = 0;
      const src = host && this.folder() ? path.join(this.folder(), host, sub) : '';
      if (!src || !fs.existsSync(src)) return 0;
      const dst = this.paths[field] || (tvTarget ? path.join(this.tvDir, tvTarget) : path.join(this.musicDir, sub));
      await fsp.mkdir(dst, { recursive: true });
      for (const name of await fsp.readdir(src).catch(() => [])) {
        if (name.startsWith('.') || fs.existsSync(path.join(dst, name))) continue;
        await fsp.copyFile(path.join(src, name), path.join(dst, name)).then(() => n++, () => {});
      }
      return n;
    };
    const songs = await back('Scheduled', 'scheduled');
    const pictures = await back('TV', 'pictures', 'Image') + await back(path.join('TV', 'Videos'), 'loops', path.join('Videos', 'Loops'))
      + await back(path.join('TV', 'Slideshow'), 'slides', 'Slideshow')
      + await back(path.join('TV', 'Slideshow', 'Music'), 'music', path.join('Slideshow', 'Music'));
    return { ok: true, next, songs, pictures, key: next.remote.key };
  }

  // ---------- full SD card image (the root helper makes it) ----------
  async imageStatus() {
    let s = null;
    try { s = JSON.parse(await fsp.readFile(this.statusFile, 'utf8')); } catch {}
    this.imageNow = s;
    if (s && (s.state === 'done' || s.state === 'error' || s.state === 'stopped') && s.finished) {
      const last = this.cfg.get('backupImageLast', null);
      if (!last || last.at !== s.finished * 1000) {
        this.cfg.set({ backupImageLast: { at: s.finished * 1000, ok: s.state === 'done', file: s.file || '', size: s.size || 0, error: s.error || (s.state === 'stopped' ? 'stopped' : '') } });
        if (s.state === 'done') this.player.toast(`Full SD card image ready on the NAS: ${s.file}`);
        else this.player.toast(`The SD card image was not made: ${s.error || 'stopped'}`, s.state === 'error');
      }
    }
    return s;
  }
  async listImages() {
    const dir = this.hostDir() && path.join(this.hostDir(), 'images');
    if (!dir) return [];
    const out = [];
    for (const name of await withTimeout(fsp.readdir(dir).catch(() => []), 6000, [])) {
      if (!/\.img$/.test(name)) continue;
      const st = await fsp.stat(path.join(dir, name)).catch(() => null);
      if (st) out.push({ name, size: st.size, at: st.mtimeMs });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }
  async startImage() {
    const s = await this.imageStatus();
    if (s && s.state === 'running') return { ok: false, error: 'An image is already being made' };
    const dir = this.hostDir() && path.join(this.hostDir(), 'images');
    if (!dir) return { ok: false, error: 'Add a NAS first (Settings › Pendrives and NAS), or choose a backup folder' };
    if (!this.storage.isRemote(dir)) return { ok: false, error: 'The SD card image can only be saved on a NAS' };
    if (!(await this.reachable(dir))) return { ok: false, error: 'The NAS is not reachable — is it switched on?' };
    const r = await this.system.runHelper(['image-start', dir, String(this.opts().imageKeep)]);
    if (r.code !== 0) return { ok: false, error: String(r.err || '').trim().replace(/^bk-helper: /, '').split('\n').pop() || 'Could not start the image' };
    this.cfg.set({ backupImageStarted: this.now().getTime() });
    return { ok: true, msg: 'Making a full image of the SD card on the NAS — the music plays on; it takes 10–30 minutes' };
  }
  async stopImage() {
    const r = await this.system.runHelper(['image-stop']);
    return r.code === 0 ? { ok: true, msg: 'Stopping the SD card image…' } : { ok: false, error: String(r.err || '').trim() || 'Could not stop it' };
  }

  // ---------- by themselves ----------
  changed() {   // schedules / settings / playlists changed: a backup a few minutes later
    if (!this.opts().afterChange || !this.folder()) return;
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => this.backupNow('after a change').catch(() => {}), 5 * 60000);
    this.changeTimer.unref?.();
  }
  // the last time `hh:mm` was due (today, or the day before), as a Date
  lastDue(time, now, days = 1) {
    const [h, m] = time.split(':').map(Number);
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
    if (d > now) d.setDate(d.getDate() - days);
    return d;
  }
  async tick() {
    const o = this.opts(), now = this.now();
    if (!this.folder()) return;
    // every day: when the last good backup is older than the time it was last due (a failed one: again
    // half an hour later, e.g. when the NAS was off)
    if (o.daily && !this.busy && Date.now() >= this.retryAt) {
      const due = this.lastDue(o.time, now).getTime();
      const last = this.cfg.get('backupLast', null);
      if (!last || !last.ok || last.at < due) await this.backupNow('every day');
    }
    await this.imageStatus();
    if (o.imageAuto !== 'off' && !(this.imageNow && this.imageNow.state === 'running')) {
      const [h, m] = o.imageTime.split(':').map(Number);
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
      const isDay = o.imageAuto === 'weekly' ? now.getDay() === o.imageDay : now.getDate() === 1;
      const started = this.cfg.get('backupImageStarted', 0);
      if (isDay && now >= today && now - today < 6 * 3600000 && started < today.getTime()) {
        const r = await this.startImage();
        if (!r.ok) { this.log(`image: ${r.error}`); this.cfg.set({ backupImageStarted: now.getTime() }); }
      }
    }
  }
}

module.exports = { Backup, APP, hostName };
