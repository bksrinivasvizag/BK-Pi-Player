// Settings › What this Pi does: the five profiles, the /audio/ mount of the audio player, the config namespacing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');
const Profiles = require('../server/profiles');
const ALL = Profiles.INTERNAL;       // audio + video + every TV mode: tests only, never listed, never accepted by profileSet
const { rewrite } = require('../server/audio-mount');
const { tmpDir, settle, wait, track, makeApp } = require('./helpers');

async function make(profile, extra = {}) {
  const root = extra.root || tmpDir('bkprof');
  const engines = {};
  const app = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'music'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {}, profile, uptime: () => 30,
    tvDrmDir: path.join(root, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); },
    storage: { linux: false }, system: { linux: false }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: { engine: (n) => (engines[n] = new MockEngine(n, {})), timers: false, probe: async () => 0, btLinux: false, bt: { pollMs: 3600000 } },
  });
  await app.start();
  const key = app.ctx.getKey();
  const env = { app, root, engines, key, H: app.handlers, port: app.port };
  const stop = app.stop.bind(app); let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; await stop(); };
  track(env);
  env.q = (name, body) => request(env.port, 'POST', `/api/q/${name}?k=${key}`, body || {}, PAGE).then(r => r.json);     // (as the page asks)
  env.aq = (name, body) => request(env.port, 'POST', `/audio/api/q/${name}?k=${key}`, body || {}, PAGE).then(r => r.json);
  return env;
}
function request(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, text, json, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const OFF = /is switched off in Settings › What this Pi does/;
// what a browser sends with every request of this app's own pages (fetch, EventSource, <img>); Companion, curl… do not
const PAGE = { 'Sec-Fetch-Site': 'same-origin' };

test('the five profiles: tiles, features, TV modes, the tile to open straight away, labels', () => {
  const d = (p) => Profiles.describe(p);
  assert.deepEqual(Profiles.PROFILES, ['audio', 'video', 'audio+display', 'video+display', 'audio+video']);
  assert.equal(Profiles.DEFAULT_PROFILE, 'video+display');
  assert.deepEqual(d('audio').tiles.map(t => t.id), ['audio']);
  assert.deepEqual(d('audio').features, { audio: true, video: false, display: false, youtube: false });
  assert.deepEqual(d('audio').tvModes, []); assert.equal(d('audio').direct, 'audio');
  assert.deepEqual(d('video').tiles.map(t => t.id), ['video']);
  assert.deepEqual(d('video').features, { audio: false, video: true, display: false, youtube: true }, 'the video player has its YouTube window');
  assert.deepEqual(d('video').tvModes, ['queue']); assert.equal(d('video').direct, 'video');
  assert.deepEqual(d('audio+display').tiles.map(t => t.id), ['audio', 'pictures', 'videos', 'slideshow']);
  assert.deepEqual(d('audio+display').features, { audio: true, video: false, display: true, youtube: false });
  assert.deepEqual(d('audio+display').tvModes, ['pictures', 'videos', 'slideshow']); assert.equal(d('audio+display').direct, null);
  assert.deepEqual(d('video+display').tiles.map(t => t.id), ['video', 'pictures', 'videos', 'youtube', 'slideshow']);
  assert.deepEqual(d('video+display').features, { audio: false, video: true, display: true, youtube: true });
  assert.deepEqual(d('video+display').tvModes, ['queue', 'pictures', 'videos', 'youtube', 'slideshow']);
  // the two players: no pictures, videos (loop), YouTube link, slideshow; Home has both player tiles
  assert.deepEqual(d('audio+video').tiles.map(t => t.id), ['audio', 'video']);
  assert.deepEqual(d('audio+video').features, { audio: true, video: true, display: false, youtube: true }, 'the video player has its YouTube window');
  assert.deepEqual(d('audio+video').tvModes, ['queue']); assert.equal(d('audio+video').direct, null);
  assert.deepEqual(d('audio+video').choices, [], 'no display modes to tick');
  assert.equal(d('audio+video').label, 'Audio Player + Video player');
  assert.equal(d('audio+video').summary, 'Audio player · Video player');
  assert.deepEqual(d(ALL).tiles.map(t => t.id), ['audio', 'video', 'pictures', 'videos', 'youtube', 'slideshow']);
  assert.deepEqual(d(ALL).tiles[1], { id: 'video', label: 'Video player' });
  assert.deepEqual(d(ALL).features, { audio: true, video: true, display: true, youtube: true });
  assert.equal(d(ALL).direct, null);
  assert.deepEqual(Profiles.LABELS, { audio: 'Audio Player', 'audio+display': 'Audio Player + Display', video: 'Video player', 'video+display': 'Video player + Display',
    'audio+video': 'Audio Player + Video player', [ALL]: 'Everything (tests only)' });
  assert.ok(!Profiles.all().some(p => p.id === ALL || p.id === 'all'), 'no "all" in the list');
  assert.equal(d('audio+display').summary, 'Audio player · Pictures · Videos (loop) · Slideshow');
  assert.equal(d('nonsense').profile, 'video+display');
  assert.equal(Profiles.clean('all'), 'video+display'); assert.equal(Profiles.valid('all'), false); assert.equal(Profiles.valid(ALL), false);
});

test('profile / profileSet and the profile fields of /api/status', async () => {
  const env = await make('video+display');
  let r = await env.q('profile');
  assert.equal(r.ok, true); assert.equal(r.profile, 'video+display'); assert.equal(r.direct, null);
  assert.equal(r.profiles.length, 5); assert.deepEqual(Object.keys(r.labels), Profiles.PROFILES);
  assert.ok(!JSON.stringify(r).includes('ALL') && !r.profiles.some(p => p.id === 'all')); assert.equal(r.labels.audio, 'Audio Player'); assert.ok(r.summary);
  assert.equal((await env.q('profileSet', { profile: 'bogus' })).ok, false);
  assert.equal((await env.q('profileSet', { profile: 'all' })).ok, false, 'the removed "all"');
  assert.equal((await env.q('profileSet', { profile: ALL })).ok, false, 'the internal profile is not reachable');
  assert.equal((await env.q('profile')).profile, 'video+display', 'unchanged');
  r = await env.q('profileSet', { profile: 'audio' });
  assert.equal(r.ok, true); assert.equal(r.profile, 'audio'); assert.equal(r.direct, 'audio'); assert.deepEqual(r.tvModes, []);
  const s = (await request(env.port, 'GET', `/api/status?k=${env.key}`, undefined, PAGE)).json;
  assert.equal(s.profile, 'audio'); assert.equal(s.direct, 'audio'); assert.deepEqual(s.tiles, [{ id: 'audio', label: 'Audio player' }]);
  assert.deepEqual(s.features, { audio: true, video: false, display: false, youtube: false }); assert.equal(s.audioOn, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.root, 'data', 'config.json'), 'utf8')).profile, 'audio', 'saved');
  await env.app.stop();
});

