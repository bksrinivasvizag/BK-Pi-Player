// Recorders 1, 2 and 3 — three recorders beside the Recorder (a port of the desktop BK Audio Player's recorders). Each
// has its own name, sound input, volume, format, folder, "new file" and "no sound" settings, and times at which it
// records by itself; all of them and the Recorder can record at the same time, each from its own sound input. Each one
// writes with the Recorder's own way of writing a file (recorder.js: arecord → node → ffmpeg), into its own file.
//   - Only a sound card's input is a source here: a Pi has no "what this player plays" to record from.
//   - One input goes to one recorder at a time (ALSA opens an input once); never the card the player plays on.
//   - Their times do not follow "Scheduler on". They wait while the Pi's clock is not right, like the recording schedules.
//   - Two times that meet (07:00–08:00, 08:00–09:00) give two files with nothing lost between them.
//   - The input unplugged, the drive gone or nearly full: what was recorded is saved, and it is tried again until the
//     end of its time. The player started again during a time: the rest of it is recorded.
// Kept in the audio settings: recRack (a list of three) and recRackRuns (what each time of today has come to).
const { EventEmitter } = require('events');
const path = require('path');
const { Recorder, FORMATS, KBPS, MIN_FREE, SPLITS, SILENCES, INPUT_ID, fileName, nextFileAt, freeWords, mbWords, fmtSecs } = require('./recorder');
const { due, next, occ, onDay, fileClean, ymdOf, hmOf, HM } = require('./rec-schedules');
const { cardOf } = require('./rec-inputs');
const { perHour, SPLIT_LIST, SILENCE_LIST } = require('./rec-handlers');
const { withTimeout } = require('./util');

const RACK_N = 3, MAX_TIMES = 48;
const START_ROOM = MIN_FREE + 200 * 1024 * 1024;       // (a little more than where it stops: it does not start and stop in turn)
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SOURCE_NOTE = 'On the Pi a recorder records from a sound card’s input. “What this player plays” is not a source here.';
const NO_INPUT = 'A Raspberry Pi has no sound input of its own: connect a USB sound card with a microphone or line input — another card than the one the player plays on.';
// the settings a page may send for one recorder (not "use": that is rackUse)
const FIELDS = ['name', 'input', 'inputName', 'format', 'kbps', 'mono', 'gain', 'folder', 'split', 'silence', 'enabled', 'times', 'repeat', 'days', 'date'];
const oneOf = (v, list) => v !== null && v !== '' && typeof v !== 'boolean' && list.includes(+v);

