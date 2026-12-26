// Bluetooth (Settings › Bluetooth) — both ways:
//   • the Pi plays to Bluetooth speakers / headphones: one the Pi is connected to is a sound card like any other
//     ("Bluetooth: JBL Flip 5" in Settings › Sound output, for the music or for pre-listen);
//   • phones play through the Pi: while a phone plays, the player pauses (its sound card is let go and the phone
//     plays on it); when the phone goes away the music carries on. The pages show it like a scheduled song.
//
// The sound goes through BlueALSA (bluez-alsa, added by the installer): a speaker is the ALSA device
// "bluealsa:DEV=<address>,PROFILE=a2dp"; a phone arrives as a BlueALSA stream that bluealsa-aplay plays on the
// player's card. A new phone can pair only during the 3 minutes after "Add a phone"; the bk-bt-agent service
// accepts it without a code. Turning Bluetooth on the first time needs the root helper (Raspberry Pi OS keeps it
// blocked).
//
// More than one adapter (the Pi's own + a USB dongle, e.g. TP-Link UB400): each pairs its own phones and
// speakers, and bluetoothctl's "default" one is whichever BlueZ lists first — so the player talks to BlueZ over
// D-Bus (busctl) with the chosen adapter's own path. One adapter is used (Settings › Bluetooth › Adapter; the
// Pi's own unless another is chosen); the other is kept off, so phones don't see two Pis. The chosen dongle
// unplugged: the Pi's own meanwhile, and back when it is plugged in again. Only a search needs bluetoothctl (it
// lasts only as long as the program that asked for it), on the chosen adapter ("select").
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const VISIBLE_SECS = 180;                       // "Add a phone": how long new phones can find and pair with the Pi
const RECONNECT_MS = 60000;                     // the chosen Bluetooth speaker is not connected: try again this often
const AD = 'org.bluez.Adapter1', DV = 'org.bluez.Device1';
const btId = (mac) => `alsa/bluealsa:DEV=${mac},PROFILE=a2dp`;
const macOfId = (id) => ((/bluealsa:DEV=([0-9A-F:]{17})/i.exec(String(id || '')) || [])[1] || '').toUpperCase();
// /org/bluealsa/hci0/dev_AA_BB_CC_DD_EE_FF/a2dpsrc/sink → AA:BB:CC:DD:EE:FF
const macOfPath = (p) => ((/\/dev_([0-9A-F]{2}(?:_[0-9A-F]{2}){5})(?:\/|$)/i.exec(String(p || '')) || [])[1] || '').replace(/_/g, ':').toUpperCase();
const devPath = (adapterPath, mac) => `${adapterPath}/dev_${mac.replace(/:/g, '_')}`;
const plain = (s) => String(s || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x01|\x02|\r/g, '');
const VENDORS = { '0a12': 'CSR', '0bda': 'Realtek', '8087': 'Intel', '0a5c': 'Broadcom', '2357': 'TP-Link', '0b05': 'ASUS', '13d3': 'IMC', '04ca': 'Lite-On' };