test('the profile is read at start: a Pi set to "video" starts without any audio engine', async () => {
  const env = await make('video');
  assert.equal(env.app.audio.running, false);
  assert.deepEqual(Object.keys(env.engines), [], 'no sound engine, not even built');
  assert.equal(env.app.scheduler, undefined);
  const a = await request(env.port, 'GET', `/audio/api/status?k=${env.key}`);
  assert.equal(a.json.ok, false); assert.match(a.json.error, OFF);
  const page = await request(env.port, 'GET', '/audio/');
  assert.equal(page.status, 503); assert.match(page.text, /switched off/);
  assert.match((await env.aq('add', { paths: [] })).error, OFF);
  assert.equal(env.app.tv.opts().mode, 'queue');
  await env.app.stop();
});

test('live switching starts and stops the parts: audio player, video player, HDMI screen', async () => {
  const env = await make(ALL);
  const A = env.app.audio;
  assert.equal(A.running, true); assert.ok(env.engines.main, 'the audio sound engine runs');
  // → video: the audio player stops (its engines are closed), the video player stays
  assert.equal((await env.q('profileSet', { profile: 'video' })).ok, true);
  assert.equal(A.running, false); assert.equal(A.player, null);
  assert.match((await request(env.port, 'GET', `/audio/api/status?k=${env.key}`)).json.error, OFF);
  // → audio: the video player's requests are refused, the audio player is back (a new one)
  assert.equal((await env.q('profileSet', { profile: 'audio' })).ok, true);
  assert.equal(A.running, true);
  assert.equal((await request(env.port, 'GET', `/audio/api/status?k=${env.key}`)).json.ok, true);
  for (const n of ['add', 'queue', 'addFolder', 'youtube', 'ytResolve', 'ytAdd', 'folders', 'search', 'remove', 'play']) assert.match((await env.q(n, {})).error, OFF, n);
  // switching to the same profile again does nothing wrong
  assert.equal((await env.q('profileSet', { profile: 'audio' })).ok, true);
  assert.equal(A.running, true);
  // → video+display: the audio player stops again, the video player answers
  assert.equal((await env.q('profileSet', { profile: 'video+display' })).ok, true);
  assert.equal(A.running, false);
  assert.equal((await env.q('queue')).ok, true, 'the video player answers again');
  await env.app.stop();
});

