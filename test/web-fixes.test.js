// Fixes on the video page (web/) and its phone remote (phone/), found by reading the code. There is no browser here: the
// pages' own functions are taken out of their sources and run with pretend parts (a counting `q`, a pretend page), and
// the rest is read in the sources.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
// a piece of a page script: from the text `from` up to (not with) the text `to`
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const line = (src, from) => grab(src, from, '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOADER = grab(read('web/core.js'), 'function loader(fn) {', '// copy text');

test('the TV Scheduler window on a TV tab: its list is asked once, not round and round', async () => {
  const s = read('web/sched.js');
  const code = [line(s, 'var TSCH = null,'), grab(s, 'const loadTvSched = loader(async () => {', '// ---- the card under Screen settings'), line(s, 'function tvSchedRedraw() {')].join('\n');
  const n = { asked: 0, drawn: 0 };
  const els = {};
  const $ = (sel) => els[sel] || (els[sel] = { hidden: false, textContent: '' });
  const q = async () => { n.asked++; await sleep(2); return { ok: true, on: true, items: [] }; };
  const page = new Function('$', 'q', 'n', `${LOADER}
    const TV = {}, modeScreen = () => true, renderTvSched = () => {}, tsRenderMore = () => {}, items = (k) => k + ' items';
    function renderTv() { n.drawn++; tvSchedRedraw(); }           // (as web/tv.js: the tab drawn again tells the window)
    ${code}
    return { loadTvSched, renderTv };`)($, q, n);
  // the window is open on a TV tab (Pictures, Videos (loop)…)
  page.loadTvSched();
  await sleep(150);
  assert.equal(n.asked, 1, 'asked once');
  assert.equal(n.drawn, 1, 'the tab drawn once');
  // the TV changed (a file added, a time switched): the window still reads its list again — once
  page.renderTv();
  await sleep(150);
  assert.equal(n.asked, 2);
  // the window closed: nothing is asked
  $('#tvSchedModal').hidden = true;
  page.renderTv();
  await sleep(50);
  assert.equal(n.asked, 2);
});

test('Pictures › “Add a picture for this date…”: the chosen date is kept when the tab is drawn again', () => {
  const t = read('web/tv.js');
  assert.match(t, /<input type="date" id="tvDate" class="bk-time" value="\$\{esc\(tvDateSel \|\| \(/, 'the box shows the chosen date');
  assert.match(t, /else if \(id === 'tvDate'\) tvDateSel = e\.target\.value;/, 'kept when it is chosen');
  assert.match(t, /const typing = a0 && \[[^\]]*'tvDate'\]\.includes\(a0\.id\)/, 'the box keeps the focus over a redraw');
});

test('Settings › Wi-Fi: what is typed in the join form stays when the card is drawn again; another network starts empty', () => {
  const s = read('web/settings.js');
  const code = grab(s, 'let WIFI = null,', "$('#wifiBox').addEventListener('change'");
  let els = {}, asked = 0;
  const timers = [];
  const doc = { activeElement: null, getElementById: (id) => els[id] || null };
  const box = {
    // the card drawn again: its boxes are new ones (empty, as the page makes them)
    set innerHTML(html) {
      els = {}; doc.activeElement = null;
      for (const id of ['wifiSsid', 'wifiPass', 'wifiShowPass']) {
        if (!html.includes(`id="${id}"`)) continue;
        els[id] = { id, value: '', type: id === 'wifiPass' ? 'password' : 'text', checked: false, selectionStart: 0, selectionEnd: 0,
          focus() { doc.activeElement = this; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
      }
    },
    querySelector: () => null,
  };
  const $ = (sel) => (sel === '#wifiBox' ? box : sel === '#settingsModal' ? { hidden: false } : els[sel.slice(1)] || null);
  const q = async () => { asked++; return { ok: false }; };
  const page = new Function('$', 'document', 'q', 'window', 'NET', 'location', 'netIc', 'esc', 'setTimeout', `${LOADER}
    ${code}
    return { renderWifi, wifiFollow, set(o) { if ('WIFI' in o) WIFI = o.WIFI; if ('wifiJoin' in o) wifiJoin = o.wifiJoin; } };`)(
    $, doc, q, {}, null, { hostname: 'pi' }, () => '', (x) => String(x), (fn) => { timers.push(fn); });
  page.set({ WIFI: { available: true, radio: true, current: null, saved: [] }, wifiJoin: { hidden: true, ssid: '', security: 'wpa' } });
  page.renderWifi();
  assert.ok(els.wifiSsid && els.wifiPass, 'the form of a hidden network');
  // typing the name and the password; the caret is in the password
  const first = els.wifiPass;
  els.wifiSsid.value = 'Hall'; els.wifiPass.value = 'secret123'; els.wifiPass.selectionStart = els.wifiPass.selectionEnd = 6; doc.activeElement = els.wifiPass;
  page.renderWifi();                                          // (Wi-Fi was read again)
  assert.notEqual(els.wifiPass, first, 'the card was drawn again');
  assert.deepEqual([els.wifiSsid.value, els.wifiPass.value], ['Hall', 'secret123']);
  assert.equal(doc.activeElement, els.wifiPass, 'the typing place stays in the password');
  assert.deepEqual([els.wifiPass.selectionStart, els.wifiPass.selectionEnd], [6, 6]);
  // “Show the password” stays ticked
  els.wifiShowPass.checked = true; els.wifiPass.type = 'text';
  page.renderWifi();
  assert.deepEqual([els.wifiShowPass.checked, els.wifiPass.type, els.wifiPass.value], [true, 'text', 'secret123']);
  // another network: its form starts empty
  page.set({ wifiJoin: { hidden: false, ssid: 'Other', security: 'wpa' } });
  page.renderWifi();
  assert.deepEqual([els.wifiPass.value, els.wifiPass.type], ['', 'password']);
  // “Turn Wi-Fi on” reads Wi-Fi again a few times — not while a network is being joined
  timers.length = 0;
  page.wifiFollow();
  assert.equal(timers.length, 3);
  for (const fn of timers) fn();
  assert.equal(asked, 0, 'not read again while the form is open');
  page.set({ wifiJoin: null });
  timers[0]();
  assert.equal(asked, 1, 'read again when no form is open');
});

test('Settings › Phone and tablet: the links and the QR code are made from the Pi’s own addresses (the `system` answer)', async () => {
  const s = read('web/settings.js');
  const code = grab(s, 'function remoteUrls() {', 'const withPath') + grab(s, 'async function loadSystem() {', 'function upTime(s)');
  const n = { shown: 0 };
  let answer = { ok: true, urls: ['http://192.168.1.20:8081/?k=K', 'http://10.42.0.1:8081/?k=K'] };
  const page = new Function('q', 'n', 'location', '$', `
    let SET = {}, SYS = null; const KEY = 'K';
    const showRemote = () => { n.shown++; }, renderSystem = () => {};
    ${code}
    return { remoteUrls, loadSystem };`)(async () => answer, n, { origin: 'http://pi.local:8081', host: 'pi.local:8081' }, () => ({}));
  assert.deepEqual(page.remoteUrls().urls.map(u => u.url), ['http://pi.local:8081/?k=K'], 'before the Pi answered: the address the page was opened at');
  await page.loadSystem();
  assert.deepEqual(page.remoteUrls().urls.map(u => [u.url, u.host]), [['http://192.168.1.20:8081/?k=K', '192.168.1.20:8081'], ['http://10.42.0.1:8081/?k=K', '10.42.0.1:8081']]);
  assert.equal(n.shown, 1, 'the links are drawn again');
  await page.loadSystem();
  assert.equal(n.shown, 1, 'the same addresses: not drawn again');
  answer = { ok: true };                                       // (an older Pi: no addresses in the answer)
  await page.loadSystem();
  assert.equal(page.remoteUrls().urls.length, 2, 'kept');
  assert.match(read('server/handlers.js'), /\bsystem: async[^\n]*\burls\b/, 'the Pi sends them');
});

test('uploads go one lot at a time: a second lot waits, ✕ stops the waiting lots too, the box closes at the end', async () => {
  const l = read('web/library.js');
  const code = grab(l, 'let upLast = Promise.resolve(), upLots = 0;', '// the files the Pi takes');
  const box = { hidden: true };
  const up = new Function('$', `let upStop = false, upXhr = null;
    ${code}
    return { upTurn, stop() { upStop = true; }, stopped: () => upStop };`)(() => box);
  const said = [];
  const lot = async (name, ms) => {
    const done = await up.upTurn();
    box.hidden = false; said.push(`${name} starts${up.stopped() ? ' (stopped)' : ''}`);
    await sleep(ms);
    said.push(`${name} ends`); done();
  };
  await Promise.all([lot('a', 30), lot('b', 5), lot('c', 1)]);
  assert.deepEqual(said, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  assert.equal(box.hidden, true, 'the box closes after the last lot');
  // ✕ while a lot is going and another waits: both are stopped; a lot started afterwards is not
  said.length = 0;
  const two = Promise.all([lot('d', 20), lot('e', 1)]);
  await sleep(5); up.stop();
  await two;
  assert.deepEqual(said, ['d starts', 'd ends', 'e starts (stopped)', 'e ends']);
  await lot('f', 1);
  assert.equal(said[4], 'f starts', 'a new lot is not stopped');
  // the Library's upload and the TV tabs' upload both take their turn, and give it back whatever happens
  assert.match(l, /const upDone = await upTurn\(\);\n  try \{[\s\S]*?\n  \} finally \{ upDone\(\); \}/);
  assert.match(read('web/tv.js'), /const upDone = await upTurn\(\);\n  try \{[\s\S]*?\n  \} finally \{ upDone\(\); \}/);
});

test('the TV tabs’ uploads: sent like the Library’s (how far it is, ✕), and a file that is too big is said before it is sent', () => {
  const t = read('web/tv.js'), l = read('web/library.js');
  const up = grab(t, 'async function tvUpload(files, date, kind = \'\') {', 'function tvPick(');
  assert.match(up, /const url = `\/api\/tvupload\?name=/);
  assert.match(up, /r = await uploadOne\('', f, show, url\);/, 'through the Library’s sender (its progress and ✕)');
  assert.doesNotMatch(up, /fetch\(/);
  assert.match(up, /if \(upStop \|\| keyIsGone\) break;/);
  assert.match(l, /function uploadOne\(dir, file, onProgress, url\) \{/);
  assert.match(l, /x\.open\('POST', url \|\| `\/api\/upload\?dir=/);
  // the limits are the Pi's own, and so are the words
  const max = new Function(line(t, 'const TV_UP_MAX = ') + '\nreturn TV_UP_MAX;')();
  const T = require('../server/tv');
  assert.deepEqual([max.video[0], max.music[0], max.picture[0]], [T.VIDEO_LIMIT, T.MUSIC_LIMIT, T.UPLOAD_LIMIT]);
  const http = read('server/http.js');
  for (const [word, k] of [['video', 'video'], ['music file', 'music'], ['picture', 'picture']]) assert.ok(http.includes(`That ${word} is too big (${max[k][1]} at most)`), word);
  assert.match(up, /if \(f\.size > max\) r = \{ ok: false, error: `That \$\{word\} is too big \(\$\{maxText\} at most\)` \};/);
  // the Library: 4 GB a file, as the Pi
  const lib = new Function(line(l, 'const UP_MAX = ') + '\nreturn UP_MAX;')();
  assert.equal(lib, new Function('return ' + /const UPLOAD_LIMIT = ([^;]+);/.exec(http)[1])());
  assert.match(l, /if \(f\.size > UP_MAX\) \{ sent \+= f\.size; failed\.push\(/);
});

test('Library upload: the page takes the files the Pi takes (server/media.js) — no HEIC, with MTS, VOB, OGV and AVIF', () => {
  const l = read('web/library.js');
  const re = new Function(line(l, 'const MEDIA_RE = ') + '\nreturn MEDIA_RE;')();
  const { MEDIA_EXTS } = require('../server/media');
  for (const ext of MEDIA_EXTS) { assert.ok(re.test('a' + ext), ext); assert.ok(re.test('A' + ext.toUpperCase()), ext.toUpperCase()); }
  for (const no of ['a.heic', 'a.svg', 'a.mp3', 'a.txt', 'mp4', 'a.mp4.part']) assert.ok(!re.test(no), no);
  assert.match(l, /const skipped = files\.filter\(f => !MEDIA_RE\.test\(f\.name\)\);/, 'by the name only, as the Pi does');
  // the file picker offers the same endings
  const accept = /<input type="file" id="upFiles" multiple accept="([^"]+)"/.exec(read('web/index.html'))[1].split(',');
  assert.deepEqual(accept.filter(a => a.startsWith('.')).sort(), [...MEDIA_EXTS].sort());
});

test('Settings › YouTube: a request the Pi refuses says why (not quiet)', () => {
  const y = read('web/youtube.js');
  for (const name of ['ytFolder', 'ytChannelSave', 'ytChannelMove', 'ytChannelDelete', 'ytAudioFolder']) {
    const calls = [...y.matchAll(new RegExp(`q\\('${name}', \\{[^}]*\\}(, true)?\\)`, 'g'))];
    assert.ok(calls.length, name);
    for (const c of calls) assert.equal(c[1], undefined, `${name} is not quiet`);
  }
});

test('the volume: drawn from the live state, held only while the slider is dragged; the TV is not read again at every step', () => {
  const p = read('web/player.js'), t = read('web/tv.js');
  const vol = (ST, TV) => new Function('ST', 'TV', line(p, 'function tvVolume() {') + '\nreturn tvVolume();')(ST, TV);
  assert.equal(vol({ tv: { volume: 35 } }, { volume: 80 }), 35, 'the live state first');
  assert.equal(vol({ tv: { volume: 0 } }, { volume: 80 }), 0);
  assert.equal(vol({ tv: { on: true } }, { volume: 80 }), 80, 'not in the state (pictures, TV off): what the TV answered');
  assert.equal(vol({ tv: null }, null), 100);
  const rv = grab(p, 'function renderVolume() {', 'let volDrag = false');
  assert.doesNotMatch(rv, /activeElement/, 'a slider that only has the focus follows the volume');
  assert.match(rv, /if \(!volDrag\) \{ vol\.value = v;/);
  assert.match(grab(read('server/tv.js'), '\n  brief() {', '\n  }\n'), /\bmute: o\.mute, volume: o\.volume\b/, 'the Pi’s live state carries the volume beside mute');
  // the Screen panel's slider follows at once; the TV itself is read again once the volume has settled
  const n = { loaded: 0 };
  const timers = [];
  const sliders = [{ id: 'tvVol', value: 50 }], labels = [{ textContent: '50%' }];
  const doc = { activeElement: null, querySelectorAll: (s) => (s === '#tvVol' ? sliders : labels) };
  const ST = { tv: { on: true, mode: 'videos', volume: 50 } }, TV = { volume: 50 };
  const tvState = new Function('ST', 'TV', 'document', 'loadTv', 'setTimeout', 'clearTimeout', `let tvSeen = '';
    ${grab(t, 'let tvVolTimer = 0;', '// ---- "From the NAS"')}
    return tvState;`)(ST, TV, doc, () => { n.loaded++; }, (fn) => timers.push(fn), () => { timers.length = 0; });
  tvState();
  assert.equal(n.loaded, 1, 'the first state: the TV is read');
  for (const v of [52, 55, 61]) { ST.tv = { ...ST.tv, volume: v }; tvState(); }
  assert.equal(n.loaded, 1, 'three steps of a slider: not read again');
  assert.deepEqual([TV.volume, sliders[0].value, labels[0].textContent], [61, 61, '61%']);
  assert.equal(timers.length, 1, 'one reading waits for the volume to settle');
  timers[0]();
  assert.equal(n.loaded, 2);
  // the Screen panel's own slider is not moved while it is dragged
  doc.activeElement = sliders[0];
  ST.tv = { ...ST.tv, volume: 70 }; tvState();
  assert.deepEqual([TV.volume, sliders[0].value], [70, 61]);
  // anything else that changes on the TV is read at once, as before
  ST.tv = { ...ST.tv, mode: 'pictures' }; tvState();
  assert.equal(n.loaded, 3);
  // the phone remote's slider is drawn from the live state too
  assert.match(read('phone/app.js'), /vol = Math\.round\(\(st\.tv && Number\.isFinite\(st\.tv\.volume\) \? st\.tv\.volume : tvInfo\.volume\) \?\? 100\)/);
});

test('the phone remote: an ignored jump to Home that came by the Back button leaves the history as it was', () => {
  const ph = read('phone/app.js');
  const sr = grab(ph, 'function showRoute(force) {', "window.addEventListener('hashchange', () => showRoute());");
  // the first part of showRoute — the jump to Home nobody asked for — with a pretend browser history
  const guard = grab(sr, 'function showRoute(force) {', '    if (next !== ROUTE) enteredAt = Date.now();') + '    return next;\n  }';
  const did = [];
  const hist = { state: null, forward() { did.push('forward'); }, replaceState(s, t, url) { did.push('written over: ' + url); } };
  const page = new Function('history', 'location', 'nlog', `let ROUTE = 'pictures', enteredAt = Date.now(), homeTapAt = 0;
    const routeFromHash = () => 'home';
    ${guard}
    return { showRoute, later(ms = 4000) { enteredAt = Date.now() - ms; }, tapHome() { homeTapAt = Date.now(); } };`)(hist, { pathname: '/phone/', search: '?k=K' }, () => {});
  // Back, a moment after the screen opened: Home's entry was shown before (it is marked) — forward again, nothing written over
  hist.state = { bk: 1 };
  assert.equal(page.showRoute(), undefined, 'ignored, as before');
  assert.deepEqual(did, ['forward']);
  // a jump that made a new entry (no mark): written over with this screen, as before
  did.length = 0; hist.state = null;
  assert.equal(page.showRoute(), undefined);
  assert.deepEqual(did, ['written over: /phone/?k=K#pictures']);
  // a person's Back, more than a second after the screen opened, is followed — a jump that came another way is still ignored
  page.later(1500); did.length = 0; hist.state = { bk: 1 };
  assert.equal(page.showRoute(), 'home', 'Back works');
  assert.deepEqual(did, []);
  hist.state = null;
  assert.equal(page.showRoute(), undefined);
  assert.deepEqual(did, ['written over: /phone/?k=K#pictures']);
  // 3 seconds after the screen opened, or after a tap on Home: the jump is followed
  did.length = 0; hist.state = { bk: 1 };
  page.later();
  assert.equal(page.showRoute(), 'home');
  assert.deepEqual(did, []);
  // every screen shown marks its entry; “?choose=” taken out of the address keeps the mark
  assert.match(sr, /history\.replaceState\(\{ bk: 1 \}, '', location\.pathname \+ location\.search \+ '#' \+ ROUTE\)/);
  assert.match(ph, /searchParams\.delete\('choose'\); history\.replaceState\(history\.state, ''/);
});

test('small things on the pages', () => {
  const p = read('web/player.js'), ph = read('phone/app.js'), d = read('web/display.js'), s = read('web/settings.js'), c = read('web/core.js');
  // the picture beside the title is drawn again only when it changes (not with every state)
  assert.equal(p.split("$('#nowThumb').innerHTML").length - 1, 1);
  assert.match(p, /if \(art !== nowArt\) \{ nowArt = art; \$\('#nowThumb'\)\.innerHTML = art; \}/);
  // a new time zone: the top bar's clock is read again at once
  assert.match(s, /q\('regionSet', \{ timezone: e\.target\.value \}\); if \(r\.ok\) \{ loadSystem\(\); if \(typeof loadPiClock === 'function'\) loadPiClock\(\); \}/);
  // the remote key and the theme: each page also looks under the other pages' names
  assert.match(ph, /k = localStorage\.getItem\(KEY_LS\) \|\| localStorage\.getItem\('bkvp-pi-key'\) \|\| ''/);
  assert.match(c, /localStorage\.getItem\(KEY_LS\) \|\| localStorage\.getItem\('bkap-pi-key'\) \|\| ''/);
  assert.ok(ph.indexOf("store.get('bkvp-pi-page-v1')") > 0 && ph.indexOf("store.get('bkvp-pi-page-v1')") < ph.indexOf("store.get('bkap-pi-page-v1')"), 'the full video page’s theme first');
  // the clock's menu: a click or a tap as well as a right-click
  assert.match(d, /\$\('#tbClockBox'\)\.addEventListener\('contextmenu', piClockMenu\);\n\$\('#tbClock'\)\.addEventListener\('click', piClockMenu\);/);
  // the page's address (with the remote key) is not told to other sites; the Pi still gets it (it tells its own pages by it)
  for (const f of ['web/index.html', 'phone/index.html']) assert.match(read(f), /<meta name="referrer" content="same-origin">/, f);
  // the phone's “Add these” / “Add folder”: a second tap while the first is on its way does nothing
  const la = grab(ph, "$('#libActions').addEventListener('click', async (e) => {", "$('#libGrid').addEventListener(");
  assert.match(la, /if \(!b \|\| b\.disabled\) return;\n\s*b\.disabled = true;/);
  assert.match(la, /await q\('add',[\s\S]*await q\('addFolder',[\s\S]*b\.disabled = false;/);
  // a slider switched off while it is dragged is let go
  assert.match(p, /\$\('#seek'\)\.disabled = !seekable;\n\s*if \(!seekable\) seeking = false;/);
  assert.match(ph, /seek\.disabled = !\(vid && d > 0\);\n\s*if \(seek\.disabled\) dragSeek = false;/);
});
