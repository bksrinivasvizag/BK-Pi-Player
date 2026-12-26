// BK (Pi) Player — the Recorder: sound from a USB sound card's microphone or line input (a talk, a class, a mixer)
// written to a file on the Pi. It has nothing to do with playing — it records while the music plays, while it is
// stopped, or while a schedule runs. A port of the desktop BK Audio Player's Recorder; there the window captures the
// sound, here the server does:
//   arecord (the card's input: 16-bit, 48 kHz, stereo) → node (the recording volume, the level meters, Pause = the
//   sound is left out) → ffmpeg (MP3 / WAV / FLAC, written as it goes: a power cut loses seconds, not the recording)
// The user's rule: never from the card the player plays on (rec-inputs.js leaves it out; start() refuses it), and no
// "what the player plays" source on the Pi.
// While it records: a new file every … minutes when asked for (next(): nothing is lost between two files), a warning when
// no sound comes in, and the drive's free room is watched (under 500 MB the recording is stopped and saved). What it did
// is written in the Schedule log.
// Markers ("Marker 01" …) go into the file when it is finished (rec-markers.js). A recording cut off by a power cut or a
// crash is finished at the next start (recover): a small state file in the data folder says which file it was.
const { EventEmitter } = require('events');
const cp = require('child_process');
const fs = require('fs'), fsp = fs.promises, path = require('path');
const markers = require('./rec-markers');
const { listInputs, cardOf, defaultCard, readText } = require('./rec-inputs');

const FORMATS = {
  mp3: { ext: 'mp3', name: 'MP3', args: (o) => ['-c:a', 'libmp3lame', '-b:a', `${o.kbps}k`, '-metadata_header_padding', '65536'] },   // (room at the start of the file, for the markers)
  wav: { ext: 'wav', name: 'WAV', args: () => ['-c:a', 'pcm_s16le', '-rf64', 'auto'] },      // (rf64: a file over 4 GB — more than six hours — stays right)
  flac: { ext: 'flac', name: 'FLAC', args: () => ['-c:a', 'flac', '-compression_level', '5'] },
};
const KBPS = [64, 96, 128, 192, 256, 320];
const RATE = 48000;
const MIN_FREE = 500 * 1024 * 1024;           // a recording does not start with less room than this on the disk — and one that runs is stopped and saved
const SPLITS = [0, 15, 30, 60, 120, 240];     // "New file": every … minutes (0: one file for the whole recording)
const SILENCES = [0, 30, 60, 120, 300];       // "Warn when no sound comes in": after … seconds (0: never)
const QUIET = 0.001;                          // (−60 dB: below it, nothing is heard)
const AUDIO_EXT = /\.(mp3|wav|flac)$/i;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const pad = (n) => String(n).padStart(2, '0');
const DEFAULTS = { input: '', inputName: '', format: 'mp3', kbps: 192, mono: false, gain: 100, name: '', folder: '', askStop: true, markList: false, split: 0, silence: 60 };