// BlueZ's objects (busctl --json=short … GetManagedObjects) → { adapters, devices }
function parseObjects(json) {
  let all = {};
  try { const j = typeof json === 'string' ? JSON.parse(json) : json; all = (j && j.data && j.data[0]) || {}; } catch { return { adapters: [], devices: [] }; }
  const v = (props, k, d) => (props && props[k] && props[k].data !== undefined ? props[k].data : d);
  const adapters = [], devices = [];
  for (const [p, ifs] of Object.entries(all)) {
    const a = ifs[AD], d = ifs[DV];
    if (a) adapters.push({ path: p, hci: p.split('/').pop(), mac: String(v(a, 'Address', '')).toUpperCase(), alias: v(a, 'Alias', ''), powered: !!v(a, 'Powered', false),
      blocked: /blocked/.test(v(a, 'PowerState', '')), discoverable: !!v(a, 'Discoverable', false), pairable: !!v(a, 'Pairable', false) });
    if (d) {
      const mac = String(v(d, 'Address', '')).toUpperCase();
      devices.push({ path: p, adapter: v(d, 'Adapter', ''), mac, name: v(d, 'Alias', '') || v(d, 'Name', '') || mac, icon: v(d, 'Icon', ''),
        paired: !!v(d, 'Paired', false), trusted: !!v(d, 'Trusted', false), connected: !!v(d, 'Connected', false), uuids: (v(d, 'UUIDs', []) || []).map(u => String(u).toLowerCase()) });
    }
  }
  adapters.sort((a, b) => a.hci.localeCompare(b.hci, undefined, { numeric: true }));
  return { adapters, devices };
}
// a speaker / headphones (it takes sound: "Audio Sink"), or a phone / computer (it sends sound: "Audio Source")
function kindOf(d) {
  const has = (u) => (d.uuids || []).some(x => String(x.uuid || x).startsWith(u));
  const icon = String(d.icon || '');
  if (/^phone|^computer/.test(icon)) return 'phone';
  if (has('0000110b') || /^audio-(card|headphones|headset|speaker)/.test(icon)) return 'speaker';
  if (has('0000110a')) return 'phone';
  return 'other';
}
// a search's output: `[NEW] Device AA:.. Name` → [{ mac, name }]
function parseDevices(text) {
  const out = [];
  for (const line of plain(text).split('\n')) {
    const m = /Device\s+([0-9A-F]{2}(?::[0-9A-F]{2}){5})\s+(.*)$/i.exec(line);
    if (m && !out.some(d => d.mac === m[1].toUpperCase())) out.push({ mac: m[1].toUpperCase(), name: m[2].trim() });
  }
  return out;
}
// the sound codec a connection uses (bluealsa-cli info): "Selected codec: aptX-HD:…" (or "Codec: SBC") → 'aptX HD'
const CODEC_NAMES = { 'aptx-hd': 'aptX HD', aptx: 'aptX', ldac: 'LDAC', sbc: 'SBC', aac: 'AAC', faststream: 'FastStream', opus: 'Opus', mp3: 'MP3' };
function codecOf(info) {
  const m = /^\s*(?:Selected codec|Codec):\s*([A-Za-z0-9-]+)/mi.exec(plain(info));
  return m ? CODEC_NAMES[m[1].toLowerCase()] || m[1] : '';
}
// bluealsa-cli status → the codecs that are on: { source: ['SBC', 'aptX', …] (Pi → speaker), sink: [...] (phone → Pi) }
function codecsOf(status) {
  const t = plain(status), list = (k) => ((new RegExp(`A2DP-${k}\\s*:\\s*(.*)$`, 'mi').exec(t) || [])[1] || '').trim().split(/[\s,]+/).filter(Boolean).map(c => CODEC_NAMES[c.toLowerCase()] || c);
  return { source: list('source'), sink: list('sink') };
}
// a name made from the device's address (nothing better was heard): not shown in the search
const noName = (d) => !d.name || /^([0-9A-F]{2}[-:]){5}[0-9A-F]{2}$/i.test(d.name);
// an adapter on USB (a dongle) or the Pi's own (on its serial line), from the kernel's list
function adapterKind(hci, sysDir = '/sys/class/bluetooth') {
  try {
    const dev = fs.realpathSync(path.join(sysDir, hci, 'device'));
    if (!/[\\/]usb\d*[\\/]/.test(dev)) return { usb: false, label: 'The Pi’s own Bluetooth' };
    const up = path.dirname(dev), read = (f) => { try { return fs.readFileSync(path.join(up, f), 'utf8').trim(); } catch { return ''; } };
    const product = read('product'), vendor = VENDORS[read('idVendor').toLowerCase()] || read('manufacturer');
    return { usb: true, label: `USB Bluetooth adapter${product ? ` — ${product}` : vendor ? ` (${vendor})` : ''}` };
  } catch { return { usb: false, label: hci === 'hci0' ? 'The Pi’s own Bluetooth' : `Bluetooth adapter ${hci}` }; }
}

function runCmd(cmd, args, { timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', p;
    try { p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, timeout);
    p.stdout.on('data', (d) => { if (out.length < 2000000) out += d; });
    p.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.code === 'ENOENT' ? 'not installed' : e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code === null ? -1 : code, out, err }); });
  });
}
// a search: bluetoothctl kept open for `secs` on the chosen adapter
function scanSession(mac, secs) {
  return new Promise((resolve) => {
    let out = '', p;
    try { p = spawn('bluetoothctl', [], { stdio: ['pipe', 'pipe', 'ignore'] }); } catch { return resolve(''); }
    p.stdout.on('data', (d) => { if (out.length < 500000) out += d; });
    p.on('error', () => resolve(out));
    const say = (s) => { try { p.stdin.write(s + '\n'); } catch {} };
    say(`select ${mac}`); say('scan on');
    const t1 = setTimeout(() => { say('scan off'); say('quit'); }, secs * 1000);
    const t2 = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, secs * 1000 + 4000);
    p.on('close', () => { clearTimeout(t1); clearTimeout(t2); resolve(out); });
  });
}

