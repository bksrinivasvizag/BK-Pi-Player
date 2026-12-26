// The audio page's 1.3.1 parts (from the Windows BK Audio Player 1.5.20–1.5.22): a song's tags in the queue always show, song
// lengths in the Songs list (an option, off), "Find a setting…" in Settings, and the pre-listen panel's boxed Close and named
// "Add to queue". Source-wiring tests in the style of audio-ui-130: the page's markup, its script and its styles.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings (a plain `git archive` on Windows) must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), css = read('audio/web/app.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };
const ids = new Set([...html.matchAll(/\bid="([^"$]+)"/g)].map(m => m[1]));

test('queue rows: the folder text is in its own span, so the tags stay when the folder line is hidden', () => {
  assert.match(js, /<div class="sub"><span class="qsub-t">\$\{sub\}<\/span>\$\{atTag\(t\)\}/, 'a folder entry');
  assert.match(js, /<div class="sub"><span class="qsub-t">\$\{queueSub\(t\)\}<\/span>/, 'a song');
  assert.match(js, /row\.querySelector\('\.sub \.qsub-t'\)/, 'a YouTube row\'s state changes only the folder text');
  const block = grab(css, 'A SONG\'S TAGS IN THE QUEUE ALWAYS SHOW', '/* =================');
  assert.match(block, /#app\.hide-sub \.row\.q \.t > \.sub, \.theme-studio \.row\.q \.t > \.sub \{ display: flex !important;/, 'the tags show beside the name');
  assert.match(block, /> \.qsub-t, \.theme-studio \.row\.q \.t > \.sub > \.qsub-t \{ display: none !important; \}/, 'only the folder text hides');
  assert.match(block, /\.row\.q \.t > \.sub > \.qsub-t \{[^}]*text-overflow: ellipsis/, 'a long folder path is cut, not the tags');
  assert.match(block, /\.theme-studio \.row\.sched-row \.sub, \.theme-studio \.row\.soon-row \.sub,\s*\.theme-studio \.row\.wifi-row \.sub/, 'Studio keeps the lines other rows need');
});

test('song lengths in the Songs list: an option that is off until it is ticked', () => {
  assert.match(js, /const SHOW_OFF = new Set\(\['resDur'\]\)/);
  assert.match(js, /const isShown = \(k\) => \(SHOW_OFF\.has\(k\) \? S\.show\[k\] === true : S\.show\[k\] !== false\)/);
  assert.match(js, /\['resDur', 'Song lengths in the Songs list \(read as the songs come on screen\)'\]/, 'in Show / hide › Songs');
  assert.match(js, /for \(const k of SHOW_OFF\) S\.show\[k\] = true/, '"Show everything" switches it on');
  assert.match(js, /else if \(v === true && SHOW_OFF\.has\(k\)\) S\.show\[k\] = true/, 'kept in this browser');
  assert.match(js, /<span class="dur">\$\{resDurText\(t\)\}<\/span>/, 'the length at the right of a song row');
  const watch = grab(js, 'function resDurWatch()', 'function resDurSet(');
  assert.match(watch, /if \(!isShown\('resDur'\)\) return;/, 'nothing is asked while it is off');
  assert.match(watch, /new IntersectionObserver\(/, 'only the rows on screen');
  assert.match(watch, /q\('durWant', \{ paths \}, true\)/);
  assert.match(js, /src\.addEventListener\('dur', /, 'a length read later comes as an event');
  assert.match(css, /#app\.hide-resDur \.res \.dur,/);
  assert.match(read('server/audio/http.js'), /const READ_ONLY = new Set\(\[[^\]]*'durWant'[^\]]*\]\);/, 'a read-only request (no state push)');
});

test('Find a setting: the box above the sections, every word list points at a control that exists, every section has its words', () => {
  const box = grab(html, '<div class="search set-find" id="setFind">', '<div class="dlg-body">');
  assert.match(box, /<input id="setFindIn" type="search" placeholder="Find a setting…"/);
  assert.match(box, /id="setFindClear"[^>]*hidden/);
  assert.match(box, /<div class="set-find-info" id="setFindInfo" hidden><span id="setFindCount"><\/span><button id="setFindHelp"/);
  // the other words people use: each points at a control of Settings (a renamed one would be lost)
  const words = grab(js, 'const SET_FIND_WORDS = [', '];\nconst setFindDlg');
  const sels = [...words.matchAll(/\['#([A-Za-z0-9_-]+)', '([^']+)'\]/g)];
  assert.ok(sels.length >= 40, 'the controls\' words');
  const settings = grab(html, 'id="settingsModal"', '<!-- Playlists -->');
  for (const [, id] of sels) assert.ok(settings.includes(`id="${id}"`), `#${id} is in Settings`);
  // every section of Settings has its words, and every word list is a section that exists
  const secWords = grab(js, 'const SET_FIND_SEC = {', '};');
  const named = new Set([...secWords.matchAll(/^\s+(?:'([^']+)'|"([^"]+)"): '/gm)].map(m => m[1] || m[2]));
  const heads = new Set([...settings.matchAll(/<h4>([^<]+)<\/h4>/g)].map(m => m[1].trim().replace(/&#39;/g, "'")));
  heads.add('What this Pi does');                           // (the profile section: web/chrome.js puts it in)
  for (const h of heads) assert.ok(named.has(h), `words for “${h}”`);
  for (const n of named) assert.ok(heads.has(n), `“${n}” is a section`);
  const run = grab(js, 'function setFindRun()', 'function setFindClear(');
  assert.match(run, /terms\.every\(t => secText\.includes\(t\)\)/, 'a section\'s name shows all of it');
  assert.match(run, /SetOrder\.find\(setFindOn\)/, 'the sections this screen leaves out are looked through too');
  assert.match(run, /No setting has “\$\{input\.value\.trim\(\)\}”\./);
  assert.match(js, /if \(topModal\(\) === \$\('#settingsModal'\)\) \{ const f = \$\('#setFindIn'\); f\.focus\(\); f\.select\(\); return; \}/, 'Ctrl+F in Settings');
  assert.match(js, /if \(e\.key === 'Escape' && e\.target\.value\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); setFindClear\(true\); \}/, 'Esc clears first');
  assert.match(js, /if \(m\.id === 'settingsModal' && typeof setFindClear === 'function'\) setFindClear\(\);/, 'closing Settings clears it');
  assert.match(css, /::highlight\(set-find\) \{/);
  const so = read('web/set-order.js');
  assert.match(so, /function find\(on\) \{ on = !!on; if \(on === finding\) return; finding = on; apply\(\); \}/);
  assert.match(so, /flt = !!sc && !showAll && !finding;/);
  assert.match(so, /: \(sc && !showAll \? sc\.names : pageOrder\);/, 'the order does not change while finding');
});

test('pre-listen: Close in a box at the end of the song name; "Add to queue" a named button beside "Play in main"', () => {
  const panel = grab(html, '<div class="cue-row" id="cueRow" hidden>', '</div>\n      </div>');
  assert.match(panel, /<div class="cue-head">\s*<div id="cueName" class="cue-name"><\/div>\s*<button id="cueClose" class="icon-btn small cue-close"/);
  const top = grab(panel, '<div class="cue-top">', '<div class="cue-ctrl">');
  assert.ok(!top.includes('cueAdd') && !top.includes('cueClose'), 'neither is on the top line any more');
  assert.match(panel, /<button id="cueToMain" class="text-btn cue-main"[^>]*>.*<\/button>\s*<button id="cueAdd" class="text-btn cue-main cue-add" title="Add this song to the end of the queue"><i data-icon="plus"><\/i><span>Add to queue<\/span><\/button>/);
  assert.ok(ids.has('cueAdd') && ids.has('cueClose'));
  assert.match(css, /\.cue-row \.cue-close:hover, \.cue-row \.cue-close:focus-visible \{ background: #e5534b;/);
  assert.match(css, /:where\(#app\.vw520\) \.cue-main span \{ display: none; \}/, 'at the narrowest the words hide');
});