test('audio: the HDMI screen is forced off and stays off; it comes back with the next profile that has a screen', async () => {
  const env = await make('video+display');
  const tv = env.app.tv;
  assert.equal(tv.opts().enabled, true); assert.ok(tv.screen.running(), 'the pretend screen is open');
  assert.equal((await env.q('profileSet', { profile: 'audio' })).ok, true);
  assert.equal(tv.opts().enabled, false);
  await settle(); assert.equal(tv.screen.running(), false, 'nothing on the HDMI port');
  assert.match((await env.q('tvSet', { enabled: true })).error, OFF);
  assert.match((await env.aq('tvSet', { enabled: true })).error, OFF);
  assert.equal(tv.opts().enabled, false);
  const st = (await request(env.port, 'GET', `/api/status?k=${env.key}`, undefined, PAGE)).json;
  assert.equal(st.tv.on, false);
  assert.equal((await env.q('profileSet', { profile: 'audio+display' })).ok, true);
  assert.equal(tv.opts().enabled, true, 'it was on before: back on');
  assert.equal(tv.opts().mode, 'pictures', 'the queue is not in this profile: the first mode it has');
  await env.app.stop();
});

test('TV modes: a mode the profile does not have is refused; the current one is changed when the profile changes', async () => {
  const env = await make('audio+display');
  const tv = env.app.tv;
  for (const m of ['queue', 'youtube']) assert.match((await env.q('tvSet', { mode: m })).error, OFF, m);
  for (const m of ['videos', 'slideshow', 'pictures']) assert.equal((await env.q('tvSet', { mode: m })).ok, true, m);
  assert.match((await env.aq('tvSet', { mode: 'youtube' })).error, OFF);
  assert.match((await env.q('tvSet', { ytLink: 'https://youtu.be/abcdefghijk' })).error, OFF);
  assert.match((await env.q('useQueue')).error, OFF);
  assert.equal(tv.opts().mode, 'pictures');
  assert.equal((await env.q('profileSet', { profile: 'video+display' })).ok, true);
  for (const m of ['queue', 'pictures', 'videos', 'youtube', 'slideshow']) assert.equal((await env.q('tvSet', { mode: m })).ok, true, m);
  await env.q('tvSet', { mode: 'youtube' });
  assert.equal((await env.q('profileSet', { profile: 'video' })).ok, true);
  assert.equal(tv.opts().mode, 'queue', 'only the queue is left');
  assert.match((await env.q('tvSet', { mode: 'pictures' })).error, OFF);
  // the TV Scheduler may not bring in a mode that is off
  await env.q('profileSet', { profile: 'audio+display' });
  tv.cfg.set({ tvSchedules: [{ id: 'x', from: '00:00', until: '23:59', show: 'youtube', link: 'https://youtu.be/abcdefghijk', repeat: 'daily', enabled: true }] });
  assert.equal(tv.live().sched, null);
  await env.app.stop();
});

test('video+display / video: no audio player, no audio engines, /audio/ refused', async () => {
  for (const p of ['video+display', 'video']) {
    const env = await make(p);
    assert.equal(env.app.audio.running, false); assert.deepEqual(Object.keys(env.engines), [], p);
    assert.match((await env.aq('add', { paths: [] })).error, OFF);
    await env.app.stop();
  }
});