class Bluetooth extends EventEmitter {
  // opts: cfg, log, player, linux, hostname, run (tests: (cmd, args, opts) → { code, out, err }), helper (root:
  //       (args) → { code, err }), spawnAplay, scanner ((mac, secs) → output), sysDir, pollMs (tests)
  constructor(opts) {
    super();
    this.cfg = opts.cfg; this.player = opts.player || null;
    this.log = opts.log || (() => {});
    this.linux = opts.linux !== undefined ? opts.linux : process.platform === 'linux';
    this.hostname = opts.hostname || 'pi';
    this.run = opts.run || runCmd;
    this.helper = opts.helper || (async () => ({ code: 1, err: 'no helper' }));
    this.spawnAplay = opts.spawnAplay || ((args) => spawn('bluealsa-aplay', args, { stdio: ['ignore', 'ignore', 'pipe'] }));
    this.scanner = opts.scanner || scanSession;
    this.sysDir = opts.sysDir || '/sys/class/bluetooth';
    this.pollMs = opts.pollMs || 3000;
    this.lookMs = opts.lookMs || 30000;       // Bluetooth was not there at the start: looked for again this often
    this.lookedAt = 0;
    this.names = new Map();         // address → name
    this.speakers = [];             // connected speakers the Pi can play to: [{ id, label, mac }]
    this.speakerSig = '[]';
    this.active = null;             // a phone playing through the Pi: { mac, name, path }
    this.aplay = null;
    this.refused = new Set();       // phones turned away (phones off) — once each while they stay connected
    this.visibleUntil = 0; this.visibleTimer = null; this.pairedBefore = null;
    this.lastTry = new Map();       // speaker address → when the Pi last tried to connect to it
    this.trying = new Set();
    this.version = 1;
    this.objs = { adapters: [], devices: [] };
    this.adapter = null;            // the adapter in use: { path, hci, mac, … }
    this.codecs = { source: [], sink: [] };   // the codecs that are on (BlueALSA)
    this.pcmCodec = new Map();      // a connection (BlueALSA path) → the codec it uses
    this.state = { available: null, why: '' };
    this.timer = null; this.polling = false;
    this.pcmPaths = []; this.pcmFailed = false;     // the last answer of "what is connected", and whether the last look failed
  }
  // after: when the phone is done — resume (the interrupted song) · next (the next song in the queue) · stop
  opts() { return { on: false, receiver: true, name: '', adapter: '', after: 'resume', ...this.cfg.get('bt', {}) }; }
  defaultName() { return `BK Audio Player (${this.hostname})`; }
  bump() { this.version++; this.emit('change'); }

  // ---------- BlueZ over D-Bus ----------
  async objects() {
    const r = await this.run('busctl', ['--json=short', 'call', 'org.bluez', '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects'], { timeout: 6000 });
    if (r.code === -1 && /not installed/.test(r.err)) { this.objs = { adapters: [], devices: [], missing: 'busctl' }; return this.objs; }
    this.objs = r.code === 0 ? parseObjects(r.out) : { adapters: [], devices: [], failed: plain(r.err).trim() };
    for (const d of this.objs.devices) if (d.name) this.names.set(d.mac, d.name);
    return this.objs;
  }
  async setProp(objPath, iface, name, sig, value) {
    const r = await this.run('busctl', ['set-property', 'org.bluez', objPath, iface, name, sig, String(value)], { timeout: 8000 });
    return { ok: r.code === 0, error: plain(r.err).replace(/^.*?:\s*/, '').trim() };
  }
  async call(objPath, iface, method, args = [], secs = 25) {
    const r = await this.run('busctl', [`--timeout=${secs}s`, 'call', 'org.bluez', objPath, iface, method, ...args], { timeout: (secs + 5) * 1000 });
    return { ok: r.code === 0, error: plain(r.err).replace(/^Call failed:\s*/i, '').trim() };
  }
  // the adapter to use: the one chosen in Settings (when plugged in), else the Pi's own, else the first
  pick(objs = this.objs) {
    const list = objs.adapters;
    if (!list.length) return null;
    const want = String(this.opts().adapter || '').toUpperCase();
    return list.find(a => a.mac === want) || list.find(a => !adapterKind(a.hci, this.sysDir).usb) || list[0];
  }
  adapterDevices() { return this.adapter ? this.objs.devices.filter(d => d.adapter === this.adapter.path) : []; }

