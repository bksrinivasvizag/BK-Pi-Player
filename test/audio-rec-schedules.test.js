// Recording schedules (server/audio/rec-schedules.js, a port of the desktop's): their checks, when they are due, their
// next start and their words; the tick with a pretend Recorder: the clock check, the Scheduler off, a recording already
// running, a start that fails (once a minute), the days kept, save / on-off / delete.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const S = require('../server/audio/rec-schedules');

const at = (d, h, m, s = 0) => new Date(2026, 11, d, h, m, s).getTime();       // December 2026 (the 10th is a Thursday)
function fakeCfg(data = {}) { return { data, get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }, set(p) { Object.assign(this.data, p); } }; }
// a pretend Recorder: start() answers as told, mark() is noted, 'ended' is sent by the test
function fakeRec() {
  const r = new EventEmitter();
  Object.assign(r, { job: null, starting: false, starts: [], marks: [], answer: { ok: true, file: 'x.mp3' } });
  r.active = () => !!r.job;
  r.start = async (o) => { r.starts.push(o); if (!r.answer.ok) return r.answer; r.job = { sched: o.sched ? { ...o.sched } : null }; return r.answer; };
  r.mark = (name) => { r.marks.push(name); return { ok: true }; };
  r.end = () => { const sched = r.job && r.job.sched; r.job = null; r.emit('ended', { sched, result: { ok: true } }); };
  return r;
}
function setup(o = {}) {
  const clock = { t: o.t || at(10, 6, 59) }, cfg = fakeCfg(o.data || {}), rec = fakeRec(), toasts = [], logs = [], hist = [];
  let clockOk = true;
  const s = new S.RecSchedules({ cfg, rec, now: () => clock.t, clockOk: () => clockOk, toast: (m, e) => toasts.push({ m, e }), log: (m) => logs.push(m), hist: (l) => hist.push(...l) });
  return { s, cfg, rec, clock, toasts, logs, hist, setClock: (v) => { clockOk = v; } };
}

test('a schedule is cleaned as the desktop cleans it; the editor’s checks', () => {
  const c = S.clean({ id: 'rs1', name: '  Morning   class ', file: 'name', fileName: 'Murli: class?', times: [{ t: '19:00', stop: 'time', until: '20:30' }, { t: '07:00' }, { t: '07:00', stop: 'manual' }, { t: '7:5' },
    { t: '08:00', stop: 'time', until: '08:00' }], repeat: 'days', days: [5, 1, 1, 9, '3'], enabled: true });
  assert.deepEqual(c, { id: 'rs1', name: 'Morning class', file: 'name', fileName: 'Murli class', repeat: 'days', date: '', days: [1, 3, 5], enabled: true,
    times: [{ t: '07:00', stop: 'minutes', minutes: 60, until: '' }, { t: '08:00', stop: 'manual', minutes: 60, until: '' }, { t: '19:00', stop: 'time', minutes: 60, until: '20:30' }] });
  assert.equal(S.clean({ times: [], file: 'name', fileName: '  ' }).file, 'auto');
  assert.match(S.clean({}).id, /^rs[a-z0-9]+$/);
  assert.equal(S.clean({ id: 'a|b c' }).id, 'abc');
  assert.equal(S.clean({ repeat: 'today' }, at(10, 9, 0)).date, '2026-12-10');
  assert.equal(S.clean({ repeat: 'today' }, at(10, 9, 0)).repeat, 'date');
  assert.equal(S.problem({ times: [] }), 'Choose the time the recording starts.');
  assert.equal(S.problem({ times: [{ t: '07:00', stop: 'minutes', minutes: 0 }] }), 'Minutes: a number from 1 to 1440 (24 hours).');
  assert.equal(S.problem({ times: [{ t: '07:00', stop: 'time', until: '' }] }), 'Choose the time the recording stops.');
  assert.equal(S.problem({ times: [{ t: '07:00', stop: 'time', until: '07:00' }] }), 'The stop time is the same as the start.');
  assert.equal(S.problem({ times: [{ t: '07:00' }, { t: '07:00' }] }), '07:00 is there twice');
  assert.equal(S.problem({ times: [{ t: '07:00' }], file: 'name', fileName: '' }), 'File name: type the name the file starts with (or choose “Automatic”).');
  assert.equal(S.problem({ times: [{ t: '07:00' }], repeat: 'date' }), 'Choose the date.');
  assert.equal(S.problem({ times: [{ t: '07:00' }], repeat: 'days', days: [] }), 'Choose at least one day.');
  assert.equal(S.problem({ times: [{ t: '07:00', minutes: 30 }], repeat: 'daily' }), null);
});

