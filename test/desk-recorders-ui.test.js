// The screen for Recorders 1, 2 and 3 (the desktop player's report of 26 December 2026, part 1.6) on the Pi:
// “REC 1 2 3” in the top bar, the window with a row for each, one recorder's settings, and the two ticks in
// Settings › Recording. The Pi does the recording (server/audio/rec-rack.js); the page only draws (audio/web/recorders.js).
// Built to the contract of the requests (rackInfo, rackSave, rackUse, rackStart, rackStop, rackLevels, rackFiles) and of
// status.rack. The page's code is run here with stand-ins for the page (no browser) and a pretend Pi behind q().
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { makeApp } = require('./audio-helpers');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), pageJs = read('audio/web/recorders.js'), pageCss = read('audio/web/recorders.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const tick = () => new Promise((r) => setImmediate(r));
const until = async (cond, ms = 4000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('waited too long'); await new Promise((r) => setTimeout(r, 5)); } };
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

// the page's own small helpers, taken from app.js as they are (the recorders' code uses these by name)
const line = (name) => { const m = new RegExp(`^const ${name} = .*$`, 'm').exec(js); assert.ok(m, `app.js has no “const ${name}”`); return m[0]; };
const own = new Function(`const ICONS = {}; ${['esc', 'svg', 'icon', 'pad2', 'hmsOf', 'sizeWords', 'recSplitWords'].map(line).join('\n')}\n return { esc, svg, icon, hmsOf, sizeWords, recSplitWords };`)();

// ---- what the Pi gives (the contract) ----
const NOW = Date.UTC(2026, 11, 26, 6, 30, 0);            // the Pi's clock in these tests: 26 December 2026, 06:30
const stateOf = (n, o = {}) => ({ n, use: n === 0, name: `Recorder ${n + 1}`, on: false, starting: false, quiet: false, secs: 0, secsAt: 0, allSecs: 0, part: 1, file: '', until: 0, planned: false, state: 'Ready', bad: false, ...o });
const settingsOf = (n, o = {}) => ({ use: n === 0, name: '', input: n === 0 ? 'plughw:CARD=Mixer,DEV=0' : '', inputName: n === 0 ? 'USB Mixer' : '', format: 'mp3', kbps: 192, mono: false, gain: 100, folder: '', split: 0, silence: 60,
  enabled: false, times: [], repeat: 'daily', days: [], date: '', ...o });
const LISTS = {
  splitList: [{ value: 0, label: 'One file for the whole recording' }, { value: 15, label: 'Every 15 minutes' }, { value: 30, label: 'Every 30 minutes' }, { value: 60, label: 'Every hour, on the hour' }, { value: 120, label: 'Every 2 hours' }, { value: 240, label: 'Every 4 hours' }],
  silenceList: [{ value: 0, label: 'Never' }, { value: 30, label: 'After 30 seconds' }, { value: 60, label: 'After a minute' }, { value: 120, label: 'After 2 minutes' }, { value: 300, label: 'After 5 minutes' }] };
function infoOf(pi) {
  return { ok: true,
    units: [0, 1, 2].map((n) => ({ n, title: `Recorder ${n + 1}`, name: pi.rack[n].name, settings: pi.settings[n], state: pi.rack[n], folder: pi.settings[n].folder || '/srv/music/Recordings', free: 20 * 1073741824, perHour: 86400000,
      fileExample: `${pi.rack[n].name} 2026-12-26 07-00-00.mp3`, last: null, inputOk: true, problem: '' })),
    inputs: pi.inputs, outLabel: 'USB Audio Device', note: pi.inputs.length ? undefined : 'No USB sound card with an input is connected.',
    sourceNote: 'On the Pi a recorder records from a sound card’s input. “What this player plays” is not a source here.',
    formats: ['mp3', 'wav', 'flac'], kbpsList: [64, 96, 128, 192, 256, 320], ...LISTS, minFree: 524288000, clockWait: false, defaultFolder: '/srv/music/Recordings' };
}

