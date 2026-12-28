// The audio page and its phone remote: what came with the desktop player's report of 26 December 2026 — the strip about the
// first remote key, the page-side bugs of the desktop's list, Show / hide views, and the screens of the new server options
// (Starts at / Ends at, When its time comes, End at a specific time, the default folder, the Recorder's new options, the song
// playing now as text, printing a log).
// The pages' own code is taken out of their sources and run here with stand-ins for the page (no browser); what the Pi
// answers is a pretend `q`, made to the contracts of the server parts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings (a plain `git archive` on Windows) must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), css = read('audio/web/app.css');
const phtml = read('audio/phone/index.html'), pjs = read('audio/phone/app.js'), pcss = read('audio/phone/app.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const ids = (s) => new Set([...s.matchAll(/\bid="([^"$]+)"/g)].map(m => m[1]));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// the page's code run with stand-ins: every name it uses is looked up in `env` first (a name it sets is set there too)
const run = (code, env) => new Function('env', `with (env) { ${code} }`)(env);
// stand-ins for everything a piece of the page calls: each call is noted by its name; `over` gives the ones that matter
const standIns = (over, calls) => new Proxy(over, {
  has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)),
  get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? (...a) => { calls.push([k, ...a]); } : undefined),
});
// an element of the page, as much as the code under test needs: what listens on it can be pressed
const el = (over = {}) => {
  const e = { hidden: true, html: '', on: {}, get innerHTML() { return this.html; }, set innerHTML(h) { this.html = h; }, get firstChild() { return this.html ? {} : null; },
    addEventListener(type, fn) { this.on[type] = fn; }, ...over };
  return e;
};
// a press on something inside it: `sel` is what the pressed thing matches
const press = (e, sel) => e.on.click({ target: { closest: (s) => (s === sel ? {} : null) } });

// ================= 1. the first remote key =================
test('the first remote key: a thin strip on the audio page until the key is changed — ✕ hides it for this visit only', () => {
  // the Pi says it with each state
  assert.match(read('server/audio/http.js'), /keyFirst: ctx\.getKey\(\) === FIRST_KEY/);
  // its place: under the top bar, in the page's flow (it pushes the page down, it covers nothing)
  assert.match(html, /<div class="clock-bar" id="clockBar" hidden><\/div>\n\s*<!--[^>]*-->\n\s*<div class="key-bar" id="keyBar" hidden><\/div>\n\n\s*<main id="split"/);
  const rule = /\.key-bar \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /flex: none;/); assert.doesNotMatch(rule, /position:/); assert.match(rule, /padding: 3px 12px;/, 'thin');
  assert.match(css, /\.key-bar\[hidden\] \{ display: none; \}/);
  const code = grab(js, '// ---- the first remote key:', "$('#piTimeSet').onclick");
  assert.doesNotMatch(code, /localStorage|sessionStorage|save\(\)/, 'nothing is kept: the strip is back at the next load');
  const bar = el(), opened = [];
  const env = { ST: {}, $: () => bar, icon: () => '<svg></svg>', openSettings: (s) => opened.push(s), location: { hash: '', pathname: '/audio/', search: '?k=bkpi' }, history: { replaceState: (a, b, u) => { env.url = u; } } };
  const f = run(code + '; return { keyBar, openFromHash, KEY_SECTION };', env);
  f.keyBar();
  assert.equal(bar.hidden, true, 'a key of its own: no strip'); assert.equal(bar.html, '');
  env.ST = { keyFirst: true };
  f.keyBar();
  assert.equal(bar.hidden, false);
  assert.match(bar.html, /still has the remote key every new player starts with<\/b> — anyone on this network can use it\./);
  assert.match(bar.html, /<button class="kb-go">Change the remote key…<\/button><button class="kb-x"/);
  // the button: Settings, at the section that has the remote key (it is a real section of this page)
  press(bar, '.kb-go');
  assert.deepEqual(opened, ['Phone, tablet and Companion']);
  assert.match(html, /<h4>Phone, tablet and Companion<\/h4>\s*<div class="remote-info pi-remote" id="remoteInfo">\s*<div class="set-row rq-key-row" id="remoteKeyView">Remote key:/);
  // ✕: gone for this visit, also when the next state says it again
  press(bar, '.kb-x');
  assert.equal(bar.hidden, true);
  f.keyBar(); assert.equal(bar.hidden, true);
  // changed on the Pi: the state no longer says it
  const bar2 = el(), env2 = { ...env, ST: { keyFirst: true }, $: () => bar2 };
  const g = run(code + '; return { keyBar };', env2);
  g.keyBar(); assert.equal(bar2.hidden, false, 'a new load: the strip is back');
  env2.ST = { keyFirst: false }; g.keyBar(); assert.equal(bar2.hidden, true);
  // it follows every state, and one failing part does not stop it
  assert.match(grab(js, 'function onState(s) {', '\n// the clock: moves the progress bar'), /statePart\(clockBar\);\n  statePart\(keyBar\);/);
  // the phone remote's strip sends "#remote-key": Settings opens there — after the operator lock is known (it asks for the PIN first)
  f.openFromHash(); assert.equal(opened.length, 1, 'no such ending: nothing opens');
  env.location.hash = '#remote-key';
  f.openFromHash();
  assert.deepEqual(opened, ['Phone, tablet and Companion', 'Phone, tablet and Companion']); assert.equal(env.url, '/audio/?k=bkpi', 'the ending is taken out of the address');
  assert.match(js, /lockRead\(\)\.then\(openFromHash\);/);
});

test('the first remote key: the same strip on the phone remote, with a link to where the key is changed', () => {
  assert.match(phtml, /<div id="keyBanner" class="banner key" hidden>\s*<span><b>This player still has the remote key every new player starts with<\/b> — anyone on this network can use it\.<\/span>\s*<a id="keyBannerGo" class="key-go" href="\/">Change it…<\/a><button id="keyBannerX" class="key-x"/);
  assert.ok(phtml.indexOf('id="keyBanner"') < phtml.indexOf('<main class="layout">'), 'above the page, in its flow');
  const rule = /\.banner\.key \{([^}]*)\}/.exec(pcss)[1];
  assert.doesNotMatch(rule, /position:/); assert.match(rule, /padding: 4px 10px;/, 'thin');
  const code = grab(pjs, '// ---------------- the first remote key:', '// ---------------- the remote key, typed');
  assert.doesNotMatch(code, /localStorage|sessionStorage|savePrefs/, 'nothing is kept');
  const b = el(), go = { href: '' }, x = el();
  const env = { st: {}, $: (s) => ({ '#keyBanner': b, '#keyBannerGo': go, '#keyBannerX': x }[s]), FULL_URL: '/audio/?k=bkpi' };
  const keyBanner = run(code + '; return keyBanner;', env);
  assert.equal(go.href, '/audio/?k=bkpi#remote-key', 'the full page, where Settings opens at the remote key');
  keyBanner(); assert.equal(b.hidden, true);
  env.st = { keyFirst: true }; keyBanner(); assert.equal(b.hidden, false);
  x.on.click(); assert.equal(b.hidden, true);
  keyBanner(); assert.equal(b.hidden, true, 'not again on this visit');
  assert.match(grab(pjs, 'function onState(s) {', '\n  const livePos'), /clockBanner\(\);\n    keyBanner\(\);/);
});

// ================= 2. page-side bugs of the desktop's list (BUG-REPORT.md) =================
// (#16) a "Wait …" strip sits between two rows of the queue: a song dropped on it lands under the row above it
test('queue: a song dropped on a “Wait …” strip lands under the song above it, not at the end of the queue', () => {
  const code = grab(js, '// the row a drop lands beside;', "qList.addEventListener('dragover'");
  const marks = [];
  const row = (i, prev = null, cls = ['q']) => ({ dataset: { i: String(i) }, previousElementSibling: prev, getBoundingClientRect: () => ({ top: 100, height: 40 }),
    classList: { contains: (c) => cls.includes(c), add: (c) => marks.push([i, c]) } });
  const strip = (prev) => ({ strip: true, previousElementSibling: prev, classList: { contains: (c) => c === 'qwait' } });
  const on = (elm, y = 0) => ({ clientY: y, target: { closest: (s) => (s === '.qwait' ? (elm && elm.strip ? elm : null) : s === '.q' ? (elm && !elm.strip ? elm : null) : null) } });
  const env = { Q: new Array(10).fill({}), qList: { querySelectorAll: () => [] } };
  const f = run(code + '; return { dropRow, dropIndex, markDrop };', env);
  // a strip under row 2 (of 10): the place after it
  assert.equal(f.dropIndex(on(strip(row(2)))), 3);
  // a folder's strip comes after its songs (also the hidden ones): the drop lands after them
  assert.equal(f.dropIndex(on(strip(row(6, row(5), ['q', 'qchild', 'qhide'])))), 7);
  // something that is no row lies between (another strip): the row above that
  assert.equal(f.dropIndex(on(strip(strip(row(4))))), 5);
  // no row above it at all: the end, as a drop on the empty part of the list
  assert.equal(f.dropIndex(on(strip(null))), 10);
  assert.equal(f.dropIndex(on(null)), 10);
  // a row itself: its upper half = before it, its lower half = after it (as it was)
  assert.equal(f.dropIndex(on(row(4), 110)), 4);
  assert.equal(f.dropIndex(on(row(4), 130)), 5);
  // the line that shows where it lands is drawn on that row
  f.markDrop(on(strip(row(2)))); f.markDrop(on(row(4), 110));
  assert.deepEqual(marks, [[2, 'drop-after'], [4, 'drop-before']]);
  // dragging with a finger takes the same way (the element under the finger)
  assert.match(js, /if \(ev\.type === 'pointerup' && inList && last\) moveEntries\(items, dropIndex\(p\)\);/);
});

// (#23) the answer of a slow "Add" (a playlist read from the Pi, a YouTube link looked up) belongs to the schedule that was open then
test('schedule editor: a slow “Add” never lands in another schedule', async () => {
  const code = [grab(js, '// (it: the schedule that was open when "Add" was pressed', '\n// where a schedule song plays from'),
    grab(js, "$('#sePlaylist').addEventListener('change', async (e) => {", "$('#sePlaying').onclick"),
    grab(js, "$('#seYtAdd').onclick = async () => {", "$('#seYt').addEventListener('keydown'")].join('\n');
  const els = {}, toasts = [];
  const $ = (s) => (els[s] ||= { value: '', disabled: false, textContent: '', on: {}, addEventListener(t, fn) { this.on[t] = fn; } });
  let answer = null;
  const env = { $, seItem: null, renderEditor() {}, toast: (m) => toasts.push(m), liveLinkOf: (t) => (/\/live$/.test(t) ? t : ''), parseYouTube: (t) => (/youtu/.test(t) ? [t] : []),
    q: () => new Promise((res) => { answer = res; }) };
  run(code, env);
  const A = { id: 'a', songs: [] }, B = { id: 'b', songs: [] };
  const video = { ok: true, items: [{ items: [{ id: 'abc', title: 'A talk', channel: 'Ch' }] }] };
  const tick = () => new Promise((r) => setImmediate(r));

  // a YouTube link: "Add" pressed in schedule A — it is closed and B opened before the Pi answers
  env.seItem = A; $('#seYt').value = 'https://youtu.be/abc';
  let p = $('#seYtAdd').onclick();
  assert.equal($('#seYtAdd').textContent, 'Reading…');
  env.seItem = B; $('#seYt').value = 'typed in B';
  answer(video); await p;
  assert.deepEqual([A.songs.length, B.songs.length], [0, 0], 'nothing is added to B (nor to A, which is closed)');
  assert.equal($('#seYt').value, 'typed in B', 'B’s box is left alone'); assert.equal($('#seYtAdd').disabled, false); assert.equal($('#seYtAdd').textContent, 'Add');
  assert.deepEqual(toasts, []);
  // … and the editor closed altogether (the list is shown): nothing, and no error
  env.seItem = A; $('#seYt').value = 'https://youtu.be/abc';
  p = $('#seYtAdd').onclick(); env.seItem = null; answer(video); await p;
  assert.equal(A.songs.length, 0);
  // the same schedule still open: added, the box emptied
  env.seItem = A; $('#seYt').value = 'https://youtu.be/abc';
  p = $('#seYtAdd').onclick(); answer(video); await p;
  assert.deepEqual(A.songs, [{ path: 'https://www.youtube.com/watch?v=abc', name: 'A talk', sub: 'YouTube · Ch' }]);
  assert.equal($('#seYt').value, ''); assert.deepEqual(toasts, ['Added “A talk”']);

  // a channel's live page
  env.seItem = B; $('#seYt').value = 'https://www.youtube.com/@ch/live';
  p = $('#seYtAdd').onclick(); env.seItem = A; answer({ ok: true, link: 'https://www.youtube.com/@ch/live', channel: 'Ch', live: true }); await p;
  assert.equal(A.songs.length, 1); assert.equal(B.songs.length, 0);
  assert.equal(toasts.length, 1, 'no “is live now” for a schedule that is no longer open');

  // a playlist
  env.seItem = B;
  p = $('#sePlaylist').on.change({ target: { value: 'Morning' } }); await tick();
  env.seItem = A; answer({ ok: true, items: [{ path: '/m/1.mp3', name: 'One' }, { path: '/m/2.mp3', name: 'Two' }] }); await p;
  assert.equal(A.songs.length, 1); assert.equal(B.songs.length, 0);
  p = $('#sePlaylist').on.change({ target: { value: 'Morning' } }); await tick();
  answer({ ok: true, items: [{ path: '/m/1.mp3', name: 'One' }, { path: '/m/2.mp3', name: 'Two' }] }); await p;
  assert.deepEqual(A.songs.slice(1).map(s => s.name), ['One', 'Two']);
  // the two "Add file" ways already kept their schedule; a slow Save does not close another schedule's editor
  assert.match(js, /if \(done\.length && seItem && seItem === it\) seAdd\(/);
  assert.match(js, /if \(!list \|\| !list\.length \|\| !seItem \|\| seItem !== it\) return;/);
  assert.match(js, /if \(r\.ok\) \{ if \(seItem === it\) showSchedList\(\); loadSchedules\(\); \}/);
});

// (#4) on the desktop a click on a "Coming up" row opened the schedule without the PIN. Here: the PIN first.
test('operator lock: a click on a “Coming up” row opens nothing of the Scheduler without the PIN', async () => {
  const code = [grab(js, 'let schedAfterPin = null;', "$('#schedBtn').onclick"), grab(js, 'function showSchedList() {', 'const mainCardLabel'),
    grab(js, 'function editSchedule(it) {', 'function renderEditor() {'),
    grab(js, "$('#schedSoon').addEventListener('click', async (e) => {", '// ---- History:')].join('\n');
  const els = {}, calls = [];
  const $ = (s) => (els[s] ||= { hidden: true, value: '', checked: false, textContent: '', dataset: { moved: '1' }, on: {}, addEventListener(t, fn) { this.on[t] = fn; }, focus() {} });
  let pin = null, open = false, list = null;
  const schedules = { ok: true, today: '2026-12-26', items: [{ id: 's1', name: 'Morning class', songs: [], times: ['07:00'], repeat: 'daily', days: [] }] };
  const env = standIns({ $, seItem: null, rsItem: null, SCHED: null, setTimeout() {}, lockIsOpen: () => open,
    lockGate: () => new Promise((res) => { pin = res; }), openModal: (id) => { $(id).hidden = false; },
    q: (name) => (name === 'schedules' ? new Promise((res) => { list = res; }) : Promise.resolve({ ok: true })) }, calls);
  run(code, env);
  const row = { dataset: { sid: 's1', skey: 's1 2026-12-26 07:00' } };
  const click = () => $('#schedSoon').on.click({ target: { closest: (s) => (s === '[data-sid]' ? row : null) } });
  const tick = () => new Promise((r) => setImmediate(r));
  const shown = () => [!$('#schedModal').hidden, !$('#schedEditView').hidden, env.seItem && env.seItem.id];

  // locked: the PIN is asked; the schedule list arrives meanwhile — nothing of the Scheduler is shown yet
  let p = click(); list(schedules); await p;
  assert.deepEqual(shown(), [false, false, null]);
  // the PIN window closed without the PIN: still nothing
  pin(false); await tick();
  assert.deepEqual(shown(), [false, false, null]);
  // … also when the list arrives only after that
  p = click(); pin(false); await tick(); list(schedules); await p;
  assert.deepEqual(shown(), [false, false, null]);
  // the right PIN: the Scheduler opens, at that schedule
  p = click(); list(schedules); await p; pin(true); await tick();
  assert.deepEqual(shown(), [true, true, 's1']);
  // not locked (or open now): at once, as before
  els['#schedModal'].hidden = true; els['#schedEditView'].hidden = true; env.seItem = null; open = true;
  p = click(); list(schedules); await p;
  assert.deepEqual(shown(), [true, true, 's1']);
  // skipping a time or a song from “Coming up” asks for the PIN in the page, and the Pi refuses it without one
  assert.match(js, /e\.target\.closest\('\[data-unskip\],\[data-songon\],\[data-songskip\],\[data-skip\]'\) && !lockIsOpen\(\) && !\(await lockGate\('change'\)\)\) return;/);
  assert.match(read('server/audio/lock.js'), /'scheduleSave', 'scheduleDelete', 'scheduleEnable', 'schedulerOn', 'scheduleRunNow', 'soonSkip',/);
});

