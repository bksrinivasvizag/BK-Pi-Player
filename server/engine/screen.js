// (audioOnly: a second mpv with no screen — the slideshow's background music, looped without a break)
// The TV screen's own mpv (Settings › TV screen): one picture (or a video in a loop, or a YouTube link) at a time, drawn
// straight on an HDMI port — DRM/KMS, so no desktop is needed (Raspberry Pi OS Lite) — controlled over its JSON IPC
// socket. While no picture is open the screen stays black (mpv keeps its window: --force-window).
// Sound only for videos and YouTube, on the sound card chosen (setSound); pictures have none.
//
//   start(port, look) · show(file, { loop, format }) · blank() · setLook(look) · setSound(sound) · title() · quit() · running()
//   port: { id: 'HDMI-A-1', device: '/dev/dri/card1' }   look: { fit: 'fit'|'fill'|'stretch', rotate: 0|90|180|270 }
//   loop: true / 'file' (a video again and again) · 'playlist' (a YouTube playlist, from the start again) · false
//   sound: { device: 'alsa/default:CARD=vc4hdmi0' | 'auto' | null (no sound), volume: 0…100, mute }
//   events: 'exit' (why) — mpv stopped by itself (the owner starts it again) · 'ended' — a YouTube video / live stream stopped
//           'finished' — the queue's item played to its end · 'failed' (why) — the queue's item stopped with an error
// YouTube links play through mpv's own YouTube helper with the player's yt-dlp (opts.ytdlPath).
// MockScreen does the same without a screen (tests, and the pretend player on a PC).
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
// mpv's messages that mean the screen can't be used — but not its notes about the text console: run as a
// service it has no terminal, so it says "Can't open TTY for VT control" / "Failed to set up VT switcher" and
// draws the picture all the same (seen on a Pi 4, mpv 0.40)
const BAD = /error opening\/initializing the selected video_out|failed to|cannot|can't|permission denied|no connected connectors|could not|unable to|no video output/i;
// (also the decoders mpv tries and doesn't find: a Pi 5 has no CUDA / Vulkan video decoding — seen with every video)
const HARMLESS = /\bVT\b|terminal switching|\bTTY\b|pw\.conf|client\.conf|AVHWDeviceContext|libcuda|\bCUDA\b|VK_ERROR|vulkan|hwdec|hardware decod/i;
const isBad = (line) => BAD.test(line) && !HARMLESS.test(line);
// not even worth a line in the log: "MESA: error: Opening /dev/dri/renderD128 failed: Permission denied", each time the
// screen opens — the 3D part of the Pi's graphics, which drawing a picture straight on the HDMI port does not use
const NOISE = /\/dev\/dri\/renderD\d+/i;