// ---- the page, with stand-ins: every element by its id, the page's helpers, a pretend Pi behind q() ----
function cls() { const s = new Set(); return { toggle(c, on) { if (on === undefined ? !s.has(c) : on) s.add(c); else s.delete(c); return s.has(c); }, add: (c) => s.add(c), remove: (c) => s.delete(c), contains: (c) => s.has(c), has: (c) => s.has(c) }; }
function element(id) {
  let inner = '';
  const e = { id, hidden: false, textContent: '', value: '', checked: false, disabled: false, title: '', className: '', placeholder: '', dataset: {}, classList: cls(), on: {}, writes: 0,
    style: { props: {}, width: '', setProperty(k, v) { this.props[k] = v; } },
    get innerHTML() { return inner; }, set innerHTML(v) { inner = String(v); e.writes++; },
    addEventListener(t, f) { (e.on[t] || (e.on[t] = [])).push(f); }, scrollIntoView() {}, focus() {} };
  // (an event as the page gets it: ev.target is what was clicked — itself by default)
  e.fire = async (t, ev = {}) => { const full = { target: e, ...ev }; for (const f of e.on[t] || []) await f(full); if (t === 'click' && e.onclick) await e.onclick(full); };
  return e;
}
// something inside a row that was clicked: closest() finds the row, the button, the download button
const inRow = (n, o = {}) => ({ closest: (sel) => (sel === '.rack-row' ? { dataset: { n: String(n) } } : sel === '[data-act]' ? (o.act ? { dataset: { act: o.act } } : null) : sel === '[data-rackdl]' ? (o.dl ? { dataset: { rackdl: o.dl } } : null) : null) });
function page(o = {}) {
  const els = {}, $ = (s) => els[s] || (els[s] = element(s));
  const kids = { '#rackBtn b': [0, 1, 2].map(() => element('b')), '#rkRepeat button': ['daily', 'days', 'date'].map((r) => Object.assign(element('r'), { dataset: { r } })),
    '#rkDays button': [1, 2, 3, 4, 5, 6, 0].map((d) => Object.assign(element('d'), { dataset: { d: String(d) } })) };
  // (as the page's index.html has them)
  for (const s of ['#rackBtn', '#rackModal', '#rackEditView', '#rackUseBox', '#settingsModal']) $(s).hidden = true;
  kids['#rackBtn b'][1].hidden = kids['#rackBtn b'][2].hidden = true;
  const pi = { rack: [0, 1, 2].map((n) => stateOf(n)), settings: [0, 1, 2].map((n) => settingsOf(n)), levels: { ok: true, l: 0.5, r: 0.25, clip: false, live: true },
    inputs: [{ id: 'plughw:CARD=Mixer,DEV=0', label: 'USB Mixer', usedBy: [{ n: -1, name: 'Recorder' }, { n: 0, name: 'Recorder 1' }] }, { id: 'plughw:CARD=Mic,DEV=0', label: 'USB Microphone', usedBy: [] }], ...(o.pi || {}) };
  pi.answer = { rackInfo: () => infoOf(pi), rackLevels: () => pi.levels,
    rackStart: ({ n }) => ({ ok: true, file: `Recorder ${n + 1} 2026-12-26 06-30-00.mp3`, msg: `Recorder ${n + 1}: records — Recorder ${n + 1} 2026-12-26 06-30-00.mp3` }),
    rackStop: ({ n }) => ({ ok: true, file: 'a.mp3', secs: 75, size: 1800000, planned: false, msg: `Recorder ${n + 1}: saved — a.mp3 (1:15, 2 MB)` }),
    rackFiles: () => ({ ok: true, folder: '/srv/music/Recordings', files: [{ name: 'Recorder 1 2026-12-26 06-00-00.mp3', size: 0, at: NOW, recording: true }, { name: 'Recorder 1 2026-12-25 07-00-00.mp3', size: 86400000, at: NOW - 86400000 }] }),
    rackSave: ({ n, item }) => { pi.settings[n] = { ...pi.settings[n], ...item }; return { ok: true, unit: infoOf(pi).units[n], msg: `Recorder ${n + 1}: saved` }; },
    rackUse: ({ n, use }) => { pi.rack[n].use = use; return { ok: true, msg: `Recorder ${n + 1}: ${use ? 'on' : 'off'}` }; }, ...(o.answer || {}) };
  const env = { els, $, $$: (s) => kids[s] || [], kids, pi, ST: { rack: pi.rack, ...(o.ST || {}) }, asked: [], toasts: [], confirms: [], confirmAnswer: true, settingsOpened: [], picks: [], pickAnswer: '', anchors: [], timers: [],
    ...own, KEY: 'KEY1', connected: true, keyIsGone: false, now: NOW, srvNow: () => env.now,
    clockParts: (ms) => { const d = new Date(ms); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }; },
    q: async (name, params, opt) => { env.asked.push([name, params, opt]); const f = pi.answer[name]; await tick(); return f ? f(params || {}) : { ok: false, error: 'Unknown request' }; },
    toast: (m, bad) => env.toasts.push(bad ? [m, true] : m),
    confirmBox: async (c) => { env.confirms.push(c); return env.confirmAnswer; },
    pickFolder: async (c) => { env.picks.push(c); return env.pickAnswer; },
    openModal: (id) => { (typeof id === 'string' ? $(id) : id).hidden = false; }, closeModal: (m) => { m.hidden = true; },
    openSettings: (sec) => { env.settingsOpened.push(sec); $('#settingsModal').hidden = false; },
    document: { hidden: false, createElement: () => { const a = { click() { env.anchors.push({ href: a.href, download: a.download }); }, remove() {} }; return a; }, body: { appendChild() {} } },
    // the page's waits are run by the test: rest() lets everything that waits go on once
    setTimeout: (f, ms) => { env.timers.push({ f, ms }); return env.timers.length; } };
  env.rest = async () => { await settle(); const t = env.timers.splice(0); for (const x of t) x.f(); await settle(); };
  env.names = (from = 0) => env.asked.slice(from).map((a) => a[0]);
  // a new state from the Pi, as the page's onState gives it to rackShow()
  env.state = async (change) => { if (change) change(pi.rack); env.ST.rack = pi.rack; env.rackShow(); await settle(); };
  Object.assign(env, new Function('env', `with (env) { ${pageJs}\n return { rackShow, rackBtnParts, rackSpanWords, rackRowHtml, rackFilesHtml, rackInputOptions, rackFileWords, rackTimesHtml, rackPollOnce, rackSecs, rackEdit, openRack, vars: () => ({ RACK, rk, rackFilesOpen, rackBusy, rackPolling }) }; }`)(env));
  // the window is closed (its X): the page's waiting round ends
  env.close = async () => { $('#rackModal').hidden = true; await env.rest(); await env.rest(); };
  return env;
}
const list = (p) => p.$('#rackList').innerHTML;
const rows = (p) => (list(p).match(/<div class="rack-row[^>]*data-n="\d"/g) || []).map((r) => +/data-n="(\d)"/.exec(r)[1]);

// ---------------- “REC 1 2 3” in the top bar ----------------
test('REC 1 2 3: only Recorder 1 at first; red = it records, orange = something is wrong; the Pi is asked nothing for it', async () => {
  const p = page();
  const b = p.$('#rackBtn'), marks = p.kids['#rackBtn b'];
  assert.equal(b.hidden, false);
  assert.deepEqual(marks.map((m) => m.hidden), [false, true, true], 'only 1 at first');
  assert.deepEqual(marks.map((m) => m.className), ['', '', '']);
  assert.equal(b.classList.has('any'), false);
  assert.equal(b.title, 'Recorder 1 — with its own sound card, format, folder and times\n1 · Recorder 1: Ready');
  // Recorder 2 is turned on; 1 records, 2 can't
  await p.state((r) => { r[1].use = true; r[1].name = 'Hall'; Object.assign(r[0], { on: true, state: 'Records until 08:00' }); Object.assign(r[1], { state: 'No sound input chosen', bad: true }); });
  assert.deepEqual(marks.map((m) => m.hidden), [false, false, true]);
  assert.deepEqual(marks.map((m) => m.className), ['on', 'bad', '']);
  assert.equal(b.classList.has('any'), true);
  assert.equal(b.title, 'Recorders 1, 2 — each with its own sound card, format, folder and times\n1 · Recorder 1: Records until 08:00\n2 · Hall: No sound input chosen');
  // it records, but no sound comes in: orange (in the stylesheet “bad” comes after “on”)
  await p.state((r) => { Object.assign(r[0], { quiet: true, bad: true, state: 'Records, but no sound comes in' }); });
  assert.equal(marks[0].className, 'on bad');
  assert.ok(pageCss.indexOf('.rack-btn b.on { background: #d32f2f;') > 0 && pageCss.indexOf('.rack-btn b.bad { background: #f5a623;') > pageCss.indexOf('.rack-btn b.on {'), 'red, then orange over it');
  // all is well again
  await p.state((r) => { r[0] = stateOf(0); r[1] = stateOf(1, { use: true }); });
  assert.deepEqual(marks.map((m) => m.className), ['', '', '']); assert.equal(b.classList.has('any'), false);
  assert.deepEqual(p.asked, [], 'the top bar is drawn from the Pi\'s state alone');
  // the same state again: nothing is written to the page
  const title = b.title; b.title = 'x'; await p.state();
  assert.equal(b.title, 'x'); b.title = title;
  // the pure part
  assert.deepEqual(p.rackBtnParts([]), { hidden: true, marks: [{ hidden: true, cls: '' }, { hidden: true, cls: '' }, { hidden: true, cls: '' }], any: false, title: 'Recorder 1 — with its own sound card, format, folder and times\n' });
});

test('a Pi that has no Recorders 1–3 (an older one): no button, no row in Settings, nothing asked', async () => {
  const p = page({ ST: { rack: undefined } });
  assert.equal(p.$('#rackBtn').hidden, true);
  assert.equal(p.$('#rackUseBox').hidden, true);
  await p.rest();
  assert.deepEqual(p.asked, []); assert.deepEqual(p.timers, []);
  // …and with them: the row in Settings is there
  const p2 = page();
  assert.equal(p2.$('#rackUseBox').hidden, false);
});

// ---------------- the window ----------------
test('the window: a row for each recorder that is in use — name, the Pi\'s words, input and format; “More recorders…” goes to Settings', async () => {
  const p = page();
  await p.$('#rackBtn').fire('click');
  assert.equal(p.$('#rackModal').hidden, false);
  assert.equal(p.$('#rackListView').hidden, false); assert.equal(p.$('#rackEditView').hidden, true);
  assert.equal(p.$('#rackTitle').textContent, 'Recorders');
  // at once, from the Pi's state: the row with its name, words and button; the input and format come with the Pi's answer
  assert.match(list(p), /<div class="rack-name">Recorder 1<\/div><div class="sub rack-state" title="Ready">Ready<\/div><div class="sub rack-fmt" title=""><\/div>/);
  await settle();
  assert.deepEqual(p.asked[0], ['rackInfo', {}, true], 'everything for the window, asked quietly');
  assert.deepEqual(rows(p), [0], 'only Recorder 1 at first');
  assert.match(list(p), /<span class="rack-no">1<\/span>/);
  assert.match(list(p), /<div class="rack-name">Recorder 1<\/div><div class="sub rack-state" title="Ready">Ready<\/div><div class="sub rack-fmt" title="USB Mixer\nMP3 192\n\/srv\/music\/Recordings — 20\.0 GB free">USB Mixer · MP3 192<\/div>/);
  assert.match(list(p), /<button data-act="rec" class="rack-go" title="Start this recorder now">.*<span>Record<\/span><\/button>/);
  assert.match(list(p), /<span class="rack-clock" id="rackClock0">00:00:00<\/span>/);
  assert.equal(p.$('#rackMore').hidden, false, 'Recorder 2 and 3 are not in use yet');
  // Recorder 3 is turned on (in Settings, or from another page): its row comes; its words are the Pi's
  p.pi.settings[2] = settingsOf(2, { use: true, name: 'Hall', input: 'plughw:CARD=Gone,DEV=0', inputName: 'Hall mixer', format: 'wav', mono: true, split: 60 });
  await p.state((r) => { r[2] = stateOf(2, { use: true, name: 'Hall', state: 'Next: tomorrow 07:00–08:00' }); });
  await p.rest();                                           // (the state is different: the Pi is asked for the rest again)
  assert.deepEqual(rows(p), [0, 2]);
  assert.match(list(p), /<div class="rack-name">Hall<\/div><div class="sub rack-state" title="Next: tomorrow 07:00–08:00">Next: tomorrow 07:00–08:00<\/div><div class="sub rack-fmt"[^>]*>Hall mixer — not connected · WAV mono · a new file every hour<\/div>/);
  // something is wrong: the words are marked
  await p.state((r) => { Object.assign(r[2], { state: 'Waits for the Pi’s clock to be set', bad: true }); });
  assert.match(list(p), /<div class="sub rack-state bad" title="Waits for the Pi’s clock to be set">/);
  // all three in use: nothing more to turn on
  await p.state((r) => { r[1].use = true; });
  assert.deepEqual(rows(p), [0, 1, 2]); assert.equal(p.$('#rackMore').hidden, true);
  await p.state((r) => { r[1].use = false; });
  // “More recorders…”: Settings › Recording
  await p.$('#rackMore').fire('click');
  assert.deepEqual(p.settingsOpened, ['Recording']); assert.equal(p.$('#rackModal').hidden, true);
  await p.close();
  // the button again: open, and closed
  await p.$('#rackBtn').fire('click'); assert.equal(p.$('#rackModal').hidden, false);
  await p.$('#rackBtn').fire('click'); assert.equal(p.$('#rackModal').hidden, true);
  await p.close();
});

test('the rows are written again only when something in them is different; closed, the window asks the Pi nothing', async () => {
  const p = page();
  await p.openRack(); await settle();
  const writes = p.$('#rackList').writes;
  for (let i = 0; i < 5; i++) await p.state();
  assert.equal(p.$('#rackList').writes, writes, 'the same state: not written again');
  await p.state((r) => { r[0].state = 'Next 07:00–08:00'; });
  assert.equal(p.$('#rackList').writes, writes + 1);
  await p.close();
  assert.equal(p.vars().rackPolling, false);
  const n = p.asked.length;
  await p.state((r) => { Object.assign(r[0], { on: true, file: 'x.mp3', state: 'Records until you press Stop' }); });
  await p.rest(); await p.rest();
  assert.equal(p.asked.length, n, 'closed: no info, no levels');
  assert.deepEqual(p.timers, []);
});

test('Record and Stop: the Pi does it; Stop asks first, with the desktop\'s words', async () => {
  const p = page();
  await p.openRack(); await settle();
  let n = p.asked.length;
  // Record
  const go = p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });
  assert.match(list(p), /<button data-act="rec" class="rack-go" title="Start this recorder now" disabled>/, 'while it is on its way (the Pi has not answered yet)');
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });         // (a second click meanwhile)
  await go;
  assert.deepEqual(p.asked.slice(n).filter((a) => a[0] === 'rackStart'), [['rackStart', { n: 0 }, undefined]], 'once — and not quietly: what the Pi says is shown');
  assert.doesNotMatch(list(p), /disabled/);
  // the Pi's state: it records
  await p.state((r) => { Object.assign(r[0], { on: true, file: '/srv/music/Recordings/Recorder 1 2026-12-26 06-30-00.mp3', secs: 60, allSecs: 60, secsAt: NOW, state: 'Records until you press Stop' }); });
  assert.match(list(p), /<div class="rack-row on" data-n="0">/);
  assert.match(list(p), /<button data-act="rec" title="Stop this recorder and save its file">.*<span>Stop<\/span><\/button>/);
  // Stop: asked first; “No” sends nothing
  p.now = NOW + 15000; p.confirmAnswer = false; n = p.asked.length;
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });
  assert.deepEqual(p.confirms[0], { message: 'Stop “Recorder 1” and save its recording?', detail: 'Recorder 1 2026-12-26 06-30-00.mp3 — 00:01:15 recorded.', ok: 'Stop and save' });
  assert.equal(p.names(n).includes('rackStop'), false);
  // one that its times started, in its third file
  await p.state((r) => { Object.assign(r[0], { planned: true, part: 3, secs: 60, allSecs: 7260, state: 'Records until 08:00' }); });
  p.confirmAnswer = true;
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });
  assert.equal(p.confirms[1].detail, 'Recorder 1 2026-12-26 06-30-00.mp3 (file 3) — 02:01:15 recorded. It was started by its times: it does not start again for this one.');
  assert.deepEqual(p.asked.filter((a) => a[0] === 'rackStop'), [['rackStop', { n: 0 }, undefined]]);
  // it ended by itself while the question was open: nothing is sent
  p.confirmBox = async (c) => { p.confirms.push(c); p.pi.rack[0].on = false; return true; };
  p.pi.rack[0].on = true; n = p.asked.length;
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });
  assert.equal(p.names(n).includes('rackStop'), false);
  await p.close();
});

