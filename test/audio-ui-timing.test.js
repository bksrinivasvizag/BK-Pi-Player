// The audio page's timing features (ported from the Windows BK Audio Player): song timing, folders in the queue, the Timeline (four places),
// the clock + fade-length box, Coming up Skip/Undo, Scheduler › History, Settings (Long songs, Folders in the queue, Help), the phone-size layout.
// Source-wiring tests in the style of switch-icon / settings-scope: the page's markup, its script, and the handlers it calls on the Pi.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), css = read('audio/web/app.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const ids = (s) => new Set([...s.matchAll(/\bid="([^"$]+)"/g)].map(m => m[1]));
const headings = new Set([...html.matchAll(/<h4>([^<]+?)(?:\s*<span[^>]*>.*?<\/span>)?<\/h4>/g)].map(m => m[1].trim()));

test('every element the page script looks up by id exists in the markup (or is drawn by the script itself)', () => {
  const have = new Set([...ids(html), ...ids(js)]);
  const used = new Set([...js.matchAll(/\$\('#([A-Za-z][\w-]*)'\)/g)].map(m => m[1]));
  const optional = new Set(['tvBox']);                                 // (looked up with a guard: older markup may not have it)
  const missing = [...used].filter(id => !have.has(id) && !optional.has(id));
  assert.deepEqual(missing, [], 'script looks up ids that are not in index.html: ' + missing.join(', '));
});