function ipcPath(name = 'tv') {
  const id = `bkp-mpv-${name}-${process.pid}`;
  if (process.platform === 'win32') return `\\\\.\\pipe\\${id}`;
  return path.join(process.env.RUNTIME_DIRECTORY || os.tmpdir(), id + '.sock');
}
const rotation = (r) => ([90, 180, 270].includes(+r) ? +r : 0);
const vol = (v) => (Number.isFinite(+v) ? Math.min(100, Math.max(0, Math.round(+v))) : 100);
const isUrl = (f) => /^https?:\/\//i.test(String(f));
const isList = (f) => isUrl(f) && /[?&]list=/i.test(String(f));      // a YouTube playlist
// a picture (the start / default screen, a picture by the date, a chosen one) — or the slideshow's list of pictures
const IMAGE_RE = /\.(jpe?g|png|webp|bmp|gif|m3u)$/i;
// mpv's memory cache, ahead and behind each: a file on the Pi that plays in a loop (kept whole for the loop) ·
// everything that plays once (a video of the queue, a YouTube link)
const CACHE = { loop: '400MiB', once: '75MiB' };
// mpv's short codec names → as people know them
const CODECS = { h264: 'H.264', hevc: 'HEVC (H.265)', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', mjpeg: 'JPEG', png: 'PNG', webp: 'WebP', bmp: 'BMP', gif: 'GIF' };
// fit: the whole picture, black bars where the shape differs · fill: the whole screen, edges cut off · stretch
function lookArgs(look = {}) {
  return [`--keepaspect=${look.fit === 'stretch' ? 'no' : 'yes'}`, `--panscan=${look.fit === 'fill' ? '1.0' : '0.0'}`, `--video-rotate=${rotation(look.rotate)}`];
}

class MpvScreen extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.mpvPath = opts.mpvPath || process.env.BKP_MPV || 'mpv';
    this.argsPrefix = opts.argsPrefix || [];      // tests: a pretend mpv script run with node
    this.vo = opts.vo || process.env.BKP_TV_VO || 'drm';
    this.log = opts.log || (() => {});
    this.ytdlPath = opts.ytdlPath || null;        // () → the yt-dlp the player fetched (YouTube links)
    // audioOnly: no screen — the slideshow's background music (its own mpv beside the TV's)
    this.audioOnly = !!opts.audioOnly;
    this.name = opts.name || (this.audioOnly ? 'tvmusic' : 'tv');
    this.sock = ipcPath(this.name);
    this.proc = null; this.conn = null; this.buf = '';
    this.reqId = 0; this.pending = new Map();
    this.errors = []; this.loadWait = null; this.quitting = false;
    this.ytErr = ''; this.isUrl = false; this.sound = null;
    this.loads = 0;                               // counts what was opened (an error of the one before is not the new one's)
  }
  running() { return !!(this.proc && this.conn); }
  get lastErr() { return this.errors.slice().reverse().find(isBad) || this.errors.filter(e => !HARMLESS.test(e)).pop() || ''; }
  args(port, look) {
    // no --no-terminal: that would silence mpv's messages, and they say why a screen can't be used
    // no subtitles, no other files: mpv would otherwise show a text file named like the picture (start.ass beside
    // start.jpg) as subtitles — the start screen's words a second time, across the screen (seen on the test TV)
    // no sound until setSound (videos and YouTube, on the card chosen); pictures have none
    const s = this.sound || {};
    const snd = [`--aid=${s.device ? 'auto' : 'no'}`, `--audio-device=${s.device || 'auto'}`, '--volume-max=100', `--volume=${vol(s.volume)}`, `--mute=${s.mute ? 'yes' : 'no'}`];
    // the slideshow's music: sound only; the same file twice in a list played again and again with gapless sound, so
    // the loop has no break (mpv reads the next one before this one ends)
    if (this.audioOnly) {
      return ['--no-config', '--idle=yes', '--no-video', '--vid=no', '--input-terminal=no', '--audio-display=no', '--keep-open=no',
        ...snd, '--gapless-audio=yes', '--prefetch-playlist=yes', '--cache=yes', '--ytdl=no', '--sub-auto=no', '--audio-file-auto=no',
        `--input-ipc-server=${this.sock}`, '--msg-level=all=warn'];
    }
    const a = ['--no-config', '--idle=yes', '--force-window=yes', '--input-terminal=no', '--osc=no', '--osd-level=0',
      `--aid=${s.device ? 'auto' : 'no'}`, `--audio-device=${s.device || 'auto'}`, '--volume-max=100', `--volume=${vol(s.volume)}`, `--mute=${s.mute ? 'yes' : 'no'}`,
      '--sub-auto=no', '--sid=no', '--audio-file-auto=no', '--cover-art-auto=no',
      '--image-display-duration=inf', '--keep-open=yes', `--vo=${this.vo}`, `--input-ipc-server=${this.sock}`,
      // videos (Play videos): the Pi's video decoder where it can (copied to the screen), and the whole video kept in
      // memory, so the loop starts again at once — without a break — instead of reading the file anew
      '--hwdec=auto-copy-safe', '--cache=yes', '--demuxer-seekable-cache=yes', '--demuxer-max-bytes=400MiB', '--demuxer-max-back-bytes=400MiB',
      '--msg-level=all=warn', ...lookArgs(look)];
    // YouTube links: mpv's own YouTube helper with the player's yt-dlp — which needs a JavaScript engine (this Node.js)
    const yt = this.ytdlPath && this.ytdlPath();
    if (yt) {
      a.push('--ytdl=yes', `--script-opts-append=ytdl_hook-ytdl_path=${yt}`, '--ytdl-raw-options-append=ignore-config=',
        `--ytdl-raw-options-append=js-runtimes=node:${process.execPath}`, '--ytdl-raw-options-append=remote-components=ejs:github');
    } else a.push('--ytdl=no');
    if (port && port.device) a.push(`--drm-device=${port.device}`);
    if (port && port.id) a.push(`--drm-connector=${port.id}`);
    return a;
  }
  note(text) {
    for (const l of String(text).split(/\r?\n/)) {
      const t = l.trim(); if (!t || NOISE.test(t)) continue;
      this.log(`[mpv ${this.name}] ${t}`);
      this.errors.push(t.replace(/^\[[^\]]*\]\s*/, ''));
      if (this.errors.length > 12) this.errors.shift();
    }
  }

  async start(port, look) {
    await this.quit();
    this.quitting = false; this.errors = []; this.stillOn = false;
    try { if (process.platform !== 'win32') fs.unlinkSync(this.sock); } catch {}
    const p = spawn(this.mpvPath, [...this.argsPrefix, ...this.args(port, look)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    for (const s of [p.stdout, p.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => this.note(d)); }
    p.on('error', (e) => { this.errors.push(e.code === 'ENOENT' ? 'mpv is not installed' : e.message); });
    p.on('exit', (code) => this.onExit(p, code));
    await this.connect(p);
    this.fire(['request_log_messages', 'warn']);
    if (this.audioOnly) return;                               // (no screen to wait for)
    this.fire(['observe_property', 1, 'eof-reached']);       // a YouTube video / live stream that stopped
    // the screen opens at once (black); a port it can't use shows in mpv's messages
    for (let i = 0; i < 12; i++) {
      if (await this.get('vo-configured') === true) return;
      if (!this.running() || this.errors.some(isBad)) break;
      await wait(250);
    }
    const why = this.lastErr || 'The screen did not open';
    await this.quit();
    throw new Error(why);
  }
  connect(p) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tryIt = () => {
        if (this.proc !== p || p.exitCode !== null || p.signalCode) return reject(new Error(this.lastErr || 'mpv is not running (is it installed?)'));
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
    for (const [, w] of this.pending) w.reject(new Error('mpv stopped'));
    this.pending.clear();
    if (this.loadWait) { this.loadWait.reject(new Error(this.lastErr || 'mpv stopped')); this.loadWait = null; }
    if (!this.quitting) this.emit('exit', this.lastErr || `mpv stopped (code ${code})`);
  }
  async quit() {
    const p = this.proc;
    if (!p) return;
    this.quitting = true;
    if (p.exitCode !== null || p.signalCode) { this.proc = null; this.conn = null; return; }
    const gone = new Promise(r => p.once('exit', r));
    try { await this.send(['quit']); } catch {}
    const kill = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 1500);
    await Promise.race([gone, wait(3000)]);       // the next mpv can only use the screen once this one let go
    clearTimeout(kill);
    if (this.proc === p) { this.proc = null; this.conn = null; }
  }

  // ---------- IPC ----------
  send(command) {
    return new Promise((resolve, reject) => {
      if (!this.conn) return reject(new Error('mpv is not connected'));
      const request_id = ++this.reqId;
      const t = setTimeout(() => { this.pending.delete(request_id); reject(new Error('mpv did not answer')); }, 10000);
      this.pending.set(request_id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.conn.write(JSON.stringify({ command, request_id }) + '\n');
    });
  }
  fire(command) { this.send(command).catch(() => {}); }
  get(name) { return this.send(['get_property', name]).catch(() => null); }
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
      } else if (m.event === 'file-loaded') {
        this.ytErr = '';                          // (what was said of a playlist's video before it is not about this one)
        if (this.loadWait) { this.loadWait.resolve(); this.loadWait = null; }
      } else if (m.event === 'end-file' && m.reason === 'error') {
        if (this.loadWait && this.isList) this.listFailed(this.loadWait, this.ytErr || m.file_error || 'none of its videos could be played');
        else if (this.loadWait) {
          this.loadWait.reject(new Error(this.isUrl ? `YouTube: ${this.ytErr || m.file_error || 'the link could not be played'}` : `The picture could not be opened (${m.file_error || 'damaged file?'})`));
          this.loadWait = null;
        } else if (this.isUrl || this.queueFile) this.broke(this.ytErr || m.file_error || 'stopped');
      } else if (m.event === 'property-change' && m.name === 'eof-reached') {
        // the video player's queue: its item played to its end — a video or a link (the last picture stays: keep-open)
        if (m.data === true && this.queueFile && !this.loadWait) this.emit('finished');
        else if (m.data === true && this.isUrl && !this.loadWait) this.emit('ended', 'the end');
      } else if (m.event === 'log-message' && ['fatal', 'error', 'warn'].includes(m.level)) {
        // mpv's YouTube helper: yt-dlp's own words ("ERROR: [youtube] …: Video unavailable")
        if (/ytdl/i.test(m.prefix) && /error/i.test(m.level + m.text)) this.ytErr = String(m.text).trim();
        this.note(`[${m.prefix}] ${m.text}`);
      }
    }
  }

  // a playlist is being opened and its first video does not play (deleted, private): mpv goes on with the next one by
  // itself, and the first that plays opens the link. It is given up when mpv has nothing more to try (it is idle —
  // asked a moment later, as in broke)
  async listFailed(w, why) {
    await wait(500);
    if (this.loadWait !== w) return;                                  // one of them opened (or something else was asked for)
    const idle = await this.get('idle-active');
    if (idle === false || this.loadWait !== w) return;
    this.loadWait = null; w.reject(new Error(`YouTube: ${why}`));
  }
  // what plays stopped with an error after it had opened (a stream that broke off, a file that went away): 'failed'
  // for the queue's item, 'ended' for the TV screen's own link. A YouTube playlist goes on by itself with its next
  // video when one of them does not play: asked a moment later, mpv then says it is not idle — nothing is said
  // (mpv gives no answer: said as before)
  async broke(why) {
    const n = this.loads;
    await wait(500);
    if (n !== this.loads || !this.conn || this.loadWait) return;        // (something else was opened meanwhile)
    const idle = await this.get('idle-active');
    if (idle === false || n !== this.loads) return;
    this.emit(this.queueFile ? 'failed' : 'ended', why);
  }

  // ---------- pictures and videos ----------
  // loop: a video plays again and again (mpv's loop-file: from the memory cache, without a break); 'playlist': a
  // YouTube playlist (or the slideshow's list of pictures) from the start again; 'gapless' (the music player): the
  // file again and again without a break. format: the YouTube quality (yt-dlp's words) — a link takes longer to open.
  // imageSecs: each picture of a list shows this long (the slideshow); otherwise a picture stays
  // queue: the video player's queue plays it — start: from this second, speed: playback speed, paused: open paused,
  // and 'finished' is emitted when it reaches its end
  async show(file, { loop = false, format = '', imageSecs = 0, queue = false, start = 0, speed = 1, paused = false } = {}) {
    if (!this.conn) throw new Error('The screen is not open');
    if (this.loadWait) { this.loadWait.reject(new Error('replaced')); this.loadWait = null; }
    this.isUrl = isUrl(file); this.isList = isList(file); this.ytErr = ''; this.queueFile = !!queue; this.loads++;
    if (!this.audioOnly) {
      await this.send(['set_property', 'start', queue && start > 0 ? String(Math.round(start * 100) / 100) : 'none']).catch(() => {});
      await this.send(['set_property', 'speed', queue ? speed || 1 : 1]).catch(() => {});
      await this.send(['set_property', 'pause', !!(queue && paused)]).catch(() => {});
    }
    if (this.audioOnly) return this.play(file, loop);
    // a picture after a picture: the screen is cleared first (a moment of black). Without it a big picture after
    // another of the same kind sometimes never reached the TV — mpv said it showed it, the TV kept the one before
    // (seen on a Pi 4, mpv 0.40: the start screen stayed instead of the murli page; red → blue → murli page stayed
    // blue; with a moment of black between, the murli page came every time)
    const still = !this.isUrl && (IMAGE_RE.test(file) || imageSecs > 0);
    if (still && this.stillOn) await this.send(['stop']).catch(() => {});
    this.stillOn = false;
    await this.send(['set_property', 'image-display-duration', imageSecs > 0 ? imageSecs : 'inf']).catch(() => {});
    // the memory cache: a video on the Pi that plays in a loop is kept whole (its loop starts again without a break —
    // a 1–2 min video is only its own size); what plays once — a video of the queue, a YouTube link — keeps 75 MB
    // ahead and 75 MB behind (a long video or a live stream would otherwise fill 800 MB on a 2 GB Pi)
    const cache = CACHE[loop && !this.isUrl ? 'loop' : 'once'];
    await this.send(['set_property', 'demuxer-max-bytes', cache]).catch(() => {});
    await this.send(['set_property', 'demuxer-max-back-bytes', cache]).catch(() => {});
    await this.send(['set_property', 'loop-file', loop && loop !== 'playlist' ? 'inf' : 'no']).catch(() => {});
    await this.send(['set_property', 'loop-playlist', loop === 'playlist' ? 'inf' : 'no']).catch(() => {});
    if (format) await this.send(['set_property', 'ytdl-format', format]).catch(() => {});
    const loaded = new Promise((resolve, reject) => { this.loadWait = { resolve, reject }; });
    loaded.catch(() => {});
    const t = setTimeout(() => { if (this.loadWait) { this.loadWait.reject(new Error(this.isUrl ? 'YouTube: the link did not open in time' : 'The picture did not open')); this.loadWait = null; } }, this.isUrl ? 120000 : 15000);
    try { await this.send(['loadfile', file, 'replace']); await loaded; } finally { clearTimeout(t); }
    this.stillOn = still;
    for (let i = 0; i < 20; i++) { if (await this.get('vo-configured') === true) return; await wait(250); }
    throw new Error(this.lastErr || 'The picture could not be drawn on the screen');
  }
  // the music player: a sound file once, or again and again — as a list of the file twice, looped, so mpv's gapless
  // sound joins the end to the start without a break
  async play(file, loop) {
    await this.send(['set_property', 'loop-file', 'no']).catch(() => {});
    await this.send(['set_property', 'loop-playlist', loop ? 'inf' : 'no']).catch(() => {});
    const loaded = new Promise((resolve, reject) => { this.loadWait = { resolve, reject }; });
    loaded.catch(() => {});
    const t = setTimeout(() => { if (this.loadWait) { this.loadWait.reject(new Error('The music did not open')); this.loadWait = null; } }, 15000);
    try {
      await this.send(['loadfile', file, 'replace']);
      if (loop) await this.send(['loadfile', file, 'append']);
      await loaded;
    } finally { clearTimeout(t); }
  }
  async blank() { this.isUrl = false; this.stillOn = false; this.queueFile = false; this.loads++; if (this.conn) await this.send(['stop']).catch(() => {}); }
  // ---- the video player's transport (the queue's item on the screen) ----
  async setPause(on) { if (this.conn) await this.send(['set_property', 'pause', !!on]).catch(() => {}); }
  async seekTo(s) { if (this.conn) await this.send(['seek', Math.max(0, +s || 0), 'absolute+exact']).catch(() => {}); }
  async seekBy(s) { if (this.conn) await this.send(['seek', +s || 0, 'relative+exact']).catch(() => {}); }
  async setSpeed(x) { if (this.conn) await this.send(['set_property', 'speed', Math.min(4, Math.max(0.25, +x || 1))]).catch(() => {}); }
  // (the memory cache with it: whole for a loop, as in show)
  async setLoop(on) {
    if (!this.conn) return;
    await this.send(['set_property', 'loop-file', on ? 'inf' : 'no']).catch(() => {});
    const cache = CACHE[on && !this.isUrl ? 'loop' : 'once'];
    await this.send(['set_property', 'demuxer-max-bytes', cache]).catch(() => {});
    await this.send(['set_property', 'demuxer-max-back-bytes', cache]).catch(() => {});
  }
  // → { pos, dur, paused } of the file now open (null: nothing open)
  async position() {
    if (!this.conn) return null;
    const [pos, dur, paused, w, h] = await Promise.all([this.get('time-pos'), this.get('duration'), this.get('pause'), this.get('width'), this.get('height')]);
    // lines: the picture as the TV gets it, its shorter side (720 = 720p; a tall Short of 1080×1920 is 1080p too)
    const lines = typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0 ? Math.min(w, h) : 0;
    return { pos: typeof pos === 'number' ? pos : 0, dur: typeof dur === 'number' ? dur : 0, paused: paused === true, lines };
  }
  // the slideshow: the next picture now
  async next() { if (this.conn) await this.send(['playlist-next', 'force']).catch(() => {}); }
  // … the picture before (the last one, from the first: the list loops)
  async prev() { if (this.conn) await this.send(['playlist-prev', 'force']).catch(() => {}); }
  // the YouTube video's title (or the file's name)
  async title() { const t = await this.get('media-title'); return typeof t === 'string' ? t : ''; }
  // how the TV's player is doing (Settings › TV screen): the picture, the decoder, frames dropped, the cache, and
  // its own share of the Pi's processor and memory
  async stats() {
    if (!this.conn) return null;
    const names = ['width', 'height', 'video-format', 'estimated-vf-fps', 'container-fps', 'hwdec-current', 'frame-drop-count',
      'decoder-frame-drop-count', 'demuxer-cache-state', 'video-bitrate', 'idle-active'];
    const v = {};
    await Promise.all(names.map(async (n) => { v[n] = await this.get(n); }));
    const cache = v['demuxer-cache-state'] || {};
    const fps = +v['estimated-vf-fps'] || +v['container-fps'] || 0;
    return {
      playing: v['idle-active'] === false,
      width: +v.width || 0, height: +v.height || 0,
      codec: CODECS[v['video-format']] || (v['video-format'] ? String(v['video-format']).toUpperCase() : ''),
      fps: fps ? Math.round(fps * 10) / 10 : 0,
      hwdec: v['hwdec-current'] && v['hwdec-current'] !== 'no' ? String(v['hwdec-current']) : '',
      dropped: (+v['frame-drop-count'] || 0) + (+v['decoder-frame-drop-count'] || 0),
      cacheMB: Math.round(((+cache['total-bytes'] || 0) / 1048576) * 10) / 10,
      cacheSecs: Math.round(+cache['cache-duration'] || 0),
      kbps: Math.round((+v['video-bitrate'] || 0) / 1000),
      ...this.usage(),
    };
  }
  // the process's processor share (since the last look) and memory — Linux /proc
  usage() {
    const pid = this.proc && this.proc.pid;
    if (!pid || process.platform !== 'linux') return {};
    try {
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      const ticks = (+f[11] || 0) + (+f[12] || 0);                    // utime + stime (fields 14, 15)
      const rss = +(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8')) || [])[1] || 0;
      const now = Date.now(), last = this.lastUse;
      this.lastUse = { pid, ticks, at: now };
      const out = { memMB: Math.round(rss / 1024) };
      if (last && last.pid === pid && now - last.at > 500) {
        const core = ((ticks - last.ticks) / 100) / ((now - last.at) / 1000) * 100;   // % of one core (100 ticks a second)
        out.cpuCore = Math.max(0, Math.round(core));
        out.cpu = Math.max(0, Math.round(core / (os.cpus().length || 1)));            // % of the whole Pi
      }
      return out;
    } catch { return {}; }
  }
  // the sound of videos and YouTube: the card (null: no sound), the volume, mute — kept for the next start too
  async setSound(s = {}) {
    const was = this.sound || {};
    this.sound = { device: s.device || null, volume: vol(s.volume), mute: !!s.mute };
    if (!this.conn) return;
    const n = this.sound;
    if (n.device !== was.device) {
      if (n.device) await this.send(['set_property', 'audio-device', n.device]).catch(() => {});
      await this.send(['set_property', 'aid', n.device ? 'auto' : 'no']).catch(() => {});
    }
    await this.send(['set_property', 'volume', n.volume]).catch(() => {});
    await this.send(['set_property', 'mute', n.mute]).catch(() => {});
  }
  async setLook(look = {}) {
    if (!this.conn) return;
    await this.send(['set_property', 'keepaspect', look.fit !== 'stretch']).catch(() => {});
    await this.send(['set_property', 'panscan', look.fit === 'fill' ? 1 : 0]).catch(() => {});
    await this.send(['set_property', 'video-rotate', rotation(look.rotate)]).catch(() => {});
    // a picture (or a paused video) has no next frame to show the new look on: the frame is drawn again now
    await this.send(['seek', 0, 'relative+exact']).catch(() => {});
  }
}

