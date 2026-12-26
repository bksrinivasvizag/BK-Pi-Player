// Fixes in the web server, system.js, storage.js and thumbs.js: uploads that take longer than five minutes, the
// "video player is switched off" answers, wrong remote keys, upload leftovers, the DHCP watch's own timer, saving
// before "Restart player", a NAS that takes its time, small pictures that can't be made.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createApp } = require('../server/app');
const { System } = require('../server/system');
const { Storage } = require('../server/storage');
const { Thumbs } = require('../server/thumbs');
const { tmpDir, wait, track } = require('./helpers');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

// the whole app on a free port (as test/helpers.js makes it), with this file's own options
async function app(opts = {}) {
  const root = tmpDir();
  const a = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'audio'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: opts.log || (() => {}), profile: opts.profile || 'video+display', uptime: () => 30, msPerSec: 20,
    resumeOnBoot: false, probe: async () => 60, tvDrmDir: path.join(root, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); },
    storage: { linux: false }, system: { linux: false, ...(opts.system || {}) }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    autoUpdate: false, uploadIdleMs: opts.uploadIdleMs, wrongKeyLimit: opts.wrongKeyLimit, wrongKeyMs: opts.wrongKeyMs, audio: opts.audio, audioRetryMs: opts.audioRetryMs,
  });
  await a.start();
  const env = { app: a, root, key: a.cfg.get('remote').key, at: `http://127.0.0.1:${a.port}` };
  return track(env);
}
// a request with the body sent in pieces (gapMs between them); → { status, json } or { error }
function send(env, pathAndQuery, pieces, gapMs = 0) {
  return new Promise((resolve) => {
    const total = pieces.reduce((n, p) => n + p.length, 0);
    const req = http.request(`${env.at}${pathAndQuery}`, { method: 'POST', headers: { 'X-Key': env.key, 'Content-Length': total } }, (res) => {
      let b = ''; res.on('data', d => { b += d; }); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', (e) => resolve({ error: e.code || e.message }));
    (async () => { for (const p of pieces) { req.write(p); if (gapMs) await wait(gapMs); } req.end(); })();
  });
}

test('uploads: no five-minute limit on a whole request; a stalled upload is given up and leaves nothing behind', async () => {
  const env = await app({ uploadIdleMs: 150 });
  assert.equal(env.app.server.server.requestTimeout, 0, 'a big video may take longer than five minutes');
  assert.ok(env.app.server.server.headersTimeout > 0, 'the headers still have their minute');
  const dir = env.app.videoDir;
  // a slow but steady upload gets through
  const ok = await send(env, `/api/upload?dir=${encodeURIComponent(dir)}&name=slow.mp4`, [Buffer.alloc(2000), Buffer.alloc(2000), Buffer.alloc(2000)], 60);
  assert.equal(ok.status, 200); assert.equal(ok.json.ok, true);
  assert.equal(fs.statSync(path.join(dir, 'slow.mp4')).size, 6000);
  // one that stops sending: closed after the idle time, no file and no temporary file kept
  const stalled = await new Promise((resolve) => {
    const req = http.request(`${env.at}/api/upload?dir=${encodeURIComponent(dir)}&name=stalled.mp4`, { method: 'POST', headers: { 'X-Key': env.key, 'Content-Length': 100000 } },
      (res) => { res.resume(); res.on('end', () => resolve('answered ' + res.statusCode)); });
    req.on('error', () => resolve('closed'));
    req.write(Buffer.alloc(1000));
  });
  assert.match(stalled, /closed|answered 500/);
  await wait(100);
  assert.deepEqual(fs.readdirSync(dir).filter(n => /stalled|uploading/.test(n)), []);
});

test('uploads: two of the same name at the same time are both kept (each has its own temporary file)', async () => {
  const env = await app();
  const dir = env.app.videoDir, q = `/api/upload?dir=${encodeURIComponent(dir)}&name=same.mp4`;
  const [a, b] = await Promise.all([send(env, q, [Buffer.alloc(3000, 1), Buffer.alloc(3000, 1)], 40), send(env, q, [Buffer.alloc(5000, 2), Buffer.alloc(5000, 2)], 40)]);
  assert.equal(a.json.ok, true); assert.equal(b.json.ok, true);
  assert.deepEqual([a.json.name, b.json.name].sort(), ['same (2).mp4', 'same.mp4']);
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('same')).map(n => fs.statSync(path.join(dir, n)).size).sort(), [10000, 6000], 'neither was cut or mixed');
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.endsWith('.uploading')), []);
});

