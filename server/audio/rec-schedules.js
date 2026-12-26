// Recording schedules: the Recorder starts by itself at set times, and stops after a number of minutes, at a time of the
// clock, or when it is stopped by hand (a port of the desktop BK Audio Player's; they are listed in the Scheduler,
// under the schedules that play). Kept in the audio settings:
//   recSchedules: [{ id, name, file: 'auto' | 'name', fileName, times: [{ t: 'HH:MM', stop: 'minutes' | 'time' | 'manual',
//                    minutes, until: 'HH:MM' }], repeat: 'daily' | 'date' | 'days', date: 'YYYY-MM-DD', days: [0 = Sunday … 6], enabled }]
//   recSchedRuns:  { "<id>|<YYYY-MM-DD>|<HH:MM>": { done } | { started } | { tryAt } } — today's and yesterday's only
// Nothing starts while the Pi's clock is not right yet (the scheduler's clock check), nor while the Scheduler is off.
const { EventEmitter } = require('events');

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_ITEMS = 100, MAX_TIMES = 48;
const pad = (n) => String(n).padStart(2, '0');
const hmOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// a start of a file's name, without what a file name can't hold
const fileClean = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 60);

function clean(x, now = Date.now()) {
  if (!x || typeof x !== 'object') return null;
  const seen = new Set(), times = [];
  for (const e of Array.isArray(x.times) ? x.times : []) {
    if (!e || !HM.test(e.t) || seen.has(e.t) || times.length >= MAX_TIMES) continue;
    const stop = e.stop === 'time' && HM.test(e.until) && e.until !== e.t ? 'time' : e.stop === 'manual' ? 'manual' : e.stop === 'minutes' || e.stop === undefined ? 'minutes' : 'manual';
    seen.add(e.t);
    times.push({ t: e.t, stop, minutes: Math.max(1, Math.min(1440, Math.round(+e.minutes) || 60)), until: stop === 'time' ? e.until : '' });
  }
  times.sort((a, b) => a.t.localeCompare(b.t));
  const fileName = fileClean(x.fileName);
  const repeat = x.repeat === 'today' ? 'date' : ['daily', 'date', 'days'].includes(x.repeat) ? x.repeat : 'daily';
  const date = x.repeat === 'today' ? ymdOf(new Date(now)) : /^\d{4}-\d\d-\d\d$/.test(x.date) ? x.date : '';
  return {
    id: String(x.id || '').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 40) || `rs${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: String(x.name || '').replace(/\s+/g, ' ').trim().slice(0, 60), times,
    file: x.file === 'name' && fileName ? 'name' : 'auto', fileName,        // (the file's name: the usual one, or a start of its own — the date and the time follow either)
    repeat, date, days: [...new Set((Array.isArray(x.days) ? x.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
    enabled: x.enabled !== false,
  };
}
// what a page sent, checked the way the desktop's editor checks it: the first problem, in words (null: fine)
function problem(x) {
  if (!x || typeof x !== 'object') return 'bad request';
  const times = Array.isArray(x.times) ? x.times : [];
  if (!times.length) return 'Choose the time the recording starts.';
  if (times.length > MAX_TIMES) return `A recording schedule can have up to ${MAX_TIMES} times`;
  const seen = new Set();
  for (const e of times) {
    if (!e || !HM.test(e.t)) return 'Choose the time the recording starts.';
    if (seen.has(e.t)) return `${e.t} is there twice`;
    seen.add(e.t);
    const stop = e.stop || 'minutes';
    if (stop === 'minutes') { const n = e.minutes === undefined ? 60 : Math.round(+e.minutes); if (!(n >= 1 && n <= 1440)) return 'Minutes: a number from 1 to 1440 (24 hours).'; }   // (none given: an hour, as the desktop)
    else if (stop === 'time') { if (!HM.test(e.until)) return 'Choose the time the recording stops.'; if (e.until === e.t) return 'The stop time is the same as the start.'; }
    else if (stop !== 'manual') return 'bad request';
  }
  if (x.file === 'name' && !fileClean(x.fileName)) return 'File name: type the name the file starts with (or choose “Automatic”).';
  if (x.repeat === 'date' && !/^\d{4}-\d\d-\d\d$/.test(x.date)) return 'Choose the date.';
  if (x.repeat === 'days' && !(Array.isArray(x.days) && x.days.some(d => Number.isInteger(+d) && +d >= 0 && +d <= 6))) return 'Choose at least one day.';
  return null;
}
const onDay = (it, d) => it.repeat === 'daily' ? true : it.repeat === 'date' ? ymdOf(d) === it.date : it.days.includes(d.getDay());
// a time of a schedule on a day: when it starts, when it ends by itself (0: it doesn't), and its key for "done"
function occ(it, e, day) {
  const [h, m] = e.t.split(':').map(Number), start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
  let end = 0;
  if (e.stop === 'minutes') end = start + e.minutes * 60000;
  else if (e.stop === 'time') { const [uh, um] = e.until.split(':').map(Number); end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + (e.until <= e.t ? 1 : 0), uh, um, 0, 0).getTime(); }
  return { it, e, start, end, key: `${it.id}|${ymdOf(day)}|${e.t}` };
}
// what should be recording at this moment: a time that has begun and not ended (one that stops by itself may start
// late — the player was started after its time; one that is stopped by hand starts within two minutes of its time)
function due(list, now, runs = {}) {
  const out = [];
  for (const it of list) {
    if (!it.enabled) continue;
    for (const back of [0, 1]) {                          // (today's times, and yesterday's that run past midnight)
      const day = new Date(now); day.setDate(day.getDate() - back);
      if (!onDay(it, day)) continue;
      for (const e of it.times) {
        const o = occ(it, e, day);
        if (now < o.start || now >= (o.end || o.start + 120000)) continue;
        if (runs[o.key] && runs[o.key].done) continue;
        out.push(o);
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
// its next start: { time, date, today }, or null
function next(it, now) {
  if (!it.enabled || !it.times.length) return null;
  for (let i = 0; i < 370; i++) {
    const day = new Date(now); day.setDate(day.getDate() + i);
    if (it.repeat === 'date' && it.date < ymdOf(day)) return null;
    if (!onDay(it, day)) continue;
    for (const e of it.times) { const o = occ(it, e, day); if (o.start > now) return { time: e.t, date: ymdOf(day), today: i === 0 }; }
  }
  return null;
}
const stopWords = (e) => e.stop === 'minutes' ? `for ${e.minutes} min` : e.stop === 'time' ? `until ${e.until}` : 'until it is stopped';
const daysWords = (it, now = Date.now()) => it.repeat === 'daily' ? 'every day' : it.repeat === 'date' ? (it.date === ymdOf(new Date(now)) ? 'today only' : `on ${it.date || '—'}`)
  : it.days.length === 7 ? 'every day' : it.days.length ? [1, 2, 3, 4, 5, 6, 0].filter(d => it.days.includes(d)).map(d => DAYS[d]).join(', ') : 'no day chosen';

class RecSchedules extends EventEmitter {
  // o: { cfg (the audio settings), rec (the Recorder), log, toast(msg, error), clockOk: () → the Pi's clock is right,
  //      schedOn: () → the Scheduler is on (default: the setting schedulerOn), now: () → ms (tests), tickMs (1 s), hist(lines) (the Schedule log) }
  constructor(o = {}) {
    super();
    this.cfg = o.cfg; this.rec = o.rec;
    this.log = o.log || (() => {}); this.toastFn = o.toast || (() => {});
    this.hist = o.hist || (() => {});
    this.clockOk = o.clockOk || (() => true);
    this.schedOn = o.schedOn || (() => this.cfg.get('schedulerOn', true) !== false);
    this.now = o.now || (() => Date.now());
    this.tickMs = o.tickMs || 1000;            // (as the desktop: a recording starts within a second of its time)
    this.timer = null; this.busy = false; this.waitLogged = false;
    if (this.rec) {
      this.onEnded = ({ sched }) => { if (sched && sched.key) { this.runSet(sched.key, { done: true }); this.emit('change'); } };       // (by its time, by hand, or the file could not be written)
      this.rec.on('ended', this.onEnded);
    }
  }
  toast(m, e = false) { try { this.toastFn(m, e); } catch {} }
  items() { return (this.cfg.get('recSchedules', []) || []).map(x => clean(x, this.now())).filter(Boolean); }
  runs() { const r = this.cfg.get('recSchedRuns', {}); return r && typeof r === 'object' ? r : {}; }
  runSet(key, v) {
    const runs = { ...this.runs(), [key]: v }, now = this.now();
    const keep = new Set([ymdOf(new Date(now)), ymdOf(new Date(now - 86400000))]);        // (older days are forgotten)
    for (const k of Object.keys(runs)) if (!keep.has(k.split('|')[1])) delete runs[k];
    this.cfg.set({ recSchedRuns: runs });
  }
  // recSchedList: the schedules, with their next start and their words, as the Scheduler lists them
  list() {
    const now = this.now(), cur = this.recording();
    return {
      ok: true, on: this.schedOn(), clockWait: !this.clockOk(), today: ymdOf(new Date(now)), now: hmOf(now),
      items: this.items().map(it => {
        const nx = next(it, now);
        return { ...it, next: nx, recording: !!(cur && cur.id === it.id), done: it.enabled && !nx && !(cur && cur.id === it.id),
          words: { times: it.times.map(e => `${e.t} ${stopWords(e)}`).join(' · ') || 'no time yet', days: daysWords(it, now) } };
      }),
    };
  }
  // the schedule whose recording runs now (null: none, or one started by hand)
  recording() { const j = this.rec && this.rec.job; return j && j.sched ? { id: j.sched.id, name: j.sched.name, key: j.sched.key } : null; }
  save(x) {
    const p = problem(x);
    if (p) return { ok: false, error: p };
    const it = clean(x, this.now());
    const list = this.items(), i = list.findIndex(y => y.id === it.id);
    if (i < 0 && list.length >= MAX_ITEMS) return { ok: false, error: `Up to ${MAX_ITEMS} recording schedules` };
    if (i >= 0) list[i] = it; else list.push(it);
    this.cfg.set({ recSchedules: list });
    this.log(`recording schedules: “${it.name || 'Scheduled recording'}” saved`);
    this.emit('change');
    return { ok: true, item: it, msg: `Recording schedule “${it.name || 'Scheduled recording'}” saved` };
  }
  setEnabled(id, on) {
    const list = this.items(), it = list.find(y => y.id === id);
    if (!it) return { ok: false, error: 'That recording schedule is no longer there' };
    it.enabled = !!on;
    this.cfg.set({ recSchedules: list });
    this.emit('change');
    return { ok: true, item: it, msg: `Recording schedule “${it.name || 'Scheduled recording'}” ${on ? 'on' : 'off'}` };
  }
  remove(id) {
    const list = this.items(), it = list.find(y => y.id === id);
    if (!it) return { ok: false, error: 'That recording schedule is no longer there' };
    this.cfg.set({ recSchedules: list.filter(y => y.id !== id) });
    this.log(`recording schedules: “${it.name || 'Scheduled recording'}” deleted`);
    this.emit('change');
    return { ok: true, msg: `Recording schedule “${it.name || 'Scheduled recording'}” deleted${this.recording()?.id === id ? ' — the recording it started goes on; end it with “Stop and save”' : ''}` };
  }
  // once every few seconds: a time that has come starts the Recorder (its end is the Recorder's own: recorder.js tick)
  async tick() {
    if (this.busy || !this.rec) return;
    this.busy = true;
    try {
      const now = this.now(), cur = this.recording();
      const list = due(this.items(), now, this.runs()).filter(o => !(cur && cur.key === o.key));       // (not the one that is recording now)
      if (!list.length || this.rec.starting) return;
      const ok = !!this.clockOk();
      if (!ok) {
        if (!this.waitLogged) { this.waitLogged = true; this.log('recording schedules: the Pi’s clock is not right yet (no internet time) — scheduled recordings wait for it'); }
        return;
      }
      if (this.waitLogged) { this.waitLogged = false; this.log('recording schedules: the clock is right — scheduled recordings start at their times'); }
      if (!this.schedOn()) return;
      const o = list[0], name = o.it.name || 'Scheduled recording', run = this.runs()[o.key] || {};
      // the recording before it ends at this very time (one schedule right after another, or its "Stop at…"), or is being
      // saved just now: this one waits a moment and starts when that file is closed — it is not "already running"
      const j = this.rec.job, end = !j ? 0 : this.rec.stopTime ? this.rec.stopTime(j) : (j.sched && j.sched.endAt) || 0;
      if (j && (j.stopping || (end && now >= end))) return;
      if (this.rec.active()) {                              // a recording is running: it goes on, with a marker here
        this.runSet(o.key, { done: true });
        this.rec.mark(`Schedule: ${name}`);
        const msg = `Recording schedule “${name}”: a recording is already running — it goes on, with a marker here`;
        this.log(`recording schedules: “${name}” at ${o.e.t} not started — a recording is already running (a marker was put in it)`);
        this.hist([`${hmOf(now)} Recording schedule “${name}” (${o.e.t}) not started — a recording was already running; it got a marker`]);
        this.toast(msg);
        this.emit('change');
        return;
      }
      if (run.tryAt && now < run.tryAt) return;
      const r = await this.rec.start({ name: o.it.file === 'name' && o.it.fileName ? o.it.fileName : undefined, sched: { id: o.it.id, name, key: o.key, endAt: o.end } });
      if (!r || !r.ok) {                                    // (the input is missing, the folder can't be reached…): once a minute, until its time is over
        const why = (r && r.error) || 'the recording could not start';
        if (!run.tryAt) {
          this.toast(`Recording schedule “${name}” could not start: ${why}`, true);
          this.log(`recording schedules: “${name}” at ${o.e.t} could not start — ${why} (tried again once a minute until its time is over)`);
          this.hist([`${hmOf(now)} Recording schedule “${name}” (${o.e.t}) could not start — ${why}`]);
        }
        this.runSet(o.key, { tryAt: now + 60000 });
        return;
      }
      this.runSet(o.key, { started: now });
      const late = now - o.start > 90000 ? ` (its time began at ${o.e.t})` : '';
      this.toast(`Scheduled recording “${name}” started${late} — ${o.end ? `it stops by itself at ${hmOf(o.end)}` : 'press Stop and save to end it'}`);
      this.log(`recording schedules: “${name}” started${late} — ${o.end ? `until ${hmOf(o.end)}` : 'until it is stopped'}: ${r.file}`);
      this.hist([`${hmOf(now)} Recording schedule “${name}” (${o.e.t}) started: ${r.file}`]);
      this.emit('change');
    } catch (e) { this.log(`recording schedules: ${e && e.message || e}`); } finally { this.busy = false; }
  }
  run() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
    setTimeout(() => this.tick(), 50).unref?.();
  }
  close() {
    clearInterval(this.timer); this.timer = null;
    if (this.rec && this.onEnded) this.rec.removeListener('ended', this.onEnded);
  }
}

module.exports = { RecSchedules, clean, problem, due, next, occ, onDay, stopWords, daysWords, fileClean, ymdOf, hmOf, HM };