test('the time of a row: the whole recording, counted on by the Pi\'s clock between two states', async () => {
  const p = page();
  assert.equal(p.rackSecs(stateOf(0)), 0);
  assert.equal(p.rackSecs(stateOf(0, { on: true, secs: 10, allSecs: 10, secsAt: NOW - 5000 })), 15);
  assert.equal(p.rackSecs(stateOf(0, { on: true, secs: 10, allSecs: 3610, secsAt: NOW - 5000 })), 3615, 'over all its files');
  assert.equal(p.rackSecs(stateOf(0, { on: true, secs: 10, allSecs: 0, secsAt: 0 })), 10, 'a state without the moment: as it is');
  await p.openRack(); await settle();
  await p.state((r) => { Object.assign(r[0], { on: true, file: 'b.mp3', part: 2, secs: 10, allSecs: 3610, secsAt: NOW, state: 'Records until 08:00' }); });
  assert.match(list(p), /<span class="rack-clock" id="rackClock0" title="File 2: b\.mp3">01:00:10<\/span>/);
  // a round of the window's own clock, three seconds on: the time moves, the rows are not written again
  const writes = p.$('#rackList').writes;
  p.now = NOW + 3000; await p.rackPollOnce();
  assert.equal(p.$('#rackClock0').textContent, '01:00:13');
  assert.equal(p.$('#rackList').writes, writes);
  await p.close();
});

test('the meters: asked only for a row that records, while the window is open and looked at; −60 … 0 dB', async () => {
  const p = page();
  await p.openRack(); await settle();
  const levels = () => p.asked.filter((a) => a[0] === 'rackLevels');
  await p.rest(); await p.rest();
  assert.deepEqual(levels(), [], 'nothing records: nothing is asked');
  await p.state((r) => { r[1].use = true; Object.assign(r[0], { on: true, file: 'a.mp3', state: 'Records until you press Stop' }); });
  await p.rackPollOnce();
  assert.deepEqual(levels(), [['rackLevels', { n: 0 }, true]], 'the one that records; not Recorder 2');
  // 0.5 is −6 dB: nine tenths of the bar (yellow); the louder side counts
  assert.equal(p.$('#rackLv0').style.width, '90.0%'); assert.equal(p.$('#rackLv0').className, 'hot');
  p.pi.levels = { ok: true, l: 0.01, r: 1, clip: true, live: true };
  await p.rackPollOnce();
  assert.equal(p.$('#rackLv0').style.width, '100.0%'); assert.equal(p.$('#rackLv0').className, 'clip');
  // quiet: it comes down slowly
  p.pi.levels = { ok: true, l: 0, r: 0, clip: false, live: true };
  await p.rackPollOnce();
  assert.equal(p.$('#rackLv0').style.width, '88.0%'); assert.equal(p.$('#rackLv0').className, 'hot');
  // the page in the background, the Pi away: not asked
  const n = levels().length;
  p.document.hidden = true; await p.rackPollOnce();
  p.document.hidden = false; p.connected = false; await p.rackPollOnce();
  assert.equal(levels().length, n);
  // the window's own round: five times a second, and it ends when the window is closed
  p.connected = true;
  assert.deepEqual(p.timers.filter((t) => t.ms !== 300).map((t) => t.ms), [200], 'one round waits (the 300 ms: the look at the Pi after a recorder started)');
  await p.close();
  assert.equal(p.vars().rackPolling, false);
  assert.match(pageJs, /while \(!\$\('#rackModal'\)\.hidden && !keyIsGone\) \{ await rackPollOnce\(\); await new Promise\(res => setTimeout\(res, 200\)\); \}/);
  assert.doesNotMatch(pageJs, /setInterval/, 'no timer that runs with the window closed');
});

