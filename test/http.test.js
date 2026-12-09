// The web server: key, live updates, requests, Stream Deck commands, upload, thumbnails.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeApp, makeFiles, settle, wait } = require('./helpers');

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
const cmd = (env, name, extra = '') => req(env.app.port, 'GET', `/api/${name}?k=${env.key}${extra}`);

async function setup() {
  const env = await makeApp();
  env.key = env.app.ctx.getKey();
  env.files = makeFiles(path.join(env.root, 'videos', 'S'), ['a.mp4', 'b.mp4', 'c.jpg']);
  return env;
}

test('the key is needed for /api, not for the pages; the first key is "bkpi"', async () => {
  const env = await setup();
  assert.equal(env.key, 'bkpi');
  assert.equal((await req(env.app.port, 'GET', '/api/status')).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/api/status?k=wrong')).status, 403);
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).status, 200);
  assert.equal((await req(env.app.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).status, 200);
  assert.notEqual((await req(env.app.port, 'GET', '/')).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/../package.json')).status, 404);
  assert.equal((await req(env.app.port, 'GET', '/phone')).status, 302);
  await env.app.stop();
});

test('requests and Stream Deck commands change the queue player; the state has q and tv', async () => {
  const env = await setup();
  const added = await q(env, 'add', { paths: env.files });
  assert.equal(added.json.ok, true);
  assert.equal(added.json.added, 3);
  let s = (await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json;
  assert.equal(s.q.count, 3);
  assert.equal(s.q.playing, false);
  assert.equal(s.tv.on, true);
  assert.equal(s.tv.mode, 'queue');
  const list = (await q(env, 'queue')).json;
  assert.deepEqual(list.items.map(i => [i.name, i.kind]), [['a', 'video'], ['b', 'video'], ['c', 'picture']]);
  await q(env, 'play', { id: list.items[0].id }); await settle();
  assert.equal(env.screen.shown, env.files[0]);
  await cmd(env, 'next'); await settle(10);
  assert.equal(env.screen.shown, env.files[1]);
  await cmd(env, 'playpause'); await settle();
  assert.equal(env.screen.paused, true);
  await cmd(env, 'playpause'); await settle();
  await cmd(env, 'jump', '&s=15'); await settle();
  assert.equal(env.screen.pos, 15);
  await cmd(env, 'loop'); await cmd(env, 'shuffle'); await cmd(env, 'stopafter'); await settle();
  s = (await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json;
  assert.equal(s.q.loop, 'all'); assert.equal(s.q.shuffle, true); assert.equal(s.q.stopAfter, true);
  await cmd(env, 'volume', '&v=40'); await settle();
  assert.equal(env.tv.opts().volume, 40);
  await cmd(env, 'mute'); await settle();
  assert.equal(env.tv.opts().mute, true);
  await cmd(env, 'stop'); await settle();
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).json.q.playing, false);
  assert.equal((await cmd(env, 'nonsense')).status, 404);
  assert.equal((await q(env, 'nonsense')).json.ok, false);
  await env.app.stop();
});

test('live state over SSE: queue changes arrive', async () => {
  const env = await setup();
  const events = [];
  await new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: env.app.port, path: `/api/events?k=${env.key}` }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => { events.push(d); if (events.join('').includes('"count":1')) { r.destroy(); resolve(); } });
    });
    r.end();
    setTimeout(() => q(env, 'add', { paths: [env.files[0]] }), 100);
  });
  const all = events.join('');
  assert.match(all, /event: state/);
  assert.match(all, /"count":1/);
  await env.app.stop();
});

test('upload: a video or picture into a library folder; refused outside it or for other files', async () => {
  const env = await setup();
  const dir = path.join(env.root, 'videos', 'S');
  const up = (d, n, body = 'x') => req(env.app.port, 'POST', `/api/upload?k=${env.key}&dir=${encodeURIComponent(d)}&name=${encodeURIComponent(n)}`, body);
  assert.equal((await up(dir, 'new.mp4')).json.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'new.mp4')), true);
  assert.equal((await up(dir, 'new.mp4')).json.name, 'new (2).mp4');          // never overwrites
  assert.equal((await up(dir, 'pic.jpg')).json.ok, true);
  assert.equal((await up(dir, 'song.mp3')).status, 400);                      // not a video or picture
  assert.equal((await up(dir, 'notes.txt')).status, 400);
  assert.equal((await up(env.root, 'x.mp4')).status, 403);                    // outside the folders
  await env.app.stop();
});

test('library: folders, browse and search show videos and pictures; thumbnails only inside the library', async () => {
  const env = await setup();
  await wait(150);
  const root = path.join(env.root, 'videos');
  const f = (await q(env, 'folders')).json;
  assert.ok(f.items.some(x => x.root === root && x.count === 3));
  const b = (await q(env, 'browse', { root, key: 'S' })).json;
  assert.deepEqual(b.songs.map(s => [s.name, s.kind]), [['a', 'video'], ['b', 'video'], ['c', 'picture']]);
  const s = (await q(env, 'search', { q: 'b' })).json;
  assert.equal(s.items[0].name, 'b');
  const lib = (await req(env.app.port, 'GET', `/api/library?k=${env.key}`)).json;
  assert.deepEqual(lib.folders[0].tracks.map(t => t[4]), [1, 1, 2]);           // 1 video, 2 picture
  // (the pretend ffmpeg makes nothing: 404; a path outside the library: 404)
  assert.equal((await req(env.app.port, 'GET', `/api/thumb?k=${env.key}&path=${encodeURIComponent(env.files[0])}`)).status, 404);
  assert.equal((await req(env.app.port, 'GET', `/api/thumb?k=${env.key}&path=${encodeURIComponent(path.join(env.root, 'x.mp4'))}`)).status, 404);
  await env.app.stop();
});

test('a new remote key stops the old one at once', async () => {
  const env = await setup();
  const r = (await q(env, 'remoteKey', { key: 'hall7' })).json;
  assert.equal(r.ok, true);
  assert.equal((await req(env.app.port, 'GET', `/api/status?k=${env.key}`)).status, 403);
  assert.equal((await req(env.app.port, 'GET', '/api/status?k=hall7')).status, 200);
  assert.equal((await q({ ...env, key: 'hall7' }, 'remoteKey', { key: 'a b' })).json.ok, false);
  await env.app.stop();
});

test('request names may have digits: letters, then letters or digits, up to 30 characters', async () => {
  const env = await setup();
  assert.equal((await q(env, 'clock12', {})).status, 200, 'a digit in the name is not a bad request');
  assert.equal((await q(env, 'abc2', {})).json.error, 'unknown request');
  for (const bad of ['2abc', 'abc_2', 'a'.repeat(31)]) assert.equal((await q(env, bad, {})).status, 400, bad);
  assert.equal((await q(env, 'queue', {})).status, 200, 'the existing names still work');
  await env.app.stop();
});
