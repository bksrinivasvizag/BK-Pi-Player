// The schedule calendar on the Pi's audio page (the desktop player's report of 26 December 2026, part 1.4):
// Scheduler › Calendar — audio/web/calendar.js and calendar.css. Every schedule, recording schedule, Recorder 1–3 time
// and queue song with a set time, by week or by month, with a red line for now; a double-click adds or opens the
// Scheduler's own editors, a right-click skips a time or plays it now. It keeps nothing but the view.
// There is no browser here: the page's file runs with stand-ins for the page, and talks to a real player (the Pi's own
// handlers, with a clock that is set) wherever the Pi's answer matters.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), calJs = read('audio/web/calendar.js'), calCss = read('audio/web/calendar.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const until = async (cond, ms = 4000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('waited too long'); await wait(5); } };

// ---- the page's own code the calendar leans on (cut out of audio/web/app.js, so a change there shows here) ----
const PAGE = [
  "let tzFmt = null, tzFmtFor = '';",
  grab(js, 'function clockParts(ms) {', 'const tlClock'),                              // the Pi's date and time, in the Pi's time zone
  grab(js, 'function hmShow(hm) {', "// 'HH:MM:SS' the same way"),                      // 24-hour or 12-hour
  grab(js, 'function showSchedList() {', 'const mainCardLabel'),                       // the Scheduler's list (Save / Cancel end here)
  grab(js, 'function editSchedule(it) {', 'function renderEditor() {'),                // the schedule editor
  grab(js, 'function editRecSched(it) {', 'function rsRender() {'),                    // the recording schedule editor
].join('\n');
// what the page's own Save buttons send to the Pi (the lines that build it)
const SE_SAVE = grab(js, '  const fin = (it.finish || []).filter(t => it.times.includes(t));', '  // (with an end time the Pi reads');
const RS_SAVE = grab(js, "  const item = {\n    id: it.id, name: $('#rsName').value.trim(), file: it.file", "  if (item.file === 'name' && !item.fileName)");
// a scope for the page's own code: what the stand-ins have, and for anything else of the page (helpers of options the
// calendar does not touch: other parts of the page change while this is written) a function that answers 0
const forgiving = (scope) => new Proxy(scope, {
  has: () => true,
  get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : k in globalThis ? globalThis[k] : () => 0),
  set: (t, k, v) => { t[k] = v; return true; },
});
const saveItem = (code, scope) => new Function('env', `with (env) { ${code}\n return item; }`)(forgiving(scope));
const seSave = (p) => saveItem(SE_SAVE, { it: p.seItem, $: p.$, SCHED: p.SCHED, DEV: p.DEV });
const rsSave = (p) => saveItem(RS_SAVE, { it: p.rsItem, $: p.$, RS: p.RS });

let clock = new Date(2026, 10, 26, 18, 59, 0);          // Thu 26 Nov 2026, 18:59 — the Pi's clock in these tests
const NOW = () => clock.getTime();

// a real player, its Scheduler's clock set; ask(name, params): the Pi's answer as a page gets it
async function pi() {
  const env = await makeApp({ schedNow: () => clock });
  const [a, b, bell, klass] = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'bell__60s.mp3', 'class__2700s.mp3']);
  Object.assign(env, { a, b, bell, klass, sc: env.app.scheduler });
  env.ask = async (name, params = {}) => JSON.parse(JSON.stringify(await env.H[name](params)));
  return env;
}

// audio/web/calendar.js run with stand-ins for the page. o: pi (a real player: every request goes to it) or
// answer(name, params), now (ms), ST, SCHED, RS, Q, LOCK, store (this browser's localStorage)
function page(o = {}) {
  const cls = () => { const s = new Set(); return { toggle(k, on) { on ? s.add(k) : s.delete(k); }, contains: (k) => s.has(k) }; };
  const els = {}, kindBtns = ['week', 'month'].map(k => ({ dataset: { k }, classList: cls() }));
  const make = (sel) => ({
    sel, hidden: ['#calModal', '#schedModal', '#schedEditView', '#schedLogView', '#recSchedEditView'].includes(sel), value: '', textContent: '', innerHTML: '', dataset: {}, style: {},
    on: {}, added: [], classList: cls(), clientHeight: 720, scroll: { scrollTop: 0 }, pic: { innerHTML: '' },
    addEventListener(type, f) { (this.on[type] = this.on[type] || []).push(f); },
    insertAdjacentHTML(where, h) { this.added.push([where, h]); },
    querySelectorAll(s) { return sel === '#calKind' && s === 'button' ? kindBtns : []; },
    querySelector(s) { return s === '.cal-scroll' ? (String(this.innerHTML).includes('cal-scroll') ? this.scroll : null) : s === 'i[data-icon]' ? this.pic : null; },
    focus() {}, closest() { return null; },
  });
  const env = {
    els, kindBtns, asked: [], toasts: [], timers: [], calls: [], gates: [], menu: null, store: o.store || {}, now: o.now ?? NOW(), gate: true,
    ICONS: {}, DAYS: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], durations: new Map(), connected: true,
    ST: { schv: 1, soon: [], ...(o.ST || {}) }, SCHED: o.SCHED || null, RS: o.RS === undefined ? null : o.RS, Q: o.Q || [], DEV: o.DEV || null, REC: null,
    LOCK: { on: false, token: '', ...(o.LOCK || {}) }, seItem: null, rsItem: null, seKind: 'start', seLen: null, schedAfterPin: null,
    document: { activeElement: null, visibilityState: 'visible' }, window: { addEventListener(type, f) { env.winOn = [type, f]; } },
    localStorage: { getItem: (k) => (k in env.store ? env.store[k] : null), setItem: (k, v) => { env.store[k] = String(v); } },
    $: (sel) => els[sel] || (els[sel] = make(sel)),
    icon: (n) => `<i data-icon="${n}"></i>`, svg: (n) => `<svg data-of="${n}"></svg>`,
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)), debounce: (f) => f,
    srvNow: () => env.now, is12: () => !!env.ST.clock12, piTzName: () => env.ST.tz || '',
    soonKey: (s) => s.key || `${s.id} ${s.date} ${s.time}`,
    toast: (m) => env.toasts.push(m),
    openModal: (id) => { env.$(id).hidden = false; }, closeModal: (m) => { if (m) m.hidden = true; },
    loadDevices: () => env.calls.push('loadDevices'), setTimeout() {},
    renderEditor: () => env.calls.push('renderEditor'), rsRender: () => env.calls.push('rsRender'),
    lockIsOpen: () => !env.LOCK.on || !!env.LOCK.token, lockGate: async (what) => { env.gates.push(what); if (env.gate) env.LOCK.token = 'tok'; return env.gate; },
    lockKeepToken: (t) => { env.LOCK.token = t; }, showLock: () => env.calls.push('showLock'),
    showMenu: (ev, items) => { env.menu = items.filter(Boolean); },
    setInterval: (f, ms) => { env.timers.push({ f, ms }); return env.timers.length; },
    q: async (name, params = {}, opt) => {
      env.asked.push([name, params, opt]);
      try { return o.pi ? await o.pi.ask(name, params) : o.answer ? await o.answer(name, params) : { ok: true }; } catch (e) { return { ok: false, error: String(e && e.message) }; }
    },
    // (as the page's own: the Scheduler's two lists, read again from the Pi)
    loadSchedules: async () => { const r = await env.q('schedules', {}, true); if (r && r.ok) env.SCHED = r; },
    loadRecScheds: async () => { const r = await env.q('recSchedList', {}, true); env.RS = r && r.ok !== false && Array.isArray(r.items) ? r : null; },
  };
  Object.assign(env, new Function('env', `with (env) { ${PAGE}\n return { clockParts, hmShow, showSchedList, editSchedule, editRecSched }; }`)(forgiving(env)));
  // calendar.js itself: a name it uses that the page does not have is an error here
  env.api = new Function('env', `with (env) { ${calJs}
    return { cal, calEvents, calRender, calLoad, openCalendar, calMove, calKind, calEdit, calNew, calBackNow, calSkip, calPlace, calWall, calNow, calDay, calYmd, calHm, calLen, calTip, CAL_KINDS, CAL_HOUR, CAL_LS }; }`)(env);
  env.calBackNow = env.api.calBackNow;            // (the page's showSchedList calls it, as on the page)
  env.api.showSchedList = env.showSchedList;
  env.rest = async () => { for (let i = 0; i < 4; i++) { await settle(); await wait(3); } };
  env.grid = () => String(els['#calGrid'].innerHTML);
  env.fire = (sel, type, ev) => { for (const f of els[sel].on[type] || []) f(ev); };
  env.pick = async (label) => { const it = env.menu.find(x => x !== '-' && (label instanceof RegExp ? label.test(x.label) : x.label === label)); assert.ok(it, `no “${label}” in the menu: ${env.labels().join(' | ')}`); await it.action(); await env.rest(); };
  env.labels = () => env.menu.map(x => (x === '-' ? '-' : x.label + (x.disabled ? ' (grey)' : '')));
  env.tick = async () => { env.timers.find(t => t.ms === 1000).f(); await env.rest(); };
  return env;
}
// what the mouse is over: { '.cal-ev': …, '.cal-col': … } → an event's target
const over = (map) => ({ closest(sel) { for (const s of sel.split(',')) if (map[s.trim()]) return map[s.trim()]; return null; } });
const HOUR = 44, COL_TOP = 120;
// a place in the week: that day's column at a time of day · a block (by its number in cal.list) · a day of the month
const atCol = (date, hm) => ({ target: over({ '.cal-col': { dataset: { date }, getBoundingClientRect: () => ({ top: COL_TOP, height: 24 * HOUR }) } }), clientY: COL_TOP + (+hm.slice(0, 2) + +hm.slice(3) / 60) * HOUR + 1, clientX: 300, preventDefault() {} });
const atBlock = (k, date) => ({ target: over({ '.cal-ev': { dataset: { k: String(k) } }, '.cal-col': { dataset: { date }, getBoundingClientRect: () => ({ top: COL_TOP, height: 24 * HOUR }) } }), clientY: COL_TOP + 5, clientX: 300, preventDefault() {} });
const atCell = (date) => ({ target: over({ '.cal-cell': { dataset: { date } } }), clientY: 0, clientX: 0, preventDefault() {} });
// the blocks drawn: [{ cls, k, title, style, text }] · the week's columns: [{ date, today, html }]
const blocks = (h) => [...h.matchAll(/<div class="(cal-ev[^"]*)" data-k="(\d+)" title="([^"]*)"(?: style="([^"]*)")?>(.*?)<\/div>/g)].map(m => ({ cls: m[1], k: +m[2], title: m[3], style: m[4] || '', text: m[5].replace(/<[^>]+>/g, '') }));
const cols = (h) => h.split(/<div class="cal-col(?=[ "])/).slice(1).map(s => ({ today: s.startsWith(' today'), date: /data-date="([^"]+)"/.exec(s)[1], html: s }));
const cells = (h) => h.split(/<div class="cal-cell(?=[ "])/).slice(1);
const song = (p, name) => ({ path: p, name: name || path.basename(p) });
// one line for an event: '2026-11-26 06:30–07:15 sched Morning class' (~ : its end is “about”)
const line = (p) => (e) => `${e.date} ${p.api.calHm(e.start)}–${p.api.calHm(e.end)} ${e.kind} ${e.name}${e.sure ? '' : ' ~'}${e.off ? ' (off)' : ''}${e.skipped ? ' (skipped)' : ''}`;
const sched = (items, over2 = {}) => ({ ok: true, on: true, now: '18:59', today: '2026-11-26', items, ...over2 });