test('its last recordings: the folder button shows them under the row, each with Download — the one being written without', async () => {
  const p = page();
  await p.openRack(); await settle();
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) }); await settle();
  assert.deepEqual(p.asked[p.asked.length - 1], ['rackFiles', { n: 0 }, true]);
  assert.match(list(p), /<div class="rack-files"><div class="sub">\/srv\/music\/Recordings<\/div>/);
  assert.match(list(p), /<span class="n" title="Recorder 1 2026-12-26 06-00-00\.mp3">Recorder 1 2026-12-26 06-00-00\.mp3<\/span><span class="sub">recording now<\/span><\/div>/, 'no Download for the file being written');
  assert.match(list(p), /<span class="sub">82 MB<\/span><button data-rackdl="Recorder 1 2026-12-25 07-00-00\.mp3" title="Copy the recording to this computer">.*<span>Download<\/span><\/button>/);
  // Download: the Pi's address for a recorder's file, with the page's key
  await p.$('#rackList').fire('click', { target: inRow(0, { dl: 'Recorder 1 2026-12-25 07-00-00.mp3' }) });
  assert.deepEqual(p.anchors, [{ href: '/api/recording?name=Recorder%201%202026-12-25%2007-00-00.mp3&rack=0&k=KEY1', download: 'Recorder 1 2026-12-25 07-00-00.mp3' }]);
  // the button again: put away
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) });
  assert.doesNotMatch(list(p), /rack-files/);
  // none yet; the Pi can't read the folder
  assert.match(p.rackFilesHtml({ n: 0, folder: '/srv/music/Recordings', files: [] }), /<div class="sub">No recordings in this folder yet\.<\/div>/);
  p.pi.answer.rackFiles = () => ({ ok: false, error: 'Can’t use the folder “/mnt/x”' });
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) }); await settle();
  assert.match(list(p), /<div class="sub">Can’t use the folder “\/mnt\/x”<\/div>/);
  // the Pi is away
  p.pi.answer.rackFiles = () => ({ ok: false, error: 'offline' });
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) }); await settle();      // (put away)
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) }); await settle();
  assert.match(list(p), /<div class="sub">Not connected to the Pi — try again in a moment<\/div>/);
  await p.close();
});

// ---------------- one recorder's settings ----------------
test('its settings: the gear opens the editor, filled with what the Pi has', async () => {
  const p = page();
  p.pi.settings[1] = settingsOf(1, { use: true, name: 'Hall', input: 'plughw:CARD=Mic,DEV=0', inputName: 'USB Microphone', format: 'wav', kbps: 128, mono: true, gain: 150, folder: '/mnt/usb/Hall', split: 60, silence: 120,
    enabled: true, times: [{ t: '07:00', until: '08:30' }, { t: '18:00', until: '' }], repeat: 'days', days: [0, 6], date: '' });
  p.pi.rack[1] = stateOf(1, { use: true, name: 'Hall' }); p.pi.inputs[1].usedBy = [{ n: 1, name: 'Hall' }];
  await p.openRack(); await settle();
  await p.$('#rackList').fire('click', { target: inRow(1, { act: 'set' }) });
  assert.equal(p.$('#rackListView').hidden, true); assert.equal(p.$('#rackEditView').hidden, false);
  assert.equal(p.$('#rackTitle').textContent, 'Recorder 2');
  assert.equal(p.$('#rkName').value, 'Hall'); assert.equal(p.$('#rkName').placeholder, 'Recorder 2');
  assert.equal(p.$('#rkFormat').value, 'wav'); assert.equal(p.$('#rkKbps').value, '128'); assert.equal(p.$('#rkMono').checked, true);
  assert.equal(p.$('#rkGain').value, '150'); assert.equal(p.$('#rkGainNum').textContent, '150%'); assert.equal(p.$('#rkGain').style.props['--p'], '75%');
  assert.equal(p.$('#rkSplit').value, '60'); assert.equal(p.$('#rkSilence').value, '120');
  assert.match(p.$('#rkSplit').innerHTML, /<option value="60">Every hour, on the hour<\/option>/, 'the Pi\'s own lists');
  assert.match(p.$('#rkSilence').innerHTML, /<option value="60">After a minute<\/option>/);
  assert.equal(p.$('#rkKbpsRow').hidden, true, 'the quality is for MP3 only');
  assert.equal(p.$('#rkFolder').textContent, '/mnt/usb/Hall');
  assert.equal(p.$('#rkFile').textContent, 'Hall 2026-12-26 07-00-00.wav — one hour is about 82 MB · 20.0 GB free in its folder', 'the Pi\'s own number for what is saved');
  // the inputs: its own is chosen; another recorder's choice is said
  assert.equal(p.$('#rkSource').value, 'plughw:CARD=Mic,DEV=0');
  assert.equal(p.$('#rkSource').innerHTML, '<option value="plughw:CARD=Mixer,DEV=0">USB Mixer — the Recorder and “Recorder 1” record from it too</option><option value="plughw:CARD=Mic,DEV=0">USB Microphone</option>');
  assert.equal(p.$('#rkSourceNote').textContent, 'On the Pi a recorder records from a sound card’s input. “What this player plays” is not a source here. The player plays on “USB Audio Device” — that card is never recorded from.');
  // its times
  assert.equal(p.$('#rkOn').checked, true); assert.equal(p.$('#rkWhen').hidden, false);
  assert.match(p.$('#rkTimes').innerHTML, /<div class="rk-time" data-i="0"><label>from <input type="time" step="60" data-k="t" value="07:00"><\/label><label>to <input type="time" step="60" data-k="until" value="08:30" title="Empty: it records until you press Stop"><\/label><span class="sub" id="rkSpan0">1 h 30 min<\/span>/);
  assert.match(p.$('#rkTimes').innerHTML, /id="rkSpan1">until you press Stop<\/span>/);
  assert.deepEqual(p.kids['#rkRepeat button'].map((b) => b.classList.has('on')), [false, true, false]);
  assert.equal(p.$('#rkDays').hidden, false); assert.equal(p.$('#rkDateRow').hidden, true);
  assert.deepEqual(p.kids['#rkDays button'].filter((b) => b.classList.has('on')).map((b) => b.dataset.d), ['6', '0']);
  assert.equal(p.$('#rkRunning').hidden, true); assert.equal(p.$('#rkProblem').hidden, true);
  // while it records: said at the top (the Pi's next state brings it)
  await p.state((r) => { Object.assign(r[1], { on: true, file: 'h.wav', state: 'Records until 08:30' }); });
  assert.equal(p.$('#rkRunning').hidden, false);
  // Cancel: the rows again, nothing sent
  await p.$('#rkCancel').fire('click');
  assert.equal(p.$('#rackListView').hidden, false); assert.equal(p.vars().rk, null);
  assert.equal(p.names().includes('rackSave'), false);
  await p.close();
  // the editor's own words, as on the desktop
  for (const w of ['It is recording now. The name, input, format and folder count from its next recording; the volume and the end of its time at once.', '<h4>Record from</h4>', '>Refresh</button>', '<span>Volume</span>',
    '<h4>File</h4>', 'MP3 — small', 'WAV — nothing lost', 'FLAC — nothing lost, smaller', '> Mono</label>', 'New file <select', '<div>Saved in</div>', '>Choose…</button>', '<h4>Times</h4>', 'Record by itself at these times',
    'Add a time', '>Every day<', '>Chosen days<', '>One date<', 'Warn when no sound comes in <select', '>Cancel</button>', '>Save</button>']) assert.ok(p.$('#rackEditView').innerHTML.includes(w), w);
});

