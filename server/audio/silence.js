// Silence at the start and the end of a song (Settings › Playback › “Skip silence at the start and end of songs” — off
// until it is turned on; the desktop player's silence.js). ffmpeg listens to the first and the last 40 seconds of the
// file (its “silencedetect” filter) — not the whole file, so a long recording on a NAS is measured as quickly as a short
// song. Each file is measured once (again when it changes); the results are kept in silence.json in the audio data
// folder. One file at a time, at a low priority (the music playing comes first).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HEAD = 40;            // seconds looked at, at each end
const NOISE = '-50dB';      // quieter than this is silence
const MIN = 0.3;            // …when it lasts this long
const KEEP = 30000;         // files remembered

const secs = (h, m, s) => (+h) * 3600 + (+m) * 60 + (+s);
const round2 = (n) => Math.round(n * 100) / 100;

// what ffmpeg wrote: the silences ({ s: start, e: end or null — still silent at the end }), the file's length, and
// how much it read
function parse(text) {
  text = String(text || '');
  const ev = [];
  for (const m of text.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === 'start') ev.push({ s: Math.max(0, +m[2]), e: null });
    else if (ev.length && ev[ev.length - 1].e === null) ev[ev.length - 1].e = +m[2];
  }
  const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(text);
  const times = [...text.matchAll(/time=(\d+):(\d\d):(\d\d(?:\.\d+)?)/g)], t = times[times.length - 1];
  return { ev, dur: d ? secs(d[1], d[2], d[3]) : 0, time: t ? secs(t[1], t[2], t[3]) : 0 };
}
// seconds of silence before the first sound (0: none — or nothing but silence in the part looked at)
function leadOf(text, win = HEAD) {
  const f = parse(text).ev[0];
  if (!f || f.s > 0.08 || f.e === null || f.e >= win - 0.5) return 0;
  return f.e;
}
// seconds of silence after the last sound; text: ffmpeg's words about the file's last `win` seconds
function trailOf(text, win = HEAD) {
  const { ev, dur, time } = parse(text);
  const L = time > 0 ? time : dur > 0 ? Math.min(win, dur) : 0;       // how long that last part really was
  const last = ev[ev.length - 1];
  if (!last || !L) return 0;
  if (last.e !== null && last.e < L - 0.35) return 0;                 // (sound after the last silence)
  if (last.s <= 0.08) return 0;                                       // (nothing but silence: left alone)
  return Math.max(0, L - last.s);
}

// starts ffmpeg: (args) → a child process (stderr is read)
function ffmpegRun(args) {
  const p = spawn(process.env.BKP_FFMPEG || 'ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try { if (p.pid) os.setPriority(p.pid, 10); } catch {}
  return p;
}
// run(args) → its stderr text ('' when it could not run)
function ff(run, args, ms = 25000) {
  return new Promise((res) => {
    let err = '', p;
    try { p = run(args); } catch { res(''); return; }
    if (!p) { res(''); return; }
    // (a runner for tests may answer with the text itself)
    if (typeof p === 'string' || (p && typeof p.then === 'function')) { Promise.resolve(p).then((t) => res(String(t || '')), () => res('')); return; }
    const timer = setTimeout(() => { try { p.kill(); } catch {} }, ms);
    p.stderr && p.stderr.on('data', (d) => { if (err.length < 400000) err += d; });
    p.stdout && p.stdout.on('data', () => {});
    // (cut off by the limit, or ffmpeg failed: what it had said so far is not an answer — a pause heard last would be
    // taken for the end of the song, and kept)
    p.on('close', (code) => { clearTimeout(timer); res(code === 0 ? err : ''); });
    p.on('error', () => { clearTimeout(timer); res(''); });
  });
}
// { a: silence at the start, b: silence at the end, d: the file's length } — seconds
async function analyse(file, run = ffmpegRun) {
  const filter = ['-vn', '-sn', '-dn', '-af', `silencedetect=noise=${NOISE}:d=${MIN}`, '-f', 'null', '-'];
  const head = await ff(run, ['-hide_banner', '-nostats', '-t', String(HEAD), '-i', file, ...filter]);
  const dur = parse(head).dur;
  if (!head) return null;
  // (a file shorter than the part looked at was heard whole the first time)
  const tail = dur > 0 && dur <= HEAD ? head : await ff(run, ['-hide_banner', '-nostats', '-sseof', String(-HEAD), '-i', file, ...filter]);
  if (!tail) return null;                              // (the end could not be read this time: asked again later)
  let a = leadOf(head), b = trailOf(tail);
  if (dur && a + b > dur - 5) { a = 0; b = 0; }        // (hardly any sound at all: it plays as it is)
  return { a: round2(a), b: round2(b), d: round2(dur) };
}

// The measuring with its memory: get(file) → Promise({ a, b } | null)
// opts: dataDir (silence.json goes there), run (ffmpeg; tests), saveMs (how soon after a change the file is written)
class Silence {
  constructor({ dataDir, run = ffmpegRun, saveMs = 10000 } = {}) {
    this.file = dataDir ? path.join(dataDir, 'silence.json') : null;
    this.run = run; this.saveMs = saveMs;
    this.map = null; this.timer = null; this.chain = Promise.resolve();
    this.jobs = 0;          // files measured (tests)
  }
  async load() {
    if (this.map) return this.map;
    try { this.map = new Map(Object.entries(JSON.parse(await fsp.readFile(this.file, 'utf8')))); } catch { this.map = new Map(); }
    return this.map;
  }
  async get(p) {
    p = String(p || '');
    if (!p || /^[a-z][a-z0-9+.-]+:\/\//i.test(p)) return null;
    const map = await this.load();
    let st; try { st = await fsp.stat(p); } catch { return null; }
    if (!st.isFile()) return null;
    const had = map.get(p);
    if (had && had.s === st.size && had.m === Math.round(st.mtimeMs)) return { a: had.a, b: had.b };
    const job = this.chain.then(() => { this.jobs++; return analyse(p, this.run); }).catch(() => null);
    this.chain = job.then(() => {});
    const r = await job;
    if (!r) return null;
    if (map.size > KEEP) map.delete(map.keys().next().value);
    map.delete(p); map.set(p, { s: st.size, m: Math.round(st.mtimeMs), a: r.a, b: r.b });
    this.saveSoon();
    return { a: r.a, b: r.b };
  }
  saveSoon() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save().catch(() => {}), this.saveMs);
    this.timer.unref?.();
  }
  // one save at a time (a save by hand and the timer's at once both wrote the same .tmp file: one rename then failed)
  save() {
    if (!this.file || !this.map) return Promise.resolve();
    clearTimeout(this.timer); this.timer = null;
    const go = async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(this.map)), 'utf8');
      await fsp.rename(tmp, this.file);
    };
    const p = (this.saving || Promise.resolve()).catch(() => {}).then(go);
    this.saving = p;
    return p;
  }
  close() { if (this.timer) return this.save().catch(() => {}); return Promise.resolve(); }
}

module.exports = { parse, leadOf, trailOf, analyse, Silence, HEAD };