test('when a time is due: its start and end, late starts, past midnight, done', () => {
  const it = S.clean({ id: 'a', times: [{ t: '07:00', stop: 'minutes', minutes: 30 }, { t: '23:00', stop: 'time', until: '01:00' }, { t: '12:00', stop: 'manual' }], repeat: 'daily' });
  const o = S.occ(it, it.times[2], new Date(at(10, 0, 0)));
  assert.deepEqual([o.start, o.end, o.key], [at(10, 23, 0), at(11, 1, 0), 'a|2026-12-10|23:00']);
  assert.deepEqual(S.due([it], at(10, 6, 59)), []);
  assert.deepEqual(S.due([it], at(10, 7, 0)).map(x => x.key), ['a|2026-12-10|07:00']);
  assert.deepEqual(S.due([it], at(10, 7, 29, 59)).map(x => x.key), ['a|2026-12-10|07:00']);        // (the player started late: what is left)
  assert.deepEqual(S.due([it], at(10, 7, 30)), []);
  assert.deepEqual(S.due([it], at(10, 7, 10), { 'a|2026-12-10|07:00': { done: true } }), []);
  assert.deepEqual(S.due([it], at(10, 7, 10), { 'a|2026-12-10|07:00': { started: 1 } }).length, 1);
  assert.deepEqual(S.due([it], at(11, 0, 30)).map(x => x.key), ['a|2026-12-10|23:00']);              // (yesterday's, past midnight)
  assert.deepEqual(S.due([it], at(10, 12, 1, 59)).map(x => x.key), ['a|2026-12-10|12:00']);         // (by hand: within two minutes of its time)
  assert.deepEqual(S.due([it], at(10, 12, 2)), []);
  assert.deepEqual(S.due([{ ...it, enabled: false }], at(10, 7, 0)), []);
  // days and dates
  const thu = S.clean({ id: 'b', times: [{ t: '07:00' }], repeat: 'days', days: [4] }), fri = S.clean({ id: 'c', times: [{ t: '07:00' }], repeat: 'days', days: [5] });
  assert.equal(S.due([thu, fri], at(10, 7, 5)).map(x => x.it.id).join(), 'b');
  const date = S.clean({ id: 'd', times: [{ t: '07:00' }], repeat: 'date', date: '2026-12-11' });
  assert.deepEqual(S.due([date], at(10, 7, 5)), []);
  assert.equal(S.due([date], at(11, 7, 5)).length, 1);
});

test('the next start and the words the Scheduler shows', () => {
  const it = S.clean({ id: 'a', times: [{ t: '07:00', minutes: 45 }, { t: '19:00', stop: 'time', until: '20:00' }], repeat: 'days', days: [1, 3, 5] });
  assert.deepEqual(S.next(it, at(10, 8, 0)), { time: '07:00', date: '2026-12-11', today: false });
  assert.deepEqual(S.next(it, at(11, 8, 0)), { time: '19:00', date: '2026-12-11', today: true });
  assert.equal(S.next({ ...it, enabled: false }, at(10, 8, 0)), null);
  assert.equal(S.next(S.clean({ id: 'x', times: [{ t: '07:00' }], repeat: 'date', date: '2026-12-09' }), at(10, 8, 0)), null);
  assert.equal(it.times.map(e => `${e.t} ${S.stopWords(e)}`).join(' · '), '07:00 for 45 min · 19:00 until 20:00');
  assert.equal(S.stopWords({ stop: 'manual' }), 'until it is stopped');
  assert.equal(S.daysWords(it), 'Mon, Wed, Fri');
  assert.equal(S.daysWords({ repeat: 'days', days: [0, 1, 2, 3, 4, 5, 6] }), 'every day');
  assert.equal(S.daysWords({ repeat: 'date', date: '2026-12-10' }, at(10, 8, 0)), 'today only');
  assert.equal(S.daysWords({ repeat: 'date', date: '2026-12-24' }, at(10, 8, 0)), 'on 2026-12-24');
  assert.equal(S.daysWords({ repeat: 'days', days: [] }), 'no day chosen');
});

test('save, on / off, delete, and the list', () => {
  const { s, cfg } = setup();
  const changes = []; s.on('change', () => changes.push(1));
  assert.equal(s.save({ name: 'x', times: [] }).error, 'Choose the time the recording starts.');
  const a = s.save({ name: 'Morning', times: [{ t: '07:00', minutes: 30 }], repeat: 'daily' });
  assert.equal(a.ok, true);
  assert.equal(cfg.data.recSchedules.length, 1);
  const b = s.save({ ...a.item, name: 'Morning class' });
  assert.equal(b.item.id, a.item.id);
  assert.equal(cfg.data.recSchedules.length, 1);
  let l = s.list();
  assert.equal(l.ok, true);
  assert.equal(l.on, true);
  assert.equal(l.clockWait, false);
  assert.deepEqual(l.items[0].next, { time: '07:00', date: '2026-12-10', today: true });
  assert.deepEqual(l.items[0].words, { times: '07:00 for 30 min', days: 'every day' });
  assert.equal(s.setEnabled(a.item.id, false).msg, 'Recording schedule “Morning class” off');
  l = s.list();
  assert.equal(l.items[0].enabled, false);
  assert.equal(l.items[0].next, null);
  assert.equal(s.setEnabled('nope', true).ok, false);
  assert.equal(s.remove(a.item.id).msg, 'Recording schedule “Morning class” deleted');
  assert.deepEqual(cfg.data.recSchedules, []);
  assert.equal(s.remove(a.item.id).ok, false);
  assert.equal(changes.length, 4);
});