test('the editor: the inputs to choose from, and the meter of the one chosen', async () => {
  const p = page();
  const unit = { n: 1, name: 'Hall', title: 'Recorder 2' }, inputs = [{ id: 'a', label: 'USB Mixer', usedBy: [{ n: 1, name: 'Hall' }, { n: 2, name: 'Recorder 3' }] }, { id: 'b', label: 'Mic <1>', usedBy: [] }];
  assert.equal(p.rackInputOptions(inputs, { input: 'a' }, unit), '<option value="a">USB Mixer — “Recorder 3” records from it too</option><option value="b">Mic &lt;1&gt;</option>', 'itself is left out');
  assert.match(p.rackInputOptions([{ id: 'a', label: 'Mixer', usedBy: [{ n: -1, name: 'Recorder' }, { n: 0, name: 'One' }, { n: 2, name: 'Three' }] }], { input: 'a' }, unit), />Mixer — the Recorder, “One” and “Three” record from it too</);
  assert.match(p.rackInputOptions(inputs, { input: '' }, unit), /^<option value="">Choose a sound input…<\/option>/);
  assert.equal(p.rackInputOptions([], { input: '' }, unit), '<option value="">No sound input found</option>');
  assert.match(p.rackInputOptions(inputs, { input: 'gone', inputName: 'Old mixer' }, unit), /^<option value="gone">Old mixer — not connected<\/option>/, 'one that is unplugged stays in the list');
  // Recorder 2 has no input yet: the meter asks nothing and says what to do
  await p.state((r) => { r[1].use = true; });
  await p.rackEdit(1); await settle();
  const levels = () => p.asked.filter((a) => a[0] === 'rackLevels');
  await p.rackPollOnce();
  assert.deepEqual(levels(), []);
  assert.equal(p.$('#rkSourceState').textContent, 'Choose the sound input it records from'); assert.equal(p.$('#rkSourceState').classList.has('bad'), true);
  // one is chosen (not saved yet), the volume moved: the Pi listens to that input with that volume
  p.$('#rkSource').value = 'plughw:CARD=Mic,DEV=0'; await p.$('#rkSource').fire('change');
  p.$('#rkGain').value = '140'; await p.$('#rkGain').fire('input');
  assert.equal(p.$('#rkGainNum').textContent, '140%');
  await p.rackPollOnce();
  assert.deepEqual(levels(), [['rackLevels', { n: 1, input: 'plughw:CARD=Mic,DEV=0', gain: 140 }, true]]);
  assert.equal(p.$('#rkLevel').style.width, '90.0%');
  assert.equal(p.$('#rkSourceState').textContent, 'The bar moves when sound comes in'); assert.equal(p.$('#rkSourceState').classList.has('bad'), false);
  assert.equal(p.vars().rk.c.inputName, 'USB Microphone');
  // double-click: back to 100 %
  await p.$('#rkGain').fire('dblclick'); assert.equal(p.$('#rkGain').value, '100'); assert.equal(p.vars().rk.c.gain, 100);
  // the Pi can't listen to it
  p.pi.levels = { ok: true, l: 0, r: 0, clip: false, live: false, error: '“Recorder 1” is recording from “USB Microphone” — one sound input goes to one recorder at a time' };
  await p.rackPollOnce();
  assert.equal(p.$('#rkSourceState').textContent, '“Recorder 1” is recording from “USB Microphone” — one sound input goes to one recorder at a time'); assert.equal(p.$('#rkSourceState').classList.has('bad'), true);
  // the Pi is away for a moment: no words of its own here (the page says that elsewhere), and not “offline”
  p.pi.answer.rackLevels = () => ({ ok: false, error: 'offline' });
  await p.rackPollOnce();
  assert.equal(p.$('#rkSourceState').textContent, ''); assert.equal(p.$('#rkSourceState').classList.has('bad'), false);
  // no sound card with an input: the Pi's note, and Refresh asks again
  p.pi.inputs = []; const n = p.asked.length;
  await p.$('#rkRefresh').fire('click');
  assert.deepEqual(p.names(n), ['rackInfo']);
  assert.equal(p.$('#rkSourceNote').textContent, 'No USB sound card with an input is connected. Then press Refresh.'); assert.equal(p.$('#rkSourceNote').classList.has('warn'), true);
  assert.match(p.$('#rkSource').innerHTML, /^<option value="plughw:CARD=Mic,DEV=0">USB Microphone — not connected<\/option>$/, 'what was chosen is not lost by a look');
  await p.close();
});

test('the editor: the file\'s name and size follow what is chosen; the folder is chosen on the Pi', async () => {
  const p = page();
  await p.rackEdit(0); await settle();
  assert.equal(p.$('#rkFile').textContent, 'Recorder 1 2026-12-26 07-00-00.mp3 — one hour is about 82 MB · 20.0 GB free in its folder');
  assert.equal(p.$('#rkFolder').textContent, '/srv/music/Recordings', 'none of its own: the Recorder\'s folder');
  p.$('#rkName').value = 'Morning talk'; await p.$('#rkName').fire('input');
  assert.match(p.$('#rkFile').textContent, /^Morning talk 2026-12-26 07-00-00\.mp3 — /);
  p.$('#rkKbps').value = '64'; await p.$('#rkKbps').fire('change');
  assert.match(p.$('#rkFile').textContent, /\.mp3 — one hour is about 27 MB/);
  p.$('#rkFormat').value = 'wav'; await p.$('#rkFormat').fire('change');
  assert.match(p.$('#rkFile').textContent, /\.wav — one hour is about 659 MB/); assert.equal(p.$('#rkKbpsRow').hidden, true);
  p.$('#rkMono').checked = true; await p.$('#rkMono').fire('change');
  assert.match(p.$('#rkFile').textContent, /\.wav — one hour is about 330 MB/);
  p.$('#rkFormat').value = 'flac'; await p.$('#rkFormat').fire('change');
  assert.match(p.$('#rkFile').textContent, /\.flac — one hour is about 198 MB/);
  // too little room on its drive
  const unit = { n: 0, settings: settingsOf(0), fileExample: 'Recorder 1 2026-12-26 07-00-00.mp3', perHour: 86400000, free: 300 * 1048576 };
  assert.equal(p.rackFileWords(unit, settingsOf(0), ''), 'Recorder 1 2026-12-26 07-00-00.mp3 — one hour is about 82 MB · 300 MB free in its folder — too little: it would not start');
  assert.equal(p.rackFileWords({ n: 2, settings: {} }, settingsOf(2), ' '), 'Recorder 3 YYYY-MM-DD HH-MM-SS.mp3 — one hour is about 82 MB');
  // Choose…: the Pi's folders; cancelled: as it was
  p.pickAnswer = null; await p.$('#rkChoose').fire('click');
  assert.deepEqual(p.picks[0], { title: 'Recorder 1: the folder for its recordings', ok: 'Save recordings here', note: 'In the music folder the recordings show in the library too.', start: '/srv/music/Recordings' });
  assert.equal(p.vars().rk.c.folder, '');
  p.pickAnswer = { path: '/mnt/usb/Talks' }; await p.$('#rkChoose').fire('click');
  assert.equal(p.vars().rk.c.folder, '/mnt/usb/Talks'); assert.equal(p.$('#rkFolder').textContent, '/mnt/usb/Talks');
  assert.doesNotMatch(p.$('#rkFile').textContent, /free in its folder/, 'another folder: its room is not known yet');
  await p.close();
});

test('the editor: its times — rows from … to …, how long each is, every day / chosen days / one date', async () => {
  const p = page();
  // how long a row records
  assert.equal(p.rackSpanWords({ t: '07:00', until: '08:00' }), '1 h');
  assert.equal(p.rackSpanWords({ t: '07:00', until: '08:30' }), '1 h 30 min');
  assert.equal(p.rackSpanWords({ t: '07:15', until: '07:45' }), '30 min');
  assert.equal(p.rackSpanWords({ t: '07:00', until: '' }), 'until you press Stop');
  assert.equal(p.rackSpanWords({ t: '07:00', until: '07:00' }), 'until you press Stop');
  assert.equal(p.rackSpanWords({ t: '23:00', until: '01:00' }), '2 h, until the next day');
  assert.equal(p.rackSpanWords({ t: '', until: '08:00' }), ''); assert.equal(p.rackSpanWords({ t: '7:00', until: '' }), '');
  await p.rackEdit(0); await settle();
  assert.equal(p.$('#rkWhen').hidden, true);
  // the tick: the first row is the next full hour by the Pi's clock (06:30 → 07:00–08:00)
  p.$('#rkOn').checked = true; await p.$('#rkOn').fire('change');
  assert.equal(p.$('#rkWhen').hidden, false);
  assert.deepEqual(p.vars().rk.c.times, [{ t: '07:00', until: '08:00' }]);
  // Add a time: an hour that begins where the last one ends
  await p.$('#rkAdd').fire('click');
  assert.deepEqual(p.vars().rk.c.times, [{ t: '07:00', until: '08:00' }, { t: '08:00', until: '09:00' }]);
  assert.match(p.$('#rkTimes').innerHTML, /data-i="1"><label>from <input type="time" step="60" data-k="t" value="08:00">/);
  // a time is typed: its length follows, a problem said before is put away
  p.$('#rkProblem').hidden = false;
  await p.$('#rkTimes').fire('input', { target: { value: '10:30', dataset: { k: 'until' }, closest: () => ({ dataset: { i: '1' } }) } });
  assert.equal(p.vars().rk.c.times[1].until, '10:30'); assert.equal(p.$('#rkSpan1').textContent, '2 h 30 min'); assert.equal(p.$('#rkProblem').hidden, true);
  // a row is taken out
  await p.$('#rkTimes').fire('click', { target: { closest: (s) => (s === '[data-act="del"]' ? {} : { dataset: { i: '0' } }) } });
  assert.deepEqual(p.vars().rk.c.times, [{ t: '08:00', until: '10:30' }]);
  // chosen days: Monday to Friday at first; a day is switched
  await p.$('#rkRepeat').fire('click', { target: { closest: () => ({ dataset: { r: 'days' } }) } });
  assert.deepEqual(p.vars().rk.c.days, [1, 2, 3, 4, 5]); assert.equal(p.$('#rkDays').hidden, false);
  await p.$('#rkDays').fire('click', { target: { closest: () => ({ dataset: { d: '0' } }) } });
  await p.$('#rkDays').fire('click', { target: { closest: () => ({ dataset: { d: '3' } }) } });
  assert.deepEqual(p.vars().rk.c.days, [0, 1, 2, 4, 5]);
  // one date: today by the Pi's clock at first
  await p.$('#rkRepeat').fire('click', { target: { closest: () => ({ dataset: { r: 'date' } }) } });
  assert.equal(p.vars().rk.c.date, '2026-12-26'); assert.equal(p.$('#rkDate').value, '2026-12-26');
  assert.equal(p.$('#rkDateRow').hidden, false); assert.equal(p.$('#rkDays').hidden, true);
  p.$('#rkDate').value = '2027-01-01'; await p.$('#rkDate').fire('change');
  assert.equal(p.vars().rk.c.date, '2027-01-01');
  assert.match(p.$('#rackEditView').innerHTML, /These times use the Pi’s clock\. They do not follow “Scheduler on”\./);
  await p.close();
});