test('favourites: only folders chosen in the queue — the page says a folder can’t be one', () => {
  const said = [], sent = [];
  const env = { favSet: new Set(['/m/1.mp3']), toast: (m) => said.push(m), q: (...a) => sent.push(a), songs: (n) => `${n} songs` };
  const addFavs = run(grab(js, 'function addFavs(list) {', 'function collTracks') + '; return addFavs;', env);
  addFavs([]);
  assert.deepEqual(said, ['A folder can’t be a favourite']); assert.equal(sent.length, 0);
  addFavs([{ path: '/m/1.mp3' }]);
  assert.equal(said[1], 'They are already favourites');
  addFavs([{ path: '/m/1.mp3' }, { path: '/m/2.mp3' }]);
  assert.deepEqual(sent[0].slice(0, 2), ['favMany', { paths: ['/m/2.mp3'] }]);
  // a folder row has no “Add to favourites”; several rows: the folders among them are left out
  assert.match(js, /action: \(\) => addFavs\(list\.filter\(x => !isFolderEntry\(x\)\)\) \},/);
});

// ================= 3. views (Settings › Show / hide › View) =================
// the page's own code: what this browser remembers (S, views, saveNow) and the views — run with a pretend page
function viewsPage(stored) {
  const code = grab(js, 'const PREF_LS =', 'const save = debounce(saveNow, 300);') + '\nconst isShown = (k) => (SHOW_OFF.has(k) ? S.show[k] === true : S.show[k] !== false);\n'
    + grab(js, '// ---- views: which parts are shown, by name', '// right-click a control → "Hide"');
  const els = {}, calls = [], toasts = [], store = {};
  if (stored) store['bkap-pi-page-v1'] = JSON.stringify(stored);
  const $ = (s) => (els[s] ||= { value: '', hidden: false, disabled: false, title: '', innerHTML: '', selectedIndex: -1, focused: 0, on: {}, cls: new Set(),
    classList: { toggle(c, on) { if (on) els[s].cls.add(c); else els[s].cls.delete(c); } }, addEventListener(t, fn) { this.on[t] = fn; }, focus() { this.focused++; } });
  $('#viewNameRow').hidden = true;
  const env = { $, esc, debounce: (f) => f, localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    applyShow: () => calls.push('applyShow'), applyPanels: () => calls.push('applyPanels'), renderFolders() {}, renderResults() {},
    toast: (m, bad) => toasts.push(bad ? [m, true] : m), menu: null, showMenu: (e, items) => { env.menu = items; }, pinOk: true, asked: [],
    lockGate: (what) => { env.asked.push(what); return Promise.resolve(env.pinOk); }, opened: [], openSettings: (s) => env.opened.push(s) };
  const p = run(code + '; return { S, views, saveNow, viewsNow };', env);
  const saved = () => JSON.parse(store['bkap-pi-page-v1'] || 'null');
  const names = () => [...$('#viewSel').innerHTML.matchAll(/<option>([^<]*)<\/option>/g)].map(m => m[1]);
  const type = (name) => { $('#viewName').value = name; $('#viewOk').onclick(); };
  return { ...p, $, env, calls, toasts, saved, names, type };
}

test('views: “Standard” is always there; New… makes a view from what is shown now, and every change is kept in the view that is chosen', () => {
  // the screen: under Settings › Show / hide, above the ticks
  assert.match(html, /<h4>Show \/ hide<\/h4>\n\s*<!--[^>]*-->\n\s*<div class="set-row view-row" id="viewRow">View <select id="viewSel" aria-label="View"><\/select><button type="button" id="viewNew">New…<\/button><button type="button" id="viewRename">Rename…<\/button><button type="button" id="viewDel">Delete<\/button><\/div>\n\s*<div class="set-row view-row" id="viewNameRow" hidden><input type="text" id="viewName" maxlength="40"[^>]*><button type="button" id="viewOk" class="primary">Save<\/button><button type="button" id="viewNo">Cancel<\/button><\/div>\n\s*<div class="set-note">Each person can have a view of their own: which panels and buttons are shown\./);
  assert.match(html, /While a view is chosen, everything you show or hide is kept in it\. Change to another here, or right-click the gear at the top of the page\./);
  assert.match(css, /#viewRow\.naming button \{ display: none; \}/);
  // found with “Find a setting…” by the words people use for it
  assert.match(js, /'Show \/ hide': 'hide show visible buttons panels tidy clean view views profile profiles person user',/);
  assert.match(js, /\['#viewSel', 'profile person user layout'\]/);

  // a browser that had Show / hide before views: what it shows now is “Standard”
  const v = viewsPage({ show: { fmt: false }, layout: { leftHidden: false } });
  assert.deepEqual(v.names(), ['Standard']); assert.equal(v.$('#viewSel').selectedIndex, 0);
  assert.equal(v.$('#viewRename').disabled, true, '“Standard” can’t be renamed'); assert.equal(v.$('#viewDel').disabled, true, '… or deleted');
  assert.equal(v.$('#viewNameRow').hidden, true); assert.equal(v.$('#settingsBtn').title, 'Settings');
  assert.deepEqual(v.views.list, [{ name: 'Standard', show: { fmt: false }, panels: { left: false, folders: false, results: false, tl: false } }]);

  // New…: the name is asked in the row under it (the three buttons make room)
  v.$('#viewNew').onclick();
  assert.equal(v.$('#viewNameRow').hidden, false); assert.ok(v.$('#viewRow').cls.has('naming')); assert.equal(v.$('#viewName').value, ''); assert.equal(v.$('#viewName').focused, 1);
  v.type('   '); assert.equal(v.views.list.length, 1, 'no name: nothing is made');
  v.type('standard'); assert.deepEqual(v.toasts.pop(), ['There is a view “Standard” already', true]); assert.equal(v.views.list.length, 1);
  v.type('  Evening   class ');
  assert.deepEqual(v.names(), ['Standard', 'Evening class']); assert.equal(v.$('#viewSel').selectedIndex, 1); assert.equal(v.views.cur, 'Evening class');
  assert.equal(v.toasts.pop(), 'View “Evening class” — what you show or hide now is kept in it');
  assert.equal(v.$('#viewNameRow').hidden, true); assert.ok(!v.$('#viewRow').cls.has('naming'));
  assert.equal(v.$('#viewRename').disabled, false); assert.equal(v.$('#viewDel').disabled, false);
  assert.deepEqual(v.views.list[1].show, { fmt: false }, 'made from what is shown now');
  assert.equal(v.$('#settingsBtn').title, 'Settings — right-click to change the view (now: Evening class)');
  // kept where Show / hide is kept: this browser's own storage
  assert.equal(v.saved().views.cur, 'Evening class'); assert.equal(v.saved().views.list.length, 2);

  // while it is chosen, what is hidden or folded goes into it — and not into “Standard”
  v.S.show.art = false; v.S.layout.leftHidden = true; v.S.layout.tlSide = true;
  v.saveNow();                                   // (every change of Show / hide and of the panels saves)
  assert.deepEqual(v.saved().views.list[1], { name: 'Evening class', show: { fmt: false, art: false }, panels: { left: true, folders: false, results: false, tl: true } });
  assert.deepEqual(v.saved().views.list[0].show, { fmt: false });

  // back to “Standard”: its parts and panels are put on the page; the other view keeps its own
  v.calls.length = 0;
  v.$('#viewSel').on.change({ target: { value: 'Standard' } });
  assert.deepEqual(v.S.show, { fmt: false }); assert.equal(v.S.layout.leftHidden, false); assert.equal(v.S.layout.tlSide, false);
  assert.deepEqual(v.calls, ['applyShow', 'applyPanels']); assert.equal(v.toasts.pop(), 'View: Standard');
  assert.equal(v.saved().views.cur, 'Standard'); assert.deepEqual(v.saved().show, { fmt: false });
  // a change made in “Standard” just before the other is chosen is not lost (written down before leaving)
  v.S.show.dur = false;
  v.$('#viewSel').on.change({ target: { value: 'Evening class' } });
  assert.deepEqual(v.views.list[0].show, { fmt: false, dur: false });
  assert.deepEqual(v.S.show, { fmt: false, art: false }); assert.equal(v.S.layout.leftHidden, true); assert.equal(v.S.layout.tlSide, true);
  // the widths of the panels are not part of a view
  assert.equal(v.S.layout.leftPct, 38);
});

test('views: Rename… and Delete; the gear’s right-click changes the view (the operator lock asks for the PIN first)', async () => {
  const v = viewsPage({ show: { art: false }, layout: { leftHidden: true }, views: { cur: 'Evening', list: [{ name: 'Standard', show: {}, panels: {} }, { name: 'Evening', show: { art: false }, panels: { left: true } }, null, { show: {} }] } });
  assert.deepEqual(v.names(), ['Standard', 'Evening'], 'read back from this browser; entries without a name are dropped'); assert.equal(v.views.cur, 'Evening');
  // Rename…: the box holds the name; another view's name is refused, its own in other letters is fine
  v.$('#viewRename').onclick();
  assert.equal(v.$('#viewName').value, 'Evening');
  v.type('STANDARD'); assert.deepEqual(v.toasts.pop(), ['There is a view “Standard” already', true]);
  v.type('evening'); assert.equal(v.toasts.pop(), 'The view is called “evening”');
  v.$('#viewRename').onclick(); v.type('Night');
  assert.deepEqual(v.names(), ['Standard', 'Night']); assert.equal(v.views.cur, 'Night'); assert.equal(v.saved().views.cur, 'Night');
  // Esc in the name box puts the box away — and does not close Settings
  v.$('#viewNew').onclick();
  let stopped = 0; v.$('#viewName').on.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped++; } });
  assert.equal(stopped, 1); assert.equal(v.$('#viewNameRow').hidden, true); assert.equal(v.views.list.length, 2);
  // Enter saves
  v.$('#viewNew').onclick(); v.$('#viewName').value = 'Ramesh'; v.$('#viewName').on.keydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(v.names(), ['Standard', 'Night', 'Ramesh']);

  v.S.show.fmt = false;                          // (hidden while “Ramesh” is chosen: it stays in “Ramesh”)
  // the gear, right-click: the views, the one chosen ticked, and the way to Settings › Show / hide
  let stop = 0; v.$('#settingsBtn').on.contextmenu({ stopPropagation() { stop++; } });
  assert.deepEqual(v.env.menu.map(i => (i === '-' ? '-' : `${i.label}${i.icon === 'check' ? ' ✓' : ''}`)), ['View', '-', 'Standard', 'Night', 'Ramesh ✓', '-', 'Views…']);
  assert.equal(stop, 1);
  v.env.menu[6].action(); assert.deepEqual(v.env.opened, ['Show / hide']);
  // locked and the PIN not given: the view stays
  v.env.pinOk = false; v.env.menu[3].action(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(v.env.asked, ['change']); assert.equal(v.views.cur, 'Ramesh');
  v.env.pinOk = true; v.env.menu[3].action(); await new Promise((r) => setImmediate(r));
  assert.equal(v.views.cur, 'Night'); assert.deepEqual(v.S.show, { art: false }); assert.equal(v.S.layout.leftHidden, true);
  assert.deepEqual(v.views.list[2].show, { art: false, fmt: false });

  // Delete: back to “Standard”, the view is gone; “Standard” itself can’t be deleted
  v.$('#viewDel').onclick();
  assert.deepEqual(v.names(), ['Standard', 'Ramesh']); assert.equal(v.views.cur, 'Standard'); assert.equal(v.toasts.pop(), 'View “Night” deleted');
  assert.deepEqual(v.S.show, {}); assert.equal(v.S.layout.leftHidden, false);
  assert.deepEqual(v.saved().views.list.map(x => x.name), ['Standard', 'Ramesh']);
  v.$('#viewDel').onclick(); assert.deepEqual(v.names(), ['Standard', 'Ramesh']);
  // only “Standard” left: the gear's right-click has nothing to offer
  v.$('#viewSel').on.change({ target: { value: 'Ramesh' } }); v.$('#viewDel').onclick();
  v.env.menu = null; v.$('#settingsBtn').on.contextmenu({ stopPropagation() {} });
  assert.equal(v.env.menu, null); assert.equal(v.$('#settingsBtn').title, 'Settings');
  // a chosen view that is no longer in the list (a damaged entry): the first one
  const w = viewsPage({ views: { cur: 'Gone', list: [{ name: 'Standard' }, { name: 'B' }] } });
  assert.equal(w.views.cur, 'Standard');
});

