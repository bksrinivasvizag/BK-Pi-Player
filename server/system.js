// "This Pi": version, address, temperature, memory, disk; updates; restart / reboot / shut down.
const os = require('os');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { withTimeout } = require('./util');

// the Pi's networks, the one a phone most likely shares first (same rule as the desktop app)
const VIRTUAL = /zerotier|tailscale|vpn|wireguard|virtual|vmware|vbox|vethernet|hyper-v|wsl|docker|loopback|bluetooth|dante|npcap|^tap|^tun|^utun|bridge|awdl|llw|^veth|^br-/i;
const PHYSICAL = /wi-?fi|wlan|wireless|ethernet|^eth|^en\d|^end\d|^wl|lan/i;
function lanNets() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (!i || i.family !== 'IPv4' || i.internal) continue;
      let score = 0;
      if (PHYSICAL.test(name)) score += 2;
      if (VIRTUAL.test(name)) score -= 3;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) score += 1;
      if (/^169\.254\./.test(i.address)) score -= 5;
      out.push({ name, ip: i.address, score });
    }
  }
  return out.sort((a, b) => b.score - a.score).map(({ score, ...n }) => n);
}
// ---- Settings › Network: a fixed (static) address — checked before it goes to the helper ----
const IP4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const ipNum = (ip) => ip.split('.').reduce((n, o) => n * 256 + +o, 0);
const numIp = (n) => [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.');
const maskOf = (prefix) => (prefix === 0 ? 0 : (2 ** 32 - 2 ** (32 - prefix)));
// → { method, address, prefix, gateway, dns:[…] } or { error }
function checkNet(x = {}) {
  const method = x.method === 'manual' ? 'manual' : x.method === 'auto' ? 'auto' : null;
  if (!method) return { error: 'Choose Automatic or Fixed address' };
  if (method === 'auto') return { method };
  const address = String(x.address || '').trim(), gateway = String(x.gateway || '').trim();
  const prefix = +x.prefix;
  if (!IP4.test(address)) return { error: 'Type the address like 192.168.1.50' };
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) return { error: 'Choose the network size (usually 255.255.255.0 = /24)' };
  const a = ipNum(address), first = +address.split('.')[0];
  if (first === 0 || first === 127 || first >= 224 || /^169\.254\./.test(address)) return { error: `${address} can't be used for the Pi` };
  const mask = maskOf(prefix), net = Math.floor(a / 2 ** (32 - prefix)) * 2 ** (32 - prefix), bcast = net + 2 ** (32 - prefix) - 1;
  if (a === net || a === bcast) return { error: `${address} is the network's own ${a === net ? 'first' : 'last'} address — choose another` };
  if (!IP4.test(gateway)) return { error: 'Type the router (gateway) address, e.g. 192.168.1.1' };
  const g = ipNum(gateway);
  if (g === a) return { error: 'The router address must be different from the Pi\'s address' };
  if (Math.floor(g / 2 ** (32 - prefix)) * 2 ** (32 - prefix) !== net) return { error: `The router ${gateway} is not in the same network as ${address}/${prefix} (${numIp(net)} – ${numIp(bcast)})` };
  let dns = (Array.isArray(x.dns) ? x.dns : String(x.dns || '').split(/[\s,;]+/)).map(s => String(s).trim()).filter(Boolean);
  if (!dns.length) dns = [gateway];
  if (dns.length > 3) return { error: 'Type at most three DNS addresses' };
  const bad = dns.find(d => !IP4.test(d));
  if (bad) return { error: `“${bad}” is not a DNS address (like 8.8.8.8)` };
  return { method, address, prefix, gateway, dns, mask: numIp(mask) };
}
// nmcli -t lines: fields split at ':' (a ':' inside a value is written '\:')
const nmFields = (line) => line.split(/(?<!\\):/).map(s => s.replace(/\\(.)/g, '$1'));
const NET_UNDO_MS = 180000;
// Settings › Network › Phone hotspot: the profile's name (bk-helper) and the address NetworkManager gives the Pi on it
const HOTSPOT_NAME = 'BK Player hotspot', HOTSPOT_ADDR = '10.42.0.1', HOTSPOT_START = ['off', 'on', 'fallback'];
const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;             // a Wi-Fi adapter's hardware address (capitals)
// a clock chip's time before 2025 was never set, or it lost its coin cell (a DS3231 starts again at 2000)
const RTC_SANE = Date.UTC(2025, 0, 1) / 1000;
// Settings › This Pi › Update automatically: the first look comes a few minutes after the player starts (the Pi has just booted: the
// network and the clock need a moment), then every day. A look that fails is tried again after 5, 15 and 60 minutes, then the next day.
const AUTO = { firstMs: 3 * 60000, dayMs: 24 * 3600000, busyMs: 30 * 60000, bootMs: 20 * 60000, nowMs: 5000, retryMs: [5 * 60000, 15 * 60000, 60 * 60000] };

