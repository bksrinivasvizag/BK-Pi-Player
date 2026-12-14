// Songs and the sound of video files: which files count, track objects, lengths (ffprobe).
// The same formats as the desktop app; mpv (with ffmpeg inside) plays all of them, video files as sound only.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn } = require('child_process');
const { ytWatch } = require('./util');

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.m4b', '.aac', '.wav', '.flac', '.ogg', '.oga', '.opus', '.weba', '.webm']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.avi', '.wmv', '.flv', '.mpg', '.mpeg']);
const extOf = (p) => path.extname(String(p)).toLowerCase();
const isAudio = (p) => AUDIO_EXT.has(extOf(p));
const isVideoExt = (p) => VIDEO_EXT.has(extOf(p));
const isMedia = (p) => isAudio(p) || isVideoExt(p);
const MEDIA_EXTS = [...AUDIO_EXT, ...VIDEO_EXT];

// files yt-dlp is still working on (not songs yet) — same rule as the desktop app
function isUnfinishedDownload(name) {
  return /\.(part|ytdl)$/i.test(name) || /\.temp\.\w+$/i.test(name) || /\.f\d+\.\w+$/i.test(name) ||
    /\[[\w-]{11}\] \[\d+k\]\.(?!mp3$)\w+$/i.test(name);
}

function makeTrack(p, root) {
  const ext = path.extname(p);
  const r = root || path.dirname(p);
  const rel = path.relative(r, path.dirname(p));
  return {
    path: p,
    name: path.basename(p, ext),
    ext: ext.slice(1).toUpperCase(),
    root: r,
    rootName: path.basename(r) || r,
    rel: rel === '.' ? '' : rel,
    ...(isVideoExt(p) ? { video: true } : {}),
  };
}
function ytTrack(id, title, channel) {
  return { path: ytWatch(id), yt: id, name: title || '', ext: 'YT', root: 'YouTube', rootName: 'YouTube', rel: channel || '' };
}

// .webm can be a song or a video: a video when its header names a picture codec
const webmCache = new Map();
async function webmHasVideo(p) {
  if (webmCache.has(p)) return webmCache.get(p);
  let v = false;
  try {
    const fh = await fsp.open(p, 'r');
    try {
      const buf = Buffer.alloc(16384);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      v = /V_VP8|V_VP9|V_AV1|V_MPEG|V_THEORA/.test(buf.subarray(0, bytesRead).toString('latin1'));
    } finally { await fh.close(); }
  } catch {}
  webmCache.set(p, v);
  return v;
}
async function markVideos(tracks) {
  const webms = [];
  for (const t of tracks) {
    if (isVideoExt(t.path)) t.video = true;
    else if (extOf(t.path) === '.webm') webms.push(t);
  }
  for (let i = 0; i < webms.length; i += 8) {
    await Promise.all(webms.slice(i, i + 8).map(async t => { if (await webmHasVideo(t.path)) t.video = true; }));
  }
  return tracks;
}

// ---- lengths: ffprobe, one or two at a time, cached on disk by path + size + date ----
class Durations {
  constructor(file, opts = {}) {
    this.file = file;
    this.probe = opts.probe || probeFile;
    this.map = new Map();        // path → seconds (what the pages see)
    this.cache = {};             // path → { s, k: size|mtime }
    this.queue = [];
    this.later = [];             // the songs on screen in a page's Songs list (wantLater): after the queue's, one at a time
    this.running = 0;
    this.onChange = () => {};
    try { this.cache = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
    for (const [p, c] of Object.entries(this.cache)) if (c && c.s > 0) this.map.set(p, c.s);
    this.saveTimer = null;
  }
  get(p) { return this.map.get(p) || 0; }
  set(p, s, list = false) {
    if (!(s > 0)) return;
    if (Math.abs((this.map.get(p) || 0) - s) < 0.5) return;
    this.map.set(p, s);
    this.onChange(p, s, list);
  }
  // ask for the lengths of these songs (only those not known yet)
  want(paths) {
    for (const p of paths) {
      if (!p || this.map.has(p) || /^https?:/i.test(p) || this.queue.includes(p)) continue;
      this.queue.push(p);
    }
    this.pump();
  }
  // the songs on screen in a page's Songs list (Settings › Show / hide › "Song lengths in the Songs list", off unless
  // switched on): read one at a time, only while none of the queue's waits; a newer list replaces the older one, so the
  // songs scrolled away before their turn are dropped
  wantLater(paths) {
    this.later = [];
    for (const p of paths) {
      if (!p || this.map.has(p) || /^https?:/i.test(p) || this.queue.includes(p) || this.later.includes(p)) continue;
      this.later.push(p);
      if (this.later.length >= 300) break;
    }
    this.pump();
  }
  pump() {
    while (this.running < 2 && this.queue.length) {
      const p = this.queue.shift();
      this.running++;
      this.one(p).finally(() => { this.running--; this.pump(); });
    }
    if (!this.running && this.later.length) {
      const p = this.later.shift();
      this.running++;
      this.one(p, true).finally(() => { this.running--; this.pump(); });
    }
  }
  async one(p, list = false) {
    let st; try { st = await fsp.stat(p); } catch { return; }
    const k = st.size + '|' + Math.round(st.mtimeMs);
    const c = this.cache[p];
    if (c && c.k === k && c.s > 0) { this.set(p, c.s, list); return; }
    const s = await this.probe(p);
    if (s > 0) {
      this.cache[p] = { s, k };
      this.set(p, s, list);
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.save(), 3000);
    }
  }
  save() {
    const keys = Object.keys(this.cache);
    if (keys.length > 20000) for (const k of keys.slice(0, keys.length - 20000)) delete this.cache[k];
    try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.cache)); fs.renameSync(this.file + '.tmp', this.file); } catch {}
  }
}
function ffprobePath() { return process.env.BKP_FFPROBE || 'ffprobe'; }
function probeFile(p) {
  return new Promise((resolve) => {
    let out = '';
    let proc;
    try { proc = spawn(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', p], { windowsHide: true }); }
    catch { return resolve(0); }
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 30000);
    proc.stdout.on('data', d => { out += d; });
    proc.on('error', () => { clearTimeout(t); resolve(0); });
    proc.on('close', () => { clearTimeout(t); const s = parseFloat(out); resolve(isFinite(s) && s > 0 ? s : 0); });
  });
}

module.exports = { AUDIO_EXT, VIDEO_EXT, MEDIA_EXTS, extOf, isAudio, isVideoExt, isMedia, isUnfinishedDownload, makeTrack, ytTrack, webmHasVideo, markVideos, Durations, probeFile };
