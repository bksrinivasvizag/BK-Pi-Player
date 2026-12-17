// The Pi's clock in the video page's top bar, as on the audio page: the time, ⟳, right-click 24-hour / 12-hour, hide.
// The 12/24-hour choice is ONE setting with the audio player (audio.clock12): through the audio player while it runs,
// straight in the settings while it is off; the pages' state carries it (clock12).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');
const { tmpDir, settle, wait, track } = require('./helpers');

const PAGE = { 'Sec-Fetch-Site': 'same-origin' };
function request(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {} resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
async function make(profile, root = tmpDir('bkclock')) {
  const app = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'music'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {}, profile, uptime: () => 30,
    tvDrmDir: path.join(root, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); },
    storage: { linux: false }, system: { linux: false }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: { engine: (n) => new MockEngine(n, {}), timers: false, probe: async () => 0, btLinux: false, bt: { pollMs: 3600000 } },
  });
  await app.start();
  const key = app.ctx.getKey();
  const env = { app, root, key, port: app.port };
  const stop = app.stop.bind(app); let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; await stop(); };
  track(env);
  env.q = (name, body) => request(env.port, 'POST', `/api/q/${name}?k=${key}`, body || {}, PAGE).then(r => r.json);
  env.status = () => request(env.port, 'GET', `/api/status?k=${key}`, undefined, PAGE).then(r => r.json);
  env.astatus = () => request(env.port, 'GET', `/audio/api/status?k=${key}`, undefined, PAGE).then(r => r.json);
  return env;
}
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

test('the clock’s 12 / 24-hour: one setting with the audio player — kept while it is off, taken by it when it starts', async () => {
  const env = await make('video');
  assert.equal((await env.status()).clock12, false, '24-hour at first');
  const c = await env.q('clock', {});
  assert.ok(c.ok && c.now > 0, 'the page asks the Pi’s time');
  const r = await env.q('clock12', { on: true });
  assert.deepEqual([r.ok, r.clock12, r.msg], [true, true, 'Times are shown in 12 hours (AM / PM)']);
  assert.equal(env.app.cfg.get('audio.clock12'), true, 'kept for the audio player (it is off)');
  assert.equal((await env.status()).clock12, true);
  // the audio player starts with it
  assert.equal((await env.q('profileSet', { profile: 'audio+video' })).ok, true);
  await wait(() => env.app.audio && env.app.audio.running);
  assert.equal(env.app.audio.player.S.clock12, true);
  assert.equal((await env.astatus()).clock12, true, 'the audio page shows 12-hour too');
});

test('the clock’s 12 / 24-hour while the audio player runs: set through it, both pages see it', async () => {
  const env = await make('audio+video');
  await wait(() => env.app.audio && env.app.audio.running);
  const r = await env.q('clock12', { on: true });
  assert.deepEqual([r.ok, r.clock12], [true, true]);
  assert.equal(env.app.audio.player.S.clock12, true);
  assert.equal((await env.status()).clock12, true);
  assert.equal((await env.astatus()).clock12, true);
  // changed on the audio page: the video page's state follows
  await request(env.port, 'POST', `/audio/api/q/clock12?k=${env.key}`, { on: false }, PAGE);
  await settle();
  assert.equal((await env.status()).clock12, false);
  assert.equal((await env.q('clock12', { on: false })).msg, 'Times are shown in 24 hours');
});

test('the video page’s top bar: the clock with ⟳ after the name, right-click menu, Show / hide, kept in step with the state', () => {
  const html = read('web/index.html');
  const header = html.match(/<header class="toolbar">([\s\S]*?)<\/header>/)[1];
  assert.match(header, /<span class="tb-clock-box" id="tbClockBox"><span id="tbClock" class="tb-clock"[^>]*>--:--:--<\/span><button id="clockSync"/);
  assert.ok(header.indexOf('id="tbBrand"') < header.indexOf('id="tbClockBox"') && header.indexOf('id="tbClockBox"') < header.indexOf('id="tvDot"'), 'after the name, before the TV light');
  const d = read('web/display.js');
  assert.match(d, /\['Top bar', \[\['clock', 'Clock'\],/, 'Settings › Show / hide › Top bar › Clock');
  assert.match(d, /\$\('#tbClockBox'\)\.addEventListener\('contextmenu'/);
  for (const t of ['24-hour', '12-hour, AM / PM', 'Check again (internet time)', 'Hide the clock']) assert.ok(d.includes(t), t);
  assert.match(d, /q\('clock12', \{ on: !!on \}\)/);
  assert.match(d, /q\('timeSync', \{\}, \{ quiet: true \}\)/);
  assert.match(d, /q\('clock', \{\}, true\)/);
  assert.match(read('web/core.js'), /piClockState\(\)/);
  assert.match(read('web/app.css'), /#app\.hide-clock #tbClockBox \{ display: none !important; \}/);
});