// ================= 4. the Scheduler: “Starts at” / “Ends at” (contract: ends-at.md) =================
// the schedule editor's own code with a pretend page; what the Pi answers is given by the test
function editorPage(seItem) {
  const code = [grab(js, '// a time is a start (“Starts at”, the default)', 'function editSchedule(it) {'), grab(js, 'function renderEditor() {', 'function fillSchedCards() {'),
    grab(js, "$('#seTimeKind').addEventListener('click'", "$('#seRepeat').addEventListener('click'"), grab(js, "$('#seSave').onclick = async () => {", '// “fade the playing song out')].join('\n');
  const els = {}, calls = [], toasts = [], asked = [];
  const btn = (k) => ({ dataset: { k }, on: false, classList: { toggle(c, v) { if (c === 'on') btn[k] = v; } } });
  const $ = (s) => (els[s] ||= { value: '', hidden: false, disabled: false, checked: false, textContent: '', innerHTML: '', dataset: {}, on: {}, focused: 0,
    addEventListener(t, fn) { this.on[t] = fn; }, focus() { this.focused++; }, querySelectorAll: () => (s === '#seTimeKind' ? [btn('start'), btn('end')] : []), classList: { toggle() {} } });
  const env = standIns({ $, seItem, DEV: null, SET: {}, SCHED: { today: '2026-12-26' }, document: { activeElement: null }, esc, icon: () => '', svg: () => '', fmtTime: (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
    liveLinkOf: (p) => (/\/live$/.test(p) ? p : ''), ytIdOf: () => '', seWhere: () => ['pi', 'On the Pi', ''], folderName: (p) => p, toast: (m, bad) => toasts.push(bad ? [m, true] : m),
    q: (name, params) => new Promise((res) => { asked.push({ name, params, answer: res }); }) }, calls);
  const f = run(code + '; return { renderEditor };', env);
  const tick = () => new Promise((r) => setImmediate(r));
  return { $, env, calls, toasts, asked, tick, kind: btn, chips: () => $('#seTimes').innerHTML.replace(/<button[^>]*><\/button>/g, ''), draw: () => f.renderEditor() };
}
const bell = () => ({ id: 's1', name: 'Bell', songs: [{ path: '/m/a.mp3', name: 'A' }, { path: '/m/b.mp3', name: 'B' }], times: ['07:00'], ends: {}, finish: [], repeat: 'daily', ui: 'daily', days: [], card: 'main', after: 'resume', volume: 80 });

test('schedule editor: “Starts at” is the default; “Ends at” shows when the songs start, as the Pi works it out', async () => {
  // the screen: the two buttons before the time, “Starts at” chosen; the old “until” box stays beside them
  assert.match(html, /<span class="seg se-seg" id="seTimeKind"><button type="button" data-k="start" class="on" title="The songs start at this time">Starts at<\/button><button type="button" data-k="end" title="The songs finish at this time — the start is worked out from their length">Ends at<\/button><\/span><input id="seTime" type="time" value="07:00" step="60"><label class="se-until" id="seUntilBox">until <input id="seUntil" type="time"/);
  assert.match(html, /<div class="set-note" id="seTimeNote">“Starts at”: the songs start at this time\. “until” is optional:/);
  assert.match(css, /\.se-until\[hidden\] \{ display: none; \}/);
  assert.match(js, /seItem\.finish = Array\.isArray\(seItem\.finish\) \? seItem\.finish : \[\];\n  seKind = 'start'; seLen = \{ sig: '' \};/, 'every schedule opens with “Starts at”');

  const p = editorPage(bell());
  p.draw();
  assert.equal(p.chips(), '<span class="se-chip" title="">07:00</span>', 'a start time looks as it always did');
  assert.equal(p.asked.length, 0, 'no end time: the Pi is not asked for lengths');
  assert.deepEqual([p.kind.start, p.kind.end], [true, false]); assert.equal(p.$('#seUntilBox').hidden, false);
  assert.match(p.$('#seTimeNote').textContent, /^“Starts at”: the songs start at this time\. “until” is optional/);

  // “Ends at”: no “until” box for it; the note says what it does
  p.$('#seTimeKind').on.click({ target: { closest: () => ({ dataset: { k: 'end' } }) } });
  assert.deepEqual([p.kind.start, p.kind.end], [false, true]); assert.equal(p.$('#seUntilBox').hidden, true);
  assert.match(p.$('#seTimeNote').textContent, /^“Ends at”: the songs finish at this time\. The Pi adds up their lengths and starts them that much earlier — a 5-minute song that ends at 07:00 starts at 06:55\./);
  // the same time added again as an end: it is an end now, and an “until” left in the hidden box is not used
  p.$('#seTime').value = '07:00'; p.$('#seUntil').value = '08:00';
  p.$('#seTimeAdd').onclick();
  assert.deepEqual(p.env.seItem.times, ['07:00']); assert.deepEqual(p.env.seItem.finish, ['07:00']); assert.deepEqual(p.env.seItem.ends, {});
  // the Pi is asked how long the songs play (schedulePreview: it changes nothing) — meanwhile the chip says so
  assert.equal(p.asked.length, 1); assert.equal(p.asked[0].name, 'schedulePreview');
  assert.deepEqual(p.asked[0].params, { item: { id: 's1', songs: [{ path: '/m/a.mp3', name: 'A' }, { path: '/m/b.mp3', name: 'B' }], card: 'main', times: ['07:00'], finish: ['07:00'] } });
  assert.equal(p.chips(), '<span class="se-chip" title="The songs finish at 07:00">ends 07:00 <small>· reading the length…</small></span>');
  p.draw(); assert.equal(p.asked.length, 1, 'not asked twice for the same songs and times');
  p.asked[0].answer({ ok: true, secs: 300.4, unknown: [], starts: { '07:00': '06:54:59' }, songs: [] }); await p.tick();
  assert.equal(p.chips(), '<span class="se-chip" title="The songs finish at 07:00 — together they are 5:00 long">ends 07:00 <small>· starts 06:54:59</small></span>');

  // another end time, a song taken out, another sound card: asked again each time
  p.$('#seTime').value = '12:00'; p.$('#seTimeAdd').onclick();
  assert.equal(p.asked.length, 2); assert.deepEqual(p.asked[1].params.item.finish, ['07:00', '12:00']);
  p.asked[1].answer({ ok: true, secs: 300.4, unknown: [], starts: { '07:00': '06:54:59', '12:00': '11:54:59' } }); await p.tick();
  assert.match(p.chips(), /ends 07:00 <small>· starts 06:54:59<\/small><\/span><span class="se-chip" title="[^"]*">ends 12:00 <small>· starts 11:54:59<\/small>/);
  p.env.seItem.songs.pop(); p.draw();
  assert.equal(p.asked.length, 3); assert.deepEqual(p.asked[2].params.item.songs, [{ path: '/m/a.mp3', name: 'A' }]);
  // an answer for what the editor showed before is not used
  p.env.seItem.card = 'usb'; p.draw();
  assert.equal(p.asked.length, 4);
  p.asked[2].answer({ ok: true, secs: 100, unknown: [], starts: { '07:00': '06:58:20', '12:00': '11:58:20' } }); await p.tick();
  assert.match(p.chips(), /reading the length…/);
  // a song whose length can't be read: said on the chip (the Pi refuses to save such a time)
  p.asked[3].answer({ ok: true, secs: 0, unknown: ['Old tape'], starts: {} }); await p.tick();
  assert.match(p.chips(), /<span class="se-chip warn" title="The songs finish at 07:00">ends 07:00 <small>· the length of “Old tape” can’t be read<\/small>/);
  // the Pi could not say (an older Pi, no connection): no start is made up
  p.env.seItem.card = 'main'; p.draw(); p.asked[4].answer({ ok: false, error: 'offline' }); await p.tick();
  assert.match(p.chips(), /ends 07:00 <small>· the start is worked out when you save<\/small>/);
  // no songs yet
  p.env.seItem.songs = []; p.draw();
  assert.match(p.chips(), /ends 07:00 <small>· add songs to see the start<\/small>/); assert.equal(p.asked.length, 5);

  // taking an end time out takes it out of both lists
  p.$('#seTimes').on.click({ target: { closest: () => ({ dataset: { t: '12:00' } }) } });
  assert.deepEqual(p.env.seItem.times, ['07:00']); assert.deepEqual(p.env.seItem.finish, ['07:00']);
  // back on “Starts at”: a time with “until”, as before
  p.$('#seTimeKind').on.click({ target: { closest: () => ({ dataset: { k: 'start' } }) } });
  assert.equal(p.$('#seUntilBox').hidden, false);
  p.$('#seTime').value = '18:00'; p.$('#seUntil').value = '18:30'; p.$('#seTimeAdd').onclick();
  assert.deepEqual(p.env.seItem.times, ['07:00', '18:00']); assert.deepEqual(p.env.seItem.finish, ['07:00']); assert.deepEqual(p.env.seItem.ends, { '18:00': '18:30' });
  assert.match(p.chips(), /<span class="se-chip" title="From 18:00 until 18:30">18:00 – 18:30<\/span>/);
  // an end time made a start again by adding it as one
  p.$('#seTime').value = '07:00'; p.$('#seTimeAdd').onclick();
  assert.deepEqual(p.env.seItem.finish, []);
});

test('schedule editor: a YouTube live can’t use “Ends at”; Save sends the end times and waits for the Pi', async () => {
  // a channel's live page has no length: the page says the Pi's words at once
  const live = editorPage({ ...bell(), songs: [{ path: 'https://www.youtube.com/@ch/live', name: 'Ch — live' }], times: [], finish: [] });
  live.draw();
  live.$('#seTimeKind').on.click({ target: { closest: () => ({ dataset: { k: 'end' } }) } });
  live.$('#seTime').value = '07:00'; live.$('#seTimeAdd').onclick();
  assert.deepEqual(live.toasts, [['A YouTube live has no length, so it can’t use “Ends at” — use “Starts at” with “until”', true]]);
  assert.deepEqual(live.env.seItem.times, []); assert.deepEqual(live.env.seItem.finish, []);
  // (a live added to a schedule that has an end time already: its chip says why it can't be saved)
  live.env.seItem.times = ['07:00']; live.env.seItem.finish = ['07:00']; live.draw();
  assert.match(live.chips(), /<span class="se-chip warn"[^>]*>ends 07:00 <small>· a YouTube live has no length<\/small>/);
  assert.match(read('server/audio/scheduler.js'), /A YouTube live has no length, so it can’t use “Ends at” — use “Starts at” with “until”/, 'the Pi’s own words');

  // Save: finish = the end times; such a time has no “until”; the button waits (the Pi reads the lengths first)
  const p = editorPage({ ...bell(), times: ['07:00', '18:00', '21:00'], finish: ['07:00', '09:99'], ends: { '07:00': '07:30', '18:00': '18:30' } });
  p.$('#seName').value = 'Bell'; p.$('#seEnabled').checked = true;
  const saving = p.$('#seSave').onclick();
  assert.equal(p.$('#seSave').disabled, true);
  p.$('#seSave').onclick();                               // (pressed again while it waits)
  assert.equal(p.asked.length, 1, 'not saved twice'); assert.equal(p.asked[0].name, 'scheduleSave');
  const item = p.asked[0].params.item;
  assert.deepEqual(item.finish, ['07:00'], 'only times of the schedule'); assert.deepEqual(item.ends, { '18:00': '18:30' }); assert.deepEqual(item.times, ['07:00', '18:00', '21:00']);
  p.asked[0].answer({ ok: true, id: 's1', msg: 'Saved “Bell” — next: today 06:55:00, to end at 07:00' }); await saving;
  assert.equal(p.$('#seSave').disabled, false); assert.deepEqual(p.toasts, ['Saved “Bell” — next: today 06:55:00, to end at 07:00']);
  // the Pi refuses (a length it can't read): its words are shown and the editor stays open
  const again = p.$('#seSave').onclick();
  p.asked[1].answer({ ok: false, error: '“Ends at” needs every song’s length — it can’t be read for “Old tape”' }); await again;
  assert.deepEqual(p.toasts[1], ['“Ends at” needs every song’s length — it can’t be read for “Old tape”', true]);
  assert.equal(p.calls.filter(c => c[0] === 'showSchedList').length, 1, 'only the save that worked went back to the list');
  assert.equal(p.$('#seSave').disabled, false);
  // a schedule with start times only is sent as it always was (no “finish”)
  const old = editorPage({ ...bell(), ends: { '07:00': '07:30' } });
  old.$('#seSave').onclick();
  assert.ok(!('finish' in old.asked[0].params.item)); assert.deepEqual(old.asked[0].params.item.ends, { '07:00': '07:30' });
  // the request for the lengths exists on the Pi, and is not behind the operator lock (it changes nothing)
  assert.match(read('server/audio/handlers.js'), /schedulePreview:/);
  assert.doesNotMatch(read('server/audio/lock.js'), /schedulePreview/);
});

test('“Ends at” in the list, in Coming up, in the queue and in the line of what plays now', () => {
  const clock = grab(js, 'let clockOff = 0', '// ---- tracks ----');
  // the Scheduler's list: the next time — when it ends and when its songs start
  const w = run(clock + grab(js, 'function whenText(n) {', '\nfunction renderSchedules()') + '; return { whenText, hmsShow, setNow: (n) => { clockOff = n - Date.now(); } };',
    { ST: {}, SYS: null, tzOk: (z) => z, DAYS: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] });
  w.setNow(new Date(2026, 11, 26, 6, 0).getTime());
  assert.equal(w.whenText({ date: '2026-12-26', time: '06:55', today: true, finish: true, ends: '07:00', start: '06:55:00' }), 'ends 07:00 · starts 06:55:00');
  assert.equal(w.whenText({ date: '2026-12-27', time: '06:55', finish: true, ends: '07:00', start: '06:55:00' }), 'tomorrow ends 07:00 · starts 06:55:00');
  assert.equal(w.whenText({ date: '2026-12-26', time: '07:00', today: true }), 'next 07:00', 'a start time: as before');
  assert.match(js, /esc\(next\.next\.today && !next\.next\.finish \? 'today ' \+ next\.next\.time : whenText\(next\.next\)\)/, 'Settings › Scheduler says it the same way');
  assert.match(js, /<div class="sub">\$\{esc\(it\.summary\)\}/, 'the Pi’s summary (“ends 07:00 · 12:00–12:30 …”) is shown as it comes');

  // Coming up
  const soon = (ST, over = {}) => {
    const box = { hidden: true, innerHTML: '', on: {}, addEventListener(t, fn) { this.on[t] = fn; } }, sent = [], menus = [];
    const env = standIns({ ST, SYS: null, tzOk: (z) => z, $: () => box, esc, icon: () => '', fmtTime: (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
      preTag: (s) => (s > 0 ? '<span class="sched-pre"></span>' : ''), lockIsOpen: () => true,
      q: (...a) => { sent.push(a); return Promise.resolve({ ok: true }); }, showMenu: (e, items) => menus.push(items), ...over }, []);
    run(clock + grab(js, 'var soonSig = null;', '// ---- History: the Play log') + '; return { renderSoon };', env).renderSoon();
    return { box, sent, menus, html: box.innerHTML.replace(/\s+/g, ' ') };
  };
  const end = { id: 's1', key: 's1 2026-12-26 07:00', name: 'Bell', time: '07:00', finish: true, start: '06:55:00', at: 1, mins: 12, main: true, pre: 3, after: 'resume', count: 2, songs: ['A', 'B'],
    list: [{ k: '/m/a.mp3', name: 'A', secs: 200 }, { k: '/m/b.mp3', name: 'B', secs: 100, skipped: true }] };
  let s = soon({ soon: [end] });
  assert.match(s.html, /<span class="soon-time"><b>06:55–07:00<\/b><small>in 12 min<\/small><\/span>/, 'from the start that was worked out to the end that was set');
  assert.match(s.html, /<div class="sub">Bell · 2 songs · ends 07:00, starts 06:55:00 · the music fades out just before the start and it plays here, then back to the song<\/div>/);
  assert.doesNotMatch(s.html, /sched-pre/, 'no “fade out before” tag: that is a setting of start times');
  // the lengths still being read: the start may still move
  s = soon({ soon: [{ ...end, pending: true }] });
  assert.match(s.html, /ends 07:00, starts 06:55:00 \(the songs’ lengths are still being read\)/);
  // the 12-hour clock
  s = soon({ clock12: true, soon: [end] });
  assert.match(s.html, /<b>6:55 AM–7:00 AM<\/b>/); assert.match(s.html, /ends 7:00 AM, starts 6:55:00 AM/);
  // on another sound card; skipped
  s = soon({ soon: [{ ...end, main: false, card: 'USB card', pre: 0 }, { ...end, key: 's1 2026-12-26 08:00', time: '08:00', start: '07:55:00', skipped: true }] });
  assert.match(s.html, /ends 07:00, starts 06:55:00 · plays on USB card, alongside the music/);
  assert.match(s.html, /<b>07:55–08:00<\/b><small>skipped<\/small>.*title="Play it after all, to end at 08:00"/);
  // a start time: nothing changed
  s = soon({ soon: [{ ...end, finish: undefined, start: undefined, until: '07:30' }] });
  assert.match(s.html, /<b>07:00–07:30<\/b>/); assert.match(s.html, /Bell · 2 songs · the music fades out from 3 s before, it plays here at the time, then back to the song/); assert.match(s.html, /sched-pre/);

  // its songs: skipping one makes the others start later — the titles and the answer say so
  const open = soon({ soon: [end] });
  open.box.on.click({ target: { closest: (q) => (q === '[data-sid]' ? { dataset: { sid: 's1', skey: end.key } } : q === '[data-soonopen]' ? {} : null) } });
  const songs = open.box.innerHTML.replace(/\s+/g, ' ');
  assert.match(songs, /data-songskip title="Don’t play this song this time — the others start later, to end at 07:00"/);
  assert.match(songs, /data-songon title="Play it this time after all"/);
  const row = { dataset: { sid: 's1', skey: end.key } }, song = { dataset: { k: '/m/a.mp3' }, querySelector: () => ({ textContent: 'A' }) };
  open.box.on.click({ target: { closest: (q) => (q === '[data-sid]' ? row : q === '[data-k]' ? song : q === '[data-songskip]' ? {} : null) } });
  assert.deepEqual(open.sent[0], ['soonSkip', { key: end.key, song: '/m/a.mp3', skip: true }, { okMsg: '“A” will not play this time — the others start later, to end at 07:00' }]);
  // Skip › this time: named by its end
  open.box.on.click({ target: { closest: (q) => (q === '[data-sid]' ? row : q === '[data-skip]' ? { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) } : null) } });
  assert.equal(open.menus[0][0].label, 'Skip this time (only the one that ends at 07:00)'); assert.equal(open.menus[0][1].label, 'Skip today (all its times today)');

  // the queue row of its songs, and the line of what plays now
  const sub = run(grab(js, 'function queueSub(t) {', '// B: the time each entry should start') + '; return queueSub;', { icon: () => '', esc, isYt: () => false });
  assert.equal(sub({ sched: { name: 'Bell', time: '07:00', finish: true } }), ' Scheduled to end at 07:00 · Bell · leaves the queue when done');
  assert.equal(sub({ sched: { name: 'Bell', time: '07:00' } }), ' Scheduled 07:00 · Bell · leaves the queue when done');
  const now = (ST, Q = []) => { const box = { hidden: true, innerHTML: '' }, b = { classList: { toggle() {} } };
    run(grab(js, 'var schedNowWas =', "$('#schedNowBox').addEventListener('click'") + '; schedShowNow();', { ST, Q, curIndex: () => 0, $: (q) => (q === '#schedNowBox' ? box : b), icon: () => '', esc }); return box.innerHTML; };
  // (the state's “sched” has only the name and the time: the playing row of the queue says that it is an end time)
  assert.match(now({ sched: { name: 'Bell', time: '07:00' } }, [{ id: 'q1', sched: { name: 'Bell', time: '07:00', finish: true } }]), /Playing scheduled “Bell” \(ends 07:00\) on the player’s sound card/);
  assert.match(now({ sched: { name: 'Bell', time: '07:00' } }, [{ id: 'q1', sched: { name: 'Bell', time: '07:00' } }]), /Playing scheduled “Bell” \(07:00\) on the player’s sound card/);
  assert.match(now({ sched: { name: 'Bell', time: '07:00' } }), /Playing scheduled “Bell” \(07:00\) on the player’s sound card/);
  assert.match(now({ schedAlong: { name: 'Bell', title: 'A', time: '07:00', finish: true, card: 'USB card' } }), /Playing “A” \(Bell, ends 07:00\) on USB card, alongside the music/);
  // the Timeline: the Pi's own words for the row (“… · ends 07:00 · starts 06:55:00”) are printed under its name
  assert.match(js, /\$\{x\.sub \? `<div class="sub">\$\{esc\(x\.sub\)\}<\/div>` : ''\}/);
  assert.match(read('server/audio/timeline.js'), / · ends \$\{P\.hmShow\(s\.time\)\} · starts \$\{P\.clockFmt\(s\.at, true\)\}/);
});

