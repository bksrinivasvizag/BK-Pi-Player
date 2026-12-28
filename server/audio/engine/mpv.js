// One sound output = one mpv process (no window, no video), controlled over its JSON IPC socket.
// BK Audio Player for Pi runs two: "main" (the speakers) and "cue" (pre-listen on the headphones card) — and, only once they
// are needed, "sched" (scheduled songs on another card) and "gap" (music in the silences, on the main card: gap-fill.js).
//
// The player core treats an engine like the desktop app treats its <audio> element:
//   load(src, { paused, startAt }) · play() · pause() · stop() · seek(s) · setVolume(gain) · setSpeed(x)
//   setLoop(on) · setLeveling(on) · setDevice(id) · listDevices()
//   state: { loaded, paused, position, duration }   events: loaded, play, pause, ended, error, time, restarted
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');

// "Even out loudness": ffmpeg's compressor with the desktop app's settings (threshold −32 dB, ratio 8,
// knee 8 dB, attack 10 ms, release 400 ms), then a limiter at −1 dB. mpv's volume is applied after it, so the
// leveller always hears the song at its own level — same order as the desktop sound chain.
// Make-up +20 dB: the desktop's (Chromium's) compressor adds its own make-up gain (about +17 dB for these
// settings) plus the desktop's +2.5 dB; ffmpeg adds none. Measured on a Pi 5 with six real songs (EBU R128):
// without make-up the leveller made songs 17–19 dB quieter; with +20 dB a normally loud song keeps about its
// level (−9.3 → −11.0 LUFS, −16.8 → −15.2), loud and quiet songs end up 4 dB apart instead of 7.5, peaks ≤ −1 dB.
const LEVEL_AF = 'lavfi=[acompressor=threshold=-32dB:ratio=8:attack=10:release=400:knee=8dB:makeup=20dB,alimiter=limit=0.89:level=0]';

function ipcPath(name) {
  const id = `bkp-mpv-${name}-${process.pid}`;
  if (process.platform === 'win32') return `\\\\.\\pipe\\${id}`;
  const dir = process.env.RUNTIME_DIRECTORY || os.tmpdir();
  return path.join(dir, id + '.sock');
}

class MpvEngine extends EventEmitter {
  constructor(name, opts = {}) {
    super();
    this.name = name;
    this.mpvPath = opts.mpvPath || process.env.BKP_MPV || 'mpv';
    this.argsPrefix = opts.argsPrefix || [];      // tests: run a pretend mpv script with node
    this.ao = opts.ao || process.env.BKP_MPV_AO || (process.platform === 'linux' ? 'alsa' : '');
    this.log = opts.log || (() => {});
    this.sock = ipcPath(name);
    this.proc = null; this.conn = null; this.buf = '';
    this.reqId = 0; this.pending = new Map();
    this.state = { loaded: false, paused: true, position: 0, duration: 0 };
    this.want = { device: opts.device || 'auto', volume: 0, speed: 1, loop: false, leveling: false };
    this.entry = 0;              // mpv's playlist entry id of the file we loaded last
    this.loadWait = null;        // { resolve, reject, startAt }
    this.quitting = false;
    this.pollTimer = null;
    this.defaultUA = '';
    this.cardsFile = opts.cardsFile || '/proc/asound/cards';
    this.cardsSig = null; this.cardsList = null; this.cardsTrySig = null; this.cardsTries = 0;
  }

