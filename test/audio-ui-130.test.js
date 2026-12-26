// The audio page's 1.3.0 parts (ported from the Windows BK Audio Player): the Recorder, Stop at a time, the announcement and
// Between songs buttons, the new kinds of wait, the orange reset entries, schedules that fade out before their time, the overlap
// warning, recording schedules, the Play log for Excel, the operator lock, Settings, Show / hide, Help — and the phone remote.
// Source-wiring tests in the style of audio-ui-timing: the page's markup, its script, its styles and the handlers it calls on the Pi.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), css = read('audio/web/app.css');
const phtml = read('audio/phone/index.html'), pjs = read('audio/phone/app.js'), pcss = read('audio/phone/app.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const ids = (s) => new Set([...s.matchAll(/\bid="([^"$]+)"/g)].map(m => m[1]));
const headings = new Set([...html.matchAll(/<h4>([^<]+?)(?:\s*<span[^>]*>.*?<\/span>)?<\/h4>/g)].map(m => m[1].trim()));
const tagOf = (src, id) => { const m = new RegExp(`<[a-z]+ [^>]*\\bid="${id}"[^>]*>`).exec(src); assert.ok(m, `#${id} not found`); return m[0]; };
// the handlers the server has (S: handlers.js; R: rec-handlers.js) — the main session wires R's into the same list
const serverSrc = read('server/audio/handlers.js') + read('server/audio/rec-handlers.js');
const hasHandler = (n) => new RegExp(`\\b${n}\\s*[:(]`).test(serverSrc);

test('every new handler the pages call exists on the Pi', () => {
  const names = ['recInputs', 'recInfo', 'recSettings', 'recStart', 'recPause', 'recResume', 'recStop', 'recMark', 'recStopAt', 'recLevels', 'recFiles',
    'recSchedList', 'recSchedSave', 'recSchedDelete', 'recSchedEnable', 'stopAtList', 'stopAtSave', 'stopAtDelete', 'stopAtClear',
    'announceSet', 'announce', 'playLogMonths', 'lockState', 'lockSet', 'lockUnlock', 'lockNow', 'lockKeep'];
  for (const n of names) {
    if (n !== 'recInputs') assert.ok(js.includes(`q('${n}'`) || js.includes(`'${n}' : `) || js.includes(` : '${n}'`), `the page calls ${n}`);
    assert.ok(hasHandler(n), `the Pi has ${n}`);
  }
  for (const n of ['announce', 'recMark', 'recStop', 'lockUnlock']) assert.ok(pjs.includes(`q('${n}'`), `the phone calls ${n}`);
});

test('the phone remote: every element its script looks up by id exists', () => {
  const have = new Set([...ids(phtml), ...ids(pjs)]);
  const used = new Set([...pjs.matchAll(/\$\('#([A-Za-z][\w-]*)'\)/g)].map(m => m[1]));
  const missing = [...used].filter(id => !have.has(id));
  assert.deepEqual(missing, [], 'phone script looks up ids that are not in its page: ' + missing.join(', '));
});

test('every new feature is off until it is turned on', () => {
  for (const id of ['trimSilenceSet', 'annOnSet', 'schedWarnSet', 'sePreOn', 'recMonoSet', 'recMarkListSet']) assert.doesNotMatch(tagOf(html, id), /\bchecked\b/, id);
  for (const id of ['annBtn', 'transBtn', 'lockBtn', 'recMarkBtn', 'lockOff']) assert.match(tagOf(html, id), /\bhidden\b/, id);
  for (const id of ['annBtn', 'stopAtChip', 'recNow', 'extras']) assert.match(tagOf(phtml, id), /\bhidden\b/, 'phone ' + id);
  // the announcement button only while it is on in Settings, the Between songs button only while a silence or a fade is set
  assert.match(js, /const annOn = \(\) => !!\(ST\.ann && ST\.ann\.on\)/);
  assert.match(js, /b\.hidden = !on;/);
  assert.match(js, /m = \/\^\(gap\|fade\)\(\\d\+\)\$\/\.exec\(t\);\s*if \(b\.hidden !== !m\) \{ b\.hidden = !m;/);
});

test('the Recorder: a round red button beside the clock, its window, and never the player\'s own sound card', () => {
  // right after the clock (the update pill, hidden, between): the button with its running time and the time left, the marker button
  assert.match(html, /id="tbClockBox">[\s\S]*?<\/span>\s*<button id="updateBtn"[^>]*><\/button>\s*<!--[^>]*-->\s*<button id="recBtn" class="icon-btn rec-btn"[^>]*><i data-icon="rec"><\/i><span id="recBtnTime" hidden><\/span><span id="recBtnLeft" class="rec-left" hidden><\/span><\/button>\s*<button id="recMarkBtn"/);
  assert.match(css, /\.tb-clock-box \+ #updateBtn\[hidden\] \+ \.rec-btn \{ margin-left: -14px; \}/);
  assert.match(css, /\.rec-btn\.rec-on\.rec-paused \{[^}]*animation: recFlashPill/);
  // the window: a movable window inside the page (like the Timeline's), its meters, buttons, the questions over it
  assert.match(html, /<div class="modal floating" id="recModal" hidden>/);
  for (const id of ['recDot', 'recTime', 'recCount', 'recStatus', 'recL', 'recR', 'recGo', 'recPauseBtn', 'recMarkW', 'recTmBtn', 'recStopBtn', 'recMarks', 'recGain', 'recSum', 'recSet', 'recLast', 'recAsk', 'recAskYes', 'recTm', 'recTmKind', 'recTmYes', 'recTmOff']) assert.ok(ids(html).has(id), id);
  assert.match(html, /id="recGain" class="range" min="0" max="200"/);
  // what it sends: the status the Pi keeps (status.rec), the levels polled while the window is open
  assert.match(js, /const recNow = \(\) => \(ST\.rec && ST\.rec\.on \? ST\.rec : null\)/);
  assert.match(js, /q\('recStart', \{\}/);
  assert.match(js, /q\(r\.paused \? 'recResume' : 'recPause', \{\}\)/);
  assert.match(js, /REC\.settings\.askStop === false\) \{ recStopNow\(\); return; \}/);
  assert.match(js, /\{ kind: 'in', mins: /);
  assert.match(js, /\{ kind: 'at', time: \$\('#recTmAt'\)\.value \}/);
  assert.match(js, /q\('recStopAt', \{ kind: 'off' \}/);
  assert.match(js, /while \(!\$\('#recModal'\)\.hidden && !keyIsGone\)[\s\S]{0,200}q\('recLevels', \{\}, true\)[\s\S]{0,400}setTimeout\(res, 125\)/);
  assert.match(js, /\$\('#recGain'\)\.addEventListener\('dblclick'/);
  // key M in its window is a marker (the page's M is mute)
  // (as the desktop: M not while its questions are open, nor a held key; Escape closes a question or Stop at… first)
  assert.match(js, /\$\('#recModal'\)\.addEventListener\('keydown'[\s\S]{0,700}e\.repeat\) return;\s*if \(\(e\.key === 'm' \|\| e\.key === 'M'\) && \$\('#recAsk'\)\.hidden && \$\('#recTm'\)\.hidden\) \{ e\.preventDefault\(\); recMarkNow\(\); \}/);
  assert.match(js, /\$\('#recModal'\)\.addEventListener\('keydown'[\s\S]{0,300}\['#recTm', '#recAsk'\][\s\S]{0,120}e\.stopPropagation\(\); open\.hidden = true;/);
  // Download: the saved recording to this computer (the URL starts right after the quote: the /audio mount rewrites it)
  assert.match(js, /'\/api\/recording\?name=' \+ encodeURIComponent\(b\.dataset\.recdl\) \+ '&k=' \+ encodeURIComponent\(KEY\)/);
  // no input left (the Pi leaves the player's card out): a second USB sound card is needed — said in the window and in Settings
  assert.ok(js.split('second USB sound card with a microphone or line input').length >= 3);
  assert.match(js, /another card than the one the player plays on/);
  assert.match(js, /that card is never recorded from/);
});

test('Settings › Recording and Operator lock are sections of the audio player\'s Settings', () => {
  for (const h of ['Recording', 'Operator lock']) {
    assert.ok(headings.has(h), `<h4>${h}</h4>`);
    assert.ok(grab(js, 'const AUDIO_SETTINGS', 'if (window.SetOrder)').includes(`'${h}'`), h);
  }
  const rec = grab(html, '<h4>Recording</h4>', '<h4>');
  for (const id of ['recSourceSet', 'recSourceRefresh', 'recFormatSet', 'recKbpsSet', 'recMonoSet', 'recConfirmSet', 'recMarkListSet', 'recPrefixSet', 'recFolderSet', 'recChooseSet', 'recOpenWin']) assert.ok(rec.includes(`id="${id}"`), id);
  assert.match(rec, /never from the sound card the player plays on/);
  assert.match(js, /recSetSend\(\{ input: e\.target\.value/);
  assert.match(js, /recSetSend\(\{ askStop: e\.target\.checked \}\)/);
  assert.match(js, /pickFolder\(\{ title: 'The folder for recordings'/);
  // Playback › skip silence, Scheduler › the overlap warning, Extra features › the announcement button
  assert.match(js, /setOpt\('trimSilence', e\.target\.checked/);
  assert.match(js, /setOpt\('schedOverlapWarn', e\.target\.checked\)/);
  assert.match(js, /q\('announceSet', \{ on: e\.target\.checked \}/);
  assert.match(js, /q\('announceSet', \{ level: \+e\.target\.value \}\)/);
  assert.match(html, /<select id="annLevelSet"><option value="10">10%<\/option><option value="20">20%<\/option><option value="30">30%<\/option><option value="40">40%<\/option><option value="50">50%<\/option><\/select>/);
});

test('the operator lock: the PIN before Settings and the Scheduler, the token sent with every request, 403 asks for the PIN', () => {
  assert.match(js, /headers: \{ 'Content-Type': 'application\/json', 'X-Key': KEY, \.\.\.lockHeaders\(\) \}/);
  assert.match(js, /const lockHeaders = \(\) => \(LOCK\.token \? \{ 'x-bk-unlock': LOCK\.token \} : \{\}\)/);
  assert.match(js, /if \(lj && lj\.locked\) return lockedAnswer\(name, params, opt, lj\);/);
  assert.match(js, /function openSettings\(section = null, passed = false\) \{\s*if \(!passed && !lockIsOpen\(\)\) \{ lockGate\('open'\)\.then\(ok => \{ if \(ok\) openSettings\(section, true\); \}\)/);
  assert.match(js, /function openScheduler\(passed\) \{\s*if \(passed !== true && !lockIsOpen\(\)\) \{/);
  assert.match(js, /if \(!ok\) return; openScheduler\(true\);/);
  assert.match(js, /function openPlayLog\(\) \{ openScheduler\(\); showSchedLog\('', 'play'\); \}/);
  assert.match(js, /if \(schedAfterPin\) \{ schedAfterPin\.push\(\(\) => showSchedLog\(find, kind\)\); return; \}/);
  // Coming up: skipping asks for the PIN, looking at the songs doesn't
  assert.match(js, /!e\.target\.closest\('\[data-soonopen\]'\) && e\.target\.closest\('\[data-unskip\],\[data-songon\],\[data-songskip\],\[data-skip\]'\) && !lockIsOpen\(\) && !\(await lockGate\('change'\)\)/);
  assert.match(js, /q\('lockUnlock', \{ pin \}, \{ quiet: true, noPin: true \}\)/);
  assert.match(js, /lockSetAsk\(\{ newPin: a \}\)/);
  assert.match(js, /lockSetAsk\(\{ off: true \}\)/);
  assert.match(js, /q\('lockKeep', \{\}, \{ quiet: true, noPin: true \}\)/);
  assert.match(js, /modalHooks\.set\(\$\('#pinModal'\)/);
  assert.match(css, /#lockBtn \{ color: #f5c400; \}/);
  // the phone: the same token, the PIN asked in its action sheet
  assert.match(pjs, /\.\.\.\(unlock \? \{ 'x-bk-unlock': unlock \} : \{\}\)/);
  assert.match(pjs, /if \(lj && lj\.locked\) \{[\s\S]{0,200}await askPin\(\)\) return q\(name, params, quiet, true\)/);
});

test('Stop the music at a time: the button above the heart, its dialog with the list of times', () => {
  assert.match(html, /<div class="np-side">[\s\S]{0,200}<button id="stopAtBtn" class="stop-at"[^>]*><i data-icon="timer"><\/i><span id="stopAtTxt">Stop at…<\/span><\/button>\s*<div class="np-side-row">\s*<span class="fmt" id="npFmt"><\/span>\s*<button id="favBtn"/);
  for (const id of ['saList', 'saFormH', 'saNew', 'saTime', 'saIn', 'saKind', 'saFade', 'saRepeat', 'saNote', 'saOff', 'saOffTxt', 'saCancel', 'saSave']) assert.ok(ids(html).has(id), id);
  assert.match(html, /id="saKind"><button type="button" data-v="end"[^>]*>Silent at the time<\/button><button type="button" data-v="start"[^>]*>The fade-out starts at the time<\/button>/);
  assert.match(js, /const n = ST\.stopAt && typeof ST\.stopAt === 'object' && ST\.stopAt\.time \? ST\.stopAt : null;/);
  assert.match(js, /hmShow\(n\.time\) \+ \(soon \? ` · \$\{left\}s` : n\.more > 0 \? ` \+\$\{n\.more\}` : ''\)/);
  assert.match(js, /q\('stopAtSave', \{ item \}/);
  assert.match(js, /q\('stopAtDelete', \{ id: c\.id \}/);
  assert.match(js, /q\('stopAtClear', \{\}/);
  for (const w of ['Change ${hmShow(ed.time)}', 'Add another time', 'Save the change', 'Add this time', 'Turn all off', 'The queue does not go on after it — press Play to start again.', 'Songs of the Scheduler still play at their times.']) assert.ok(js.includes(w), w);
  assert.match(css, /\.np-side \{ display: flex; flex-direction: column; align-items: flex-end;/);
  assert.match(css, /\.stop-at\.on \{/);
  // the phone shows the next time
  assert.match(pjs, /Stops at <b>\$\{esc\(hm12\(sa\.time\)\)\}<\/b>/);
});

test('the announcement button (key A) and the Between songs button beside the volume', () => {
  assert.match(html, /<div class="group vol-g">\s*<button id="transBtn" class="trans-btn" hidden[^>]*><\/button>\s*<button id="annBtn" class="icon-btn toggle" hidden[^>]*><i data-icon="announce"><\/i><\/button>\s*<button id="muteBtn"/);
  assert.match(js, /case 'a': case 'A': if \(!mod && !e\.shiftKey && !e\.altKey && ST\.ann && ST\.ann\.on\) \{ e\.preventDefault\(\); toggleAnnounce\(\); \}/);
  assert.match(js, /q\('announce', \{ on: !was \}/);
  assert.match(html, /<tr><td>A<\/td><td>Announcement: lower the music \/ bring it back \(when the Announcement button is on\)<\/td><\/tr>/);
  assert.match(css, /#annBtn\.on \{ color: #ff8a3d !important;/);
  // Between songs: its menu (the choices of Settings, a reset entry to turn it off, Settings…)
  assert.match(js, /\{ label: 'Play straight on \(turn this off\)', icon: 'undo', reset: true, action: \(\) => setMode\('transition', 'none'/);
  assert.match(js, /\{ label: 'Settings…', icon: 'gear', action: \(\) => openSettings\('Extra features'\) \}/);
  assert.match(css, /\.trans-btn\.gap \{ color: #b197fc;/);
  // the phone
  assert.match(pjs, /q\('announce', \{ on: st\.ann\.active \}\)/);
});

test('waits until a time of day or until the next song\'s set time; the reset entries of the menus are orange', () => {
  assert.match(html, /id="tmWtKind"/);
  for (const v of ['for', 'until', 'next']) assert.match(grab(html, 'id="tmWtKind"', '</span>'), new RegExp(`data-v="${v}"`));
  assert.match(js, /waitUntil: wUntil \? whm : '', waitNext: !!wNext/);
  assert.match(js, /if \(r\.hasAt !== undefined\) ST\.hasAt = !!r\.hasAt;/);
  assert.match(js, /const NO_WAIT = \{ wait: 0, waitUntil: '', waitNext: false \};/);
  // the menus: the entries that take a setting off are drawn as reset entries
  assert.match(js, /\$\{it\.reset \? ' reset' : ''\}/);
  for (const w of ['No wait after it', 'Don’t stop after it', 'Play the whole song', 'Cancel the set time']) {
    assert.match(js, new RegExp(`label: '${w}'[^}]*icon: 'undo', reset: true`), w);
  }
  assert.match(css, /\.ctx button\.reset \{ color: #ffa94d; font-weight: 600;/);
  assert.match(css, /\.dlg-body button:where\(:not\(\.icon-btn\):not\(\[data-theme\]\):not\(\[hidden\]\):has\(> i\[data-icon\]\)\) \{ display: inline-flex; align-items: center; gap: 6px; \}/);
  // the Timeline: the Stop at rows have their icon
  assert.match(js, /stopAt: 'timer'/);
  // the phone says the new waits
  assert.match(pjs, /else if \(t\.waitUntil\) out\.push\('wait until ' \+ hm12\(t\.waitUntil\)\)/);
});

test('the Scheduler: fade out before the time, the overlap warning, recording schedules, the Play log for Excel', () => {
  // fade before the time: the tick and the seconds (player's card only), the amber tag in the list, Coming up and the queue
  assert.match(html, /<input type="checkbox" id="sePreOn">[\s\S]{0,200}<input type="number" id="sePreSecs" min="1" max="300"/);
  assert.match(js, /fadeBefore: \(it\.card === 'main' \|\| !it\.card \|\| \(DEV && it\.card === DEV\.out\)\) && \$\('#sePreOn'\)\.checked \? sePreSecs\(\) : 0/);
  assert.match(js, /\$\{preTag\(it\.fadeBefore, it\.card\)\}/);
  assert.match(js, /\$\{s\.main && !s\.finish \? preTag\(s\.pre, 'main'\) : ''\}/);      // (not on a time set to END then: its fade-out is not a setting)
  assert.match(js, /t\.sched\.pre > 0 \? ` · \$\{icon\('fade'\)\} the music fades out \$\{t\.sched\.pre\} s before`/);
  assert.match(css, /\.sched-pre \{[^}]*color: #ffc247;/);
  // the overlap warning: the Pi answers confirm + the list; "Save anyway" sends it again with force
  assert.match(js, /r\.confirm && Array\.isArray\(r\.overlap\)/);
  assert.match(js, /ok: 'Save anyway' \}\);\s*if \(!ok\) return;\s*r = await q\('scheduleSave', \{ item, force: true \}/);
  // recording schedules: their list under the schedules, their editor
  assert.match(html, /<button id="recSchedAddBtn"[^>]*><i data-icon="rec"><\/i><span>Add recording schedule<\/span><\/button>/);
  for (const id of ['recSchedBox', 'recSchedList', 'recSchedEditView', 'rsName', 'rsFile', 'rsFileName', 'rsTimes', 'rsTime', 'rsStop', 'rsMinutes', 'rsUntil', 'rsTimeAdd', 'rsRepeat', 'rsDate', 'rsDays', 'rsEnabled', 'rsProblem', 'rsCancel', 'rsSave']) assert.ok(ids(html).has(id), id);
  assert.match(js, /q\('recSchedSave', \{ item \}/);
  assert.match(js, /detail: 'The recordings it made are not touched\.'/);
  assert.match(js, /repeat: it\.ui === 'today' \? 'date' : it\.ui/);
  // History › Play log › Export to Excel…: two CSV files of a month
  assert.match(html, /<span class="play-export" id="playExport" hidden><select id="playExportMonth"[^>]*><\/select><button id="playExportBtn"[^>]*><i data-icon="save"><\/i><span>Export to Excel…<\/span><\/button><\/span>/);
  assert.match(js, /'\/api\/playreport\.csv\?month=' \+ encodeURIComponent\(m\) \+ '&kind=log&k=' \+ k/);
  assert.match(js, /'\/api\/playreport\.csv\?month=' \+ encodeURIComponent\(m\) \+ '&kind=songs&k=' \+ k/);
  assert.match(js, /`BK \(Pi\) Player - Play log \$\{m\}\.csv`/);
});

test('Show / hide has every new button (per browser, as the others)', () => {
  const items = grab(js, 'const SHOW_ITEMS', 'const isShown');
  for (const k of ['recBtn', 'recMarkBtn', 'stopAtBtn', 'transBtn', 'annBtn']) {
    assert.ok(items.includes(`['${k}', `), k);
    assert.ok(grab(js, 'const HIDE_TARGETS', 'const showLabel').includes(`'${k}']`), 'right-click › Hide ' + k);
  }
  assert.match(css, /#app\.hide-stopAtBtn #stopAtBtn, #app\.hide-transBtn #transBtn, #app\.hide-annBtn #annBtn,\s*#app\.hide-recBtn #recBtn:not\(\.rec-on\), #app\.hide-recMarkBtn #recMarkBtn \{ display: none !important; \}/);
});

test('Help has a topic for each new part, in the Pi\'s words', () => {
  for (const id of ['help-stop-at', 'help-between', 'help-fade-before', 'help-overlap', 'help-play-report', 'help-announce', 'help-skip-silence', 'help-operator-lock', 'help-recorder']) assert.match(html, new RegExp(`<details class="help-topic" id="${id}">`), id);
  const rec = grab(html, 'id="help-recorder"', '</details>');
  assert.match(rec, /a second sound card’s input/);
  assert.match(rec, /never from the sound card the player plays on/);
  assert.match(grab(html, 'id="help-operator-lock"', '</details>'), /bk-player unlock/);
  assert.match(grab(html, 'id="help-play-report"', '</details>'), /BK \(Pi\) Player - Play log 2026-12\.csv/);
  assert.match(grab(html, 'id="help-song-timing"', '</details>'), /Until the next song’s set time/);
});