test('the tick: it starts at its time, with its file name and its end; the end marks it done', async () => {
  const { s, rec, clock, cfg, toasts, hist } = setup();
  const a = s.save({ name: 'Morning', file: 'name', fileName: 'Murli', times: [{ t: '07:00', minutes: 30 }], repeat: 'daily' }).item;
  await s.tick();
  assert.equal(rec.starts.length, 0);
  clock.t = at(10, 7, 0, 3);
  await s.tick();
  assert.deepEqual(rec.starts, [{ name: 'Murli', sched: { id: a.id, name: 'Morning', key: `${a.id}|2026-12-10|07:00`, endAt: at(10, 7, 30) } }]);
  assert.deepEqual(cfg.data.recSchedRuns, { [`${a.id}|2026-12-10|07:00`]: { started: clock.t } });
  assert.equal(toasts.pop().m, 'Scheduled recording “Morning” started — it stops by itself at 07:30');
  assert.match(hist.pop(), /^07:00 Recording schedule “Morning” \(07:00\) started: x\.mp3$/);
  assert.equal(s.list().items[0].recording, true);
  await s.tick();
  assert.equal(rec.starts.length, 1);                   // (its own recording: not again)
  rec.end();
  assert.deepEqual(cfg.data.recSchedRuns[`${a.id}|2026-12-10|07:00`], { done: true });
  await s.tick();
  assert.equal(rec.starts.length, 1);
  // an automatic file name: none given (the Recorder's own start of the name is used)
  const b = s.save({ name: '', times: [{ t: '07:10', stop: 'manual' }], repeat: 'daily' }).item;
  clock.t = at(10, 7, 11, 40);
  await s.tick();
  assert.deepEqual(rec.starts[1], { name: undefined, sched: { id: b.id, name: 'Scheduled recording', key: `${b.id}|2026-12-10|07:10`, endAt: 0 } });
  assert.equal(toasts.pop().m, 'Scheduled recording “Scheduled recording” started (its time began at 07:10) — press Stop and save to end it');
});

test('the tick waits for the right clock and for the Scheduler; a recording already running gets a marker', async () => {
  const { s, rec, clock, cfg, toasts, logs, setClock } = setup();
  const a = s.save({ name: 'Class', times: [{ t: '07:00', minutes: 30 }], repeat: 'daily' }).item;
  clock.t = at(10, 7, 1);
  setClock(false);
  await s.tick(); await s.tick();
  assert.equal(rec.starts.length, 0);
  assert.equal(logs.filter(l => /clock is not right/.test(l)).length, 1);
  assert.equal(s.list().clockWait, true);
  setClock(true);
  cfg.set({ schedulerOn: false });
  await s.tick();
  assert.equal(rec.starts.length, 0);
  assert.equal(s.list().on, false);
  cfg.set({ schedulerOn: true });
  rec.job = { sched: null };                             // (a recording started by hand)
  await s.tick();
  assert.equal(rec.starts.length, 0);
  assert.deepEqual(rec.marks, ['Schedule: Class']);
  assert.equal(toasts.pop().m, 'Recording schedule “Class”: a recording is already running — it goes on, with a marker here');
  assert.deepEqual(cfg.data.recSchedRuns[`${a.id}|2026-12-10|07:00`], { done: true });
  await s.tick();
  assert.equal(rec.marks.length, 1);
  assert.match(logs.pop(), /“Class” at 07:00 not started — a recording is already running/);
});

test('a start that fails is tried again once a minute until its time is over; old days are forgotten', async () => {
  const { s, rec, clock, cfg, toasts } = setup({ data: { recSchedRuns: { 'old|2026-12-01|07:00': { done: true }, 'y|2026-12-09|07:00': { done: true } } } });
  const a = s.save({ name: 'Class', times: [{ t: '07:00', minutes: 5 }], repeat: 'daily' }).item;
  rec.answer = { ok: false, error: 'The sound input “Mixer” is not connected' };
  clock.t = at(10, 7, 0);
  await s.tick();
  assert.equal(rec.starts.length, 1);
  assert.deepEqual(toasts.pop(), { m: 'Recording schedule “Class” could not start: The sound input “Mixer” is not connected', e: true });
  assert.deepEqual(Object.keys(cfg.data.recSchedRuns).sort(), [`${a.id}|2026-12-10|07:00`, 'y|2026-12-09|07:00']);
  clock.t += 30000; await s.tick();
  assert.equal(rec.starts.length, 1);
  clock.t += 30000; await s.tick();
  assert.equal(rec.starts.length, 2);
  assert.equal(toasts.length, 0);                        // (said once)
  rec.answer = { ok: true, file: 'y.mp3' };
  clock.t += 60000; await s.tick();
  assert.equal(rec.starts.length, 3);
  assert.equal(rec.starts[2].sched.endAt, at(10, 7, 5));
  rec.end();
  clock.t = at(10, 7, 6);
  await s.tick();
  assert.equal(rec.starts.length, 3);
  // the timer runs the tick, and close() stops it
  s.run(); s.close();
  assert.equal(s.timer, null);
});
