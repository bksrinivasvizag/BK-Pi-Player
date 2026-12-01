// TV screen (Settings › TV screen): a picture on a TV or monitor on the Pi's HDMI port, chosen by the date.
//
// The pictures are kept only on the Pi's SD card (<music>/TV), added from the page. A picture named after a date
// is shown on that day: 27-11-2026.jpg — also 27-11-26.jpg or 2026-11-27.jpg, and the name may go on after a
// space ("27-11-2026 Murli.jpg"). Days without one show the default picture (the one chosen, else image.* or
// default.*); with no default the screen stays black. The picture changes by itself at midnight.
// A choice from a page or Companion (the default picture, another picture, a black screen) lasts until midnight.
//
// Or videos instead of pictures (mode 'videos', Settings › TV screen › Play videos): kept in <music>/TV/Videos,
// each played in a loop without a break. A video named after a day of the month (1.mp4 … 31.mp4, also "27
// Murli.mp4" or "Day 27.mp4") plays on that day every month; one named after a full date (27-11-2026.mp4) wins on
// that day; days without one play the default video (the one chosen, else video.* or default.*).
//
// Or a YouTube link (mode 'youtube', Settings › TV screen › YouTube link): a video (in a loop), a live stream or a
// playlist (all its videos, then from the start again), with the player's yt-dlp. No internet / a link that does not
// play: the default screen says so, and the link is tried again every minute.
//
// The picture is drawn by its own mpv straight on the HDMI port (engine/screen.js). Videos and YouTube have sound on
// the card chosen (the TV itself by default, through HDMI) — never on a card the music or pre-listen uses (a card
// plays one sound at a time: the music must not go silent). A TV that is plugged in or switched on later is found
// within 10 seconds.
const { EventEmitter } = require('events');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { MockScreen } = require('./engine/screen');
const { makeStart } = require('./tvstart');
const { parseYouTube } = require('./util');
const ytExplain = require('./youtube').explain;

const IMG_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'];
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif' };
const VID_EXT = ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.ts'];
const VID_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo', '.ts': 'video/mp2t' };
// mode: 'pictures' (by date) or 'videos' (by day of the month, in a loop) — what the TV shows while it is on
// start*: the start screen when the Pi is switched on (on / off, seconds, what it shows, the custom text, the QR codes)
//   startShow: 'screen' (the default picture with the text and QR codes) · 'video' (the default video) · 'black'
// startPath: the pictures folder on the start / default screen
// yt*: the YouTube link that plays (ytLink, its title), the links played before (ytLinks: [{ link, title }]), the
//   picture height at most (ytQuality: 1080 / 720 / 480 — less for a slow internet)
// sound (videos and YouTube): 'tv' (the HDMI port the TV is on) · 'off' · a sound card's id (soundName: its name);
//   volume 0…100, mute
// slide*: the slideshow — each picture shows slideSecs seconds, by name or shuffled; slideMusic: the background
//   music ('' none), slideLoop: again and again without a break
// The video player: mode 'queue' (the main one) shows what the queue plays (vplayer.js); the four tabs of Settings ›
// TV screen (pictures, videos, youtube, slideshow) take the screen over until 'Play from the queue' is chosen again.
const DEFAULTS = { enabled: true, mode: 'queue', port: 'auto', fit: 'fit', rotate: 0, defaultName: '', defaultVideo: '', keepDays: 0,
  startOn: true, startSecs: 60, startShow: 'screen', startText: '', startQr: 'key', startPath: true,
  ytLink: '', ytTitle: '', ytLinks: [], ytQuality: 1080, sound: 'tv', soundName: '', volume: 100, mute: false,
  slideSecs: 10, slideOrder: 'name', slideMusic: '', slideLoop: true };
const MODES = ['queue', 'pictures', 'videos', 'youtube', 'slideshow'];
const SLIDE_MIN = 1, SLIDE_MAX = 3600;          // seconds each picture shows
const SLIDE_ORDERS = ['name', 'shuffle'];
const MUSIC_EXT = ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wav'];
const MUSIC_TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.wav': 'audio/wav' };
const MUSIC_LIMIT = 300 * 1024 * 1024;
const isMusic = (name) => !String(name).startsWith('.') && MUSIC_EXT.includes(path.extname(String(name)).toLowerCase());
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const YT_QUALITY = [1080, 720, 480];
const YT_KEEP = 12;                           // links played before, to choose again
// yt-dlp's choice of the YouTube streams: H.264 where there is one (the Pi decodes it best); the sound beside it
// only when the TV plays sound
const ytFormat = (q, sound) => (sound
  ? `bestvideo[height<=?${q}][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=?${q}]+bestaudio/best[height<=?${q}]/best`
  : `bestvideo[height<=?${q}][vcodec^=avc1]/bestvideo[height<=?${q}]/best[height<=?${q}]/best`);