test('what it shows comes from the Pi’s own lists: schedules (every day, selected days, a date; an end time), recording schedules, Recorders 1–3 and a queue song with a set time', async () => {
  const P = await pi();
  const save = async (item) => { const r = await P.ask('scheduleSave', { item }); assert.equal(r.ok, true, r.error); };
  await save({ name: 'Morning class', songs: [song(P.klass)], times: ['06:30'], ends: { '06:30': '07:15' }, repeat: 'daily' });
  await save({ name: 'Bell', songs: [song(P.bell)], times: ['12:00', '18:00'], repeat: 'days', days: [1, 3] });                 // Mon, Wed
  await save({ name: 'Festival', songs: [song(P.a), song(P.b)], times: ['09:00'], repeat: 'date', date: '2026-11-28', card: 'plughw:CARD=Hall,DEV=0' });
  await save({ name: 'Not now', songs: [song(P.a)], times: ['10:00'], repeat: 'daily', enabled: false });
  const rec = async (item) => { const r = await P.ask('recSchedSave', { item }); assert.equal(r.ok, true, r.error); };
  await rec({ name: 'Class recording', times: [{ t: '07:00', stop: 'minutes', minutes: 90 }], repeat: 'daily' });
  await rec({ name: 'Night', times: [{ t: '23:30', stop: 'time', until: '00:30' }], repeat: 'days', days: [4] });                 // Thu, past midnight
  await rec({ name: 'By hand', times: [{ t: '15:00', stop: 'manual' }], repeat: 'date', date: '2026-11-27' });
  // Recorder 2 with its own times (Recorders 1–3 are the Pi's rackInfo)
  assert.equal((await P.ask('rackUse', { n: 1, use: true })).ok, true);
  const rk = await P.ask('rackSave', { n: 1, item: { name: 'Hall mic', input: 'plughw:CARD=Mic,DEV=0', enabled: true, times: [{ t: '16:00', until: '17:30' }], repeat: 'days', days: [5] } });       // Fri
  assert.equal(rk.ok, true, rk.error);

  const p = page({ pi: P });
  p.api.openCalendar();
  await until(() => p.api.cal.rack.length === 2 && p.SCHED && p.RS);
  assert.deepEqual(p.api.cal.rack.map(u => [u.n, u.name, u.settings.times.length]), [[0, 'Recorder 1', 0], [1, 'Hall mic', 1]], 'the recorders in use (Recorder 3 is not)');
  await p.rest();
  assert.equal(p.els['#calModal'].hidden, false);
  assert.equal(p.els['#calTitle'].textContent, '23 – 29 November 2026', 'the week of the Pi’s today, Monday first');
  assert.deepEqual(p.asked.map(a => a[0]).sort(), ['rackInfo', 'recSchedList', 'schedules'], 'read from the Pi: nothing else, nothing written');
  const L = line(p), on = (date) => p.api.cal.list.filter(e => e.date === date).map(L);
  assert.deepEqual(on('2026-11-25'), [                                         // Wednesday
    '2026-11-25 06:30–07:15 sched Morning class',                             // until its end time
    '2026-11-25 07:00–08:30 rec Class recording',                             // 90 minutes
    '2026-11-25 12:00–12:04 sched Bell ~',                                    // a song whose length this page does not know: about 4 minutes
    '2026-11-25 18:00–18:04 sched Bell ~',
  ]);
  assert.deepEqual(on('2026-11-26'), ['2026-11-26 06:30–07:15 sched Morning class', '2026-11-26 07:00–08:30 rec Class recording', '2026-11-26 23:30–00:30 rec Night'], 'Thursday: no Bell; Night runs past midnight');
  assert.deepEqual(on('2026-11-27'), ['2026-11-27 06:30–07:15 sched Morning class', '2026-11-27 07:00–08:30 rec Class recording', '2026-11-27 15:00–16:00 rec By hand ~', '2026-11-27 16:00–17:30 rec Hall mic']);
  assert.deepEqual(on('2026-11-28'), ['2026-11-28 06:30–07:15 sched Morning class', '2026-11-28 07:00–08:30 rec Class recording', '2026-11-28 09:00–09:08 side Festival ~'], 'another sound card: its own kind');
  assert.ok(!p.api.cal.list.some(e => e.name === 'Not now'), 'a schedule that is off is not shown with everything');
  const rackEv = p.api.cal.list.find(e => e.name === 'Hall mic');
  assert.equal(rackEv.id, 'rack1'); assert.equal(rackEv.rack, 1);
  assert.match(p.api.calTip(rackEv), /^Hall mic\n16:00 – 17:30\nRecording — recorder 2\nDouble-click to change it$/);
  assert.match(p.api.calTip(p.api.cal.list.find(e => e.name === 'By hand')), /^By hand\n15:00, until it is stopped\nRecording\n/);
  // a length this page knows (the queue and the lists give them) is exact
  p.durations.set(P.a, 300); p.durations.set(P.b, 300);
  p.api.calRender();
  assert.deepEqual(p.api.cal.list.filter(e => e.name === 'Festival').map(L), ['2026-11-28 09:00–09:10 side Festival']);

  // what is shown: Everything · Songs only · Recordings only · one schedule · one recording (a schedule that is off shows when it is picked)
  const shows = p.els['#calShow'].innerHTML;
  assert.match(shows, /^<option value="all">Everything<\/option><option value="songs">Songs only<\/option><option value="recs">Recordings only<\/option><optgroup label="Only this schedule">/);
  assert.match(shows, /<optgroup label="Only this schedule">.*>Morning class<\/option>.*>Not now \(off\)<\/option>.*<\/optgroup><optgroup label="Only this recording">.*>Class recording<\/option>.*<option value="rack1">Hall mic<\/option><\/optgroup>$/);
  const kinds = () => [...new Set(p.api.cal.list.map(e => e.kind))].sort();
  p.fire('#calShow', 'change', { target: { value: 'songs' } }); assert.deepEqual(kinds(), ['sched', 'side']);
  p.fire('#calShow', 'change', { target: { value: 'recs' } }); assert.deepEqual(kinds(), ['rec']);
  const off = p.SCHED.items.find(i => i.name === 'Not now');
  p.fire('#calShow', 'change', { target: { value: off.id } });
  assert.deepEqual([...new Set(p.api.cal.list.map(L))].slice(0, 1), ['2026-11-22 10:00–10:05 sched Not now (off)']);
  assert.equal(p.api.cal.list.every(e => e.name === 'Not now' && e.off), true);
  p.fire('#calShow', 'change', { target: { value: 'all' } });

  // a queue song with a set time (the Pi's queue says at: { hm, ms }): on its day, at its time
  await P.H.add({ paths: [P.a, P.b] }); await settle();
  const id = P.P.entryId(P.P.S.queue[1]);
  assert.equal((await P.ask('playAt', { ids: [id], time: '21:15' })).ok, true);
  const qItems = (await P.ask('queue')).items, timed = qItems.find(t => t.at);
  assert.deepEqual(Object.keys(timed.at).sort(), ['hm', 'ms']); assert.equal(timed.at.hm, '21:15');
  p.now = timed.at.ms - 3600000;                    // (the queue goes by the real clock: an hour before that time)
  p.api.cal.day = p.api.calDay(p.api.calNow());
  p.Q = qItems.map(t => ({ ...t, dur: +t.dur || 0 }));
  p.api.calRender();
  const tq = p.api.cal.list.filter(e => e.kind === 'timed');
  assert.equal(tq.length, 1);
  assert.equal(tq[0].name, timed.name); assert.equal(p.api.calHm(tq[0].start), '21:15'); assert.equal(tq[0].start, p.api.calWall(timed.at.ms));
  assert.equal(tq[0].end - tq[0].start, 300000, 'as long as the song'); assert.equal(tq[0].sure, true);
  assert.match(p.api.calTip(tq[0]), /\n21:15 – 21:20\nSong with a set time$/, 'not one to double-click');
  await P.app.stop();
});

