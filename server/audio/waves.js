// The shape of a song, for the time bar of the audio page (Settings › Show / hide › Player › “Waveform on the time bar” —
// off until a page switches it on; the desktop player's waves.js).
// ffmpeg reads the song once (8 kHz, mono) and 600 small numbers — how loud each part is — are kept in a file of their
// own in the audio data folder (waves/), for at most 4000 songs: the next time the song plays nothing is read again. Only
// the numbers are kept, never the sound. A replaced file (another size or date) is read again.
// Not for YouTube, live streams, videos (the whole file would be read for a thin line of its sound), or files over 4 hours.
//
// The music comes first:
//  · nothing is read until a page that shows the waveform asks, and only for the song that is on;
//  · one song at a time, on one thread, last in line for the processor and for the drive (nice 19, ionice “idle”);
//  · never while the player opens a song: a reading does not start then, and one that runs is stopped where it is
//    (SIGSTOP) and goes on two seconds after the song plays (SIGCONT).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { withTimeout } = require('./util');
const { isFolderEntry } = require('./timing');
const media = require('./media');

const PARTS = 600;                 // how many numbers a song gets
const RATE = 8000, STEP = 400;     // the sound is looked at 8000 times a second; one value for each 1/20 s
const LONGEST = 4 * 3600;          // longer than this: no shape (hours of reading for a thin line)
const KEEP = 4000;                 // files kept (600 bytes each)
const SETTLE = 2000;               // after a song has opened: this long before a reading starts or goes on
const WAIT = 60000;                // the player busy for longer than this: the reading is given up (asked again later)
const LIMIT = 15 * 60000;          // one reading may run this long (a Pi reads hours of sound in minutes)
const STALL = 60000;               // …and may be silent this long (a NAS that stopped answering)
const AGAIN = 10 * 60000;          // a song that could not be read is not tried again before this
const NONE = Buffer.from([0]);     // kept for a song that has no shape (over 4 hours, under a second): it is not read again
const isUrl = (p) => /^[a-z][a-z0-9+.-]+:\/\//i.test(p);
// a video — by the player's own list of video types, or one the player has marked (a .webm with a picture): no shape
const isVideo = (t) => !!t && (t.video === true || media.isVideoExt(t.path));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// starts ffmpeg behind everything else: (args) → a child process (its stdout is read).
// On the Pi through `ionice -c 3` (the drive: only when nothing else wants it) and `nice -n 19` (the processor: last in
// line). Both hand over to ffmpeg itself, so the child is ffmpeg and can be stopped and let go on. Where they are not
// there (a PC), ffmpeg starts by itself at the lowest priority the system gives.
// (The player's service runs at Nice=-5, and `nice -n 19` adds to that: it alone would end at 14. os.setPriority below
// sets 19 itself — in whichever order the two come, the end is 19, the lowest there is.)
const onPi = (n) => ['/usr/bin/', '/bin/'].some((d) => { try { fs.accessSync(d + n, fs.constants.X_OK); return true; } catch { return false; } });
// what goes in front of ffmpeg: (the system, is this program there?) → e.g. ['ionice', '-c', '3', 'nice', '-n', '19']
function behind(platform = process.platform, has = onPi) {
  if (platform !== 'linux') return [];
  return [...(has('ionice') ? ['ionice', '-c', '3'] : []), ...(has('nice') ? ['nice', '-n', '19'] : [])];
}
let wrap = null;
function ffmpegRun(args) {
  if (!wrap) wrap = behind();
  const cmd = [...wrap, process.env.BKP_FFMPEG || 'ffmpeg', ...args];
  const p = spawn(cmd[0], cmd.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try { if (p.pid) os.setPriority(p.pid, 19); } catch {}
  return p;
}

// The shapes with their memory: get(file) → Promise(a Buffer of 600 numbers | null)
// opts: dir (the files go there), run (ffmpeg; tests), busy: () → true while the player opens a song,
//       lengthOf: (file) → its length in seconds when it is known, keep (files kept), tickMs (how often busy is looked at)
//       canHold (ffmpeg can be stopped where it is and let go on: not on Windows, where every signal ends a program)
class Waves {
  constructor({ dir, run = ffmpegRun, busy = () => false, lengthOf = () => 0, keep = KEEP, tickMs = 250, canHold = process.platform !== 'win32' } = {}) {
    Object.assign(this, { dir, run, busy, lengthOf, keep, tickMs, canHold });
    this.jobs = new Map();       // song → the answer being made (every page that asks gets the same one)
    this.reading = false;        // one song is being read
    this.waiter = null;          // the one that waits for its turn
    this.child = null;           // ffmpeg, while it reads
    this.failed = new Map();     // shape file → when its song could not be read
    this.count = null;           // files in the folder (null: not counted yet)
    this.reads = 0;              // songs read (tests)
    this.closed = false;
  }
  // a song's file: its name is made from the path, the size and the date — a replaced song gets another one
  fileOf(p, st) {
    return path.join(this.dir, crypto.createHash('sha1').update(`${p}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 24) + '.wave');
  }
  // → a Buffer of 600 numbers (0–255), or null: no shape (it is over 4 hours, it can't be read, or another song was
  // asked for meanwhile)
  get(p) {
    p = String(p || '');
    if (!p || !this.dir || this.closed || isUrl(p) || media.isVideoExt(p)) return Promise.resolve(null);       // (a video file is never read)
    let job = this.jobs.get(p);
    if (!job) {
      job = this.one(p).catch(() => null);
      this.jobs.set(p, job);
      job.then(() => { if (this.jobs.get(p) === job) this.jobs.delete(p); });
    }
    return job;
  }
  async one(p) {
    const st = await withTimeout(fsp.stat(p), 8000, null).catch(() => null);       // (a NAS that hangs: no shape this time)
    if (!st || !st.isFile()) return null;
    const f = this.fileOf(p, st);
    const had = await this.kept(f);
    if (had !== undefined) return had;
    if (this.lengthOf(p) > LONGEST) return null;
    if (Date.now() - (this.failed.get(f) || -AGAIN) < AGAIN) return null;
    if (!(await this.turn())) return null;
    try {
      if (!(await this.free())) return null;
      this.reads++;
      const b = await this.read(p);
      if (!b) { this.failed.set(f, Date.now()); return null; }
      this.failed.delete(f);
      await this.keepFile(f, b);
      return b.length === PARTS ? b : null;
    } finally { this.reading = false; this.pass(); }
  }
  // what is kept for this song: its 600 numbers · null: it has no shape · undefined: nothing yet
  async kept(f) {
    let b; try { b = await fsp.readFile(f); } catch { return undefined; }
    if (b.length !== PARTS && b.length !== NONE.length) return undefined;       // (a file a power cut left half written)
    const now = new Date(); fsp.utimes(f, now, now).catch(() => {});            // (used: it moves to the back of the line — tidy)
    return b.length === PARTS ? b : null;
  }
  async keepFile(f, b) {
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      if (this.count === null || this.count >= this.keep) await this.tidy();
      await fsp.writeFile(f, b); this.count++;
    } catch {}
  }
  // one at a time; of those that wait, only the newest (the songs skipped past meanwhile are not read)
  turn() {
    if (!this.reading) { this.reading = true; return Promise.resolve(true); }
    if (this.waiter) this.waiter(false);
    return new Promise((r) => { this.waiter = r; });
  }
  pass() { const w = this.waiter; this.waiter = null; if (w) { this.reading = !this.closed; w(!this.closed); } }
  // the player opens a song: wait. → true when the way is free; false when it was not for a whole minute
  async free() {
    for (let t = 0; this.busy(); t += this.tickMs) { if (t > WAIT || this.closed) return false; await sleep(this.tickMs); }
    return !this.closed;
  }
  // → a Buffer of 600 numbers · NONE: this song has no shape · null: it could not be read this time
  read(p) {
    return new Promise((res) => {
      let c;
      try { c = this.run(['-hide_banner', '-nostats', '-loglevel', 'error', '-threads', '1', '-t', String(LONGEST + 60), '-i', p, '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-']); } catch { res(null); return; }
      if (!c || !c.stdout) { res(null); return; }
      this.child = c;
      const steps = []; let max = 0, n = 0, odd = null, over = false, none = false, held = false, heldFor = 0, ran = 0, quiet = 0;
      const stop = () => { try { c.kill('SIGKILL'); } catch {} };
      // a few times a second: the player opens a song → ffmpeg stops where it is; the song plays → it goes on
      const tick = setInterval(() => {
        const hold = this.canHold && !!this.busy();
        if (hold !== held) { held = hold; heldFor = 0; try { c.kill(hold ? 'SIGSTOP' : 'SIGCONT'); } catch {} }
        if (held) { heldFor += this.tickMs; if (heldFor > WAIT) { over = true; stop(); } return; }
        ran += this.tickMs; quiet += this.tickMs;
        if (ran > LIMIT || quiet > STALL) { over = true; stop(); }
      }, this.tickMs);
      tick.unref?.();
      const done = (b) => { clearInterval(tick); if (this.child === c) this.child = null; res(b); };
      c.stdout.on('data', (d) => {
        quiet = 0;
        if (odd) { d = Buffer.concat([odd, d]); odd = null; }
        const end = d.length & ~1; if (d.length !== end) odd = d.subarray(end);
        for (let i = 0; i < end; i += 2) {
          const v = d.readInt16LE(i), a = v < 0 ? -v : v;
          if (a > max) max = a;
          if (++n === STEP) { steps.push(max); max = 0; n = 0; }
        }
        if (!none && steps.length * STEP / RATE > LONGEST) { none = true; stop(); }
      });
      c.on('error', () => done(null));
      c.on('close', (code) => {
        if (none) return done(NONE);
        if (over || this.closed) return done(null);
        if (steps.length < 20) return done(code === 0 ? NONE : null);            // (under a second of sound)
        // (a reading that broke off — a NAS that went away: the part read would be drawn over the whole bar)
        const len = this.lengthOf(p);
        if (code && len > 0 && steps.length * STEP / RATE < len * 0.9) return done(null);
        done(Waves.shape(steps));
      });
    });
  }
  // the loudest value of each part, measured against the loudest of the song; a little lifted, so quiet parts show
  static shape(steps, parts = PARTS) {
    const top = steps.reduce((m, v) => (v > m ? v : m), 0) || 1, out = Buffer.alloc(parts);
    for (let i = 0; i < parts; i++) {
      const a = Math.floor(i * steps.length / parts), b = Math.max(a + 1, Math.floor((i + 1) * steps.length / parts));
      let m = 0; for (let k = a; k < b && k < steps.length; k++) if (steps[k] > m) m = steps[k];
      out[i] = Math.round(255 * Math.pow(m / top, 0.8));
    }
    return out;
  }
  // never more than `keep` files: before one more would be, the oldest go (200 of them, so this is seldom done)
  async tidy() {
    try {
      const list = (await fsp.readdir(this.dir)).filter((f) => f.endsWith('.wave'));
      this.count = list.length;
      if (list.length < this.keep) return;
      const st = await Promise.all(list.map(async (f) => { const p = path.join(this.dir, f); try { return { p, t: (await fsp.stat(p)).mtimeMs }; } catch { return null; } }));
      const old = st.filter(Boolean).sort((a, b) => a.t - b.t).slice(0, list.length - this.keep + Math.min(200, Math.ceil(this.keep / 2)));
      for (const x of old) await fsp.unlink(x.p).catch(() => {});
      this.count = list.length - old.length;
    } catch { this.count = this.count || 0; }
  }
  // the audio player is switched off: a reading that runs is ended, those that wait get no shape
  close() {
    this.closed = true;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(false); }
    if (this.child) { try { this.child.kill('SIGKILL'); } catch {} }
  }
}

// The audio player's own shapes (ctx: what the requests get — handlers.js), and the answer to the pages' request:
//   POST /api/q/wave { path } → { ok: true, wave: the 600 numbers as base64 | '' — no shape (yet): the plain bar }
// Only for the song that is on, and only a file: not YouTube, not a live stream, not a folder's row.
function makeWaves(ctx, opts = {}) {
  const P = ctx.player;
  // the audio data folder (where silence.json and the playlists are): the shapes go in its "waves" folder
  const data = ctx.dataDir || (ctx.backup && ctx.backup.dataDir) || (ctx.silence && ctx.silence.file && path.dirname(ctx.silence.file)) || '';
  // the player opens a song (or one opened less than two seconds ago — on the speakers or on the pre-listen card)
  let opened = Date.now();
  const mark = () => { opened = Date.now(); };
  for (const e of [P.main, P.cue]) if (e && e.on) e.on('loaded', mark);
  const settle = opts.settle === undefined ? SETTLE : opts.settle;
  const waves = new Waves({ dir: data ? path.join(data, 'waves') : '', lengthOf: (p) => P.durations.get(p) || 0,
    busy: () => !!P.loading || Date.now() - opened < settle, ...opts });
  waves.ask = async ({ path: p } = {}) => {
    const t = P.S.queue[P.S.current];
    if (!t || typeof p !== 'string' || t.path !== p || t.yt || t.live || isVideo(t) || isFolderEntry(t) || isUrl(p)) return { ok: true, wave: '' };
    const b = await waves.get(p);
    return { ok: true, wave: b ? b.toString('base64') : '' };
  };
  return waves;
}

module.exports = { Waves, makeWaves, ffmpegRun, behind, PARTS, LONGEST, KEEP, NONE };