test('uploads: a temporary file left by a power cut is removed with the next upload (a fresh one is not)', async () => {
  const env = await app();
  const dir = env.app.videoDir, old = path.join(dir, '.film.mp4.uploading'), fresh = path.join(dir, '.other.mp4.uploading');
  fs.writeFileSync(old, 'x'); fs.writeFileSync(fresh, 'x');
  const twoDays = new Date(Date.now() - 48 * 3600000); fs.utimesSync(old, twoDays, twoDays);
  assert.equal((await send(env, `/api/upload?dir=${encodeURIComponent(dir)}&name=new.mp4`, [Buffer.alloc(100)])).json.ok, true);
  await wait(100);
  assert.equal(fs.existsSync(old), false); assert.equal(fs.existsSync(fresh), true);
});

test('the video player switched off: the library, the queue file, a small picture and an upload all say so', async () => {
  const env = await app({ profile: 'audio' });
  const own = { 'X-Key': env.key, 'sec-fetch-site': 'same-origin' };       // (one of the app's own pages: not passed on to the audio player)
  for (const p of ['/api/library', '/api/queue.m3u8', '/api/thumb?path=' + encodeURIComponent(path.join(env.app.videoDir, 'a.mp4'))]) {
    const r = await fetch(env.at + p, { headers: own }), j = await r.json();
    assert.equal(j.ok, false, p); assert.match(j.error, /switched off/, p);
  }
  const up = await fetch(`${env.at}/api/upload?dir=${encodeURIComponent(env.app.videoDir)}&name=a.mp4`, { method: 'POST', headers: own, body: 'x' });
  assert.match((await up.json()).error, /switched off/);
});

test('wrong remote keys: after too many from one device it waits (also with the right key), then it is let in again', async () => {
  const lines = [];
  const env = await app({ wrongKeyLimit: 5, wrongKeyMs: 400, log: (...a) => lines.push(a.join(' ')) });
  const get = async (p, k) => (await fetch(`${env.at}${p}?k=${k}`)).status;
  assert.equal(await get('/api/status', env.key), 200);
  for (let i = 0; i < 3; i++) assert.equal(await get('/api/status', 'nope' + i), 403);
  assert.equal(await get('/api/status', env.key), 200, 'a few wrong keys: nothing happens');
  await get('/audio/api/status', 'nope');          // the audio player's addresses are counted too (whatever it answers while it is off)
  assert.equal(await get('/api/status', 'nope'), 403);
  assert.equal(await get('/api/status', env.key), 429, 'the fifth wrong key: this device waits');
  assert.equal(await get('/audio/api/status', env.key), 429);
  assert.equal((await fetch(`${env.at}/`)).status, 200, 'the page itself still opens');
  assert.ok(lines.some(l => /5 wrong remote keys/.test(l)), 'written in the log');
  await wait(450);
  assert.equal(await get('/api/status', env.key), 200, 'after the wait');
});

test('Settings › Phone and tablet: the system reply carries the Pi\'s own links', async () => {
  const env = await app();
  const r = await env.app.handlers.system({});
  assert.ok(Array.isArray(r.urls));
  assert.deepEqual(r.urls, env.app.system.urls(env.key));
  for (const u of r.urls) assert.match(u, new RegExp(`^http://[\\d.]+:${env.app.port === env.app.system.port ? env.app.port : '\\d+'}/\\?k=${env.key}$`));
});

test('Settings › Network → automatic: the watch for the router\'s answer has its own timer (the update\'s look stays planned)', async () => {
  const ETH = '75a1216a-9d1a-30cd-8aca-ace5526ec021';
  const nm = async (args) => {
    const a = args.join(' ');
    if (a === '-t -f UUID,TYPE,DEVICE,NAME con show --active') return `${ETH}:802-3-ethernet:eth0:netplan-eth0\n`;
    if (a.startsWith('-g ipv4.method')) return 'manual\n192.168.20.50/24\n192.168.20.1\n192.168.20.1\n';
    if (a === '-g IP4.ADDRESS,IP4.GATEWAY,IP4.DNS device show eth0') return '192.168.20.125/24\n192.168.20.1\n192.168.20.1\n';
    return '';
  };
  const data = {};
  const sys = new System({ cfg: { get: (k, d) => (data[k] === undefined ? d : data[k]), set: (p) => Object.assign(data, p) }, dataDir: tmpDir(), version: '1.0.0', port: 8080, linux: true,
    nmcli: nm, run: async () => ({ code: 0, err: '', out: '' }), log: () => {} });
  assert.equal(sys.autoStart({ firstMs: 3600000 }), true);
  const planned = sys.autoTimer, at = sys.autoAt;
  assert.ok(planned && at > Date.now());
  assert.equal((await sys.netSet({ uuid: ETH, method: 'auto' })).ok, true);
  assert.ok(sys.dhcpTimer, 'the watch runs');
  assert.equal(sys.autoTimer, planned, 'the update\'s timer is the same one');
  assert.equal(planned._destroyed, false, 'and still running');
  assert.equal(sys.autoAt, at);
  // and the other way round: planning the update's look does not stop the watch
  const watch = sys.dhcpTimer;
  sys.autoSchedule(3600000);
  assert.equal(watch._destroyed, false);
  clearTimeout(sys.dhcpTimer); sys.autoStop();
});