  // ---------- start / stop ----------
  async start() {
    await this.check();
    this.lookedAt = Date.now();
    if (this.state.available && this.opts().on) await this.powerOn().catch((e) => this.log(`bluetooth: ${e.message}`));
    else if (this.state.available && !this.opts().on) for (const a of this.objs.adapters) if (a.powered) await this.setProp(a.path, AD, 'Powered', 'b', false);
    this.timer = setInterval(() => this.poll().catch(() => {}), this.pollMs);
    this.timer.unref?.();
    this.poll().catch(() => {});
  }
  async stop() {
    clearInterval(this.timer); clearTimeout(this.visibleTimer);
    await this.stopAplay();
  }
  // is Bluetooth sound possible here: the Pi has Bluetooth, and BlueALSA is installed and running
  async check() {
    if (!this.linux) { this.state = { available: false, why: 'Bluetooth is set on the Raspberry Pi' }; return this.state; }
    const o = await this.objects();
    if (o.missing) { this.state = { available: false, why: 'Bluetooth is not installed — run the installer again' }; return this.state; }
    if (o.failed && !o.adapters.length) { this.state = { available: false, why: 'Bluetooth is not running — restart the Pi, or run the installer again' }; return this.state; }
    if (!o.adapters.length) { this.state = { available: false, why: 'This Pi has no Bluetooth (or it is turned off in the Pi’s settings)' }; return this.state; }
    const ba = await this.run('bluealsa-cli', ['status'], { timeout: 5000 });
    if (ba.code === -1 && /not installed/.test(ba.err)) { this.state = { available: false, why: 'Bluetooth sound (BlueALSA) is not installed — run the installer again' }; return this.state; }
    if (ba.code === 0) this.codecs = codecsOf(ba.out);
    // (a change of adapter — a dongle plugged in or out — is taken up by poll(), which also switches them on / off)
    if (!this.adapter || !o.adapters.some(x => x.path === this.adapter.path)) this.adapter = this.pick(o);
    else this.adapter = o.adapters.find(x => x.path === this.adapter.path);
    this.state = { available: true, why: ba.code === 0 ? '' : 'The Bluetooth sound service is not running — restart the Pi, or run the installer again' };
    return this.state;
  }
  // the chosen adapter on (unblocked the first time), named, not visible to new phones; any other one off
  async powerOn() {
    let o = await this.objects();
    const a = this.pick(o);
    if (!a) throw new Error('This Pi has no Bluetooth');
    this.adapter = a;
    if (!a.powered) {
      let r = await this.setProp(a.path, AD, 'Powered', 'b', true);
      if (!r.ok && (a.blocked || /block|rfkill/i.test(r.error))) {
        const h = await this.helper(['bt-unblock', a.hci]);
        if (h.code !== 0) throw new Error(String(h.err || '').replace(/^bk-helper: /, '').trim() || 'Bluetooth could not be unblocked');
      }
      for (let i = 0; i < 4 && !r.ok; i++) { await new Promise(res => setTimeout(res, i ? 1000 : 300)); r = await this.setProp(a.path, AD, 'Powered', 'b', true); }
      if (!r.ok) throw new Error('Bluetooth could not be turned on');
    }
    const name = this.opts().name || this.defaultName();
    if (a.alias !== name) await this.setProp(a.path, AD, 'Alias', 's', name);
    // new phones can't pair (or even see the Pi) until "Add a phone"
    if (!this.visibleUntil) { await this.setProp(a.path, AD, 'Discoverable', 'b', false); await this.setProp(a.path, AD, 'Pairable', 'b', false); }
    for (const x of o.adapters) if (x.path !== a.path && x.powered) await this.setProp(x.path, AD, 'Powered', 'b', false);
    o = await this.objects();
    this.adapter = o.adapters.find(x => x.path === a.path) || a;
    this.log(`bluetooth: on as “${name}” (${adapterKind(a.hci, this.sysDir).label}, ${a.hci})`);
  }