function clean(x, n) {
  x = x && typeof x === 'object' ? x : {};
  const seen = new Set(), times = [];
  for (const e of Array.isArray(x.times) ? x.times : []) {
    if (!e || !HM.test(e.t) || seen.has(e.t) || times.length >= MAX_TIMES) continue;
    seen.add(e.t); times.push({ t: e.t, until: HM.test(e.until) && e.until !== e.t ? e.until : '' });
  }
  const one = (v, list, def) => (v !== undefined && v !== null && list.includes(+v) ? +v : def);
  const input = String(x.input !== undefined ? x.input : x.source || ''), folder = typeof x.folder === 'string' && path.isAbsolute(x.folder) ? path.resolve(x.folder) : '';
  return { use: n === 0 || !!x.use,              // (Recorder 1 is always there; 2 and 3 are turned on in Settings › Recording)
    name: fileClean(x.name), input: INPUT_ID.test(input) ? input : '', inputName: String((x.inputName !== undefined ? x.inputName : x.sourceName) || '').slice(0, 120),
    format: FORMATS[x.format] ? x.format : 'mp3', kbps: one(x.kbps, KBPS, 192), mono: !!x.mono,
    gain: Number.isFinite(+x.gain) && x.gain !== undefined && x.gain !== null ? Math.max(0, Math.min(200, Math.round(+x.gain))) : 100,
    folder, split: one(x.split, SPLITS, 0), silence: one(x.silence, SILENCES, 60),
    enabled: !!x.enabled, times: times.sort((a, b) => a.t.localeCompare(b.t)), repeat: ['daily', 'days', 'date'].includes(x.repeat) ? x.repeat : 'daily',
    days: [...new Set((Array.isArray(x.days) ? x.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort(), date: /^\d{4}-\d\d-\d\d$/.test(x.date) ? x.date : '' };
}
const titleOf = (n) => `Recorder ${n + 1}`;
const nameOf = (c, n) => c.name || titleOf(n);
// its times in the shape of a recording schedule: when it is due, and when it is next, are worked out the same way
const itemOf = (c, n) => ({ id: `rack${n}`, name: nameOf(c, n), enabled: c.enabled, repeat: c.repeat, date: c.date, days: c.days,
  times: c.times.map(e => ({ t: e.t, stop: e.until ? 'time' : 'manual', minutes: 60, until: e.until })) });
// what is wrong with its times, or ''
function wrong(c, n, now) {
  if (!c.enabled) return '';
  if (!c.times.length) return 'Add the time it starts, or take the tick off “Record by itself”.';
  if (c.repeat === 'days' && !c.days.length) return 'Choose at least one day.';
  if (c.repeat === 'date' && !c.date) return 'Choose the date.';
  if (c.repeat === 'date' && c.date < ymdOf(new Date(now))) return 'That date is over.';
  if (!c.input) return 'Choose the sound input it records from.';
  const spans = [], it = itemOf(c, n);
  for (let i = 0; i < 9; i++) {
    const d = c.repeat === 'date' ? new Date(c.date + 'T12:00:00') : new Date(now + i * 86400000);
    if (onDay(it, d)) for (const e of it.times) spans.push(occ(it, e, d));
    if (c.repeat === 'date') break;
  }
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) if (spans[i - 1].end > spans[i].start) return `${spans[i - 1].e.t}–${spans[i - 1].e.until} runs into ${spans[i].e.t}. One recorder makes one recording at a time: use another recorder for one of them.`;
  return '';
}
// "tomorrow 07:00", "Mon 28 Dec 07:00"
function whenWords(nx, now) {
  const t = new Date(now); t.setDate(t.getDate() + 1);
  if (nx.date === ymdOf(t)) return `tomorrow ${nx.time}`;
  const [y, m, d] = nx.date.split('-').map(Number), D = new Date(y, m - 1, d);
  return `${DOW[D.getDay()]} ${d} ${MON[m - 1]} ${nx.time}`;
}

class RecRack extends EventEmitter {
  // o: { cfg (the audio settings), main (the Recorder: its folder is theirs when none is chosen; it shares the inputs with them),
  //      dataDir, musicDir, log, toast(msg, error), hist(lines) (the Schedule log), outCard: () → the player's card,
  //      clockOk: () → the Pi's clock is right, folderOk(p), now: () → ms,
  //      engine: more options for each one's Recorder (tests: spawn, run, readFile, freeSpace, idleMs) }
  constructor(o = {}) {
    super();
    this.o = o; this.cfg = o.cfg; this.main = o.main || null;
    this.log = o.log || (() => {}); this.toastFn = o.toast || (() => {}); this.hist = o.hist || (() => {});
    this.now = o.now || (() => Date.now());
    this.clockOk = o.clockOk || (() => true);
    this.timer = null; this.closing = false;
    this.rawList = undefined; this.cleanList = null;
    this.units = [];
    for (let n = 0; n < RACK_N; n++) {
      // plan: the time it records for now ({ key, start, end, e }); problem: what it said last, when something is wrong;
      // tryAt: not tried again before; test: the input the editor listens to ({ input, gain, at })
      const u = { n, eng: null, plan: null, problem: '', tryAt: 0, fails: 0, saved: null, busy: false, starting: false, ending: false, deaf: 0, test: null, nx: null };
      const view = { get: (k, d) => (k === 'rec' ? this.engSettings(u) : this.cfg.get(k, d)), set() {}, saveSoon() {}, saveNow() {} };
      u.eng = new Recorder({ ...(o.engine || {}), cfg: view, dataDir: o.dataDir, musicDir: o.musicDir, log: this.log, toast: (m, e) => this.toast(m, e), hist: o.hist,
        outCard: o.outCard, folderOk: o.folderOk, now: o.now, label: () => this.name(n), stateName: `recording-rack${n + 1}.json`, quietEnd: true,
        inputTaken: (id) => this.takenBy(id, u.eng), inputWanted: (id) => this.letGo(id, u.eng) });
      u.eng.on('change', () => this.emit('change'));
      u.eng.on('ended', (info) => this.onEnded(u, info));
      this.units.push(u);
    }
    // (the Recorder shares the inputs with them: it does not open one of theirs, and they not its own)
    if (this.main && this.main.o) { this.main.o.inputTaken = (id) => this.takenBy(id, this.main); this.main.o.inputWanted = (id) => this.letGo(id, this.main); }
  }
  toast(m, e = false) { try { this.toastFn(m, e); } catch {} }

  // ---------------- settings ----------------
  list() {
    const raw = this.cfg.get('recRack', null);
    if (raw !== this.rawList || !this.cleanList) { this.rawList = raw; this.cleanList = Array.from({ length: RACK_N }, (_x, n) => clean(Array.isArray(raw) ? raw[n] : null, n)); }
    return this.cleanList;
  }
  unit(n) { return this.list()[n]; }
  name(n) { return nameOf(this.unit(n), n); }
  folder(c) { return c.folder || (this.main ? this.main.folder() : path.join(this.o.musicDir || this.o.dataDir || '', 'Recordings')); }
  put(n, c) { const l = this.list().slice(); l[n] = c; this.cfg.set({ recRack: l }); if (this.cfg.saveSoon) this.cfg.saveSoon(); }
  // one recorder's settings as its Recorder reads them (the editor's test: the input it listens to, while it does not record)
  engSettings(u) {
    const c = this.unit(u.n), t = u.test && !u.eng.job ? u.test : null;
    return { input: t ? t.input : c.input, inputName: c.inputName, format: c.format, kbps: c.kbps, mono: c.mono, gain: t && t.gain !== undefined ? t.gain : c.gain,
      name: nameOf(c, u.n), folder: this.folder(c), askStop: true, markList: false, split: c.split, silence: c.silence };
  }
  runs() { const r = this.cfg.get('recRackRuns', {}); return r && typeof r === 'object' ? r : {}; }
  runSet(key, v) {
    const runs = { ...this.runs(), [key]: v }, now = this.now();
    const keep = new Set([ymdOf(new Date(now)), ymdOf(new Date(now - 86400000))]);          // (older days are forgotten)
    for (const k of Object.keys(runs)) if (!keep.has(k.split('|')[1])) delete runs[k];
    this.cfg.set({ recRackRuns: runs });
  }

  // ---------------- one input, one recorder ----------------
  engines() { return [...(this.main ? [this.main] : []), ...this.units.map(u => u.eng)]; }
  // is one of the three recording now? (an update that restarts the player waits for it, as for the Recorder)
  recording() { return this.units.some(u => !!u.eng.job); }
  // another recorder that records from this input: its name
  takenBy(id, me) { for (const e of this.engines()) if (e !== me && e.job && e.job.input && e.job.input.id === id) return e.label(); return ''; }
  // the others stop listening to this input for their meters (they are not recording): it is free a moment later
  async letGo(id, me) {
    const waits = [];
    for (const e of this.engines()) {
      if (e === me || e.job || !e.cap || e.cap.dev !== id) continue;
      const p = e.cap.p; e.stopCapture();
      waits.push(new Promise((res) => { const t = setTimeout(res, 1000); t.unref?.(); p.once('close', () => { clearTimeout(t); res(); }); }));
    }
    await Promise.all(waits);
  }
  // the card one of them records from, when a page wants the player to play on it
  cardBusy(id) { for (const u of this.units) { const w = u.eng.cardBusy(id); if (w) return w; } return null; }

  // ---------------- what it says ----------------
  write(u, words) { try { this.hist([`●  ${this.name(u.n)}: ${words}`]); } catch {} }
  // something went wrong, or was put right: said on the pages and in the Schedule log — the same thing only once.
  // logged: the Schedule log has it already; quiet: the page that asked is told in its answer
  say(u, words, bad = false, logged = false, quiet = false) {
    if (bad && u.problem === words) return;
    u.problem = bad ? words : '';
    if (!quiet) this.toast(`${this.name(u.n)}: ${words}`, !!bad);
    if (!logged) this.write(u, (bad ? '⚠ ' : '') + words);
    this.log(`recorders: ${this.name(u.n)}: ${words}`);
    this.emit('change');
  }

  // ---------------- one recorder: record, stop ----------------
  // → '' when it records, else why not
  async record(u, plan) {
    const eng = u.eng;
    if (eng.job || u.starting) return '';
    u.starting = true; this.emit('change');
    try {
      const c = this.unit(u.n);
      if (!c.input) return 'no sound input is chosen';
      const { out } = await eng.inputs();
      if (out.card && cardOf(c.input) === out.card) return `the player plays on “${out.label || out.card}” — choose another sound input`;
      const free = await withTimeout(eng.freeSpace(this.folder(c)), 10000, null);
      if (free !== null && free < START_ROOM) return `its drive is almost full (${freeWords(free)} free)`;
      u.test = null;
      const r = await eng.start({ name: nameOf(c, u.n), ...(plan ? { sched: { id: `rack${u.n}`, name: nameOf(c, u.n), key: plan.key, endAt: plan.end } } : {}) });
      if (!r || !r.ok) return (r && r.error) || 'the file could not be opened';
      Object.assign(u, { plan: plan || null, saved: null, problem: '', fails: 0, tryAt: 0, deaf: 0 });
      if (plan) this.runSet(plan.key, { started: this.now() });
      return '';
    } catch (err) { return String((err && err.message) || err); } finally { u.starting = false; this.emit('change'); }
  }
  // stopped and saved. again: its time is not over — it starts again as soon as it can
  async end(u, why = '', again = false) {
    const eng = u.eng;
    if (!eng.job) return null;
    const plan = u.plan; u.plan = null; u.ending = true;
    if (plan && !again) this.runSet(plan.key, { done: true });
    try {
      const r = await eng.stop(why);
      if (r && r.ok) u.saved = r;
      return r;
    } finally { u.ending = false; this.emit('change'); }
  }
  // it ended without being asked to (the input was unplugged, the drive is gone or nearly full): what was recorded is
  // saved. A planned recording is tried again until its end
  onEnded(u, info) {
    if (u.ending || this.closing) return;
    const plan = u.plan, now = this.now(), until = plan && plan.end ? ` until ${hmOf(plan.end)}` : '';
    u.plan = null;
    if (info && info.result && info.result.ok) u.saved = info.result;
    if (info && info.kind === 'full') { u.tryAt = now + 15000; this.say(u, `stopped and saved: its drive is almost full (${freeWords(info.free || 0)} free)`, true, true); return; }
    const input = info && info.kind === 'input';
    u.tryAt = now + (input ? 5000 : 15000);
    const what = input ? 'the sound input went away' : `the recording stopped: ${(info && info.why) || 'the file could not be written'}`;
    this.say(u, plan ? `${what} — what was recorded is saved, and it is tried again${until}` : `${what} — what was recorded is saved`, true);
  }

  // ---------------- their times ----------------
  tick() { return Promise.all(this.units.map(u => this.tickUnit(u).catch((e) => this.log(`recorders: ${this.name(u.n)}: ${(e && e.message) || e}`)))); }
  async tickUnit(u) {
    if (u.busy || u.starting || this.closing) return;
    u.busy = true;
    try {
      const now = this.now(), c = this.unit(u.n), eng = u.eng;
      if (u.test && now - u.test.at > 3000) { u.test = null; if (eng.cap && !eng.job && eng.cap.dev !== c.input) eng.stopCapture(); }      // (the editor was closed)
      if (!c.use && !eng.job) { eng.tick(); return; }
      const item = itemOf(c, u.n);
      const all = item.enabled && this.clockOk() ? due([item], now, this.runs()) : [], d = all[all.length - 1] || null;       // (of two that have begun, the one that began last)
      const j = eng.job;
      if (j) {
        if (j.stopping) return;
        const p = u.plan;
        if (d && (!p || p.key !== d.key)) {                // the next time has come while it records: from here on in a new file
          if (j.input.id !== c.input) { await this.end(u, 'another sound input was chosen'); return; }      // (it starts anew, a moment from now)
          const r = await eng.next();
          if (p) this.runSet(p.key, { done: true });
          if (!eng.job || eng.job.stopping) return;
          u.plan = d; eng.job.sched = { id: `rack${u.n}`, name: nameOf(c, u.n), key: d.key, endAt: d.end };
          if (r && r.ok) { this.runSet(d.key, { started: now }); this.say(u, `records${d.end ? ` until ${hmOf(d.end)}` : ''}`); }
          else this.say(u, `a new file could not be opened — it goes on in the same file (${(r && r.error) || 'unknown problem'})`, true);
          return;
        }
        if (p && p.end && now >= p.end) {
          const r = await this.end(u, 'the end of its time');
          this.say(u, r && r.ok ? `saved — ${r.file} (${fmtSecs(r.secs)})` : `the recording could not be saved: ${(r && r.error) || 'unknown problem'}`, !(r && r.ok), true);
          return;
        }
        // no sound has arrived for six seconds (looked at twice): the input no longer answers
        const cap = eng.cap;
        if (cap && now - Math.max(cap.at || 0, cap.last || 0) > 6000) {
          if (++u.deaf >= 2) {
            u.deaf = 0;
            await this.end(u, 'the sound input stopped answering', true);
            u.tryAt = this.now() + 5000;
            this.say(u, p ? `the sound input stopped answering — what was recorded is saved, and it is tried again${p.end ? ` until ${hmOf(p.end)}` : ''}` : 'the sound input stopped answering — what was recorded is saved', true);
            return;
          }
        } else u.deaf = 0;
        eng.tick();                                        // the warning when no sound comes in, a new file by the clock, the drive's free room
        return;
      }
      if (d) {
        if (u.tryAt && now < u.tryAt) return;
        const why = await this.record(u, d), until = d.end ? ` until ${hmOf(d.end)}` : '';
        if (why) { u.fails++; u.tryAt = this.now() + (u.fails > 4 ? 60000 : 15000); this.say(u, `can’t record: ${why} — it is tried again${until}`, true); }
        else if (eng.job) this.say(u, `records${until || ' — press Stop to end it'}${now - d.start > 90000 ? ` (its time began at ${d.e.t})` : ''}`);
        return;
      }
      if (u.tryAt || u.fails) {                            // its time is over: it is no longer tried
        u.tryAt = 0; u.fails = 0;
        if (u.problem) { u.problem = u.problem.replace(/( — |, and )it is tried again.*$/, ''); this.emit('change'); }
      }
      eng.tick();                                          // (its meter's input closes when nobody looks)
    } finally { u.busy = false; }
  }
  // at start-up: a recording a power cut left is finished; their timer starts (a time that is running is recorded on)
  async begin() {
    for (const u of this.units) await u.eng.recover().catch((e) => this.log(`recorders: a cut-off recording could not be finished (${(e && e.message) || e})`));
    this.run();
  }
  run() {
    if (this.timer) return;
    this.closing = false;
    this.timer = setInterval(() => { this.tick(); }, 500);
    this.timer.unref?.();
  }
  // the player closes: the recordings are finished as they are (a time that is not over is recorded on at the next
  // start) — the three at the same time: a restart has a few seconds for everything, and three slow endings must not add
  // up. Asked twice (a restart asks from two places): the second one waits for the same endings, nothing is done twice.
  async close() {
    this.closing = true;
    clearInterval(this.timer); this.timer = null;
    await Promise.all(this.units.map(u => u.eng.close().catch(() => {}).then(() => { u.plan = null; })));
  }

  // ---------------- what the pages show ----------------
  // → [words, is it something to look at]
  stateWords(u, c, now) {
    const j = u.eng.job;
    if (j) return j.quiet ? ['Records, but no sound comes in', true] : [u.plan && u.plan.end ? `Records until ${hmOf(u.plan.end)}` : 'Records until you press Stop', false];
    if (u.starting) return ['Starting…', false];
    if (u.problem) return [u.problem[0].toUpperCase() + u.problem.slice(1), true];
    const saved = u.saved ? `Saved: ${u.saved.file} · ` : '';
    if (!c.times.length) return [saved ? saved.slice(0, -3) : 'Ready', false];
    if (!c.enabled) return [saved + 'Its times are off', false];
    if (!c.input) return [saved + 'No sound input chosen', true];
    if (!this.clockOk()) return [saved + 'Waits for the Pi’s clock to be set', true];
    // (its next time: worked out once a minute)
    const key = Math.floor(now / 60000);
    if (!u.nx || u.nx.key !== key || u.nx.c !== c) u.nx = { key, c, v: next(itemOf(c, u.n), now) };
    const nx = u.nx.v, e = nx && c.times.find(x => x.t === nx.time);
    return [saved + (nx ? `${nx.today ? 'Next ' + nx.time : 'Next: ' + whenWords(nx, now)}${e && e.until ? `–${e.until}` : ''}` : 'Its date is over'), false];
  }
  one(u, now = this.now()) {
    const c = this.unit(u.n), st = u.eng.state(), [words, bad] = this.stateWords(u, c, now);
    return { n: u.n, use: c.use, name: nameOf(c, u.n), on: !!st, starting: u.starting, quiet: !!(st && st.quiet), secs: st ? st.secs : 0, secsAt: st ? st.secsAt : 0,
      allSecs: st ? st.allSecs : 0, part: st ? st.part : 1, file: st ? st.file : '', until: st && u.plan && u.plan.end ? u.plan.end : 0, planned: !!(st && u.plan), state: words, bad };
  }
  // the pages' status.rack
  brief() { const now = this.now(); return this.units.map(u => this.one(u, now)); }
  async unitInfo(u, inputs = null) {
    const c = this.unit(u.n), folder = this.folder(c);
    const free = await withTimeout(u.eng.freeSpace(folder), 8000, null);
    return { n: u.n, title: titleOf(u.n), name: nameOf(c, u.n), settings: c, state: this.one(u), folder, free, perHour: perHour(c),
      fileExample: `${fileName(new Date(this.now()), nameOf(c, u.n))}.${FORMATS[c.format].ext}`, last: u.saved || u.eng.lastSaved || null,
      inputOk: !!c.input && (!inputs || inputs.some(d => d.id === c.input)), problem: u.problem };
  }
  // the recorders that have chosen an input: [{ n (−1: the Recorder), name }]
  usedBy(id) {
    const out = [];
    if (this.main && id && this.main.settings().input === id) out.push({ n: -1, name: 'Recorder' });
    this.list().forEach((c, n) => { if (c.use && id && c.input === id) out.push({ n, name: nameOf(c, n) }); });
    return out;
  }
  async info() {
    const { inputs, out } = await this.units[0].eng.inputs();
    const units = [];
    for (const u of this.units) units.push(await this.unitInfo(u, inputs));
    return { ok: true, units, inputs: inputs.map(({ id, label }) => ({ id, label, usedBy: this.usedBy(id) })), outLabel: out.label || out.card || '', ...(inputs.length ? {} : { note: NO_INPUT }),
      sourceNote: SOURCE_NOTE, formats: Object.keys(FORMATS), kbpsList: KBPS, splitList: SPLIT_LIST, silenceList: SILENCE_LIST, minFree: MIN_FREE,
      clockWait: !this.clockOk(), defaultFolder: this.folder({ folder: '' }) };
  }

  // ---------------- the requests ----------------
  // item: any of { name, input, inputName, format, kbps, mono, gain, folder ('' = the Recorder's), split, silence, enabled,
  //                times: [{ t, until }], repeat, days, date }
  async save(n, item) {
    const u = this.units[n];
    if (!u) return { ok: false, error: 'There is no such recorder' };
    item = item && typeof item === 'object' ? item : {};
    const cur = this.unit(n), now = this.now(), next_ = { ...cur };
    for (const k of FIELDS) if (item[k] !== undefined) next_[k] = item[k];
    if (item.split !== undefined && !oneOf(item.split, SPLITS)) return { ok: false, error: 'New file: choose one of the list' };
    if (item.silence !== undefined && !oneOf(item.silence, SILENCES)) return { ok: false, error: 'Warn when no sound comes in: choose one of the list' };
    if (item.input !== undefined && item.input !== '' && item.input !== null) {
      const { inputs, out } = await u.eng.inputs(), d = inputs.find(x => x.id === item.input);
      // one of the inputs listed, or a card's input that is not connected now: nothing else is an input
      if (!d && !INPUT_ID.test(String(item.input))) return { ok: false, error: 'Choose a sound input from the list' };
      if (out.card && cardOf(String(item.input)) === out.card) return { ok: false, error: `The player plays on “${out.label || out.card}” — a recorder records from another sound card` };
      if (d && item.inputName === undefined) next_.inputName = d.label;
    }
    if (item.folder !== undefined) {
      const f = String(item.folder || '').trim();
      if (f && (!path.isAbsolute(f) || !u.eng.folderOk(path.resolve(f)))) return { ok: false, error: 'Recordings can go to a folder of the music library, a pendrive or the NAS' };
      next_.folder = f ? path.resolve(f) : '';
    }
    const rows = Array.isArray(next_.times) ? next_.times : [];
    if (rows.length > MAX_TIMES) return { ok: false, error: `A recorder can have up to ${MAX_TIMES} times` };
    if (next_.enabled && rows.some(e => !e || !HM.test(String(e.t || '')))) return { ok: false, error: 'Type the time it starts in every row, or take the row out.' };
    if (next_.enabled && new Set(rows.map(e => e.t)).size < rows.length) return { ok: false, error: 'Two rows start at the same time.' };
    const c = clean({ ...next_, use: cur.use }, n), w = wrong(c, n, now);
    if (w) return { ok: false, error: w };
    this.put(n, c);
    u.tryAt = 0; u.fails = 0;
    const j = u.eng.job;
    if (!j) u.problem = '';
    if (j) {                                               // (the volume, "New file" and the end of its time count at once)
      j.gain = c.gain;
      if (c.split !== cur.split) j.splitAt = nextFileAt(c.split, now);
      if (u.plan) {
        const [, day, t] = u.plan.key.split('|'), e = itemOf(c, n).times.find(x => x.t === t);
        if (e) { u.plan.end = occ({ id: `rack${n}` }, e, new Date(day + 'T12:00:00')).end; if (j.sched) j.sched.endAt = u.plan.end; }
      }
    } else if (u.eng.cap && u.eng.cap.dev !== c.input) u.eng.stopCapture();          // (its meter follows the new input)
    const others = this.usedBy(c.input).filter(x => x.n !== n).map(x => (x.n < 0 ? 'The Recorder' : `“${x.name}”`));
    this.log(`recorders: ${nameOf(c, n)}: settings saved`);
    this.emit('change');
    return { ok: true, unit: await this.unitInfo(u), msg: `${nameOf(c, n)}: saved${j ? ' — input, format and folder count from its next recording' : ''}`,
      ...(others.length ? { note: `${others.join(' and ')} record${others.length === 1 ? 's' : ''} from this input too: one input goes to one recorder at a time.` } : {}) };
  }
  // Recorder 2 and Recorder 3 on or off (their settings are kept)
  use(n, on) {
    const u = this.units[n];
    if (!u) return { ok: false, error: 'There is no such recorder' };
    if (n === 0) return { ok: false, error: 'Recorder 1 is always there' };
    if (!on && (u.eng.job || u.starting)) return { ok: false, error: `${this.name(n)} is recording now — stop it first` };
    this.put(n, { ...this.unit(n), use: !!on });
    u.problem = ''; u.tryAt = 0; u.fails = 0;
    if (!on) { u.test = null; u.eng.stopCapture(); }
    this.emit('change');
    return { ok: true, use: !!on, msg: `${titleOf(n)}: ${on ? 'on' : 'off'}` };
  }
  async start(n) {
    const u = this.units[n];
    if (!u) return { ok: false, error: 'There is no such recorder' };
    const name = this.name(n);
    if (!this.unit(n).use) return { ok: false, error: `${titleOf(n)} is turned off` };
    if (u.eng.job || u.starting) return { ok: false, error: `${name} is recording already` };
    u.problem = '';
    const why = await this.record(u, null);
    if (why) { this.say(u, `can’t record: ${why}`, true, false, true); return { ok: false, error: `${name} can’t record: ${why}` }; }
    const file = u.eng.job ? path.basename(u.eng.job.file) : '';
    return { ok: true, file, msg: `${name}: records — ${file}` };
  }
  async stop(n) {
    const u = this.units[n];
    if (!u) return { ok: false, error: 'There is no such recorder' };
    const name = this.name(n);
    if (!u.eng.job) return { ok: false, error: `${name} is not recording` };
    const planned = !!u.plan, r = await this.end(u, 'stopped by hand');
    if (!r || !r.ok) { const w = `the recording could not be saved: ${(r && r.error) || 'unknown problem'}`; this.say(u, w, true, true, true); return { ok: false, error: `${name}: ${w}` }; }
    u.problem = '';
    return { ...r, planned, msg: `${name}: saved — ${r.file} (${fmtSecs(r.secs)}, ${mbWords(r.size)})` };
  }
  // its meter. p.input (the editor): the input chosen there, listened to while it does not record
  levels(n, p = {}) {
    const u = this.units[n];
    if (!u) return { ok: false, error: 'There is no such recorder' };
    const eng = u.eng;
    if (!eng.job) {
      const input = p && typeof p.input === 'string' && INPUT_ID.test(p.input) ? p.input : '';
      if (input) {
        const g = p.gain !== undefined && p.gain !== null && Number.isFinite(+p.gain) ? Math.max(0, Math.min(200, Math.round(+p.gain))) : undefined;
        u.test = { input, gain: g, at: this.now() };
      } else u.test = null;
      const want = u.test ? u.test.input : this.unit(n).input;
      if (eng.cap && eng.cap.dev !== want) eng.stopCapture();
    }
    return eng.levels();
  }
  files(n) { const u = this.units[n]; return u ? u.eng.files(20) : { ok: false, error: 'There is no such recorder' }; }
  download(n, req, res, name) {
    const u = this.units[n];
    if (!u) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    u.eng.download(req, res, name);
  }
}

// the requests (POST /api/q/<name>); rackSave and rackUse are locked like the Recorder's settings
function rackHandlers(rack) {
  const num = (p) => (p && Number.isInteger(+p.n) && p.n !== '' && p.n !== null ? +p.n : -1);
  return {
    rackInfo() { return rack.info(); },
    rackSave(p) { return rack.save(num(p), p && p.item); },
    rackUse(p) { return rack.use(num(p), !!(p && p.use !== false && p.on !== false)); },
    rackStart(p) { return rack.start(num(p)); },
    rackStop(p) { return rack.stop(num(p)); },
    rackLevels(p) { return rack.levels(num(p), p || {}); },
    rackFiles(p) { return rack.files(num(p)); },
  };
}
const RACK_LOCKED = ['rackSave', 'rackUse'];

module.exports = { RecRack, rackHandlers, RACK_LOCKED, RACK_N, START_ROOM, clean, wrong, itemOf, nameOf, titleOf, whenWords, SOURCE_NOTE };
