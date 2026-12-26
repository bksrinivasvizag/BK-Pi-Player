// The audio page and its phone remote: the fixes of the code review — a Coming-up time with every song skipped, one failing
// part of a live update, the phone's picture for the TV with the operator lock on, the queue menu after the queue changed,
// the player's keys behind a window and held down, the Wi-Fi join form through a redraw, the TV's small pictures without
// script in the markup, the "This page" link, the Scheduler's "Playing scheduled…" box, "tomorrow" by the Pi's date, the
// phone's queue numbers and sound controls, the lists after the page was in the background.
// The pages' own code is taken out of their sources and run here with stand-ins for the page (no browser).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings (a plain `git archive` on Windows) must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), css = read('audio/web/app.css');
const pjs = read('audio/phone/app.js');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
// a handler given to addEventListener: the function alone (from: all that stands before it; to: all after its last line)
const handler = (src, from, to) => grab(src, from, to).slice(from.length) + '\n}';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// the page's code run with stand-ins: every name it uses is looked up in `env` first (a name it sets is set there too)
const run = (code, env) => new Function('env', `with (env) { ${code} }`)(env);
// stand-ins for everything a piece of the page calls: each call is noted by its name; `over` gives the ones that matter
const standIns = (over, calls) => new Proxy(over, {
  has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)),
  get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? (...a) => { calls.push([k, ...a]); } : undefined),
});

test('Coming up: a time with every song skipped is drawn (it stopped the whole live update before)', () => {
  const code = grab(js, 'var soonSig = null;', '// Skip / Undo:');
  const box = { hidden: true, innerHTML: 'OLD' };
  const env = { ST: {}, $: () => box, is12: () => false, icon: () => '', esc, hmShow: (t) => t, fmtTime: (s) => String(s), preTag: () => '' };
  const renderSoon = run(code + '; return renderSoon;', env);
  const one = { id: 'a', date: '2026-12-09', time: '18:00', mins: 12, name: 'Evening', songs: ['Song 1'], count: 1, main: true, after: 'resume', list: [{ k: 'k1', name: 'Song 1', skipped: false }] };
  env.ST.soon = [one];
  renderSoon();
  assert.match(box.innerHTML, /Song 1/); assert.equal(box.hidden, false);
  // every song of that time skipped (the Pi: songs [], allSkipped): the row says so, and its "N songs" button is gone
  env.ST.soon = [{ ...one, songs: [], allSkipped: true, list: [{ k: 'k1', name: 'Song 1', skipped: true }] }];
  assert.doesNotThrow(renderSoon);
  assert.match(box.innerHTML, /<div class="row soon-row all-off"[\s\S]*Every song skipped — nothing plays/);
  assert.doesNotMatch(box.innerHTML, /data-soonopen/);
  assert.match(read('server/audio/scheduler.js'), /allSkipped: true/, 'the Pi sends it');
});

test('a live update: one part that fails does not keep the parts after it from following the Pi', () => {
  const done = [], warned = [];
  const statePart = run(grab(js, 'function statePart(', '\nfunction onState(s) {') + '; return statePart;', { console: { warn: (e) => warned.push(e.message) } });
  statePart(() => done.push('a'));
  assert.doesNotThrow(() => statePart(() => { throw new Error('this part is broken'); }));
  statePart((x) => done.push(x), 'c');
  assert.deepEqual(done, ['a', 'c']); assert.deepEqual(warned, ['this part is broken']);
  // every part of the page that draws from the state goes through it
  const on = grab(js, 'function onState(s) {', '\n// the clock: moves the progress bar');
  const parts = ['schedShowNow', 'renderSoon', 'renderPd', 'netKeepCheck', 'bkProgress', 'tvState', 'btState', 'clockBar', 'showNowPlaying', 'updatePlayState',
    'renderQueueRows', 'showModes', 'showVolume', 'showSpeedSleep', 'updateGap', 'renderCue', 'updateTime', 'updateQueueTitle'];
  for (const p of parts) { assert.ok(on.includes(`statePart(${p})`), p); assert.ok(!on.includes(` ${p}();`), `${p} is not called bare`); }
  assert.ok(on.includes('statePart(timingOnState, prev)') && on.includes('statePart(state130, prev)'));
});