test('Save: everything but “use” goes to the Pi; what the Pi finds wrong is said in the editor, and nothing typed is lost', async () => {
  const p = page();
  await p.rackEdit(0); await settle();
  p.$('#rkName').value = 'Morning talk'; await p.$('#rkName').fire('input');
  p.$('#rkOn').checked = true; await p.$('#rkOn').fire('change');
  p.$('#rkSplit').value = '60'; await p.$('#rkSplit').fire('change');
  p.$('#rkSilence').value = '0'; await p.$('#rkSilence').fire('change');
  // the Pi says no
  p.pi.answer.rackSave = () => ({ ok: false, error: '07:00–08:30 runs into 08:00. One recorder makes one recording at a time: use another recorder for one of them.' });
  await p.$('#rkSave').fire('click');
  const sent = p.asked.filter((a) => a[0] === 'rackSave');
  assert.deepEqual(sent, [['rackSave', { n: 0, item: { name: 'Morning talk', input: 'plughw:CARD=Mixer,DEV=0', inputName: 'USB Mixer', format: 'mp3', kbps: 192, mono: false, gain: 100, folder: '', split: 60, silence: 0,
    enabled: true, times: [{ t: '07:00', until: '08:00' }], repeat: 'daily', days: [], date: '' } }, true]], 'quietly: its words go into the editor, not into a toast');
  assert.equal('use' in sent[0][1].item, false, 'on or off is Settings › Recording\'s');
  assert.equal(p.$('#rkProblem').textContent, '07:00–08:30 runs into 08:00. One recorder makes one recording at a time: use another recorder for one of them.'); assert.equal(p.$('#rkProblem').hidden, false);
  assert.equal(p.$('#rackEditView').hidden, false); assert.equal(p.vars().rk.c.split, 60); assert.equal(p.$('#rkSave').disabled, false);
  assert.deepEqual(p.toasts, []);
  // the operator lock: the PIN was not typed — nothing is said, the editor stays
  p.pi.answer.rackSave = () => ({ ok: false, locked: true, cancelled: true, error: 'Locked — enter the PIN' });
  await p.$('#rkSave').fire('click');
  assert.equal(p.$('#rkProblem').hidden, true); assert.equal(p.$('#rackEditView').hidden, false);
  // the Pi is away
  p.pi.answer.rackSave = () => ({ ok: false, error: 'offline' });
  await p.$('#rkSave').fire('click');
  assert.equal(p.$('#rkProblem').textContent, 'Not connected to the Pi — try again in a moment');
  // saved: the Pi's words, back to the rows, which show what was saved; the rest is asked for again
  p.pi.answer.rackSave = ({ n, item }) => { p.pi.settings[n] = { ...p.pi.settings[n], ...item }; p.pi.rack[n].name = item.name; return { ok: true, unit: infoOf(p.pi).units[n], msg: 'Recorder 1: saved', note: '“Recorder 2” records from this input too: one input goes to one recorder at a time.' }; };
  const n = p.asked.length;
  await p.$('#rkSave').fire('click'); await settle();
  assert.deepEqual(p.toasts, ['Recorder 1: saved. “Recorder 2” records from this input too: one input goes to one recorder at a time.']);
  assert.equal(p.$('#rackListView').hidden, false); assert.equal(p.$('#rackEditView').hidden, true); assert.equal(p.$('#rackTitle').textContent, 'Recorders'); assert.equal(p.vars().rk, null);
  assert.deepEqual(p.names(n), ['rackSave', 'rackInfo']);
  await p.state();
  assert.match(list(p), /<div class="rack-name">Morning talk<\/div>/);
  assert.match(list(p), /USB Mixer · MP3 192 · a new file every hour<\/div>/);
  await p.close();
});

// ---------------- Settings › Recording ----------------
test('Settings › Recording: Recorder 2 and 3 are turned on and off there — only Recorder 1 at first', async () => {
  const p = page();
  const t2 = p.$('#rackUse2'), t3 = p.$('#rackUse3');
  assert.equal(t2.checked, false); assert.equal(t3.checked, false);
  // the tick: the Pi turns it on; the page says where it is
  t2.checked = true; await t2.fire('change');
  assert.deepEqual(p.asked, [['rackUse', { n: 1, use: true }, true]]);
  assert.deepEqual(p.toasts, ['Recorder 2: on — open it with “REC” in the top bar']);
  await p.state();
  assert.equal(t2.checked, true); assert.deepEqual(p.kids['#rackBtn b'].map((m) => m.hidden), [false, false, true]);
  // turned on from another page: the tick follows the Pi's state
  await p.state((r) => { r[2].use = true; });
  assert.equal(t3.checked, true);
  // off: its settings are kept by the Pi
  t3.checked = false; await t3.fire('change');
  assert.deepEqual(p.asked[1], ['rackUse', { n: 2, use: false }, true]);
  assert.equal(p.toasts[1], 'Recorder 3: off');
  // it is recording: the Pi says no — the tick is put back, the Pi's words are shown
  p.pi.answer.rackUse = () => ({ ok: false, error: 'Recorder 2 is recording now — stop it first' });
  t2.checked = false; await t2.fire('change');
  assert.equal(t2.checked, true); assert.deepEqual(p.toasts[2], ['Recorder 2 is recording now — stop it first', true]);
  // the operator lock, the PIN not typed: put back, nothing said
  p.pi.answer.rackUse = () => ({ ok: false, locked: true, cancelled: true, error: 'Locked — enter the PIN' });
  t2.checked = false; await t2.fire('change');
  assert.equal(t2.checked, true); assert.equal(p.toasts.length, 3);
  // “Open them”: Settings is put away, the window opens
  p.$('#settingsModal').hidden = false;
  await p.$('#rackSetOpen').fire('click');
  assert.equal(p.$('#settingsModal').hidden, true); assert.equal(p.$('#rackModal').hidden, false);
  await p.close();
});

test('a recorder starts or ends by itself while the window is open: the Pi is asked for the rest again, once', async () => {
  const p = page();
  await p.openRack(); await settle();
  await p.rest();
  const n = p.asked.length;
  await p.state((r) => { Object.assign(r[0], { on: true, planned: true, file: 'Recorder 1 2026-12-26 07-00-00.mp3', state: 'Records until 08:00' }); });
  await p.state();                                         // (the same state again)
  await p.rest();
  assert.deepEqual(p.names(n).filter((x) => x === 'rackInfo'), ['rackInfo']);
  assert.match(list(p), /<div class="rack-row on" data-n="0">/);
  await p.close();
});

