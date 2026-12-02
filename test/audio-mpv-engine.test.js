// The mpv engine's control protocol, against a pretend mpv that speaks mpv's JSON IPC (test/fake-mpv.js).
// (Real sound on a real Pi is on the PI-TESTING list.)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { MpvEngine, volumeOf, LEVEL_AF } = require('../server/audio/engine/mpv');
const { track } = require('./audio-helpers');

function engine(name) {
  return track(new MpvEngine(name + Date.now(), { mpvPath: process.execPath, argsPrefix: [path.join(__dirname, 'audio-fake-mpv.js')], ao: 'null' }));
}
const once = (em, ev, ms = 3000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('no ' + ev)), ms); em.once(ev, (v) => { clearTimeout(t); resolve(v); }); });

test('mpv volume is cubic: the wanted gain is turned into mpv\'s 0..100', () => {
  assert.equal(volumeOf(1), 100);
  assert.equal(volumeOf(0), 0);
  assert.ok(Math.abs(volumeOf(0.125) - 50) < 1e-9);
  assert.match(LEVEL_AF, /^lavfi=\[acompressor=threshold=-32dB:ratio=8/);
});

test('load → loaded with the length, play / pause events, end of song → ended', async () => {
  const e = engine('t1');
  await e.start();
  const d = await e.load({ file: '/music/song__300ms.mp3' }, { paused: false });
  assert.equal(d, 0.3);
  assert.equal(e.state.loaded, true);
  const ended = once(e, 'ended');
  await ended;
  assert.equal(e.state.loaded, false);
  // opening paused, then play
  await e.load({ file: '/music/two__5000ms.mp3' }, { paused: true });
  const played = once(e, 'play');
  e.play();
  await played;
  assert.equal(e.state.paused, false);
  await e.quit();
});

test('a file mpv cannot open rejects the load; replacing a song does not report the old one as ended', async () => {
  const e = engine('t2');
  await e.start();
  await assert.rejects(e.load({ file: '/music/bad__err.mp3' }), /unrecognized/);
  let endedCount = 0; e.on('ended', () => endedCount++);
  await e.load({ file: '/music/a__5000ms.mp3' });
  await e.load({ file: '/music/b__5000ms.mp3' });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(endedCount, 0);
  await e.quit();
});

test('web sound gets its headers; settings reach mpv (volume, speed, loop, leveller, sound card)', async () => {
  const e = engine('t3');
  await e.start();
  await e.load({ url: 'https://media.example/x__5000ms', headers: { 'User-Agent': 'UA1', Referer: 'https://www.youtube.com/' } });
  e.setVolume(0.125); e.setSpeed(1.5); e.setLoop(true); e.setLeveling(true);
  await e.setDevice('alsa/plughw:CARD=Device,DEV=0');
  const get = (p) => e.send(['get_property', p]);
  assert.deepEqual(await get('http-header-fields'), ['Referer: https://www.youtube.com/']);
  assert.equal(await get('user-agent'), 'UA1');
  assert.ok(Math.abs((await get('volume')) - 50) < 1e-6);
  assert.equal(await get('speed'), 1.5);
  assert.equal(await get('loop-file'), 'inf');
  assert.equal(await get('af'), LEVEL_AF);
  assert.equal(await get('audio-device'), 'alsa/plughw:CARD=Device,DEV=0');
  assert.deepEqual((await e.listDevices()).map(d => d.name), ['auto', 'alsa/plughw:CARD=Device,DEV=0']);
  // a local file afterwards: headers cleared, normal user agent
  await e.load({ file: '/music/c__5000ms.mp3' });
  assert.deepEqual(await get('http-header-fields'), []);
  assert.equal(await get('user-agent'), 'libmpv');
  await e.quit();
});

test('a live stream has no length, even though mpv reports its short buffer as one', async () => {
  const e = engine('t5');
  await e.start();
  await e.load({ url: 'https://media.example/video__5000ms' });
  assert.match(await e.send(['get_property', 'stream-lavf-o']), /^reconnect=1/, 'ordinary YouTube sound: reconnect on');
  const d = await e.load({ url: 'https://manifest.example/live__4000ms.m3u8', live: true });
  assert.equal(d, 0);
  assert.equal(e.state.duration, 0);
  assert.equal(await e.send(['get_property', 'stream-lavf-o']), '', 'live stream: no reconnect options (they made it stall)');
  await e.load({ file: '/music/next__5000ms.mp3' });
  assert.equal(e.state.duration, 5, 'an ordinary song after it has its length again');
  await e.quit();
});

test('if mpv stops, it is started again and the settings are put back', async () => {
  const e = engine('t4');
  await e.start();
  e.setVolume(0.125);
  await e.load({ file: '/music/a__5000ms.mp3' });
  const err = once(e, 'error'); const back = once(e, 'restarted', 5000);
  e.proc.kill();
  assert.match(await err, /stopped/);
  await back;
  assert.ok(Math.abs((await e.send(['get_property', 'volume'])) - 50) < 1e-6);
  await e.quit();
});