test('the week: seven days from Monday, each block at its time and as tall as it is long, blocks that meet side by side, a red line for now', () => {
  const items = [
    { id: 's1', name: 'Murli', songs: [song('/m/murli.mp3')], times: ['06:30'], ends: { '06:30': '07:15' }, repeat: 'daily', card: 'main', enabled: true },
    { id: 's2', name: '', songs: [song('/m/bell.mp3', 'Bell song')], times: ['07:00'], repeat: 'daily', card: 'main', enabled: true },
    { id: 's3', name: 'Hall music', songs: [song('/m/hall.mp3')], times: ['20:00'], ends: { '20:00': '21:00' }, repeat: 'daily', card: 'plughw:CARD=Hall,DEV=0', enabled: true },
    { id: 's4', name: 'Evening song', songs: [song('/m/eve.mp3')], times: ['19:30'], finish: ['19:30'], runSecs: 300, starts: { '19:30': '19:25:00' }, repeat: 'daily', card: 'main', enabled: true },
  ];
  const RS = { ok: true, on: true, today: '2026-11-26', now: '18:59', items: [{ id: 'r1', name: 'Class recording', times: [{ t: '07:00', stop: 'minutes', minutes: 90, until: '' }], repeat: 'daily', date: '', days: [], enabled: true }] };
  const p = page({ SCHED: sched(items), RS, answer: (name) => (name === 'schedules' ? sched(items) : name === 'recSchedList' ? RS : { ok: false }) });
  p.els['#calModal'].hidden = false; p.api.cal.day = p.api.calDay(p.api.calNow());
  p.api.calRender();
  const h = p.grid(), week = cols(h);
  assert.deepEqual(week.map(c => c.date), ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  assert.deepEqual(week.filter(c => c.today).map(c => c.date), ['2026-11-26']);
  assert.match(h, /<div class="cal-heads"><span><\/span><button type="button" class="cal-dh" data-date="2026-11-23" title="This day in the month">Mon <b>23<\/b><\/button>/);
  assert.match(h, /<button type="button" class="cal-dh today" data-date="2026-11-26" title="This day in the month">Thu <b>26<\/b><\/button>/);
  assert.match(h, /<div class="cal-cols" style="height:1056px">/, '24 hours of 44 px');
  assert.match(h, /<div class="cal-hours"><span style="top:0px"><\/span><span style="top:44px">01:00<\/span>.*<span style="top:1012px">23:00<\/span><\/div>/);
  // Thursday (today): Murli 06:30–07:15, the bell at 07:00 and the recording from 07:00 meet: three side by side
  const thu = blocks(week[3].html);
  assert.deepEqual(thu.map(b => `${b.cls} | ${b.text} | ${b.style}`), [
    'cal-ev k-sched over | 06:30 Murli | top:286px;height:32px;left:0%;width:calc(33.333333333333336% - 2px)',
    'cal-ev k-sched over one | 07:00 Bell song | top:308px;height:15px;left:33.333333333333336%;width:calc(33.333333333333336% - 2px)',      // (a short one is still 15 px tall)
    'cal-ev k-rec over | 07:00 Class recording | top:308px;height:65px;left:66.66666666666667%;width:calc(33.333333333333336% - 2px)',
    'cal-ev k-sched one | 19:25 Evening song | top:854.3333333333334px;height:15px;left:0%;width:calc(100% - 2px)',          // “ends at” 19:30: it starts as long before as its songs play
    'cal-ev k-side | 20:00 Hall music | top:880px;height:43px;left:0%;width:calc(100% - 2px)',
  ]);
  assert.equal(thu[0].title, 'Murli\n06:30 – 07:15\nSchedule\nDouble-click to change it');
  assert.equal(thu[1].title, 'Bell song\n07:00 – about 07:04\nSchedule\nDouble-click to change it', 'no name: its first song; a length not known is “about”');
  assert.equal(thu[3].title, 'Evening song\n19:25 – 19:30 (it ends at its time)\nSchedule\nDouble-click to change it');
  assert.equal(thu[4].title, 'Hall music\n20:00 – 21:00\nSchedule on another sound card\nDouble-click to change it');
  // now: a red line across today only, at 18:59
  assert.equal((h.match(/class="cal-now"/g) || []).length, 1);
  assert.ok(week[3].html.includes(`<i class="cal-now" style="top:${(18 * 60 + 59) / 60 * 44}px"></i>`));
  // what is over is paler; tomorrow nothing is over yet
  assert.deepEqual(blocks(week[4].html).map(b => b.cls), ['cal-ev k-sched', 'cal-ev k-sched one', 'cal-ev k-rec', 'cal-ev k-sched one', 'cal-ev k-side']);
  // opened first: a little before now
  assert.equal(p.els['#calGrid'].scroll.scrollTop, (18 - 1.5) * 44);
  p.els['#calGrid'].scroll.scrollTop = 123; p.api.calRender();
  assert.equal(p.els['#calGrid'].scroll.scrollTop, 123, 'drawn again: it stays where it was scrolled to');

  // the Scheduler switched off: nothing starts — said, and every schedule and recording schedule is drawn as off
  p.SCHED = sched(items, { on: false }); p.RS = { ...RS, on: false }; p.api.calRender();
  assert.equal(p.els['#calOff'].hidden, false); assert.equal(p.els['#calOff'].textContent, 'The Scheduler is off: nothing starts');
  assert.ok(blocks(cols(p.grid())[4].html).every(b => / off/.test(b.cls) && /\nIt is off: it does not start\n/.test(b.title)));
  p.SCHED = sched(items, { clockWait: true }); p.RS = RS; p.api.calRender();
  assert.equal(p.els['#calOff'].hidden, false); assert.match(p.els['#calOff'].textContent, /^The Pi’s clock is not set yet/);
  p.SCHED = sched(items); p.api.calRender();
  assert.equal(p.els['#calOff'].hidden, true);

  // the 12-hour clock (Settings): every time on it follows
  p.ST.clock12 = true; p.api.calRender();
  const h12 = p.grid();
  assert.match(h12, /<span style="top:44px">1:00 AM<\/span>/); assert.match(h12, /<span style="top:572px">1:00 PM<\/span>/);
  assert.equal(blocks(cols(h12)[3].html)[0].text, '6:30 AM Murli');
  assert.equal(blocks(cols(h12)[3].html)[0].title, 'Murli\n6:30 AM – 7:15 AM\nSchedule\nDouble-click to change it');
});

test('the days and the times are the Pi’s, not this device’s: today, the line for now and a queue song’s time follow the Pi’s time zone', () => {
  // 26 Nov 2026 11:30 UTC is 27 Nov 01:30 on a Pi in Kiritimati (UTC+14) — whatever zone this computer is in
  const at = Date.UTC(2026, 10, 26, 12, 0);
  const p = page({ now: Date.UTC(2026, 10, 26, 11, 30), ST: { tz: 'Pacific/Kiritimati' }, SCHED: sched([], { today: '2026-11-27', now: '01:30' }),
    Q: [{ id: 7, path: '/m/a.mp3', name: 'Morning song', dur: 600, at: { hm: '02:00', ms: at } }, { id: 8, path: '/m/b.mp3', name: 'In a folder’s turn', dur: 60, at: { hm: '03:00', ms: at + 3600000 }, ffg: 3 }] });
  p.els['#calModal'].hidden = false; p.api.cal.day = p.api.calDay(p.api.calNow());
  p.api.calRender();
  const week = cols(p.grid());
  assert.deepEqual(week.filter(c => c.today).map(c => c.date), ['2026-11-27']);
  assert.ok(week[4].html.includes('<i class="cal-now" style="top:66px"></i>'), '01:30');
  assert.deepEqual(blocks(week[4].html).map(b => `${b.cls} | ${b.text} | ${b.style}`), ['cal-ev k-timed one | 02:00 Morning song | top:88px;height:15px;left:0%;width:calc(100% - 2px)'], 'a song of a folder’s turn has no time of its own');
  assert.equal(p.els['#calGo'].value, '2026-11-27');
});

test('the month: a line for each schedule of a day (×3 for three times), “+2 more”, the other months’ days pale — a day number opens its week, a day’s name the month; the view is kept in this browser', () => {
  const mk = (id, name, times) => ({ id, name, songs: [song(`/m/${id}.mp3`)], times, repeat: 'daily', card: 'main', enabled: true });
  const items = [mk('a', 'Bell', ['06:00', '12:00', '19:30']), mk('b', 'Murli', ['06:30']), mk('c', 'News', ['08:00']), mk('d', 'Lunch', ['13:00']), mk('e', 'Tea', ['16:00']), mk('f', 'Night', ['21:00'])];
  const store = {};
  const p = page({ SCHED: sched(items), store });
  p.els['#calModal'].hidden = false; p.api.cal.day = p.api.calDay(p.api.calNow());
  p.api.calRender();
  assert.equal(p.api.cal.kind, 'week', 'the week at first');
  assert.equal(p.kindBtns[0].classList.contains('on'), true); assert.equal(p.kindBtns[1].classList.contains('on'), false);
  // a click on a day's name: the month
  p.fire('#calGrid', 'click', { target: over({ '.cal-dh': {}, '[data-date]': { dataset: { date: '2026-11-24' } } }) });
  assert.equal(p.api.cal.kind, 'month'); assert.equal(store[p.api.CAL_LS], 'month');
  assert.equal(p.kindBtns[1].classList.contains('on'), true);
  assert.equal(p.els['#calTitle'].textContent, 'November 2026');
  const h = p.grid();
  assert.match(h, /^<div class="cal-month"><div class="cal-mh"><span>Mon<\/span><span>Tue<\/span><span>Wed<\/span><span>Thu<\/span><span>Fri<\/span><span>Sat<\/span><span>Sun<\/span><\/div><div class="cal-cells" style="grid-template-rows:repeat\(6,minmax\(0,1fr\)\)">/);
  const month = cells(h);
  assert.equal(month.length, 42, 'six weeks: 26 October to 6 December');
  assert.match(month[0], /^ out" data-date="2026-10-26"><button type="button" class="cal-dn" title="This week">26<\/button>/);
  assert.match(month[41], /^ out" data-date="2026-12-06">/);
  const today = month.find(c => c.includes('data-date="2026-11-26"'));
  assert.match(today, /^ today" data-date="2026-11-26">/);
  // six schedules a day, room for five lines (the grid is 720 px tall): four and “+2 more”
  assert.deepEqual(blocks(today).map(b => `${b.cls} | ${b.text}`), ['cal-ev k-sched line | 06:00 ×3 Bell' /* (not over while one of its times is still to come) */, 'cal-ev k-sched over line | 06:30 Murli', 'cal-ev k-sched over line | 08:00 News', 'cal-ev k-sched over line | 13:00 Lunch']);
  assert.match(today, /<button type="button" class="cal-more" title="Show the week">\+2 more<\/button><\/div>$/);
  assert.match(blocks(today)[0].title, /^Bell\n06:00 – about 06:04\nSchedule\nDouble-click to change it\n3 times on this day$/);
  // a taller window has room for all
  p.els['#calGrid'].clientHeight = 1000; p.api.calRender();
  assert.equal(blocks(cells(p.grid()).find(c => c.includes('data-date="2026-11-26"'))).length, 6);
  assert.doesNotMatch(p.grid(), /cal-more/);
  // ‹ › move by a month, Today comes back
  p.els['#calNext'].onclick(); assert.equal(p.els['#calTitle'].textContent, 'December 2026');
  p.els['#calPrev'].onclick(); p.els['#calPrev'].onclick(); assert.equal(p.els['#calTitle'].textContent, 'October 2026');
  p.els['#calToday'].onclick(); assert.equal(p.els['#calTitle'].textContent, 'November 2026');
  // a click on a day number (or “+2 more”): that week
  p.fire('#calGrid', 'click', { target: over({ '.cal-dn': {}, '[data-date]': { dataset: { date: '2026-11-10' } } }) });
  assert.equal(p.api.cal.kind, 'week'); assert.equal(store[p.api.CAL_LS], 'week');
  assert.equal(p.els['#calTitle'].textContent, '9 – 15 November 2026');
  p.els['#calNext'].onclick(); assert.equal(p.els['#calTitle'].textContent, '16 – 22 November 2026');
  p.els['#calPrev'].onclick(); p.els['#calPrev'].onclick(); assert.equal(p.els['#calTitle'].textContent, '2 – 8 November 2026');
  p.els['#calPrev'].onclick(); assert.equal(p.els['#calTitle'].textContent, '26 Oct – 1 Nov 2026', 'a week over two months');
  // “Go to a day”, Week | Month
  p.fire('#calGo', 'change', { target: { value: '2027-01-01' } }); assert.equal(p.els['#calTitle'].textContent, '28 Dec – 3 Jan 2027');
  p.fire('#calGo', 'change', { target: { value: '' } }); assert.equal(p.els['#calTitle'].textContent, '28 Dec – 3 Jan 2027', 'no date typed: it stays');
  p.fire('#calKind', 'click', { target: over({ '[data-k]': { dataset: { k: 'month' } } }) });
  assert.equal(p.els['#calTitle'].textContent, 'January 2027'); assert.equal(store[p.api.CAL_LS], 'month');
  // the page opened again in this browser: the month — and nothing else is kept
  assert.deepEqual(Object.keys(store), ['bkap-pi-cal-view']);
  assert.equal(page({ store }).api.cal.kind, 'month');
  assert.equal(page({ store: { 'bkap-pi-cal-view': 'week' } }).api.cal.kind, 'week');
  assert.equal(page({ store: { 'bkap-pi-cal-view': 'x' } }).api.cal.kind, 'week');
});

test('double-click an empty place: a new schedule on that day at that time (to the quarter of an hour) — saved by the Scheduler’s own editor, and back in the calendar; a time that is over is refused', async () => {
  const P = await pi();
  const p = page({ pi: P });
  p.api.openCalendar(); await p.rest();
  // Saturday 28 November, 09:20 → 09:15
  p.fire('#calGrid', 'dblclick', atCol('2026-11-28', '09:20'));
  assert.equal(p.els['#calModal'].hidden, true); assert.equal(p.els['#schedModal'].hidden, false, 'the Scheduler’s window, on its editor');
  assert.equal(p.els['#schedEditView'].hidden, false); assert.equal(p.els['#schedListView'].hidden, true);
  assert.equal(p.els['#schedTitle'].textContent, 'New schedule');
  assert.equal(p.seItem.ui, 'date'); assert.equal(p.seItem.date, '2026-11-28'); assert.deepEqual(p.seItem.times, ['09:15']);
  assert.equal(p.els['#seDate'].value, '2026-11-28'); assert.equal(p.els['#seTime'].value, '09:15');
  assert.equal(p.calls.filter(c => c === 'renderEditor').length, 2, 'drawn again with the day and the time');
  assert.ok(p.calls.includes('loadDevices'), 'the sound cards for its choice');
  // a song chosen and Save pressed: what the page's Save sends is what the Pi keeps
  p.seItem.songs.push(song(P.a)); p.els['#seName'].value = 'Festival';
  const item = seSave(p);
  assert.equal(item.repeat, 'date'); assert.equal(item.date, '2026-11-28'); assert.deepEqual(item.times, ['09:15']);
  const saved = await P.ask('scheduleSave', { item });
  assert.equal(saved.ok, true, saved.error);
  p.api.showSchedList(); await p.rest();                                     // (Save, then Cancel too, end in the Scheduler's list)
  assert.equal(p.els['#schedModal'].hidden, true); assert.equal(p.els['#calModal'].hidden, false, 'back in the calendar');
  assert.deepEqual(p.api.cal.list.filter(e => e.name === 'Festival').map(line(p)), ['2026-11-28 09:15–09:19 sched Festival ~']);
  assert.equal(blocks(cols(p.grid())[5].html)[0].text, '09:15 Festival');
  assert.equal(P.sc.items()[0].date, '2026-11-28');

  // today, later: “today only”
  p.fire('#calGrid', 'dblclick', atCol('2026-11-26', '21:40'));
  assert.equal(p.seItem.ui, 'today'); assert.deepEqual(p.seItem.times, ['21:30']);
  assert.equal(seSave(p).date, '2026-11-26');
  p.api.showSchedList(); await p.rest();                                     // Cancel
  assert.equal(p.els['#calModal'].hidden, false);
  // a time that is over (today 10:00, a day before): nothing opens
  const before = p.calls.length;
  p.fire('#calGrid', 'dblclick', atCol('2026-11-26', '10:00'));
  p.fire('#calGrid', 'dblclick', atCol('2026-11-24', '22:00'));
  assert.deepEqual(p.toasts.slice(-2), ['That time is over — choose one that is still to come', 'That time is over — choose one that is still to come']);
  assert.equal(p.els['#calModal'].hidden, false); assert.equal(p.els['#schedModal'].hidden, true); assert.equal(p.calls.length, before);
  // the last quarter of the day, and the very top
  assert.deepEqual(p.api.calPlace(atCol('2026-11-28', '23:59')), { date: '2026-11-28', t: '23:45' });
  assert.deepEqual(p.api.calPlace({ target: atCol('2026-11-28', '00:00').target, clientY: COL_TOP - 30 }), { date: '2026-11-28', t: '00:00' });
  // in the month a day has no time: a new schedule on that day, its time still to choose
  p.api.calKind('month');
  p.fire('#calGrid', 'dblclick', atCell('2026-11-30'));
  assert.equal(p.seItem.ui, 'date'); assert.equal(p.seItem.date, '2026-11-30'); assert.deepEqual(p.seItem.times, []);
  // …the window closed with ✕ instead of Save / Cancel: the Scheduler opened by its own button later shows its list, not the calendar
  p.els['#schedModal'].hidden = true;
  p.api.showSchedList(); p.els['#schedModal'].hidden = false;                // (openScheduler: its list first, then its window)
  assert.equal(p.els['#calModal'].hidden, true); assert.equal(p.api.cal.back, false);
  p.api.showSchedList();
  assert.equal(p.els['#calModal'].hidden, true, 'and its list again later: still the Scheduler');
  // a double-click on a day number or a day's name is two clicks on it, not a new schedule
  p.els['#schedModal'].hidden = true; p.api.openCalendar(); await p.rest();
  const n = p.calls.length;
  p.fire('#calGrid', 'dblclick', { target: over({ button: {}, '.cal-cell': { dataset: { date: '2026-11-30' } } }) });
  assert.equal(p.calls.length, n); assert.equal(p.els['#calModal'].hidden, false);
  // “New schedule” in its bar: the plain editor
  p.els['#calNew'].onclick();
  assert.equal(p.els['#schedTitle'].textContent, 'New schedule'); assert.equal(p.seItem.ui, 'daily'); assert.deepEqual(p.seItem.times, []);
  await P.app.stop();
});

test('double-click a block: its own editor — a schedule, a recording schedule; a queue song and Recorders 1–3 say where they are changed', async () => {
  const P = await pi();
  assert.equal((await P.ask('scheduleSave', { item: { name: 'Bell', songs: [song(P.bell)], times: ['19:30'], repeat: 'daily' } })).ok, true);
  assert.equal((await P.ask('recSchedSave', { item: { name: 'Class recording', times: [{ t: '20:00', stop: 'minutes', minutes: 45 }], repeat: 'daily' } })).ok, true);
  const p = page({ pi: P });
  p.api.openCalendar(); await p.rest();
  const k = (name, date = '2026-11-26') => p.api.cal.list.findIndex(e => e.name === name && e.date === date);
  // the schedule
  p.fire('#calGrid', 'dblclick', atBlock(k('Bell'), '2026-11-26'));
  assert.equal(p.els['#calModal'].hidden, true); assert.equal(p.els['#schedModal'].hidden, false);
  assert.equal(p.els['#schedTitle'].textContent, 'Edit schedule'); assert.equal(p.seItem.id, P.sc.items()[0].id); assert.equal(p.seItem.name, 'Bell');
  assert.equal(p.seItem.ui, 'daily', 'as it is: the day that was clicked changes nothing');
  p.api.showSchedList(); await p.rest();
  assert.equal(p.els['#calModal'].hidden, false, 'Cancel: back in the calendar');
  // the recording schedule
  p.fire('#calGrid', 'dblclick', atBlock(k('Class recording'), '2026-11-26'));
  assert.equal(p.els['#recSchedEditView'].hidden, false); assert.equal(p.els['#schedTitle'].textContent, 'Edit recording schedule');
  assert.equal(p.rsItem.name, 'Class recording'); assert.deepEqual(p.rsItem.times, [{ t: '20:00', stop: 'minutes', minutes: 45, until: '' }]);
  p.api.showSchedList(); await p.rest();
  assert.equal(p.els['#calModal'].hidden, false);
  // a new recording on a day and time (the right-click menu's “New recording at …”): an hour at first, as the editor's own
  p.fire('#calGrid', 'contextmenu', atCol('2026-11-29', '10:30'));
  assert.deepEqual(p.labels(), ['New schedule at 10:30…', 'New recording at 10:30…']);
  await p.pick('New recording at 10:30…');
  assert.equal(p.els['#schedTitle'].textContent, 'New recording schedule');
  assert.equal(p.rsItem.ui, 'date'); assert.equal(p.rsItem.date, '2026-11-29'); assert.equal(p.els['#rsDate'].value, '2026-11-29');
  assert.deepEqual(p.rsItem.times, [{ t: '10:30', stop: 'minutes', minutes: 60, until: '' }]);
  assert.equal(p.calls.filter(c => c === 'rsRender').length >= 2, true);
  p.els['#rsName'].value = 'Sunday class'; p.els['#rsFileName'].value = '';
  const item = rsSave(p);
  assert.equal(item.repeat, 'date'); assert.equal(item.date, '2026-11-29');
  const saved = await P.ask('recSchedSave', { item });
  assert.equal(saved.ok, true, saved.error);
  p.api.showSchedList(); await p.rest();
  assert.deepEqual(p.api.cal.list.filter(e => e.name === 'Sunday class').map(line(p)), ['2026-11-29 10:30–11:30 rec Sunday class']);
  // a Pi without the Recorder (an older one): no “New recording”
  p.RS = null; p.fire('#calGrid', 'contextmenu', atCol('2026-11-29', '12:00'));
  assert.deepEqual(p.labels(), ['New schedule at 12:00…']);

  // a song of the queue: not changed here
  p.Q = [{ id: 3, path: P.a, name: 'Evening song', dur: 300, at: { hm: '21:00', ms: new Date(2026, 10, 26, 21, 0).getTime() } }];
  p.api.calRender();
  p.fire('#calGrid', 'dblclick', atBlock(k('Evening song'), '2026-11-26'));
  assert.equal(p.toasts.at(-1), '“Evening song” is a song of the queue: right-click it there to change its time');
  assert.equal(p.els['#calModal'].hidden, false);
  p.fire('#calGrid', 'contextmenu', atBlock(k('Evening song'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['A song of the queue (grey)']);
  // one of Recorders 1–3: its own window when the page has one
  p.api.cal.rack = [{ n: 2, name: 'Recorder 3', settings: { use: true, enabled: true, repeat: 'daily', days: [], date: '', times: [{ t: '22:00', until: '22:30' }] } }];
  p.api.calRender();
  p.fire('#calGrid', 'dblclick', atBlock(k('Recorder 3'), '2026-11-26'));
  assert.equal(p.toasts.at(-1), '“Recorder 3” is one of Recorders 1–3: its times are changed in its own window');
  const went = [];
  p.openRack = () => went.push('open'); p.rackEdit = (n) => went.push(n);
  p.fire('#calGrid', 'dblclick', atBlock(k('Recorder 3'), '2026-11-26'));
  assert.deepEqual(went, ['open', 2]); assert.equal(p.els['#calModal'].hidden, true);
  await P.app.stop();
});

test('right-click a block: skip it this once, all its times that day, or play it after all — the Pi’s own skip (as in Coming up) — and play it now', async () => {
  const P = await pi();
  assert.equal((await P.ask('scheduleSave', { item: { name: 'Bell', songs: [song(P.bell)], times: ['19:30', '20:30'], repeat: 'daily' } })).ok, true);
  const id = P.sc.items()[0].id, skips = () => (P.sc.items()[0].skips || []).slice().sort();
  const p = page({ pi: P });
  p.api.openCalendar(); await p.rest();
  const k = (t, date = '2026-11-26') => p.api.cal.list.findIndex(e => e.name === 'Bell' && e.date === date && e.t === t);
  const cls = (t, date = '2026-11-26') => blocks(p.grid()).find(b => b.k === k(t, date)).cls;
  p.fire('#calGrid', 'contextmenu', atBlock(k('19:30'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['Edit…', 'Play it now', '-', 'Skip this time (19:30 only)', 'Skip all its times on this day', '-', 'Show only this one']);
  p.asked.length = 0;
  await p.pick('Skip this time (19:30 only)');
  assert.deepEqual(p.asked[0].slice(0, 2), ['soonSkip', { key: `${id} 2026-11-26 19:30`, skip: true }]);
  assert.deepEqual(skips(), ['2026-11-26 19:30'], 'the Pi leaves that time out');
  assert.equal(cls('19:30'), 'cal-ev k-sched skipped one'); assert.equal(cls('20:30'), 'cal-ev k-sched one');
  assert.match(blocks(p.grid()).find(b => b.k === k('19:30')).title, /\nSkipped: it does not start this time\n/);
  // …the same block now: “after all”
  p.fire('#calGrid', 'contextmenu', atBlock(k('19:30'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['Edit…', 'Play it now', '-', 'Play it at 19:30 after all', '-', 'Show only this one']);
  p.asked.length = 0;
  await p.pick('Play it at 19:30 after all');
  assert.deepEqual(p.asked[0].slice(0, 2), ['soonSkip', { key: `${id} 2026-11-26 19:30`, skip: false }]);
  assert.deepEqual(skips(), []); assert.equal(cls('19:30'), 'cal-ev k-sched one');
  // all its times on a day (tomorrow)
  p.fire('#calGrid', 'contextmenu', atBlock(k('20:30', '2026-11-27'), '2026-11-27'));
  p.asked.length = 0;
  await p.pick('Skip all its times on this day');
  assert.deepEqual(p.asked[0].slice(0, 2), ['soonSkip', { key: `${id} 2026-11-27 20:30`, skip: true, day: true }]);
  assert.deepEqual(skips(), ['2026-11-27 19:30', '2026-11-27 20:30']);
  assert.equal(cls('19:30', '2026-11-27'), 'cal-ev k-sched skipped one'); assert.equal(cls('20:30', '2026-11-27'), 'cal-ev k-sched skipped one');
  assert.equal(cls('19:30'), 'cal-ev k-sched one', 'today is not touched');
  // what the Pi says wins: Coming up (the next hour) knows a time skipped on another page…
  await P.ask('soonSkip', { key: `${id} 2026-11-26 19:30`, skip: true });
  p.ST = { ...p.ST, soon: JSON.parse(JSON.stringify(P.P.schedSoon)) };
  assert.equal(p.ST.soon.find(s => s.time === '19:30').skipped, true);
  await p.api.calLoad(); await p.rest();
  assert.equal(cls('19:30'), 'cal-ev k-sched skipped one');
  // …and so is a time days away, skipped on another page (the Pi's list carries each schedule's skipped times)
  await P.ask('soonSkip', { key: `${id} 2026-11-29 19:30`, skip: true });
  await p.api.calLoad(); await p.rest();
  assert.equal(cls('19:30', '2026-11-29'), 'cal-ev k-sched skipped one');
  p.SCHED = { ...p.SCHED, items: p.SCHED.items.map(it => ({ ...it, skips: ['2026-11-28 20:30'] })) };
  p.api.calRender();
  assert.equal(cls('20:30', '2026-11-28'), 'cal-ev k-sched skipped one'); assert.equal(cls('19:30', '2026-11-27'), 'cal-ev k-sched one'); assert.equal(cls('19:30'), 'cal-ev k-sched one');

  // a time that is over, a schedule that is off: nothing to skip
  clock = new Date(2026, 10, 26, 19, 45, 0); p.now = NOW();
  await p.api.calLoad(); await p.rest();
  p.fire('#calGrid', 'contextmenu', atBlock(k('19:30'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['Edit…', 'Play it now', '-', 'Show only this one']);
  clock = new Date(2026, 10, 26, 18, 59, 0); p.now = NOW();
  // play it now: the Pi plays the schedule's songs
  await p.pick('Play it now');
  assert.deepEqual(p.asked.at(-1).slice(0, 2), ['scheduleRunNow', { id }]);
  await until(() => P.P.S.queue.some(t => t.sched));
  assert.equal(P.P.S.queue.find(t => t.sched).name, 'bell__60s');

  // “Show only this one” / “Show everything again” — on a block and on an empty place
  assert.equal((await P.ask('scheduleSave', { item: { name: 'News', songs: [song(P.a)], times: ['21:00'], repeat: 'daily' } })).ok, true);
  await p.api.calLoad(); await p.rest();
  p.fire('#calGrid', 'contextmenu', atBlock(k('20:30'), '2026-11-26'));
  await p.pick('Show only this one');
  assert.equal(p.api.cal.show, id); assert.deepEqual([...new Set(p.api.cal.list.map(e => e.name))], ['Bell']);
  p.fire('#calGrid', 'contextmenu', atBlock(k('20:30'), '2026-11-26'));
  assert.equal(p.labels().at(-1), 'Show everything again');
  p.fire('#calGrid', 'contextmenu', atCol('2026-11-28', '15:00'));
  assert.deepEqual(p.labels(), ['New schedule at 15:00…', 'New recording at 15:00…', '-', 'Show everything again']);
  await p.pick('Show everything again');
  assert.deepEqual([...new Set(p.api.cal.list.map(e => e.name))].sort(), ['Bell', 'News']);
  // the one that was shown is deleted meanwhile: everything again
  p.api.cal.show = 'gone'; p.api.calRender(); assert.equal(p.api.cal.show, 'all');
  await P.app.stop();
});

test('right-click: the words — a time set to END then, the 12-hour clock, a schedule with one time, one that is off, nothing under the mouse', async () => {
  const items = [
    { id: 's1', name: 'Evening song', songs: [song('/m/eve.mp3')], times: ['19:30'], finish: ['19:30'], runSecs: 300, repeat: 'daily', card: 'main', enabled: true },
    { id: 's2', name: 'Off one', songs: [song('/m/x.mp3')], times: ['20:00'], repeat: 'daily', card: 'main', enabled: false },
  ];
  const p = page({ SCHED: sched(items), RS: { ok: true, on: true, today: '2026-11-26', items: [] }, answer: (name) => (name === 'schedules' ? sched(items) : name === 'recSchedList' ? { ok: true, on: true, today: '2026-11-26', items: [] } : { ok: true, msg: 'done' }) });
  p.els['#calModal'].hidden = false; p.api.cal.day = p.api.calDay(p.api.calNow());
  p.api.calRender();
  const k = (name) => p.api.cal.list.findIndex(e => e.name === name && e.date === '2026-11-26');
  p.fire('#calGrid', 'contextmenu', atBlock(k('Evening song'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['Edit…', 'Play it now', '-', 'Skip this time (only the one that ends at 19:30)', '-', 'Show only this one'], 'one time: no “all its times”');
  await p.pick(/^Skip this time/);
  assert.deepEqual(p.asked.find(a => a[0] === 'soonSkip').slice(0, 2), ['soonSkip', { key: 's1 2026-11-26 19:30', skip: true }], 'the key is the time that was chosen, not when its songs start');
  p.ST.clock12 = true; p.api.calRender();
  p.fire('#calGrid', 'contextmenu', atBlock(k('Evening song'), '2026-11-26'));
  assert.equal(p.labels()[3], 'Play it at 7:30 PM after all');
  p.fire('#calGrid', 'contextmenu', atCol('2026-11-27', '14:10'));
  assert.deepEqual(p.labels(), ['New schedule at 2:00 PM…', 'New recording at 2:00 PM…']);
  // the one that is off, picked in “What is shown”: no skip for it
  p.api.cal.show = 's2'; p.api.calRender();
  p.fire('#calGrid', 'contextmenu', atBlock(k('Off one'), '2026-11-26'));
  assert.deepEqual(p.labels(), ['Edit…', 'Play it now', '-', 'Show everything again']);
  // the month: a day has no time
  p.api.cal.show = 'all'; p.api.calKind('month');
  p.fire('#calGrid', 'contextmenu', atCell('2026-11-30'));
  assert.deepEqual(p.labels(), ['New schedule…', 'New recording…']);
  // neither a block nor a day under the mouse (the bar of day names): the page's own menu, if any
  p.menu = null;
  p.fire('#calGrid', 'contextmenu', { target: over({}), preventDefault() { throw new Error('not ours'); } });
  assert.equal(p.menu, null);
});

test('the operator lock: the PIN before it opens, it closes when the player is locked, and the unlock is kept alive while it is open', async () => {
  const p = page({ LOCK: { on: true, token: '' }, SCHED: sched([]) });
  p.gate = false;
  p.api.openCalendar(); await p.rest();
  assert.deepEqual(p.gates, ['open']); assert.equal(p.els['#calModal'].hidden, true, 'the PIN was not given: it stays closed');
  p.gate = true;
  p.els['#schedCalBtn'].onclick(); await p.rest();
  assert.deepEqual(p.gates, ['open', 'open']); assert.equal(p.els['#calModal'].hidden, false);
  assert.equal(p.els['#schedModal'].hidden, true, 'the Scheduler’s window makes room for it');
  // the unlock: asked to stay every minute while it is open (as with Settings and the Scheduler), not when it is closed or the Pi is away
  const keep = p.timers.find(t => t.ms === 60000).f, asks = () => p.asked.filter(a => a[0] === 'lockKeep').length;
  keep(); await p.rest(); assert.equal(asks(), 1);
  assert.deepEqual(p.asked.find(a => a[0] === 'lockKeep')[2], { quiet: true, noPin: true });
  p.connected = false; keep(); await p.rest(); assert.equal(asks(), 1); p.connected = true;
  p.els['#calModal'].hidden = true; keep(); await p.rest(); assert.equal(asks(), 1);
  // locked meanwhile (the padlock, or the Pi says the unlock is over): it closes
  p.els['#calModal'].hidden = false;
  const q0 = p.q; p.q = async (name, params, opt) => { p.asked.push([name, params, opt]); return name === 'lockKeep' ? { ok: true, on: true, open: false } : { ok: true }; };
  keep(); await p.rest();
  assert.equal(p.LOCK.token, '', 'the unlock is over'); assert.ok(p.calls.includes('showLock'));
  p.q = q0;
  await p.tick();
  assert.equal(p.els['#calModal'].hidden, true);
  // no lock at all: it opens at once, and nothing is asked about the lock
  const free = page({ SCHED: sched([]) });
  free.api.openCalendar(); await free.rest();
  assert.deepEqual(free.gates, []); assert.equal(free.els['#calModal'].hidden, false);
  free.timers.find(t => t.ms === 60000).f(); await free.rest();
  assert.equal(free.asked.filter(a => a[0] === 'lockKeep').length, 0);
});

test('it follows the Pi while it is open: schedules changed anywhere are read again, a new list or queue is drawn, the line for now moves — and nothing happens while it is closed or not seen', async () => {
  let items = [{ id: 's1', name: 'Bell', songs: [song('/m/bell.mp3')], times: ['19:30'], repeat: 'daily', card: 'main', enabled: true }];
  const p = page({ answer: (name) => (name === 'schedules' ? sched(items) : name === 'recSchedList' ? { ok: true, on: true, today: '2026-11-26', items: [] } : { ok: false, error: 'unknown' }) });
  const reads = () => p.asked.filter(a => a[0] === 'schedules').length;
  // closed: the timer does nothing
  await p.tick(); assert.equal(reads(), 0); assert.equal(p.grid(), '');
  p.api.openCalendar(); await p.rest();
  assert.equal(reads(), 1); assert.deepEqual(p.api.cal.rack, [], 'a Pi without Recorders 1–3: none');
  assert.deepEqual([...new Set(p.api.cal.list.map(e => e.name))], ['Bell']);
  await p.tick(); assert.equal(reads(), 1, 'nothing changed: nothing asked');
  // a schedule saved on another page: the Pi's counter moves
  items = [...items, { id: 's2', name: 'News', songs: [song('/m/news.mp3')], times: ['21:00'], repeat: 'daily', card: 'main', enabled: true }];
  p.ST = { ...p.ST, schv: 2 };
  await p.tick();
  assert.equal(reads(), 2); assert.deepEqual([...new Set(p.api.cal.list.map(e => e.name))].sort(), ['Bell', 'News']);
  assert.equal(p.asked.filter(a => a[0] === 'rackInfo').length, 1, 'Recorders 1–3 are asked for when it opens only');
  // the queue came again with a song at a set time: drawn without asking
  p.Q = [{ id: 1, path: '/m/a.mp3', name: 'Late song', dur: 200, at: { hm: '22:00', ms: new Date(2026, 10, 26, 22, 0).getTime() } }];
  await p.tick();
  assert.equal(reads(), 2); assert.ok(p.api.cal.list.some(e => e.name === 'Late song'));
  // the line for now: every half minute
  const top = () => /class="cal-now" style="top:([\d.]+)px"/.exec(p.grid())[1];
  const was = top();
  p.now += 10 * 60000;
  while (p.api.cal.ticks % 30 !== 29) { await p.tick(); assert.equal(top(), was, 'not every second'); }
  await p.tick();
  assert.ok(Math.abs(+top() - (+was + 10 / 60 * 44)) < 1e-6, 'ten minutes later: ten minutes lower');
  // the tab not seen: nothing is drawn or asked
  p.document.visibilityState = 'hidden'; p.ST = { ...p.ST, schv: 3 };
  await p.tick(); assert.equal(reads(), 2);
  p.document.visibilityState = 'visible';
  await p.tick(); assert.equal(reads(), 3);
  // the window's size changed: drawn again (the month's room for lines)
  assert.equal(p.winOn[0], 'resize');
  p.els['#calGrid'].innerHTML = ''; p.winOn[1]();
  assert.match(p.grid(), /cal-week/);
});

test('the page’s files: the Calendar button in the Scheduler, the window the script makes, the tags, the way back from the editors — and the Pi serves them', async () => {
  // the button, between “Add recording schedule” and “History” (as on the desktop)
  assert.match(html, /<span>Add recording schedule<\/span><\/button>\n\s*<button id="schedCalBtn" title="All schedules and recordings by week or month — add and change them there"><i data-icon="calendar"><\/i><span>Calendar<\/span><\/button>\n\s*<button id="schedLogBtn"/);
  assert.equal((html.match(/id="schedCalBtn"/g) || []).length, 1);
  // its two tags: the styles after the page's own, the script after the page's own (and after the Recorders': it opens their window)
  const order = (text, ...parts) => { let at = -1; for (const x of parts) { const i = text.indexOf(x, at + 1); assert.ok(i > at, `${x} is not there, or not in its place`); at = i; } };
  order(html, '<link rel="stylesheet" href="/app.css">', '\n<link rel="stylesheet" href="/audio/calendar.css">\n', '</head>');
  order(html, '<script src="/app.js"></script>', '\n<script src="/audio/calendar.js"></script>\n');
  assert.equal(html.split('/audio/calendar.').length, 3, 'each once');
  if (html.includes('/audio/recorders.js')) order(html, '<script src="/audio/recorders.js"></script>', '<script src="/audio/calendar.js"></script>');
  // a double-click on a time of Recorders 1–3 opens their own window: by the names recorders.js has
  const rackJs = read('audio/web/recorders.js');
  assert.match(rackJs, /^function openRack\(\) \{/m); assert.match(rackJs, /^async function rackEdit\(n\) \{/m);
  assert.match(calJs, /if \(typeof openRack === 'function' && typeof rackEdit === 'function'\) \{ closeModal\(\$\('#calModal'\)\); openRack\(\); rackEdit\(e\.rack\); \}/);
  assert.doesNotMatch(html, /id="calModal"/, 'the window is made by the script: the page’s file has only the button and the tags');
  // the one line in the page's script: Save / Cancel in an editor opened from the calendar come back to it
  assert.match(grab(js, 'function showSchedList() {', 'const mainCardLabel'), /seItem = null;\n  if \(typeof calBackNow === 'function'\) calBackNow\(\);/);
  assert.equal((js.match(/calBackNow/g) || []).length, 2, 'nothing else of the calendar is in the page’s script');
  assert.doesNotMatch(js, /\bcal(Render|Load|Events|Edit|New)\b|openCalendar/);
  // the page's scripts share one global scope: no name of the calendar is one of another script's (the script would not load)
  const mine = [...calJs.matchAll(/^(?:async\s+)?function\s+([\w$]+)|^(?:const|let|var)\s+([\w$]+)/gm)].map(m => m[1] || m[2]).concat('CAL_MONTHS');
  assert.ok(mine.includes('calRender') && mine.includes('cal') && mine.length > 30);
  assert.ok(mine.every(n => /^(cal|CAL_|openCalendar$)/.test(n)), 'every name of it starts with cal');
  const others = [...html.matchAll(/<script src="\/((?:audio\/)?[\w.-]+\.js)"><\/script>/g)].map(m => m[1]).filter(f => f !== 'audio/calendar.js')
    .map(f => (f === 'app.js' ? 'audio/web/app.js' : f.startsWith('audio/') ? `audio/web/${f.slice(6)}` : `web/${f}`)).concat('web/set-order.js');
  assert.ok(others.includes('audio/web/app.js') && others.length >= 4);
  for (const f of others) {
    const src = read(f);
    for (const n of mine) assert.doesNotMatch(src, new RegExp(`^(?:async\\s+)?function\\s+${n.replace(/\$/g, '\\$')}\\b|^(?:const|let|var|class)\\s+(?:[^\\n=]+=[^\\n]*?,\\s*)?${n.replace(/\$/g, '\\$')}\\s*[=;,]`, 'm'), `${n} is also in ${f}`);
  }
  // the window: made beside the Scheduler's, with the desktop's bar
  const p = page();
  assert.equal(p.els['#schedModal'].added.length, 1);
  const [where, win] = p.els['#schedModal'].added[0];
  assert.equal(where, 'afterend');
  assert.match(win, /^<div class="modal" id="calModal" hidden>\s*<div class="dialog cal-dialog">\s*<div class="dlg-hdr"><span>Schedule calendar<\/span><button class="icon-btn" data-close title="Close">/);
  for (const part of ['<button id="calPrev" title="Earlier">‹</button><button id="calToday">Today</button><button id="calNext" title="Later">›</button>', '<b id="calTitle"></b>',
    '<span id="calOff" class="cal-off" hidden>The Scheduler is off: nothing starts</span>', '<input type="date" id="calGo" title="Go to a day" aria-label="Go to a day">',
    '<select id="calShow" title="What is shown" aria-label="What is shown"></select>', '<span class="seg se-seg" id="calKind"><button type="button" data-k="week">Week</button><button type="button" data-k="month">Month</button></span>',
    '<button id="calNew" class="primary"><i data-icon="plus"></i><span>New schedule</span></button>', '<div id="calGrid"></div>']) assert.ok(win.includes(part), part);
  assert.doesNotMatch(win + calJs, /\son[a-z]+="/, 'no handler written into the page (its Content-Security-Policy allows none)');
  // ✕ and a click beside the window close it
  p.els['#calModal'].hidden = false;
  p.fire('#calModal', 'click', { target: over({}) }); assert.equal(p.els['#calModal'].hidden, false, 'a click inside it does not');
  p.fire('#calModal', 'click', { target: over({ '[data-close]': {} }) }); assert.equal(p.els['#calModal'].hidden, true);
  p.els['#calModal'].hidden = false;
  p.fire('#calModal', 'click', { target: p.els['#calModal'] }); assert.equal(p.els['#calModal'].hidden, true);
  // the button's picture is drawn by the script (the page drew its pictures before this file came)
  assert.match(p.ICONS.calendar, /^<rect /); assert.equal(p.els['#schedCalBtn'].pic.innerHTML, '<svg data-of="calendar"></svg>');
  // it asks the Pi through the page's q() only, and keeps nothing but the view
  assert.doesNotMatch(calJs, /fetch\(|XMLHttpRequest|sessionStorage/);
  assert.deepEqual([...new Set(calJs.match(/localStorage\.\w+\([^)]*\)/g))].sort(), ['localStorage.getItem(CAL_LS)', 'localStorage.setItem(CAL_LS, cal.kind)']);
  assert.deepEqual([...new Set([...calJs.matchAll(/\bq\('(\w+)'/g)].map(m => m[1]))].sort(), ['lockKeep', 'rackInfo', 'scheduleRunNow', 'soonSkip']);
  // the colours of the desktop: amber, blue for another sound card, red for a recording, the theme's colour for a song with a set time; red for now
  assert.match(calCss, /\.cal-ev \{ --c: #f0a92b;/);
  assert.match(calCss, /\.cal-ev\.k-side \{ --c: #35a7d8; \} \.cal-ev\.k-rec \{ --c: #ff4757; \} \.cal-ev\.k-timed \{ --c: var\(--accent\); \}/);
  assert.match(calCss, /\.cal-now \{ position: absolute; left: -1px; right: 0; height: 2px; background: #ff4757; z-index: 3; pointer-events: none; \}/);
  assert.match(calCss, /\.cal-ev\.over \{ opacity: \.45; \}\n\.cal-ev\.skipped \{ text-decoration: line-through; opacity: \.55; \}\n\.cal-ev\.off \{ background: none; border: 1px dashed var\(--c\); opacity: \.6; \}/);
  assert.match(calCss, /\.cal-col \{[^}]*repeating-linear-gradient\(to bottom, var\(--track\) 0 1px, transparent 1px 44px\); \}/, 'an hour is 44 px, as the script counts');
  assert.match(calCss, /\.cal-dialog \{ width: min\(1240px, calc\(var\(--vw, 100vw\) - 24px\)\); height: calc\(var\(--vh, 100vh\) - 24px\); \}/);
  // served under /audio/ like the page itself
  const env = await makeApp({ listen: true });
  const get = (u) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.merged.port, path: u }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: t })); }).on('error', reject);
  });
  const cjs = await get('/audio/calendar.js'), ccss = await get('/audio/calendar.css'), idx = await get('/audio/');
  assert.equal(cjs.status, 200); assert.match(cjs.type, /javascript/); assert.match(cjs.text, /function calRender\(\)/);
  assert.equal(ccss.status, 200); assert.match(ccss.type, /css/);
  order(idx.text, '<script src="/audio/app.js"></script>', '<script src="/audio/calendar.js"></script>');
  order(idx.text, 'href="/audio/app.css"', 'href="/audio/calendar.css"');
  await env.app.stop();
});