test('the phone: a picture for the TV with the operator lock on asks for the PIN — it is not a wrong key, and the button never stays on "Sending…"', async () => {
  const fn = handler(pjs, "$('#tvFile').addEventListener('change', ", "\n  });\n\n  // ---------------- no internet time");
  const make = (answers, pinOk) => {
    const btn = { disabled: false, textContent: 'Add from this phone…' }, sent = [], seen = { gone: 0, pins: 0, toasts: [], loads: 0 };
    const env = {
      $: () => btn, st: { tv: { mode: 'pictures' } }, K: 'key1', unlock: '', encodeURIComponent,
      fetch: async (url, o) => { sent.push({ url, headers: o.headers }); const a = answers.shift(); if (a instanceof Error) throw a; return { status: a.status, json: async () => a.body }; },
      keyGone: () => { seen.gone++; }, setUnlock: (t) => { env.unlock = t; }, askPin: async () => { seen.pins++; if (pinOk) env.unlock = 'token1'; return pinOk; },
      toast: (m, bad) => seen.toasts.push([m, !!bad]), loadTvPics: () => { seen.loads++; },
    };
    return { go: () => run(`return (${fn});`, env)({ target: { files: [{ name: 'hall.jpg' }] } }), btn, sent, seen };
  };
  const locked = { status: 403, body: { ok: false, locked: true, error: 'Locked — enter the PIN' } };
  // locked → the PIN → sent once more with the unlock token → on the TV
  let t = make([locked, { status: 200, body: { ok: true, msg: 'On the TV' } }], true);
  await t.go();
  assert.equal(t.seen.gone, 0, 'not the "type the remote key" screen'); assert.equal(t.seen.pins, 1);
  assert.equal(t.sent.length, 2); assert.deepEqual(t.sent[0].headers, {}); assert.deepEqual(t.sent[1].headers, { 'x-bk-unlock': 'token1' });
  assert.match(t.sent[0].url, /^\/api\/tvupload\?k=key1&name=hall\.jpg&date=custom&show=1$/);
  assert.deepEqual(t.seen.toasts, [['On the TV', false]]); assert.equal(t.seen.loads, 1);
  assert.deepEqual(t.btn, { disabled: false, textContent: 'Add from this phone…' });
  // the PIN not typed: it says locked, nothing more is sent
  t = make([locked], false);
  await t.go();
  assert.equal(t.seen.gone, 0); assert.equal(t.sent.length, 1); assert.deepEqual(t.seen.toasts, [['Locked — enter the PIN', true]]);
  assert.deepEqual(t.btn, { disabled: false, textContent: 'Add from this phone…' });
  // still locked after the PIN: once more only
  t = make([locked, locked], true);
  await t.go();
  assert.equal(t.sent.length, 2); assert.equal(t.seen.pins, 1); assert.equal(t.seen.gone, 0);
  assert.deepEqual(t.btn, { disabled: false, textContent: 'Add from this phone…' });
  // 403 without "locked": the key is wrong
  t = make([{ status: 403, body: { ok: false, error: 'bad key' } }], true);
  await t.go();
  assert.equal(t.seen.gone, 1); assert.equal(t.seen.pins, 0);
  assert.deepEqual(t.btn, { disabled: false, textContent: 'Add from this phone…' });
  // the Pi can't be reached
  t = make([new Error('offline')], true);
  await t.go();
  assert.deepEqual(t.seen.toasts, [['Not connected to BK Audio Player on the Pi', true]]);
  assert.deepEqual(t.btn, { disabled: false, textContent: 'Add from this phone…' });
  // the Pi does lock it
  assert.match(read('server/audio/http.js'), /tvupload/);
});