// what a file's name can't hold, out
const fileSafe = (s, max = 120) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, max);
// "Recording 2026-12-09 19-50-12" — or "Murli class 2026-12-09 19-50-12" (the start chosen in Settings › Recording, or a schedule's)
function fileName(at = new Date(), start = '') {
  return `${fileSafe(start, 60) || 'Recording'} ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
}
// (several recorders write at the same time: a name one of them is about to use counts as taken too)
const reserved = new Set(), nameKey = (f) => path.normalize(f).toLowerCase();
const taken = (f) => (reserved.has(nameKey(f)) ? Promise.resolve(true) : fsp.access(f).then(() => true, () => false));
// a file name that isn't taken: "Name.mp3", "Name (2).mp3" … — nor its list of markers ("Name markers.csv" is the same
// for every format: a recording of the same name must not write over another one's markers)
async function freeFile(dir, base, ext) {
  for (let n = 1; n < 1000; n++) {
    const f = path.join(dir, `${base}${n > 1 ? ` (${n})` : ''}.${ext}`), keys = [nameKey(f), nameKey(markers.listFile(f))];
    if (await taken(f) || await taken(markers.listFile(f))) continue;
    if (keys.some(k => reserved.has(k))) continue;          // (another recorder took it while this one looked)
    for (const k of keys) reserved.add(k);
    const t = setTimeout(() => { for (const k of keys) reserved.delete(k); }, 30000); t.unref?.();
    return f;
  }
  return path.join(dir, `${base} ${Date.now()}.${ext}`);
}
// the next time of the clock a new file begins: every hour is on the hour (0: never). A file is never shorter than a minute
function nextFileAt(minutes, now = Date.now()) {
  if (!(minutes > 0)) return 0;
  const d = new Date(now), midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), step = minutes * 60000;
  let at = midnight + (Math.floor((now - midnight) / step) + 1) * step;
  if (at - now < 60000) at += step;
  return at;
}
const silenceWords = (s) => s < 60 ? `${s} seconds` : s === 60 ? 'a minute' : `${Math.round(s / 60)} minutes`;
const mbWords = (b) => b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`;      // a file's size
const freeWords = (b) => b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1048576))} MB`;    // a drive's free room
function ffArgs(o, file) {
  const f = FORMATS[o.format] || FORMATS.mp3;
  return ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 's16le', '-ar', String(o.rate), '-ac', '2', '-i', 'pipe:0',
    ...(o.mono ? ['-ac', '1'] : []), ...f.args(o),
    '-flush_packets', '1',          // every piece goes to the disk at once: a power cut or a crash loses seconds, not the recording
    '-y', file];
}
const arecordArgs = (dev, rate = RATE) => ['-D', dev, '-f', 'S16_LE', '-r', String(rate), '-c', '2', '-t', 'raw', '-q'];
// a sound input's id is always a card and its device, as rec-inputs.js lists them: "plughw:CARD=Device,DEV=0". Nothing
// else is kept or given to arecord — ALSA takes other names too (a "file" device writes to any file, or runs a command)
const INPUT_ID = /^plughw:CARD=[A-Za-z0-9_-]+,DEV=\d+$/;
// what waits in memory for ffmpeg, at most (about six minutes of sound): over it, the recording ends
const MAX_WAITING = 64 * 1024 * 1024;

function cleanSettings(x, musicDir) {
  const r = x && typeof x === 'object' ? x : {};
  // (the desktop's names are taken too: source, sourceName, prefix, confirmStop)
  const pick = (a, b) => (r[a] !== undefined ? r[a] : r[b]);
  const gain = pick('gain');
  const folder = typeof r.folder === 'string' && path.isAbsolute(r.folder) ? path.resolve(r.folder) : '';
  const input = String(pick('input', 'source') || '');
  return {
    input: INPUT_ID.test(input) ? input : '', inputName: String(pick('inputName', 'sourceName') || '').slice(0, 120),
    format: FORMATS[r.format] ? r.format : 'mp3', kbps: KBPS.includes(+r.kbps) ? +r.kbps : 192, mono: !!r.mono,
    gain: gain !== undefined && Number.isFinite(+gain) ? Math.max(0, Math.min(200, Math.round(+gain))) : 100,
    name: String(pick('name', 'prefix') || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').slice(0, 60), folder: folder && musicDir && path.resolve(folder) === path.resolve(musicDir, 'Recordings') ? '' : folder,
    askStop: pick('askStop', 'confirmStop') !== false, markList: !!r.markList,
    split: SPLITS.includes(+r.split) ? +r.split : 0, silence: r.silence !== undefined && r.silence !== null && SILENCES.includes(+r.silence) ? +r.silence : 60,
  };
}

// A WAV cut off by a power cut: its head still says "no sound" (ffmpeg writes the lengths at the end). The lengths are
// put right from the file's size (a file over 4 GB is turned into RF64, in the room ffmpeg keeps for that: its JUNK part).
async function repairWav(file) {
  const fh = await fsp.open(file, 'r+');
  try {
    const size = (await fh.stat()).size, head = Buffer.alloc(Math.min(size, 65536));
    await fh.read(head, 0, head.length, 0);
    const kind = head.toString('latin1', 0, 4);
    if ((kind !== 'RIFF' && kind !== 'RF64') || head.toString('latin1', 8, 12) !== 'WAVE') return false;
    let at = 12, junk = -1, data = -1;
    while (at + 8 <= head.length) {
      const id = head.toString('latin1', at, at + 4), len = head.readUInt32LE(at + 4);
      if (id === 'JUNK' || id === 'ds64') junk = at;
      if (id === 'data') { data = at; break; }
      at += 8 + len + (len & 1);
    }
    if (data < 0) return false;
    const dataLen = size - (data + 8);
    if (kind === 'RIFF' && size - 8 <= 0xFFFFFFFF) {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(size - 8, 0); await fh.write(b, 0, 4, 4);
      b.writeUInt32LE(dataLen, 0); await fh.write(b, 0, 4, data + 4);
      return true;
    }
    // over 4 GB: RF64 with a ds64 part (in the JUNK room right after WAVE, 28 bytes or more)
    if (junk !== 12 || head.readUInt32LE(16) < 28) return false;
    const ds = Buffer.alloc(8 + 28);
    ds.write('ds64', 0, 'latin1'); ds.writeUInt32LE(28, 4);
    ds.writeBigUInt64LE(BigInt(size - 8), 8); ds.writeBigUInt64LE(BigInt(dataLen), 16); ds.writeBigUInt64LE(0n, 24); ds.writeUInt32LE(0, 32);
    await fh.write(Buffer.from('RF64'), 0, 4, 0);
    const ff = Buffer.alloc(4, 0xFF);
    await fh.write(ff, 0, 4, 4); await fh.write(ff, 0, 4, data + 4);
    await fh.write(ds, 0, 8, 12); await fh.write(ds, 8, 28, 20);
    return true;
  } finally { await fh.close().catch(() => {}); }
}

class Recorder extends EventEmitter {
  // o: { cfg (the audio settings), dataDir, musicDir, log, toast(msg, error), outCard: () → the player's card or its device id
  //      ('' / 'default' = the System default), folderOk(p) → may recordings go there, now() (ms),
  //      spawn(cmd, args, opts) (tests: pretend arecord / ffmpeg), run(cmd, args) → text (arecord -l), readFile(file) → text,
  //      freeSpace(dir) → bytes, ffmpeg / arecord (program names), idleMs (the meters' capture stops this long after the last look),
  //      Recorders 1–3 (rec-rack.js): label (its name), stateName (its own state file), quietEnd (an end it did not ask for is
  //      said by the rack, not here), inputTaken(id) → the name of another recorder that records from that input,
  //      inputWanted(id) → the others stop listening to it for their meters }
  constructor(o = {}) {
    super();
    this.o = o;
    this.cfg = o.cfg; this.dataDir = o.dataDir || ''; this.musicDir = o.musicDir || '';
    this.log = o.log || (() => {}); this.toastFn = o.toast || (() => {});
    this.now = o.now || (() => Date.now());
    this.spawn = o.spawn || ((cmd, args, opts) => cp.spawn(cmd, args, opts));
    this.ffmpeg = o.ffmpeg || 'ffmpeg'; this.arecord = o.arecord || 'arecord';
    this.idleMs = o.idleMs || 3000;
    this.job = null;            // the recording
    this.cap = null;            // the sound coming in (arecord): for the recording and the meters
    this.lastSaved = null;      // the last recording saved: { file, name, size, secs, format, markers, markersIn, markerList }
    this.peaks = [];            // [{ t, l, r, clip }] — the last moments' loudest samples
    this.lastPoll = 0;
    this.timer = null;
    this.starting = false;
  }
  toast(msg, error = false) { try { this.toastFn(msg, error); } catch {} }
  // its name in what it says ("Recorder"; Recorders 1–3 have their own)
  label() { const l = this.o.label; return String((typeof l === 'function' ? l() : l) || 'Recorder'); }
  // what it did, into the Schedule log: "●  Recorder: saved …"
  say(words) { try { if (this.o.hist) this.o.hist([`●  ${this.label()}: ${words}`]); } catch {} }
  changed() { this.emit('change'); }
  stateFile() { return this.dataDir ? path.join(this.dataDir, this.o.stateName || 'recording.json') : ''; }

  // ---------------- settings (Settings › Recording) ----------------
  settings() { return cleanSettings(this.cfg ? this.cfg.get('rec', {}) : {}, this.musicDir); }
  folder(s = this.settings()) { return s.folder || path.join(this.musicDir || this.dataDir, 'Recordings'); }
  setSettings(p = {}) {
    const cur = this.settings(), next = { ...cur };
    for (const [a, b] of [['input', 'source'], ['inputName', 'sourceName'], ['name', 'prefix'], ['askStop', 'confirmStop']]) if (p[b] !== undefined && p[a] === undefined) p = { ...p, [a]: p[b] };
    for (const k of Object.keys(DEFAULTS)) if (p[k] !== undefined) next[k] = p[k];
    if (p.folder !== undefined) {
      const f = String(p.folder || '').trim();
      if (f && (!path.isAbsolute(f) || !this.folderOk(path.resolve(f)))) return { ok: false, error: 'Recordings can go to a folder of the music library, a pendrive or the NAS' };
    }
    const s = cleanSettings(next, this.musicDir);
    this.cfg.set({ rec: s });
    if (this.job) {                                        // (the recording volume changes the recording at once)
      this.job.gain = s.gain;
      if (s.split !== cur.split) this.job.splitAt = nextFileAt(s.split, this.now());      // (and so does "New file": the next one begins at its next time of the clock)
    }
    if (this.cap && !this.job && this.cap.dev !== s.input) this.stopCapture();          // (the meters follow the new input)
    this.changed();
    return { ok: true, settings: s };
  }
  folderOk(p) {
    if (this.o.folderOk) { try { return !!this.o.folderOk(p); } catch { return false; } }
    const root = path.resolve(this.musicDir || this.dataDir || '/');
    return p === root || p.startsWith(root + path.sep);
  }

  // ---------------- the inputs ----------------
  // the card the player plays on (System default: the card ALSA plays it on — the same as cardBusy() works it out)
  outCard() {
    let v = '';
    try { v = String((this.o.outCard && this.o.outCard()) || ''); } catch {}
    if (/CARD=/.test(v)) return cardOf(v);
    if (v === '' || v === 'default' || v === 'auto') { const rf = this.o.readFile || readText; return defaultCard(rf('/proc/asound/cards'), rf('/etc/asound.conf')); }
    return v.replace(/^alsa\//, '');
  }
  inputs() { return listInputs({ run: this.o.run, readFile: this.o.readFile, outCard: () => this.outCard() }); }
  // another recorder that records from this input at this moment: its name ('' : none). ALSA opens an input once
  takenBy(id) { try { return (this.o.inputTaken && id && this.o.inputTaken(id)) || ''; } catch { return ''; } }

  // ---------------- the sound coming in ----------------
  // dev: the ALSA device (plughw:CARD=…,DEV=0). Answers when arecord has started (or could not).
  startCapture(dev) {
    if (this.cap && this.cap.dev === dev && !this.cap.ended) return this.cap;
    this.stopCapture();
    let p;
    try { p = this.spawn(this.arecord, arecordArgs(dev), { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (err) { this.capError = `The sound input could not be opened (${(err && err.message) || err})`; return null; }
    const cap = { p, dev, rest: null, err: '', ended: false, at: this.now() };
    this.cap = cap; this.capError = '';
    p.stdout.on('data', (d) => this.onSound(cap, d));
    if (p.stderr) p.stderr.on('data', (d) => { if (cap.err.length < 4000) cap.err += d; });
    const end = (code) => {
      if (cap.ended) return;
      cap.ended = true;
      if (this.cap === cap) this.cap = null;
      if (cap.stopped) return;
      const why = cap.err.trim().split(/\r?\n/).pop() || `the sound input stopped (${code})`;
      this.capError = /No such|cannot find|Unknown PCM|audio open error/i.test(why) ? 'The sound input is not connected' : /busy/i.test(why) ? 'The sound input is busy (another program records from it)' : why;
      this.capFailAt = this.now();
      if (this.job && this.job.cap === cap && !this.job.stopping) this.ended(this.job, `the sound input stopped — ${this.capError}`, 'input');
    };
    p.on('close', end);
    p.on('error', (e) => { cap.err += String((e && e.message) || e); end(-1); });
    return cap;
  }
  stopCapture() {
    const cap = this.cap;
    if (!cap) return;
    cap.stopped = true; this.cap = null;
    try { cap.p.kill('SIGTERM'); } catch {}
  }
  // 16-bit samples, left and right in turn: the recording volume, the meters, and — while it records — the file
  onSound(cap, chunk) {
    let b = cap.rest ? Buffer.concat([cap.rest, chunk]) : chunk;
    const n = b.length - (b.length % 4);
    cap.rest = n < b.length ? Buffer.from(b.subarray(n)) : null;
    if (!n) return;
    const j = this.job && this.job.cap === cap ? this.job : null;
    const gain = (j ? j.gain : this.settings().gain) / 100;
    const out = Buffer.alloc(n); b.copy(out, 0, 0, n);
    const s = new Int16Array(out.buffer, out.byteOffset, n / 2);
    let l = 0, r = 0, clip = false;
    for (let i = 0; i < s.length; i += 2) {
      let a = s[i], c = s[i + 1];
      if (gain !== 1) {
        a = Math.round(a * gain); c = Math.round(c * gain);
        if (a > 32767) a = 32767; else if (a < -32768) a = -32768;
        if (c > 32767) c = 32767; else if (c < -32768) c = -32768;
        s[i] = a; s[i + 1] = c;
      }
      const aa = a < 0 ? -a : a, cc = c < 0 ? -c : c;
      if (aa > l) l = aa; if (cc > r) r = cc;
    }
    if (l >= 32767 || r >= 32767) clip = true;
    const t = this.now();
    cap.last = t;
    if (j && (j.paused || Math.max(l, r) / 32767 > QUIET)) j.heardAt = t;      // (the "no sound" warning: something was heard — or it is paused)
    this.peaks.push({ t, l: Math.min(1, l / 32767), r: Math.min(1, r / 32767), clip });
    while (this.peaks.length && t - this.peaks[0].t > 1000) this.peaks.shift();
    if (j && !j.paused && !j.stopping) {
      // ffmpeg does not take the sound (its folder — a NAS, a pendrive — does not answer): what waits for it is kept in
      // memory, and that has an end. The recording stops there, with what was written, instead of the whole player
      if (j.ff.stdin && j.ff.stdin.writableLength > MAX_WAITING) { this.ended(j, 'the file could not be written (the folder does not answer)', 'file'); return; }
      j.bytes += n;
      try { j.ff.stdin.write(out); } catch {}
    }
  }
  // the meters: the loudest of the last moment (0 … 1, left and right); a look keeps the input open (for 3 s)
  levels() {
    const now = this.now();
    this.lastPoll = now;
    if (!this.cap && !this.job) {
      const s = this.settings();
      if (this.capFailAt && now - this.capFailAt < 2000) return { ok: true, l: 0, r: 0, clip: false, live: false, error: this.capError || 'The sound input could not be opened' };   // (not a new try on every look)
      const other = this.takenBy(s.input);
      if (other) return { ok: true, l: 0, r: 0, clip: false, live: false, error: `“${other}” is recording from this input` };
      if (s.input && INPUT_ID.test(s.input) && cardOf(s.input) !== this.outCard()) this.startCapture(s.input);      // (only a card's own input is ever opened)
      else return { ok: true, l: 0, r: 0, clip: false, live: false, error: s.input ? 'The player plays on that sound card — choose another input' : 'No sound input chosen' };
    }
    const recent = this.peaks.filter(p => now - p.t <= 150);
    const l = Math.max(0, ...recent.map(p => p.l)), r = Math.max(0, ...recent.map(p => p.r));
    return { ok: true, l, r, clip: recent.some(p => p.clip), live: !!(this.cap && now - (this.peaks.length ? this.peaks[this.peaks.length - 1].t : 0) < 400), ...(this.capError && !this.cap ? { error: this.capError } : {}) };
  }

  // ---------------- recording ----------------
  active() { return !!this.job; }
  // o: { name (the start of the file's name; the date and time follow), sched (a recording schedule's: { id, name, key, endAt }) }
  async start(o = {}) {
    if (this.job || this.starting) return { ok: false, error: 'A recording is already running' };
    this.starting = true;
    try {
      const s = this.settings();
      if (!s.input) return { ok: false, error: 'Choose the sound input first — Settings › Recording' };
      const { inputs, out, all } = await this.inputs();
      const card = cardOf(s.input);
      if (card && card === out.card) return { ok: false, error: `The player plays on “${out.label || card}” — the Recorder records from another sound card. Choose another input in Settings › Recording.` };
      const inp = inputs.find(d => d.id === s.input) || inputs.find(d => d.card === card);
      if (!inp) return { ok: false, error: all.some(d => d.card === card) ? 'That sound card plays the music — choose another input' : `The sound input “${s.inputName || card || s.input}” is not connected` };
      const other = this.takenBy(inp.id);
      if (other) return { ok: false, error: `“${other}” is recording from “${inp.label}” — one sound input goes to one recorder at a time` };
      const dir = this.folder(s);
      try { await Promise.race([fsp.mkdir(dir, { recursive: true }), new Promise((_r, no) => { const t = setTimeout(() => no(new Error('the folder does not answer')), 10000); t.unref?.(); })]); }
      catch (err) { return { ok: false, error: `Can’t use the folder “${dir}” (${(err && err.message) || err})` }; }
      const free = await this.freeSpace(dir);
      if (free !== null && free < MIN_FREE) return { ok: false, error: `Not enough room on the disk for a recording (${Math.round(free / 1048576)} MB free)` };
      const at = new Date(this.now());
      const nameStart = o.name !== undefined && fileSafe(o.name, 60) ? o.name : s.name;
      const file = await freeFile(dir, fileName(at, nameStart), FORMATS[s.format].ext);
      if (this.o.inputWanted) { try { await this.o.inputWanted(inp.id); } catch {} }      // (another recorder's meter lets the input go)
      const cap = this.startCapture(inp.id);
      if (!cap) return { ok: false, error: this.capError || 'The sound input could not be opened' };
      const now = this.now();
      // (part: which file of this recording; before: the sound in the files before it; splitAt: when the next file begins)
      const job = { cap, file, format: s.format, kbps: s.kbps, mono: s.mono, rate: RATE, gain: s.gain, bytes: 0, paused: false, stopping: false, err: '',
        marks: [], listed: Promise.resolve(), markList: s.markList, startedAt: now, input: inp, stopAt: null, sched: o.sched || null, done: null, ended: false,
        nameStart, part: 1, before: 0, splitAt: nextFileAt(s.split, now), heardAt: now, quiet: false, freeAt: now };
      const bad = this.openFile(job);
      if (bad) return { ok: false, error: bad };
      this.job = job;
      this.writeState(job);
      this.log(`recorder: recording “${path.basename(file)}” from ${inp.label} (${FORMATS[s.format].name}${s.format === 'mp3' ? ` ${s.kbps} kbps` : ''}${s.mono ? ', mono' : ''})`);
      if (!job.sched) this.say(`records — ${path.basename(file)}`);          // (a schedule's start is written by the schedule)
      this.changed();
      return { ok: true, file: path.basename(file), name: path.basename(file).replace(AUDIO_EXT, ''), format: s.format, input: inp.label };
    } finally { this.starting = false; }
  }
  // ffmpeg for the job's file, with its end noticed → '' or why it could not start
  openFile(job) {
    let ff;
    try { ff = this.spawn(this.ffmpeg, ffArgs({ format: job.format, kbps: job.kbps, mono: job.mono, rate: job.rate }, job.file), { stdio: ['pipe', 'ignore', 'pipe'] }); }
    catch (err) { return `The recorder could not start (${(err && err.message) || err})`; }
    job.ff = ff;
    job.done = new Promise((res) => {
      const end = (code) => {
        if (job.ended) return;
        job.ended = true; res(code);
        if (this.job === job && !job.stopping) this.ended(job, job.err.trim().split(/\r?\n/).pop() || `the file could not be written (${code})`, 'file');
      };
      ff.on('close', end); ff.on('error', (e) => { job.err += String((e && e.message) || e); end(-1); });
    });
    if (ff.stderr) ff.stderr.on('data', (d) => { if (job.err.length < 4000) job.err += d; });
    if (ff.stdin && ff.stdin.on) ff.stdin.on('error', () => {});
    return '';
  }
  // the recording goes on in a new file ("a new file every hour"): the new file is opened first, then the sound goes to
  // it from one piece to the next — nothing is lost between the two — and the file so far is finished behind it.
  // → { ok, file: the new one, saved: the finished one's result }
  async next() {
    const old = this.job;
    if (!old || old.stopping || old.splitting) return { ok: false, error: 'Nothing is being recorded' };
    old.splitting = true;
    try {
      const now = this.now();
      old.splitAt = nextFileAt(this.settings().split, now);                      // (a file that can't be opened is not tried again every half second)
      const file = await freeFile(path.dirname(old.file), fileName(new Date(now), old.nameStart), FORMATS[old.format].ext);
      const job = { ...old, file, bytes: 0, err: '', marks: [], listed: Promise.resolve(), done: null, ended: false, stopping: false, splitting: false,
        part: old.part + 1, before: old.before + old.bytes, splitAt: old.splitAt };
      const bad = this.openFile(job) || await this.opened(job);                // (meanwhile the sound still goes to the file it has)
      if (bad) return { ok: false, error: bad };
      if (this.job !== old || old.stopping) { this.drop(job); return { ok: false, error: 'The recording has ended' }; }
      job.before = old.before + old.bytes;
      this.job = job;                                    // from the next piece of sound on: the new file
      this.writeState(job);
      this.changed();
      const saved = await this.closeFile(old);
      if (saved.ok) this.lastSaved = { ...saved, at: this.now() };
      this.log(`recorder: ${saved.ok ? `saved “${saved.file}” (${Math.round(saved.secs)} s)` : `“${saved.file}” not saved — ${saved.error}`} — it goes on in “${path.basename(file)}”`);
      this.say(saved.ok ? `saved ${saved.file} (${fmtSecs(saved.secs)}, ${mbWords(saved.size)}) — it goes on in ${path.basename(file)}` : `⚠ ${saved.file} could not be saved (${saved.error}) — it goes on in ${path.basename(file)}`);
      this.changed();
      return { ok: true, file: path.basename(file), saved };
    } finally { old.splitting = false; }
  }
  // the new file is there (ffmpeg made it) → '' — or ffmpeg stopped at once (the folder can't be written): why.
  // (not there after three seconds, ffmpeg still running: a slow drive — it is used)
  async opened(job) {
    for (let i = 0; i < 60 && !job.ended; i++) {
      if (await fsp.access(job.file).then(() => true, () => false)) break;
      await new Promise(r => { const t = setTimeout(r, 50); t.unref?.(); });
    }
    if (!job.ended) return '';
    fsp.unlink(job.file).catch(() => {});
    return job.err.trim().split(/\r?\n/).pop() || 'the file could not be opened';
  }
  // a file that was opened and is not needed after all
  drop(job) { job.stopping = true; try { job.ff.kill(); } catch {} job.done.then(() => fsp.unlink(job.file).catch(() => {})); }
  async freeSpace(dir) {
    if (this.o.freeSpace) { try { return await this.o.freeSpace(dir); } catch { return null; } }
    // (the folder may not be there yet: the nearest folder above it that is)
    for (let d = path.resolve(dir), i = 0; i < 40; i++) {
      try { const st = await fsp.statfs(d); return Number(st.bavail) * Number(st.bsize); } catch {}
      const up = path.dirname(d); if (up === d) break; d = up;
    }
    return null;
  }
  pause(on = true) {
    const j = this.job;
    if (!j || j.stopping) return { ok: false, error: 'Nothing is being recorded' };
    if (j.paused === !!on) return { ok: true };
    j.paused = !!on;
    this.log(`recorder: ${on ? 'paused' : 'goes on'}`);
    this.changed();
    return { ok: true, msg: on ? 'Recording paused' : 'Recording again' };
  }
  // a marker at this moment of the recording: "Marker 01", "Marker 02" … (or the name given). It is noted in a list
  // beside the recording at once (a crash loses no marker), and put into the file itself when the recording ends.
  mark(name) {
    const j = this.job;
    if (!j || j.stopping) return { ok: false, error: 'Nothing is being recorded' };
    const frame = Math.floor(j.bytes / 4), last = j.marks[j.marks.length - 1];
    if (last && frame - last.frame < j.rate * 0.4) return { ok: true, ...last, count: j.marks.length, same: true };   // (a double click is one marker)
    if (j.marks.length >= 999) return { ok: false, error: 'This recording has 999 markers: no more fit' };
    const n = j.marks.length + 1;
    const m = { n, name: markers.cleanName(name) || markers.markerName(n), frame, secs: frame / j.rate };
    j.marks.push(m);
    const all = j.marks.slice();
    j.listed = j.listed.then(() => markers.writeList(j.file, all, j.rate)).catch(() => {});
    this.writeState(j);
    this.changed();
    return { ok: true, ...m, count: n };
  }
  // "Stop at…": stop and save by itself — kind 'in' (mins from now, or h + m), 'at' (a time of day: today, or tomorrow
  // when it has passed), 'off' (it goes on until it is stopped; a schedule's own end no longer counts either)
  stopAt(o = {}) {
    const j = this.job;
    if (!j || j.stopping) return { ok: false, error: 'Nothing is being recorded' };
    const now = this.now();
    let at = 0;
    if (o.kind === 'in') {
      const mins = o.mins !== undefined ? Math.round(+o.mins) : Math.round((+o.h || 0) * 60 + (+o.m || 0));
      if (!(mins >= 1 && mins <= 24 * 60 - 1)) return { ok: false, error: 'Type how long it goes on recording: 0:01 to 23:59' };
      at = now + mins * 60000;
    } else if (o.kind === 'at') {
      if (!HM.test(String(o.time || ''))) return { ok: false, error: 'Type the time of day it stops at' };
      const d = new Date(now); d.setHours(+o.time.slice(0, 2), +o.time.slice(3, 5), 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      at = d.getTime();
    } else if (o.kind !== 'off') return { ok: false, error: 'bad request' };
    j.stopAt = at ? { at, kind: o.kind } : null;
    if (j.sched) j.sched.endAt = 0;                  // (a scheduled recording: its own end no longer counts)
    const hm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const tomorrow = at && new Date(at).toDateString() !== new Date(now).toDateString() ? ' tomorrow' : '';
    const msg = at ? `The recording stops by itself at ${hm(at)}${tomorrow}` : 'The recording no longer stops by itself — end it with “Stop and save”';
    this.log(`recorder: ${msg}`);
    this.changed();
    return { ok: true, at, msg };
  }
  // when it stops by itself: "Stop at…", else its schedule's end (0: it doesn't)
  stopTime(j = this.job) { return !j ? 0 : j.stopAt ? j.stopAt.at : j.sched && j.sched.endAt ? j.sched.endAt : 0; }
  // the file is finished and closed: { ok, file, name, size, secs, format, markers, markersIn, markerList }
  async stop(why = '') {
    const j = this.job;
    if (!j) return { ok: false, error: 'Nothing is being recorded' };
    if (j.stopping) { await j.finished; return j.result || { ok: false, error: 'Nothing is being recorded' }; }
    j.stopping = true;
    j.finished = this.finish(j, why);
    return j.finished;
  }
  async finish(j, why) {
    if (j.cap && !(this.lastPoll && this.now() - this.lastPoll < this.idleMs)) this.stopCapture();     // (the meters keep it while someone looks)
    const r = await this.closeFile(j);
    if (r.ok) this.lastSaved = { ...r, at: this.now() };
    j.result = r;
    this.clearState();
    if (this.job === j) this.job = null;
    const secs = j.bytes / (j.rate * 4);
    this.log(`recorder: ${r.ok ? `saved “${r.file}” (${Math.round(secs)} s${r.markers ? `, ${r.markers} marker${r.markers === 1 ? '' : 's'}` : ''})` : `not saved — ${r.error}`}${why ? ` — ${why}` : ''}`);
    this.say(r.ok ? `saved ${r.file} (${fmtSecs(r.secs)}, ${mbWords(r.size)})` : `⚠ the recording could not be saved: ${r.error}`);
    this.emit('ended', { sched: j.sched, result: r, why, kind: j.endKind || '', free: j.endFree });      // (kind: 'input' | 'file' | 'full' — it ended without being asked to)
    this.changed();
    return r;
  }
  // a file is closed and its markers are put in: its result (what stop() answers)
  async closeFile(j) {
    try { j.ff.stdin.end(); } catch {}
    const code = await Promise.race([j.done, new Promise(r => { const t = setTimeout(r, 20000); t.unref?.(); })]);
    if (!j.ended) { try { j.ff.kill(); } catch {} }
    let size = 0; try { size = (await fsp.stat(j.file)).size; } catch {}
    // ffmpeg did not finish the file (it stopped or was stopped): a WAV's lengths are put right, as after a power cut
    if (size && j.format === 'wav' && code !== 0) await repairWav(j.file).catch(() => false);
    const secs = j.bytes / (j.rate * 4);
    let r;
    if (!size) r = { ok: false, error: j.err.trim().split(/\r?\n/).pop() || 'Nothing was written', file: path.basename(j.file) };
    else {
      // the markers: into the file (WAV, MP3); the list beside it stays when asked for, or when the file can't hold them
      let markersIn = '';
      if (j.marks.length) {
        await j.listed;
        const inFile = await markers.embed(j.file, j.format, j.marks, j.rate);
        markersIn = inFile ? 'file' : 'list';
        if (inFile) { try { size = (await fsp.stat(j.file)).size; } catch {} if (!j.markList) await fsp.unlink(markers.listFile(j.file)).catch(() => {}); }
        else await markers.writeList(j.file, j.marks, j.rate).catch(() => {});
      }
      r = { ok: true, file: path.basename(j.file), name: path.basename(j.file).replace(AUDIO_EXT, ''), size, secs, format: j.format, markers: j.marks.length, markersIn,
        markerList: j.marks.length && (markersIn === 'list' || j.markList) ? path.basename(markers.listFile(j.file)) : '' };
    }
    return r;
  }
  // it stopped by itself (the sound card was unplugged, the disk is full): what was recorded is saved
  ended(j, why, kind = 'file') {
    if (j.stopping) return;
    j.endKind = kind;
    if (this.o.quietEnd) { this.stop(why).catch(() => {}); return; }       // (Recorders 1–3: the rack says it, and tries again)
    this.say(`⚠ the recording stopped: ${why}`);
    this.stop(why).then((r) => this.toast(r && r.ok ? `The recording stopped: ${why} — saved: ${r.file}` : `The recording stopped: ${why}`, true)).catch(() => {});
  }
  // the timers' work: "Stop at…" and a schedule's end; the meters' input closes when nobody looks
  tick() {
    const now = this.now(), j = this.job;
    if (j && !j.stopping) {
      if (j.stopAt && now >= j.stopAt.at) {
        this.stop('its set time came').then((r) => { if (r && r.ok) this.toast(`The recording stopped at its set time — saved: ${r.file} (${fmtSecs(r.secs)})`); });
      } else if (j.sched && j.sched.endAt && now >= j.sched.endAt) {
        const name = j.sched.name;
        this.stop(`the end of the recording schedule “${name}”`).then((r) => { if (r && r.ok) this.toast(`Scheduled recording “${name}” — stopped and saved`); });
      } else this.care(j, now);
    }
    if (!this.job && this.cap && now - this.lastPoll > this.idleMs) this.stopCapture();
  }
  // while it records: the warning when no sound comes in, a new file at its time of the clock, the drive's free room
  care(j, now) {
    const s = this.settings();
    if (j.paused) j.heardAt = now;
    const quiet = s.silence > 0 && now - j.heardAt > s.silence * 1000;
    if (quiet !== j.quiet) {
      j.quiet = quiet;
      if (quiet) {
        const w = `it records, but no sound has come in for ${silenceWords(s.silence)}`;
        this.toast(`${this.label()}: ${w} — look at the cable, the mixer or the microphone`, true);
        this.log(`recorder: ${w}`); this.say('⚠ ' + w);
      } else this.say('the sound is back');
      this.changed();
    }
    const end = this.stopTime(j);
    if (j.splitAt && now >= j.splitAt && !j.paused && !j.splitting && !(end && end - now < 5000)) {
      this.next().then((r) => {
        if (r && !r.ok && this.job && !this.job.stopping && r.error !== 'The recording has ended') {
          this.toast(`${this.label()}: the next file could not be opened — it goes on in the same file (${r.error})`, true);
          this.say(`⚠ a new file could not be opened — it goes on in the same file (${r.error})`);
        }
      }).catch(() => {});
    }
    if (now - j.freeAt >= 10000 && !j.freeBusy) {
      j.freeAt = now; j.freeBusy = true;
      this.freeSpace(path.dirname(j.file)).then((free) => {
        const cur = this.job;                              // (the same recording, perhaps in its next file by now)
        if (cur) cur.freeBusy = false;
        j.freeBusy = false;
        if (!cur || cur.stopping || cur.startedAt !== j.startedAt || free === null || free >= MIN_FREE) return;
        this.say(`⚠ stopped and saved: its drive is almost full (${freeWords(free)} free)`);
        cur.endKind = 'full'; cur.endFree = free;
        if (this.o.quietEnd) { this.stop('its drive is almost full').catch(() => {}); return; }
        this.stop('its drive is almost full').then(() => this.toast(`The recording was stopped and saved: only ${freeWords(free)} is free on that drive`, true)).catch(() => {});
      }).catch(() => { j.freeBusy = false; });
    }
  }
  run() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 500);
    this.timer.unref?.();
  }
  // the player closes (or the audio player is switched off): the recording is finished as it is
  async close() {
    clearInterval(this.timer); this.timer = null;
    if (this.job) await this.stop('the player was closed').catch(() => {});
    this.stopCapture();
  }

  // ---------------- what the pages show ----------------
  state() {
    const j = this.job;
    if (!j) return null;
    const at = this.stopTime(j);
    const last = j.marks[j.marks.length - 1];
    const s = this.settings();
    return {
      part: j.part, allSecs: (j.before + j.bytes) / (j.rate * 4), split: s.split, nextFileAt: j.splitAt || 0, quiet: !!j.quiet, silence: s.silence,
      on: true, paused: j.paused, stopping: j.stopping, secs: j.bytes / (j.rate * 4), secsAt: this.now(),
      file: path.basename(j.file), name: path.basename(j.file).replace(AUDIO_EXT, ''), format: j.format, kbps: j.kbps, mono: j.mono,
      bytes: Math.round(this.sizeNow(j)), marks: j.marks.length, lastMark: last ? { n: last.n, name: last.name, secs: last.secs } : null,
      stopAt: at ? { at, kind: j.stopAt ? j.stopAt.kind : 'sched' } : null,
      input: j.input.label, inputId: j.input.id, startedAt: j.startedAt, sched: j.sched ? { id: j.sched.id, name: j.sched.name } : null,
    };
  }
  // about how big the file is now
  sizeNow(j) { const s = j.bytes / (j.rate * 4); return j.format === 'mp3' ? j.kbps * 125 * s : j.bytes * (j.mono ? 0.5 : 1) * (j.format === 'flac' ? 0.6 : 1); }
  // the card it records from, when a page wants the player to play on it: not while it records ('default': the card
  // ALSA plays "System default" on)
  cardBusy(id) {
    const j = this.job;
    if (!j) return null;
    const v = String(id || ''), rf = this.o.readFile || readText;
    const c = /CARD=/.test(v) ? cardOf(v) : (v === '' || v === 'default' || v === 'auto') ? defaultCard(rf('/proc/asound/cards'), rf('/etc/asound.conf')) : '';
    const who = this.label() === 'Recorder' ? 'The Recorder' : `“${this.label()}”`;
    return c && c === j.input.card ? `${who} is recording from “${j.input.label}” — stop the recording first, or let the player play on another sound card` : null;
  }
  // the recordings in the folder, newest first
  async files(max = 20) {
    const dir = this.folder();
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return { ok: true, folder: dir, files: [] }; }
    const out = [];
    for (const n of names) {
      if (!AUDIO_EXT.test(n)) continue;
      try { const st = await fsp.stat(path.join(dir, n)); if (st.isFile()) out.push({ name: n, size: st.size, at: st.mtimeMs }); } catch {}
    }
    out.sort((a, b) => b.at - a.at);
    const cur = this.job ? path.basename(this.job.file) : '';
    return { ok: true, folder: dir, files: out.slice(0, max).map(f => (f.name === cur ? { ...f, recording: true } : f)) };
  }
  // GET …/api/recording?name=… — a recording (or its markers list) from the recordings folder, as a download
  download(req, res, name) {
    const n = String(name || '');
    const bad = (code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(msg); };
    if (!n || n !== path.basename(n) || n.startsWith('.') || !(AUDIO_EXT.test(n) || / markers\.csv$/i.test(n))) return bad(400, 'bad name');
    if (this.job && path.basename(this.job.file) === n) return bad(409, 'That file is still being recorded');
    const file = path.join(this.folder(), n);
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return bad(404, 'not found');
      const type = /\.mp3$/i.test(n) ? 'audio/mpeg' : /\.wav$/i.test(n) ? 'audio/wav' : /\.flac$/i.test(n) ? 'audio/flac' : 'text/csv; charset=utf-8';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(n)}` });
      if (req.method === 'HEAD') return res.end();
      const s = fs.createReadStream(file);
      s.on('error', () => res.destroy());
      s.pipe(res);
    });
  }

  // ---------------- a power cut or a crash ----------------
  writeState(j) {
    const f = this.stateFile(); if (!f) return;
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f + '.tmp', JSON.stringify({ file: j.file, format: j.format, rate: j.rate, startedAt: j.startedAt, markList: j.markList,
        marks: j.marks.map(m => ({ n: m.n, name: m.name, frame: m.frame })) }));
      fs.renameSync(f + '.tmp', f);
    } catch {}
  }
  clearState() { const f = this.stateFile(); if (f) { try { fs.unlinkSync(f); } catch {} } }
  // at start-up: a recording that was running when the Pi lost power (or the player stopped) is finished as it is
  async recover() {
    const f = this.stateFile(); if (!f) return null;
    let st;
    try { st = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { this.clearState(); return null; }
    this.clearState();
    if (!st || typeof st.file !== 'string') return null;
    let size = 0; try { size = (await fsp.stat(st.file)).size; } catch {}
    if (!size) { this.log(`recorder: the recording “${path.basename(st.file)}” was cut off before anything was written`); return null; }
    if (st.format === 'wav') await repairWav(st.file).catch(() => false);
    const marks = Array.isArray(st.marks) ? st.marks.filter(m => m && Number.isFinite(+m.frame)).map(m => ({ n: +m.n, name: markers.cleanName(m.name) || markers.markerName(+m.n || 1), frame: +m.frame })) : [];
    let markersIn = '';
    if (marks.length) {
      const inFile = await markers.embed(st.file, st.format, marks, +st.rate || RATE);
      markersIn = inFile ? 'file' : 'list';
      if (inFile && !st.markList) await fsp.unlink(markers.listFile(st.file)).catch(() => {});
      if (!inFile) await markers.writeList(st.file, marks, +st.rate || RATE).catch(() => {});
    }
    try { size = (await fsp.stat(st.file)).size; } catch {}
    const r = { file: path.basename(st.file), size, format: st.format, markers: marks.length, markersIn, recovered: true };
    this.lastSaved = { ...r, ok: true, name: r.file.replace(AUDIO_EXT, ''), at: this.now() };
    this.log(`recorder: the recording “${r.file}” was cut off (a power cut, or the player stopped) — what was recorded is kept${marks.length ? `, with its ${marks.length} marker${marks.length === 1 ? '' : 's'}` : ''}`);
    this.toast(`A recording was cut off (a power cut, or the player stopped) — what was recorded is kept: ${r.file}`);
    return r;
  }
}
const fmtSecs = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${pad(m)}` : m}:${pad(s % 60)}`; };

module.exports = { Recorder, FORMATS, KBPS, RATE, MIN_FREE, DEFAULTS, INPUT_ID, MAX_WAITING, SPLITS, SILENCES, fileName, fileSafe, freeFile, nextFileAt, silenceWords, mbWords, freeWords, ffArgs, arecordArgs, cleanSettings, repairWav, fmtSecs };