test('Restart player: what is playing is saved first, then the caller\'s own last step, then the player leaves', async () => {
  const order = [];
  const sys = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1.0.0', port: 8080, linux: false, exit: () => order.push('exit') });
  sys.beforeExit = async () => { await wait(20); order.push('saved'); };
  assert.equal(sys.restartPlayer(() => order.push('own')).ok, true);
  await wait(450);
  assert.deepEqual(order, ['saved', 'own', 'exit']);
  // a save that fails or hangs does not keep the player from restarting
  const order2 = [], sys2 = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1.0.0', port: 8080, linux: false, exit: () => order2.push('exit') });
  sys2.beforeExit = async () => { throw new Error('no'); };
  sys2.restartPlayer();
  await wait(450);
  assert.deepEqual(order2, ['exit']);
});

test('Restart player in the whole app: the queue and the settings are on the card before the player leaves', async () => {
  let left = 0;
  const env = await app({ system: { exit: () => { left++; } } });
  const file = path.join(env.app.videoDir, 'clip.mp4'); fs.writeFileSync(file, 'x');
  await env.app.player.add([{ path: file, kind: 'video', name: 'clip' }]);
  env.app.cfg.set({ playerName: 'Hall' });
  const saved = () => JSON.parse(fs.readFileSync(path.join(env.app.dataDir, 'config.json'), 'utf8'));
  assert.equal(env.app.handlers.restartPlayer({}).ok, true);
  await wait(500);
  assert.equal(left, 1);
  assert.equal(saved().playerName, 'Hall');
  assert.equal(saved().vq.queue.length, 1);
});