test('the queue\'s right-click menu acts on the song it was opened on, wherever that song is by then', () => {
  const menu = grab(js, "qList.addEventListener('contextmenu', (e) => {", "$('#resultsList').addEventListener('contextmenu'");
  assert.match(menu, /const iNow = \(\) => qIdx\(t\.id\);/);
  for (const stale of ['playFromQueue(i)', "moveOne(i, 'top')", "moveOne(i, 'bottom')", 'removeFromQueue(i)']) assert.ok(!menu.includes(stale), stale + ' (the row number when the menu opened)');
  assert.equal(menu.split('playFromQueue(iNow())').length - 1, 2); assert.equal(menu.split('removeFromQueue(iNow())').length - 1, 2);
  assert.equal(menu.split("moveOne(iNow(), 'top')").length - 1, 2); assert.equal(menu.split("moveOne(iNow(), 'bottom')").length - 1, 2);
  // the queue moved while the menu was open (a played song left it): the same song is removed, not the one now in that row
  const env = { Q: [{ id: 7, name: 'A' }, { id: 8, name: 'B' }, { id: 9, name: 'C' }], qSel: new Set(), renderQueue: () => {}, q: (n, p) => { env.sent = [n, p]; } };
  const f = run(grab(js, 'const qIdx = ', '\n') + '\n' + grab(js, 'function removeFromQueue(i) {', '\nfunction clearQueue()') + '; return { qIdx, removeFromQueue };', env);
  const t = env.Q[1], iNow = () => f.qIdx(t.id);
  env.Q.shift();
  f.removeFromQueue(iNow());
  assert.deepEqual(env.sent, ['removeAt', { id: 8 }]); assert.deepEqual(env.Q.map(x => x.name), ['C']);
  env.sent = null; f.removeFromQueue(iNow());
  assert.equal(env.sent, null, 'gone from the queue: nothing is removed');
});

test('the player\'s keys: not behind a window that covers the page, and a held key does not switch back and forth', () => {
  const fn = handler(js, "// ================= KEYBOARD =================\ndocument.addEventListener('keydown', ", "\n});\n\n// ================= DRAG & DROP FROM THIS COMPUTER");
  const press = (key, o = {}) => {
    const calls = [];
    const env = standIns({ isMac: false, keyIsGone: false, ctx: { hidden: true }, topModal: () => null, coverModal: () => !!o.cover, floatHasKeys: () => !!o.float, undoAt: 0, activeList: 'queue',
      ST: { ann: { on: true }, cueOn: true }, qSel: { size: 0 }, rSel: { size: 0 }, qFocus: null, qIdx: () => -1, nowTrack: () => null, cueKey: () => false }, calls);
    const e = { key, repeat: !!o.repeat, ctrlKey: !!o.ctrl, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, prevented: false,
      target: { isContentEditable: false, matches: () => false, closest: () => null }, preventDefault() { this.prevented = true; } };
    run(`return (${fn});`, env)(e);
    return { did: calls.map(c => c[0]), e };
  };
  assert.deepEqual(press(' ').did, ['togglePlay']);
  assert.deepEqual(press('m').did, ['toggleMute']);
  assert.deepEqual(press('ArrowUp').did, ['changeVolume']);
  // a window that covers the page (the Scheduler and its History, a question …)
  for (const k of [' ', 'm', 'a', 's', 'l', 'ArrowUp', 'ArrowLeft', 'Delete', 'Enter']) assert.deepEqual(press(k, { cover: true }).did, [], `“${k}” behind a window`);
  // a click in Settings or the Recorder: the keys are that window's, until the page is clicked again
  for (const k of [' ', 'm', 'ArrowUp', 'Delete', 'Enter']) assert.deepEqual(press(k, { float: true }).did, [], `“${k}” after a click in Settings`);
  {
    const code = grab(js, 'let keyWin = null;', 'const floatHasKeys') + 'return { down: (el) => onDown({ target: el }), has: () => !!(keyWin && !keyWin.hidden) };';
    let onDown; const w = new Function('document', 'let onDown;' + code.replace('document.addEventListener(', 'document.on((f) => { onDown = f; }, '))({ on: (put, ev, f) => put(f) });
    const modal = (id, floating) => ({ id, hidden: false, classList: { contains: () => floating } }), inside = (m) => ({ closest: () => m });
    const set = modal('settingsModal', true), ask = modal('confirmModal', false), tl = modal('timelineModal', true), page = inside(null);
    w.down(inside(set)); assert.equal(w.has(), true, 'a click in Settings');
    w.down(inside(ask)); assert.equal(w.has(), true, 'a question answered over it');
    w.down(page); assert.equal(w.has(), false, 'the page again');
    w.down(inside(set)); set.hidden = true; assert.equal(w.has(), false, 'Settings closed');
    w.down(inside(modal('recModal', true))); assert.equal(w.has(), true, 'the Recorder');
    w.down(inside(tl)); assert.equal(w.has(), false, 'the Timeline is a view of the queue');
    assert.match(js, /const floatHasKeys = \(\) => !!\(keyWin && !keyWin\.hidden\);/);
  }
  // held down: Space, M, A, S, L and Ctrl + arrow (next / previous song) act once; the plain arrows go on
  for (const k of [' ', 'm', 'a', 's', 'l', 'Enter']) assert.deepEqual(press(k, { repeat: true }).did, [], `“${k}” held down`);
  assert.equal(press(' ', { repeat: true }).e.prevented, true, 'a held Space does not scroll the page either');
  assert.deepEqual(press('ArrowRight', { repeat: true, ctrl: true }).did, []);
  assert.deepEqual(press('ArrowUp', { repeat: true }).did, ['changeVolume']);
  assert.deepEqual(press('ArrowRight', { repeat: true }).did, ['jump']);
  // which windows cover the page: Settings, the Recorder and the Timeline float beside it (the page stays in use)
  assert.match(js, /const coverModal = \(\) => \[\.\.\.document\.querySelectorAll\('\.modal:not\(\.floating\)'\)\]\.some\(m => !m\.hidden\);/);
  for (const id of ['settingsModal', 'recModal', 'timelineModal']) assert.match(html, new RegExp(`<div class="modal floating" id="${id}"`), id);
  for (const id of ['schedModal', 'confirmModal', 'timingModal', 'atModal', 'stopAtModal']) assert.match(html, new RegExp(`<div class="modal" id="${id}"`), id);
});

