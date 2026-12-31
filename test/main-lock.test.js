// The operator lock (set on the audio page) on the video player's own requests, and the "first key" flag.
// While the audio player is part of what this Pi does and its lock is on, the main API's requests that change Settings
// or the Scheduler answer 403 { locked: true } without a valid unlock token (header x-bk-unlock) — the same lock, PIN
// and token as on the audio page. Playing, the queue and the library stay free.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');
const { FIRST_KEY } = require('../server/first-key');
const { tmpDir, track } = require('./helpers');

function request(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body || {}));
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'Sec-Fetch-Site': 'same-origin', ...headers } }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {} resolve({ status: res.statusCode, json, left: res.headers['x-bk-unlock-left'] }); });
    });
    r.on('error', reject); r.write(data); r.end();
  });
}
async function make(profile) {
  const root = tmpDir('bklock');
  const app = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'music'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {}, profile, uptime: () => 30,
    tvDrmDir: path.join(root, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); },
    storage: { linux: false }, system: { linux: false }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: { engine: (n) => new MockEngine(n, {}), timers: false, probe: async () => 0, btLinux: false, bt: { pollMs: 3600000 } },
  });
  await app.start();
  const env = { app, root, port: app.port };
  const stop = app.stop.bind(app); let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; await stop(); };
  track(env);
  env.key = () => app.ctx.getKey();
  const hdr = (token) => (token ? { 'x-bk-unlock': token } : {});
  env.q = (name, body, token) => request(env.port, `/api/q/${name}?k=${env.key()}`, body, hdr(token));
  env.aq = (name, body, token) => request(env.port, `/audio/api/q/${name}?k=${env.key()}`, body, hdr(token));
  env.status = async () => (await request(env.port, `/api/status?k=${env.key()}`)).json;
  env.astatus = async () => (await request(env.port, `/audio/api/status?k=${env.key()}`)).json;
  return env;
}

test('no audio player in the profile: there is no operator lock on the video player, and the lock requests say so', async () => {
  const env = await make('video+display');
  assert.equal((await env.status()).lock, null);
  assert.deepEqual((await env.q('lockState')).json, { ok: true, on: false, open: true });
  assert.deepEqual((await env.q('lockUnlock', { pin: '1234' })).json, { ok: true, on: false, open: true });
  const r = await env.q('playerName', { name: 'Hall' });
  assert.equal(r.status, 200);
  assert.equal(r.left, undefined, 'no token was sent: no header');
});

