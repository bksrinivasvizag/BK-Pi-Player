// The operator lock's PIN on the video page (web/), on the phone remote (phone/) and in the shared bar the audio page
// gets (web/chrome.js) — and the strip that says the remote key is still the first one.
// There is no browser here: the pages' own functions are taken out of their sources and run with pretend parts (a
// pretend page, a pretend PIN question), but they talk to a real player started for the test — so the PIN, the token
// and the "locked" answers are the Pi's own.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');
const { tmpDir, track } = require('./helpers');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
// a piece of a page script: from the text `from` up to (not with) the text `to`
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// waits for what must come (a fixed wait is too short on a busy computer); what is checked after it says what is missing
const until = async (cond, ms = 5000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await sleep(5); await sleep(5); };
const PIN = '2468', SS = 'bkap-pi-unlock';

// a player with the audio player in its profile (the operator lock is the audio player's)
async function make(profile = 'audio+video') {
  const dir = tmpDir('bkpick');
  const app = await createApp({
    dataDir: path.join(dir, 'data'), videoDir: path.join(dir, 'videos'), audioDir: path.join(dir, 'music'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {}, profile, uptime: () => 30,
    tvDrmDir: path.join(dir, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); },
    storage: { linux: false }, system: { linux: false }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: { engine: (n) => new MockEngine(n, {}), timers: false, probe: async () => 0, btLinux: false, bt: { pollMs: 3600000 } },
  });
  await app.start();
  const env = { app, port: app.port, key: () => app.ctx.getKey() };
  const stop = app.stop.bind(app); let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; await stop(); };
  track(env);
  env.post = async (p, body, headers = {}) => (await fetch(`http://127.0.0.1:${env.port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': env.key(), ...headers }, body: JSON.stringify(body || {}) })).json();
  env.status = () => env.post('/api/status');
  env.lockOn = async () => assert.equal((await env.post('/audio/api/q/lockSet', { newPin: PIN })).ok, true, 'the lock is turned on (on the audio page)');
  return env;
}
// a pretend sessionStorage (one tab)
function tabStore(first = {}) {
  const m = new Map(Object.entries(first));
  return { map: m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
// pretend elements of a page, made when they are asked for
function pretendPage(hiddenFirst = []) {
  const els = {};
  return (sel) => els[sel] || (els[sel] = {
    hidden: hiddenFirst.includes(sel), title: '', textContent: '', value: '', icon: '', attrs: {}, style: {}, cls: new Set(), onclick: null,
    classList: { toggle(c, on) { if (on) els[sel].cls.add(c); else els[sel].cls.delete(c); }, contains: (c) => els[sel].cls.has(c) },
    setAttribute(k, v) { this.attrs[k] = v; }, focus() {},
  });
}

// ---------------- the video page (web/core.js): q, the lock, the padlock ----------------
const core = read('web/core.js');
const Q_CODE = grab(core, 'async function q(name, params = {}, opt = {}) {', 'const cmd = ');
const LOCK_CODE = grab(core, `const LOCK_SS = '${SS}'`, '// runs fn; if it is asked again');
function videoPage(env, { store = tabStore(), state = { lock: { on: true } } } = {}) {
  const log = { toasts: [], asked: [], keyGone: 0, sent: [] };
  const $ = pretendPage(['#lockBtn', '#opLockNote']);
  const answers = [];           // what is typed in the PIN question, in turn (nothing left: it is closed without the PIN)
  const askBox = async (o) => { log.asked.push(o); await sleep(1); return answers.length ? answers.shift() : null; };
  const toPi = (p, o) => { log.sent.push({ name: p.replace('/api/q/', ''), unlock: (o.headers || {})['x-bk-unlock'] || '' }); return fetch(`http://127.0.0.1:${env.port}${p}`, o); };
  const timers = [];
  const page = new Function('fetch', 'sessionStorage', 'askBox', '$', 'setIcon', 'toast', 'setInterval', 'log', 'key0', 'st0', `
    let KEY = key0, keyIsGone = false, connected = true, ST = st0, upLots = 0;
    function keyGone() { keyIsGone = true; log.keyGone++; }
    ${Q_CODE}
    ${LOCK_CODE}
    return { q, LOCK, lockIsOpen, lockNow, lockRead, showLock, askPin, lockInUse,
      setKey: (k) => { KEY = k; }, setState: (s) => { ST = s; }, uploads: (n) => { upLots = n; }, online: (b) => { connected = b; } };`)(
    toPi, store, askBox, $, (b, name) => { b.icon = name; }, (m, bad) => log.toasts.push([m, !!bad]), (fn, ms) => { timers.push({ fn, ms }); return 0; }, log, env.key(), state);
  return { page, log, $, store, answers, timers };
}

test('the video page: a locked change asks for the PIN, unlocks on the Pi and is sent once more', async () => {
  const env = await make();
  await env.lockOn();
  assert.deepEqual((await env.status()).lock, { on: true }, 'the Pi says the lock is on');
  const v = videoPage(env);

  // what is free stays free: nothing is asked
  assert.equal((await v.page.q('system', {}, true)).ok, true);
  assert.equal(v.log.asked.length, 0);

  // a Setting: the PIN is asked — a wrong one first (the question stays, with the Pi's words), then the right one
  v.answers.push('1111', PIN);
  let r = await v.page.q('playerName', { name: 'Hall' }, true);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(env.app.cfg.get('playerName'), 'Hall', 'the change was made after the PIN');
  assert.equal(v.log.asked.length, 2);
  assert.equal(v.log.asked[0].pin, true, 'typed as a PIN (dots, number keys)');
  assert.equal(v.log.asked[0].title, 'Operator lock');
  assert.equal(v.log.asked[0].message, 'Changing this is locked. Type the PIN to go on.');
  assert.match(v.log.asked[1].message, /^Wrong PIN\. Changing this is locked/);
  assert.equal(v.log.keyGone, 0, 'locked is not "the key is gone"');
  // the request went three times: refused, (the two PINs), then with the token
  const names = v.log.sent.map(s => s.name);
  assert.deepEqual(names, ['system', 'playerName', 'lockUnlock', 'lockUnlock', 'playerName']);
  const token = v.store.getItem(SS);
  assert.ok(token, 'the token is kept for this tab, under the audio page’s name');
  assert.equal(v.log.sent[4].unlock, token, 'sent again with the token');
  // the padlock: there, and open
  assert.equal(v.$('#lockBtn').hidden, false);
  assert.equal(v.$('#lockBtn').icon, 'unlock');
  assert.ok(v.$('#lockBtn').cls.has('lock-open'));
  assert.ok(v.page.lockIsOpen());

  // while it is open: the next change goes straight through, and the Pi says how long the token is still good
  r = await v.page.q('schedulerOn', { on: false }, true);
  assert.notEqual(r.locked, true);
  assert.equal(v.log.asked.length, 2, 'not asked again');
  const left = v.page.LOCK.until - Date.now();
  assert.ok(left > 100000 && left <= 120000, `two minutes after its last use (${left})`);

  // two locked changes at the same moment: one question
  await v.page.lockNow();
  assert.equal(v.store.getItem(SS), null, 'locked again: the token is gone');
  assert.equal(v.$('#lockBtn').icon, 'lock');
  assert.ok(v.log.toasts.some(([m]) => /^Locked — changes in Settings and the Scheduler ask for the PIN/.test(m)));
  const before = v.log.asked.length;
  v.answers.push(PIN);
  const both = await Promise.all([v.page.q('playerName', { name: 'Hall A' }, true), v.page.q('schedulerOn', { on: true }, true)]);
  assert.ok(both.every(x => x.locked !== true), JSON.stringify(both));
  assert.equal(v.log.asked.length - before, 1, 'one question for both');
  assert.equal(env.app.cfg.get('playerName'), 'Hall A');
});

test('the video page: the PIN question closed → nothing is changed and the page says it is locked; a wrong key is still “key gone”', async () => {
  const env = await make();
  await env.lockOn();
  const v = videoPage(env);
  // closed without the PIN (no answer left): quiet callers get the words to show
  let r = await v.page.q('playerName', { name: 'Nobody' }, true);
  assert.deepEqual(r, { ok: false, locked: true, cancelled: true, error: 'Locked — enter the PIN' });
  assert.notEqual(env.app.cfg.get('playerName'), 'Nobody');
  assert.equal(v.log.keyGone, 0);
  assert.equal(v.log.sent.filter(s => s.name === 'playerName').length, 1, 'not sent again');
  // the lock showed itself: the padlock is there, locked
  assert.equal(v.$('#lockBtn').hidden, false);
  assert.equal(v.$('#lockBtn').icon, 'lock');
  // a token that ran out (kept from before): refused → asked → a new one
  v.store.setItem(SS, 'x'.repeat(24)); v.page.LOCK.token = 'x'.repeat(24); v.page.LOCK.until = Date.now() + 60000;
  v.answers.push(PIN);
  r = await v.page.q('playerName', { name: 'Hall B' }, true);
  assert.equal(r.ok, true);
  assert.notEqual(v.store.getItem(SS), 'x'.repeat(24));
  // the Pi tells a page whose token is no good that nothing is left: the padlock closes without a refused request
  v.page.LOCK.token = 'y'.repeat(24); v.page.LOCK.until = Date.now() + 60000; v.page.showLock();
  assert.equal(v.$('#lockBtn').icon, 'unlock');
  await v.page.q('system', {}, true);
  assert.equal(v.page.lockIsOpen(), false);
  assert.equal(v.$('#lockBtn').icon, 'lock');
  // a wrong remote key: the key window, and no PIN question
  const asked = v.log.asked.length;
  v.page.setKey('nope');
  r = await v.page.q('playerName', { name: 'X' }, true);
  assert.equal(r.error, 'wrong key');
  assert.equal(v.log.keyGone, 1);
  assert.equal(v.log.asked.length, asked);
});

test('the video page: the padlock unlocks and locks; the token is kept alive only while Settings, a Scheduler window or an upload needs it', async () => {
  const env = await make();
  await env.lockOn();
  const v = videoPage(env);
  await v.page.lockRead();
  assert.equal(v.$('#lockBtn').hidden, false, 'the lock is on: the padlock shows');
  assert.equal(v.$('#lockBtn').icon, 'lock');
  assert.match(v.$('#lockBtn').title, /ask for the PIN — click to unlock/);
  // the line in Settings › What this Pi does
  assert.equal(v.$('#opLockNote').hidden, false);
  assert.equal(v.$('#opLockNow').textContent, 'on');

  // click: the PIN → open
  v.answers.push(PIN);
  v.$('#lockBtn').onclick();
  await until(() => v.page.lockIsOpen() && v.log.toasts.some(([m]) => /^Unlocked — /.test(m)));
  assert.equal(v.log.asked[0].message, 'Changes in Settings and the Scheduler are locked. Type the PIN to open them.');
  assert.ok(v.page.lockIsOpen());
  assert.match(v.$('#lockBtn').title, /open now — click to lock/);
  assert.ok(v.log.toasts.some(([m]) => /^Unlocked — /.test(m)));
  const token = v.store.getItem(SS);
  assert.equal((await env.post('/api/q/lockState', {}, { 'x-bk-unlock': token })).open, true, 'the Pi knows this page’s token');

  // the keep-alive (every minute): nothing while no window is open …
  const keep = v.timers.find(t => t.ms === 60000);
  assert.ok(keep, 'a one-minute timer');
  const kept = () => v.log.sent.filter(s => s.name === 'lockKeep').length;
  for (const id of ['#settingsModal', '#schedModal', '#tvSchedModal']) v.$(id).hidden = true;
  assert.equal(v.page.lockInUse(), false);
  keep.fn(); await sleep(40);
  assert.equal(kept(), 0);
  // … asked while Settings, the Scheduler or the TV Scheduler is open, or files are being sent
  for (const id of ['#settingsModal', '#schedModal', '#tvSchedModal']) {
    v.$(id).hidden = false;
    assert.equal(v.page.lockInUse(), true, id);
    v.$(id).hidden = true;
  }
  v.page.uploads(1);
  assert.equal(v.page.lockInUse(), true, 'an upload');
  v.page.uploads(0);
  v.$('#settingsModal').hidden = false;
  keep.fn(); await until(() => kept() > 0);
  assert.equal(kept(), 1);
  assert.equal(v.log.sent.filter(s => s.name === 'lockKeep')[0].unlock, token);
  // not while the Pi cannot be reached, and not without a token
  v.page.online(false); keep.fn(); await sleep(20);
  assert.equal(kept(), 1);
  v.page.online(true);

  // click again: locked at once — the Pi forgets the token
  v.$('#lockBtn').onclick();
  await until(() => !v.page.lockIsOpen() && v.store.getItem(SS) === null);
  assert.equal(v.page.lockIsOpen(), false);
  assert.equal(v.store.getItem(SS), null);
  assert.equal((await env.post('/api/q/lockState', {}, { 'x-bk-unlock': token })).open, false);
  keep.fn(); await sleep(20);
  assert.equal(kept(), 1, 'no token: nothing to keep');

  // a token left in the tab by the audio page is used at once (one unlock serves both pages)
  const t2 = (await env.post('/audio/api/q/lockUnlock', { pin: PIN })).token;
  assert.ok(t2);
  const w = videoPage(env, { store: tabStore({ [SS]: t2 }) });
  assert.equal((await w.page.q('playerName', { name: 'Hall C' }, true)).ok, true);
  assert.equal(w.log.asked.length, 0, 'no PIN: the audio page’s unlock');

  // no audio player in what this Pi does: no lock — no padlock, no line in Settings
  const x = videoPage(env, { state: { lock: null } });
  x.page.LOCK.on = false; x.page.showLock();
  assert.equal(x.$('#lockBtn').hidden, true);
  assert.equal(x.$('#opLockNote').hidden, true);
  // the lock is there but off: the line says so, no padlock
  x.page.setState({ lock: { on: false } }); x.page.showLock();
  assert.equal(x.$('#lockBtn').hidden, true);
  assert.equal(x.$('#opLockNote').hidden, false);
  assert.equal(x.$('#opLockNow').textContent, 'off');
});

test('the video page: where the lock is wired in (the state, the start, the markup, the words in Settings)', () => {
  // the live state turns the padlock on / off, and the page reads the lock when it opens
  assert.match(core, /if \(!!\(ST\.lock && ST\.lock\.on\) !== LOCK\.on \|\| !ST\.lock !== !prev\.lock\) \{ LOCK\.on = !!\(ST\.lock && ST\.lock\.on\); if \(!LOCK\.on\) lockKeepToken\(''\); showLock\(\); \}/);
  assert.match(read('web/main.js'), /else \{ connect\(\); loadTv\(\); pollAudio\(true\); lockRead\(\); \}/);
  assert.match(core, /\n  lock: '<rect/);
  assert.match(core, /\n  unlock: '<rect/);
  const html = read('web/index.html'), css = read('web/app.css');
  const bar = grab(html, '<header class="toolbar">', '</header>');
  assert.match(bar, /<button id="lockBtn" class="icon-btn" hidden title="Operator lock" aria-label="Operator lock"><i data-icon="lock"><\/i><\/button>/, 'the padlock is in the top bar, hidden until the lock is on');
  assert.match(css, /#lockBtn \{ color: #f5c400; \}/);
  assert.match(css, /#lockBtn\.lock-open \{ color: var\(--muted\); \}/);
  // Settings › What this Pi does: one line that says where the lock is turned on / off and its PIN changed
  const sec = grab(html, '<h4>What this Pi does</h4>', '<h4>Theme</h4>');
  assert.match(sec, /id="opLockNote" hidden>The <b>operator lock<\/b>/);
  assert.match(sec, /turned on and off, and its PIN is changed, on the audio player’s page: Settings › Operator lock\./);
  assert.match(read('audio/web/index.html'), /<h4>Operator lock<\/h4>/, 'the place the words name is there');
  // the save folders (Settings › Storage) go through the page's own request, so the PIN is asked there too
  const lp = read('web/local-paths.js');
  assert.match(lp, /const result = await q\(name, body, true\);/);
  assert.doesNotMatch(lp, /fetch\(/);
});

// ---------------- pictures, videos and music for the TV screen (/api/tvupload) ----------------
// a pretend XMLHttpRequest that really sends to the player
function xhrTo(port) {
  return class {
    constructor() { this.h = {}; this.upload = {}; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.h[k] = v; }
    send(body) {
      const data = Buffer.from(body);
      const r = http.request({ host: '127.0.0.1', port, method: this.method, path: this.url, headers: { ...this.h, 'Content-Length': data.length } }, (res) => {
        const parts = []; res.on('data', d => parts.push(d));
        res.on('end', () => { this.status = res.statusCode; this.responseText = Buffer.concat(parts).toString('utf8'); this.onload(); });
      });
      r.on('error', () => this.onerror());
      r.end(data);
    }
  };
}
test('a picture for the TV screen: locked is not “key gone” — the token goes with the file', async () => {
  const env = await make('audio+display');
  await env.lockOn();
  const lib = read('web/library.js');
  const n = { keyGone: 0, shown: 0 };
  const LOCK = { on: false, token: '' };
  const page = new Function('XMLHttpRequest', 'KEY', 'LOCK', 'n', `let upXhr = null;
    const keyGone = () => { n.keyGone++; }, lockKeepToken = (t) => { LOCK.token = t; }, showLock = () => { n.shown++; };
    ${grab(lib, 'function uploadOne(dir, file, onProgress, url) {', '// One lot at a time')}
    return { uploadOne };`)(xhrTo(env.port), env.key(), LOCK, n);
  const jpg = Object.assign(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24)]), { name: 'a.jpg' });
  const url = '/api/tvupload?name=a.jpg&date=custom';
  // no token: the Pi refuses — the page knows it is the lock, forgets its token, shows the padlock
  LOCK.token = 'old';
  let r = await page.uploadOne('', jpg, () => {}, url);
  assert.deepEqual(r, { ok: false, locked: true, error: 'Locked — enter the PIN' });
  assert.equal(n.keyGone, 0);
  assert.equal(LOCK.token, ''); assert.equal(LOCK.on, true); assert.equal(n.shown, 1);
  // with the token: the picture is taken
  LOCK.token = (await env.post('/api/q/lockUnlock', { pin: PIN })).token;
  r = await page.uploadOne('', jpg, () => {}, url);
  assert.equal(r.ok, true, JSON.stringify(r));
  // a wrong key is still the key window
  const bad = new Function('XMLHttpRequest', 'KEY', 'LOCK', 'n', `let upXhr = null;
    const keyGone = () => { n.keyGone++; }, lockKeepToken = () => {}, showLock = () => {};
    ${grab(lib, 'function uploadOne(dir, file, onProgress, url) {', '// One lot at a time')}
    return { uploadOne };`)(xhrTo(env.port), 'nope', LOCK, n);
  r = await bad.uploadOne('', jpg, () => {}, url);
  assert.equal(r.error, 'wrong key');
  assert.equal(n.keyGone, 1);
});

test('the TV tabs’ uploads: the PIN is asked before a file is sent, and once more when the Pi still says locked', async () => {
  const t = read('web/tv.js');
  const code = grab(t, 'const TV_UP_MAX = {', 'function tvPick(');
  const run = async ({ open, pins, answers }) => {
    const n = { asked: 0, sent: 0, toasts: [], loaded: 0 };
    const $ = pretendPage();
    const page = new Function('$', 'n', 'open', 'pins', 'answers', `
      let upStop = false, keyIsGone = false, tsUpWait = '', tsItem = null;
      const upTurn = async () => () => {}, toast = (m) => n.toasts.push(m), loadTv = () => { n.loaded++; };
      const lockIsOpen = () => open, askPin = async () => { n.asked++; return pins.shift(); };
      const uploadOne = async () => { n.sent++; return answers.shift(); };
      ${code}
      return { tvUpload };`)($, n, open, pins, answers);
    await page.tvUpload([{ name: 'a.jpg', size: 10 }], 'custom');
    return n;
  };
  // locked, and the PIN question is closed: nothing is sent
  let n = await run({ open: false, pins: [false], answers: [] });
  assert.deepEqual([n.asked, n.sent], [1, 0]);
  // locked, the right PIN: sent
  n = await run({ open: false, pins: [true], answers: [{ ok: true, msg: 'Added' }] });
  assert.deepEqual([n.asked, n.sent], [1, 1]);
  assert.deepEqual(n.toasts, ['Added']);
  // open (or no lock): not asked
  n = await run({ open: true, pins: [], answers: [{ ok: true, msg: 'Added' }] });
  assert.deepEqual([n.asked, n.sent], [0, 1]);
  // the page thought it was open, the Pi says locked (the two minutes were over): the PIN, then the same file once more
  n = await run({ open: true, pins: [true], answers: [{ ok: false, locked: true, error: 'Locked — enter the PIN' }, { ok: true, msg: 'Added' }] });
  assert.deepEqual([n.asked, n.sent], [1, 2]);
  assert.deepEqual(n.toasts, ['Added']);
  // … and closed without the PIN: said, not sent again
  n = await run({ open: true, pins: [false], answers: [{ ok: false, locked: true, error: 'Locked — enter the PIN' }] });
  assert.deepEqual([n.asked, n.sent], [1, 1]);
  assert.deepEqual(n.toasts, ['Locked — enter the PIN']);
});

// ---------------- the phone remote (phone/app.js) ----------------
const phone = read('phone/app.js');
function phonePage(env, { store = tabStore() } = {}) {
  const log = { toasts: [], sheets: [], keyGone: 0, sent: [] };
  const $ = pretendPage(['#sheet']);
  const on = {};                 // the page's listeners on the document
  const doc = { addEventListener: (ev, fn) => { (on[ev] = on[ev] || []).push(fn); } };
  const toPi = (p, o) => { log.sent.push({ name: p.replace('/api/q/', '').replace(/\?.*/, ''), unlock: (o.headers || {})['x-bk-unlock'] || '' }); return fetch(`http://127.0.0.1:${env.port}${p}`, o); };
  const page = new Function('fetch', 'sessionStorage', '$', 'document', 'log', 'k0', `
    let KQ = k0;
    const toast = (m, bad) => log.toasts.push([m, !!bad]);
    const sheet = (title, items, sub) => { log.sheets.push({ title, items, sub }); $('#sheet').hidden = false; $('#pinIn').value = ''; $('#pinNote').textContent = ''; };
    ${grab(phone, `const UNLOCK_SS = '${SS}';`, 'function keyGone() {')}
    function keyGone() { log.keyGone++; }
    ${grab(phone, 'const closeSheet = () => {', "$('#sheet').addEventListener('click'")}
    return { q, closeSheet, setKey: (k) => { KQ = k; } };`)(toPi, store, $, doc, log, env.key());
  // the PIN typed in the sheet, then "Unlock" tapped
  const type = async (pin) => {
    await until(() => !$('#sheet').hidden);
    assert.equal($('#sheet').hidden, false, 'the PIN sheet is open');
    $('#pinIn').value = pin;
    for (const fn of on.click) fn({ target: { closest: (s) => (s === '#pinGo' ? {} : null) } });
    await until(() => $('#sheet').hidden || $('#pinNote').textContent !== '');        // (the Pi's answer: open, or its words)
  };
  return { page, log, $, store, type, on };
}

test('the phone remote: a locked change asks for the PIN in the sheet, unlocks and is sent once more', async () => {
  const env = await make();
  await env.lockOn();
  const p = phonePage(env);
  // free: nothing is asked
  assert.equal((await p.page.q('system', {}, true)).ok, true);
  assert.equal(p.log.sheets.length, 0);
  // locked: the sheet — a wrong PIN (the sheet stays, with the Pi's words), then the right one
  const going = p.page.q('playerName', { name: 'Phone Hall' }, true);
  await p.type('1111');
  assert.equal(p.$('#sheet').hidden, false, 'still asking');
  assert.equal(p.$('#pinNote').textContent, 'Wrong PIN');
  assert.equal(p.$('#pinIn').value, '', 'the box is emptied');
  await p.type(PIN);
  const r = await going;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(env.app.cfg.get('playerName'), 'Phone Hall');
  assert.equal(p.$('#sheet').hidden, true);
  assert.equal(p.log.sheets.length, 1);
  assert.equal(p.log.sheets[0].title, 'Operator lock');
  assert.equal(p.log.sheets[0].sub, 'This is locked on the player. Type the PIN to go on.');
  assert.match(p.log.sheets[0].items[0].html, /<input id="pinIn" type="password" inputmode="numeric" maxlength="8"/);
  assert.equal(p.log.keyGone, 0);
  const token = p.store.getItem(SS);
  assert.ok(token, 'kept for this tab, under the name the other pages use');
  assert.deepEqual(p.log.sent.map(s => s.name), ['system', 'playerName', 'lockUnlock', 'lockUnlock', 'playerName']);
  assert.equal(p.log.sent[4].unlock, token);
  // the next change: straight through
  assert.equal((await p.page.q('playerName', { name: 'Phone Hall 2' }, true)).ok, true);
  assert.equal(p.log.sheets.length, 1);
  // Enter in the PIN box does the same as the button
  assert.ok(p.on.keydown && p.on.keydown.length === 1);
  assert.match(phone, /if \(e\.key === 'Enter' && e\.target\.id === 'pinIn'\) \{ e\.preventDefault\(\); pinTry\(\); \}/);
});

test('the phone remote: the PIN sheet closed → said, nothing changed; a wrong key is still “key gone”', async () => {
  const env = await make();
  await env.lockOn();
  const p = phonePage(env);
  let going = p.page.q('playerName', { name: 'Nobody' });
  await until(() => !p.$('#sheet').hidden);
  p.page.closeSheet();                       // Cancel, Esc or a tap beside it
  let r = await going;
  assert.deepEqual(r, { ok: false, locked: true, error: 'Locked — enter the PIN' });
  assert.deepEqual(p.log.toasts, [['Locked — enter the PIN', true]]);
  assert.notEqual(env.app.cfg.get('playerName'), 'Nobody');
  assert.equal(p.log.sent.filter(s => s.name === 'playerName').length, 1, 'not sent again');
  // two locked changes at once: one sheet
  going = Promise.all([p.page.q('playerName', { name: 'Two' }, true), p.page.q('schedulerOn', { on: false }, true)]);
  await p.type(PIN);
  r = await going;
  assert.ok(r.every(x => x.locked !== true), JSON.stringify(r));
  assert.equal(p.log.sheets.length, 2);
  // a wrong key
  p.page.setKey('nope');
  r = await p.page.q('playerName', { name: 'X' }, true);
  assert.deepEqual(r, { ok: false });
  assert.equal(p.log.keyGone, 1);
  assert.equal(p.log.sheets.length, 2, 'no PIN sheet for a wrong key');
  // the sheet takes the PIN's box as it is, and its styles are there
  assert.match(phone, /sheetActions\.map\(\(a, i\) => a\.html \? a\.html : `<button type="button" class="sheet-btn/);
  const css = read('phone/app.css');
  assert.match(css, /\.pin-form input \{/);
  assert.match(css, /\.pin-note \{/);
});

// ---------------- the shared bar on the audio page (web/chrome.js): What this Pi does, the TV's mode ----------------
test('the shared bar: its requests carry the tab’s unlock token; a locked answer asks for the PIN and is sent once more', async () => {
  const env = await make();
  await env.lockOn();
  const ch = read('web/chrome.js');
  const code = grab(ch, `var UNLOCK_SS = '${SS}';`, '// "something is on the TV"');
  const bar = (store, win) => {
    const log = { pins: [], said: [], sent: [] };
    const answers = [];
    const toPi = (p, o) => { log.sent.push({ name: p.replace('/api/q/', ''), unlock: o.headers['x-bk-unlock'] || '' }); return fetch(`http://127.0.0.1:${env.port}${p}`, o); };
    const page = new Function('fetch', 'sessionStorage', 'window', 'KEY', 'log', 'answers', `
      function pinBox(title, text, ok) { log.pins.push({ title, text, ok }); return Promise.resolve(answers.length ? answers.shift() : null); }
      function dialog(title, what) { log.said.push([title, what]); return Promise.resolve('cancel'); }
      ${code}
      return { post };`)(toPi, store, win, env.key(), log, answers);
    return { page, log, answers, store };
  };
  // on a page without a PIN window of its own: a small one here
  const b = bar(tabStore(), {});
  b.answers.push('1111', PIN);
  let r = await b.page.post('playerName', { name: 'Bar' });
  assert.equal(r.locked, true, 'a wrong PIN: not changed');
  assert.deepEqual(b.log.said, [['Operator lock', 'Wrong PIN']]);
  r = await b.page.post('playerName', { name: 'Bar' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(env.app.cfg.get('playerName'), 'Bar');
  assert.deepEqual(b.log.pins[0], { title: 'Operator lock', text: 'Changing this is locked. Type the PIN to go on.', ok: 'Unlock' });
  const token = b.store.getItem(SS);
  assert.ok(token);
  assert.equal(b.log.sent[b.log.sent.length - 1].unlock, token);
  // closed without the PIN: the locked answer comes back (the bar says it), nothing is sent again
  const c = bar(tabStore(), {});
  r = await c.page.post('playerName', { name: 'No' });
  assert.deepEqual(r, { ok: false, locked: true, error: 'Locked — enter the PIN' });
  assert.equal(c.log.sent.length, 1);
  // on the audio page: its own PIN window is used (its padlock follows), and the token it keeps in the tab
  const store = tabStore();
  let asked = 0;
  const a = bar(store, { askPin: async (what) => { asked++; assert.equal(what, 'change'); store.setItem(SS, (await env.post('/audio/api/q/lockUnlock', { pin: PIN })).token); return true; } });
  r = await a.page.post('playerName', { name: 'Audio page' });
  assert.equal(r.ok, true);
  assert.equal(asked, 1);
  assert.equal(a.log.pins.length, 0, 'not the bar’s own box');
  // the other lock — “What this Pi does” has its own PIN (an answer with needPin, not a refused request): not mixed up
  assert.equal((await a.page.post('modeLockSet', { pin: '1357' })).ok, true);
  r = await a.page.post('profileSet', { profile: 'audio' });
  assert.equal(r.needPin, true, JSON.stringify(r));
  assert.equal(asked, 1, 'the operator lock’s PIN is not asked for it');
});

// ---------------- the first remote key ----------------
test('the first remote key: the video page says so in a thin strip on every screen, with the way to Settings; ✕ hides it for this visit', async () => {
  const env = await make();
  assert.equal((await env.status()).keyFirst, true, 'a new player: the Pi says its key is the first one');
  const s = read('web/settings.js');
  const code = grab(s, 'const KEY_SECTION = ', "$('#piTimeSet').onclick");
  assert.doesNotMatch(code, /localStorage|sessionStorage|\bsave\(/, 'nothing is kept: it is back at the next load');
  const load = (ST) => {
    const n = { opened: [] };
    const bar = { hidden: true, innerHTML: '', get firstChild() { return this.innerHTML ? {} : null; }, on: {}, addEventListener(ev, fn) { this.on[ev] = fn; } };
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const page = new Function('$', 'ST', 'esc', 'icon', 'openSettings', `${code}\nreturn { keyBar, KEY_SECTION };`)(() => bar, ST, esc, (i) => `<i data-icon="${i}"></i>`, (sec) => n.opened.push(sec));
    const click = (cls) => bar.on.click({ target: { closest: (sel) => (sel === cls ? {} : null) } });
    return { page, bar, n, click };
  };
  const ST = await env.status();
  let v = load(ST);
  v.page.keyBar();
  assert.equal(v.bar.hidden, false);
  assert.match(v.bar.innerHTML, /This player still has the remote key every new player starts with/);
  assert.match(v.bar.innerHTML, /anyone on this network can use it/);
  assert.match(v.bar.innerHTML, /Change it in Settings › Phone, tablet and Companion\./);
  // the button opens Settings at that section — one the page really has
  v.click('.kb-go');
  assert.deepEqual(v.n.opened, ['Phone, tablet and Companion']);
  const html = read('web/index.html');
  assert.match(html, /<h4>Phone, tablet and Companion<\/h4>/);
  // ✕: gone for this visit, also when the next state comes …
  v.click('.kb-x');
  assert.equal(v.bar.hidden, true);
  v.page.keyBar();
  assert.equal(v.bar.hidden, true);
  // … and back when the page is loaded again
  v = load(ST);
  v.page.keyBar();
  assert.equal(v.bar.hidden, false);
  // the key was changed: the Pi stops saying it, the strip goes
  assert.equal((await env.post('/api/q/remoteKey', { key: 'hall7391' })).ok, true);
  const now = await env.status();
  assert.equal(now.keyFirst, false);
  v = load(now);
  v.page.keyBar();
  assert.equal(v.bar.hidden, true);

  // where it sits: under the top bar, before every screen (Home too) — in the page's flow, so it covers nothing
  const top = grab(html, '</header>', '<main');
  assert.match(top, /<div class="key-bar" id="keyBar" role="status" hidden><\/div>/);
  const css = read('web/app.css');
  const rule = grab(css, '.key-bar {', '}');
  assert.match(rule, /flex: none/);
  assert.doesNotMatch(grab(css, '.key-bar {', '#lockBtn {'), /position:\s*(fixed|absolute|sticky)/);
  // drawn with every state and when the page opens
  assert.match(core, /\n  keyBar\(\);\n  if \(ST\.q\.qv !== seen\.qv/);
  assert.match(read('web/main.js'), /\n  keyBar\(\);\n  if \(!KEY\)/);
});

test('the first remote key: the phone remote says so too, and its link opens the full page’s Settings at the key', () => {
  const html = read('phone/index.html');
  const top = grab(html, '</header>', '<main');
  const strip = grab(top, '<div id="keyBanner"', '</div>');
  assert.match(strip, /class="banner key" role="status" hidden>/);
  assert.match(strip, /This player still has the remote key every new player starts with<\/b> — anyone on this network can use it\./);
  assert.match(strip, /changed on the full page: Settings › Phone, tablet and Companion\./);
  assert.match(strip, /<a id="keyBannerGo" class="key-go" href="\/">Change it…<\/a><button type="button" id="keyBannerX"/);
  const css = read('phone/app.css');
  assert.doesNotMatch(grab(css, '.banner.key {', '\n\n'), /position:\s*(fixed|absolute|sticky)/, 'in the page’s flow: it covers nothing');

  const code = grab(phone, 'let keyBannerOff = false;', '// ---------------- the remote key, typed');
  assert.doesNotMatch(code, /localStorage|sessionStorage|store\./, 'nothing is kept');
  const load = (st) => {
    const els = { '#keyBanner': { hidden: true }, '#keyBannerGo': { href: '/' }, '#keyBannerX': { addEventListener(ev, fn) { this.click = fn; } } };
    const page = new Function('$', 'st', 'KQ', `${code}\nreturn { keyBanner };`)((sel) => els[sel], st, 'bkpi');
    return { page, els };
  };
  let p = load({ keyFirst: true });
  p.page.keyBanner();
  assert.equal(p.els['#keyBanner'].hidden, false);
  assert.equal(p.els['#keyBannerGo'].href, '/?k=bkpi#remote-key');
  p.els['#keyBannerX'].click();
  assert.equal(p.els['#keyBanner'].hidden, true);
  p.page.keyBanner();
  assert.equal(p.els['#keyBanner'].hidden, true, 'hidden for this visit');
  p = load({ keyFirst: true });
  p.page.keyBanner();
  assert.equal(p.els['#keyBanner'].hidden, false, 'back at the next load');
  p = load({ keyFirst: false });
  p.page.keyBanner();
  assert.equal(p.els['#keyBanner'].hidden, true);
  assert.match(phone, /renderNow\(\); renderModes\(\); clockBanner\(\); keyBanner\(\);/, 'drawn with every state');

  // the full page: "#remote-key" opens Settings at the remote key (once), also when this Pi only has the audio player
  const main = read('web/main.js');
  assert.match(main, /const wantKey = location\.hash === '#remote-key';/);
  assert.match(main, /if \(\(wantSettings \|\| wantKey\) && KEY\) \{\n    openSettings\(wantKey \? KEY_SECTION : 'What this Pi does'\);/);
  assert.match(main, /location\.replace\(audioUrl\(\) \+ \(wantKey \? '#remote-key' : ''\)\)/);
  assert.match(read('audio/web/app.js'), /location\.hash !== '#remote-key'/, 'the audio page opens its Settings for the same link');
});
