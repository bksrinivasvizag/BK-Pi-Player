// The icon that switches between a full page and its phone remote (and back): one on each of the four pages,
// the same screen is kept (video app: "?r=<route>" to the phone, "#<route>" to the full page), and the audio
// server's address rewriting (server/audio-mount.js) must leave the new audio links as they are.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rewrite } = require('../server/audio-mount');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('each of the four pages has its switch icon', () => {
  // full pages: a phone icon in the toolbar (the icon exists in that page's own icon set)
  for (const [html, js] of [['web/index.html', 'web/core.js'], ['audio/web/index.html', 'audio/web/app.js']]) {
    assert.match(read(html), /<button id="phoneBtn" class="icon-btn"[^>]*><i data-icon="phone"><\/i><\/button>/, html);
    assert.match(read(js), /\n\s*phone: '<rect/, js + ' has a phone icon');
  }
  // the video phone remote: a monitor icon in its top bar (a link), with the icon drawn by the page
  assert.match(read('phone/index.html'), /<header class="top">[\s\S]*?<a id="fullIcon" class="iconbtn plain full-icon" href="\/"[\s\S]*?<\/header>/);
  assert.match(read('phone/app.js'), /\n\s*monitor: '<rect/);
  assert.match(read('phone/app.js'), /\$\('#fullIcon'\)\.innerHTML = ic\('monitor'\)/);
  // the audio phone remote already had its monitor icon in the top bar
  assert.match(read('audio/phone/index.html'), /<a id="fullLink" class="iconbtn full-link"/);
});

test('the video app keeps the screen: full page → "/phone/?k=KEY&r=ROUTE", phone → "/?k=KEY#ROUTE"', () => {
  const modes = read('web/modes.js');
  assert.match(modes, /const phoneUrl = \(\) => \{[\s\S]*?'\/phone\/'/);
  assert.match(modes, /q\.push\('k=' \+ encodeURIComponent\(KEY\)\)/);
  assert.match(modes, /ROUTE !== 'home'\) q\.push\('r=' \+ encodeURIComponent\(ROUTE\)\)/);
  assert.match(modes, /\$\('#phoneBtn'\)\.addEventListener\('click', \(\) => location\.assign\(phoneUrl\(\)\)\)/);
  const ph = read('phone/app.js');
  // the phone remote: the link (top icon + footer) carries the open screen as #route; "?r=" opens a screen once and is taken out of the address
  assert.match(ph, /const h = '\/\?k=' \+ KQ \+ \(ROUTE && ROUTE !== 'home' \? '#' \+ ROUTE : ''\); \$\('#fullIcon'\)\.href = h; \$\('#fullLink'\)\.href = h;/);
  assert.match(ph, /searchParams\.get\('r'\)[\s\S]*?searchParams\.delete\('r'\)[\s\S]*?if \(r && modeByRoute\(r\)\) \{ startRoute = r;/);
  // only a known screen opens (a made-up ?r= is ignored: the phone remote starts on Home)
  assert.match(ph, /const MODES = \[[\s\S]*?route: 'player'[\s\S]*?route: 'slideshow'/);
});

test('the audio player: toolbar phone icon → its phone remote, and the remote\'s monitor icon comes back to the audio page', () => {
  const a = read('audio/web/app.js');
  assert.match(a, /\$\('#phoneBtn'\)\.addEventListener\('click', \(\) => location\.assign\('\/audio\/phone\/' \+ \(KEY \? '\?k=' \+ encodeURIComponent\(KEY\) : ''\)\)\)/);
  assert.match(read('audio/phone/app.js'), /const FULL_URL = '\/audio\/\?k=' \+ encodeURIComponent\(K\);/);
  // the server prefixes "/api…", "/phone…" … inside quotes of the audio page's source: the two new links start with /audio and stay as they are
  assert.equal(rewrite(`location.assign('/audio/phone/' + x); const FULL_URL = '/audio/?k=' + k;`), `location.assign('/audio/phone/' + x); const FULL_URL = '/audio/?k=' + k;`);
});