test('the lock set on the audio page locks the video player\'s Settings and Scheduler too; playing stays free', async () => {
  const env = await make('audio+video');
  assert.deepEqual((await env.status()).lock, { on: false }, 'there is a lock, it is off');
  assert.equal((await env.q('playerName', { name: 'Hall' })).status, 200, 'off: nothing is locked');

  assert.equal((await env.aq('lockSet', { newPin: '2468' })).json.ok, true);
  assert.deepEqual((await env.status()).lock, { on: true });

  // Settings, the Scheduler, "What this Pi does", restart: locked, with the words the page shows
  for (const [name, body] of [['playerName', { name: 'Other' }], ['scheduleSave', {}], ['schedulerOn', { on: false }], ['remoteKey', { newKey: 'abcdef12' }],
    ['profileSet', { profile: 'video' }], ['profileModes', {}], ['profileTimeSave', {}], ['profileTimeDelete', {}], ['profileTimeEnable', {}], ['profileTimeBack', {}], ['profileTimeDefault', {}], ['modeLockSet', { newPin: '1111' }], ['saveLocalPaths', {}], ['restartPlayer', {}], ['updateInstall', {}]]) {
    const r = await env.q(name, body);
    assert.equal(r.status, 403, name);
    assert.deepEqual(r.json, { ok: false, locked: true, error: 'Locked — enter the PIN' }, name);
  }
  assert.equal((await env.status()).profile, 'audio+video', 'nothing was changed');
  assert.equal(env.key(), FIRST_KEY);
  // a wrong key is still a plain 403 — not "locked"
  const bad = await request(env.port, '/api/q/playerName?k=nope', { name: 'X' });
  assert.equal(bad.status, 403); assert.notEqual(bad.json && bad.json.locked, true);
  // playing, the queue, the library, reading: free
  for (const name of ['profile', 'system', 'lockState', 'netKeep']) assert.notEqual((await env.q(name, {})).status, 403, name);
  assert.equal((await request(env.port, `/api/pause?k=${env.key()}`)).status, 200, 'a simple command');

  // the audio player's newer settings are locked on its own page too; the queue's "End at…" is playing the music
  for (const name of ['fillFolder', 'nowOutSet', 'printHeadSet', 'rackSave', 'rackUse']) assert.equal((await env.aq(name, {})).status, 403, name);
  for (const p of [{ split: 60 }, { silence: 0 }]) assert.equal((await env.aq('recSettings', p)).status, 403, 'the Recorder: ' + JSON.stringify(p));
  for (const name of ['setEndAt', 'schedulePreview', 'nowOut', 'printHead', 'rackInfo']) assert.equal((await env.aq(name, {})).status, 200, name);
  // the PIN: wrong, then right — the token of the audio page's lock
  let r = await env.q('lockUnlock', { pin: '0000' });
  assert.equal(r.status, 200); assert.equal(r.json.ok, false);
  r = await env.q('lockUnlock', { pin: '2468' });
  assert.equal(r.json.ok, true); assert.ok(r.json.token);
  const token = r.json.token;
  r = await env.q('playerName', { name: 'Hall 2' }, token);
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  assert.ok(Number(r.left) > 60000, 'how long the token is still good comes back with the answer');
  assert.equal(env.app.cfg.get('playerName'), 'Hall 2');
  // the same token opens the audio page's Settings (one unlock for both pages) …
  assert.notEqual((await env.aq('playerName', { name: 'Hall 3' }, token)).status, 403);
  // … lockState / lockKeep know it, lockNow ends it
  r = await env.q('lockState', {}, token);
  assert.equal(r.json.on, true); assert.equal(r.json.open, true);
  assert.equal((await env.q('lockKeep', {}, token)).json.ok, true);
  assert.equal((await env.q('lockNow', {}, token)).json.ok, true);
  r = await env.q('playerName', { name: 'Hall 4' }, token);
  assert.equal(r.status, 403); assert.equal(r.json.locked, true);
  assert.equal((await env.q('lockState', {}, token)).json.open, false);
  // a made-up token opens nothing
  assert.equal((await env.q('profileSet', { profile: 'video' }, 'x'.repeat(32))).status, 403);
  // the lock cannot be taken off from the video player's API
  assert.deepEqual((await env.q('lockSet', { off: true, pin: '2468' })).json, { ok: false, error: 'unknown request' });
  assert.deepEqual((await env.status()).lock, { on: true });
});

test('a picture for the TV screen is Settings too: /api/tvupload is locked', async () => {
  const env = await make('audio+display');
  assert.equal((await env.aq('lockSet', { newPin: '13579' })).json.ok, true);
  const up = await request(env.port, `/api/tvupload?k=${env.key()}&name=a.jpg&kind=image`, {});
  assert.equal(up.status, 403);
  assert.deepEqual(up.json, { ok: false, locked: true, error: 'Locked — enter the PIN' });
  const token = (await env.q('lockUnlock', { pin: '13579' })).json.token;
  const ok = await request(env.port, `/api/tvupload?k=${env.key()}&name=a.jpg&kind=image`, {}, { 'x-bk-unlock': token });
  assert.notEqual(ok.status, 403, 'with the token the upload itself answers');
});

test('keyFirst: both pages are told while the remote key is still the one every new install has', async () => {
  const env = await make('audio+video');
  assert.equal(FIRST_KEY, 'bkpi');
  assert.equal(env.key(), FIRST_KEY, 'a new install');
  assert.equal((await env.status()).keyFirst, true);
  assert.equal((await env.astatus()).keyFirst, true);
  const r = await env.q('remoteKey', { key: 'hall7391' });
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  assert.equal(env.key(), 'hall7391');
  assert.equal((await env.status()).keyFirst, false);
  assert.equal((await env.astatus()).keyFirst, false);
});