// ---------------- the page's files ----------------
// The page's scripts are plain scripts: they share one scope, and a top-level name declared in two of them stops the
// second one from loading at all (“Identifier … has already been declared”) — or, for two functions, the later one
// silently takes the earlier one's place. meters.js and recorders.js come after app.js, which other work changes too.
test('the page\'s scripts share one scope: no top-level name of meters.js or recorders.js is declared by another script', () => {
  const vm = require('node:vm');
  const fileOf = (s) => (s === '/app.js' ? 'audio/web/app.js' : s.startsWith('/audio/') ? 'audio/web/' + s.slice(7) : 'web' + s);
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => fileOf(m[1])).filter((f) => fs.existsSync(path.join(root, f)));
  assert.ok(scripts.includes('audio/web/app.js') && scripts.includes('audio/web/meters.js') && scripts.includes('audio/web/recorders.js'), scripts.join(' '));
  // the engine's own word: the scripts one after the other in one scope. A name declared twice is refused before the
  // second script runs a line (every other error here is only the missing page — document, window — and says nothing)
  const ctx = vm.createContext({});
  for (const f of scripts) {
    try { new vm.Script(read(f), { filename: f }).runInContext(ctx); } catch (e) { assert.ok(e.name !== 'SyntaxError' && !/already been declared/.test(String(e.message)), `${f}: ${e.message}`); }
  }
  // (the check itself works: a name of app.js, and one of recorders.js, declared again is refused)
  assert.throws(() => new vm.Script('const esc = 1;').runInContext(ctx), /already been declared/);
  assert.throws(() => new vm.Script('const rackPos = 1;').runInContext(ctx), /already been declared/);
  // …and by name, for what the engine lets through here or anywhere (two functions of one name: the later one takes
  // the earlier one's place; a var): the names each script declares at its top level
  const topNames = (f) => {
    const out = new Set();
    for (const l of read(f).split('\n')) {
      let m = /^(?:async )?function\*? ([A-Za-z_$][\w$]*)/.exec(l) || /^class ([A-Za-z_$][\w$]*)/.exec(l);
      if (m) { out.add(m[1]); continue; }
      m = /^(?:const|let|var) (.*)$/.exec(l);
      if (!m) continue;
      // every declarator of the line: cut at the commas that are not inside brackets or quotes
      let text = m[1], depth = 0, quote = null, cur = ''; const parts = [];
      for (let k = 0; k < text.length; k++) {
        const ch = text[k];
        if (quote) { if (ch === '\\') { cur += ch + (text[k + 1] || ''); k++; continue; } if (ch === quote) quote = null; cur += ch; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue; }
        if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
        if (depth === 0 && ch === ',') { parts.push(cur); cur = ''; continue; }
        if (depth === 0 && ch === ';') { parts.push(cur); cur = ''; const more = /^\s*(?:const|let|var) /.exec(text.slice(k + 1)); if (!more) break; k += more[0].length; continue; }
        cur += ch;
      }
      parts.push(cur);
      for (const p of parts) { const d = /^\s*([A-Za-z_$][\w$]*)\s*(=|$)/.exec(p); if (d) out.add(d[1]); }
    }
    return out;
  };
  const app = topNames('audio/web/app.js');
  for (const n of ['esc', 'q', 'ST', 'KEY', 'es', 'reconnectTimer', 'connected', 'openModal', 'hmsOf']) assert.ok(app.has(n), `the names of app.js: ${n}`);
  for (const mine of ['audio/web/meters.js', 'audio/web/recorders.js']) {
    const names = topNames(mine);
    assert.ok(names.size >= 15, `${mine}: ${names.size}`);
    for (const other of scripts.filter((f) => f !== mine)) for (const n of topNames(other)) assert.ok(!names.has(n), `“${n}” is declared in ${mine} and in ${other}`);
  }
  for (const n of ['rk', 'RACK', 'rackBusy', 'rackPolling', 'rackTestLv', 'RACK_EDIT_HTML', 'rackShow', 'rackWhy']) assert.ok(topNames('audio/web/recorders.js').has(n), n);
  for (const n of ['wave', 'lvl', 'LVL_MS', 'LVL_REST_MS', 'wavePath', 'metersState', 'metersSync']) assert.ok(topNames('audio/web/meters.js').has(n), n);
});

test('the page\'s files: the tags, the button, the window, the row in Settings, Show / hide — and the Pi serves them', async () => {
  assert.match(html, /<link rel="stylesheet" href="\/audio\/recorders\.css">/);
  assert.match(html, /<script src="\/app\.js"><\/script>\n(<script src="\/audio\/[a-z]+\.js"><\/script>\n)*<script src="\/audio\/recorders\.js"><\/script>/, 'after the page\'s own script');
  // the top bar: beside the Recorder's own button; hidden until the Pi's state says there are recorders; only 1 at first
  assert.match(grab(html, '<header class="toolbar">', '</header>'), /<button id="recMarkBtn"[^\n]*\n\s*<!--[^\n]*-->\n\s*<button id="rackBtn" class="rack-btn" hidden><span>REC<\/span><b>1<\/b><b hidden>2<\/b><b hidden>3<\/b><\/button>/);
  // the window: a dialog like the others (its title bar drags it, the X closes it)
  assert.match(html, /<div class="modal" id="rackModal" hidden>\n\s*<div class="dialog rack-dialog">\n\s*<div class="dlg-hdr" title="Drag to move"><span id="rackTitle">Recorders<\/span><button class="icon-btn" data-close title="Close \(a recording goes on\)">/);
  assert.match(html, /<div id="rackListView"><div class="rack-list" id="rackList"><\/div><button id="rackMore" class="rack-more"><i data-icon="gear"><\/i> More recorders…<\/button><\/div>\n\s*<div id="rackEditView" hidden><\/div>/);
  // Settings › Recording
  const at = html.indexOf('<h4>Recording</h4>'), rec = html.slice(at, html.indexOf('<h4>', at + 10));
  assert.ok(at > 0 && rec.length > 500);
  assert.match(rec, /<div id="rackUseBox" hidden>\n\s*<div class="set-row inline" id="rackUseRow">Recorders with settings of their own\n\s*<label class="rk-f"><input type="checkbox" checked disabled> Recorder 1<\/label>\n\s*<label class="rk-f"><input type="checkbox" id="rackUse2"> Recorder 2<\/label>\n\s*<label class="rk-f"><input type="checkbox" id="rackUse3"> Recorder 3<\/label>\n\s*<button id="rackSetOpen"><i data-icon="rec"><\/i> Open them<\/button>/);
  assert.match(rec, /Recorder 1 is always there; turn 2 and 3 on when you need them\. “REC” in the top bar opens them, and shows which one is recording\. One that is turned off keeps its settings, but does not record\./);
  assert.doesNotMatch(rec, /id="rackUse[23]"[^>]*checked/, 'off at first');
  assert.ok(rec.includes('id="recOpenWin"') && rec.includes('id="recSplitSet"'), 'the Recorder\'s own settings are all still there');
  // Show / hide › Top bar, right-click › Hide; hidden, it still shows while one records or something is wrong
  assert.match(grab(js, "['Top bar', [", ']],'), /\['rackBtn', 'REC button \(Recorder 1 — and 2 and 3, when they are on\)'\]/);
  assert.ok(grab(js, 'const HIDE_TARGETS', 'const showLabel').includes("['#rackBtn', 'rackBtn']"));
  assert.match(pageCss, /#app\.hide-rackBtn #rackBtn:not\(\.any\) \{ display: none !important; \}/);
  assert.match(pageCss, /\.rack-btn\[hidden\] \{ display: none; \}/);
  assert.match(pageCss, /:where\(#app\.vw520\) \.rack-btn:not\(\.any\), :where\(#app\.vw520\) \.rack-btn > span \{ display: none; \}/, 'a phone: only while one records');
  // with every state of the Pi
  assert.match(grab(js, 'function onState(s)', '// the clock:'), /if \(typeof rackShow === 'function'\) statePart\(rackShow\);/);
  // every part of the page the code reaches for is there: in index.html, or in what the code itself puts into the window
  const made = pageJs + html, ids = new Set([...pageJs.matchAll(/\$\('#([A-Za-z0-9]+)'\)/g)].map((m) => m[1]));
  assert.ok(ids.size > 30, String(ids.size));
  for (const id of ids) assert.ok(new RegExp(`id="${id}"`).test(made), `#${id} is nowhere on the page`);
  for (const id of ['rackUse2', 'rackUse3']) assert.ok(html.includes(`id="${id}"`));
  // …and everything of the page's own it uses by name is the page's (app.js), at its top level
  for (const name of ['q', 'toast', 'confirmBox', 'pickFolder', 'openModal', 'closeModal', 'openSettings', 'clockParts']) assert.match(js, new RegExp(`^(async )?function ${name}\\(`, 'm'), name);
  for (const name of ['\\$', '\\$\\$', 'esc', 'svg', 'icon', 'hmsOf', 'sizeWords', 'recSplitWords', 'srvNow']) assert.match(js, new RegExp(`^const ${name} = `, 'm'), name);
  assert.match(js, /^let ST = \{\};/m); assert.match(js, /^let KEY = '';/m); assert.match(js, /^let keyIsGone = false;/m); assert.match(js, /^let es = null, reconnectTimer = null, connected = false/m);
  assert.doesNotMatch(pageJs, /fetch\(|EventSource|XMLHttpRequest/, 'the Pi is asked through the page\'s q() only');
  // served under /audio/ like the page itself; the address of a recording is the audio player's there
  const env = await makeApp({ listen: true });
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.merged.port, path: p }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: t })); }).on('error', reject);
  });
  const rjs = await get('/audio/recorders.js'), rcss = await get('/audio/recorders.css'), idx = await get('/audio/');
  assert.equal(rjs.status, 200); assert.match(rjs.type, /javascript/); assert.match(rjs.text, /function rackShow\(\)/);
  assert.match(rjs.text, /a\.href = '\/audio\/api\/recording\?name=' \+ encodeURIComponent\(dl\.dataset\.rackdl\) \+ '&rack=' \+ n \+ '&k=' \+ encodeURIComponent\(KEY\);/);
  assert.equal(rcss.status, 200); assert.match(rcss.type, /css/);
  assert.match(idx.text, /<script src="\/audio\/recorders\.js"><\/script>/); assert.match(idx.text, /href="\/audio\/recorders\.css"/);
  await env.app.stop();
});