// ================= the Recorder: “New file” and “Warn when no sound comes in” (contract: recorder-options.md) =================
const hms = (s) => { s = Math.max(0, Math.floor(s || 0)); const p = (n) => String(Math.floor(n)).padStart(2, '0'); return `${p(s / 3600)}:${p((s % 3600) / 60)}:${p(s % 60)}`; };
// a pretend page for the Recorder's code: every element keeps what is put into it, and the classes switched on it
function recPage(code, over) {
  const els = {}, calls = [];
  const $ = (s) => (els[s] ||= { value: '', hidden: false, disabled: false, checked: false, textContent: '', innerHTML: '', title: '', dataset: {}, on: {}, cls: new Set(), style: {},
    classList: { toggle(c, v) { if (v) els[s].cls.add(c); else els[s].cls.delete(c); } }, addEventListener(t, fn) { this.on[t] = fn; }, focus() {} });
  const env = standIns({ $, esc, icon: () => '', svg: () => '', document: { activeElement: null }, hmsOf: hms, msOf: (s) => (s >= 3600 ? hms(s) : hms(s).slice(3)),
    sizeWords: (b) => `${Math.round(b / 1048576)} MB`, clockFmt: (ms) => new Date(ms).toISOString().slice(11, 16), setSelect: (sel, v) => { sel.value = String(v); }, ...over }, calls);
  return { $, env, calls, f: run(code, env) };
}

test('Settings › Recording: “New file” (one file at first) and “Warn when no sound comes in” (after a minute at first)', async () => {
  // the two rows, beside the old ones — between the markers and the file name; the desktop's words
  const sec = grab(html, '<h4>Recording</h4>', '<h4>Phone, tablet and Companion</h4>');
  assert.match(sec, /id="recMarkListSet">[\s\S]*<label class="set-row">New file\s*<select id="recSplitSet">\s*<option value="0">One file for the whole recording<\/option><option value="15">Every 15 minutes<\/option><option value="30">Every 30 minutes<\/option><option value="60">Every hour, on the hour<\/option><option value="120">Every 2 hours<\/option><option value="240">Every 4 hours<\/option>\s*<\/select>\s*<\/label>\s*<div class="set-note">A long recording is easier to use in parts\. The new file begins by the clock \(every hour: at 7:00, 8:00, 9:00 …\), and nothing is lost between two files\.<\/div>/);
  assert.match(sec, /<label class="set-row">Warn when no sound comes in\s*<select id="recSilenceSet">\s*<option value="0">Never<\/option><option value="30">After 30 seconds<\/option><option value="60" selected>After a minute<\/option><option value="120">After 2 minutes<\/option><option value="300">After 5 minutes<\/option>\s*<\/select>\s*<\/label>\s*<div class="set-note">It goes on recording, and says that it hears nothing: a cable is out, the mixer is off, or the wrong input is chosen\. The drive is watched too: with less than 500 MB free the recording is stopped and saved, so the file is never broken\.<\/div>\s*<div class="set-row inline rec-name-row">File name starts with/);
  for (const old of ['recSourceSet', 'recFormatSet', 'recKbpsSet', 'recMonoSet', 'recConfirmSet', 'recMarkListSet', 'recPrefixSet', 'recFolderSet', 'recChooseSet']) assert.ok(sec.includes(`id="${old}"`), `${old} is still there`);
  assert.match(js, /\['#recSplitSet', 'split parts hourly every hour long'\], \['#recSilenceSet', 'silence quiet alarm'\]/, 'found with “Find a setting…”');

  const sent = [];
  const p = recPage(grab(js, 'function recSetShow() {', '// ---------------- with every state from the Pi') + '; return { recSetShow };',
    { REC: null, q: (...a) => { sent.push(a); return Promise.resolve({ ok: true, settings: { format: 'mp3', kbps: 192, split: 120, silence: 60 } }); } });
  // what the Pi says (recInfo): its own lists, and what is chosen
  p.env.REC = { settings: { format: 'mp3', kbps: 192, split: 60, silence: 0 }, inputs: [{ id: 'hw:1', label: 'USB mic' }], chosenOk: true, folder: '/rec', free: 300 * 1048576, minFree: 524288000,
    splitList: [{ value: 0, label: 'One file for the whole recording' }, { value: 60, label: 'Every hour, on the hour' }], silenceList: [{ value: 0, label: 'Never' }, { value: 60, label: 'After a minute' }] };
  p.f.recSetShow();
  assert.equal(p.$('#recSplitSet').innerHTML, '<option value="0">One file for the whole recording</option><option value="60">Every hour, on the hour</option>');
  assert.equal(p.$('#recSplitSet').value, '60'); assert.equal(p.$('#recSilenceSet').value, '0');
  assert.match(p.$('#recSizeSetNote').textContent, /Free in the folder: 300 MB — too little to record \(at least 500 MB\)\.$/, 'the Pi’s own limit');
  // an older Pi (no lists, the two settings unknown): the page's own choices stay, at one file / a minute
  p.$('#recSplitSet').innerHTML = 'the page’s own'; p.env.REC = { settings: { format: 'mp3' }, inputs: [], free: 100 * 1048576 };
  p.f.recSetShow();
  assert.equal(p.$('#recSplitSet').innerHTML, 'the page’s own'); assert.equal(p.$('#recSplitSet').value, '0'); assert.equal(p.$('#recSilenceSet').value, '60');
  assert.match(p.$('#recSizeSetNote').textContent, /at least 200 MB/);
  // a choice goes to the Pi as recSettings { split } / { silence } (locked there, as the Recorder's other settings)
  p.$('#recSplitSet').on.change({ target: { value: '120' } }); p.$('#recSilenceSet').on.change({ target: { value: '0' } });
  assert.deepEqual(sent.map(a => a.slice(0, 2)), [['recSettings', { split: 120 }], ['recSettings', { silence: 0 }]]);
  await new Promise((r) => setImmediate(r));
  assert.equal(p.env.REC.settings.split, 120, 'what the Pi answered is what is shown');
  assert.match(read('server/audio/recorder.js'), /split/); assert.match(read('server/audio/recorder.js'), /silence/);
});