test('adding a NAS may take two minutes: the helper is given that long (other requests keep their 90 seconds)', async () => {
  const seen = [];
  const cfgData = {};
  const st = new Storage({ cfg: { get: (k, d) => (cfgData[k] === undefined ? d : cfgData[k]), set: (p) => Object.assign(cfgData, p), saveNow: () => {} }, musicDir: tmpDir(), linux: true,
    run: async (args, input, ms) => { seen.push([args[0], ms]); return { code: 0, out: '', err: '' }; } });
  const r = await st.nasAdd({ name: 'Music', type: 'smb', host: '192.168.1.5', share: 'Music', user: 'bk', password: 'secret' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(seen.find(x => x[0] === 'nas-add'), ['nas-add', 150000]);
  assert.match(read('server/storage.js'), /runHelper\(args, input, ms = 90000\)/);
});

test('a NAS share with "%" in its name: written with "%%" in the mount units', () => {
  const helper = read('deploy/bk-helper');
  assert.match(helper, /local what_u="\$\{what\/\/%\/%%\}"/);
  assert.match(helper, /\nWhat=\$what_u\n/);
  assert.doesNotMatch(helper, /\nWhat=\$what\n/);
  assert.doesNotMatch(helper, /Description=BK \(Pi\) Player NAS \$what[ \n]/);
});

test('small pictures: one that can\'t be made is not tried again every second; old ones leave the folder', async () => {
  const dir = tmpDir(), src = path.join(tmpDir(), 'broken.mp4');
  fs.writeFileSync(src, 'not a video');
  let runs = 0, now = Date.now();
  const t = new Thumbs({ dir, run: async () => { runs++; return false; }, now: () => now });
  assert.equal(await t.get(src), '');
  const first = runs;
  assert.ok(first >= 1);
  assert.equal(await t.get(src), ''); assert.equal(await t.get(src), '');
  assert.equal(runs, first, 'remembered: ffmpeg is not started again');
  now += 11 * 60000;
  assert.equal(await t.get(src), '');
  assert.ok(runs > first, 'after ten minutes it is tried again');

  // a picture that can be made; kept while it is asked for, removed 60 days after the last time
  const good = path.join(path.dirname(src), 'good.jpg'); fs.writeFileSync(good, 'jpg');
  const ok = new Thumbs({ dir, run: async (args) => { fs.writeFileSync(args[args.length - 1], 'small'); return true; }, now: () => now });
  const out = await ok.get(good);
  assert.ok(out && fs.existsSync(out));
  const stale = path.join(dir, 'aaaaaaaaaaaaaaaaaaaaaaaa.jpg'); fs.writeFileSync(stale, 'old');
  const long = new Date(now - 90 * 24 * 3600000); fs.utimesSync(stale, long, long); fs.utimesSync(out, long, long);
  now += 25 * 3600000;                       // (the folder is looked at once a day)
  assert.equal(await ok.get(good), out, 'asked for again: its date moves on');
  await wait(100);
  assert.equal(fs.existsSync(out), true);
  assert.equal(fs.existsSync(stale), false, 'nobody asked for it in 60 days');
});

test('the audio player that could not start is put away and tried again (its saved queue is not lost)', async () => {
  const { MockEngine } = require('../server/audio/engine/mock');
  let fails = 1;
  const lines = [];
  const env = await app({ profile: 'audio', audioRetryMs: 60, log: (...a) => lines.push(a.join(' ')),
    audio: { engine: (name) => { const e = new MockEngine(name, {}); if (name === 'main' && fails-- > 0) e.start = async () => { throw new Error('the sound engine did not answer'); }; return e; },
      timers: false, probe: async () => 0, schedulerRun: false, backupRun: false, btRun: false, bt: { pollMs: 3600000 } } });
  assert.ok(lines.some(l => /audio player: could not start \(the sound engine did not answer\) — trying again/.test(l)), lines.join('\n'));
  await wait(400);
  assert.equal(env.app.audio.running, true, 'the second try worked');
  assert.ok(env.app.audio.player, 'the audio player is there');
  const r = await fetch(`${env.at}/audio/api/status?k=${env.key}`);
  assert.equal(r.status, 200);
});

test('the automatic update waits while a YouTube download is going or the Recorder records (a restart would cut them)', async () => {
  const e = await app({ profile: 'audio+video' });
  const { system, youtube, audio } = e.app;
  assert.equal(system.busy(), false, 'nothing plays, nothing is saved, nothing is recorded');
  youtube.jobs.push({ id: 'x', state: 'saving' });
  assert.equal(system.busy(), true, 'a video is being saved');
  youtube.jobs.length = 0;
  audio.youtube.jobs.push({ id: 'y', state: 'waiting' });
  assert.equal(system.busy(), true, 'a song waits to be saved');
  audio.youtube.jobs.length = 0;
  assert.equal(system.busy(), false);
  audio.recorder.job = { file: 'x.mp3' };
  assert.equal(system.busy(), true, 'a recording runs');
  audio.recorder.job = null;
  assert.equal(system.busy(), false);
});

test('Recorders 1–3: the automatic update waits while one records, and a restart saves them all first; a backup saves the video queue first', async () => {
  const e = await app({ profile: 'audio+video' });
  const { system, audio, player } = e.app;
  assert.equal(system.busy(), false);
  const was = audio.rack.recording;
  audio.rack.recording = () => true;
  assert.equal(system.busy(), true, 'Recorder 1, 2 or 3 records');
  audio.rack.recording = was;
  assert.equal(system.busy(), false);

  const closed = [];
  for (const k of ['rack', 'recorder', 'nowText']) { const x = audio[k], c = x.close.bind(x); x.close = async () => { closed.push(k); if (k === 'nowText') throw new Error('a NAS that is off'); return c(); }; }
  await system.beforeExit();
  assert.deepEqual(closed.sort(), ['nowText', 'rack', 'recorder'], 'each is closed, also when one of them fails');

  let saved = 0; const save = player.save.bind(player);
  player.save = () => { saved++; return save(); };
  audio.backup.snapshot();
  assert.equal(saved, 1, 'the backup holds the queue as it is now');
});

test('a waveform being read ends when the audio player is switched off (no ffmpeg stays behind)', async () => {
  const e = await app({ profile: 'audio+video' });
  const { audio } = e.app;
  const ctx = audio.ctx;
  assert.equal(ctx.waves, undefined, 'nothing is there until a page asks');
  await audio.handlers.wave({ path: 'x.mp3' });
  assert.equal(ctx.waves.closed, false);
  assert.equal(ctx.waves.dir, path.join(ctx.dataDir, 'waves'));
  let ended = '';
  ctx.waves.child = { kill: (sig) => { ended = sig; } };
  await audio.stop();
  assert.equal(ended, 'SIGKILL'); assert.equal(ctx.waves.closed, true);
});

test('"Restart player" waits for the last lines of the Play log and the Schedule log', async () => {
  const e = await app({ profile: 'audio+video' });
  const { system, audio } = e.app, order = [];
  audio.rack.close = async () => { order.push('recorders'); };
  for (const k of ['play', 'sched']) { const l = audio.ctx.logs[k], d = l.done.bind(l); l.done = async () => { order.push(k); return d(); }; }
  await system.beforeExit();
  assert.equal(order[0], 'recorders', 'first what still writes a line');
  assert.deepEqual(order.slice(1).sort(), ['play', 'sched']);
});