const newer = (a, b) => {   // is version a newer than b ("1.2.10" > "1.2.9")
  const pa = String(a).replace(/^\D+/, '').split('.').map(Number), pb = String(b).replace(/^\D+/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
};

class System {
  // opts: cfg, dataDir, version, port, helper, run (tests), fetch (tests), exit (tests)
  constructor(opts) {
    this.cfg = opts.cfg; this.dataDir = opts.dataDir; this.version = opts.version; this.port = opts.port;
    this.linux = opts.linux !== undefined ? opts.linux : process.platform === 'linux';
    this.helper = opts.helper || process.env.BKP_HELPER || '/usr/lib/bk-video-player/bk-helper';
    this.fetch = opts.fetch || ((...a) => fetch(...a));
    this.exit = opts.exit || ((code) => process.exit(code));
    if (opts.run) this.runHelper = opts.run;
    this.nmcli = opts.nmcli || ((args) => runOut('nmcli', args, 6000));
    this.timedatectl = opts.timedatectl || ((args) => runOut('timedatectl', args, 5000));
    this.iw = opts.iw || ((args) => runOut('iw', args, 4000));            // (the phones on the hotspot)
    this.clockFiles = { synced: '/var/lib/systemd/timesync/clock', battery: '/sys/class/rtc/rtc0/battery_voltage', rtc: '/sys/class/rtc/rtc0', bootId: '/proc/sys/kernel/random/boot_id',
      rtcName: '/sys/class/rtc/rtc0/name', rtcTime: '/sys/class/rtc/rtc0/since_epoch', ...(opts.clockFiles || {}) };
    // the Wi-Fi country (raspi-config keeps it in the kernel command line) and the list of countries
    this.regionFiles = { cmdline: '/boot/firmware/cmdline.txt', iso3166: '/usr/share/zoneinfo/iso3166.tab', zonetab: '/usr/share/zoneinfo/zone.tab', ...(opts.regionFiles || {}) };
    this.ping = opts.ping || ((ip) => runOut('ping', ['-c', '2', '-W', '1', ip], 5000));
    this.update = { checked: 0, latest: '', available: false, notes: '', asset: null, sums: null };
    this.helperGiven = !!opts.run;     // (tests: a stand-in for the helper)
    this.busy = () => false;           // is something playing now (app.js): an update that restarts the player waits for it
    this.dhcpTimer = null;      // the watch for the router's answer after "automatic" (watchAuto) — its own timer, not the update's
    this.uptime = opts.uptime || (() => os.uptime());      // seconds since the Pi was switched on (tests give their own)
    this.beforeExit = null;     // app.js: what is saved before the player restarts itself (restartPlayer)
    this.autoOpts = null; this.autoTimer = null; this.autoAt = 0; this.autoFirst = false; this.autoTries = 0; this.autoRunning = false; this.autoError = ''; this.autoStarted = 0;
    this.mpvVersion = '';
    this.netPending = null;      // { uuid, method, address, at } while a network change can still go back by itself
    this.log = opts.log || (() => {});
    this.onAddress = null;       // the router gave a new address (automatic): the TV screen shows it
  }

  // ---------- Settings › This Pi: the Pi's date and time ----------
  // Everything that happens at a time (schedules, backups) goes by this clock. It is set from internet time
  // (NTP, systemd-timesyncd); the Pi 5's clock chip keeps it while the Pi is off when a battery is fitted.
  async clock() {
    const now = Date.now();
    if (!this.linux) return { ok: true, available: false, now, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '' };
    const kv = (text) => Object.fromEntries(String(text).split('\n').map(l => l.split('=')).filter(a => a.length >= 2).map(([k, ...v]) => [k.trim(), v.join('=').trim()]));
    const show = kv(await this.timedatectl(['show']));
    const sync = kv(await this.timedatectl(['show-timesync']));
    let lastSync = 0, battery = null, rtcName = '', rtcSecs = 0;
    try { lastSync = fs.statSync(this.clockFiles.synced).mtimeMs; } catch {}
    try { battery = Math.round(+fs.readFileSync(this.clockFiles.battery, 'utf8') / 10000) / 100; } catch {}
    // a clock chip on I2C (DS3231, DS1307 …) has its own coin cell and no battery reading: its time tells — one that
    // lost its cell starts again at 2000 (not believed); one that kept the time holds this year's date
    try { rtcName = fs.readFileSync(this.clockFiles.rtcName, 'utf8').trim(); } catch {}
    try { rtcSecs = +fs.readFileSync(this.clockFiles.rtcTime, 'utf8').trim() || 0; } catch {}
    return {
      ok: true, available: true, now, tz: show.Timezone || '',
      ntp: show.NTP === 'yes', synced: show.NTPSynchronized === 'yes',
      server: sync.ServerName || '', serverAddress: sync.ServerAddress || '', lastSync,
      rtc: fs.existsSync(this.clockFiles.rtc), battery: Number.isFinite(battery) ? battery : null,
      rtcName, rtcOk: rtcSecs >= RTC_SANE, rtcTime: rtcSecs ? rtcSecs * 1000 : 0,
      manual: this.setByHand(),
    };
  }
  // the clock was set from a phone / computer since the Pi was switched on (it stays right until it is switched off)
  bootId() { try { return fs.readFileSync(this.clockFiles.bootId, 'utf8').trim(); } catch { return ''; } }
  setByHand() { const s = this.cfg.get('clockSet', null); return !!(s && s.boot && s.boot === this.bootId()); }
  // no internet: the time from the phone or computer the page is open on (a phone's clock is right — it gets the
  // time from the mobile network). ms: that device's time, milliseconds since 1970 — the same in every time zone,
  // so the Pi's own time zone stays as it is. Internet time stays on: it takes over when the internet comes.
  async setTime(ms) {
    if (!this.linux) return { ok: false, error: 'The time is set on the Raspberry Pi' };
    const t = Number(ms);
    if (!Number.isFinite(t) || t < Date.UTC(2024, 0, 1) || t > Date.UTC(2100, 0, 1)) return { ok: false, error: 'The time of this phone / computer is not right — check its clock' };
    const before = await this.clock();
    if (before.synced) return { ok: false, error: 'The Pi already has the right time from the internet' };
    const r = await this.runHelper(['set-time', String(Math.round(t / 1000))]);
    if (r.code !== 0) return { ok: false, error: String(r.err || '').trim().replace(/^bk-helper: /, '').split('\n').pop() || 'Could not set the clock' };
    this.cfg.set({ clockSet: { boot: this.bootId() || 'x', at: Date.now() } });
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return { ...(await this.clock()), ok: true, msg: `The Pi’s clock is set: ${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}` };
  }
  // "Sync now": the time service asks the internet time servers again at once
  async syncTime() {
    if (!this.linux) return { ok: false, error: 'The time is set on the Raspberry Pi' };
    const r = await this.runHelper(['time-sync']);
    if (r.code !== 0) return { ok: false, error: String(r.err || '').trim().replace(/^bk-helper: /, '').split('\n').pop() || 'Could not sync the time' };
    const c = await this.clock();
    const fresh = c.lastSync && Date.now() - c.lastSync < 30000;
    return { ...c, ok: true, msg: c.synced && fresh ? `The Pi's clock was set from internet time${c.server ? ` (${c.server})` : ''}`
      : c.synced ? 'The Pi\'s clock is synchronized with internet time' : 'Asked for internet time, but it is not synchronized yet — is the internet connected?' };
  }

  // ---------- Settings › Network: the Pi's address ----------
  pending() {
    const p = this.netPending;
    if (p && Date.now() - p.at > NET_UNDO_MS + 15000) this.netPending = null;
    return this.netPending ? { method: this.netPending.method, address: this.netPending.address || '', left: Math.max(0, Math.round((this.netPending.at + NET_UNDO_MS - Date.now()) / 1000)) } : null;
  }
  // the cable / Wi-Fi connections that are up: how each gets its address, and the address now
  async netInfo() {
    if (!this.linux) return { ok: true, available: false, conns: [], pending: null, why: 'The network is set on the Raspberry Pi' };
    const out = await this.nmcli(['-t', '-f', 'UUID,TYPE,DEVICE,NAME', 'con', 'show', '--active']);
    if (!out.trim() && !(await this.nmcli(['-v'])).trim()) return { ok: true, available: false, conns: [], pending: null, why: 'This Pi does not use NetworkManager — set a fixed address in the router instead (a DHCP reservation)' };
    const conns = [];
    for (const line of out.split('\n').filter(Boolean)) {
      const [uuid, type, device, name] = nmFields(line);
      if (type !== '802-3-ethernet' && type !== '802-11-wireless') continue;
      // the Pi's own hotspot has its own address (10.42.0.1): not a network to give a fixed address
      if (type === '802-11-wireless' && (await this.nmcli(['-g', '802-11-wireless.mode', 'con', 'show', uuid])).trim() === 'ap') continue;
      const [method = '', addresses = '', gateway = '', dns = ''] = (await this.nmcli(['-g', 'ipv4.method,ipv4.addresses,ipv4.gateway,ipv4.dns', 'con', 'show', uuid])).split('\n');
      const [nowAddr = '', nowGw = '', nowDns = ''] = (await this.nmcli(['-g', 'IP4.ADDRESS,IP4.GATEWAY,IP4.DNS', 'device', 'show', device])).split('\n');
      const first = nowAddr.split('|')[0].trim(), [ip = '', prefix = ''] = first.split('/');
      conns.push({
        uuid, device, name, kind: type === '802-11-wireless' ? 'wifi' : 'cable',
        method: method.trim() === 'manual' ? 'manual' : 'auto',
        saved: { addresses: addresses.trim(), gateway: gateway.trim(), dns: dns.trim() },
        now: { address: ip, prefix: +prefix || 24, gateway: nowGw.trim(), dns: nowDns.split('|').map(s => s.trim()).filter(Boolean) },
      });
    }
    conns.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'cable' ? -1 : 1));
    return { ok: true, available: true, conns, pending: this.pending(), hostname: os.hostname(), port: this.port };
  }
  async netSet(x = {}) {
    if (!this.linux) return { ok: false, error: 'The network is set on the Raspberry Pi' };
    const c = checkNet(x);
    if (c.error) return { ok: false, error: c.error };
    const info = await this.netInfo();
    const conn = info.conns.find(k => k.uuid === x.uuid);
    if (!conn) return { ok: false, error: 'That network connection is not up' };
    if (c.method === 'manual' && c.address !== conn.now.address) {
      // an address another device already uses would cut off both
      const p = await this.ping(c.address);
      if (/\b[1-9]\d* (packets )?received/.test(p) || /bytes from/.test(p)) return { ok: false, error: `Another device already answers at ${c.address} — choose a free address` };
    }
    const args = c.method === 'manual' ? ['net-set', conn.uuid, 'manual', `${c.address}/${c.prefix}`, c.gateway, c.dns.join(',')] : ['net-set', conn.uuid, 'auto'];
    const r = await this.runHelper(args);
    if (r.code !== 0) return { ok: false, error: String(r.err || '').trim().replace(/^bk-helper: /, '').split('\n').pop() || 'The network could not be changed' };
    this.netPending = { uuid: conn.uuid, method: c.method, address: c.method === 'manual' ? c.address : '', at: Date.now() };
    // automatic: the page waits at the address the Pi has now (routers often give the same one back)
    const goTo = `http://${c.method === 'manual' ? c.address : conn.now.address}:${this.port}/`;
    if (c.method === 'auto') this.watchAuto();
    return {
      ok: true, goTo, method: c.method,
      msg: c.method === 'manual' ? `The Pi moves to ${c.address} in a few seconds — this page follows it` : 'The Pi asks the router for an address in a few seconds',
    };
  }
  // automatic (DHCP): the router may give the Pi another address, which the page can't know. Once the router has
  // given one (with its gateway), the Pi keeps the change by itself — the TV screen shows the new address
  // (onAddress); with no answer from the router it goes back to the old settings after 3 minutes as before.
  watchAuto() {
    clearTimeout(this.dhcpTimer);
    const step = async () => {
      const p = this.netPending;
      if (!p || p.method !== 'auto' || Date.now() - p.at > NET_UNDO_MS - 10000) return;
      if (await this.autoKeepCheck().catch(() => false)) return;
      this.dhcpTimer = setTimeout(step, 3000); this.dhcpTimer.unref?.();
    };
    this.dhcpTimer = setTimeout(step, 8000); this.dhcpTimer.unref?.();
  }
  async autoKeepCheck() {
    const p = this.netPending;
    if (!p || p.method !== 'auto') return false;
    const info = await this.netInfo();
    const c = info.conns.find(k => k.uuid === p.uuid);
    if (!c || c.method !== 'auto' || c.saved.addresses || !c.now.address || !c.now.gateway) return false;
    const r = await this.runHelper(['net-keep']);
    if (r.code !== 0) return false;
    this.netPending = null;
    this.log(`network: the router gave the Pi ${c.now.address} — kept (automatic)`);
    if (this.onAddress) { try { this.onAddress(c.now.address); } catch {} }
    return true;
  }
  // the page reached the Pi at its new address: keep the settings (no going back)
  async netKeep({ host } = {}) {
    const p = this.netPending;
    if (!p) return { ok: true, kept: false };
    if (Date.now() - p.at < 6000) return { ok: false, error: 'The change has not happened yet' };
    if (p.method === 'manual' && host !== p.address) return { ok: false, error: `Open the page at ${p.address} to keep the new address` };
    const r = await this.runHelper(['net-keep']);
    if (r.code !== 0) return { ok: false, error: String(r.err || '').trim() || 'Could not keep the settings' };
    this.netPending = null;
    return { ok: true, kept: true, msg: p.method === 'manual' ? `The Pi keeps its fixed address ${p.address}` : 'The Pi gets its address from the router (automatic)' };
  }
  // (another repository only by BKP_UPDATE_REPO in /etc/default/bk-video-player, a file only root writes: the helper
  // reads the same line — a name kept in the player's own settings would let anything that can write them choose it)
  repo() { return process.env.BKP_UPDATE_REPO || 'bksrinivasvizag/BK-Pi-Player-Releases'; }
  // the links for phones and pages: the Pi's network addresses (IP) only — many phones can't open name.local
  urls(key) {
    return lanNets().map(n => `http://${n.ip}:${this.port}/?k=${key}`);
  }
  async info() {
    let temp = null;
    try { temp = Math.round(+(await fsp.readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8')) / 100) / 10; } catch {}
    const disk = await withTimeout(fsp.statfs(this.dataDir).catch(() => null), 3000, null);
    // "mpv v0.40.0 Copyright © 2000-2025 mpv/MPlayer/mplayer2 projects" → "0.40.0"
    if (!this.mpvVersion) { const first = (await runOut(process.env.BKP_MPV || 'mpv', ['--version'], 5000)).split('\n')[0]; this.mpvVersion = (/v?(\d+\.\d+(?:\.\d+)?)/.exec(first) || [])[1] || first.trim(); }
    let model = '';
    try { model = (await fsp.readFile('/proc/device-tree/model', 'utf8')).replace(/\0/g, '').trim(); } catch {}
    return {
      version: this.version, hostname: os.hostname(), model, ips: lanNets().map(n => n.ip), uptime: Math.round(os.uptime()), temp,
      memory: { total: os.totalmem(), free: os.freemem() }, disk: disk ? { size: disk.blocks * disk.bsize, free: disk.bavail * disk.bsize } : null,
      mpv: this.mpvVersion, node: process.version.replace(/^v/, ''), clock: await this.clock(), update: { checked: this.update.checked, latest: this.update.latest, available: this.update.available, notes: this.update.notes,
        auto: this.autoOn(), autoLast: this.cfg.get('updateAutoLast', null) || null, autoError: this.autoError },
    };
  }
  // ---- updates: the newest release of the public downloads repository (tag v1.2.3 or pi-v1.2.3) ----
  async checkUpdate() {
    const res = await this.fetch(`https://api.github.com/repos/${this.repo()}/releases/latest`, { headers: { 'User-Agent': 'bk-pi-player', Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(res.status === 404 ? 'No Pi releases have been published yet' : `GitHub answered ${res.status}`);
    const j = await res.json();
    const latest = String(j.tag_name || '').replace(/^(pi-)?v/i, '');
    const asset = (j.assets || []).find(a => /^(bk-pi-player|bk-video-player-pi)-.*\.tar\.gz$/.test(a.name));      // (the old file name: a release made before the rename)
    const sums = (j.assets || []).find(a => /^SHA256SUMS$/i.test(a.name));
    this.update = { checked: Date.now(), latest, available: !!asset && newer(latest, this.version), notes: String(j.body || '').slice(0, 2000), asset, sums };
    return this.update;
  }
  async installUpdate() {
    if (!this.update.available) await this.checkUpdate();
    const u = this.update;
    if (!u.available) return { ok: true, msg: `Version ${this.version} is the newest` };
    if (!u.sums) throw new Error('The release has no SHA256SUMS file — not installed');
    // The helper (root) fetches the release itself from the downloads address, checks it against the release's own
    // checksum list and installs it. The player only names the version: a file made here is never handed to root.
    const r = await this.runHelper(['update', u.latest]);
    if (r.code !== 0) throw new Error(String(r.err || '').trim().split('\n').pop().replace(/^bk-helper: /, '') || 'Installing the update failed');
    return { ok: true, msg: `Installing version ${u.latest} — the player restarts in a moment` };
  }

  // ---- Settings › This Pi › Update automatically (on by default) ----
  // A few minutes after the player starts (the Pi has just booted) and then every day, the newest release is looked for and,
  // when it is newer, installed — the same checksum-checked install as the button, the old version stays for going back.
  // The first look after the Pi was switched on installs at once; later ones — and the first look of a player that was
  // only restarted on a Pi that has been on for a while — wait while something is playing (this.busy) and try again.
  autoOn() { return this.cfg.get('updateAuto', true) !== false; }
  // → false where there is nothing to install into (a PC, no helper). o: the times above (tests)
  autoStart(o = {}) {
    if (this.autoOpts || !this.linux || !(this.helperGiven || fs.existsSync(this.helper))) return false;
    this.autoOpts = { ...AUTO, ...o };
    this.autoStarted = Date.now(); this.autoFirst = true; this.autoTries = 0;
    if (this.autoOn()) this.autoSchedule(this.autoOpts.firstMs);
    return true;
  }
  autoStop() { clearTimeout(this.autoTimer); this.autoTimer = null; this.autoAt = 0; this.autoOpts = null; }
  autoSchedule(ms) {
    clearTimeout(this.autoTimer);
    this.autoAt = Date.now() + ms;
    this.autoTimer = setTimeout(() => this.autoTick().catch((e) => this.log(`auto-update: ${e.stack || e}`)), ms);
    this.autoTimer.unref?.();
  }
  // the switch: on → look now (and install when nothing is playing); off → nothing happens by itself any more
  autoSet(on) {
    this.cfg.set({ updateAuto: !!on }); this.cfg.saveNow?.();
    if (!this.autoOpts) return;
    clearTimeout(this.autoTimer); this.autoTimer = null; this.autoAt = 0; this.autoError = '';
    if (on) { this.autoFirst = false; this.autoTries = 0; this.autoSchedule(this.autoOpts.nowMs); }
  }
  async autoTick() {
    clearTimeout(this.autoTimer); this.autoTimer = null;
    const o = this.autoOpts;
    if (!o || !this.autoOn() || this.autoRunning) return;
    this.autoRunning = true;
    let wait = o.dayMs, installing = false;
    const within = async (p, ms) => { const r = await withTimeout(p, ms, AUTO); if (r === AUTO) throw new Error('timed out'); return r; };
    try {
      const u = await within(this.checkUpdate(), 60000);
      const first = this.autoFirst && Date.now() - this.autoStarted < o.bootMs && this.uptime() * 1000 < o.bootMs;
      this.autoFirst = false; this.autoError = ''; this.autoTries = 0;
      if (u.available) {
        const last = this.cfg.get('updateAutoLast', null);
        if (last && last.ok && last.to === u.latest) {
          // it was installed by itself before and the player still is not this version: not again by itself (it would restart every few minutes)
          this.autoError = `Version ${u.latest} was installed, but the player still reports ${this.version}. It is not tried again by itself — use “Install ${u.latest}”.`;
        } else if (!first && this.busy()) {
          wait = o.busyMs; this.log(`auto-update: ${u.latest} is ready; something is playing — waiting`);
        } else {
          installing = true; this.log(`auto-update: installing ${u.latest}`);
          await within(this.installUpdate(), 300000);
          this.cfg.set({ updateAutoLast: { at: Date.now(), ok: true, from: this.version, to: u.latest } }); this.cfg.saveNow?.();      // (the player restarts in 2 seconds)
        }
      }
    } catch (e) {
      const m = String((e && e.message) || e).replace(/^bk-helper: /, ''), why = `${m} ${(e && e.cause && (e.cause.code || e.cause.message)) || ''}`;
      this.autoError = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH|timed out|aborted/i.test(why) ? 'The Pi could not reach GitHub (is it online?)' : m;
      if (installing) { this.cfg.set({ updateAutoLast: { at: Date.now(), ok: false, to: this.update.latest, error: this.autoError } }); this.cfg.saveNow?.(); }
      wait = o.retryMs[this.autoTries] ?? o.dayMs; this.autoTries++;
      this.log(`auto-update: ${m}`);
    } finally { this.autoRunning = false; }
    if (this.autoOpts && this.autoOn()) this.autoSchedule(wait);
  }
  // input: given on stdin (a Wi-Fi password — never on a command line); out: what it printed
  runHelper(args, input) {
    return new Promise((resolve) => {
      if (!this.linux) return resolve({ code: 1, err: 'This works on the Raspberry Pi only', out: '' });
      let p;
      try { p = spawn('sudo', ['-n', this.helper, ...args], { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: 1, err: e.message, out: '' }); }
      let err = '', out = '';
      p.stdout.on('data', d => { if (out.length < 200000) out += d; });
      p.stderr.on('data', d => { if (err.length < 4000) err += d; });
      if (input !== undefined) { p.stdin.on('error', () => {}); p.stdin.end(input); }
      p.on('error', (e) => resolve({ code: 1, err: e.message, out }));
      p.on('close', (code) => resolve({ code, err, out }));
    });
  }
  helperError(r, fallback) { return String(r.err || '').trim().replace(/^bk-helper: /, '').split('\n').pop() || fallback; }

  // ---------- Settings › Network › Wi-Fi ----------
  // on / off, the network it is on, the saved ones, and the country (Raspberry Pi OS keeps Wi-Fi off until it is set)
  async wifiInfo() {
    if (!this.linux) return { ok: true, available: false, why: 'Wi-Fi is set on the Raspberry Pi' };
    const devs = (await this.nmcli(['-t', '-f', 'DEVICE,TYPE,STATE', 'dev'])).split('\n').filter(Boolean).map(nmFields);
    const wl = devs.filter(d => d[1] === 'wifi');
    const dev = await this.normalWifiDev(wl);            // (with a second adapter the hotspot has: the other one)
    if (!dev) return { ok: true, available: false, why: 'This Pi has no Wi-Fi' };
    const radio = (await this.nmcli(['radio', 'wifi'])).trim() === 'enabled';
    let current = null;
    if (radio) {
      const list = wl.length >= 2 ? ['dev', 'wifi', 'list', 'ifname', dev[0], '--rescan', 'no'] : ['dev', 'wifi', 'list', '--rescan', 'no'];
      for (const l of (await this.nmcli(['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', ...list])).split('\n').filter(Boolean)) {
        const [inUse, ssid, signal, security] = nmFields(l);
        if (inUse === '*') { current = { ssid, signal: +signal || 0, security }; break; }
      }
    }
    const saved = [];
    for (const l of (await this.nmcli(['-t', '-f', 'UUID,TYPE,NAME,ACTIVE', 'con', 'show'])).split('\n').filter(Boolean)) {
      const [uuid, type, name, active] = nmFields(l);
      if (type !== '802-11-wireless') continue;
      const [ssid = '', hidden = '', mode = ''] = (await this.nmcli(['-g', '802-11-wireless.ssid,802-11-wireless.hidden,802-11-wireless.mode', 'con', 'show', uuid])).split('\n');
      if (mode.trim() === 'ap') continue;                    // the Pi's own hotspot: its own card (Phone hotspot), not a network to join
      saved.push({ uuid, name, ssid: ssid.trim() || name, hidden: hidden.trim() === 'yes', active: active === 'yes' });
    }
    const r = await this.region();
    return { ok: true, available: true, device: dev[0], state: dev[2], radio, current, saved, country: r.country, guess: r.guess, countries: r.countries };
  }
  // the networks in reach, strongest first (one line each, even when several access points send it)
  async wifiScan() {
    const r = await this.runHelper(['wifi-scan']);
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not look for Wi-Fi networks') };
    const best = new Map();
    for (const l of String(r.out).split('\n').filter(Boolean)) {
      const [inUse, ssid, signal, security, chan] = nmFields(l);
      if (!ssid) continue;                                   // a hidden network: "Add a hidden network"
      const it = { ssid, signal: +signal || 0, security: security === '--' ? '' : security, secure: !!security && security !== '--', current: inUse === '*', band: +chan > 14 ? '5 GHz' : '2.4 GHz' };
      const had = best.get(ssid);
      if (!had || it.signal > had.signal || it.current) best.set(ssid, { ...it, current: it.current || !!(had && had.current) });
    }
    return { ok: true, networks: [...best.values()].sort((a, b) => (b.current - a.current) || b.signal - a.signal) };
  }
  async wifiConnect(x = {}) {
    if (!this.linux) return { ok: false, error: 'Wi-Fi is set on the Raspberry Pi' };
    const ssid = String(x.ssid || '');
    if (!ssid || Buffer.byteLength(ssid) > 32 || /[\x00-\x1f\x7f]/.test(ssid)) return { ok: false, error: 'Type the network name (32 characters at most)' };
    const security = ['open', 'wpa', 'sae'].includes(x.security) ? x.security : 'wpa';
    const password = String(x.password || '');
    if (security !== 'open' && !(/^[\x20-\x7e]{8,63}$/.test(password) || /^[0-9a-fA-F]{64}$/.test(password))) return { ok: false, error: 'A Wi-Fi password has 8 to 63 characters' };
    const r = await this.runHelper(['wifi-connect', ssid, security, x.hidden ? 'hidden' : 'visible'], password + '\n');
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not join the network') };
    return { ok: true, msg: `Connected to “${ssid}”` };
  }
  // join a saved network now (its password is kept with it)
  async wifiUp({ uuid } = {}) {
    const r = await this.runHelper(['wifi-up', String(uuid || '')]);
    return r.code === 0 ? { ok: true, msg: 'Connected' } : { ok: false, error: this.helperError(r, 'Could not join it') };
  }
  async wifiForget({ uuid } = {}) {
    const r = await this.runHelper(['wifi-forget', String(uuid || '')]);
    return r.code === 0 ? { ok: true, msg: 'Wi-Fi network forgotten' } : { ok: false, error: this.helperError(r, 'Could not forget it') };
  }
  // on: the country first (when it is not set yet, Wi-Fi stays off)
  async wifiRadio({ on, country } = {}) {
    if (on && country) { const c = await this.setCountry(country); if (!c.ok) return c; }
    const r = await this.runHelper(['wifi-radio', on ? 'on' : 'off']);
    return r.code === 0 ? { ok: true, msg: on ? 'Wi-Fi on' : 'Wi-Fi off' } : { ok: false, error: this.helperError(r, 'Could not change Wi-Fi') };
  }

  // ---------- the Wi-Fi adapters: the Pi's own and USB ones ----------
  // A hardware address as AA:BB:CC:DD:EE:FF (nmcli may write the colons as \:)
  async macOf(dev) { return String((await this.nmcli(['-g', 'GENERAL.HWADDR', 'dev', 'show', dev])).split('\n')[0] || '').replace(/\\/g, '').trim().toUpperCase(); }
  // the adapter of the normal Wi-Fi: the first one — but not the one the hotspot was given (a second adapter), when there is another.
  // (bk-helper's wifi_dev does the same.) wl: the Wi-Fi rows of `nmcli dev`
  async normalWifiDev(wl) {
    const mac = this.hotspotCfg().adapter;
    if (wl.length < 2 || !mac) return wl[0];
    for (const d of wl) if ((await this.macOf(d[0])) !== mac) return d;
    return wl[0];
  }
  // the adapter the hotspot is on: the one with the chosen hardware address (missing: it is not plugged in), else the first
  async hotspotDev(wl) {
    const mac = this.hotspotCfg().adapter;
    if (!mac) return { dev: wl[0], missing: false };
    for (const d of wl) if ((await this.macOf(d[0])) === mac) return { dev: d, missing: false };
    return { dev: null, missing: true };
  }
  // every adapter: { dev, mac, driver, usb, ap (can make a hotspot; true when the Pi does not say), state, ssid (the network it is on) }
  async wifiAdapters(wl) {
    const out = [];
    for (const d of wl) {
      const [mac = '', driver = '', udi = ''] = String(await this.nmcli(['-g', 'GENERAL.HWADDR,GENERAL.DRIVER,GENERAL.UDI', 'dev', 'show', d[0]])).split('\n');
      const ap = String(await this.nmcli(['-g', 'WIFI-PROPERTIES.AP', 'dev', 'show', d[0]])).split('\n')[0].trim();
      let ssid = '';
      if (/^connected/.test(d[2] || '')) {
        for (const l of String(await this.nmcli(['-t', '-f', 'IN-USE,SSID', 'dev', 'wifi', 'list', 'ifname', d[0], '--rescan', 'no'])).split('\n').filter(Boolean)) {
          const [inUse, name] = nmFields(l);
          if (inUse === '*') { ssid = name; break; }
        }
      }
      out.push({ dev: d[0], mac: mac.replace(/\\/g, '').trim().toUpperCase(), driver: driver.trim(), usb: /\/usb\d/.test(udi), ap: !/^no$/i.test(ap), state: d[2] || '', ssid });
    }
    return out;
  }

  // ---------- Settings › Network › Phone hotspot ----------
  // The Pi's own Wi-Fi network (a NetworkManager access point with the address 10.42.0.1): a phone joins it and opens the
  // player — no router needed. On one radio, while it is on the Pi's normal Wi-Fi is off (a cable keeps working); on a second
  // (USB) Wi-Fi adapter of its own both are on at once: the adapter is chosen (hotspotSet adapter: its hardware address).
  // The name and the password are kept here (the page shows them, with a join QR code) and in a file only root can read; the
  // password reaches the helper on stdin only. start: off = only when turned on · on = at every start · fallback = at start
  // when no saved Wi-Fi network is in reach.
  hotspotCfg() {
    const h = this.cfg.get('hotspot') || {}, mac = String(h.adapter || '').toUpperCase();
    return { ssid: String(h.ssid || ''), pass: String(h.pass || ''), start: HOTSPOT_START.includes(h.start) ? h.start : 'off', adapter: MAC.test(mac) ? mac : '' };
  }
  async hotspotInfo() {
    if (!this.linux) return { ok: true, available: false, why: 'The hotspot is set on the Raspberry Pi' };
    const devs = (await this.nmcli(['-t', '-f', 'DEVICE,TYPE,STATE', 'dev'])).split('\n').filter(Boolean).map(nmFields);
    const wl = devs.filter(d => d[1] === 'wifi');
    if (!wl.length) return { ok: true, available: false, why: 'This Pi has no Wi-Fi' };
    const radio = (await this.nmcli(['radio', 'wifi'])).trim() === 'enabled';
    const cable = devs.some(d => d[1] === 'ethernet' && /^connected/.test(d[2] || ''));
    const cfg = this.hotspotCfg();
    const { dev, missing } = await this.hotspotDev(wl);
    const normal = await this.normalWifiDev(wl);
    // a second adapter of its own for the hotspot: the normal Wi-Fi stays on (nothing to warn about)
    const separate = wl.length >= 2 && !!dev && dev[0] !== normal[0];
    const adapters = wl.length >= 2 || cfg.adapter ? await this.wifiAdapters(wl) : [];       // (the choice is shown with two, or while the chosen one is unplugged)
    let saved = false, on = false;
    for (const l of (await this.nmcli(['-t', '-f', 'UUID,TYPE,NAME,ACTIVE', 'con', 'show'])).split('\n').filter(Boolean)) {
      const [, type, name, active] = nmFields(l);
      if (type === '802-11-wireless' && name === HOTSPOT_NAME) { saved = true; on = active === 'yes'; break; }
    }
    let address = HOTSPOT_ADDR, clients = null;
    if (on && dev) {
      const now = ((await this.nmcli(['-g', 'IP4.ADDRESS', 'device', 'show', dev[0]])).split('\n')[0] || '').split('|')[0].split('/')[0].trim();
      if (IP4.test(now)) address = now;
      const st = String(await this.iw(['dev', dev[0], 'station', 'dump']) || '');
      if (st) clients = (st.match(/^Station /gm) || []).length;
    }
    const r = await this.region();
    return {
      ok: true, available: true, device: dev ? dev[0] : '', radio, country: r.country, cable,
      configured: saved && !!cfg.ssid && !!cfg.pass, ssid: cfg.ssid, password: cfg.pass, start: cfg.start,
      adapter: cfg.adapter, adapters, normal: normal[0], separate, adapterMissing: missing,
      on, address, clients, port: this.port, hostname: os.hostname(),
    };
  }
  // the name and the password, and when it starts by itself (and, with a second Wi-Fi adapter, which adapter: its hardware address;
  // '' = the first); a hotspot that is on starts again with them
  async hotspotSet(x = {}) {
    if (!this.linux) return { ok: false, error: 'The hotspot is set on the Raspberry Pi' };
    const ssid = String(x.ssid || ''), password = String(x.password || ''), start = HOTSPOT_START.includes(x.start) ? x.start : 'off';
    if (!ssid || Buffer.byteLength(ssid) > 32 || /[\x00-\x1f\x7f]/.test(ssid)) return { ok: false, error: 'Type the hotspot name (32 characters at most)' };
    if (!/^[\x20-\x7e]{8,63}$/.test(password)) return { ok: false, error: 'A Wi-Fi password has 8 to 63 characters (letters, numbers and signs — no accents)' };
    // not given: the adapter stays as it was
    const adapter = x.adapter === undefined ? this.hotspotCfg().adapter : String(x.adapter || '').toUpperCase();
    if (adapter) {
      if (!MAC.test(adapter)) return { ok: false, error: 'Choose the Wi-Fi adapter from the list' };
      const wl = (await this.nmcli(['-t', '-f', 'DEVICE,TYPE,STATE', 'dev'])).split('\n').filter(Boolean).map(nmFields).filter(d => d[1] === 'wifi');
      let at = null;
      for (const d of wl) if ((await this.macOf(d[0])) === adapter) { at = d; break; }
      if (!at) return { ok: false, error: 'That Wi-Fi adapter is not plugged in' };
      if (/^no$/i.test(String(await this.nmcli(['-g', 'WIFI-PROPERTIES.AP', 'dev', 'show', at[0]])).split('\n')[0].trim())) return { ok: false, error: `The adapter ${at[0]} cannot make a hotspot — choose another` };
    }
    const r = await this.runHelper(['hotspot-set', ssid, start, ...(adapter ? [adapter] : [])], password + '\n');
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not save the hotspot') };
    this.cfg.set({ hotspot: { ssid, pass: password, start, adapter } });
    return { ok: true, msg: `Hotspot “${ssid}” saved` };
  }
  async hotspotStart({ start } = {}) {
    if (!this.linux) return { ok: false, error: 'The hotspot is set on the Raspberry Pi' };
    if (!HOTSPOT_START.includes(start)) return { ok: false, error: 'Choose when the hotspot starts' };
    const r = await this.runHelper(['hotspot-auto', start]);
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not change when the hotspot starts') };
    this.cfg.set({ hotspot: { ...this.hotspotCfg(), start } });
    return { ok: true, msg: start === 'on' ? 'The hotspot starts at every start' : start === 'fallback' ? 'The hotspot starts when no saved Wi-Fi network is in reach' : 'The hotspot starts only when you turn it on' };
  }
  async hotspotOn() {
    if (!this.linux) return { ok: false, error: 'The hotspot is set on the Raspberry Pi' };
    if (!(await this.region()).country) return { ok: false, error: 'Choose the Wi-Fi country first (Turn Wi-Fi on, above — or Settings › This Pi › Region)' };
    const r = await this.runHelper(['hotspot-on']);
    return r.code === 0 ? { ok: true, msg: `The hotspot is on — phones can join it (${HOTSPOT_ADDR})` } : { ok: false, error: this.helperError(r, 'Could not start the hotspot') };
  }
  async hotspotOff() {
    if (!this.linux) return { ok: false, error: 'The hotspot is set on the Raspberry Pi' };
    const r = await this.runHelper(['hotspot-off']);
    return r.code === 0 ? { ok: true, msg: 'The hotspot is off — the Pi goes back to its saved Wi-Fi network' } : { ok: false, error: this.helperError(r, 'Could not turn the hotspot off') };
  }

  // ---------- Settings › This Pi › Region: the time zone and the country ----------
  async region() {
    if (!this.linux) return { ok: true, available: false, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '', country: '', countries: [], zones: [] };
    const tz = (String(await this.timedatectl(['show', '-p', 'Timezone', '--value'])).trim()) || '';
    let country = '';
    try { country = (/cfg80211\.ieee80211_regdom=([A-Z]{2})/.exec(fs.readFileSync(this.regionFiles.cmdline, 'utf8')) || [])[1] || ''; } catch {}
    let countries = [];
    try {
      countries = fs.readFileSync(this.regionFiles.iso3166, 'utf8').split('\n').filter(l => /^[A-Z]{2}\t/.test(l))
        .map(l => { const [code, name] = l.split('\t'); return { code, name: (name || code).trim() }; }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {}
    // the country of the time zone (Asia/Kolkata → IN): offered when the country is not set yet
    let guess = '';
    try { guess = (fs.readFileSync(this.regionFiles.zonetab, 'utf8').split('\n').find(l => l.split('\t')[2] === tz) || '').split('\t')[0] || ''; } catch {}
    return { ok: true, available: true, timezone: tz, country, countries, guess: /^[A-Z]{2}$/.test(guess) ? guess : '' };
  }
  async zones() {
    if (!this.linux) return [];
    return String(await this.timedatectl(['list-timezones'])).split('\n').map(s => s.trim()).filter(Boolean);
  }
  async setTimezone(zone) {
    if (!this.linux) return { ok: false, error: 'The time zone is set on the Raspberry Pi' };
    zone = String(zone || '');
    if (!(await this.zones()).includes(zone)) return { ok: false, error: 'Choose a time zone from the list' };
    const r = await this.runHelper(['set-timezone', zone]);
    if (r.code !== 0) return { ok: false, error: this.helperError(r, 'Could not set the time zone') };
    process.env.TZ = zone;            // the player's own clock follows at once (schedules, the picture of the day)
    return { ok: true, msg: `Time zone: ${zone}` };
  }
  async setCountry(code) {
    if (!this.linux) return { ok: false, error: 'The country is set on the Raspberry Pi' };
    code = String(code || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return { ok: false, error: 'Choose the country' };
    const r = await this.runHelper(['wifi-country', code]);
    return r.code === 0 ? { ok: true, msg: `Country: ${code} (for Wi-Fi)` } : { ok: false, error: this.helperError(r, 'Could not set the country') };
  }
  // the service manager starts the player again by itself
  // (beforeExit: the caller's own last step; this.beforeExit: saved first — settings, the place in the queue, a running recording)
  restartPlayer(beforeExit) {
    setTimeout(async () => {
      try { if (this.beforeExit) await withTimeout(Promise.resolve().then(() => this.beforeExit()), 8000, null); } catch {}
      try { await beforeExit?.(); } catch {}
      this.exit(0);
    }, 300);
    return { ok: true, msg: 'The player is restarting…' };
  }
  async power(what, beforeExit) {
    if (!this.linux) return { ok: false, error: 'This works on the Raspberry Pi only' };
    try { await beforeExit?.(); } catch {}
    const r = await this.runHelper([what === 'reboot' ? 'reboot' : 'poweroff']);
    return r.code === 0 ? { ok: true, msg: what === 'reboot' ? 'The Pi is restarting — this page reconnects by itself' : 'The Pi is shutting down — wait until its green light stops blinking before unplugging it' }
      : { ok: false, error: String(r.err || '').trim() || 'Not allowed' };
  }
}
function runOut(cmd, args, ms) {
  return new Promise((resolve) => {
    let out = '', p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch { return resolve(''); }
    const t = setTimeout(() => { try { p.kill(); } catch {} }, ms);
    p.stdout.on('data', d => { out += d; });
    p.on('error', () => { clearTimeout(t); resolve(''); });
    p.on('close', () => { clearTimeout(t); resolve(out); });
  });
}

module.exports = { System, lanNets, newer, checkNet, nmFields };