// no screen: remembers what it would show
class MockScreen extends EventEmitter {
  constructor(opts = {}) { super(); this.fail = opts.fail || ''; this.open = false; this.port = null; this.look = null; this.shown = null; this.starts = 0; this.lastErr = ''; this.sound = null; this.ytFail = ''; this.nexts = 0; }
  running() { return this.open; }
  async start(port, look) {
    if (this.fail) { this.lastErr = this.fail; throw new Error(this.fail); }
    this.open = true; this.port = port; this.look = look; this.shown = null; this.starts++;
  }
  // tests: ytFail — a YouTube link that does not open (yt-dlp's words) · bad — files that do not open (a pattern of their names)
  async show(file, { loop = false, format = '', imageSecs = 0, queue = false, start = 0, speed = 1, paused = false } = {}) {
    if (!this.open) throw new Error('The screen is not open');
    if (isUrl(file) && this.ytFail) throw new Error(`YouTube: ${this.ytFail}`);
    if (this.bad && this.bad.test(file)) throw new Error('The picture could not be opened (unrecognized file format)');
    this.shows = (this.shows || 0) + 1;
    this.shown = file; this.loop = loop === 'playlist' || loop === 'gapless' ? loop : !!loop; this.format = format; this.imageSecs = imageSecs;
    this.queueFile = !!queue; this.pos = queue ? start || 0 : 0; this.dur = queue ? this.fakeDur || 60 : 0; this.speed = queue ? speed : 1; this.paused = !!(queue && paused);
  }
  async blank() { this.shown = null; this.queueFile = false; }
  // tests: the queue's transport
  async setPause(on) { this.paused = !!on; }
  async seekTo(s) { this.pos = Math.max(0, +s || 0); }
  async seekBy(s) { this.pos = Math.max(0, (this.pos || 0) + (+s || 0)); }
  async setSpeed(x) { this.speed = x; }
  async setLoop(on) { this.loop = !!on; }
  // lines: a YouTube link comes in the quality asked for, but at most fakeLines (720: YouTube often sends less than asked)
  async position() {
    if (!(this.open && this.shown)) return null;
    const cap = +((String(this.format || '').match(/height<=\?(\d+)/) || [])[1]) || 1080;
    return { pos: this.pos || 0, dur: this.dur || 0, paused: !!this.paused, lines: isUrl(this.shown) ? Math.min(cap, this.fakeLines || 720) : 0 };
  }
  // tests: the video played to its end
  finish() { this.emit('finished'); }
  // tests: the queue's item stopped with an error after it had opened
  broke(why = 'loading failed') { this.emit('failed', why); }
  async next() { this.nexts++; }
  async prev() { this.prevs = (this.prevs || 0) + 1; }
  async title() { return this.shown && isUrl(this.shown) ? 'A YouTube video' : ''; }
  async stats() {
    if (!this.open) return null;
    const vid = !!this.shown && (isUrl(this.shown) || /\.(mp4|m4v|mov|mkv|webm|avi|ts)$/i.test(this.shown));
    return { playing: !!this.shown, width: this.shown ? 1920 : 0, height: this.shown ? 1080 : 0, codec: this.shown ? (vid ? 'H.264' : 'JPEG') : '',
      fps: vid ? 30 : 0, hwdec: '', dropped: 0, cacheMB: vid ? 12.5 : 0, cacheSecs: vid ? 20 : 0, kbps: vid ? 3500 : 0, memMB: 120, cpu: vid ? 30 : 0, cpuCore: vid ? 120 : 0 };
  }
  async setSound(s = {}) { this.sound = { device: s.device || null, volume: vol(s.volume), mute: !!s.mute }; }
  async setLook(look) { this.look = look; }
  async quit() { this.open = false; this.port = null; this.shown = null; }
  // tests: mpv stopped by itself
  crash(why = 'mpv stopped') { this.open = false; this.port = null; this.shown = null; this.emit('exit', why); }
  // tests: a YouTube video / live stream stopped
  end(why = 'the end') { this.emit('ended', why); }
}

module.exports = { MpvScreen, MockScreen, lookArgs, isBad };
