// Settings shows only the sections a screen needs (web/settings.js SET_SCOPES, audio/web/app.js AUDIO_SETTINGS): every name in those lists
// must be a real section heading of that page — a misspelt name would silently hide the section on its own screen.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const headings = (html) => new Set([...html.matchAll(/<h4>([^<]+?)(?:\s*<span[^>]*>.*?<\/span>)?<\/h4>/g)].map(m => m[1].trim()));
// the text of a `const NAME = …;` statement of a page script (to the line that starts the next top-level statement)
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };

test('video app: every section named in SET_SCOPES is a heading of Settings', () => {
  const js = read('web/settings.js'), sections = headings(read('web/index.html'));
  const code = grab(js, 'const SS_SETTINGS', 'const onSlideshowScreen');
  const scopes = new Function(code + '; return SET_SCOPES;')();
  assert.deepEqual(Object.keys(scopes).sort(), ['pictures', 'player', 'slideshow', 'videos', 'youtube']);   // (Home has none: everything)
  for (const [route, sc] of Object.entries(scopes)) {
    assert.ok(sc.label, route + ' has a label');
    assert.equal(sc.names[0], 'What this Pi does', route + ': "What this Pi does" is first');
    assert.equal(new Set(sc.names).size, sc.names.length, route + ' names a section twice');
    for (const n of sc.names) assert.ok(sections.has(n), `${route}: "${n}" is not a Settings section`);
  }
  // each screen has its own section
  assert.ok(scopes.pictures.names.includes('Pictures') && !scopes.pictures.names.includes('Videos (loop)'));
  assert.ok(scopes.videos.names.includes('Videos (loop)') && !scopes.videos.names.includes('Pictures'));
  assert.ok(scopes.youtube.names.includes('YouTube') && !scopes.youtube.names.includes('Slideshow playback'));
  assert.ok(scopes.slideshow.names.includes('Slideshow playback') && scopes.slideshow.names.includes('Background music'));
});

test('audio app: every section named in AUDIO_SETTINGS is a heading of its Settings', () => {
  const js = read('audio/web/app.js'), sections = headings(read('audio/web/index.html'));
  sections.add('What this Pi does');                                    // (added to the window by web/chrome.js)
  const sc = new Function(grab(js, 'const AUDIO_SETTINGS', 'if (window.SetOrder) SetOrder.init') + '; return AUDIO_SETTINGS;')();
  assert.equal(sc.names[0], 'What this Pi does');
  for (const n of sc.names) assert.ok(sections.has(n), `"${n}" is not a section of the audio page's Settings`);
});

test('the shared module filters by scope and has the "Show all settings" switch', () => {
  const js = read('web/set-order.js');
  for (const s of ['scope', 'reveal', 'ctx-off', 'data-setall', 'Show all settings']) assert.ok(js.includes(s), s);
});
