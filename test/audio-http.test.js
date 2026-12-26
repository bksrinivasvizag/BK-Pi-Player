// The web server: key, live updates, requests, Stream Deck commands, upload, downloads.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, wait, tmpDir, track } = require('./audio-helpers');

function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    r.end();
  });
}
const q = (env, name, body) => req(env.app.port, 'POST', `/api/q/${name}?k=${env.key}`, body || {}, { 'Content-Type': 'application/json' });

async function setup() {
  const env = await makeApp({ listen: true });
  env.key = env.app.ctx.getKey();
  env.files = makeSongs(path.join(env.root, 'music', 'S'), ['a__30s.mp3', 'b__30s.mp3']);
  return env;
}

test('the key is needed for /api, not for the pages', async () => {
  const env = await setup();
  assert.equal((await req(env.app.port, 'GET', '/api/status')).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/api/status?k=wrong')).status, 403);
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).status, 200);
  assert.equal((await req(env.app.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).status, 200);
  assert.notEqual((await req(env.app.port, 'GET', '/')).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/../package.json')).status, 404);
  assert.equal((await req(env.app.port, 'GET', '/phone')).status, 302);
  await env.app.stop();
});

test('requests and Stream Deck commands; live state over SSE', async () => {
  const env = await setup();
  const events = [];
  const sse = track(http.get({ host: '127.0.0.1', port: env.app.port, path: `/api/events?k=${env.key}` }, (res) => {
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /event: (\w+)/.exec(block); const data = /data: (.*)/.exec(block); if (ev && data) events.push({ ev: ev[1], data: JSON.parse(data[1]) }); } });
  }));
  // (what must come is waited for: a fixed wait is too short on a busy computer)
  const until = async (cond) => { const t = Date.now(); while (!cond() && Date.now() - t < 5000) await wait(10); };
  await until(() => events.length);
  assert.equal(events[0].ev, 'state');
  const r = await q(env, 'add', { paths: env.files, how: 'play' });
  assert.equal(r.json.ok, true);
  await until(() => events.some(e => e.ev === 'toast' && /Playing “a__30s”/.test(e.data.msg)) && events.some(e => e.ev === 'state' && e.data.title === 'a__30s' && e.data.playing));
  assert.ok(events.some(e => e.ev === 'toast' && /Playing “a__30s”/.test(e.data.msg)));
  assert.ok(events.some(e => e.ev === 'state' && e.data.title === 'a__30s' && e.data.playing));
  assert.equal((await req(env.app.port, 'GET', `/api/next?k=${env.key}`)).json.command, 'next');
  await until(() => events.filter(e => e.ev === 'state').at(-1).data.title === 'b__30s');
  assert.equal(events.filter(e => e.ev === 'state').at(-1).data.title, 'b__30s');
  assert.equal((await req(env.app.port, 'GET', `/api/volume?v=40&k=${env.key}`)).status, 200);
  assert.equal(env.P.S.volume, 40);
  assert.equal((await req(env.app.port, 'GET', `/api/nonsense?k=${env.key}`)).status, 404);
  assert.equal((await q(env, 'nonsense')).json.error, 'unknown request');
  const qq = await q(env, 'queue');
  assert.deepEqual(qq.json.items.map(t => t.name), ['a__30s', 'b__30s']);
  sse.destroy();
  await env.app.stop();
});

test('upload a song into the music folder; refused outside it or for other files', async () => {
  const env = await setup();
  const dir = env.app.musicDir;
  const up = (d, name, body) => req(env.app.port, 'POST', `/api/upload?k=${env.key}&dir=${encodeURIComponent(d)}&name=${encodeURIComponent(name)}`, body, { 'Content-Type': 'application/octet-stream' });
  const ok = await up(dir, 'New song.mp3', Buffer.alloc(5000, 1));
  assert.equal(ok.json.ok, true);
  assert.equal(fs.statSync(path.join(dir, 'New song.mp3')).size, 5000);
  const again = await up(dir, 'New song.mp3', Buffer.alloc(10, 1));
  assert.equal(again.json.name, 'New song (2).mp3');
  assert.equal((await up(tmpDir('outside'), 'x.mp3', 'x')).status, 403);
  assert.equal((await up(dir, 'evil.sh', 'x')).status, 400);
  assert.equal((await up(dir, '../../x.mp3', 'x')).json.name, 'x.mp3', 'only the file name is used');
  await env.app.stop();
});