// a YouTube link as the TV plays it: a video (watch / youtu.be / shorts / live / embed), a playlist page, or a
// channel's live stream (youtube.com/@name/live) → { kind: video|list|channel, url } or null
function ytLinkOf(text) {
  const t = String(text || '').trim();
  const p = parseYouTube(t)[0];
  if (p) return p.kind === 'video' ? { kind: 'video', url: `https://www.youtube.com/watch?v=${p.id}` } : { kind: 'list', url: `https://www.youtube.com/playlist?list=${p.id}` };
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/((?:@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+))\/live\/?(?:[?#].*)?$/i.exec(t);
  return m ? { kind: 'channel', url: `https://www.youtube.com/${m[1]}/live` } : null;
}
// "alsa/default:CARD=vc4hdmi0,DEV=0" → "vc4hdmi0" (one card, whatever the device type)
const cardOf = (id) => { const m = /CARD=([^,]+)/.exec(String(id || '')); return m ? m[1] : ''; };
const START_SHOW = ['screen', 'video', 'black'];
const START_MIN = 5, START_MAX = 900;          // the start screen's time: any number of seconds in between
// the QR codes on the start / default screen: key — with the remote key (scan and control: for the first setup, or
// a private hall); nokey — without it (the phone asks for the key: a TV the public sees); off — none.
// (Before: true / false.)
const QR_MODES = ['key', 'nokey', 'off'];
const qrMode = (v) => (v === false ? 'off' : QR_MODES.includes(v) ? v : 'key');
// a link without the remote key: http://192.168.1.50:8080/phone/?k=KEY → http://192.168.1.50:8080/phone/
const withoutKey = (u) => String(u || '').replace(/[?&]k=[^&#]*/, '').replace(/\?$/, '');
const FITS = ['fit', 'fill', 'stretch'];
const ROTATIONS = [0, 90, 180, 270];
const MAX_KEEP = 3650;                        // pictures of past days are removed after … days (0: kept; up to 10 years)
const UPLOAD_LIMIT = 60 * 1024 * 1024;
const VIDEO_LIMIT = 2 * 1024 * 1024 * 1024;   // a video from a page: 2 GB at most
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nextMidnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0);
const isImage = (name) => !String(name).startsWith('.') && IMG_EXT.includes(path.extname(String(name)).toLowerCase());
const stemOf = (name) => path.basename(String(name), path.extname(String(name))).trim();
const isDefaultName = (name) => /^(image|default)$/i.test(stemOf(name));
const isVideo = (name) => !String(name).startsWith('.') && VID_EXT.includes(path.extname(String(name)).toLowerCase());
const isDefaultVideoName = (name) => /^(video|default)$/i.test(stemOf(name));
const secsText = (s) => (s < 60 ? `${s} seconds` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} minute${s > 60 ? 's' : ''}`);
// a pretend HDMI port where there is no real one (the pretend player on a PC)
const PRETEND_PORT = { id: 'HDMI-A-1', card: 0, device: '', status: 'connected', connected: true, mode: '1920x1080', label: 'HDMI0', pretend: true };

// the day in a picture's name → 'YYYY-MM-DD', or null. Day first (27-11-2026, 27-11-26, 27.11.2026, 27_11_2026)
// or year first (2026-11-27). After the date the name may go on after a space, "(" or "_".
function dateOf(name) {
  const stem = stemOf(name);
  let m = /^(\d{1,2})[-_.](\d{1,2})[-_.](\d{4}|\d{2})(?=$|[\s(_])/.exec(stem);
  let y, mo, d;
  if (m) { d = +m[1]; mo = +m[2]; y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; }
  else if ((m = /^(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?=$|[\s(_])/.exec(stem))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return ymd(dt);
}
// a video for a day of the month (every month): "27.mp4", "07.mp4", "27 Murli.mp4", "Day 27.mp4" → 27; not a
// full date (that is dateOf's) → null
function dayOfMonth(name) {
  if (dateOf(name)) return null;
  const m = /^(?:day[\s_-]*)?(\d{1,2})(?=$|[\s(_.-])/i.exec(stemOf(name));
  const n = m ? +m[1] : 0;
  return n >= 1 && n <= 31 ? n : null;
}
// the file really is a video (its first bytes): MP4 / MOV ("ftyp"), MKV / WebM (EBML), AVI, MPEG-TS / -PS
function looksLikeVideo(b) {
  if (!b || b.length < 12) return false;
  const s = (a, z) => b.slice(a, z).toString('latin1');
  return s(4, 8) === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) || (s(0, 4) === 'RIFF' && s(8, 11) === 'AVI')
    || b[0] === 0x47 || (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0xba);
}
// the file really is music (its first bytes): MP3 (ID3 tag or a frame), M4A / AAC (ftyp, ADTS), Ogg, FLAC, WAV
function looksLikeMusic(b) {
  if (!b || b.length < 12) return false;
  const s = (a, z) => b.slice(a, z).toString('latin1');
  return s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || s(4, 8) === 'ftyp' || s(0, 4) === 'OggS' || s(0, 4) === 'fLaC'
    || (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE');
}
// the file really is a picture (its first bytes): JPEG, PNG, GIF, WebP, BMP
function looksLikePicture(b) {
  if (!b || b.length < 12) return false;
  const s = (a, z) => b.slice(a, z).toString('latin1');
  return (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || s(0, 8) === '\x89PNG\r\n\x1a\n' || s(0, 4) === 'GIF8'
    || (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') || s(0, 2) === 'BM';
}
// the Pi's HDMI ports, from the kernel's list of screens: /sys/class/drm/card1-HDMI-A-1/status = connected.
// HDMI-A-1 is the port the Pi calls HDMI0 (next to the power socket), HDMI-A-2 is HDMI1. null: no such list here.
function readPorts(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  const out = [];
  for (const n of names) {
    const m = /^card(\d+)-(HDMI-A-(\d+))$/.exec(n);
    if (!m) continue;
    const read = (f) => { try { return fs.readFileSync(path.join(dir, n, f), 'utf8').trim(); } catch { return ''; } };
    const status = read('status') || 'unknown';
    out.push({ id: m[2], card: +m[1], device: `/dev/dri/card${m[1]}`, status, connected: status === 'connected', mode: (read('modes').split('\n')[0] || '').trim(), label: `HDMI${+m[3] - 1}` });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}
// yt-dlp's words (through mpv) → a short reason
function ytWhy(msg) {
  const m = String(msg || '').replace(/^YouTube:\s*/, '');
  if (/not currently live|is not live|offline|no live stream/i.test(m)) return 'The channel is not live now';
  if (/did not open in time/i.test(m)) return 'The YouTube link did not open in time — slow internet?';
  if (/^(loading failed|unrecognized file format|the link could not be played)$/i.test(m.trim())) return 'The YouTube link could not be played';
  return ytExplain(m);
}
// mpv's own words → what to do about it
function explain(msg) {
  const m = String(msg || '');
  if (/permission denied|EACCES|not permitted/i.test(m)) return 'The player may not use the HDMI port yet — run the installer again (it lets the player use the screen), then restart the player';
  if (/no connected connectors|connector.*not (found|connected)|cannot find connector/i.test(m)) return 'No TV or monitor is connected (or it is switched off)';
  if (/master|busy/i.test(m)) return 'Another program is using the screen (a desktop?) — the TV screen works on Raspberry Pi OS Lite';
  if (/mpv is not (installed|running)|ENOENT/i.test(m)) return 'mpv is not installed — run the installer again';
  return 'The picture could not be shown: ' + (m || 'unknown problem');
}

class Tv extends EventEmitter {
  // opts: cfg, folder (the pictures on the Pi), dataDir (small previews), log, now (tests), drmDir,
  //       pretend (no real HDMI here), makeScreen, ffmpeg,
  //       uptime (seconds since the Pi started), links (→ { phone, page, address, key } for the start screen's QR
  //       codes), syncTime (internet time now), clock (→ { available, synced, rtc, battery }), makeStart (tests),
  //       devices (→ the sound cards [{ id, label }]), soundInUse (→ the cards the music / pre-listen use [{ id, label, what }]),
  //       ytTool ({ ready(), ensure() } — the YouTube tool), cardsFile (/proc/asound/cards: the system default card)
  constructor(opts) {
    super();
    this.cfg = opts.cfg; this.folder = opts.folder; this.musicDir = opts.musicDir || '';
    this.devices = opts.devices || (() => []);
    this.soundInUse = opts.soundInUse || (() => []);
    this.ytTool = opts.ytTool || null;
    this.cardsFile = opts.cardsFile || '/proc/asound/cards';
    this.ytFail = null; this.ytFetch = null; this.ytRetry = null;
    this.soundSig = ''; this.soundNote = ''; this.soundAuto = false; this.soundLabel = ''; this.lent = {}; this.inUseSig = ''; this.soundTimer = null;
    this.videoFolder = path.join(opts.folder, 'Videos');      // the videos (Play videos), beside the pictures
    this.slideFolder = path.join(opts.folder, 'Slideshow');   // the slideshow's own pictures
    this.musicFolder = path.join(this.slideFolder, 'Music');  // … and its background music
    const dataDir = opts.dataDir || path.dirname(opts.folder);
    this.slideList = path.join(dataDir, 'tv-slideshow.m3u');   // the pictures in their order, for the TV's mpv
    this.thumbDir = path.join(dataDir, 'tv-previews');
    this.startDir = path.join(dataDir, 'tv-start');
    this.uptime = opts.uptime || (() => os.uptime());
    this.links = opts.links || (() => null);
    this.syncTime = opts.syncTime || null;
    this.clock = opts.clock || null;
    this.makeStart = opts.makeStart || makeStart;
    this.startUntil = 0; this.startShownAt = 0; this.startErr = ''; this.startTimer = null;
    this.screens = {}; this.making = {}; this.screenGen = 0; this.linkSig = ''; this.picsV = 1; this.lastWait = false;
    this.clockOk = null;              // the Pi's clock can be trusted for "today" (internet time, or a clock chip with a battery)
    this.log = opts.log || (() => {});
    this.now = opts.now || (() => new Date());
    this.drmDir = opts.drmDir || '/sys/class/drm';
    this.pretend = !!opts.pretend;
    this.ffmpeg = opts.ffmpeg || process.env.BKP_FFMPEG || 'ffmpeg';
    this.screen = (opts.makeScreen || (() => new MockScreen()))();
    this.screen.on?.('exit', (why) => this.screenStopped(why));
    this.screen.on?.('ended', (why) => this.ytEnded(why));
    this.screen.on?.('finished', () => this.emit('finished'));      // the queue's video played to its end
    this.queue = opts.queue || null;                                // the video player: current() → what the queue plays now
    // the slideshow's background music: its own mpv with no screen (stopped while nothing needs it)
    this.music = (opts.makeMusic || (() => new MockScreen()))();
    this.musicSig = ''; this.musicErr = ''; this.musicRetry = null;
    this.music.on?.('exit', (why) => {
      this.musicSig = ''; this.musicErr = `The music stopped (${why})`;
      this.log(`tv: the slideshow music stopped — ${why}`);
      clearTimeout(this.musicRetry);
      this.musicRetry = setTimeout(() => this.apply(), 5000); this.musicRetry.unref?.();
    });
    this.cur = { what: 'off' };       // on the screen now: { what: off|today|default|image|blank|none, name, date, held, shown }
    this.err = '';
    this.onPort = ''; this.onState = ''; this.lookSig = ''; this.shownSig = null;
    this.fails = 0; this.retryAt = 0;
    this.applying = null; this.applyAgain = false;
    this.cleanDay = ''; this.thumbsRunning = 0; this.thumbWait = [];
    this.timers = [];
  }
  opts() {
    const o = { ...DEFAULTS, ...this.cfg.get('tv', {}) };
    o.startQr = qrMode(o.startQr);
    if (!MODES.includes(o.mode)) o.mode = 'queue';
    if (!START_SHOW.includes(o.startShow)) o.startShow = 'screen';
    o.startSecs = Math.min(START_MAX, Math.max(START_MIN, Math.round(+o.startSecs) || 60));
    if (!YT_QUALITY.includes(+o.ytQuality)) o.ytQuality = 1080; else o.ytQuality = +o.ytQuality;
    if (!Array.isArray(o.ytLinks)) o.ytLinks = [];
    if (typeof o.sound !== 'string' || !o.sound) o.sound = 'tv';
    o.volume = Number.isFinite(+o.volume) ? Math.min(100, Math.max(0, Math.round(+o.volume))) : 100;
    o.mute = !!o.mute;
    o.slideSecs = Math.min(SLIDE_MAX, Math.max(SLIDE_MIN, Math.round(+o.slideSecs) || 10));
    if (!SLIDE_ORDERS.includes(o.slideOrder)) o.slideOrder = 'name';
    o.slideLoop = o.slideLoop !== false;
    o.slideMusic = typeof o.slideMusic === 'string' ? o.slideMusic : '';
    return o;
  }
  start() {
    fs.mkdirSync(this.folder, { recursive: true });
    const o = this.opts();
    this.checkLinks();
    // the Pi was just switched on: the start screen first, and internet time meanwhile — not with the slideshow: it
    // starts at once (it needs no date). Internet time is asked for all the same, also with the TV screen off or no
    // start screen (the Scheduler needs the clock)
    if (o.enabled && o.startOn && o.mode !== 'slideshow' && this.uptime() < 300) this.beginStart(true);
    else if (this.uptime() < 300) this.bootClock();
    else this.checkClock().then(() => this.apply());
    this.apply();
    const every = (ms, fn) => { const t = setInterval(fn, ms); t.unref?.(); this.timers.push(t); };
    every(10000, () => this.check());           // a TV plugged in / switched on, or unplugged
    every(60000, () => this.minute());          // the date (also after the clock was set), new pictures
    this.armMidnight();
  }
  async stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = []; clearTimeout(this.midTimer); clearTimeout(this.startTimer); clearTimeout(this.ytRetry); clearTimeout(this.soundTimer); clearTimeout(this.musicRetry);
    await this.screen.quit().catch(() => {});
    await this.music.quit().catch(() => {});
  }

  // ---------- the start screen and the default screen ----------
  // Both are the default picture with the custom text and the QR codes (made with ffmpeg: tvstart.js). The start
  // screen shows a minute after power-on (or "Show it on the TV now"); the default screen whenever the default
  // picture shows, with a message line: today's picture not found, or the clock not set yet.
  starting() { return this.startUntil > Date.now(); }
  // a choice (Play from the queue, a picture, black) ends the start screen at once
  endStart() { if (this.starting()) { this.startUntil = 0; clearTimeout(this.startTimer); } }
  links4start() {
    const mode = this.opts().startQr;
    if (mode === 'off') return null;
    let l = null;
    try { l = this.links() || null; } catch { return null; }
    if (!l || mode === 'key') return l;
    return { ...l, page: withoutKey(l.page), phone: withoutKey(l.phone), key: '' };       // the phone asks for the key
  }
  // something on these screens changed (the text, the QR codes, the default picture, the turn, the address)
  screensChanged() { this.screenGen++; }
  // the last line: where the music and the pictures are kept on the Pi's SD card
  pathsLine() { return `${this.musicDir ? `Videos: ${this.musicDir}   ·   ` : ''}Pictures: ${this.folder}`; }
  // kind 'start' | 'default': the picture (made again only when something on it changed)
  screenPicture(kind, note = '') {
    const key = `${kind}|${note}|${this.screenGen}`;
    if (this.making[key]) return this.making[key];
    const gen = this.screenGen;
    this.making[key] = (async () => {
      const o = this.opts(), def = this.defaultFile();
      try {
        const r = await this.makeStart({ dir: this.startDir, name: kind, note, bg: def ? path.join(this.folder, def.name) : '', vertical: o.rotate === 90 || o.rotate === 270,
          fit: o.fit, text: o.startText, links: this.links4start(), folder: o.startPath ? this.pathsLine() : '', ffmpeg: this.ffmpeg });
        this.screens[kind] = { file: r.file, note, gen };
        this.startErr = '';
        if (r.made) this.log(`tv: ${kind} screen made${note ? ` — ${note}` : ''}`);
        return r.file;
      } catch (e) {
        if (e.message !== this.startErr) this.log(`tv: ${e.message}`);
        this.startErr = e.message;
        return '';
      }
    })().finally(() => { delete this.making[key]; });
    return this.making[key];
  }
  startPicture() { return this.screenPicture('start'); }
  // the made picture of a screen when it is up to date; otherwise it is made (and shown when ready) while the
  // plain default picture shows
  screenFile(info, fallback) {
    const s = this.screens[info.kind];
    if (s && s.note === info.note && s.gen === this.screenGen && fs.existsSync(s.file)) return s.file;
    this.screenPicture(info.kind, info.note).then((f) => { if (f) this.apply(); });
    return fallback;
  }
  // the address changed (the network started after the player, a new address): the QR codes follow
  checkLinks() {
    const sig = JSON.stringify(this.links4start());
    if (sig === this.linkSig) return false;
    if (this.linkSig) this.screensChanged();
    this.linkSig = sig;
    return true;
  }
  // boot: also set the clock from internet time meanwhile (a Pi 4 has no clock chip; a Pi 5 only with a battery)
  // just switched on: ask for internet time at once (a Pi 4 has no clock chip; the time service alone can take many
  // minutes to try again — seen: 22 minutes), then look whether the clock is right
  bootClock() {
    return (async () => {
      if (this.syncTime) { try { const r = await this.syncTime(); this.log(`tv: internet time — ${r.ok ? r.msg : r.error}`); } catch {} }
      await this.checkClock();
      this.apply();
    })();
  }
  beginStart(boot = false) {
    const o = this.opts();
    clearTimeout(this.startTimer);
    // counted from when it is on the TV (a just-started Pi takes a while to open the screen); at most 30 s more
    this.startShownAt = 0;
    this.armStart((o.startSecs + 30) * 1000);
    this.startPicture().then(() => this.apply());
    if (boot) {
      this.log(`tv: the Pi was just switched on — start screen for ${o.startSecs} s`);
      this.bootClock();
      // the address may come a moment later (the network starting): the QR codes follow
      const again = setInterval(() => { if (!this.starting()) return clearInterval(again); if (this.checkLinks()) this.apply(); }, 10000);
      again.unref?.();
    }
    this.emit('change');
  }
  armStart(ms) {
    clearTimeout(this.startTimer);
    this.startUntil = Date.now() + ms;
    this.startTimer = setTimeout(() => { this.startUntil = 0; this.checkClock().then(() => this.apply()); }, ms);
    this.startTimer.unref?.();
  }
  // "today" needs a right clock: internet time, or a clock chip with a battery. Until then the default picture
  // shows (a Pi without either starts with the time it was switched off).
  // (or set by hand from a phone / the page: Settings › This Pi, or the "set the clock" message)
  async checkClock() {
    if (this.clockOk === true || !this.clock) { if (!this.clock) this.clockOk = true; return this.clockOk; }
    try {
      const c = await this.clock();
      const ok = !c.available || c.synced || c.manual || (c.rtc && c.battery !== null && c.battery > 2);
      if (ok && this.clockOk === false) this.log('tv: the clock is right now — the picture of the day');
      this.clockOk = !!ok;
    } catch { this.clockOk = true; }
    this.waitChanged();
    return this.clockOk;
  }
  // the clock was just set (by hand, or internet time): today's picture at once
  clockChanged() {
    if (this.clockOk !== true) this.clockOk = null;
    return this.checkClock().then(() => { this.armMidnight(); return this.apply(); }).then(() => this.emit('change'));
  }
  // the pages ask for the time (no internet since the Pi started, and no clock chip with a battery): after the
  // first two minutes — internet time usually comes within seconds of the network
  clockWaiting() { return this.clockOk === false && this.uptime() > 120; }
  waitChanged() {
    const w = this.clockWaiting();
    if (w !== this.lastWait) { this.lastWait = w; this.emit('change'); }
  }
  // the router gave the Pi a new address (Settings › Network › automatic): the start screen shows it for its
  // time, so the new address can be read on the TV (and its QR codes scanned)
  netChanged() {
    const o = this.opts();
    this.checkLinks();
    if (!o.enabled || o.startQr === 'off' || o.mode === 'slideshow') return Promise.resolve();     // (the slideshow goes on)
    this.log('tv: a new network address — the start screen shows it');
    this.beginStart(false);
    return this.apply();
  }
  armMidnight() {
    clearTimeout(this.midTimer);
    const n = this.now();
    const ms = Math.min(nextMidnight(n) - n + 1000, 6 * 3600000);       // set again at least every 6 hours (the clock may change)
    this.midTimer = setTimeout(() => { this.apply(); this.armMidnight(); }, ms);
    this.midTimer.unref?.();
  }
  minute() {
    // the clock is looked at also while the TV screen is disabled (the pages' "set the Pi's clock" bar)
    if (this.clockOk === false) this.checkClock().then(() => { if (this.opts().enabled) this.apply(); });
    this.waitChanged();
    // disabled (a Pi that only plays audio): nothing else — no screen, no pictures made, no checks
    if (!this.opts().enabled) { if (this.screen.running()) this.apply(); return; }
    this.checkLinks();
    this.apply();
    const today = ymd(this.now());
    if (this.cleanDay !== today) { this.cleanDay = today; this.cleanup().catch(() => {}); }
  }
  check() {
    if (!this.opts().enabled) return;
    const sig = JSON.stringify((this.ports() || []).map(p => [p.id, p.status, p.mode]));
    if (this.portSig !== undefined && sig !== this.portSig) { this.retryAt = 0; this.fails = 0; }   // try again at once
    this.portSig = sig;
    this.apply();
    // a YouTube playlist: the title of the video playing now
    if (this.cur.youtube && this.cur.shown && this.cur.kind === 'list' && this.screen.title) {
      this.screen.title().then((t) => { if (t && t !== this.cur.name && this.cur.youtube) { this.cur = { ...this.cur, name: t }; this.emit('change'); } }).catch(() => {});
    }
  }

  // ---------- the pictures ----------
  files() {
    let ents;
    try { ents = fs.readdirSync(this.folder, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of ents) {
      if (!e.isFile() || !isImage(e.name)) continue;
      let st; try { st = fs.statSync(path.join(this.folder, e.name)); } catch { continue; }
      out.push({ name: e.name, date: dateOf(e.name), isDefault: isDefaultName(e.name), size: st.size, mtime: st.mtimeMs });
    }
    return out;
  }
  defaultFile(files = this.files(), o = this.opts()) {
    const chosen = o.defaultName && files.find(f => f.name === o.defaultName);
    if (chosen) return chosen;
    const rank = (f) => (/^image$/i.test(stemOf(f.name)) ? 0 : 1);
    return files.filter(f => f.isDefault).sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime)[0] || null;
  }
  dayFile(date, files = this.files()) { return files.filter(f => f.date === date).sort((a, b) => b.mtime - a.mtime)[0] || null; }

  // ---------- the videos (Play videos) ----------
  videoFiles() {
    let ents;
    try { ents = fs.readdirSync(this.videoFolder, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of ents) {
      if (!e.isFile() || !isVideo(e.name)) continue;
      let st; try { st = fs.statSync(path.join(this.videoFolder, e.name)); } catch { continue; }
      out.push({ name: e.name, date: dateOf(e.name), day: dayOfMonth(e.name), isDefault: isDefaultVideoName(e.name), size: st.size, mtime: st.mtimeMs });
    }
    return out;
  }
  defaultVideoFile(files = this.videoFiles(), o = this.opts()) {
    const chosen = o.defaultVideo && files.find(f => f.name === o.defaultVideo);
    if (chosen) return chosen;
    const rank = (f) => (/^video$/i.test(stemOf(f.name)) ? 0 : 1);
    return files.filter(f => f.isDefault).sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime)[0] || null;
  }
  // the video for a date: one named after that date, else the one for that day of the month
  videoFor(date, files = this.videoFiles()) {
    const newest = (list) => list.sort((a, b) => b.mtime - a.mtime)[0] || null;
    return newest(files.filter(f => f.date === date)) || newest(files.filter(f => f.day === +date.slice(8, 10)));
  }
  // ---------- the slideshow ----------
  // its pictures, by name (1, 2, … 10 in that order); its music files
  slideFiles() {
    let ents;
    try { ents = fs.readdirSync(this.slideFolder, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of ents) {
      if (!e.isFile() || !isImage(e.name)) continue;
      let st; try { st = fs.statSync(path.join(this.slideFolder, e.name)); } catch { continue; }
      out.push({ name: e.name, size: st.size, mtime: st.mtimeMs });
    }
    return out.sort((a, b) => byName(a.name, b.name));
  }
  musicFiles() {
    let ents;
    try { ents = fs.readdirSync(this.musicFolder, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of ents) {
      if (!e.isFile() || !isMusic(e.name)) continue;
      let st; try { st = fs.statSync(path.join(this.musicFolder, e.name)); } catch { continue; }
      out.push({ name: e.name, size: st.size, mtime: st.mtimeMs });
    }
    return out.sort((a, b) => byName(a.name, b.name));
  }
  // the music chosen, if it is still there
  slideMusicFile(o = this.opts()) { return o.slideMusic ? this.musicFiles().find(f => f.name === o.slideMusic) || null : null; }
  // the slideshow (no date needed); black / the default picture until midnight; no pictures: the default screen says so
  pickSlides(now, o, dflt) {
    const h = this.hold(now);
    if (h && h.what === 'blank') return { what: 'blank', held: true };
    if (h && h.what === 'default') return dflt('', { held: true });
    const slides = this.slideFiles();
    if (!slides.length) return dflt('No slideshow pictures yet — add them in Settings › TV screen › Slideshow', { noSlides: true });
    return { what: 'slides', name: `${slides.length} picture${slides.length === 1 ? '' : 's'}, ${secsText(o.slideSecs)} each`, slideshow: true, count: slides.length, first: slides[0].name, slides };
  }
  // the list of pictures for the TV's mpv (an m3u file), by name or shuffled → its signature (changed: shown anew)
  writeSlideList(slides, o) {
    const list = slides.map(f => f.name);
    if (o.slideOrder === 'shuffle') for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    fs.mkdirSync(path.dirname(this.slideList), { recursive: true });
    fs.writeFileSync(this.slideList, '#EXTM3U\n' + list.map(n => path.join(this.slideFolder, n)).join('\n') + '\n');
  }
  slideSig(slides, o) { return `slides|${o.slideSecs}|${o.slideOrder}|` + slides.map(f => `${f.name}:${Math.round(f.mtime)}:${f.size}`).join('/'); }
  // the background music: on while the slideshow is on the TV (with the sound card free); stopped otherwise — its
  // mpv quits, so nothing holds the card or uses memory
  async musicFor(want, o, sp) {
    const f = want.slideshow && want.shown !== false ? this.slideMusicFile(o) : null;
    if (!f || !sp.device) {
      if (this.music.running()) { await this.music.quit().catch(() => {}); this.log('tv: slideshow music stopped'); }
      this.musicSig = '';
      return;
    }
    try {
      if (!this.music.running()) { this.musicSig = ''; await this.music.start(null, {}); }
      await this.music.setSound({ device: sp.device, volume: o.volume, mute: o.mute });
      const file = path.join(this.musicFolder, f.name);
      const sig = `${file}|${Math.round(f.mtime)}|${f.size}|${o.slideLoop}`;
      if (sig !== this.musicSig) {
        await this.music.show(file, { loop: o.slideLoop ? 'gapless' : false });
        this.musicSig = sig; this.musicErr = '';
        this.log(`tv: slideshow music — ${f.name}${o.slideLoop ? ' (again and again)' : ''}`);
      }
    } catch (e) {
      this.musicSig = '';
      if (this.musicErr !== e.message) this.log(`tv: slideshow music — ${e.message}`);
      this.musicErr = e.message;
      await this.music.quit().catch(() => {});
    }
  }

  // a choice from a page / Companion; it ends at midnight
  hold(now = this.now()) {
    const h = this.cfg.get('tvHold', null);
    if (!h) return null;
    if (now.getTime() >= h.until) { this.cfg.set({ tvHold: null }); return null; }
    return h;
  }
  // what should be on the screen now
  pick(now = this.now(), files = this.files()) {
    const o = this.opts();
    if (!o.enabled) return { what: 'off' };
    const def = this.defaultFile(files, o);
    // the default screen (the default picture with the text and QR codes; a dark one without a default picture)
    const dflt = (note, extra = {}) => ({ what: def ? 'default' : 'none', name: def ? def.name : '', info: { kind: 'default', note }, ...extra });
    // the start screen (made a moment after it began: until then the plain default picture) — or, as chosen, the
    // default video or a black screen
    if (this.starting()) {
      if (o.startShow === 'black') return { what: 'start', name: '', blank: true };
      const v = o.startShow === 'video' ? this.defaultVideoFile(undefined, o) : null;
      if (v) return { what: 'start', name: v.name, video: true };
      return { what: 'start', name: def ? def.name : '', info: { kind: 'start', note: '' } };
    }
    if (o.mode === 'queue') return this.pickQueue(dflt);
    if (o.mode === 'videos') return this.pickVideo(now, dflt);
    if (o.mode === 'youtube') return this.pickYoutube(now, o, dflt);
    if (o.mode === 'slideshow') return this.pickSlides(now, o, dflt);
    const h = this.hold(now);
    if (h && h.what === 'blank') return { what: 'blank', held: true };
    if (h && h.what === 'default') return dflt('', { held: true });
    if (h && h.what === 'image') { const f = files.find(x => x.name === h.name); if (f) return { what: 'image', name: f.name, date: f.date || '', held: true }; }
    // the clock is not right yet (no internet time since the Pi started): "today" is not known
    if (this.clockOk === false) return dflt('Today’s date is not known (no internet) — set the Pi’s clock from a phone', { waitClock: true });
    const day = ymd(now), today = this.dayFile(day, files);
    if (today) return { what: 'today', name: today.name, date: today.date };
    return dflt(`Today’s picture not found (${day.split('-').reverse().join('-')})`, { missing: day });
  }
  // the video player's queue: the item playing now (a video, a picture, a YouTube link), a black screen on demand,
  // or the default screen while nothing plays
  pickQueue(dflt) {
    const c = this.queue && this.queue.current();
    if (!c) return dflt('Nothing is playing — add videos to the queue', { queueIdle: true });
    if (c.black) return { what: 'blank', queue: true, held: true };
    return { what: 'queue', queue: true, name: c.name, file: c.file, kind: c.kind, seq: c.seq, start: c.start || 0, speed: c.speed || 1,
      paused: !!c.paused, loop: !!c.loop, video: c.kind === 'video', youtube: false };
  }
  // videos: the video of the day in a loop, else the default video; neither: the default screen says so
  pickVideo(now, dflt) {
    const files = this.videoFiles(), dv = this.defaultVideoFile(files);
    const vid = (f, what, extra = {}) => ({ what, name: f.name, date: f.date || '', day: f.day || 0, video: true, ...extra });
    const h = this.hold(now);
    if (h && h.what === 'blank') return { what: 'blank', held: true };
    if (h && h.what === 'default' && dv) return vid(dv, 'default', { held: true });
    if (h && h.what === 'video') { const f = files.find(x => x.name === h.name); if (f) return vid(f, 'image', { held: true }); }
    const day = ymd(now), dmy = day.split('-').reverse().join('-');
    // the clock is not right yet: the default video (the date is not known)
    if (this.clockOk === false) return dv ? vid(dv, 'default', { waitClock: true, note: 'Today’s date is not known (no internet)' }) : dflt('Today’s date is not known (no internet) — set the Pi’s clock from a phone', { waitClock: true });
    const today = this.videoFor(day, files);
    if (today) return vid(today, 'today');
    return dv ? vid(dv, 'default', { missing: day, note: `Today’s video not found (${dmy})` }) : dflt(`Today’s video not found (${dmy})`, { missing: day });
  }
  // YouTube: the link (a video in a loop, a live stream, a playlist again and again); no link, no tool yet, or it
  // did not play a moment ago: the default screen says so (tried again every minute)
  pickYoutube(now, o, dflt) {
    const h = this.hold(now);
    if (h && h.what === 'blank') return { what: 'blank', held: true };
    if (h && h.what === 'default') return dflt('', { held: true });
    const yt = ytLinkOf(o.ytLink);
    if (!yt) return dflt('No YouTube link yet — paste one in Settings › TV screen', { noLink: true });
    if (this.ytTool && !this.ytTool.ready()) {
      if (!this.ytFetch) {
        this.log('tv: getting the YouTube tool (yt-dlp) for the YouTube link');
        this.ytFetch = Promise.resolve().then(() => this.ytTool.ensure())
          .then(() => { this.ytFetch = null; this.apply(); }, (e) => { this.ytFetch = null; this.ytFailed(o.ytLink, `Could not get the YouTube tool (${e.message})`); });
      }
      return dflt('Getting the YouTube tool — the first time only, a minute or two', { ytWait: true });
    }
    if (this.ytFail && this.ytFail.link === o.ytLink && Date.now() < this.ytFail.until) return dflt(`${this.ytFail.why} — trying again in a minute`, { ytWait: true });
    return { what: 'youtube', name: o.ytTitle || '', url: yt.url, kind: yt.kind, youtube: true };
  }
  // the link did not play (no internet, a private video, a channel not live now): the default screen says why,
  // and the link is tried again in a minute
  ytFailed(link, why, ms = 60000) {
    if (!this.ytFail || this.ytFail.why !== why) this.log(`tv: YouTube — ${why}`);
    this.ytFail = { link, why, until: Date.now() + ms };
    clearTimeout(this.ytRetry);
    this.ytRetry = setTimeout(() => this.apply(), ms + 500);
    this.ytRetry.unref?.();
    this.shownSig = null;
    this.apply();
  }
  // a YouTube video / live stream stopped by itself (the stream ended, the internet went away): again in a moment
  ytEnded(why) {
    if (!this.cur.youtube || !this.cur.shown) return;
    this.ytFailed(this.opts().ytLink, /end/i.test(why) ? 'The YouTube video stopped' : `The YouTube video stopped (${ytWhy(why)})`, 15000);
  }
  // played: its title is kept with the link (the links played before, to choose again)
  rememberLink(link, title) {
    const o = this.opts();
    const list = [{ link, title: title || '' }, ...o.ytLinks.filter(l => l && l.link !== link)].slice(0, YT_KEEP);
    this.cfg.set({ tv: { ...o, ytLinks: list, ...(o.ytLink === link && title ? { ytTitle: title } : {}) } });
  }

  // ---------- the screen ----------
  ports() {
    const real = readPorts(this.drmDir);
    if (real && real.length) return real;
    return this.pretend ? [PRETEND_PORT] : real;
  }
  portFor(o, ports) {
    if (o.port === 'auto') return ports.find(p => p.connected) || null;
    const p = ports.find(x => x.id === o.port);
    return p && p.status !== 'disconnected' ? p : null;
  }
  // ---------- the sound (videos and YouTube) ----------
  // the card ALSA plays "default" on: the first card in /proc/asound/cards
  defaultCard() {
    if (this.defCard && Date.now() - this.defCard.at < 30000) return this.defCard.name;
    let name = 'default';
    try {
      const m = /^\s*\d+\s+\[([^\]\s]+)\s*\]/m.exec(fs.readFileSync(this.cardsFile, 'utf8'));
      if (m) name = m[1];
    } catch {}
    this.defCard = { name, at: Date.now() };
    return name;
  }
  // one key per sound card, whatever the device type ('default' / 'auto': the system default card)
  cardKey(id) {
    const s = String(id || 'default');
    return cardOf(s) || (s === 'default' || s === 'auto' ? this.defaultCard() : s);
  }
  // the TV's own sound: the HDMI port it is on (HDMI-A-1 → the card vc4hdmi0)
  tvCard(port) {
    const m = /^HDMI-A-(\d)$/.exec(port ? port.id : 'HDMI-A-1');
    const n = m ? +m[1] - 1 : 0;
    return { n, dev: (this.devices() || []).find(d => cardOf(d.id) === `vc4hdmi${n}`) || null };
  }
  // where the sound of videos and YouTube goes now → { device (null: none), label, note, auto }
  // auto: muted by itself — the music, pre-listen or a phone uses that card now (a card plays one sound at a time)
  soundPlan(o = this.opts(), port = null) {
    const none = (note = '', auto = false, label = '') => ({ device: null, label, note, auto });
    if (o.mode === 'pictures' || o.sound === 'off') return none();          // (the queue, videos, YouTube and the slideshow's music have sound)
    const list = this.devices() || [];
    let d;
    if (o.sound === 'tv') {
      const t = this.tvCard(port);
      if (!t.dev) return none(this.pretend ? '' : `The TV’s sound (HDMI${t.n}) was not found — choose a sound card`);
      d = t.dev;
    } else if (o.sound === 'default') d = { id: 'auto', label: 'System default' };
    else {
      d = list.find(x => x.id === o.sound) || list.find(x => cardOf(x.id) && cardOf(x.id) === cardOf(o.sound)) || (o.soundName && list.find(x => x.label === o.soundName));
      if (!d) return none(`“${o.soundName || o.sound}” is not connected — no sound`);
    }
    const key = this.cardKey(d.id);
    let busy = null;
    try { busy = (this.soundInUse() || []).find(u => this.cardKey(u.id) === key) || null; } catch {}
    if (!busy && (this.lent[key] || 0) > Date.now()) busy = { what: 'music' };
    if (busy) return none(busy.what === 'phone' ? `Muted while a phone plays through the Pi on “${d.label}”` : busy.what === 'pre-listen' ? `Muted while pre-listen plays on “${d.label}”` : `Muted while the music plays on “${d.label}”`, true, d.label);
    return { device: d.id, label: d.label, note: '', auto: false };
  }
  // the player is about to open a sound card (a song, pre-listen, a phone): the TV lets go of it first, if its
  // videos play there
  async letGo(id) {
    const key = this.cardKey(id);
    this.lent[key] = Date.now() + 15000;               // not taken back while the song opens
    let freed = false;
    const s = this.screen.sound;
    if (s && s.device && this.cardKey(s.device) === key) { await this.screen.setSound({ ...s, device: null }); freed = true; }
    // the slideshow's music: it stops (its mpv quits) and starts again when the player has stopped (soundCheck)
    const m = this.music.sound;
    if (this.music.running() && m && m.device && this.cardKey(m.device) === key) {
      await this.music.quit().catch(() => {}); this.musicSig = ''; freed = true;
      this.log('tv: slideshow music stopped while the player uses that sound card');
    }
    if (!freed) return false;
    this.soundSig = ''; this.soundAuto = true;
    this.log(`tv: sound off while the player uses ${id}`);
    await new Promise(r => setTimeout(r, 300));         // the card closes
    this.emit('change');
    return true;
  }
  // the player started / stopped (pages' updates): the TV's sound follows a moment later
  soundCheck() {
    const o = this.opts();
    if (!o.enabled || o.mode === 'pictures') return;
    let sig = '';
    try { sig = JSON.stringify((this.soundInUse() || []).map(u => this.cardKey(u.id))); } catch {}
    if (sig === this.inUseSig) return;
    this.inUseSig = sig;
    clearTimeout(this.soundTimer);
    this.soundTimer = setTimeout(() => this.apply(), 1500);
    this.soundTimer.unref?.();
  }

  // one at a time; asked again while running: once more at the end
  apply() {
    if (this.applying) { this.applyAgain = true; return this.applying; }
    this.applying = (async () => {
      do { this.applyAgain = false; await this.doApply().catch((e) => this.log(`tv: ${e.stack || e}`)); } while (this.applyAgain);
    })().finally(() => {
      this.applying = null;
      if (this.applyAgain) this.apply();      // asked for in the moment between the last run and here: not lost
    });
    return this.applying;
  }
  async doApply() {
    const before = JSON.stringify(this.brief());
    const o = this.opts();
    let sp = { device: null };          // where sound goes now (videos, YouTube, the slideshow's music)
    if (!o.enabled) {
      // disabled: the TV's own mpv stops (its memory and processor time are free) and nothing waits to try again
      if (this.screen.running()) { await this.screen.quit().catch(() => {}); this.log('tv: disabled — the TV screen’s player stopped'); }
      this.onPort = ''; this.shownSig = null; this.err = ''; this.cur = { what: 'off' };
      this.startUntil = 0; clearTimeout(this.startTimer); clearTimeout(this.ytRetry); clearTimeout(this.soundTimer);
      this.ytFail = null; this.soundSig = ''; this.soundNote = ''; this.soundAuto = false;
    } else {
      const want = this.pick();
      const ports = this.ports() || [];
      const port = this.portFor(o, ports);
      if (!port) {
        if (this.screen.running()) await this.screen.quit().catch(() => {});
        this.onPort = ''; this.shownSig = null;
        const named = ports.find(p => p.id === o.port);
        this.err = !ports.length ? 'This Pi has no HDMI port the player can use'
          : named ? `Nothing is connected to ${named.label} (or the TV is switched off)` : o.port !== 'auto' ? `This Pi has no port ${o.port}` : 'No TV or monitor is connected (or it is switched off)';
        this.cur = { ...want, shown: false };
      } else if (!this.screen.running() && Date.now() < this.retryAt) {
        this.cur = { ...want, shown: false };       // it failed a moment ago: tried again a little later
      } else {
        const look = { fit: o.fit, rotate: o.rotate };
        const state = `${port.status}|${port.mode}`;
        // the sound of videos and YouTube: the card chosen — off while the player uses it (kept for a new start too).
        // The slideshow's pictures have none: its music plays from its own mpv (musicFor)
        sp = this.soundPlan(o, port);
        this.soundNote = sp.note; this.soundAuto = sp.auto; this.soundLabel = sp.label || '';
        const sdev = want.slideshow ? null : sp.device;
        const ss = JSON.stringify([sdev, o.volume, o.mute]);
        if (ss !== this.soundSig) {
          await this.screen.setSound({ device: sdev, volume: o.volume, mute: o.mute }).catch(() => {});
          this.soundSig = ss;
        }
        try {
          // a new port, or the TV was plugged in again / changed its screen size: the screen opens again
          if (!this.screen.running() || this.onPort !== port.id || this.onState !== state) {
            await this.screen.start(port, look);
            this.onPort = port.id; this.onState = state; this.lookSig = JSON.stringify(look); this.shownSig = null;
            this.log(`tv: screen open on ${port.label} (${port.id}${port.mode ? ', ' + port.mode : ''})`);
          } else if (this.lookSig !== JSON.stringify(look)) {
            await this.screen.setLook(look); this.lookSig = JSON.stringify(look);
          }
          // a video plays in a loop (from the videos folder); a black start screen shows nothing; a YouTube link
          // (a video in a loop, a playlist again and again, a live stream as it comes)
          let file, sig = '';
          if (want.queue && want.file) {
            // the queue's item: a new one (or the same again: seq) opens at its start point, with its own speed
            file = want.file;
            sig = `q|${want.seq}|${file}`;
          } else if (want.youtube) {
            file = want.url;
            sig = `yt|${want.url}|${o.ytQuality}|${o.sound !== 'off'}`;
          } else if (want.slideshow) {
            // the slideshow: its pictures as a list, each for its seconds, again and again (a new picture, another
            // time or order: the list anew)
            file = this.slideList;
            sig = this.slideSig(want.slides, o);
          } else {
            const plain = want.blank || !want.name ? '' : path.join(want.video ? this.videoFolder : this.folder, want.name);
            file = want.info ? this.screenFile(want.info, plain) : plain;
            if (file) { try { const st = fs.statSync(file); sig = `${file}|${st.mtimeMs}|${st.size}`; } catch { sig = file; } }
          }
          if (sig !== this.shownSig) {
            if (want.queue && want.file) {
              this.cur = { ...want, shown: false, opening: true }; this.emit('change');
              const url = /^https?:\/\//i.test(file);
              await this.screen.show(file, { queue: true, start: want.start, speed: want.speed, paused: want.paused, loop: want.loop ? 'file' : false,
                ...(url ? { format: ytFormat(o.ytQuality, o.sound !== 'off') } : {}) });
              this.emit('opened', want.seq);
            } else if (want.youtube) {
              this.log(`tv: YouTube — ${want.url}`);
              this.cur = { ...want, shown: false, opening: true }; this.emit('change');
              await this.screen.show(file, { loop: want.kind === 'list' ? 'playlist' : want.kind === 'video' ? 'file' : false, format: ytFormat(o.ytQuality, o.sound !== 'off') });
              this.ytFail = null;
              const title = await this.screen.title().catch(() => '');
              if (title && title !== file) { want.name = title; if (want.kind !== 'list') this.rememberLink(o.ytLink, title); }
            } else if (want.slideshow) {
              this.writeSlideList(want.slides, o);
              await this.screen.show(file, { loop: 'playlist', imageSecs: o.slideSecs });
              this.log(`tv: slideshow — ${want.slides.length} picture(s), ${o.slideSecs} s each${o.slideOrder === 'shuffle' ? ', shuffled' : ''}`);
            } else if (file) await this.screen.show(file, { loop: !!want.video });
            else await this.screen.blank();
            this.shownSig = sig;
          } else if (want.youtube && this.cur.youtube && this.cur.name) want.name = this.cur.name;
          this.cur = { ...want, shown: true }; this.err = ''; this.fails = 0; this.retryAt = 0;
          // the start screen is on the TV now: its minute starts
          if (want.what === 'start' && !this.startShownAt) { this.startShownAt = Date.now(); this.armStart(o.startSecs * 1000); }
        } catch (e) {
          // the YouTube link did not play: the screen stays open — the default screen says why (again in a minute)
          if (want.youtube && /^YouTube:/.test(e.message) && this.screen.running()) {
            this.shownSig = null; this.cur = { ...want, shown: false };
            this.ytFailed(o.ytLink, ytWhy(e.message));
            if (JSON.stringify(this.brief()) !== before) this.emit('change');
            return;
          }
          this.fails++;
          this.retryAt = Date.now() + Math.min(300000, 10000 * 2 ** (this.fails - 1));    // 10 s, 20 s, 40 s … 5 min
          const why = explain(e.message);
          if (why !== this.err) this.log(`tv: ${why} (${e.message})`);
          this.err = why;
          await this.screen.quit().catch(() => {});
          this.onPort = ''; this.shownSig = null;
          this.cur = { ...want, shown: false };
        }
      }
    }
    // the slideshow's background music follows what is on the TV (and the sound card)
    await this.musicFor(this.cur, o, sp);
    if (JSON.stringify(this.brief()) !== before) this.emit('change');
  }
  // mpv stopped by itself: opened again (after a short wait)
  screenStopped(why) {
    this.onPort = ''; this.shownSig = null;
    this.fails++; this.retryAt = Date.now() + Math.min(300000, 5000 * 2 ** (this.fails - 1));
    this.err = explain(why);
    this.log(`tv: the screen stopped — ${why}`);
    this.cur = { ...this.cur, shown: false };
    this.emit('change');
  }
  // for the pages' state (and Companion)
  // what 'start': the start screen; note: why the default picture shows instead of today's
  // v: changes when pictures are added or removed (lists of the pictures — phone remote, Companion — read again)
  // mode: pictures | videos; video: a video plays now (in a loop)
  brief() {
    const o = this.opts();
    if (!o.enabled) return { on: false, what: 'off', name: '', held: false, shown: false, error: '', v: this.picsV, mode: o.mode };
    const note = (this.cur.info && this.cur.info.note) || this.cur.note || '';
    // the sound of videos and YouTube: mute (chosen), auto (off by itself: the player uses that card), why none
    const sound = o.mode === 'pictures' ? {} : { mute: o.mute, sound: o.sound !== 'off', autoMuted: !!this.soundAuto, ...(this.soundNote ? { soundNote: this.soundNote } : {}) };
    return { on: true, what: this.cur.what || 'none', name: this.cur.name || '', held: !!this.cur.held, shown: !!this.cur.shown, error: this.err || '', v: this.picsV,
      mode: o.mode, video: !!this.cur.video, ...(this.cur.queue ? { queue: true } : {}), ...sound,
      ...(this.cur.youtube ? { youtube: true, link: this.cur.url || '', opening: !!this.cur.opening } : {}),
      // the slideshow: its first picture (a small copy for the pages), the music playing now
      ...(this.cur.slideshow ? { slideshow: true, first: this.cur.first || '', music: this.musicSig ? o.slideMusic : '' } : {}),
      ...(note ? { note } : {}),
      ...(this.cur.what === 'start' ? { left: Math.max(0, Math.round((this.startUntil - Date.now()) / 1000)) } : {}) };
  }

  // ---------- Settings › TV screen ----------
  info() {
    const o = this.opts(), now = this.now(), files = this.files();
    const def = this.defaultFile(files, o);
    const today = ymd(now);
    const days = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const f = this.dayFile(ymd(d), files);
      days.push({ date: ymd(d), day: d.getDay(), name: f ? f.name : '', mtime: f ? Math.round(f.mtime) : 0 });
    }
    // the default first, then today and the coming days, then past days (newest first), then the rest
    const order = (f) => (def && f.name === def.name ? [0, ''] : f.date && f.date >= today ? [1, f.date] : f.date ? [2, f.date] : [3, f.name.toLowerCase()]);
    const list = files.map(f => ({ name: f.name, date: f.date || '', isDefault: !!(def && f.name === def.name), size: f.size, mtime: Math.round(f.mtime) }))
      .sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || (x[0] === 2 ? y[1].localeCompare(x[1]) : x[1].localeCompare(y[1])); });
    const hold = this.hold(now);
    // the videos: day 1 … 31 of every month (and the video that plays today), the default, every video
    const vfiles = this.videoFiles(), dv = this.defaultVideoFile(vfiles, o);
    const vday = (n) => vfiles.filter(f => f.day === n).sort((a, b) => b.mtime - a.mtime)[0] || null;
    const videoDays = Array.from({ length: 31 }, (_, i) => { const f = vday(i + 1); return { day: i + 1, name: f ? f.name : '', mtime: f ? Math.round(f.mtime) : 0 }; });
    const vToday = this.videoFor(today, vfiles);
    const vorder = (f) => (dv && f.name === dv.name ? [0, 0, ''] : f.date ? [1, 0, f.date] : f.day ? [2, f.day, ''] : [3, 0, f.name.toLowerCase()]);
    const videos = vfiles.map(f => ({ name: f.name, date: f.date || '', day: f.day || 0, isDefault: !!(dv && f.name === dv.name), size: f.size, mtime: Math.round(f.mtime) }))
      .sort((a, b) => { const x = vorder(a), y = vorder(b); return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]); });
    return {
      ok: true, ...o, folder: this.folder, videoFolder: this.videoFolder, musicDir: this.musicDir, today, now: this.brief(), defaultFile: def ? def.name : '',
      hold: hold ? { what: hold.what, name: hold.name || '' } : null,
      ports: (this.ports() || []).map(p => ({ id: p.id, label: p.label, status: p.status, mode: p.mode, pretend: !!p.pretend })),
      days, files: list.slice(0, 500), count: list.length,
      videoDays, videos: videos.slice(0, 500), videoCount: videos.length, defaultVideoFile: dv ? dv.name : '', videoToday: vToday ? vToday.name : '',
      startErr: this.startErr, clockOk: this.clockOk !== false, startLimits: [START_MIN, START_MAX],
      // YouTube: the links played before; the qualities. Sound: the cards to choose from, the TV's own, where it plays now
      ytQualities: YT_QUALITY, ytFail: this.ytFail && this.ytFail.link === o.ytLink && Date.now() < this.ytFail.until ? this.ytFail.why : '',
      soundCards: (this.devices() || []).map(d => ({ id: d.id, label: d.label })), tvSound: this.tvSoundLabel(),
      soundNow: { label: this.soundLabel, note: this.soundNote, auto: !!this.soundAuto },
      // the slideshow: its folder, its pictures (by name), its music files, what plays now
      slideFolder: this.slideFolder, musicFolder: this.musicFolder, slideLimits: [SLIDE_MIN, SLIDE_MAX],
      slides: this.slideFiles().slice(0, 1000).map(f => ({ name: f.name, size: f.size, mtime: Math.round(f.mtime) })),
      musicFiles: this.musicFiles().map(f => ({ name: f.name, size: f.size, mtime: Math.round(f.mtime) })),
      musicNow: this.musicSig ? o.slideMusic : '', musicErr: this.musicErr,
    };
  }
  // how the TV's own player is doing (Settings › TV screen, asked every few seconds while that section is open)
  async stats() {
    const o = this.opts();
    if (!o.enabled || !this.screen.running() || !this.screen.stats) return { ok: true, running: false };
    const s = await this.screen.stats().catch(() => null);
    return s ? { ok: true, running: true, mode: o.mode, ...s } : { ok: true, running: false };
  }
  // "The TV (HDMI 0)": the HDMI port the TV is on now (or the one chosen)
  tvSoundLabel() {
    const o = this.opts(), ports = this.ports() || [];
    const port = this.portFor(o, ports) || ports.find(p => p.id === o.port) || null;
    const t = this.tvCard(port);
    return t.dev ? `The TV (${t.dev.label}, through the HDMI cable)` : `The TV (HDMI${t.n}, through the HDMI cable)`;
  }
  async set(x = {}) {
    const o = this.opts(), was = { ...o };
    if (x.enabled !== undefined) o.enabled = !!x.enabled;
    if (x.mode !== undefined) { if (!MODES.includes(x.mode)) return { ok: false, error: 'unknown setting' }; o.mode = x.mode; }
    if (x.port !== undefined) { const p = String(x.port); if (p !== 'auto' && !/^HDMI-A-\d$/.test(p)) return { ok: false, error: 'unknown port' }; o.port = p; }
    if (x.fit !== undefined) { if (!FITS.includes(x.fit)) return { ok: false, error: 'unknown setting' }; o.fit = x.fit; }
    if (x.rotate !== undefined) { if (!ROTATIONS.includes(+x.rotate)) return { ok: false, error: 'unknown setting' }; o.rotate = +x.rotate; }
    if (x.keepDays !== undefined) {
      const k = Number(x.keepDays);
      if (!Number.isInteger(k) || k < 0 || k > MAX_KEEP) return { ok: false, error: `Type a number of days from 1 to ${MAX_KEEP} (0: keep them all)` };
      o.keepDays = k;
    }
    // the start screen
    if (x.startOn !== undefined) o.startOn = !!x.startOn;
    if (x.startSecs !== undefined) {
      const s = Number(x.startSecs);
      if (!Number.isInteger(s) || s < START_MIN || s > START_MAX) return { ok: false, error: `Type a number of seconds from ${START_MIN} to ${START_MAX}` };
      o.startSecs = s;
    }
    if (x.startShow !== undefined) { if (!START_SHOW.includes(x.startShow)) return { ok: false, error: 'unknown setting' }; o.startShow = x.startShow; }
    if (x.startText !== undefined) {
      const t = String(x.startText || '').replace(/\r/g, '').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').slice(0, 300);
      if (t.split('\n').length > 6) return { ok: false, error: 'Four lines at most' };
      o.startText = t;
    }
    if (x.startQr !== undefined) {
      const m = x.startQr === true ? 'key' : x.startQr === false ? 'off' : String(x.startQr);
      if (!QR_MODES.includes(m)) return { ok: false, error: 'unknown setting' };
      o.startQr = m;
    }
    if (x.startPath !== undefined) o.startPath = !!x.startPath;
    // YouTube: the link that plays (a new one: kept with the links played before), a link forgotten, the quality
    let newLink = false;
    if (x.ytLink !== undefined) {
      if (!String(x.ytLink || '').trim()) { o.ytLink = ''; o.ytTitle = ''; }
      else {
        const yt = ytLinkOf(x.ytLink);
        if (!yt) return { ok: false, error: 'That is not a YouTube link — a video, a live stream, a playlist, or a channel’s …/live page' };
        newLink = yt.url !== was.ytLink;
        const known = o.ytLinks.find(l => l && l.link === yt.url);
        o.ytLink = yt.url; o.ytTitle = known ? known.title || '' : '';
        o.ytLinks = [{ link: yt.url, title: o.ytTitle }, ...o.ytLinks.filter(l => l && l.link !== yt.url)].slice(0, YT_KEEP);
      }
    }
    if (x.ytForget !== undefined) o.ytLinks = o.ytLinks.filter(l => l && l.link !== String(x.ytForget));
    if (x.ytQuality !== undefined) { if (!YT_QUALITY.includes(+x.ytQuality)) return { ok: false, error: 'unknown setting' }; o.ytQuality = +x.ytQuality; }
    // the sound of videos and YouTube
    if (x.sound !== undefined) {
      const s = String(x.sound);
      const d = (this.devices() || []).find(c => c.id === s);
      if (!['tv', 'off', 'default'].includes(s) && !d) return { ok: false, error: 'That sound card is not connected' };
      o.sound = s; o.soundName = d ? d.label : '';
    }
    if (x.volume !== undefined) {
      const v = Number(x.volume);
      if (!Number.isFinite(v) || v < 0 || v > 100) return { ok: false, error: 'The volume is 0 to 100' };
      o.volume = Math.round(v);
    }
    if (x.mute !== undefined) o.mute = !!x.mute;
    // the slideshow: seconds each picture, the order, the music (a file in its Music folder, or '' none), the loop
    if (x.slideSecs !== undefined) {
      const s = Number(x.slideSecs);
      if (!Number.isInteger(s) || s < SLIDE_MIN || s > SLIDE_MAX) return { ok: false, error: `Type a number of seconds from ${SLIDE_MIN} to ${SLIDE_MAX}` };
      o.slideSecs = s;
    }
    if (x.slideOrder !== undefined) { if (!SLIDE_ORDERS.includes(x.slideOrder)) return { ok: false, error: 'unknown setting' }; o.slideOrder = x.slideOrder; }
    if (x.slideMusic !== undefined) {
      const n = path.basename(String(x.slideMusic || ''));
      if (n && !this.musicFiles().some(f => f.name === n)) return { ok: false, error: 'That music file was not found' };
      o.slideMusic = n;
    }
    if (x.slideLoop !== undefined) o.slideLoop = !!x.slideLoop;
    this.cfg.set({ tv: o });
    // pictures ⇄ videos ⇄ YouTube: a choice for the other kind ends; a new link plays at once (also after black)
    if (o.mode !== was.mode || newLink) this.cfg.set({ tvHold: null });
    if (newLink || x.ytLink !== undefined) { this.ytFail = null; this.shownSig = null; }
    if (o.mode === 'youtube' && newLink && this.starting()) { this.startUntil = 0; clearTimeout(this.startTimer); }
    if (o.enabled !== was.enabled || o.port !== was.port) { this.retryAt = 0; this.fails = 0; }
    if (o.enabled && (!was.enabled || o.mode !== was.mode)) {
      try { for (const d of [this.folder, this.videoFolder, this.slideFolder, this.musicFolder]) fs.mkdirSync(d, { recursive: true }); } catch {}
    }
    this.emit('saved');
    // the start screen changed while it shows (or the TV turned): made again
    if (['startText', 'startQr', 'startPath', 'rotate', 'fit'].some(k => o[k] !== was[k])) this.screensChanged();
    await this.apply();
    if (o.keepDays !== was.keepDays) await this.cleanup().catch(() => {});
    let msg = '';
    const what = o.mode === 'videos' ? 'videos (in a loop)' : o.mode === 'youtube' ? 'the YouTube link' : o.mode === 'slideshow' ? 'the slideshow' : 'pictures';
    const soundName = (s, n) => (s === 'off' ? 'no sound' : s === 'tv' ? 'the TV (through the HDMI cable)' : s === 'default' ? 'the system default sound card' : `“${n || s}”`);
    if (o.enabled !== was.enabled) msg = !o.enabled ? 'TV screen off — nothing plays on the HDMI port' : this.err ? `TV screen on — ${this.err}` : `TV screen on — ${what} on the HDMI port`;
    else if (o.mode !== was.mode && o.enabled) msg = `TV screen: ${what}${this.err ? ` — ${this.err}` : ''}`;
    else if (newLink) msg = o.enabled && o.mode === 'youtube' ? 'TV: the YouTube link opens on the TV (a few seconds)' : 'YouTube link saved';
    else if (x.ytLink !== undefined && !o.ytLink) msg = 'YouTube link removed';
    else if (o.ytQuality !== was.ytQuality) msg = `YouTube on the TV: up to ${o.ytQuality}p`;
    else if (o.mute !== was.mute) msg = o.mute ? 'TV sound muted' : `TV sound on${this.soundAuto ? ` — ${this.soundNote}` : ''}`;
    else if (o.sound !== was.sound) msg = `TV sound: ${soundName(o.sound, o.soundName)}${this.soundNote ? ` — ${this.soundNote}` : ''}`;
    else if (x.ytForget !== undefined) msg = 'Link removed from the list';
    else if (o.slideSecs !== was.slideSecs) msg = `Slideshow: each picture for ${secsText(o.slideSecs)}`;
    else if (o.slideOrder !== was.slideOrder) msg = o.slideOrder === 'shuffle' ? 'Slideshow: shuffled' : 'Slideshow: in order of the names';
    else if (o.slideMusic !== was.slideMusic) msg = o.slideMusic ? `Slideshow music: “${o.slideMusic}”${this.musicErr ? ` — ${this.musicErr}` : ''}` : 'Slideshow: no music';
    else if (o.slideLoop !== was.slideLoop) msg = o.slideLoop ? 'Slideshow music: again and again, without a break' : 'Slideshow music: once';
    else if (o.startSecs !== was.startSecs) msg = `The start screen shows for ${secsText(o.startSecs)}`;
    else if (o.startShow !== was.startShow) msg = { screen: 'The start screen: the default picture with the text and QR codes', video: 'The start screen: the default video', black: 'The start screen: a black screen' }[o.startShow];
    else if (x.startText !== undefined && o.startText !== was.startText) msg = 'Start screen text saved';
    else if (o.keepDays !== was.keepDays) msg = o.keepDays ? `Pictures of past days are removed after ${o.keepDays} day${o.keepDays === 1 ? '' : 's'}` : 'Pictures of past days are kept';
    else if (o.startQr !== was.startQr) msg = { key: 'QR codes on the TV: with the remote key (scan and control)', nokey: 'QR codes on the TV: without the remote key (the phone asks for it)', off: 'No QR codes on the TV' }[o.startQr];
    else if (o.startOn !== was.startOn) msg = o.startOn ? `The start screen shows for ${secsText(o.startSecs)} when the Pi is switched on` : 'No start screen when the Pi is switched on';
    return { ok: true, msg };
  }
  // "Show it on the TV now" (Settings › Start screen)
  async showStart() {
    const o = this.opts();
    if (!o.enabled) return { ok: false, error: 'The TV screen is off — turn it on first' };
    this.beginStart(false);
    await this.startPicture();
    await this.apply();
    if (this.startErr) return { ok: false, error: this.startErr };
    return { ok: true, msg: `The start screen is on the TV for ${secsText(o.startSecs)}` };
  }
  // the start screen as the page shows it (made if needed)
  async startImage() {
    const f = await this.startPicture();
    return f && fs.existsSync(f) ? { file: f, type: 'image/jpeg' } : null;
  }
  // what: auto (the picture of the day) · default · blank · blanktoggle · image (name) — until midnight;
  //       start — the start screen for its time (then what was there before)
  async show(what, name) {
    const o = this.opts();
    if (!o.enabled) return { ok: false, error: 'The TV screen is off — turn it on in Settings › TV screen' };
    if (what === 'start') return this.showStart();
    const now = this.now(), until = nextMidnight(now).getTime();
    if (what === 'blanktoggle') what = (this.hold(now) || {}).what === 'blank' ? 'auto' : 'blank';
    if (what === 'mute') return this.set({ mute: !o.mute });           // the sound of videos and YouTube on / off
    const vids = o.mode === 'videos', yt = o.mode === 'youtube';
    if (vids && what === 'image') what = 'video';          // (a chosen one: a video while videos play)
    // YouTube: another link (one played before) plays at once
    if (what === 'link') {
      if (!yt) return { ok: false, error: 'YouTube is not playing — choose YouTube link in Settings › TV screen' };
      return this.set({ ytLink: name });
    }
    if (yt && (what === 'image' || what === 'video')) return { ok: false, error: 'The YouTube link plays — choose another link instead' };
    // the slideshow: the next picture now; one picture or video is not chosen while it plays
    const slides = o.mode === 'slideshow';
    if (what === 'next') {
      if (!slides || !this.cur.slideshow || !this.cur.shown) return { ok: false, error: 'The slideshow is not on the TV' };
      await this.screen.next?.();
      return { ok: true, msg: 'TV: the next picture' };
    }
    if (slides && (what === 'image' || what === 'video')) return { ok: false, error: 'The slideshow plays — add or remove its pictures in Settings › TV screen' };
    let hold = null, msg;
    if (what === 'auto' && yt) { this.ytFail = null; this.shownSig = null; }          // tried again at once
    if (what === 'auto') msg = vids ? 'TV: the video of the day' : yt ? 'TV: the YouTube link' : slides ? 'TV: the slideshow' : 'TV: the picture of the day';
    else if (what === 'blank') { hold = { what, until }; msg = 'TV: black screen until midnight'; }
    else if (what === 'default' && vids) {
      if (!this.defaultVideoFile()) return { ok: false, error: 'There is no default video yet — add one in Settings › TV screen' };
      hold = { what, until }; msg = 'TV: the default video until midnight';
    } else if (what === 'video') {
      const n = path.basename(String(name || ''));
      if (!vids) return { ok: false, error: 'Videos are not playing — choose Play videos in Settings › TV screen' };
      if (!this.videoFiles().some(f => f.name === n)) return { ok: false, error: 'That video was not found' };
      hold = { what, name: n, until }; msg = `TV: “${n}” until midnight`;
    } else if (what === 'default') {
      const def = this.defaultFile();
      if (!def) return { ok: false, error: 'There is no default picture yet — add one in Settings › TV screen' };
      hold = { what, until }; msg = 'TV: the default picture until midnight';
    } else if (what === 'image') {
      const n = path.basename(String(name || ''));
      if (!this.files().some(f => f.name === n)) return { ok: false, error: 'That picture was not found' };
      hold = { what, name: n, until }; msg = `TV: “${n}” until midnight`;
    } else return { ok: false, error: 'unknown' };
    this.cfg.set({ tvHold: hold });
    if (this.starting()) { this.startUntil = 0; clearTimeout(this.startTimer); }     // a choice ends the start screen
    await this.apply();
    this.emit('change');
    return { ok: true, msg: this.err ? `${msg} — ${this.err}` : msg };
  }
  async setDefault(name) {
    const n = path.basename(String(name || ''));
    if (!this.files().some(f => f.name === n)) return { ok: false, error: 'That picture was not found' };
    this.cfg.set({ tv: { ...this.opts(), defaultName: n } });
    this.screensChanged(); this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `“${n}” is the default picture (for days without their own picture)` };
  }
  // ---- the videos: the default, deleting one, where an upload goes, after an upload ----
  async setDefaultVideo(name) {
    const n = path.basename(String(name || ''));
    if (!this.videoFiles().some(f => f.name === n)) return { ok: false, error: 'That video was not found' };
    this.cfg.set({ tv: { ...this.opts(), defaultVideo: n } });
    this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `“${n}” is the default video (for days without their own video)` };
  }
  async removeVideo(name) {
    const n = path.basename(String(name || ''));
    if (!isVideo(n) || !this.videoFiles().some(f => f.name === n)) return { ok: false, error: 'That video was not found' };
    try { await fsp.unlink(path.join(this.videoFolder, n)); } catch { return { ok: false, error: 'Could not delete the video' }; }
    const o = this.opts();
    if (o.defaultVideo === n) this.cfg.set({ tv: { ...o, defaultVideo: '' } });
    this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `Deleted “${n}”` };
  }
  // ---- the slideshow: a picture / music sent from a page keeps its own name (the same name replaces it) ----
  cleanName(name, fallback) {
    const ext = path.extname(name).toLowerCase();
    const stem = stemOf(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 100) || fallback;
    return stem + ext;
  }
  targetSlide(name) {
    name = path.basename(String(name || '')).trim();
    if (!IMG_EXT.includes(path.extname(name).toLowerCase()) || name.startsWith('.')) return { error: 'Only pictures can be added (JPG, PNG, WebP, BMP or GIF)' };
    return { name: this.cleanName(name, 'picture'), slide: true };
  }
  targetMusic(name) {
    name = path.basename(String(name || '')).trim();
    if (!isMusic(name)) return { error: 'Only music files can be added (MP3, M4A, AAC, OGG, OPUS, FLAC or WAV)' };
    return { name: this.cleanName(name, 'music'), music: true };
  }
  async placedSlide() {
    this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
  }
  // the first music added is the slideshow's music
  async placedMusic(t) {
    const o = this.opts();
    if (!o.slideMusic || !this.slideMusicFile(o)) this.cfg.set({ tv: { ...o, slideMusic: t.name } });
    this.musicSig = '';
    this.emit('saved'); await this.apply(); this.emit('change');
  }
  async removeSlide(name) {
    const n = path.basename(String(name || ''));
    if (!isImage(n) || !this.slideFiles().some(f => f.name === n)) return { ok: false, error: 'That picture was not found' };
    try { await fsp.unlink(path.join(this.slideFolder, n)); } catch { return { ok: false, error: 'Could not delete the picture' }; }
    this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `Deleted “${n}” from the slideshow` };
  }
  async removeMusic(name) {
    const n = path.basename(String(name || ''));
    if (!isMusic(n) || !this.musicFiles().some(f => f.name === n)) return { ok: false, error: 'That music file was not found' };
    const o = this.opts();
    if (o.slideMusic === n && this.music.running()) { await this.music.quit().catch(() => {}); this.musicSig = ''; }   // (let go of the file first)
    try { await fsp.unlink(path.join(this.musicFolder, n)); } catch { return { ok: false, error: 'Could not delete the music file' }; }
    if (o.slideMusic === n) this.cfg.set({ tv: { ...o, slideMusic: '' } });
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `Deleted “${n}”` };
  }
  // a video sent from a page → its name in the videos folder. how: 'day:27' (day 27 of every month), 'YYYY-MM-DD'
  // (that date only), 'default', 'custom' (its own name, shown when chosen), or '' (then the name must already say
  // a day, a date, video or default)
  targetVideo(name, how) {
    name = path.basename(String(name || '')).trim();
    const ext = path.extname(name).toLowerCase();
    if (!VID_EXT.includes(ext) || name.startsWith('.')) return { error: 'Only videos can be added (MP4, MOV, MKV, WebM, AVI or TS)' };
    how = String(how || '');
    if (how === 'default') return { name: 'video' + ext, isDefault: true };
    const d = /^day:(\d{1,2})$/.exec(how);
    if (d) { const n = +d[1]; if (n < 1 || n > 31) return { error: 'Choose the day (1 to 31)' }; return { name: pad(n) + ext, day: n }; }
    if (how === 'custom') {
      const stem = stemOf(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'video';
      const clean = isDefaultVideoName(stem + ext) || dayOfMonth(stem + ext) || dateOf(stem + ext) ? `custom-${stem}` : stem;   // never taken for a day
      return { name: clean + ext, custom: true };
    }
    if (how) {
      if (!DATE_RE.test(how) || !dateOf(how)) return { error: 'Choose the date' };
      const [y, m, dd] = how.split('-');
      return { name: `${dd}-${m}-${y}${ext}`, date: how };
    }
    if (isDefaultVideoName(name)) return { name, isDefault: true };
    const dt = dateOf(name); if (dt) return { name, date: dt };
    const dm = dayOfMonth(name); if (dm) return { name, day: dm };
    return { error: `“${name}” is not named after a day (1.mp4 … 31.mp4) or a date (27-11-2026.mp4) — choose its day and add it again` };
  }
  // one video per day / date stays (an older one goes); a new default video is the default
  async placedVideo(t) {
    for (const f of this.videoFiles()) {
      if (f.name === t.name) continue;
      if ((t.date && f.date === t.date) || (t.day && f.day === t.day) || (t.isDefault && f.isDefault)) await fsp.unlink(path.join(this.videoFolder, f.name)).catch(() => {});
    }
    if (t.isDefault) this.cfg.set({ tv: { ...this.opts(), defaultVideo: t.name } });
    this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
  }
  async remove(name) {
    const n = path.basename(String(name || ''));
    if (!isImage(n) || !this.files().some(f => f.name === n)) return { ok: false, error: 'That picture was not found' };
    try { await fsp.unlink(path.join(this.folder, n)); } catch { return { ok: false, error: 'Could not delete the picture' }; }
    const o = this.opts();
    if (o.defaultName === n) this.cfg.set({ tv: { ...o, defaultName: '' } });
    this.screensChanged(); this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
    return { ok: true, msg: `Deleted “${n}”` };
  }
  // a picture sent from a page: its name in the TV folder. date: 'YYYY-MM-DD' (that day's picture), 'default',
  // or '' (then the name must already be a date, or image / default)
  target(name, date) {
    name = path.basename(String(name || '')).trim();
    const ext = path.extname(name).toLowerCase();
    if (!IMG_EXT.includes(ext) || name.startsWith('.')) return { error: 'Only pictures can be added (JPG, PNG, WebP, BMP or GIF)' };
    if (date === 'default') return { name: 'image' + ext, isDefault: true };
    // a custom picture (Now on the TV › Custom picture): its own name, shown when it is chosen
    if (date === 'custom') {
      const stem = stemOf(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'picture';
      const clean = isDefaultName(stem + ext) ? `custom-${stem}` : stem;          // never taken for the default
      return { name: clean + ext, custom: true };
    }
    if (date) {
      if (!DATE_RE.test(date) || !dateOf(date)) return { error: 'Choose the date' };
      const [y, m, d] = date.split('-');
      return { name: `${d}-${m}-${y}${ext}`, date };
    }
    if (isDefaultName(name)) return { name, isDefault: true };
    const d = dateOf(name);
    if (!d) return { error: `“${name}” is not named after a date (for example 27-11-2026.jpg) — choose its date and add it again` };
    return { name, date: d };
  }
  // after an upload: one picture per day stays (the day's older ones go), and a new default picture is the default
  async placed(t) {
    for (const f of this.files()) {
      if (f.name === t.name) continue;
      if ((t.date && f.date === t.date) || (t.isDefault && f.isDefault)) await fsp.unlink(path.join(this.folder, f.name)).catch(() => {});
    }
    if (t.isDefault) this.cfg.set({ tv: { ...this.opts(), defaultName: t.name } });
    this.screensChanged(); this.picsV++;
    this.emit('saved'); await this.apply(); this.emit('change');
  }
  // pictures of past days, after the days chosen ("Remove pictures of past days"), and old previews
  async cleanup() {
    const o = this.opts();
    let removed = 0;
    if (o.keepDays > 0) {
      const n = this.now();
      const before = ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() - o.keepDays));
      for (const f of this.files()) {
        if (f.date && f.date < before && f.name !== o.defaultName) { await fsp.unlink(path.join(this.folder, f.name)).catch(() => {}); removed++; }
      }
      // videos for one date only, too (never those for a day of the month, or the default)
      for (const f of this.videoFiles()) {
        if (f.date && f.date < before && f.name !== o.defaultVideo) { await fsp.unlink(path.join(this.videoFolder, f.name)).catch(() => {}); removed++; }
      }
      if (removed) { this.log(`tv: removed ${removed} picture(s) / video(s) of days before ${before}`); this.picsV++; this.emit('change'); }
    }
    const have = new Set([...this.files().map(f => this.thumbName(f)), ...this.videoFiles().map(f => this.thumbName(f, true)), ...this.slideFiles().map(f => this.thumbName(f, 'slide'))]);
    for (const t of await fsp.readdir(this.thumbDir).catch(() => [])) if (!have.has(t)) await fsp.unlink(path.join(this.thumbDir, t)).catch(() => {});
    return removed;
  }

  // ---------- pictures (and videos) for the pages ----------
  // kind: false — a picture · true — a video · 'slide' — a slideshow picture
  file(name, kind = false) {
    const n = path.basename(String(name || ''));
    const video = kind === true;
    if (video ? !isVideo(n) : !isImage(n)) return null;
    const f = path.join(video ? this.videoFolder : kind === 'slide' ? this.slideFolder : this.folder, n);
    try { const st = fs.statSync(f); return st.isFile() ? { file: f, type: (video ? VID_TYPES : TYPES)[path.extname(n).toLowerCase()], size: st.size, mtime: st.mtimeMs } : null; } catch { return null; }
  }
  thumbName(f, kind = false) { return `${kind === true ? 'v-' : kind === 'slide' ? 's-' : ''}${Buffer.from(f.name).toString('base64url')}-${Math.round(f.mtime)}-${f.size}.jpg`; }
  // a small copy for the pages (made once with ffmpeg); without ffmpeg: the picture itself. A video: a picture
  // of it (a frame one second in); none without ffmpeg
  // (kind as in file(): a picture, true — a video, 'slide' — a slideshow picture)
  async preview(name, kind = false) {
    const f = this.file(name, kind);
    if (!f) return null;
    const video = kind === true;
    if (!video && f.size < 150 * 1024) return f;
    const out = path.join(this.thumbDir, this.thumbName({ name: path.basename(f.file), mtime: f.mtime, size: f.size }, kind));
    if (fs.existsSync(out)) return { file: out, type: 'image/jpeg' };
    if (this.noFfmpeg) return video ? null : f;
    while (this.thumbsRunning >= 2) await new Promise(r => this.thumbWait.push(r));     // two at a time: the Pi keeps playing
    this.thumbsRunning++;
    try {
      await fsp.mkdir(this.thumbDir, { recursive: true });
      const tmp = out + '.part.jpg';
      const ok = await new Promise((resolve) => {
        let p;
        try { p = spawn(this.ffmpeg, ['-v', 'error', '-y', ...(video ? ['-ss', '1'] : []), '-i', f.file, '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-q:v', '5', tmp], { stdio: 'ignore', windowsHide: true }); }
        catch { return resolve(false); }
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 20000);
        p.on('error', (e) => { clearTimeout(t); if (e.code === 'ENOENT') this.noFfmpeg = true; resolve(false); });
        p.on('close', (code) => { clearTimeout(t); resolve(code === 0); });
      });
      if (ok) { await fsp.rename(tmp, out); return { file: out, type: 'image/jpeg' }; }
      await fsp.unlink(tmp).catch(() => {});
      return video ? null : f;
    } finally {
      this.thumbsRunning--;
      const next = this.thumbWait.shift(); if (next) next();
    }
  }
}

module.exports = { Tv, dateOf, dayOfMonth, isDefaultName, isImage, isVideo, isMusic, looksLikePicture, looksLikeVideo, looksLikeMusic, readPorts, explain, ytLinkOf, ytFormat, ytWhy,
  UPLOAD_LIMIT, VIDEO_LIMIT, MUSIC_LIMIT, IMG_EXT, VID_EXT, MUSIC_EXT };