test('audio+video: both players run; the TV shows only the queue; the video\'s sound gives way to the music on the same card', async () => {
  const env = await make('audio');                       // from Audio Player: nothing on the HDMI port
  const tv = env.app.tv, A = env.app.audio;
  assert.equal(tv.opts().enabled, false);
  const r = await env.q('profileSet', { profile: 'audio+video' });
  assert.equal(r.ok, true); assert.equal(r.profile, 'audio+video'); assert.equal(r.direct, null); assert.deepEqual(r.tvModes, ['queue']);
  // both players run
  assert.equal(A.running, true); assert.ok(env.engines.main, 'the audio sound engine runs');
  assert.equal((await request(env.port, 'GET', `/audio/api/status?k=${env.key}`)).json.ok, true, 'the audio player answers');
  assert.equal((await env.q('queue')).ok, true, 'the video player answers');
  // the HDMI screen is back, on the queue; the display modes are refused
  assert.equal(tv.opts().enabled, true, 'it was on before Audio Player: back on');
  assert.equal(tv.opts().mode, 'queue');
  for (const m of ['pictures', 'videos', 'youtube', 'slideshow']) assert.match((await env.q('tvSet', { mode: m })).error, OFF, m);
  assert.match((await env.aq('tvSet', { mode: 'pictures' })).error, OFF, 'not from the audio page either');
  assert.equal((await env.q('tvSet', { mode: 'queue' })).ok, true);
  // the pages: the two player tiles, the audio player on
  const s = (await request(env.port, 'GET', `/api/status?k=${env.key}`, undefined, PAGE)).json;
  assert.deepEqual(s.tiles, [{ id: 'audio', label: 'Audio player' }, { id: 'video', label: 'Video player' }]); assert.equal(s.audioOn, true);
  // an outside client (Companion): /api/… is the video player's; the audio player's is /audio/api/…
  assert.equal((await request(env.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).json.profile, 'audio+video');
  assert.ok('title' in (await request(env.port, 'GET', '/audio/api/status', undefined, { 'X-Key': env.key })).json);
  // the video's sound on the TV (HDMI 0): muted while the music plays on that card, back when it stops; the music on a
  // USB card does not matter
  tv.devices = () => [{ id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' }, { id: 'alsa/default:CARD=Device', label: 'USB Audio Device' }];
  assert.equal((await env.q('tvSet', { sound: 'alsa/default:CARD=vc4hdmi0' })).ok, true);
  let inUse = [];
  A.player.cardsInUse = () => inUse;                    // (what the audio player has open: the music, pre-listen, a phone)
  const plan = () => tv.soundPlan({ ...tv.opts(), mode: 'queue' });
  assert.equal(plan().device, 'alsa/default:CARD=vc4hdmi0');
  inUse = [{ id: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', what: 'music' }];
  assert.deepEqual([plan().device, plan().auto, plan().note], [null, true, 'Muted while the music plays on “HDMI 0”']);
  inUse = [{ id: 'alsa/plughw:CARD=Device,DEV=0', what: 'music' }];
  assert.equal(plan().device, 'alsa/default:CARD=vc4hdmi0', 'the music on the USB card: both are heard');
  inUse = [];
  assert.equal(plan().device, 'alsa/default:CARD=vc4hdmi0', 'the song stopped: the video has its sound again');
  // → Video player: the audio player stops, the queue stays
  assert.equal((await env.q('profileSet', { profile: 'video' })).ok, true);
  assert.equal(A.running, false); assert.equal(tv.opts().mode, 'queue');
  await env.app.stop();
});

test('Settings › the order of the sections is one list for the video page and the audio page, and both pages load the module that drags them', async () => {
  const env = await make(ALL);
  const p = env.port;
  assert.deepEqual((await env.aq('settingsOrder')).order, []);
  assert.equal((await env.aq('settingsOrderSet', { order: ['Storage', ' Theme ', 'Storage'] })).ok, true);       // arranged on the audio page …
  assert.deepEqual((await env.q('settingsOrder')).order, ['Storage', 'Theme']);                                  // … the video page shows it too
  assert.deepEqual(env.app.cfg.get('settingsOrder'), ['Storage', 'Theme']);
  assert.equal(env.app.cfg.get('audio.settingsOrder'), undefined, 'stored once, not under audio.*');
  assert.equal((await env.aq('settingsOrderSet', { order: 'no' })).ok, false);
  assert.equal((await env.q('settingsOrderSet', { order: [] })).ok, true);                                        // reset on the video page: both are back to their own order
  assert.deepEqual((await env.aq('settingsOrder')).order, []);
  const mod = await request(p, 'GET', '/set-order.js');
  assert.equal(mod.status, 200); assert.match(mod.text, /window\.SetOrder = /);
  const audio = (await request(p, 'GET', '/audio/')).text, video = (await request(p, 'GET', '/')).text;
  const at = (t, s) => t.indexOf(s);
  assert.ok(at(audio, 'src="/set-order.js"') > 0 && at(audio, 'src="/set-order.js"') < at(audio, 'src="/audio/app.js"'), 'before the audio page own script');
  assert.ok(at(video, 'src="/set-order.js"') > 0 && at(video, 'src="/set-order.js"') < at(video, 'src="/settings.js"'), 'before the video page Settings');
  await env.app.stop();
});

test('the ytResolve / ytAdd / youtube handlers need the video player', async () => {
  const env = await make('audio+display');
  for (const n of ['ytResolve', 'ytAdd', 'youtube']) assert.match((await env.q(n, { text: 'https://youtu.be/abcdefghijk', rows: [] })).error, OFF, n);
  await env.app.stop();
});

test('the /audio/ mount: key needed for /audio/api, page rewritten to the /audio/ prefix, requests, SSE', async () => {
  const env = await make(ALL);
  const p = env.port, k = env.key;
  assert.equal((await request(p, 'GET', '/audio/api/status')).status, 403);
  assert.equal((await request(p, 'GET', '/audio/api/status?k=wrong')).status, 403);
  assert.equal((await request(p, 'GET', `/audio/api/status?k=${k}`)).status, 200);
  assert.equal((await request(p, 'GET', '/audio/api/status', undefined, { 'X-Key': k })).status, 200);
  assert.equal((await request(p, 'GET', '/audio')).status, 302);
  const page = await request(p, 'GET', '/audio/');
  assert.equal(page.status, 200); assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.text, /href="\/audio\/app\.css"/); assert.match(page.text, /src="\/audio\/app\.js"/); assert.match(page.text, /href="\/audio\/icon\.png"/);
  assert.doesNotMatch(page.text, /(?:href|src)="\/(?:app\.js|app\.css|icon\.png)"/);
  assert.match(page.text, /<link rel="stylesheet" href="\/chrome\.css">/);
  assert.match(page.text, /<script src="\/chrome\.js" data-page="audio"><\/script>/);
  const js = await request(p, 'GET', '/audio/app.js');
  assert.match(js.text, /fetch\('\/audio\/api\/q\/' \+ name/); assert.match(js.text, /new EventSource\('\/audio\/api\/events\?k='/);
  assert.doesNotMatch(js.text, /fetch\('\/api\//);
  assert.match(js.text, /withPath\(page, '\/audio\/phone\/'\)/);
  const phone = await request(p, 'GET', '/audio/phone/');
  assert.equal(phone.status, 200); assert.match(phone.text, /\/audio\/phone\/app\.js/);
  assert.equal((await request(p, 'GET', '/audio/phone')).headers.location, '/audio/phone/');
  assert.equal((await request(p, 'GET', '/audio/bk-home.js')).status, 200);
  assert.ok([200, 404].includes((await request(p, 'GET', '/chrome.js')).status), 'the shared bar: served by the web folder, or a plain 404 while it is missing');
  // the new app's own pages are untouched
  assert.match((await request(p, 'GET', '/')).text, /<html/i);
  // requests go to the audio server, with the shared key
  const q = await request(p, 'POST', `/audio/api/q/settings?k=${k}`, {});
  assert.equal(q.status, 200); assert.equal(q.json.ok, true);
  assert.equal((await request(p, 'GET', `/audio/api/next?k=${k}`)).json.command, 'next');
  // live state over SSE
  const events = [];
  const sse = track(http.get({ host: '127.0.0.1', port: p, path: `/audio/api/events?k=${k}` }, (res) => {
    let buf = ''; res.setEncoding('utf8');
    res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const m = /event: (\w+)\ndata: (.*)/s.exec(b); if (m) events.push([m[1], JSON.parse(m[2])]); } });
  }));
  for (let i = 0; i < 40 && !events.length; i++) await wait(25);
  assert.equal(events[0][0], 'state'); assert.ok('playing' in events[0][1]);
  sse.destroy();
  // a new remote key changes it for both
  await env.aq('remoteKey', { key: 'abcd1234' });
  assert.equal((await request(p, 'GET', `/audio/api/status?k=${k}`)).status, 403);
  assert.equal((await request(p, 'GET', '/audio/api/status?k=abcd1234')).status, 200);
  assert.equal((await request(p, 'GET', '/api/status?k=abcd1234')).status, 200);
  await env.app.stop();
});

test('rewrite(): only the page\'s own absolute addresses get the /audio/ prefix', () => {
  assert.equal(rewrite(`fetch('/api/q/x'); a="/phone/"; b=\`/api/status\`; c='/app.js'; d="/icon.png"`), `fetch('/audio/api/q/x'); a="/audio/phone/"; b=\`/audio/api/status\`; c='/audio/app.js'; d="/audio/icon.png"`);
  assert.equal(rewrite(`location.href = '/?k='; x='/apiary'; y="//api/z"; z='https://a/api/b'`), `location.href = '/?k='; x='/apiary'; y="//api/z"; z='https://a/api/b'`);
});

test('config namespacing: audio and video settings do not overwrite each other; tv and remote stay shared', async () => {
  const env = await make(ALL);
  const cfg = env.app.cfg;
  // the video player's queue and library
  env.app.cfg.set({ vq: { queue: [], index: 0, loop: 'all' }, library: [{ path: path.join(env.root, 'videos'), enabled: true }], ytFolder: '/video/yt' });
  // the audio player's own settings, through its own requests
  await env.aq('set', { what: 'shuffle', value: true });
  await env.aq('ytFolder', { path: path.join(env.root, 'music') }).catch(() => {});
  env.app.audio.acfg.set({ library: [{ path: path.join(env.root, 'music'), enabled: true }], ytFolder: '/audio/yt', queue: ['x'] });
  const real = cfg.data;
  assert.deepEqual(real.ytFolder, '/video/yt'); assert.equal(real['audio.ytFolder'], '/audio/yt');
  assert.deepEqual(real['audio.queue'], ['x']); assert.equal(real.queue, undefined);
  assert.equal(real.library[0].path, path.join(env.root, 'videos')); assert.equal(real['audio.library'][0].path, path.join(env.root, 'music'));
  assert.equal(real.vq.loop, 'all');
  assert.equal(env.app.audio.acfg.get('ytFolder'), '/audio/yt'); assert.equal(env.app.audio.acfg.get('library')[0].path, path.join(env.root, 'music'));
  // shared: one remote key, one TV, one NAS list
  env.app.audio.acfg.set({ tv: { enabled: true, mode: 'slideshow' }, remote: { key: 'k9k9k9' } });
  assert.equal(cfg.get('tv').mode, 'slideshow'); assert.equal(cfg.get('remote').key, 'k9k9k9');
  assert.equal(env.app.audio.acfg.get('tv').mode, 'slideshow');
  assert.equal(cfg.data['audio.tv'], undefined); assert.equal(cfg.data['audio.remote'], undefined);
  // the audio player's view holds its keys (and the shared ones), never the video player's
  const view = env.app.audio.acfg.data;
  assert.equal(view.vq, undefined); assert.equal(view.ytFolder, '/audio/yt'); assert.ok(view.tv);
  // files: the audio player's own data folder, one shared yt-dlp folder, one TV folder
  assert.equal(env.app.audio.dataDir, path.join(env.root, 'data', 'audio'));
  assert.equal(env.app.audio.youtube.toolDir, path.join(env.root, 'data', 'tools'));
  assert.equal(env.app.youtube.toolDir, path.join(env.root, 'data', 'tools'));
  assert.equal(env.app.tv.folder, path.join(env.root, 'videos', 'TV', 'Image'));
  assert.equal(env.app.audio.backup.tvDir, path.join(env.root, 'videos', 'TV'));
  await env.app.stop();
});

test('a backup of the audio player put back keeps the video player\'s settings', async () => {
  const env = await make(ALL);
  env.app.audio.acfg.set({ schedules: [{ id: 'a' }] });
  const snap = env.app.audio.backup.snapshot();
  env.app.cfg.set({ vq: { queue: [], index: 0, loop: 'one' } });       // (after the backup: it saves the video queue as it is now)
  assert.deepEqual(snap.config.schedules, [{ id: 'a' }]); assert.equal(snap.config.vq, undefined);
  env.app.audio.acfg.replaceAndFreeze({ schedules: [{ id: 'b' }], remote: { key: 'bkpi' } });
  const disk = JSON.parse(fs.readFileSync(path.join(env.root, 'data', 'config.json'), 'utf8'));
  assert.deepEqual(disk['audio.schedules'], [{ id: 'b' }]); assert.equal(disk.vq.loop, 'one');
  await env.app.stop();
});

test('the default profile is video+display; a stored "all" or an unknown value falls back to it (an upgrade switches nothing on or off)', async () => {
  for (const stored of [undefined, 'all', 'nonsense', '']) {
    const root = tmpDir('bkprof');
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    if (stored !== undefined) fs.writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({ profile: stored }));
    const env = await make(undefined, { root });
    assert.equal(env.app.profile, 'video+display', String(stored));
    assert.equal(env.app.audio.running, false); assert.deepEqual(Object.keys(env.engines), []);
    const r = await env.q('profile');
    assert.equal(r.profile, 'video+display'); assert.deepEqual(r.tvModes, ['queue', 'pictures', 'videos', 'youtube', 'slideshow']);
    await env.app.stop();
  }
  const keep = await make('audio+display');
  assert.equal(keep.app.profile, 'audio+display');
  await keep.app.stop();
});

// Settings › What this Pi does locked with a PIN: every change of the profile needs it; only a hash is kept; 5 wrong
// PINs → no tries for a minute; changing / removing the lock needs the PIN too.
test('What this Pi does locked with a PIN: a change needs it; change and remove need it too', async () => {
  const env = await makeApp({ profile: 'video+display' });
  const H = env.H;
  assert.equal((await H.profile()).locked, false);
  assert.equal((await H.modeLockSet({ pin: '12' })).ok, false, 'too short');
  assert.equal((await H.modeLockSet({ pin: 'abcd' })).ok, false, 'digits only');
  const on = await H.modeLockSet({ pin: '2468' });
  assert.equal(on.ok, true); assert.equal(on.locked, true);
  const kept = env.app.cfg.get('modeLock');
  // (only the salted hash and when: not "the text has no 2468 in it" — a random hash has those digits once in 700 runs)
  assert.deepEqual(Object.keys(kept).sort(), ['at', 'hash', 'salt']); assert.match(kept.salt, /^[0-9a-f]+$/); assert.equal(typeof kept.at, 'number');
  assert.equal(kept.hash, require('crypto').scryptSync('2468', kept.salt, 32).toString('hex'), 'the PIN itself is not kept');
  // a change without / with a wrong PIN: refused, the profile stays
  let r = await H.profileSet({ profile: 'video' });
  assert.deepEqual([r.ok, r.needPin], [false, true]); assert.match(r.error, /locked/);
  r = await H.profileSet({ profile: 'video', pin: '1111' });
  assert.deepEqual([r.ok, r.error], [false, 'Wrong PIN']);
  assert.equal((await H.profile()).profile, 'video+display');
  r = await H.profileSet({ profile: 'video', pin: '2468' });
  assert.equal(r.ok, true); assert.equal(r.profile, 'video');
  // a new PIN needs the old one
  assert.equal((await H.modeLockSet({ pin: '1357', old: '0000' })).ok, false);
  assert.equal((await H.modeLockSet({ pin: '1357', old: '2468' })).ok, true);
  assert.equal((await H.profileSet({ profile: 'video+display', pin: '2468' })).ok, false, 'the old PIN no longer works');
  // 5 wrong PINs: a minute without tries (the right one too)
  for (let i = 0; i < 4; i++) await H.profileSet({ profile: 'video+display', pin: '9999' });
  r = await H.profileSet({ profile: 'video+display', pin: '1357' });
  assert.equal(r.ok, false); assert.match(r.error, /Too many wrong PINs/);
  await env.app.stop();
  // remembered after a restart; removed with the PIN
  const again = await makeApp({ root: env.root, profile: 'video' });
  assert.equal((await again.H.profile()).locked, true);
  assert.equal((await again.H.modeLockOff({ pin: '0000' })).ok, false);
  const off = await again.H.modeLockOff({ pin: '1357' });
  assert.equal(off.ok, true); assert.equal(off.locked, false);
  assert.equal((await again.H.profileSet({ profile: 'video+display' })).ok, true, 'not locked: no PIN');
  await again.app.stop();
});

test('the display modes of a "+ Display" profile: only the ticked ones are used (tiles, TV modes); at least one; the TV follows', async () => {
  const env = await make('video+display'), H = env.H;
  let p = await H.profile();
  assert.deepEqual(p.choices.map(c => [c.id, c.on]), [['pictures', true], ['videos', true], ['youtube', true], ['slideshow', true]], 'none saved: all of them');
  assert.deepEqual((await H.profile()).profiles.find(x => x.id === 'audio+display').choices.map(c => c.id), ['pictures', 'videos', 'slideshow']);
  assert.deepEqual(p.profiles.find(x => x.id === 'audio').choices, [], 'no chips without a display');
  await env.q('tvSet', { enabled: true, mode: 'pictures' });
  // pictures off: the tile and the TV mode go, the TV changes to the first mode still on (the queue)
  let r = await H.profileModes({ profile: 'video+display', tiles: ['videos', 'youtube', 'slideshow'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.tiles.map(t => t.id), ['video', 'videos', 'youtube', 'slideshow']);
  assert.deepEqual(r.tvModes, ['queue', 'videos', 'youtube', 'slideshow']);
  assert.match(r.summary, /^Video player · Videos \(loop\)/);
  await settle(50);
  assert.equal(env.app.tv.opts().mode, 'queue');
  assert.equal((await env.q('tvSet', { mode: 'pictures' })).ok, false, 'a mode switched off is refused');
  assert.equal(r.features.youtube, true, 'the video player keeps its YouTube window');
  // the state the pages read has the new tiles
  const st = await request(env.port, 'GET', `/api/status?k=${env.key}`).then(x => x.json);
  assert.deepEqual(st.tiles.map(t => t.id), ['video', 'videos', 'youtube', 'slideshow']);
  // at least one; only the "+ Display" profiles; unknown ids are dropped
  assert.equal((await H.profileModes({ profile: 'video+display', tiles: [] })).ok, false);
  assert.equal((await H.profileModes({ profile: 'video+display', tiles: ['nope'] })).ok, false);
  assert.equal((await H.profileModes({ profile: 'audio', tiles: ['pictures'] })).ok, false);
  // the other profile is set without switching to it; saved; remembered after a restart
  r = await H.profileModes({ profile: 'audio+display', tiles: ['slideshow', 'pictures', 'youtube'] });
  assert.equal(r.ok, true); assert.equal(r.profile, 'video+display', 'the profile in use stays');
  assert.deepEqual(r.profiles.find(x => x.id === 'audio+display').tiles.map(t => t.id), ['audio', 'pictures', 'slideshow']);
  assert.deepEqual(env.app.cfg.get('displayModes'), { 'video+display': ['videos', 'youtube', 'slideshow'], 'audio+display': ['pictures', 'slideshow'] });
  // locked: the PIN is needed
  await H.modeLockSet({ pin: '2468' });
  r = await H.profileModes({ profile: 'video+display', tiles: ['videos'] });
  assert.deepEqual([r.ok, r.needPin], [false, true]);
  assert.equal((await H.profileModes({ profile: 'video+display', tiles: ['videos'], pin: '2468' })).ok, true);
  await env.app.stop();
  const again = await makeApp({ root: env.root, profile: 'video+display' });
  assert.deepEqual((await again.H.profile()).tvModes, ['queue', 'videos']);
  await again.app.stop();
});

test('the audio player\'s phone remote gets the phone mode bar (back to Home / Pictures … in phone view)', async () => {
  const env = await make('audio+display');
  const page = await request(env.port, 'GET', '/audio/phone/').then(x => x.text);
  assert.match(page, /<script src="\/phone\/audio-bar\.js"><\/script>\s*<script src="\/audio\/phone\/app\.js">/, 'the bar before its own script');
  const js = await request(env.port, 'GET', '/phone/audio-bar.js');
  assert.equal(js.status, 200); assert.match(js.text, /choose=/);
  await env.app.stop();
});

// the first "state" event of an SSE stream (then the connection is closed)
function firstState(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        const m = buf.match(/event: state\ndata: (.*)\n\n/);
        if (m) { r.destroy(); resolve({ status: res.statusCode, state: JSON.parse(m[1]) }); }
      });
      res.on('end', () => resolve({ status: res.statusCode, state: null }));
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
  });
}

test('the old BK Audio Player addresses: with the video player off, an outside client\'s /api/… is the audio player\'s', async () => {
  const env = await make('audio');
  const p = env.port, k = env.key, A = env.app.audio;
  const isAudio = (s) => s && s.ok === true && 'title' in s && !('profile' in s);
  const isMain = (s) => s && s.ok === true && s.profile === 'audio';
  // Companion ("BK: Audio Player" module): the key in X-Key, no browser headers
  assert.ok(isAudio((await request(p, 'GET', '/api/status', undefined, { 'X-Key': k })).json), 'status: the audio player\'s');
  assert.ok(isAudio((await request(p, 'GET', `/api/status?k=${k}`)).json), 'with ?k= too (curl, a Stream Deck button)');
  assert.equal((await request(p, 'GET', '/api/status', undefined, { 'X-Key': 'wrong' })).status, 403, 'the key is still checked');
  const ev = await firstState(p, '/api/events', { 'X-Key': k, Accept: 'text/event-stream' });
  assert.equal(ev.status, 200); assert.ok(ev.state && 'title' in ev.state && !('profile' in ev.state), 'live updates: the audio player\'s');
  // a simple command and a request reach the audio player
  assert.equal((await request(p, 'GET', '/api/volume?v=40', undefined, { 'X-Key': k })).json.ok, true);
  await settle();
  assert.equal(A.player.S.volume, 40, 'GET /api/volume?v=40 set the audio player\'s volume');
  assert.equal((await request(p, 'POST', '/api/q/set', { what: 'loop', value: 'all' }, { 'X-Key': k })).json.ok, true);
  assert.equal(A.player.S.loopMode, 'all', 'POST /api/q/set → the audio player');
  // a request only this server knows still gets its answer (a script switching the profile)
  const pr = (await request(p, 'POST', `/api/q/profile?k=${k}`, {})).json;
  assert.equal(pr.ok, true); assert.equal(pr.profile, 'audio');
  // this app's own pages keep the main /api/ (a browser says so; an older one by its Referer from this address)
  assert.ok(isMain((await request(p, 'GET', `/api/status?k=${k}`, undefined, PAGE)).json), 'Sec-Fetch-Site: same-origin');
  assert.ok(isMain((await request(p, 'GET', `/api/status?k=${k}`, undefined, { Referer: `http://127.0.0.1:${p}/audio/` })).json), 'Referer from this address');
  assert.ok(isAudio((await request(p, 'GET', `/api/status?k=${k}`, undefined, { 'Sec-Fetch-Site': 'none' })).json), 'typed into the address bar: an outside request');
  assert.ok(isAudio((await request(p, 'GET', `/api/status?k=${k}`, undefined, { 'Sec-Fetch-Site': 'cross-site' })).json), 'another site');
  assert.ok(isAudio((await request(p, 'GET', `/api/status?k=${k}`, undefined, { Referer: 'http://example.com/page' })).json), 'a Referer from another address');
  const ms = await firstState(p, `/api/events?k=${k}`, PAGE);
  assert.ok(ms.state && ms.state.profile === 'audio', 'the page\'s live updates: the main ones');
  await env.app.stop();
});

test('the old addresses stay with the video player while it is on, and with this server while the audio player is off', async () => {
  const env = await make('video+display');
  const s = (await request(env.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).json;
  assert.equal(s.profile, 'video+display', 'video player on: /api/ is its own, for every client');
  // audio+display: the video player is off → the audio player's
  assert.equal((await env.q('profileSet', { profile: 'audio+display' })).ok, true);
  const a = (await request(env.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).json;
  assert.ok(a.ok && 'title' in a && !('profile' in a), 'Audio Player + Display: the audio player\'s');
  // the audio player stopped (switching): nothing is handed over
  await env.app.audio.stop();
  const m = (await request(env.port, 'GET', '/api/status', undefined, { 'X-Key': env.key })).json;
  assert.equal(m.profile, 'audio+display', 'the audio player is not running: this server answers');
  await env.app.stop();
});