test('Wi-Fi: what is typed in the join form stays through a redraw — and only with that form', () => {
  const code = grab(js, 'let WIFI = null, WSCAN = null', "$('#wifiBox').addEventListener('change'");
  // a stand-in for the page: the form's fields are made again each time the box is drawn, as in a browser
  const els = {}; let active = null;
  const box = {
    html: '', querySelector: () => null,
    get innerHTML() { return this.html; },
    set innerHTML(h) {
      this.html = h;
      for (const k of Object.keys(els)) delete els[k];
      for (const m of h.matchAll(/<(?:input|select|button)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
        els[m[1]] = { id: m[1], value: (/\bvalue="([^"]*)"/.exec(m[0]) || [])[1] || '', checked: false, type: (/\btype="([^"]*)"/.exec(m[0]) || [])[1] || '',
          selectionStart: 0, selectionEnd: 0, focus() { active = this; }, setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; } };
      }
      active = null;                                    // (the field that had the typing place is gone)
    },
  };
  const env = { $: (s) => (s === '#wifiBox' ? box : els[s.slice(1)] || null), document: { get activeElement() { return active; }, getElementById: (id) => els[id] || null },
    esc, netIc: () => '', NET: null, location: { hostname: 'pi' }, loader: (f) => f, q: async () => ({ ok: false }), window: {}, setTimeout: () => 0 };
  const w = run(code + `; return { renderWifi, set: (o) => { if ('WIFI' in o) WIFI = o.WIFI; if ('WSCAN' in o) WSCAN = o.WSCAN; if ('wifiJoin' in o) wifiJoin = o.wifiJoin; if ('wifiBusy' in o) wifiBusy = o.wifiBusy; } };`, env);
  const net = (ssid) => ({ ssid, security: 'WPA2', signal: 70, band: '5 GHz', secure: true });
  w.set({ WIFI: { available: true, radio: true, current: null, saved: [] }, WSCAN: { networks: [net('Hall'), net('Office')] }, wifiJoin: { hidden: false, ssid: 'Hall', security: 'wpa' } });
  w.renderWifi();
  assert.equal(els.wifiPass.value, ''); assert.equal(els.wifiPass.type, 'password');
  // half a password typed — and Wi-Fi is read again by itself (the timed re-reads after "Turn Wi-Fi on")
  const first = els.wifiPass;
  first.value = 'half-typed'; first.focus(); first.setSelectionRange(10, 10);
  w.renderWifi();
  assert.notEqual(els.wifiPass, first, 'the box was drawn again');
  assert.equal(els.wifiPass.value, 'half-typed'); assert.equal(active, els.wifiPass); assert.equal(els.wifiPass.selectionStart, 10);
  assert.ok(!box.html.includes('half-typed'), 'the password is never in the markup');
  // "Show the password" stays ticked; a connect that failed (Connecting… and back) keeps the password for another try
  els.wifiShowPass.checked = true;
  w.set({ wifiBusy: 'Connecting… (up to a minute)' }); w.renderWifi();
  w.set({ wifiBusy: '' }); w.renderWifi();
  assert.equal(els.wifiPass.value, 'half-typed'); assert.equal(els.wifiPass.type, 'text'); assert.equal(els.wifiShowPass.checked, true);
  // another network's form starts empty
  w.set({ wifiJoin: { hidden: false, ssid: 'Office', security: 'wpa' } });
  w.renderWifi();
  assert.equal(els.wifiPass.value, ''); assert.equal(els.wifiPass.type, 'password');
  // a hidden network: its name and password stay when the security is chosen (the form is drawn again), and on a re-read while the name is typed
  const hidden = { hidden: true, ssid: '', security: 'wpa' };
  w.set({ wifiJoin: hidden }); w.renderWifi();
  els.wifiSsid.value = 'Back room'; els.wifiPass.value = 'abcdefgh';
  hidden.security = 'sae'; w.renderWifi();
  assert.equal(els.wifiSsid.value, 'Back room'); assert.equal(els.wifiPass.value, 'abcdefgh');
  els.wifiSsid.value = 'Back room 2'; els.wifiSsid.focus(); els.wifiSsid.setSelectionRange(11, 11);
  w.renderWifi();
  assert.equal(els.wifiSsid.value, 'Back room 2'); assert.equal(active, els.wifiSsid, 'the typing place stays in the name, it does not jump to the password');
  // the form closed: nothing is kept for the next one
  w.set({ wifiJoin: null }); w.renderWifi();
  assert.equal(els.wifiPass, undefined);
  w.set({ wifiJoin: { hidden: true, ssid: '', security: 'wpa' } }); w.renderWifi();
  assert.equal(els.wifiPass.value, ''); assert.equal(els.wifiSsid.value, '');
});