  // ---------- the regular look: the adapter, speakers that can be played to, a phone that plays to the Pi ----------
  async poll() {
    if (this.polling || !this.opts().on) return;
    this.polling = true;
    try {
      // not there when the player started (the Pi's Bluetooth was not ready yet after power-on, or a dongle is plugged in
      // later): looked for again every half minute, not only when Settings › Bluetooth is opened
      if (!this.state.available) {
        if (Date.now() - this.lookedAt < this.lookMs) return;
        this.lookedAt = Date.now();
        await this.check();
        if (!this.state.available) return;
        await this.powerOn().catch((e) => this.log(`bluetooth: ${e.message}`));
        this.bump();
      }
      const o = await this.objects();
      // a dongle plugged in or out: the chosen adapter (or the Pi's own meanwhile)
      const a = this.pick(o);
      const switched = a && (!this.adapter || a.path !== this.adapter.path);
      if (a && (switched || (!a.powered && Date.now() - (this.powerTry || 0) > 60000))) {    // (off by itself: on again, at most once a minute)
        this.powerTry = Date.now();
        const was = this.adapter;
        if (was && a.path !== was.path) {
          if (this.active) await this.endPhone('gone');
          this.hide();
          const msg = o.adapters.some(x => x.path === was.path) ? `Bluetooth now uses ${adapterKind(a.hci, this.sysDir).label}` : `The Bluetooth adapter in use was unplugged — ${adapterKind(a.hci, this.sysDir).label} meanwhile`;
          this.log(`bluetooth: ${msg}`); this.player?.toast(msg);
        }
        await this.powerOn().catch((e) => this.log(`bluetooth: ${e.message}`));
        this.bump();
      }
      const r = await this.run('bluealsa-cli', ['list-pcms'], { timeout: 4000 });
      let paths = r.code === 0 ? plain(r.out).split('\n').map(s => s.trim()).filter(p => p.startsWith('/org/bluealsa/')) : [];
      // one look that failed (the Pi was busy, BlueALSA was just restarting) does not mean every speaker and phone went
      // away: the last answer stays once; the second failed look in a row counts
      if (r.code !== 0 && !this.pcmFailed) paths = this.pcmPaths;
      this.pcmFailed = r.code !== 0;
      if (r.code === 0) this.pcmPaths = paths;
      // the Pi sends sound to these (speakers, headphones) …
      const spk = [...new Set(paths.filter(p => /\/a2dpsrc\/sink$/.test(p)).map(macOfPath).filter(Boolean))];
      // … and these send sound to the Pi (phones)
      const phones = paths.filter(p => /\/a2dpsnk\/source$/.test(p)).map(p => ({ mac: macOfPath(p), path: p })).filter(p => p.mac);
      // the codec of each new connection (asked once; it is chosen when the connection starts)
      for (const k of [...this.pcmCodec.keys()]) if (!paths.includes(k)) this.pcmCodec.delete(k);
      for (const p of paths.filter(x => /\/a2dp(src\/sink|snk\/source)$/.test(x) && !this.pcmCodec.has(x))) {
        const c = codecOf((await this.run('bluealsa-cli', ['info', p], { timeout: 4000 })).out);
        this.pcmCodec.set(p, c);
        if (c) this.log(`bluetooth: “${this.nameOf(macOfPath(p))}” — ${c}`);
      }
      const list = spk.map(mac => ({ id: btId(mac), label: `Bluetooth: ${this.names.get(mac) || mac}`, mac }));
      const sig = JSON.stringify(list);
      if (sig !== this.speakerSig) { this.speakerSig = sig; this.speakers = list; this.bump(); this.emit('speakers'); }
      const csig = JSON.stringify([...this.pcmCodec]);
      if (csig !== this.codecSig) { this.codecSig = csig; this.bump(); }
      await this.phoneStep(phones);
      this.reconnectStep(spk);
      if (this.visibleUntil) await this.trustNew();
    } finally { this.polling = false; }
  }
  nameOf(mac) { return this.names.get(mac) || mac; }
  // a phone: playing → the player pauses and the phone plays on its card; gone → the music goes on
  async phoneStep(phones) {
    const o = this.opts();
    for (const m of [...this.refused]) if (!phones.some(p => p.mac === m)) this.refused.delete(m);
    if (this.active && !phones.some(p => p.mac === this.active.mac)) { await this.endPhone('gone'); return; }
    if (!o.receiver) {
      for (const p of phones) {
        if (this.refused.has(p.mac)) continue;
        this.refused.add(p.mac);
        this.log(`bluetooth: “${this.nameOf(p.mac)}” tried to play through the Pi — phones are turned off`);
        this.player?.toast(`“${this.nameOf(p.mac)}” tried to play through the Pi — phones are turned off in Settings › Bluetooth`, true);
        await this.disconnectDev(p.mac);
      }
      return;
    }
    if (this.active) return;
    for (const p of phones) {
      const info = await this.run('bluealsa-cli', ['info', p.path], { timeout: 4000 });
      if (/^\s*Running:\s*(true|yes)\s*$/mi.test(plain(info.out))) { await this.beginPhone(p); return; }
    }
  }
  async beginPhone(p) {
    const name = this.nameOf(p.mac);
    this.active = { ...p, name };
    this.log(`bluetooth: “${name}” plays through the Pi`);
    if (this.player) await this.player.phoneStart({ mac: p.mac, name, after: this.opts().after });
    if (this.active && this.active.mac === p.mac) this.startAplay();
    this.bump();
  }
  // the phone's sound on the player's own card (the player has let go of it); the phone's volume buttons work
  startAplay() {
    const a = this.active; if (!a) return;
    const pcm = this.player ? this.player.phonePcm() : 'default';
    let p;
    try { p = this.spawnAplay(['--loglevel=warning', '--volume=software', '--pcm=' + pcm, a.mac]); } catch (e) { this.log(`bluetooth: bluealsa-aplay: ${e.message}`); return; }
    this.aplay = p;
    p.stderr?.setEncoding?.('utf8');
    p.stderr?.on?.('data', (d) => { for (const l of String(d).split('\n')) if (l.trim()) this.log(`bluetooth: aplay: ${l.trim()}`); });
    p.on('error', (e) => this.log(`bluetooth: bluealsa-aplay: ${e.message}`));
    p.on('exit', () => {
      if (this.aplay !== p) return;
      this.aplay = null;
      // stopped by itself while the phone still plays: once more, a moment later
      if (this.active && this.active.mac === a.mac) setTimeout(() => { if (this.active && this.active.mac === a.mac && !this.aplay) this.startAplay(); }, 2000).unref?.();
    });
  }
  stopAplay() {
    const p = this.aplay; this.aplay = null;
    if (!p || (p.exitCode !== null && p.exitCode !== undefined)) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} resolve(); }, 2000);
      p.once('exit', () => { clearTimeout(t); resolve(); });
      try { p.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
    });
  }
  // the phone went away (or "Back to the player"): its sound stops, the music goes on
  async endPhone(why) {
    const a = this.active; if (!a) return;
    this.active = null;
    await this.stopAplay();
    this.log(`bluetooth: “${a.name}” ${why === 'gone' ? 'went away' : 'was disconnected'} — back to the player`);
    if (this.player) this.player.phoneEnd(why);
    this.bump();
  }
  // "Back to the player" (also Play on the player while a phone plays): the phone is disconnected
  async back(fromPlayer = false) {
    const a = this.active;
    if (!a) return { ok: false, error: 'No phone is playing through the Pi' };
    if (fromPlayer) { this.active = null; await this.stopAplay(); this.bump(); }
    else await this.endPhone('back');
    this.disconnectDev(a.mac).catch(() => {});
    return { ok: true, msg: `Back to the player — “${a.name}” was disconnected` };
  }
  // a device on any adapter (a phone may be connected through the other one)
  devOf(mac) { return this.objs.devices.find(d => d.mac === mac && this.adapter && d.adapter === this.adapter.path) || this.objs.devices.find(d => d.mac === mac) || null; }
  async disconnectDev(mac) {
    const d = this.devOf(mac);
    return this.call(d ? d.path : devPath(this.adapter ? this.adapter.path : '/org/bluez/hci0', mac), DV, 'Disconnect', [], 10);
  }
  // the speaker chosen for the music or pre-listen is not connected: ask it now and then (a speaker switched on later)
  reconnectStep(connected) {
    if (!this.player || !this.adapter) return;
    const S = this.player.S;
    const want = [...new Set([macOfId(S.outputDeviceId), S.cueOn ? macOfId(S.cueDeviceId) : ''].filter(Boolean))];
    const now = Date.now();
    for (const mac of want) {
      if (connected.includes(mac) || this.trying.has(mac) || now - (this.lastTry.get(mac) || 0) < RECONNECT_MS) continue;
      if (!this.adapterDevices().some(d => d.mac === mac && d.paired)) continue;      // paired on another adapter: add it again
      this.lastTry.set(mac, now); this.trying.add(mac);
      this.call(devPath(this.adapter.path, mac), DV, 'Connect', [], 20).then((r) => {
        if (r.ok) this.log(`bluetooth: connected to “${this.nameOf(mac)}”`);
      }).catch(() => {}).finally(() => this.trying.delete(mac));
    }
  }

  // the codec a device's sound connection uses now ('' when it has none)
  codecFor(mac) { for (const [p, c] of this.pcmCodec) if (c && macOfPath(p) === mac) return c; return ''; }

  // ---------- Settings › Bluetooth ----------
  brief() { return { on: !!this.opts().on, phone: this.active ? { name: this.active.name } : null, visible: this.visibleLeft(), v: this.version }; }
  visibleLeft() { return this.visibleUntil ? Math.max(0, Math.round((this.visibleUntil - Date.now()) / 1000)) : 0; }
  async info() {
    const st = await this.check();
    const o = this.opts();
    const a = this.adapter;
    const adapters = this.objs.adapters.map(x => ({ mac: x.mac, hci: x.hci, label: adapterKind(x.hci, this.sysDir).label, usb: adapterKind(x.hci, this.sysDir).usb, inUse: !!(a && a.path === x.path) }));
    const wanted = String(o.adapter || '').toUpperCase();
    const base = { ok: true, available: !!st.available, why: st.why, on: !!o.on, powered: !!(a && a.powered), receiver: o.receiver !== false, after: o.after,
      name: o.name || this.defaultName(), defaultName: this.defaultName(), visible: this.visibleLeft(),
      phone: this.active ? { mac: this.active.mac, name: this.active.name, codec: this.codecFor(this.active.mac) } : null, devices: [], adapters,
      codecs: this.codecs,                 // the codecs that are on: { source (Pi → speaker), sink (phone → Pi) }
      // the chosen dongle is not plugged in: the Pi's own meanwhile
      adapterMissing: !!(wanted && !this.objs.adapters.some(x => x.mac === wanted)) };
    if (!st.available || !a) return base;
    for (const d of this.adapterDevices()) {
      if (!d.paired) continue;
      base.devices.push({ mac: d.mac, name: d.name, kind: kindOf(d), connected: d.connected, trusted: d.trusted, codec: d.connected ? this.codecFor(d.mac) : '',
        playable: this.speakers.some(s => s.mac === d.mac), id: btId(d.mac), playing: !!(this.active && this.active.mac === d.mac) });
    }
    base.devices.sort((x, y) => (x.kind === y.kind ? x.name.localeCompare(y.name) : x.kind === 'speaker' ? -1 : y.kind === 'speaker' ? 1 : x.kind === 'phone' ? -1 : 1));
    return base;
  }
  async set(x = {}) {
    const o = this.opts(), was = { ...o };
    if (x.receiver !== undefined) o.receiver = !!x.receiver;
    if (x.name !== undefined) {
      const n = String(x.name || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      o.name = n === this.defaultName() ? '' : n;
    }
    if (x.adapter !== undefined) {
      const m = String(x.adapter || '').toUpperCase();
      if (m && !MAC_RE.test(m)) return { ok: false, error: 'unknown adapter' };
      o.adapter = m;
    }
    if (x.after !== undefined) {
      if (!['resume', 'next', 'stop'].includes(x.after)) return { ok: false, error: 'unknown setting' };
      o.after = x.after;
    }
    if (x.on !== undefined) o.on = !!x.on;
    this.cfg.set({ bt: o });
    let msg = '';
    if (o.after !== was.after) {
      this.player?.setPhoneAfter(o.after);          // (a phone playing now: its end follows the new choice)
      this.bump();
      return { ok: true, msg: { resume: 'When the phone is done: back to the interrupted song', next: 'When the phone is done: the next song in the queue', stop: 'When the phone is done: the player stays stopped' }[o.after] };
    }
    if (o.on && !was.on) {
      await this.check();
      if (!this.state.available) { this.cfg.set({ bt: { ...o, on: false } }); return { ok: false, error: this.state.why }; }
      try { await this.powerOn(); } catch (e) { this.cfg.set({ bt: { ...o, on: false } }); return { ok: false, error: e.message }; }
      msg = `Bluetooth on — phones and speakers see the Pi as “${o.name || this.defaultName()}”`;
    } else if (!o.on && was.on) {
      if (this.active) await this.back();
      this.hide();
      for (const a of (await this.objects()).adapters) if (a.powered) await this.setProp(a.path, AD, 'Powered', 'b', false);
      this.speakers = []; this.speakerSig = '[]'; this.emit('speakers');
      msg = 'Bluetooth off';
    } else if (o.adapter !== was.adapter) {
      if (o.on) {
        if (this.active) await this.back();
        this.hide();
        await this.objects();
        try { await this.powerOn(); } catch (e) { return { ok: false, error: e.message }; }
      }
      const label = this.adapter ? adapterKind(this.adapter.hci, this.sysDir).label : 'that adapter';
      msg = `Bluetooth now uses ${label} — add speakers and phones again on it`;
    } else if (o.name !== was.name && o.on && this.adapter) {
      await this.setProp(this.adapter.path, AD, 'Alias', 's', o.name || this.defaultName());
      msg = `Phones and speakers see the Pi as “${o.name || this.defaultName()}”`;
    } else if (o.receiver !== was.receiver) {
      if (!o.receiver && this.active) await this.back();
      msg = o.receiver ? 'Phones can play through the Pi (the player pauses meanwhile)' : 'Phones can’t play through the Pi';
    }
    this.bump();
    return { ok: true, msg };
  }
  async need() {
    if (this.state.available === null) await this.check();
    if (!this.state.available) return this.state.why || 'Bluetooth is not available';
    if (!this.opts().on) return 'Turn Bluetooth on first';
    if (!this.adapter) return 'This Pi has no Bluetooth';
    return '';
  }
  // look for speakers and headphones nearby (they must be in pairing mode)
  async scan(secs = 10) {
    const no = await this.need(); if (no) return { ok: false, error: no };
    const out = await this.scanner(this.adapter.mac, secs);
    const seen = parseDevices(plain(out).split('\n').filter(l => /\[(NEW|CHG)\]/.test(l)).join('\n'));
    const o = await this.objects();
    const here = o.devices.filter(d => d.adapter === this.adapter.path);
    const found = [];
    for (const d of [...seen.map(s => here.find(h => h.mac === s.mac) || { ...s, uuids: [] }), ...here.filter(h => !seen.some(s => s.mac === h.mac))]) {
      if (d.paired || found.some(f => f.mac === d.mac) || noName(d)) continue;
      found.push({ mac: d.mac, name: d.name, kind: kindOf(d) });
    }
    found.sort((a, b) => (a.kind === 'speaker') === (b.kind === 'speaker') ? a.name.localeCompare(b.name) : a.kind === 'speaker' ? -1 : 1);
    return { ok: true, found };
  }
  checkMac(mac) { const m = String(mac || '').toUpperCase(); return MAC_RE.test(m) ? m : ''; }
  // a speaker / headphones: pair, trust (it may connect by itself later), connect
  async pair({ mac }) {
    const no = await this.need(); if (no) return { ok: false, error: no };
    const m = this.checkMac(mac); if (!m) return { ok: false, error: 'unknown device' };
    // not heard for a while: look for it again first
    if (!(await this.objects()).devices.some(d => d.mac === m && d.adapter === this.adapter.path)) { await this.scanner(this.adapter.mac, 8); await this.objects(); }
    if (!this.objs.devices.some(d => d.mac === m && d.adapter === this.adapter.path)) return { ok: false, error: 'It was not found — is it switched on and in pairing mode (its Bluetooth light flashing)?' };
    const p = devPath(this.adapter.path, m);
    const r = await this.call(p, DV, 'Pair', [], 40);
    if (!r.ok && !/Already Exists/i.test(r.error)) {
      return { ok: false, error: /Authentication|Rejected|Canceled/i.test(r.error) ? 'It refused to pair — put it in pairing mode again and try once more'
        : /does not exist|Unknown object|not available/i.test(r.error) ? 'It was not found — is it switched on and in pairing mode?'
        : 'Could not pair — is it switched on, close by, and in pairing mode?' };
    }
    await this.setProp(p, DV, 'Trusted', 'b', true);
    const c = await this.call(p, DV, 'Connect', [], 20);
    await this.objects();
    this.bump();
    const name = this.nameOf(m);
    return { ok: true, msg: c.ok ? `Added “${name}” — choose it in Settings › Sound output` : `Added “${name}” — switch it on to connect` };
  }
  async connect({ mac }) {
    const no = await this.need(); if (no) return { ok: false, error: no };
    const m = this.checkMac(mac); if (!m) return { ok: false, error: 'unknown device' };
    const r = await this.call(devPath(this.adapter.path, m), DV, 'Connect', [], 20);
    this.bump();
    return r.ok ? { ok: true, msg: `Connected to “${this.nameOf(m)}”` } : { ok: false, error: `Could not connect to “${this.nameOf(m)}” — is it switched on and close by?` };
  }
  async disconnect({ mac }) {
    const m = this.checkMac(mac); if (!m) return { ok: false, error: 'unknown device' };
    if (this.active && this.active.mac === m) return this.back();
    await this.disconnectDev(m);
    this.bump();
    return { ok: true, msg: `Disconnected “${this.nameOf(m)}”` };
  }
  async forget({ mac }) {
    const m = this.checkMac(mac); if (!m) return { ok: false, error: 'unknown device' };
    if (!this.adapter) return { ok: false, error: 'Turn Bluetooth on first' };
    if (this.active && this.active.mac === m) await this.back();
    const name = this.nameOf(m);
    const r = await this.call(this.adapter.path, AD, 'RemoveDevice', ['o', devPath(this.adapter.path, m)], 10);
    this.names.delete(m);
    await this.objects();
    this.bump();
    return r.ok ? { ok: true, msg: `Removed “${name}”` } : { ok: false, error: `Could not remove “${name}”` };
  }
  // "Add a phone": the Pi can be found and paired with for 3 minutes (the bk-bt-agent service accepts the phone
  // without a code); phones paired meanwhile are trusted, so they connect again later by themselves
  async visible() {
    const no = await this.need(); if (no) return { ok: false, error: no };
    const a = this.adapter.path;
    this.pairedBefore = new Set((await this.objects()).devices.filter(d => d.adapter === a && d.paired).map(d => d.mac));
    await this.setProp(a, AD, 'Pairable', 'b', true);
    await this.setProp(a, AD, 'DiscoverableTimeout', 'u', VISIBLE_SECS);
    const r = await this.setProp(a, AD, 'Discoverable', 'b', true);
    if (!r.ok) return { ok: false, error: 'The Pi could not be made visible to phones' };
    this.visibleUntil = Date.now() + VISIBLE_SECS * 1000;
    clearTimeout(this.visibleTimer);
    this.visibleTimer = setTimeout(() => this.hide(), VISIBLE_SECS * 1000);
    this.visibleTimer.unref?.();
    this.bump();
    const name = this.opts().name || this.defaultName();
    return { ok: true, msg: `For 3 minutes: on the phone open Bluetooth and choose “${name}”` };
  }
  hide() {
    if (!this.visibleUntil) return;
    this.visibleUntil = 0; clearTimeout(this.visibleTimer);
    const a = this.adapter && this.adapter.path;
    if (a) this.setProp(a, AD, 'Discoverable', 'b', false).then(() => this.setProp(a, AD, 'Pairable', 'b', false)).catch(() => {});
    this.trustNew().catch(() => {});
    this.bump();
  }
  async trustNew() {
    if (!this.pairedBefore || !this.adapter) return;
    const now = (await this.objects()).devices.filter(d => d.adapter === this.adapter.path && d.paired);
    for (const d of now) {
      if (this.pairedBefore.has(d.mac)) continue;
      this.pairedBefore.add(d.mac);
      if (!d.trusted) await this.setProp(d.path, DV, 'Trusted', 'b', true);
      this.log(`bluetooth: “${d.name}” paired`);
      this.player?.toast(`“${d.name}” paired — it can play through the Pi now`);
      this.bump();
    }
    if (!this.visibleUntil) this.pairedBefore = null;
  }
}

module.exports = { Bluetooth, parseObjects, parseDevices, kindOf, adapterKind, codecOf, codecsOf, btId, macOfId, macOfPath, devPath };