test('library, queue and playlist downloads', async () => {
  const env = await setup();
  await q(env, 'add', { paths: env.files });
  await q(env, 'playlistSave', { name: 'Morning' });
  const lib = await req(env.app.port, 'GET', `/api/library?k=${env.key}`);
  assert.equal(lib.json.ok, true); assert.ok(Array.isArray(lib.json.folders));
  const m3u = await req(env.app.port, 'GET', `/api/queue.m3u8?k=${env.key}`);
  assert.match(m3u.headers['content-disposition'], /Queue\.m3u8/);
  assert.match(m3u.text, /#EXTINF:-1,a__30s/);
  const pl = await req(env.app.port, 'GET', `/api/playlist.m3u8?k=${env.key}&name=Morning`);
  assert.equal(pl.status, 200); assert.match(pl.text, /#PLAYLIST:Morning/);
  await env.app.stop();
});

test('a new remote key stops the old one at once', async () => {
  const env = await setup();
  const r = await q(env, 'remoteKey', { key: 'bk2026' });
  assert.equal(r.json.key, 'bk2026');
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/api/status?k=bk2026')).status, 200);
  const bad = await req(env.app.port, 'POST', '/api/q/remoteKey?k=bk2026', { key: 'a b' }, { 'Content-Type': 'application/json' });
  assert.equal(bad.json.ok, false);
  const qr = await req(env.app.port, 'POST', '/api/q/qr?k=bk2026', { text: 'http://bkplayer.local:8080/?k=bk2026' }, { 'Content-Type': 'application/json' });
  assert.match(qr.json.svg, /^<svg/);
  await env.app.stop();
});

test('settings and options answer with every setting', async () => {
  const env = await setup();
  for (const [what, value] of [['transition', 'fade5'], ['fadeLen', 8], ['timeMode', 'both'], ['ytQuality', '320'], ['speed', 1.25], ['leveling', true], ['resumeOnBoot', true]]) {
    assert.equal((await q(env, 'set', { what, value })).json.ok, true, what);
  }
  assert.equal((await q(env, 'set', { what: 'transition', value: 'bogus' })).json.ok, false);
  const s = (await q(env, 'settings')).json;
  assert.equal(s.transition, 'fade5'); assert.equal(s.fadeLen, 8); assert.equal(s.timeMode, 'both'); assert.equal(s.ytQuality, '320');
  assert.equal(s.speed, 1.25); assert.equal(s.leveling, true); assert.equal(s.resumeOnBoot, true);
  assert.equal(env.main.want.leveling, true); assert.equal(env.main.want.speed, 1.25);
  assert.ok(s.remote.urls[0].includes(`?k=${env.key}`));
  const o = (await q(env, 'options')).json;
  assert.equal(o.transitions.length, 8); assert.equal(o.sleeps.at(-1).value, 'end');
  await settle();
  await env.app.stop();
});

test('the player’s own name: the Pi’s name until one is chosen; in the pages’ state; empty goes back', async () => {
  const env = await setup();
  const os = require('os');
  let s = (await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json;
  assert.equal(s.name, os.hostname(), 'none chosen: the Pi’s network name');
  let r = (await q(env, 'playerName', { name: '  Murli   Hall\nTV  ' })).json;
  assert.deepEqual([r.ok, r.name], [true, 'Murli Hall TV'], 'spaces and line breaks tidied');
  s = (await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json;
  assert.equal(s.name, 'Murli Hall TV');
  assert.equal(env.app.cfg.get('playerName'), 'Murli Hall TV', 'kept in the settings (a restart keeps it)');
  const sys = (await q(env, 'system')).json;
  assert.deepEqual([sys.playerName, sys.name], ['Murli Hall TV', 'Murli Hall TV']);
  r = (await q(env, 'playerName', { name: 'x'.repeat(80) })).json;
  assert.equal(r.name.length, 40, '40 letters at most');
  r = (await q(env, 'playerName', { name: '' })).json;
  assert.equal(r.name, os.hostname(), 'empty: the Pi’s name again');
  await env.app.stop();
});
test('request names may have digits (clock12, fadeNow): the route takes letters then letters or digits, up to 30', async () => {
  const env = await setup();
  const r = await q(env, 'clock12', { on: true });
  assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.equal(r.json.clock12, true);
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json.clock12, true);
  assert.equal((await q(env, 'clock12', { on: false })).json.clock12, false);
  assert.equal((await q(env, 'timeline', { hours: 2 })).json.ok, true);
  assert.equal((await q(env, 'nope2', {})).json.error, 'unknown request', 'a name with a digit that is not a request: unknown, not "bad request"');
  for (const bad of ['2clock', 'clock_12', 'a'.repeat(31), 'clock%2012']) assert.equal((await q(env, bad, {})).status, 400, bad);
  assert.equal((await q(env, 'a'.repeat(30), {})).status, 200, '30 characters are fine');
  await env.app.stop();
});