test('the TV\'s small pictures: no script in the markup (the page\'s rules refuse it) — one listener hides a picture that can\'t be shown', () => {
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'self'[;"]/);
  assert.doesNotMatch(js, /\son[a-z]+="/, 'no inline handler in what the script draws');
  assert.doesNotMatch(html, /\son[a-z]+="/, 'none in the page');
  assert.match(css, /\.tv-thumb img\.bad \{ display: none; \}/);
  const line = grab(js, "document.addEventListener('error', (e) => { const t = e.target; if (t && t.tagName === 'IMG' && t.closest('.tv-thumb'))", '\n');
  let on = null;
  run(line, { document: { addEventListener: (...a) => { on = a; } } });
  assert.equal(on[0], 'error'); assert.equal(on[2], true, 'while it goes down the page: a picture\'s error does not come back up');
  const img = (inThumb) => ({ tagName: 'IMG', bad: false, closest: (s) => (s === '.tv-thumb' && inThumb ? {} : null), classList: { add(c) { if (c === 'bad') img.last.bad = true; } } });
  let x = img.last = img(true); on[1]({ target: x }); assert.equal(x.bad, true);
  x = img.last = img(false); on[1]({ target: x }); assert.equal(x.bad, false, 'only the TV\'s pictures');
  assert.doesNotThrow(() => on[1]({ target: { tagName: 'SCRIPT', closest: () => null } }));
  for (const f of ['tvSlideThumb', 'tvVidThumb', 'tvYtThumb', 'tvThumb']) assert.match(grab(js, `function ${f}(`, '\n}'), /<span class="tv-thumb [^`]*<img src=/, f);
});

test('Remote access: “This page” and the Full page QR code open the audio page, not the Home screen', () => {
  const f = run(grab(js, 'const withPath = ', '\nlet remoteBigQR') + '; return { withPath, pageLink };', {});
  assert.equal(f.pageLink({ url: 'http://192.168.1.20:8080/?k=abc123' }), 'http://192.168.1.20:8080/audio/?k=abc123');
  assert.equal(f.pageLink({ url: 'http://bkpi.local:8080/?k=abc123' }), 'http://bkpi.local:8080/audio/?k=abc123');
  assert.match(js, /const page = pageLink\(net\), phone = withPath\(page, '\/phone\/'\);/);
  assert.match(js, /const link = remoteQRFor === 'phone' \? withPath\(net\.url, '\/phone\/'\) : pageLink\(net\);/, 'Copy link too');
  assert.match(js, /<b>This page \(PC, tablet\)<\/b><a href="\$\{esc\(page\)\}"/);
});

test('the Scheduler\'s “Playing scheduled…” box is drawn again only when its words change (a press on Stop is not lost)', () => {
  const code = grab(js, "var schedNowWas = '';", "$('#schedNowBox').addEventListener('click'");
  let draws = 0;
  const box = { hidden: true, html: '', get innerHTML() { return this.html; }, set innerHTML(h) { this.html = h; draws++; } };
  const env = { ST: {}, Q: [], curIndex: () => -1, $: (s) => (s === '#schedNowBox' ? box : { classList: { toggle() {} } }), icon: () => '', esc };
  const show = run(code + '; return schedShowNow;', env);
  env.ST = { sched: { name: 'Evening', time: '18:00' }, volSched: true, volume: 60 };
  show(); show(); show();
  assert.equal(draws, 1, 'the same state, every second'); assert.equal(box.hidden, false); assert.match(box.html, /id="schedStopBtn"/);
  env.ST = { ...env.ST, volume: 70 };
  show(); assert.equal(draws, 2); assert.match(box.html, /70%/);
  env.ST = {};
  show(); assert.equal(box.hidden, true); assert.equal(draws, 2);
  env.ST = { sched: { name: 'Evening', time: '18:00' }, volSched: true, volume: 70 };
  show(); assert.equal(box.hidden, false); assert.equal(draws, 3, 'shown again: drawn again');
});

test('a schedule\'s next time: “tomorrow” by the Pi\'s date, not this device\'s', () => {
  const code = grab(js, 'let clockOff = 0', '// ---- tracks ----') + grab(js, 'function whenText(n) {', '\nfunction renderSchedules()');
  const make = (ST) => run(code + '; return { whenText, setNow: (n) => { clockOff = n - Date.now(); } };', { ST, SYS: null, tzOk: (z) => z, DAYS: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] });
  // the Pi (in India) is at 9 December 2026, 23:30 — whatever this device's date is
  const a = make({ tz: 'Asia/Kolkata' });
  a.setNow(Date.UTC(2026, 11, 9, 18, 0, 0));
  assert.equal(a.whenText({ date: '2026-12-10', time: '06:00' }), 'tomorrow 06:00');
  assert.equal(a.whenText({ date: '2026-12-11', time: '06:00' }), 'Fri 06:00');
  assert.equal(a.whenText({ date: '2026-12-09', time: '23:45', today: true }), 'next 23:45');
  // half an hour later it is 10 December on the Pi: the 11th is tomorrow now
  a.setNow(Date.UTC(2026, 11, 9, 18, 30, 0));
  assert.equal(a.whenText({ date: '2026-12-11', time: '06:00' }), 'tomorrow 06:00');
  assert.equal(a.whenText({ date: '2026-12-12', time: '06:00' }), 'Sat 06:00');
  assert.equal(a.whenText(null), '—');
});

test('the phone\'s queue: a row keeps the number it was drawn with when the playing song changes — a folder its icon', () => {
  const row = run(grab(pjs, 'function songRow(t, i, cur) {', '\n\n  // ---------------- queue') + '; return songRow;',
    { isFolder: (t) => t.kind === 'folder', timingExtra: () => '', ic: (n) => `[${n}]`, esc, st: { playing: true }, fmt: (s) => String(s) });
  assert.match(row({ id: 5, name: 'Bhajans', kind: 'folder', num: 1 }, 0, false), /data-i="0" data-n="1" data-fold="1" data-id="5"/);
  assert.match(row({ id: 6, name: 'picked', ffg: 5, num: '' }, 1, false), /data-i="1" data-n="" data-id="6"/);
  assert.match(row({ id: 7, name: 'Song', num: 2 }, 2, false), /data-i="2" data-n="2" data-id="7">\s*<span class="num">2<\/span>/);
  // the rows of: a folder, the song it picked, then two songs (numbered 2 and 3, not by their place 3 and 4)
  const mk = (i, id, n, fold, cur) => { const r = { dataset: { i: String(i), id: String(id), n: String(n), ...(fold ? { fold: '1' } : {}) }, cls: new Set(cur ? ['cur'] : []), num: { innerHTML: '?' },
    classList: { contains: (c) => r.cls.has(c), toggle: (c, on) => { if (on) r.cls.add(c); else r.cls.delete(c); } }, querySelector: () => r.num }; return r; };
  const rows = [mk(0, 5, 1, true, false), mk(1, 6, '', false, true), mk(2, 7, 2, false, false), mk(3, 8, 3, false, false)];
  const env = { $$: () => rows, st: { currentId: 8, playing: true }, ic: (n) => `[${n}]` };
  const mark = run(grab(pjs, 'function markCurrent() {', "\n  $('#qList').addEventListener('click'") + '; return markCurrent;', env);
  mark();
  assert.equal(rows[1].num.innerHTML, '', 'the song the folder picked has no number'); assert.equal(rows[3].num.innerHTML, '[vol]');
  env.st.currentId = 5; mark();
  assert.equal(rows[3].num.innerHTML, '3', 'its own number, not its place + 1'); assert.equal(rows[0].num.innerHTML, '[folder]', 'the folder keeps its icon while it is the one playing');
  env.st.currentId = 7; mark();
  assert.equal(rows[0].num.innerHTML, '[folder]'); assert.equal(rows[2].num.innerHTML, '[vol]');
});

test('the phone\'s sound controls go back to what the Pi has when a change is not taken (the PIN not typed)', () => {
  const els = { sLevel: { checked: true }, sTrans: { value: 'fade' }, sFade: { value: '8' } };
  const env = { $: (s) => els[s.slice(1)], st: { leveling: false, transition: 'gap2', fadeLen: 3 }, options: { ok: true } };
  const back = run(grab(pjs, 'const soundBack = ', '\n') + '; return soundBack;', env);
  back({ ok: true, msg: 'Even out loudness: on' });
  assert.deepEqual(els, { sLevel: { checked: true }, sTrans: { value: 'fade' }, sFade: { value: '8' } }, 'a change the Pi took stays');
  back({ ok: false, locked: true });
  assert.deepEqual(els, { sLevel: { checked: false }, sTrans: { value: 'gap2' }, sFade: { value: '3' } });
  els.sLevel.checked = true; back({ ok: false });
  assert.equal(els.sLevel.checked, false, 'not connected: the same');
  for (const [id, what] of [['sLevel', 'leveling'], ['sTrans', 'transition'], ['sFade', 'fadeLen']])
    assert.match(pjs, new RegExp(`\\$\\('#${id}'\\)\\.addEventListener\\('change', \\(e\\) => q\\('set', \\{ what: '${what}', value: e\\.target\\.(?:checked|value) \\}\\)\\.then\\(soundBack\\)\\);`), id);
});

test('back from the background: every list is read again when the Pi\'s player was started again meanwhile (a counter went back)', () => {
  const code = grab(js, 'function listsAgain(s) {', "\nwindow.addEventListener('pagehide'");
  const make = (connected, liveBack, seen) => { const env = { connected, liveBack, seen }; run(code + '; return listsAgain;', env)({ qv: 3, lv: 2, fv: 1, dv: 4 }); return env; };
  const nulls = { qv: null, lv: null, fv: null, dv: null };
  // started again: the queue's counter is lower than the one this page saw — the lists with the same number are read again too
  let e = make(true, true, { qv: 57, lv: 2, fv: 1, dv: 4 });
  assert.deepEqual(e.seen, nulls); assert.equal(e.liveBack, false);
  // nothing went back: only the lists whose counter moved are read (as before) — coming back to the page costs nothing
  e = make(true, true, { qv: 2, lv: 2, fv: 1, dv: 4 });
  assert.deepEqual(e.seen, { qv: 2, lv: 2, fv: 1, dv: 4 }); assert.equal(e.liveBack, false);
  // only on the first state after the background
  e = make(true, false, { qv: 57, lv: 2, fv: 1, dv: 4 });
  assert.deepEqual(e.seen, { qv: 57, lv: 2, fv: 1, dv: 4 });
  // after a break in the connection: every list, as before
  e = make(false, false, { qv: 3, lv: 2, fv: 1, dv: 4 });
  assert.deepEqual(e.seen, nulls);
  assert.match(js, /function resumeLive\(\) \{ if \(!livePaused\) return; livePaused = false; liveBack = true; connect\(\); \}/);
  assert.equal(js.split('listsAgain(s);').length - 1, 2, 'the live stream and the browser without one');
  // the player's run (state.run): another one = started again, even when no counter went back — and the first one seen is not "again"
  const two = (first, second, seen) => { const env = { connected: true, liveBack: false, seen }; const f = run(code + '; return listsAgain;', env); f({ ...seen, run: first }); f({ ...seen, run: second }); return env.seen; };
  assert.deepEqual(two(100, 200, { qv: 3, lv: 2, fv: 1, dv: 4 }), nulls, 'started again with the same numbers: every list');
  assert.deepEqual(two(100, 100, { qv: 3, lv: 2, fv: 1, dv: 4 }), { qv: 3, lv: 2, fv: 1, dv: 4 }, 'the same run: nothing is read again');
});

test('“Play at a specific time…”: an answer the Pi refuses (the song that is playing) is shown, and the dialog stays open', async () => {
  const toasts = [];
  const env = { fetch: async () => ({ status: 200, json: async () => ({ ok: false, error: '“Song” is playing now' }) }), KEY: 'k', lockHeaders: () => ({}), lockLeft: () => {},
    toast: (m, bad) => toasts.push([m, !!bad]), keyGone: () => {}, lockedAnswer: () => ({}) };
  const q = run(grab(js, 'async function q(name, params = {}, opt = {}) {', '\nconst cmd = ') + '; return q;', env);
  const r = await q('playAt', { ids: [1], time: '18:00' }, { okMsg: '“Song” plays at 18:00' });
  assert.equal(r.ok, false); assert.deepEqual(toasts, [['“Song” is playing now', true]], 'the Pi\'s words in red — not “plays at 18:00”');
  const at = grab(js, 'async function setPlayAt(list, time, msg) {', '\nfunction atMenu(list)');
  assert.match(at, /const r = await q\('playAt', \{ ids: list\.map\(t => t\.id\), time \}, msg \? \{ okMsg: msg \} : \{\}\);\n  if \(r\.ok !== false\) \{ loadQueue\(\); tlSoon\(\); \}/);
  assert.match(at, /const r = await setPlayAt\(atList, hm\.slice\(0, 5\), [^\n]*\n  if \(r\.ok !== false\) closeModal\(\$\('#atModal'\)\);/);
});