// ---------------- the page and the Pi together ----------------
// The same page code, with the Pi's own requests behind q() (the test app: server/audio/rec-rack.js as the audio
// player runs it; no sound card here, so nothing can record). What the two sides call things, and the shapes they
// send, are the same.
test('the page with the Pi\'s own requests behind it: turn Recorder 2 on, open the window, the editor, Save, its recordings, a download', async () => {
  const env = await makeApp({ listen: true });
  const rack = env.app.merged.audio.ctx.rack;
  assert.ok(rack, 'the audio player has Recorders 1–3');
  for (const name of ['rackInfo', 'rackSave', 'rackUse', 'rackStart', 'rackStop', 'rackLevels', 'rackFiles']) assert.equal(typeof env.H[name], 'function', name);
  const key = env.app.ctx.getKey();
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.merged.port, path: p }, (res) => { const b = []; res.on('data', (d) => b.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(b) })); }).on('error', reject);
  });
  // the state the pages get has them: a list of three, only Recorder 1 in use
  const st = JSON.parse((await get(`/audio/api/status?k=${key}`)).body.toString());
  assert.equal(st.rack.length, 3); assert.deepEqual(st.rack.map((u) => u.use), [true, false, false]);
  const p = page({ ST: { rack: st.rack } });
  // (q as the page's own: what the Pi says is shown unless it is asked quietly; then the Pi's next state comes)
  p.q = async (name, params, opt) => {
    p.asked.push([name, params, opt]);
    const r = await env.H[name](params || {});
    if (opt !== true && r) { if (r.ok === false && r.error) p.toasts.push([r.error, true]); else if (r.msg) p.toasts.push(r.msg); }
    p.ST.rack = rack.brief(); p.rackShow();
    return r;
  };
  const marks = p.kids['#rackBtn b'];
  assert.equal(p.$('#rackBtn').hidden, false); assert.deepEqual(marks.map((m) => m.hidden), [false, true, true]);
  // Settings › Recording: Recorder 2 on
  p.$('#rackUse2').checked = true; await p.$('#rackUse2').fire('change');
  assert.deepEqual(p.toasts, ['Recorder 2: on — open it with “REC” in the top bar']);
  assert.deepEqual(marks.map((m) => m.hidden), [false, false, true]); assert.equal(p.$('#rackUse2').checked, true);
  // the window: two rows, from the Pi's own words and settings
  await p.$('#rackBtn').fire('click');
  assert.deepEqual(rows(p), [0, 1]);
  await until(() => /MP3 192/.test(list(p)));                // (the Pi's answer: it looks at the drive's room)
  assert.match(list(p), /<div class="rack-name">Recorder 1<\/div><div class="sub rack-state" title="Ready">Ready<\/div><div class="sub rack-fmt"[^>]*>No sound input chosen · MP3 192<\/div>/);
  assert.equal(p.$('#rackMore').hidden, false, 'Recorder 3 can still be turned on');
  // nothing records: no meter is asked for (asking would make the Pi listen to an input)
  await p.rackPollOnce();
  assert.equal(p.names().includes('rackLevels'), false);
  // Record without a sound input: the Pi's words are shown, and the recorder is marked — in its row and in the top bar
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'rec' }) });
  await until(() => p.toasts.length > 1);
  assert.deepEqual(p.toasts[1], ['Recorder 1 can’t record: no sound input is chosen', true]);
  assert.match(list(p), /<div class="sub rack-state bad" title="Can’t record: no sound input is chosen">/);
  assert.equal(marks[0].className, 'bad'); assert.equal(p.$('#rackBtn').classList.has('any'), true);
  // its settings, as the Pi has them
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'set' }) }); await settle();
  assert.equal(p.$('#rackTitle').textContent, 'Recorder 1'); assert.equal(p.$('#rkName').placeholder, 'Recorder 1');
  assert.equal(p.$('#rkFormat').value, 'mp3'); assert.equal(p.$('#rkKbps').value, '192'); assert.equal(p.$('#rkSplit').value, '0'); assert.equal(p.$('#rkSilence').value, '60'); assert.equal(p.$('#rkGain').value, '100');
  assert.match(p.$('#rkSplit').innerHTML, /<option value="60">Every hour, on the hour<\/option>/); assert.match(p.$('#rkSilence').innerHTML, /<option value="60">After a minute<\/option>/);
  assert.match(p.$('#rkKbps').innerHTML, /<option value="192">192 kbps<\/option>/);
  assert.match(p.$('#rkFile').textContent, /^Recorder 1 \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.mp3 — one hour is about 82 MB · [\d.]+ (GB|MB) free in its folder/);
  assert.match(p.$('#rkFolder').textContent, /Recordings$/);
  assert.equal(p.$('#rkSource').innerHTML, '<option value="">No sound input found</option>');
  assert.match(p.$('#rkSourceNote').textContent, / Then press Refresh\.$/); assert.equal(p.$('#rkSourceNote').classList.has('warn'), true);
  // its times switched on with no input chosen: the Pi's own words, in the editor
  p.$('#rkOn').checked = true; await p.$('#rkOn').fire('change');
  await p.$('#rkSave').fire('click');
  assert.equal(p.$('#rkProblem').textContent, 'Choose the sound input it records from.'); assert.equal(p.$('#rkProblem').hidden, false);
  assert.equal(p.$('#rackEditView').hidden, false);
  // without the times, with a name and a new file every hour: saved, and the row shows it
  p.$('#rkOn').checked = false; await p.$('#rkOn').fire('change');
  p.$('#rkName').value = 'Morning talk'; await p.$('#rkName').fire('input');
  p.$('#rkSplit').value = '60'; await p.$('#rkSplit').fire('change');
  await p.$('#rkSave').fire('click');
  await until(() => /Morning talk/.test(list(p)) && /every hour/.test(list(p)));
  assert.match(String(p.toasts[p.toasts.length - 1]), /: saved/);
  assert.equal(p.$('#rackListView').hidden, false);
  assert.match(list(p), /<div class="rack-name">Morning talk<\/div>/); assert.match(list(p), /No sound input chosen · MP3 192 · a new file every hour<\/div>/);
  assert.equal(rack.brief()[0].name, 'Morning talk');
  // its recordings: one lies in its folder — listed, and the Download address gives the file itself
  const folder = (await env.H.rackInfo({})).units[0].folder, file = 'Morning talk 2026-12-25 07-00-00.mp3', bytes = Buffer.from('ID3 a pretend recording');
  fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, file), bytes);
  await p.$('#rackList').fire('click', { target: inRow(0, { act: 'files' }) });
  await until(() => /rack-files/.test(list(p)));
  assert.ok(list(p).includes(`<button data-rackdl="${file}" title="Copy the recording to this computer">`), 'the Pi\'s list of its last recordings');
  await p.$('#rackList').fire('click', { target: inRow(0, { dl: file }) });
  assert.equal(p.anchors.length, 1);
  p.anchors[0].href = p.anchors[0].href.replace('k=KEY1', 'k=' + encodeURIComponent(key));       // (this page's key)
  const got = await get('/audio' + p.anchors[0].href);                                       // (served to the page as /audio/api/…: see the files' test)
  assert.equal(got.status, 200); assert.deepEqual(got.body, bytes);
  // Recorder 2 off again: one row
  p.$('#rackUse2').checked = false; await p.$('#rackUse2').fire('change');
  assert.equal(p.toasts[p.toasts.length - 1], 'Recorder 2: off');
  assert.deepEqual(rows(p), [0]);
  await p.close();
  await env.app.stop();
});