test('the Recorder while it records in parts, or hears nothing: the clocks, the status line, the red button', () => {
  const now = Date.UTC(2026, 11, 26, 9, 2, 5);
  const page = (rec, REC = { settings: { format: 'mp3', kbps: 192, split: rec ? rec.split : 0 }, inputs: [{ id: 'hw:1', label: 'USB mic' }], chosenOk: true, folder: '/rec' }) => {
    const p = recPage(grab(js, 'var REC = null;', '// the last recordings on the Pi') + '; REC = info; recShow(); return {};', { ST: { rec }, info: REC, srvNow: () => now, stAt: 0, recMeterErr: '' });
    return { time: p.$('#recTime').textContent, top: p.$('#recBtnTime').textContent, status: p.$('#recStatus').textContent, warn: p.$('#recStatus').cls.has('warn'), quiet: p.$('#recBtn').cls.has('rec-quiet'), title: p.$('#recBtn').title, sum: p.$('#recSum').innerHTML };
  };
  // one file (as it always was)
  let v = page({ on: true, file: 'Rec 2026-12-26 07-00-00.mp3', secs: 7325, secsAt: now, bytes: 50 * 1048576, part: 1, allSecs: 7325, split: 0, nextFileAt: 0 });
  assert.equal(v.time, '02:02:05'); assert.equal(v.top, '02:02:05');
  assert.equal(v.status, 'Recording — Rec 2026-12-26 07-00-00.mp3 · about 50 MB'); assert.equal(v.warn, false); assert.equal(v.quiet, false);
  assert.doesNotMatch(v.sum, /a new file/);
  // a new file every hour: the third file, 2 minutes in — the clocks show the whole recording, the line says which file and when the next begins
  v = page({ on: true, file: 'Rec 2026-12-26 09-00-00.mp3', secs: 125, secsAt: now, bytes: 2 * 1048576, part: 3, allSecs: 7325, split: 60, nextFileAt: Date.UTC(2026, 11, 26, 10, 0, 0) });
  assert.equal(v.time, '02:02:05', 'not back at 0:00 with the new file'); assert.equal(v.top, '02:02:05');
  assert.equal(v.status, 'Recording — Rec 2026-12-26 09-00-00.mp3 (file 3, the next begins at 10:00) · about 2 MB');
  assert.match(v.sum, /MP3 192 kbps · a new file every hour<\/div>/);
  // it records, but nothing comes in: said in the line (in red), on the top bar's button (amber) and in its tooltip
  v = page({ on: true, file: 'Rec.mp3', secs: 90, secsAt: now, part: 1, allSecs: 90, split: 0, quiet: true, silence: 60 });
  assert.equal(v.status, 'It records, but no sound comes in — Rec.mp3'); assert.equal(v.warn, true); assert.equal(v.quiet, true);
  assert.match(v.title, /^It records, but no sound comes in — Rec\.mp3/);
  assert.match(css, /\.rec-btn\.rec-on\.rec-quiet \{ background: rgba\(245, 166, 35, \.26\);/);
  // the sound is back; nothing records
  v = page({ on: true, file: 'Rec.mp3', secs: 95, secsAt: now, part: 1, allSecs: 95, split: 0, quiet: false });
  assert.equal(v.status, 'Recording — Rec.mp3'); assert.equal(v.warn, false); assert.equal(v.quiet, false);
  v = page(null);
  assert.equal(v.status, 'Ready — the meters show the sound coming in'); assert.equal(v.time, '00:00:00');
  // the words for the summary
  const w = run(grab(js, 'const recSplitWords =', 'const recLeft =') + '; return recSplitWords;', {});
  assert.deepEqual([0, 15, 30, 60, 120, 240].map(w), ['one file', 'a new file every 15 min', 'a new file every 30 min', 'a new file every hour', 'a new file every 2 hours', 'a new file every 4 hours']);
  // the phone remote's small red line: the whole recording's time, and the warning
  const phone = run(grab(pjs, '// (a recording in parts — “New file”', 'function renderExtras() {') + '; return recSecsNow;', { srvMs: () => now, stAt: 0 });
  assert.equal(phone({ secs: 125, allSecs: 7325, secsAt: now }), 7325); assert.equal(phone({ secs: 125, secsAt: now }), 125); assert.equal(phone({ secs: 125, allSecs: 7325, secsAt: now - 5000 }), 7330);
  assert.equal(phone({ secs: 125, allSecs: 7325, secsAt: now - 5000, paused: true }), 7325);
  assert.match(pjs, /\$\('#recT'\)\.textContent = \(rec\.quiet \? 'No sound comes in · ' : rec\.paused \? 'Paused · ' : 'Recording · '\) \+ fmt\(recSecsNow\(rec\)\);/);
});

// ================= the song playing now, as text — for OBS and other programs (contract: now-text.md) =================
test('Settings: “Give the song playing now as text” — off at first; the words, the two addresses with Copy, the file, the warning', async () => {
  // its rows: under “Even out loudness” (which stays), the desktop's words
  const sec = grab(html, '<h4>Extra features</h4>', '<h4>YouTube</h4>');
  assert.match(sec, /id="levelingSet"> Even out loudness[^<]*<\/label>\s*<!--[^>]*-->\s*<label class="set-row check"><input type="checkbox" id="nowOn"> Give the song playing now as text \(for OBS and other programs\)<\/label>\s*<div id="nowBox" class="now-box" hidden>/);
  assert.doesNotMatch(sec, /id="nowOn"[^>]*checked/, 'off at first');
  assert.match(sec, /<label class="set-row">It says <input type="text" id="nowText" maxlength="200"[^>]*placeholder="\{song\}"><\/label>\s*<label class="set-row">When nothing plays <input type="text" id="nowIdle" maxlength="200"[^>]*placeholder="\(empty\)"><\/label>/);
  assert.match(sec, /<div>Also write it into a file<\/div><div class="sub" id="nowFile"><\/div><\/div><button id="nowChoose"[^>]*>Choose…<\/button><button id="nowNoFile"[^>]*hidden>No file<\/button>/);
  assert.ok(sec.includes('<div class="set-note">The text changes the moment another song starts. In OBS: add a source “Browser” and give it the page’s address — or a source “Text”, tick “Read from file” and choose the file “Now playing.txt” on the NAS. In “It says” you can use {song} (the song’s name), {next} (the song after it), {folder} (its folder) and {start} (the time it started) — for example: Now: {song} · Next: {next}</div>'));
  assert.match(js, /\['#nowOn', 'obs vmix now playing title txt stream text file browser source'\]/);
  assert.match(js, /showRemote\(\); recSetFill\(\); lockRead\(\); nowLoad\(\);/, 'asked for when Settings opens');
  assert.match(js, /stopAtShow\(\); annShow\(\); transShow\(\); recShow\(\); nowState\(\);/);

  const info = (over = {}) => ({ ok: true, settings: { on: false, text: '{song}', idle: '', folder: '', ...over.settings }, words: 'Morning Song', path: '/audio/api/now.txt', page: '/audio/api/now.html', file: '', fileName: 'Now playing.txt', bad: '', ...over, ...(over.settings ? { settings: { on: false, text: '{song}', idle: '', folder: '', ...over.settings } } : {}) });
  const sent = [], toasts = [], picked = [];
  let answer = info(), pick = '/media/nas/OBS';
  const p = recPage(grab(js, '// ---------------- Settings › Extra features: the song playing now as text', '// ---------------- with every state from the Pi') + '; return { nowLoad, nowShow, nowState, get NOW() { return NOW; } };', {
    ST: {}, location: { origin: 'http://192.168.1.50:8080' }, remoteUrls: () => ({ key: 'my key' }),
    q: (name, params, quiet) => { sent.push([name, params, quiet]); return Promise.resolve(typeof answer === 'function' ? answer(name, params) : answer); },
    pickFolder: (o) => { picked.push(o); return Promise.resolve(pick); }, copyText: () => Promise.resolve(true), toast: (m, bad) => toasts.push([m, !!bad]), setTimeout: (fn) => fn(),
  });
  const tick = () => new Promise((r) => setImmediate(r));
  // Settings opens: asked quietly; off — the box stays shut
  await p.f.nowLoad();
  assert.deepEqual(sent, [['nowOut', {}, true]]);
  assert.equal(p.$('#nowOn').checked, false); assert.equal(p.$('#nowBox').hidden, true); assert.equal(p.$('#nowOn').disabled, false);
  // ticked: goes to the Pi (not quiet: the Pi's own words are the toast); the box opens with what the Pi answers
  answer = info({ settings: { on: true }, msg: 'The song playing now is given as text' });
  p.$('#nowOn').on.change({ target: { checked: true } }); await tick();
  assert.deepEqual(sent[1], ['nowOutSet', { on: true }, undefined]);
  assert.equal(p.$('#nowOn').checked, true); assert.equal(p.$('#nowBox').hidden, false);
  assert.equal(p.$('#nowText').value, '{song}'); assert.equal(p.$('#nowIdle').value, '');
  assert.equal(p.$('#nowWords').textContent, 'It says now: Morning Song');
  // the two addresses: this page's own origin, the Pi's path, the remote key (escaped) — each with Copy
  const links = p.$('#nowLinks').innerHTML;
  assert.match(links, /<code>http:\/\/192\.168\.1\.50:8080\/audio\/api\/now\.html\?k=my%20key<\/code><button data-nowcopy="http:\/\/192\.168\.1\.50:8080\/audio\/api\/now\.html\?k=my%20key">Copy<\/button>/);
  assert.match(links, /<code>http:\/\/192\.168\.1\.50:8080\/audio\/api\/now\.txt\?k=my%20key<\/code>/);
  assert.match(links, /The address holds the remote key: after the key is changed, give OBS the new address\./);
  assert.match(p.$('#nowFile').textContent, /^No file — the addresses above are enough for OBS\./); assert.equal(p.$('#nowNoFile').hidden, true); assert.equal(p.$('#nowBad').hidden, true);
  await p.$('#nowLinks').on.click({ target: { closest: () => ({ dataset: { nowcopy: 'x' } }) } });
  assert.deepEqual(toasts.pop(), ['Address copied — paste it in OBS', false]);
  // the words typed
  answer = info({ settings: { on: true, text: 'Now: {song} · Next: {next}', idle: 'Silence' }, words: 'Now: Morning Song · Next: Evening Song' });
  p.$('#nowText').on.change({ target: { value: '  Now: {song} · Next: {next} ' } }); await tick();
  p.$('#nowIdle').on.change({ target: { value: 'Silence' } }); await tick();
  assert.deepEqual(sent.slice(2).map(a => a.slice(0, 2)), [['nowOutSet', { text: 'Now: {song} · Next: {next}' }], ['nowOutSet', { idle: 'Silence' }]]);
  assert.equal(p.$('#nowWords').textContent, 'It says now: Now: Morning Song · Next: Evening Song');
  // a folder: the usual chooser; the file's whole name is shown, “No file” appears; a folder that can't be written: the warning
  answer = info({ settings: { on: true, folder: '/media/nas/OBS' }, file: '/media/nas/OBS/Now playing.txt', bad: 'The file could not be written: EACCES' });
  await p.$('#nowChoose').onclick();
  await tick();
  assert.equal(picked[0].title, 'The folder for “Now playing.txt”');
  assert.deepEqual(sent.at(-1).slice(0, 2), ['nowOutSet', { folder: '/media/nas/OBS' }]);
  assert.equal(p.$('#nowFile').textContent, '/media/nas/OBS/Now playing.txt'); assert.equal(p.$('#nowNoFile').hidden, false);
  assert.equal(p.$('#nowBad').hidden, false); assert.equal(p.$('#nowBad').textContent, 'The file could not be written: EACCES');
  // the chooser closed without a folder: nothing is sent
  pick = null; const n = sent.length; await p.$('#nowChoose').onclick(); await tick(); assert.equal(sent.length, n);
  // “No file”
  answer = info({ settings: { on: true } });
  p.$('#nowNoFile').onclick(); await tick();
  assert.deepEqual(sent.at(-1).slice(0, 2), ['nowOutSet', { folder: '' }]); assert.equal(p.$('#nowNoFile').hidden, true);
  // refused (the PIN not given): the tick goes back to what the Pi has
  answer = { ok: false, cancelled: true };
  p.$('#nowOn').checked = false; p.$('#nowOn').on.change({ target: { checked: false } }); await tick();
  assert.equal(p.$('#nowOn').checked, true, 'still on'); assert.equal(p.$('#nowBox').hidden, false);
  // another song, Settings open: the words are asked for again (once for each change)
  answer = info({ settings: { on: true }, words: 'Evening Song' });
  p.$('#settingsModal').hidden = false;
  const before = sent.length;
  p.env.ST = { currentId: 'q2', index: 1, playing: true }; p.f.nowState(); await tick();
  p.f.nowState(); await tick();
  assert.equal(sent.length, before + 1); assert.deepEqual(sent.at(-1), ['nowOut', {}, true]);
  assert.equal(p.$('#nowWords').textContent, 'It says now: Evening Song');
  // nothing plays, and no words for it
  answer = info({ settings: { on: true }, words: '' }); await p.f.nowLoad();
  assert.equal(p.$('#nowWords').textContent, 'It says nothing now (nothing plays, and “When nothing plays” is empty).');
  // a Pi that does not know it yet: the tick can't be set, and says why
  answer = { ok: false, error: 'unknown request' }; await p.f.nowLoad();
  assert.equal(p.$('#nowOn').disabled, true); assert.equal(p.$('#nowOn').title, 'This Pi can’t do this yet — update the Pi.'); assert.equal(p.$('#nowBox').hidden, true); assert.equal(p.$('#nowOn').checked, false);
  // the Pi's side of the contract is there
  const srv = read('server/audio/now-text.js');
  assert.match(srv, /nowOut\(\)/); assert.match(srv, /nowOutSet\(p\)/); assert.match(srv, /path: '\/audio\/api\/now\.txt', page: '\/audio\/api\/now\.html'/);
});

// ================= Scheduler: “When its time comes” — wait for the playing song (contract: soft-wait.md) =================
test('schedule editor: “When its time comes” — “Start at the time” at first; a wait takes the place of “fade out before”', async () => {
  // the row: above “fade out before” (which stays), the desktop's words, “Start at the time” first
  assert.match(html, /<div id="sePreBox">\s*<!--[^>]*-->\s*<label class="set-row">When its time comes <select id="seSoft"><option value="0">Start at the time — the playing song fades out<\/option><option value="-1">Wait until the playing song has ended<\/option><option value="5">Wait for the playing song — 5 minutes at most<\/option><option value="10">Wait for the playing song — 10 minutes at most<\/option><option value="15">Wait for the playing song — 15 minutes at most<\/option><option value="30">Wait for the playing song — 30 minutes at most<\/option><option value="60">Wait for the playing song — an hour at most<\/option><\/select><\/label>\s*<div class="set-note">“Wait until the playing song has ended”: the song is not cut off; the scheduled songs play right after it, a little later than the time\. With “… at most”, they cut in when the song is still playing after so many minutes\. When nothing is playing, they start at the time\. A YouTube live has no end: it is not waited for\. An “Ends at” time always starts by itself, so that it can end on time\.<\/div>\s*<div class="set-note" id="seSoftFin" hidden><\/div>\s*<label class="set-row check se-pre"><input type="checkbox" id="sePreOn">/);

  // a schedule as it always was: starts at the time, “fade out before” is there with its tick
  const p = editorPage({ ...bell(), fadeBefore: 10 });
  p.env.sePreSecs = () => 10;
  p.draw();
  assert.equal(p.$('#seSoft').value, '0'); assert.equal(p.$('.se-pre').hidden, false); assert.equal(p.$('#sePreOn').checked, true); assert.equal(p.$('#seSoftFin').hidden, true);
  assert.match(p.$('#seCardNote').textContent, /^From 10 s before its time the music fades out, and the scheduled songs start exactly at the time, at the volume set here — shown in amber/);
  // “Wait until the playing song has ended”: the fade row is put away, the note says what happens
  p.$('#seSoft').on.change({ target: { value: '-1' } });
  assert.equal(p.env.seItem.soft, -1); assert.equal(p.$('#seSoft').value, '-1'); assert.equal(p.$('.se-pre').hidden, true); assert.equal(p.$('#sePreOn').checked, false);
  assert.match(p.$('#seCardNote').textContent, /^At its time the playing song plays to its end first, then the scheduled songs play at the volume set here — shown in amber/);
  // “… 10 minutes at most”; Save sends soft, and no fade before
  p.$('#seSoft').on.change({ target: { value: '10' } });
  assert.match(p.$('#seCardNote').textContent, /^At its time the playing song plays to its end first \(10 minutes at most\), then the scheduled songs play/);
  p.$('#seSave').onclick();
  assert.equal(p.asked.at(-1).name, 'scheduleSave'); assert.equal(p.asked.at(-1).params.item.soft, 10); assert.equal(p.asked.at(-1).params.item.fadeBefore, 0);
  p.asked.at(-1).answer({ ok: false, cancelled: true }); await p.tick();
  // an “Ends at” time among its times: said under the choice (that time starts by itself)
  p.env.seItem.times = ['07:00', '18:00']; p.env.seItem.finish = ['18:00']; p.draw();
  assert.equal(p.$('#seSoftFin').hidden, false); assert.equal(p.$('#seSoftFin').textContent, 'Not for the “Ends at” time (18:00): it starts by itself, to end on time.');
  p.env.seItem.finish = ['07:00', '18:00']; p.draw();
  assert.equal(p.$('#seSoftFin').textContent, 'Not for the “Ends at” times (07:00, 18:00): they start by themselves, to end on time.');
  p.env.seItem.finish = [];
  // back to “Start at the time”: the fade row and its tick are back, Save sends no soft
  p.$('#seSoft').on.change({ target: { value: '0' } });
  assert.equal(p.env.seItem.soft, 0); assert.equal(p.$('.se-pre').hidden, false); assert.equal(p.$('#sePreOn').checked, true, 'the seconds were kept'); assert.equal(p.$('#seSoftFin').hidden, true);
  p.$('#seSave').onclick();
  assert.ok(!('soft' in p.asked.at(-1).params.item)); assert.equal(p.asked.at(-1).params.item.fadeBefore, 10);
  // another sound card (the songs play alongside the music): the choice is not offered — what was chosen is kept
  const other = editorPage({ ...bell(), card: 'hw:2', soft: 15 });
  other.draw();
  assert.equal(other.$('#sePreBox').hidden, true); assert.equal(other.$('#seSoftFin').hidden, true);
  assert.match(other.$('#seCardNote').textContent, /^They play on this sound card alongside the music/);
  other.$('#seSave').onclick();
  assert.equal(other.asked.at(-1).params.item.soft, 15);
  // a value the Pi does not know is read as “Start at the time”
  const odd = editorPage({ ...bell(), soft: 7 }); odd.draw();
  assert.equal(odd.$('#seSoft').value, '0'); assert.equal(odd.$('.se-pre').hidden, false);
  // the Pi's side
  assert.match(read('server/audio/scheduler.js'), /const soft = SOFT\.includes\(\+x\.soft\) \? \+x\.soft : 0;/);
});

test('“When its time comes” in the list, in Coming up and in the Scheduler’s line of what plays now', () => {
  // the list: a small mark beside the name (only on the player's card)
  const tag = run(grab(js, 'const SOFT_LIST =', 'function seLengthAsk()') + grab(js, '// a schedule that lets the playing song end first', 'function preTag(secs, card) {') + '; return softTag;', { DEV: { out: 'hw:0' } });
  assert.equal(tag({ soft: -1, card: 'main' }), '<span class="sched-pre" title="At its time the playing song plays to its end first, then the scheduled songs play">⌛ after the song</span>');
  assert.match(tag({ soft: 10 }), /title="At its time the playing song plays to its end first, then the scheduled songs play — after 10 minutes they cut in">⌛ after the song</);
  assert.match(tag({ soft: 5, card: 'hw:0' }), /after the song/, 'the player’s card by its own name');
  assert.equal(tag({ soft: 5, card: 'hw:2' }), ''); assert.equal(tag({ card: 'main' }), ''); assert.equal(tag({ soft: 0 }), ''); assert.equal(tag({ soft: 3 }), '');
  assert.match(js, /\$\{preTag\(it\.fadeBefore, it\.card\)\}\$\{softTag\(it\)\}<\/div>/);

  // Coming up: the words the contract gives
  const clock = grab(js, 'let clockOff = 0', '// ---- tracks ----');
  const soon = (row) => {
    const box = { hidden: true, innerHTML: '', on: {}, addEventListener(t, fn) { this.on[t] = fn; } };
    const env = standIns({ ST: { soon: [row] }, SYS: null, tzOk: (z) => z, $: () => box, esc, icon: () => '', fmtTime: (s) => String(s), preTag: (s) => (s > 0 ? '<span class="sched-pre"></span>' : ''), lockIsOpen: () => true }, []);
    run(clock + grab(js, 'var soonSig = null;', '// ---- History: the Play log') + '; return { renderSoon };', env).renderSoon();
    return box.innerHTML.replace(/\s+/g, ' ');
  };
  const row = { id: 's1', key: 's1 2026-12-26 19:00', name: 'Evening', time: '19:00', at: 1, mins: 3, main: true, after: 'resume', count: 1, songs: ['A'], list: [{ k: '/m/a.mp3', name: 'A', secs: 200 }] };
  assert.match(soon({ ...row, soft: -1 }), /it plays here after the song playing then(?! \()/);
  assert.match(soon({ ...row, soft: 10 }), /it plays here after the song playing then \(10 min later at most\)/);
  assert.match(soon(row), /the music fades out and it plays here/, 'a schedule that starts at the time: as before');
  assert.match(soon({ ...row, pre: 8 }), /the music fades out from 8 s before, it plays here at the time/);

  // the Scheduler's line: a schedule whose time has come and that waits for the song (status.softWait) — Stop calls it off
  const now = (ST) => { const box = { hidden: true, innerHTML: '' }, b = { classList: { toggle() {} } };
    run(grab(js, 'var schedNowWas =', "$('#schedNowBox').addEventListener('click'") + '; schedShowNow();', { ST, Q: [], curIndex: () => -1, $: (q) => (q === '#schedNowBox' ? box : b), icon: () => '', esc, clockFmt: (ms) => new Date(ms).toISOString().slice(11, 16) }); return box; };
  let b = now({ softWait: [{ id: 's1', name: 'Evening', time: '19:00', since: 1, until: 0, song: 'Long song' }] });
  assert.equal(b.hidden, false); assert.match(b.innerHTML, /<span>“Evening” \(19:00\) plays after the song that is playing<\/span><button id="schedStopBtn" class="text-btn">Stop<\/button>/);
  b = now({ softWait: [{ id: 's1', name: 'Evening', time: '19:00', since: 1, until: Date.UTC(2026, 11, 26, 19, 10) }] });
  assert.match(b.innerHTML, /“Evening” \(19:00\) plays after the song that is playing — at 19:10 at the latest/);
  assert.equal(now({ softWait: [] }).hidden, true); assert.equal(now({}).hidden, true, 'an older Pi: nothing');
  // the Pi's Stop calls a waiting schedule off, and its state says who waits
  const pl = read('server/audio/player.js');
  assert.match(pl, /softWait: this\.softList\.map\(h => \(\{ id: h\.item\.id, name: h\.title, time: h\.label, since: h\.since, until: h\.until/);
  assert.match(pl, /called off while it waited \(Scheduler › Stop\)/);
});

// ================= Settings › Backup: the backup holds every setting of this Pi (contract: backup.md) =================
test('Settings › Backup says what the backup holds, and what a restore keeps; the Pi’s own words are the toast', async () => {
  const code = grab(js, '// what a backup holds', '// an SD card image being made');
  const page = (BK) => {
    const els = {}, asked = [], sent = [];
    const $ = (s) => (els[s] ||= { innerHTML: '', value: '', on: {}, addEventListener(t, fn) { this.on[t] = fn; }, click() {} });
    const env = standIns({ $, BK, KEY: 'k', esc, svg: () => '', fmtBytes: (n) => `${n} B`, confirmBox: (o) => { asked.push(o); return Promise.resolve(true); },
      q: (...a) => { sent.push(a); return Promise.resolve({ ok: true, key: 'k', all: true, msg: 'Backup restored — the player restarts with it; this page reconnects by itself' }); }, setTimeout: () => 0 }, []);
    const f = run(code + '; return { renderBackup };', env);
    f.renderBackup();
    return { $, asked, sent, html: $('#bkBox').innerHTML };
  };
  const bk = { hostDir: '//nas/backup/pi', time: '03:00', keep: 14, daily: true, backups: [{ name: 'pi_2026-12-25_0300.json', file: 'f1', host: 'pi', size: 10 }], host: 'pi', images: [], imageAuto: 'off', imageTime: '04:00', imageKeep: 2, nasShares: [] };
  // this version's Pi (holds: 'all'): the note of the contract, word for word
  const p = page({ ...bk, holds: 'all' });
  assert.match(p.html, /<b>Player backup<\/b> — every setting of this Pi, and the Scheduled songs<\/div>/);
  assert.ok(p.html.includes('<div class="set-note flush">The backup holds every setting of this Pi: the audio player’s and the video player’s queues, playlists, schedules and options, the TV screen and its schedules, the library folders, what this Pi does, the names and the orders. A restore keeps this Pi’s own NAS connections, backup settings and phone hotspot. The file saved to this computer holds no PIN: a restore from it keeps the PINs of this Pi.</div>'));
  // every button of before is still there
  for (const id of ['bkFolder', 'bkDaily', 'bkTime', 'bkAfter', 'bkKeep', 'bkNow', 'bkExport', 'bkImport', 'bkImgAuto', 'bkImgKeep', 'bkImgNow']) assert.ok(p.html.includes(`id="${id}"`), id);
  // Restore from the NAS: the question says what changes and what stays; the request is the same as before, not quiet (the Pi's msg is the toast)
  await p.$('#bkBox').on.click({ target: { closest: () => ({ dataset: { bkr: '0' } }) } });
  assert.equal(p.asked[0].detail, 'Every setting of this Pi becomes the backup’s — the audio player’s and the video player’s (a backup made by an older version holds the audio player’s only: the rest stays). Scheduled songs missing here are copied back from the NAS. This Pi’s NAS connections, backup settings and phone hotspot stay. The player restarts.');
  assert.deepEqual(p.sent, [['backupRestore', { file: 'f1' }]]);
  // Import from this computer: the file holds no PIN
  await p.$('#bkFile').on.change({ target: { files: [{ name: 'backup.json', text: () => Promise.resolve('{"app":"x"}') }] } });
  assert.match(p.asked[1].detail, /The file holds no PIN: this Pi’s PINs stay\. This Pi’s NAS connections, backup settings and phone hotspot stay\. The player restarts\.$/);
  assert.deepEqual(p.sent[1], ['backupImport', { data: { app: 'x' } }]);
  // an older Pi (no “holds”): the words of before
  const old = page(bk);
  assert.match(old.html, /<b>Player backup<\/b> — settings, schedules, playlists, favourites and the Scheduled songs<\/div>/); assert.doesNotMatch(old.html, /The backup holds every setting/);
  await old.$('#bkBox').on.click({ target: { closest: () => ({ dataset: { bkr: '0' } }) } });
  assert.equal(old.asked[0].detail, 'Settings, schedules, playlists and favourites become the backup’s; Scheduled songs missing here are copied back from the NAS. This Pi’s NAS connections and backup settings stay. The player restarts.');
  // the Pi says it
  assert.match(read('server/audio/backup.js'), /holds: this\.cfg\.rest \? 'all' : 'audio'/);
});

// ================= History › Print… (contract: print-log.md) =================
test('History › Print…: the dialog, what is asked of the Pi, and the page it opens in a new tab', async () => {
  // the button beside “Save as a text file” (which stays), and the dialog with the desktop's words
  assert.match(html, /<button id="schedLogSave"><i data-icon="download"><\/i><span>Save as a text file<\/span><\/button><button id="printBtn"[^>]*><i data-icon="print"><\/i><span>Print…<\/span><\/button><span class="play-export" id="playExport" hidden>/);
  const dlg = grab(html, '<div class="modal" id="printModal" hidden>', '<!-- right-click › Play at a specific time… -->');
  assert.match(dlg, /<span>Print a log<\/span>/);
  assert.match(dlg, /<label for="prKind">Log<\/label><select id="prKind"><option value="play">Everything played<\/option><option value="sched">Schedule log<\/option><\/select>/);
  assert.match(dlg, /<label for="prWhen">Days<\/label><select id="prWhen"><option value="today">Today<\/option><option value="yesterday">Yesterday<\/option><option value="week">This week<\/option><option value="month">This month<\/option><option value="last">Last month<\/option><option value="own">From – to…<\/option><\/select>/);
  assert.match(dlg, /<label for="prName">Name at the top<\/label><input type="text" id="prName" maxlength="120" placeholder="For example your centre or station"/);
  assert.match(dlg, /<span>Logo at the top<\/span><span class="pr-logo"><img id="prLogo" alt="Your logo" hidden><span class="sub" id="prLogoNo">None<\/span><button type="button" id="prLogoPick">Choose…<\/button><button type="button" id="prLogoOff" hidden>Remove<\/button>/);
  assert.match(dlg, /<input type="checkbox" id="prSongs" checked> Only the songs that played \(without notes and songs not played\)<\/label>\s*<label class="set-row check"><input type="checkbox" id="prTotals"> Each song’s total at the end<\/label>/);
  assert.match(dlg, /<button id="prCancel">Cancel<\/button><button id="prPrint" class="primary">Print or save as PDF…<\/button>/);
  assert.match(js, /\n  print: '<path /, 'the button’s icon');

  const sent = [], toasts = [], tabs = [];
  let answer = () => ({ ok: true }), popups = true;
  const p = recPage(grab(js, '// ---- History › Print… :', '// the schedule log changes as schedules run') + '; return { openPrint, prSmall };', {
    logKind: 'sched', KEY: 'my key', SCHED: { today: '2026-12-26' },
    q: (name, params, quiet) => { sent.push([name, params, quiet]); return Promise.resolve(answer(name, params)); },
    toast: (m, bad) => toasts.push([m, !!bad]), closeModal: (m) => { m.hidden = true; }, openModal: (s) => { p.$(s).hidden = false; },
    window: { open: (u, t) => { if (!popups) return null; const tab = { opened: [u, t], closed: false, close() { this.closed = true; }, location: { replace(x) { tab.url = x; } } }; tabs.push(tab); return tab; } },
  });
  p.$('#prSay').classList = { toggle() {} };
  p.$('#prLogo').removeAttribute = function () { this.src = ''; };
  p.$('#printModal').hidden = true; p.$('#prWhen').value = 'today'; p.$('#prSongs').checked = true;
  const tick = () => new Promise((r) => setImmediate(r));

  // Print… : the name and the logo are read from the Pi (quietly); the log is the tab that is shown
  answer = () => ({ ok: true, name: 'Our centre', logo: '', logoMax: 1048576 });
  await p.$('#printBtn').onclick();
  assert.deepEqual(sent[0], ['printHead', {}, true]);
  assert.equal(p.$('#printModal').hidden, false); assert.equal(p.$('#prKind').value, 'sched'); assert.equal(p.$('#prName').value, 'Our centre');
  assert.equal(p.$('#prPlayBox').hidden, true, 'the two ticks are for “Everything played” only'); assert.equal(p.$('#prDates').hidden, true);
  assert.equal(p.$('#prLogo').hidden, true); assert.equal(p.$('#prLogoNo').hidden, false); assert.equal(p.$('#prLogoOff').hidden, true);
  // “Everything played”, this week: the Pi looks first, then its page opens in the tab that the press opened
  p.$('#prKind').value = 'play'; p.$('#prWhen').value = 'week'; p.$('#prKind').onchange();
  assert.equal(p.$('#prPlayBox').hidden, false);
  answer = () => ({ ok: true, rows: 42, title: 'Songs played', path: '/audio/api/logprint.html', query: 'kind=play&days=week&songs=1&totals=0' });
  await p.$('#prPrint').onclick();
  assert.deepEqual(sent.at(-1), ['printLog', { kind: 'play', days: 'week', songs: true, totals: false }, true]);
  assert.deepEqual(tabs[0].opened, ['', '_blank']);
  assert.equal(tabs[0].url, '/audio/api/logprint.html?k=my%20key&kind=play&days=week&songs=1&totals=0&print=1');
  assert.equal(p.$('#printModal').hidden, true); assert.deepEqual(toasts.at(-1), ['The page is in a new tab — choose your printer there, or “Save as PDF”', false]);
  assert.equal(p.$('#prPrint').disabled, false);
  // “From – to…”: the two days show, with the Pi's today; no day → said, nothing asked; the wrong way round → put right
  p.$('#printModal').hidden = false; p.$('#prWhen').value = 'own'; p.$('#prWhen').onchange();
  assert.equal(p.$('#prDates').hidden, false); assert.equal(p.$('#prFrom').value, '2026-12-26'); assert.equal(p.$('#prTo').value, '2026-12-26');
  p.$('#prTo').value = ''; let n = sent.length;
  await p.$('#prPrint').onclick();
  assert.equal(sent.length, n); assert.equal(p.$('#prSay').textContent, 'Choose both days.'); assert.equal(p.$('#prSay').hidden, false); assert.equal(tabs.length, 1, 'no tab for it');
  p.$('#prFrom').value = '2026-12-20'; p.$('#prTo').value = '2026-12-01'; p.$('#prTotals').checked = true;
  // nothing in the log for these days: the tab is closed again, the Pi's words are shown, the dialog stays
  answer = () => ({ ok: false, error: 'Nothing is in the log for these days.' });
  await p.$('#prPrint').onclick();
  assert.deepEqual(sent.at(-1).slice(0, 2), ['printLog', { kind: 'play', days: 'own', from: '2026-12-01', to: '2026-12-20', songs: true, totals: true }]);
  assert.equal(tabs[1].closed, true); assert.equal(tabs[1].url, undefined); assert.equal(p.$('#prSay').textContent, 'Nothing is in the log for these days.'); assert.equal(p.$('#printModal').hidden, false);
  // a browser that stops new tabs: a link to the page instead
  popups = false;
  answer = () => ({ ok: true, rows: 3, path: '/audio/api/logprint.html', query: 'kind=play&days=own&from=2026-12-01&to=2026-12-20&songs=1&totals=1' });
  await p.$('#prPrint').onclick();
  assert.match(p.$('#prSay').innerHTML, /^This browser did not open a new tab\. <a href="\/audio\/api\/logprint\.html\?k=my%20key&amp;kind=play&amp;days=own&amp;from=2026-12-01&amp;to=2026-12-20&amp;songs=1&amp;totals=1&amp;print=1" target="_blank" rel="noopener">Open the page to print<\/a>$/);
  assert.equal(p.$('#printModal').hidden, false);
  // the name at the top: kept on the Pi (printHeadSet — the operator lock asks for the PIN there)
  answer = (name, q) => ({ ok: true, name: q.name, logo: '' });
  p.$('#prName').value = '  Radio Madhuban '; p.$('#prName').on.change(); await tick();
  assert.deepEqual(sent.at(-1), ['printHeadSet', { name: 'Radio Madhuban' }, true]); assert.equal(p.$('#prName').value, 'Radio Madhuban'); assert.equal(p.$('#prSay').hidden, true);
  // a logo: made small in the page (800 × 300 at most, PNG) before it goes to the Pi
  const drawn = [];
  const small = (w, h, ok = true) => run(grab(js, '// a picture made small before it goes to the Pi', '// (the name and the logo are changed on the Pi') + '; return prSmall;', {
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => drawn.push('freed') },
    Image: class { set src(v) { this.naturalWidth = w; this.naturalHeight = h; setImmediate(() => (ok ? this.onload() : this.onerror())); } },
    document: { createElement: () => ({ getContext: () => ({ drawImage: (i, x, y, cw, ch) => drawn.push([cw, ch]) }), toDataURL: (t) => 'data:' + t + ';base64,AAAA' }) },
  })({});
  assert.equal(await small(1600, 400), 'data:image/png;base64,AAAA'); assert.deepEqual(drawn.splice(0), [[800, 200], 'freed']);
  await small(900, 900); assert.deepEqual(drawn.splice(0), [[300, 300], 'freed']);
  await small(200, 100); assert.deepEqual(drawn.splice(0), [[200, 100], 'freed'], 'a small picture stays as it is');
  assert.equal(await small(10, 10, false), '', 'a file that is no picture');
  // Remove; and a refusal of the Pi is shown in the dialog
  answer = () => ({ ok: true, name: 'Radio Madhuban', logo: 'data:image/png;base64,AAAA' });
  await p.$('#printBtn').onclick();
  assert.equal(p.$('#prLogo').hidden, false); assert.equal(p.$('#prLogo').src, 'data:image/png;base64,AAAA'); assert.equal(p.$('#prLogoOff').hidden, false); assert.equal(p.$('#prLogoNo').hidden, true);
  answer = () => ({ ok: true, name: 'Radio Madhuban', logo: '' });
  p.$('#prLogoOff').onclick(); await tick();
  assert.deepEqual(sent.at(-1).slice(0, 2), ['printHeadSet', { logo: '' }]); assert.equal(p.$('#prLogo').hidden, true);
  answer = () => ({ ok: false, error: 'That picture is too big (1 MB at most)' });
  p.$('#prLogoOff').onclick(); await tick();
  assert.equal(p.$('#prSay').textContent, 'That picture is too big (1 MB at most)');
  // an older Pi: said, and no dialog
  p.$('#printModal').hidden = true; answer = () => ({ ok: false, error: 'unknown request' });
  await p.$('#printBtn').onclick();
  assert.equal(p.$('#printModal').hidden, true); assert.deepEqual(toasts.at(-1), ['This Pi can’t print a log yet — update the Pi.', true]);
  // the Pi's side: the three requests; reading is not locked, changing the name and the logo is
  const srv = read('server/audio/log-print.js');
  assert.match(srv, /async printLog\(p\)/); assert.match(srv, /printHead\(\)/); assert.match(srv, /const PRINT_LOCKED = \['printHeadSet'\];/);
  assert.match(srv, /path: '\/audio\/api\/logprint\.html'/);
});

// ================= the queue: “End at a specific time…” beside “Play at a specific time…” (contract: end-at.md) =================
function atPage(over = {}) {
  const els = {}, sent = [], toasts = [], calls = [];
  const quick = [5, 10, 15, 30, 60].map(n => ({ dataset: { in: String(n) }, disabled: false }));
  const $ = (s) => (els[s] ||= { value: '', hidden: false, textContent: '', on: {}, cls: new Set(), focus() {}, addEventListener(t, fn) { this.on[t] = fn; },
    classList: { toggle: (c, v) => (v ? els[s].cls.add(c) : els[s].cls.delete(c)), remove: (c) => els[s].cls.delete(c) }, querySelectorAll: () => (s === '#atQuick' ? quick : []) });
  let answer = () => ({ ok: true });
  const env = standIns({ $, esc, icon: () => '', atLabel: (ms) => `T${ms}`, hmsShow: (t) => t, isFolderEntry: (t) => t.kind === 'folder', hmOf: () => '12:00', srvNow: () => 0, durations: new Map(),
    secsUntilHm: (hm) => (/^\d\d:\d\d/.test(hm) ? 600 : 0), clockFmt: () => '12:10', dayWord: () => 'today', fmtTime: (s) => `${s}s`, setTimeout: () => 0,
    toast: (m, bad) => toasts.push([m, !!bad]), openModal: (s) => { $(s).hidden = false; }, closeModal: (m) => { m.hidden = true; },
    q: (name, params, opt) => new Promise((res) => { sent.push({ name, params, opt, answer: res }); }), qList: { addEventListener() {} }, ...over }, calls);
  const f = run(grab(js, '// ================= PLAY AT A SPECIFIC TIME =================', '// double-click a tag in the queue') + '; return { openPlayAt, atMenu, atTag, atShow };', env);
  return { $, f, sent, toasts, calls, quick, greyed: () => quick.filter(b => b.disabled).map(b => +b.dataset.in), tick: () => new Promise((r) => setImmediate(r)) };
}
const NOTE = 'It plays for 4:48: it starts today at 06:55:12 and ends today at 07:00. The song playing then fades out just before. It stays in its place in the queue: the songs above it play until then, the songs below it play after it.';

test('queue: “End at a specific time…” stands beside “Play at a specific time…” — for one song that has an end', () => {
  assert.match(html, /<div class="tm-h"><span id="atHead">Play it at<\/span><\/div>\s*<div class="tm-line"><input type="time" id="atTime" class="at-time" step="60"><\/div>/);
  const p = atPage();
  const labels = (list) => p.f.atMenu(list).filter(Boolean).map(x => x.label);
  const song = { id: 'q1', name: 'Morning Song', path: '/m/a.mp3', dur: 288 };
  assert.deepEqual(labels([song]), ['Play at a specific time…', 'End at a specific time…'], 'the old one first, the new one beside it');
  assert.deepEqual(labels([{ id: 'f', name: 'Folder', kind: 'folder' }]), ['Start at a specific time…'], 'a folder has no end');
  assert.deepEqual(labels([{ ...song, live: true }]), ['Play at a specific time…'], 'a live stream has no end');
  assert.deepEqual(labels([song, { ...song, id: 'q2' }]), ['Play at a specific time…'], 'several chosen: only the start');
  assert.deepEqual(labels([{ ...song, sched: { name: 'Bell' } }]), [], 'a scheduled song gets no time');
  // a song with a start time, and one set to end at a time: each says what it has
  assert.deepEqual(labels([{ ...song, at: { hm: '18:00', ms: 18 } }]), ['Plays at T18 — change…', 'End at a specific time…', 'Cancel the set time']);
  assert.deepEqual(labels([{ ...song, at: { hm: '06:55', ms: 655 }, endAt: { hm: '07:00', ms: 700, hms: '06:55:12' } }]), ['Play at a specific time…', 'Ends at T700 — change…', 'Cancel the set time']);
  // the tag in the queue: when it ends; the start the Pi worked out is in its tooltip; × and a double-click as for any set time
  const tag = p.f.atTag({ ...song, at: { hm: '06:55', ms: 655 }, endAt: { hm: '07:00', ms: 700, hms: '06:55:12' } });
  assert.match(tag, /^<span class="qat" data-tm="at" title="Ends at T700, so it starts at 06:55:12 — it keeps its place in the queue \(double-click to change\)">ends T700<button class="qat-x" data-act="atx"/);
  assert.match(p.f.atTag({ ...song, at: { hm: '18:00', ms: 18 } }), /^<span class="qat" data-tm="at" title="Plays at T18 — it keeps its place/, 'a start time');
  assert.match(p.f.atTag({ ...song, at: { hm: '18:00', ms: 18 }, hold: true }), /Plays at T18 — the songs below it play after it/); assert.match(p.f.atTag({ ...song, at: { hm: '18:00', ms: 18 }, pass: true }), /Plays at T18 — until then the queue passes it over/);
  assert.ok(labels([{ ...song, at: { hm: '18:00', ms: 18 }, pass: true }]).includes('Keep its place — the songs below play after it')); assert.ok(!labels([{ ...song, at: { hm: '18:00', ms: 18 }, hold: true }]).includes('Keep its place — the songs below play after it'));
  assert.equal(p.f.atTag(song), '');
  assert.match(js, /if \(g\.dataset\.tm === 'at'\) openPlayAt\(\[t\], !!t\.endAt\); else openTiming\(\[t\], g\.dataset\.tm\);/);
  assert.match(js, /title="\$\{t\.endAt \? `Set to end at \$\{esc\(atLabel\(t\.endAt\.ms\)\)\} — it starts at \$\{esc\(hmsShow\(t\.endAt\.hms\)\)\}` : `Set to play at \$\{esc\(atLabel\(t\.at\.ms\)\)\}`\}/, 'the start time on the row says why');
  // the Pi's side: the request is there, and free like setAt (not behind the operator lock)
  assert.match(read('server/audio/handlers.js'), /setEndAt: async \(\{ id, time, preview \} = \{\}\) => \{/);
  assert.doesNotMatch(read('server/audio/lock.js'), /setEndAt/);
});

test('“End at a specific time…”: the Pi works out the start as the time is typed; quick buttons sooner than the song is long are grey', async () => {
  const p = atPage();
  const song = { id: 'q1', name: 'Morning Song', path: '/m/a.mp3', dur: 288 };
  p.f.openPlayAt([song], true);
  assert.equal(p.$('#atHead').textContent, 'End it at'); assert.equal(p.$('#atTitle').textContent, 'End at a specific time — Morning Song'); assert.equal(p.$('#atModal').hidden, false);
  assert.equal(p.$('#atTime').value, '12:00'); assert.equal(p.$('#atRemove').hidden, true);
  // asked at once, quietly, and nothing is saved by it; meanwhile the note says so; the song's length (4:48) greys “in 5 min”
  assert.equal(p.sent.length, 1); assert.deepEqual([p.sent[0].name, p.sent[0].params, p.sent[0].opt], ['setEndAt', { id: 'q1', time: '12:00', preview: true }, true]);
  assert.equal(p.$('#atNote').textContent, 'Reading the length of the song…'); assert.deepEqual(p.greyed(), [5]);
  // another time typed before the answer: the first answer is not shown
  p.$('#atTime').value = '07:00'; p.$('#atTime').on.input();
  assert.equal(p.sent.length, 2); assert.equal(p.sent[1].params.time, '07:00');
  p.sent[0].answer({ ok: true, secs: 99, note: 'an old answer' }); await p.tick();
  assert.equal(p.$('#atNote').textContent, 'Reading the length of the song…');
  // the Pi's sentence is the note; its length (with the speed and the part counted in: 12 minutes here) greys what is too soon
  p.sent[1].answer({ ok: true, secs: 720.5, startHms: '06:47:59', endHm: '07:00', note: NOTE }); await p.tick();
  assert.equal(p.$('#atNote').textContent, NOTE); assert.equal(p.$('#atNote').cls.has('warn'), false); assert.deepEqual(p.greyed(), [5, 10]);
  // drawn again for the same time (the clock setting changed, say): not asked again
  p.f.atShow(); assert.equal(p.sent.length, 2);
  // a quick button: asked for that time
  p.$('#atQuick').on.click({ target: { closest: () => ({ dataset: { in: '30' } }) } });
  assert.equal(p.sent.length, 3);
  // a refusal: the Pi's words in red, and Save shows them too — the dialog stays open
  p.sent[2].answer({ ok: false, error: 'The length of this song can’t be read, so it can’t be set to end at a time' }); await p.tick();
  assert.equal(p.$('#atNote').textContent, 'The length of this song can’t be read, so it can’t be set to end at a time'); assert.equal(p.$('#atNote').cls.has('warn'), true);
  // no time: said, nothing asked
  p.$('#atTime').value = ''; p.$('#atTime').on.input();
  assert.equal(p.$('#atNote').textContent, 'Choose the time.'); assert.equal(p.sent.length, 3);
  p.$('#atSave').onclick(); assert.deepEqual(p.toasts.at(-1), ['Choose the time', false]); assert.equal(p.sent.length, 3);

  // Save: setEndAt without preview, not quiet (the Pi's words are the toast); a second press while it waits is not sent
  p.$('#atTime').value = '07:00:00';
  const saving = p.$('#atSave').onclick(); p.$('#atSave').onclick();
  const saves = p.sent.filter(s => !s.params.preview);
  assert.equal(saves.length, 1); assert.deepEqual([saves[0].name, saves[0].params, saves[0].opt], ['setEndAt', { id: 'q1', time: '07:00' }, undefined]);
  saves[0].answer({ ok: true, msg: '“Morning Song” ends at 07:00 — it starts at 06:55:12' }); await saving;
  assert.equal(p.$('#atModal').hidden, true); assert.ok(p.calls.some(c => c[0] === 'loadQueue')); assert.ok(p.calls.some(c => c[0] === 'tlSoon'));
  // refused when saving (the song is playing now): the dialog stays
  p.f.openPlayAt([song], true);
  const again = p.$('#atSave').onclick();
  p.sent.filter(s => !s.params.preview)[1].answer({ ok: false, error: '“Morning Song” is playing now — a set time is for a song that is not playing' }); await again;
  assert.equal(p.$('#atModal').hidden, false);

  // a song that has an end time already: its time is in the box, and “Cancel the set time” is there (the old request cancels it)
  const set = { ...song, at: { hm: '06:55', ms: 655 }, endAt: { hm: '07:00', ms: 700, hms: '06:55:12' } };
  p.f.openPlayAt([set], true);
  assert.equal(p.$('#atTime').value, '07:00'); assert.equal(p.$('#atRemove').hidden, false);
  p.$('#atRemove').onclick();
  assert.deepEqual([p.sent.at(-1).name, p.sent.at(-1).params], ['playAt', { ids: ['q1'], time: '' }]);
  // “Play at a specific time…” on that song: a start time is asked for (not its worked-out start), as it always was
  const n = p.sent.length;
  p.f.openPlayAt([set]);
  assert.equal(p.$('#atHead').textContent, 'Play it at'); assert.equal(p.$('#atTitle').textContent, 'Play at a specific time — Morning Song'); assert.equal(p.$('#atTime').value, '12:00');
  assert.equal(p.sent.length, n, 'no question to the Pi for a start time'); assert.deepEqual(p.greyed(), []); assert.equal(p.$('#atNote').cls.has('warn'), false);
  assert.match(p.$('#atNote').textContent, /^Today at 12:10 \(the Pi’s clock\) — in 600s\. It stays in its place in the queue: the songs above it play until then, the songs below it play after it\. /);
  // “End at” asked for a folder, or for several: it is the start-time dialog
  p.f.openPlayAt([{ id: 'f', name: 'Folder', kind: 'folder' }], true);
  assert.equal(p.$('#atHead').textContent, 'Play it at');
});

test('phone remote: a queue song’s “End at a time…”, and the row says when it ends', async () => {
  // the row: “ends 07:00, starts 06:55:12” in place of the start alone
  const tx = (st) => run(grab(pjs, 'const hm12 = (hm) =>', 'function songActions(t, where) {').replace(/function endAtSheet[\s\S]*$/, '') + '; return timingExtra;', { st, isFolder: (t) => t.kind === 'folder', fmt: (s) => `${s}s` });
  assert.equal(tx({})({ at: { hm: '06:55' }, endAt: { hm: '07:00', hms: '06:55:12' } }), 'ends 07:00, starts 06:55:12');
  assert.equal(tx({ clock12: true })({ at: { hm: '18:55' }, endAt: { hm: '19:00', hms: '18:55:12' } }), 'ends 7:00 PM, starts 6:55:12 PM');
  assert.equal(tx({})({ at: { hm: '18:00' } }), 'at 18:00', 'a start time: as before');
  // the sheet of a queue song: the old actions stay; “End at a time…” for a song that has an end; “Cancel the set time” when it has one
  const page = () => {
    const els = {}, sheets = [], sent = [], toasts = [];
    const $ = (s) => (els[s] ||= { value: '', textContent: '', cls: new Set(), classList: { toggle: (c, v) => (v ? els[s].cls.add(c) : els[s].cls.delete(c)) } });
    const env = standIns({ $, esc, st: {}, prefs: { sections: {} }, isFolder: (t) => t.kind === 'folder', hm12: (t) => t, toast: (m, bad) => toasts.push([m, !!bad]),
      sheet: (title, actions, sub) => sheets.push({ title, actions: actions.filter(Boolean), sub }), closeSheet: () => sheets.push('closed'),
      q: (name, params, quiet) => new Promise((res) => { sent.push({ name, params, quiet, answer: res }); }) }, []);
    const f = run(grab(pjs, '// “End at a time…” for one song of the queue', 'function songRow(t, i, cur) {') + '; return { songActions };', env);
    return { $, f, sheets, sent, toasts, labels: () => sheets.at(-1).actions.map(a => a.label), tick: () => new Promise((r) => setImmediate(r)) };
  };
  const p = page(), song = { id: 'q1', name: 'Morning Song', path: '/m/a.mp3', sub: 'Songs' };
  p.f.songActions(song, 'queue');
  assert.deepEqual(p.labels(), ['Play now', 'Play next', 'Move up', 'Move down', 'Move to the top', 'Move to the bottom', 'End at a time…', 'Add to favourites', 'Remove from the queue']);
  p.f.songActions({ ...song, live: true }, 'queue'); assert.ok(!p.labels().includes('End at a time…'), 'a live stream has no end');
  p.f.songActions(song, 'library'); assert.ok(!p.labels().includes('End at a time…'), 'only in the queue');
  p.f.songActions({ ...song, at: { hm: '06:55' }, endAt: { hm: '07:00', hms: '06:55:12' } }, 'queue');
  assert.ok(p.labels().includes('Ends at 07:00 — change…')); assert.ok(p.labels().includes('Cancel the set time'));
  p.sheets.at(-1).actions.find(a => a.label === 'Cancel the set time').run();
  assert.deepEqual([p.sent[0].name, p.sent[0].params], ['playAt', { ids: ['q1'], time: '' }]);
  // “End at a time…”: a time box; the Pi's sentence under it as the time is chosen; Set saves it with the Pi's words as the toast
  p.f.songActions(song, 'queue');
  p.sheets.at(-1).actions.find(a => a.label === 'End at a time…').run();
  const sh = p.sheets.at(-1);
  assert.equal(sh.title, 'End at a time'); assert.equal(sh.sub, 'Morning Song');
  assert.match(sh.actions[0].html, /<input id="endAtIn" type="time" step="60" value="" aria-label="The time it ends at"><button class="btn primary" id="endAtGo">Set<\/button><\/div><div class="sheet-sub" id="endAtNote"><\/div>/);
  assert.equal(p.$('#endAtNote').textContent, 'Choose the time the song should end — the Pi works out when it has to start.');
  p.$('#endAtGo').onclick(); assert.deepEqual(p.toasts.at(-1), ['Choose the time', true]);
  const n = p.sent.length;
  p.$('#endAtIn').value = '07:00'; p.$('#endAtIn').oninput();
  assert.deepEqual([p.sent[n].name, p.sent[n].params, p.sent[n].quiet], ['setEndAt', { id: 'q1', time: '07:00', preview: true }, true]);
  assert.equal(p.$('#endAtNote').textContent, 'Reading the length of the song…');
  p.sent[n].answer({ ok: true, secs: 288, note: NOTE }); await p.tick();
  assert.equal(p.$('#endAtNote').textContent, NOTE); assert.equal(p.$('#endAtNote').cls.has('bad'), false);
  p.$('#endAtIn').value = '07:05'; p.$('#endAtIn').oninput();
  p.sent[n + 1].answer({ ok: false, error: 'A live stream has no end, so it can’t be set to end at a time' }); await p.tick();
  assert.equal(p.$('#endAtNote').cls.has('bad'), true); assert.equal(p.$('#endAtNote').textContent, 'A live stream has no end, so it can’t be set to end at a time');
  const go = p.$('#endAtGo').onclick();
  assert.deepEqual([p.sent[n + 2].name, p.sent[n + 2].params, p.sent[n + 2].quiet], ['setEndAt', { id: 'q1', time: '07:05' }, undefined]);
  p.sent[n + 2].answer({ ok: true, msg: '“Morning Song” ends at 07:05 — it starts at 07:00:12' }); await go;
  assert.equal(p.sheets.at(-1), 'closed');
  assert.match(pcss, /#endAtNote\.bad \{ color: var\(--danger\); \}/);
});

// ================= Settings › Playback: when the queue ends, play on from a default folder (contract: default-folder.md) =================
test('Settings: “When the queue ends, play on from a default folder” — off at first; the folder, the order, and what the queue and the Timeline show', async () => {
  // its rows: at the end of Playback, under “When the Pi starts, carry on playing…” (which stays); the desktop's words
  const sec = grab(html, '<h4>Playback</h4>', '<h4>Folders in the queue</h4>');
  assert.match(sec, /id="resumeOnBoot"> When the Pi starts, carry on playing if it was playing before<\/label>\s*<!--[^>]*-->\s*<label class="set-row check"><input type="checkbox" id="fillOn"> When the queue ends, play on from a default folder \(no silence\)<\/label>\s*<div id="fillBox" class="now-box" hidden>/);
  assert.doesNotMatch(sec, /id="fillOn"[^>]*checked/, 'off at first');
  assert.match(sec, /<div>Default folder<\/div><div class="sub" id="fillFolder"><\/div><\/div><button id="fillChoose"[^>]*>Choose…<\/button><\/div>\s*<label class="set-row">Its songs play <select id="fillOrder"><option value="random">At random<\/option><option value="name">By name \(1, 2, 3…\)<\/option><\/select><\/label>/);
  assert.ok(sec.includes('<div class="set-note">When the last song of the queue is over, songs of this folder (and its subfolders) play one after another. No song plays twice until all of them have played. Add a song to the queue at any time: it plays after the song that is on. Stop, “Stop the music at a time”, the sleep timer and “Stop after each song” still stop the music. With Loop all the queue never ends, so this folder is not needed.</div>'));
  assert.match(js, /\['#fillOn', 'default folder fallback filler silence empty queue ends unattended'\]/);
  assert.match(js, /lockRead\(\); nowLoad\(\); fillShow\(\);/); assert.match(js, /recShow\(\); nowState\(\); fillShow\(\);/, 'follows the state while Settings is open');

  const sent = [], picked = [];
  let answer = (p) => ({ ok: true, on: true, folder: '/media/music/Bhajans', name: 'Bhajans', order: 'random', ...p, msg: 'x' }), pick = '/media/music/Bhajans';
  const p = recPage(grab(js, '// ---------------- Settings › Playback: when the queue ends', '// ---------------- Settings › Extra features: the song playing now as text') + '; return { fillShow };', {
    ST: {}, q: (name, params, opt) => { sent.push([name, params, opt]); return Promise.resolve(answer(params)); }, pickFolder: (o) => { picked.push(o); return Promise.resolve(pick); },
  });
  const tick = () => new Promise((r) => setImmediate(r));
  // Settings shut: nothing is touched
  p.$('#settingsModal').hidden = true; p.$('#fillOn').checked = true; p.f.fillShow(); assert.equal(p.$('#fillOn').checked, true);
  p.$('#settingsModal').hidden = false;
  // a Pi that does not know it (no “fill” in its state): the tick can't be set, and says why
  p.f.fillShow();
  assert.equal(p.$('#fillOn').disabled, true); assert.equal(p.$('#fillOn').title, 'This Pi can’t do this yet — update the Pi.'); assert.equal(p.$('#fillBox').hidden, true);
  // off, no folder yet
  p.env.ST = { fill: { on: false, folder: '', name: '', order: 'random' } }; p.f.fillShow();
  assert.equal(p.$('#fillOn').disabled, false); assert.equal(p.$('#fillOn').checked, false); assert.equal(p.$('#fillBox').hidden, true);
  // ticked with no folder: the folder is chosen first; folder and “on” go to the Pi together (not quiet: the Pi's words are the toast)
  await p.$('#fillOn').on.change({ target: { checked: true } });
  assert.equal(picked[0].title, 'The default folder');
  assert.deepEqual(sent[0], ['fillFolder', { folder: '/media/music/Bhajans', on: true }, undefined]);
  assert.equal(p.$('#fillOn').checked, true); assert.equal(p.$('#fillBox').hidden, false); assert.equal(p.$('#fillFolder').textContent, '/media/music/Bhajans'); assert.equal(p.$('#fillOrder').value, 'random');
  assert.ok(p.calls.some(c => c[0] === 'tlSoon'), 'the Timeline is read again');
  // the order
  p.$('#fillOrder').on.change({ target: { value: 'name' } }); await tick();
  assert.deepEqual(sent[1].slice(0, 2), ['fillFolder', { order: 'name' }]); assert.equal(p.$('#fillOrder').value, 'name');
  // another folder (Choose…): only the folder is sent
  pick = { path: '/media/nas/Evening' }; answer = (q) => ({ ok: true, on: true, folder: q.folder, name: 'Evening', order: 'name' });
  await p.$('#fillChoose').onclick();
  assert.deepEqual(sent[2].slice(0, 2), ['fillFolder', { folder: '/media/nas/Evening' }]); assert.equal(p.$('#fillFolder').textContent, '/media/nas/Evening');
  // off; and on again with the folder kept: no chooser
  answer = () => ({ ok: true, on: false, folder: '/media/nas/Evening', name: 'Evening', order: 'name', msg: 'Default folder: off' });
  p.$('#fillOn').on.change({ target: { checked: false } }); await tick();
  assert.deepEqual(sent[3].slice(0, 2), ['fillFolder', { on: false }]); assert.equal(p.$('#fillBox').hidden, true);
  answer = () => ({ ok: true, on: true, folder: '/media/nas/Evening', name: 'Evening', order: 'name' });
  const n = picked.length; await p.$('#fillOn').on.change({ target: { checked: true } });
  assert.equal(picked.length, n); assert.deepEqual(sent[4].slice(0, 2), ['fillFolder', { on: true }]);
  // the chooser closed without a folder: nothing is sent, the tick goes back
  p.env.ST = { fill: { on: false, folder: '', order: 'random' } }; pick = null; p.$('#fillOn').checked = true;
  await p.$('#fillOn').on.change({ target: { checked: true } });
  assert.equal(sent.length, 5); assert.equal(p.$('#fillOn').checked, false);
  // refused (the PIN not given, or a folder the player may not read): back to what the Pi has
  p.env.ST = { fill: { on: true, folder: '/media/nas/Evening', name: 'Evening', order: 'name' } }; answer = () => ({ ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' });
  p.$('#fillOn').checked = false; p.$('#fillOn').on.change({ target: { checked: false } }); await tick();
  assert.equal(p.$('#fillOn').checked, true);
  // the folder is away: said under the rows
  p.env.ST = { fill: { on: true, folder: '/media/nas/Evening', name: 'Evening', order: 'name', waiting: true } }; p.f.fillShow();
  assert.equal(p.$('#fillWait').hidden, false); assert.equal(p.$('#fillWait').textContent, '“Evening” can’t be played now (a NAS or pendrive that is away, or no songs in it) — the Pi tries again every 20 seconds.');

  // the queue: the default folder's song says what it is — on the full page and on the phone remote
  const sub = run(grab(js, 'function queueSub(t) {', '// B: the time each entry should start') + '; return queueSub;', { icon: () => '', esc, isYt: () => false });
  assert.equal(sub({ fill: true, sub: 'Bhajans' }), ' Default folder — the queue has ended'); assert.equal(sub({ sub: 'Bhajans' }), 'Bhajans');
  const tx = run(grab(pjs, 'const hm12 = (hm) =>', '// “End at a time…” for one song of the queue') + '; return timingExtra;', { st: {}, isFolder: () => false, fmt: (s) => `${s}s` });
  assert.equal(tx({ fill: true }), 'default folder — the queue has ended');
  // the Timeline: its row (kind “fill”) has a folder's icon and a folder's colour in the bar; the Pi's words are printed as they come
  assert.match(js, /folder: 'folderOpen', fill: 'folderOpen',/); assert.match(js, /x\.kind === 'folder' \|\| x\.kind === 'fill' \|\|/);
});