test('the top bar has the clock (with its re-sync button) and the fade-length box beside Fade', () => {
  assert.match(html, /<span class="tb-clock-box" id="tbClockBox">[\s\S]*?id="tbClock"[\s\S]*?id="clockSync"[\s\S]*?<\/span>\s*<button id="updateBtn"/);
  assert.match(html, /id="fadeBtn"[\s\S]{0,400}id="fadeLenBtn" class="fade-len def"/);
  // the clock: synced to the Pi's `now`, ⟳ asks the Pi to check internet time; right-click: 24 / 12 hour, check again, hide
  assert.match(js, /if \(typeof ST\.now === 'number' && ST\.now > 1e12\) clockOff = ST\.now - Date\.now\(\)/);
  assert.match(js, /\$\('#tbClockBox'\)\.addEventListener\('contextmenu'/);
  for (const w of ['24-hour', '12-hour, AM / PM', 'Check again (internet time)', 'Hide the clock']) assert.ok(js.includes(w), w);
  assert.match(js, /q\('timeSync'/);
  assert.match(js, /q\('clock12', \{ on: !!on \}\)/);
  assert.match(html, /id="clock12Sel"/);
  assert.match(css, /#app\.hide-clock #tbClockBox \{ display: none !important; \}/);
  // the fade box: 1/2/3/5/8/10/15/20/30 s menu, the default marked, handler fadeNow
  assert.match(html, /<select id="fadeLen">(?:\s*<option value="\d+"[^>]*>\d+ s<\/option>){9}/);
  assert.match(js, /\[1, 2, 3, 5, 8, 10, 15, 20, 30\]/);
  assert.match(js, /q\('fadeNow', \{ secs: s \}/);
  assert.match(js, /'  — default'/);
  assert.match(css, /#app\.hide-fade #fadeBtn, #app\.hide-fade #fadeLenBtn/);
});

test('the clock helpers: 24-hour and 12-hour, in the Pi’s time zone', () => {
  const code = grab(js, 'let clockOff = 0', '// ---- tracks ----');
  const make = (ST, SYS) => new Function('ST', 'SYS', 'tzOk', code + '; return { clockFmt, hmShow, clockParts, atLabel, dayWord, srvNow, setNow: (n) => { clockOff = n - Date.now(); } };')(ST, SYS, (z) => z);
  const ms = Date.UTC(2026, 11, 9, 10, 0, 5);                         // 10:00:05 UTC
  const a = make({ tz: 'Asia/Kolkata' }, null);
  assert.equal(a.clockFmt(ms), '15:30');
  assert.equal(a.clockFmt(ms, true), '15:30:05');
  assert.equal(a.hmShow('15:05'), '15:05');
  const b = make({ tz: 'Asia/Kolkata', clock12: true }, null);
  assert.equal(b.clockFmt(ms), '3:30 PM');
  assert.equal(b.clockFmt(ms, true), '3:30:05 PM');
  assert.equal(b.hmShow('00:05'), '12:05 AM');
  assert.equal(b.hmShow('12:00'), '12:00 PM');
  assert.equal(b.hmShow('15:15'), '3:15 PM');
  assert.equal(b.hmShow('garbage'), 'garbage');
  // another zone: the Pi's, not this device's
  const c = make({ tz: 'America/New_York', clock12: true }, null);
  assert.equal(c.clockFmt(ms), '5:00 AM');
  // the zone can also come from the system info
  const d = make({}, { clock: { tz: 'Asia/Kolkata' } });
  assert.equal(d.clockFmt(ms), '15:30');
  // today / tomorrow words follow the Pi's clock
  a.setNow(ms);
  assert.equal(a.dayWord(ms + 3600e3), 'today');
  assert.equal(a.dayWord(ms + 24 * 3600e3), 'tomorrow');
  assert.equal(a.atLabel(ms + 3600e3), '16:30');
  assert.equal(a.atLabel(ms + 24 * 3600e3), 'tomorrow 15:30');
});

test('song timing: the dialogs, tags, strip and right-click items', () => {
  for (const id of ['timingModal', 'tmCutM', 'tmCutS', 'tmAfter', 'tmWaitM', 'tmWaitS', 'tmPfKind', 'tmUntil', 'atModal', 'atTime', 'atQuick', 'atRemove', 'tmSave', 'atSave']) assert.ok(ids(html).has(id), id);
  // menu items (one song, several selected songs, a folder)
  for (const w of ['Play only part of it…', 'Play the whole song', 'Wait after this song…', 'No wait after it', 'Stop after this song', 'Don’t stop after it',
    'Play at a specific time…', 'Start at a specific time…', 'Cancel the set time', 'Play for a time, or until a time…', 'Wait after it…', 'Folder options…'])
    assert.ok(js.includes(w), w);
  assert.ok(js.includes('Play its usual songs ('), 'a folder can go back to its usual songs');
  // the Pi's handlers it talks to
  assert.match(js, /q\('timing', p,/);
  assert.match(js, /q\('timing', \{ ids: list\.map\(t => t\.id\), \.\.\.fields \}/);
  assert.match(js, /q\('playAt', \{ ids: list\.map\(t => t\.id\), time \}/);
  assert.match(js, /q\('playFor', until \? \{ ids, until: hm\.slice\(0, 5\) \} : \{ ids, forSecs: cs \}\)/);
  assert.match(js, /q\('playFor', \{ ids: \[t\.id\], clear: true \}/);
  assert.match(js, /q\('waitNow', \{\}, true\)/);
  // a whole song: cut -1; at least 5 s; seconds over 59 carry into the minutes
  assert.match(js, /\{ cut: -1 \}/);
  assert.match(js, /msRead\('tmCut', 5\)/);
  assert.match(js, /if \(id\.endsWith\('S'\)\) el\.addEventListener\('change'/);
  // After it: go on | Stop after it | wait then go on
  assert.match(html, /id="tmAfter"[\s\S]*?data-v="next"[\s\S]*?data-v="stop"[\s\S]*?data-v="wait"/);
  // row tags (✂ part, ⌛ wait, stop, ⏰ time with ×) and the strip with Play now / Change; a double-click on a tag opens its dialog
  assert.match(js, /function timingTags\(t\)/);
  assert.match(js, /class="qat" data-tm="at"[\s\S]*?data-act="atx"/);
  assert.match(js, /class="qwait\$\{on \? ' on' : ''\}\$\{mus \? ' mus' : ''\}"/);
  assert.match(js, /data-wact="now"[^`]*Play now/);
  assert.match(js, /data-wact="edit"[^`]*Change/);
  assert.match(js, /qList\.addEventListener\('dblclick', \(e\) => \{\s*const g = e\.target\.closest\('\[data-tm\]'\)[\s\S]*?\}, true\);/);
  assert.match(js, /Wait <b>\$\{fmtTime\(secs\)\}<\/b>\$\{mus\}, then the next song/);
  // the strip counts down by itself
  assert.match(js, /querySelector\('\.qwait\.on'\)[\s\S]*?\.qw-left/);
  // the wait shows above the player too
  assert.match(js, /Waiting\$\{who \? ` after “\$\{who\}”` : ''\} — /);
  // Settings › Playback › Long songs
  assert.match(html, /id="longCutOn"[\s\S]*?id="longCutPlay"[\s\S]*?id="longCutOver"/);
  assert.match(js, /q\('longCut', r, true\)/);
});

test('folders in the queue: drag from the Library, the row, the right-click items, the options form, the defaults', () => {
  // drag a Library folder into the queue → a menu: as a folder / all songs
  assert.match(js, /\$\('#folderList'\)\.addEventListener\('dragstart'/);
  assert.match(js, /drag = \{ type: 'folder', full,/);
  assert.match(js, /else if \(d\.type === 'folder'\) dropFolder\(e, d, to, !!dropRow\(e\)\)/);
  assert.ok(js.includes('Add as a folder — plays some songs in turn'));
  assert.match(js, /Add all \$\{d\.n\} song/);
  assert.match(js, /q\('folderAdd', \{ path: folder, as: 'folder'/);
  // the row: "Folder · 4 songs at random … · 3 of 20 played"; its songs are folded under it and can be shown
  assert.match(js, /function folderRowSub\(e\)/);
  assert.match(js, /\$\{f\.played\} of \$\{f\.total\} played/);
  assert.match(js, /data-act="fopen"/);
  assert.match(js, /qhide/);
  // the songs a folder picked are not numbered (they come and go); the rows after it keep counting what the queue holds
  assert.match(js, /qNums\[i\] = x\.ffg \? '' : \+\+c/);
  assert.match(js, /function qNumText\(i, studio\)/);
  assert.match(css, /\.row\.q\.qhide \{ display: none; \}/);
  // the options form: the Windows fields + "start a new round"; defaults in Settings
  for (const k of ['how', 'cut', 'order', 'rep', 'newSongs', 'done', 'then']) assert.ok(js.includes(`['${k}', `), 'option ' + k);
  for (const w of ['Start a new round', 'Start its round again']) assert.ok(js.includes(w) || html.includes(w), w);
  assert.match(js, /q\('folderOptions', \{ id: e\.id, opts: o \}\)/);
  assert.match(js, /q\('folderNewRound', \{ id: e\.id \}\)/);
  assert.match(js, /q\('folderInfo', \{ id: e\.id \}/);
  assert.match(js, /q\('folderDefaults', \{ opts: FDEF \}/);
  assert.match(js, /q\('folderDefaults', \{\}, true\)/);
  assert.match(html, /id="foNewRound"/);
  assert.match(html, /<h4>Folders in the queue<\/h4>[\s\S]*?id="foDefForm"/);
  // the queue "…" menu
  assert.ok(js.includes('Add a folder (plays some songs in turn)…'));
  assert.ok(js.includes('Add to queue as a folder (plays some songs in turn)'));
});

test('the folder-options defaults match the Windows form (FO_DEFAULTS) and describe themselves', () => {
  const code = grab(js, 'const isFolderEntry', 'const foOpen');
  const f = new Function(code + '; return { FO_DEFAULTS, foWords, isFolderEntry };')();
  assert.deepEqual(f.FO_DEFAULTS, { how: 'count', n: 4, min: 10, cut: 'whole', cutMin: 3, order: 'random', rep: 'round', newSongs: 'join', done: 'again', then: 'next', sub: true });
  assert.equal(f.foWords(f.FO_DEFAULTS), '4 songs at random');
  assert.equal(f.foWords({ ...f.FO_DEFAULTS, n: 1 }), '1 song at random');
  assert.equal(f.foWords({ ...f.FO_DEFAULTS, how: 'time', min: 15, order: 'name' }), '15 min of songs by name');
  assert.equal(f.foWords({ ...f.FO_DEFAULTS, how: 'all', cut: 'cut', cutMin: 2, rep: 'fresh', sub: false }), 'all songs at random, each at most 2 min, may repeat, no subfolders');
  assert.ok(f.isFolderEntry({ kind: 'folder' }) && !f.isFolderEntry({}) && !f.isFolderEntry(null));
});

test('the Timeline in four places, each switchable', () => {
  // A: a window (queue-header button) · C: the bar under the player · D: a side panel with a splitter arrow and an edge tab · B: a start time on each row
  for (const id of ['tlBtn', 'tlBar', 'timelineModal', 'tlwList', 'tlSide', 'tlsList', 'tlSplitter', 'tlArrow', 'tlTab', 'tlsWin', 'tlsSched', 'tlwSched', 'pTimeline']) assert.ok(ids(html).has(id), id);
  assert.match(html, /<section class="box tl-side" id="tlSide"[\s\S]*?id="tlsWin"[^>]*>[\s\S]*?Window[\s\S]*?id="tlsSched"[^>]*>[\s\S]*?Scheduler/);
  assert.match(html, /<button class="lib-tab tl-tab" id="tlTab"[^>]*>[\s\S]*?Timeline<\/span>/);
  assert.match(js, /q\('timeline', \{\}, true\)/);
  // Settings › Show / hide: the Timeline group; Settings › Panels: a checkbox
  assert.match(js, /\['Timeline', \[\['tlBtn',[^\]]*\], \['tlQueue',[^\]]*\], \['tlBar',[^\]]*\], \['tlSide',[^\]]*\]\]\]/);
  assert.match(js, /\['clock', 'Clock'\]/);
  assert.match(css, /#app\.hide-tlBtn #tlBtn, #app\.hide-tlBar #tlBar \{ display: none !important; \}/);
  assert.match(css, /#app\.hide-tlQueue \.row\.q \.qtime \{ display: none; \}/);
  assert.match(js, /if \(!isShown\('tlQueue'\)/);
  // the side panel: width in pixels (drag; double-click: 340), the queue keeps 380 px, the library and the panel give way first (min 220), nothing when stacked
  assert.match(js, /S\.layout\.tlW = Math\.round\(clamp\(r\.right - ev\.clientX, 220,/);
  assert.match(js, /S\.layout\.tlW = 340/);
  assert.match(css, /#app\.tl-side-on \.box\.right \{ min-width: 380px; \}/);
  assert.match(css, /#app\.tl-side-on \.box\.tl-side \{ flex-shrink: 1; min-width: 220px; \}/);
  assert.match(css, /#app\.tl-side-on \.box\.left \{ flex-shrink: 1; min-width: 220px; \}/);
  assert.match(css, /\.split\.stacked \.tl-side, \.split\.stacked \.tl-splitter, \.split\.stacked \.tl-tab \{ display: none !important; \}/);
  assert.match(js, /can = isShown\('tlSide'\) && !stacked/);
  // the bar: coloured blocks and ticks now … +1 hour; the clock line; a double-click on a row plays it
  assert.match(js, /\[0, 15, 30, 45, 60\]\.map/);
  assert.ok(js.includes('ends ${esc(tlClockS(ends))}'));
  assert.ok(js.includes('The queue has played to its end'));
  assert.match(js, /\.addEventListener\('dblclick', \(e\) => \{\s*const r = e\.target\.closest\('\[data-id\]'\)/);
});

test('Coming up: Skip / Undo, each song of a time can be skipped (soonSkip)', () => {
  assert.match(js, /q\('soonSkip', params,/);
  assert.match(js, /soonAsk\(\{ key, skip: true \}\)/);
  assert.match(js, /soonAsk\(\{ key, skip: true, day: true \}\)/);
  assert.match(js, /soonAsk\(\{ key, skip: false \}\)/);
  assert.match(js, /soonAsk\(\{ key, song: k, skip: (true|false) \}/);
  for (const w of ['data-skip', 'data-unskip', 'data-songskip', 'data-songon', 'data-soonopen', 'Skip today (all its times today)']) assert.ok(js.includes(w), w);
  assert.match(css, /\.row\.soon-row\.skipped \.t > div:first-child, \.row\.soon-row\.skipped \.soon-time b \{ text-decoration: line-through;/);
  assert.match(css, /\.soon-song\.skipped \.nm \{ text-decoration: line-through;/);
  // 12-hour applies to its times too
  assert.match(js, /hmShow\(s\.time\)/);
});

test('Scheduler › History: the Play log and the Schedule log, opened from the Scheduler and from the queue "…" menu', () => {
  for (const id of ['schedLogBtn', 'schedLogView', 'logKind', 'schedLogFind', 'schedLogText', 'schedLogSave', 'schedLogBack']) assert.ok(ids(html).has(id), id);
  assert.match(html, /id="logKind"[\s\S]*?data-k="play"[\s\S]*?Play log[\s\S]*?data-k="sched"[\s\S]*?Schedule log/);
  assert.match(js, /q\('playLog', \{ kind \}, true\)/);
  assert.ok(js.includes('History — everything played…'));
  assert.match(js, /function openPlayLog\(\) \{ openScheduler\(\); showSchedLog\('', 'play'\); \}/);
  assert.match(js, /\$\('#schedLogSave'\)\.onclick/);
  assert.match(js, /\$\('#schedEditView'\)\.hidden = true; \$\('#schedLogView'\)\.hidden = true; \$\('#schedListView'\)\.hidden = false/);
});

test('Settings: the new sections are real headings listed for this page; Help has its topics', () => {
  const sc = new Function(grab(js, 'const AUDIO_SETTINGS', 'if (window.SetOrder) SetOrder.init') + '; return AUDIO_SETTINGS;')();
  for (const n of ['Folders in the queue', 'Help']) { assert.ok(sc.names.includes(n), n + ' is listed'); assert.ok(headings.has(n), n + ' is a heading'); }
  assert.ok(sc.names.indexOf('Help') < sc.names.indexOf('Keyboard shortcuts'));
  for (const t of ['help-song-timing', 'help-play-at-time', 'help-queue-folder', 'help-timeline', 'help-coming-up', 'help-play-log']) assert.match(html, new RegExp(`<details class="help-topic" id="${t}">`), t);
  assert.match(html, /<h4>Display<\/h4>[\s\S]*?id="clock12Sel"[\s\S]*?<h4>/);
  assert.match(html, /id="pTimeline"/);
});

test('the playing row stays readable on the Serene themes (time and tags white on translucent white)', () => {
  assert.match(css, /\.theme-serene \.row\.q\.cur \.qtag, \.theme-serene-dark \.row\.q\.cur \.qtag,/);
  assert.match(css, /\.theme-serene \.row\.q\.cur \.qtime\.set, \.theme-serene-dark \.row\.q\.cur \.qtime\.set \{ color: #fff !important; background: rgba\(255, 255, 255, \.22\)/);
  assert.match(css, /\.row\.q\.cur \.qtime \{ color: var\(--cur-text\); \}/);
});

test('a phone-size window stacks the panels and drops the Timeline side panel; the phone remote shows folder entries and timing', () => {
  assert.match(js, /stacked = w < 480 \|\| \(w < 640 && h > w\)/);
  assert.match(js, /app\.classList\.toggle\('tl-side-on', can && !!S\.layout\.tlSide\)/);
  assert.match(css, /@media \(max-width: 520px\) \{[\s\S]*?\.tb-clock \{/);
  const phone = read('audio/phone/app.js');
  assert.match(phone, /const isFolder = \(t\) => !!t && t\.kind === 'folder'/);
  assert.match(phone, /function timingExtra\(t\)/);
  assert.match(phone, /if \(isFolder\(t\)\) \{[\s\S]*?Folder — some of its songs play in turn/);
  assert.match(phone, /t\.waitAfter > 0\) out\.push\('wait '/);
  assert.match(phone, /hm12\(t\.at\.hm\)/);
});

test('12-hour mode redraws every time text and tells the Pi', () => {
  const fn = grab(js, 'function clockRedraw()', 'function setClock12');
  for (const w of ['renderQueueRows()', 'renderSoon()', 'tlRender(true)', 'renderSchedLog()', 'tmShow()', 'atShow()']) assert.ok(fn.includes(w), w);
  assert.match(js, /app\.classList\.toggle\('clock12', is12\(\)\)|\$\('#app'\)\.classList\.toggle\('clock12', is12\(\)\)/);
  assert.match(css, /#app\.clock12 \.row\.q \.qtime \{ min-width: 5\.2em; \}/);
  assert.match(css, /#app\.clock12 \.tl-time \{ width: 5\.4em; \}/);
});

test('review fixes: a folder row\'s tags wrap instead of being clipped; the Timeline header says Waiting during a wait; the phone does not number folder-picked songs', () => {
  assert.match(read('audio/web/app.css'), /\.row\.q\.qfolder \.t > \.sub \{ white-space: normal; overflow: visible;/);
  assert.match(read('audio/web/app.js'), /ST && ST\.wait && ST\.wait\.until > srvNow\(\) \? ST\.wait : null[\s\S]{0,260}'Waiting'\} · <b>/);
  assert.match(read('audio/phone/app.js'), /songRow\(t\.ffg \? \{ \.\.\.t, num: '' \} : \{ \.\.\.t, num: \+\+c \}/);
});