  // ---------- process + socket ----------
  // (asked twice at once — the restart after mpv stopped, and a song to open meanwhile: one mpv is started, not two)
  start() {
    if (!this.starting) this.starting = this.startOne().finally(() => { this.starting = null; });
    return this.starting;
  }
  async startOne() {
    this.quitting = false;
    // (never two: an mpv left over from before would go on playing by itself, with nothing to stop it)
    const old = this.proc;
    if (old && old.exitCode === null) { this.proc = null; this.conn = null; try { old.kill('SIGKILL'); } catch {} }
    try { if (process.platform !== 'win32') fs.unlinkSync(this.sock); } catch {}
    const args = ['--no-config', '--idle=yes', '--no-video', '--vid=no', '--no-terminal', '--keep-open=no',
      '--audio-display=no', `--input-ipc-server=${this.sock}`, '--volume=0', '--volume-max=100',
      '--ytdl=no', '--audio-pitch-correction=yes', '--gapless-audio=no', '--replaygain=no',
      '--cache=yes', '--demuxer-max-bytes=64MiB', '--demuxer-readahead-secs=20', '--msg-level=all=warn'];
    if (this.ao) args.push(`--ao=${this.ao}`);
    if (this.want.device && this.want.device !== 'default') args.push(`--audio-device=${this.want.device}`);
    const p = spawn(this.mpvPath, [...this.argsPrefix, ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc = p;
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) this.log(`[mpv ${this.name}] ${l.trim()}`); });
    p.on('error', (e) => { this.log(`[mpv ${this.name}] could not start: ${e.message}`); });
    p.on('exit', (code) => this.onExit(p, code));
    await this.connect();
    for (const [i, name] of [[1, 'pause'], [2, 'duration'], [3, 'idle-active']].values()) this.send(['observe_property', i, name]).catch(() => {});
    try { this.defaultUA = String(await this.send(['get_property', 'user-agent']) || ''); } catch {}
    await this.applyWanted();
  }
  connect() {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tryIt = () => {
        if (!this.proc || this.proc.exitCode !== null) return reject(new Error('mpv is not running (is it installed?)'));
        const c = net.connect(this.sock);
        c.once('connect', () => {
          this.conn = c; this.buf = '';
          c.setEncoding('utf8');
          c.on('data', (d) => this.onData(d));
          c.on('close', () => { if (this.conn === c) this.conn = null; });
          c.on('error', () => {});
          resolve();
        });
        c.once('error', () => {
          c.destroy();
          if (Date.now() - started > 8000) reject(new Error('mpv did not open its control socket'));
          else setTimeout(tryIt, 100);
        });
      };
      tryIt();
    });
  }
  onExit(p, code) {
    if (p !== this.proc) return;
    this.proc = null; this.conn = null;
    clearInterval(this.pollTimer); this.pollTimer = null;
    for (const [, w] of this.pending) w.reject(new Error('mpv stopped'));
    this.pending.clear();
    const wasLoaded = this.state.loaded;
    this.state = { loaded: false, paused: true, position: 0, duration: 0 };
    if (this.loadWait) { this.loadWait.reject(new Error('the sound engine stopped')); this.loadWait = null; }
    if (this.quitting) return;
    this.log(`[mpv ${this.name}] stopped (code ${code}) — starting again`);
    if (wasLoaded) this.emit('error', 'The sound engine stopped');
    // (a song asked for meanwhile has started mpv already — load(): it is not started a second time over that one)
    setTimeout(() => { if (!this.quitting) (this.proc ? Promise.resolve(this.starting) : this.start()).then(() => this.emit('restarted')).catch((e) => this.log(`[mpv ${this.name}] ${e.message}`)); }, 1000);
  }
  async quit() {
    this.quitting = true;
    clearInterval(this.pollTimer);
    try { await this.send(['quit']); } catch {}
    const p = this.proc;
    if (p) setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 1500);
  }

  // ---------- IPC ----------
  send(command) {
    return new Promise((resolve, reject) => {
      if (!this.conn) return reject(new Error('mpv is not connected'));
      const request_id = ++this.reqId;
      const t = setTimeout(() => { this.pending.delete(request_id); reject(new Error('mpv did not answer')); }, 10000);
      this.pending.set(request_id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.conn.write(JSON.stringify({ command, request_id }) + '\n');
    });
  }
  fire(command) { this.send(command).catch(() => {}); }
  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.request_id && this.pending.has(m.request_id)) {
        const w = this.pending.get(m.request_id); this.pending.delete(m.request_id);
        if (m.error && m.error !== 'success') w.reject(new Error(m.error)); else w.resolve(m.data);
      } else if (m.event) this.onEvent(m);
    }
  }
  onEvent(m) {
    switch (m.event) {
      case 'start-file':
        if (m.playlist_entry_id !== undefined) this.entry = m.playlist_entry_id;
        break;
      case 'file-loaded': {
        this.state.loaded = true;
        const w = this.loadWait; this.loadWait = null;
        (async () => {
          let d = 0; try { d = +(await this.send(['get_property', 'duration'])) || 0; } catch {}
          if (this.live) d = 0;                     // a live stream: mpv's "duration" is only its short buffer
          this.state.duration = d > 0 ? d : this.state.duration;
          if (w && w.startAt > 0) { await this.send(['seek', w.startAt, 'absolute']).catch(() => {}); this.state.position = w.startAt; }
          else this.state.position = 0;
          this.syncPoll();
          this.emit('loaded', this.state.duration);
          if (w) w.resolve(this.state.duration);
        })();
        break;
      }
      case 'end-file': {
        if (m.playlist_entry_id !== undefined && m.playlist_entry_id !== this.entry) break;   // an older file
        if (m.reason === 'eof') { this.state.loaded = false; this.syncPoll(); this.emit('ended'); }
        else if (m.reason === 'error') {
          this.state.loaded = false; this.syncPoll();
          const why = m.file_error || 'could not be played';
          if (this.loadWait) { this.loadWait.reject(new Error(why)); this.loadWait = null; } else this.emit('error', why);
        }
        break;
      }
      case 'property-change':
        if (m.name === 'pause') {
          const p = !!m.data;
          if (p !== this.state.paused) { this.state.paused = p; this.syncPoll(); this.emit(p ? 'pause' : 'play'); }
        } else if (m.name === 'duration' && +m.data > 0 && !this.live) { this.state.duration = +m.data; this.emit('duration', this.state.duration); }
        break;
    }
  }
  // position: asked four times a second while playing (cheaper than observing it)
  syncPoll() {
    const run = this.state.loaded && !this.state.paused;
    if (run && !this.pollTimer) {
      this.pollTimer = setInterval(async () => {
        try { const t = +(await this.send(['get_property', 'time-pos'])); if (isFinite(t)) { this.state.position = t; this.emit('time', t); } } catch {}
      }, 250);
    } else if (!run && this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }
  async applyWanted() {
    const w = this.want;
    this.fire(['set_property', 'volume', volumeOf(w.volume)]);
    this.fire(['set_property', 'speed', w.speed]);
    this.fire(['set_property', 'loop-file', w.loop ? 'inf' : 'no']);
    this.fire(['set', 'af', w.leveling ? LEVEL_AF : '']);
  }

  // ---------- the <audio>-like controls ----------
  async load(src, { paused = false, startAt = 0 } = {}) {
    if (!this.conn) await this.start();
    if (this.loadWait) { this.loadWait.reject(new Error('replaced')); this.loadWait = null; }
    this.state.loaded = false; this.state.duration = src.live ? 0 : src.duration || 0; this.state.position = 0;
    this.live = !!src.live;
    await this.send(['set_property', 'pause', !!paused]).catch(() => {});
    this.state.paused = !!paused;
    // ordinary YouTube sound (one long download): reconnect when the connection drops. Not for live streams:
    // measured on a Pi 5 with a YouTube live feed (HLS, many small pieces), these options made mpv wait between
    // pieces — 41 of 58 s stalled — while without them it played 58.5 of 58.5 s with no stall.
    await this.send(['set', 'stream-lavf-o', src.url && !src.live ? 'reconnect=1,reconnect_streamed=1,reconnect_delay_max=5' : '']).catch(() => {});
    // web sound (YouTube): the headers yt-dlp says the address needs
    await this.send(['change-list', 'http-header-fields', 'clr', '']).catch(() => {});
    if (src.url) {
      for (const [k, v] of Object.entries(src.headers || {})) if (k.toLowerCase() !== 'user-agent') await this.send(['change-list', 'http-header-fields', 'append', `${k}: ${v}`]).catch(() => {});
      const ua = (src.headers && (src.headers['User-Agent'] || src.headers['user-agent'])) || this.defaultUA;
      if (ua) await this.send(['set_property', 'user-agent', ua]).catch(() => {});
    } else if (this.defaultUA) await this.send(['set_property', 'user-agent', this.defaultUA]).catch(() => {});
    const w = { startAt }, done = new Promise((resolve, reject) => { w.resolve = resolve; w.reject = reject; });
    this.loadWait = w;
    done.catch(() => {});       // (heard below; when loadfile itself fails first, nobody waits for it — not an "unhandled" one later)
    try { await this.send(['loadfile', src.url || src.file, 'replace']); }
    catch (e) { if (this.loadWait === w) this.loadWait = null; throw e; }
    return done;
  }
  // the state changes at once (pages see it right away); mpv's own "pause" notice then matches and is not repeated
  play() { const was = this.state.paused; this.state.paused = false; this.fire(['set_property', 'pause', false]); this.syncPoll(); if (was && this.state.loaded) this.emit('play'); }
  pause() { const was = this.state.paused; this.state.paused = true; this.fire(['set_property', 'pause', true]); this.syncPoll(); if (!was && this.state.loaded) this.emit('pause'); }
  stop() {
    if (this.loadWait) { this.loadWait.reject(new Error('stopped')); this.loadWait = null; }
    this.state.loaded = false; this.state.position = 0; this.syncPoll();
    this.fire(['stop']);
  }
  // stop, and wait until the sound card is closed (mpv closes it when it is idle): an HDMI card plays one sound at a time,
  // so another engine can open it only then. Never waits longer than ms
  async letGo(ms = 1500) {
    this.stop();
    const end = Date.now() + ms;
    while (this.conn && Date.now() < end) {
      let ao = null;
      try { ao = await Promise.race([this.send(['get_property', 'current-ao']), new Promise((r) => { const t = setTimeout(r, Math.max(1, end - Date.now())); t.unref?.(); })]); } catch { return; }      // (“property unavailable”: no card is open)
      if (!ao || this.state.loaded || this.loadWait) return;                  // (…or another song was opened meanwhile)
      await new Promise((r) => { setTimeout(r, 30); });
    }
  }
  seek(s) { if (!this.state.loaded) return; this.state.position = Math.max(0, s); this.fire(['seek', Math.max(0, s), 'absolute']); }
  setVolume(gain) { if (Math.abs(gain - this.want.volume) < 1e-4) return; this.want.volume = gain; this.fire(['set_property', 'volume', volumeOf(gain)]); }
  setSpeed(x) { this.want.speed = x; this.fire(['set_property', 'speed', x]); }
  setLoop(on) { this.want.loop = !!on; this.fire(['set_property', 'loop-file', on ? 'inf' : 'no']); }
  setLeveling(on) { if (this.want.leveling === !!on) return; this.want.leveling = !!on; this.fire(['set', 'af', on ? LEVEL_AF : '']); }
  async setDevice(id) {
    this.want.device = id && id !== 'default' ? id : 'auto';
    if (this.conn) await this.send(['set_property', 'audio-device', this.want.device]).catch((e) => this.log(`[mpv ${this.name}] device: ${e.message}`));
  }
  // mpv reads the ALSA card list once and never again (no hot-plug for ALSA in mpv): a card plugged in later
  // was never listed, and one pulled out stayed. So the Pi's own card list (/proc/asound/cards) decides: when
  // it changes, a short separate mpv run lists the devices again (and while a new card is still settling, a
  // few more times).
  async listDevices() {
    let cards = null;
    if (this.ao === 'alsa') { try { cards = fs.readFileSync(this.cardsFile, 'utf8'); } catch {} }
    if (cards !== null) {
      if (cards === this.cardsSig && this.cardsList) return this.cardsList;
      if (cards !== this.cardsTrySig) { this.cardsTrySig = cards; this.cardsTries = 0; }
      const list = await this.helpDevices();
      if (list) {
        const ids = [...cards.matchAll(/^\s*\d+\s+\[(\S+)\s*\]/gm)].map(m => m[1]);
        const missing = ids.some(id => !list.some(d => d.name.includes(`CARD=${id}`)));
        if (!missing || ++this.cardsTries >= 3) { this.cardsSig = cards; this.cardsList = list; }
        return list;
      }
    }
    if (!this.conn) return [];
    try { return (await this.send(['get_property', 'audio-device-list'])) || []; } catch { return []; }
  }
  helpDevices() {
    return new Promise((resolve) => {
      let out = '', p;
      try { p = spawn(this.mpvPath, [...this.argsPrefix, '--no-config', `--ao=${this.ao}`, '--audio-device=help'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { return resolve(null); }
      const t = setTimeout(() => { try { p.kill(); } catch {} }, 8000);
      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', () => { clearTimeout(t); resolve(null); });
      p.on('close', () => { clearTimeout(t); const list = parseDeviceHelp(out); resolve(list.length ? list : null); });
    });
  }
}
// mpv --audio-device=help:   'alsa/default:CARD=Audio' (KT USB Audio, USB Audio/Default Audio Device)
function parseDeviceHelp(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s+'([^']+)'\s+\((.*)\)\s*$/.exec(line);
    if (m) out.push({ name: m[1], description: m[2] });
  }
  return out;
}
// mpv's volume is cubic (gain = (volume/100)^3): turn the wanted gain into mpv's 0..100
function volumeOf(gain) { return Math.max(0, Math.min(100, 100 * Math.cbrt(Math.max(0, gain)))); }

module.exports = { MpvEngine, LEVEL_AF, volumeOf, parseDeviceHelp };
