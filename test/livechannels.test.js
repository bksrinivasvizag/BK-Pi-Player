// The YouTube live channels: ONE list for the audio player (Library › YouTube live) and the Video player (Library › YouTube live).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, tmpDir } = require('./helpers');

test('a channel added on the video side is in the audio player\'s list, and plays in the video queue under its name', async () => {
  const env = await makeApp({ profile: '_all' });
  const bad = await env.H.ytChannelSave({ url: 'https://example.com/live' });
  assert.equal(bad.ok, false);
  const r = await env.H.ytChannelSave({ url: 'youtube.com/@awakeningtv/live', name: 'Awakening TV' });
  assert.equal(r.ok, true);
  assert.equal(r.item.url, 'https://www.youtube.com/@awakeningtv/live');
  assert.equal((await env.H.ytChannelSave({ url: 'https://www.youtube.com/@awakeningtv/live' })).ok, false, 'not twice');
  assert.deepEqual(env.app.cfg.get('ytChannels'), [{ url: 'https://www.youtube.com/@awakeningtv/live', name: 'Awakening TV' }]);
  assert.equal(env.app.cfg.get('audio.ytChannels'), undefined, 'stored once, not under audio.*');
  assert.deepEqual(env.app.audio.player.ytChannels().map(c => c.name), ['Awakening TV'], 'the audio player has it');
  assert.deepEqual((await env.H.ytChannels()).items.map(c => c.name), ['Awakening TV']);
  // into the video queue: the live page, with the channel's name
  const a = await env.H.add({ paths: [{ path: 'https://www.youtube.com/@awakeningtv/live', name: 'Awakening TV' }], how: 'end' });
  assert.equal(a.ok, true);
  const q = env.V.S.queue.at(-1);
  assert.equal(q.kind, 'url'); assert.equal(q.name, 'Awakening TV'); assert.equal(q.path, 'https://www.youtube.com/@awakeningtv/live');
  // removed on the video side: gone for the audio player too
  assert.equal((await env.H.ytChannelDelete({ url: 'https://www.youtube.com/@awakeningtv/live' })).ok, true);
  assert.deepEqual(env.app.audio.player.ytChannels(), []);
  await env.app.stop();
});

test('Settings › YouTube is one section: rename / move channels, and the audio player\'s part from the video side', async () => {
  const env = await makeApp({ profile: '_all' });
  await env.H.ytChannelSave({ url: 'youtube.com/@one/live', name: 'One' });
  await env.H.ytChannelSave({ url: 'youtube.com/@two/live', name: 'Two' });
  assert.equal((await env.H.ytChannelMove({ url: 'https://www.youtube.com/@two/live', to: 'up' })).ok, true);
  assert.deepEqual((await env.H.ytChannels()).items.map(c => c.name), ['Two', 'One']);
  assert.equal((await env.H.ytChannelSave({ url: 'https://www.youtube.com/@one/live', name: 'First', old: 'https://www.youtube.com/@one/live' })).ok, true);
  assert.deepEqual(env.app.audio.player.ytChannels().map(c => c.name), ['Two', 'First'], 'renamed in place, seen by the audio player');
  // the audio player runs: its quality goes through it
  const a = await env.H.ytAudio();
  assert.equal(a.running, true); assert.equal(a.quality, '192');
  assert.equal((await env.H.ytAudioQuality({ quality: '999' })).ok, false);
  assert.equal((await env.H.ytAudioQuality({ quality: '320' })).ok, true);
  assert.equal(env.app.audio.player.S.ytQuality, '320');
  await env.app.stop();
});

test('the audio player\'s YouTube part can be set while the Pi is a video player (and the video part while it is an audio player)', async () => {
  const root = tmpDir();
  const env = await makeApp({ root, profile: 'video' });
  const a = await env.H.ytAudio();
  assert.equal(a.running, false); assert.equal(a.quality, '192');
  assert.equal((await env.H.ytAudioQuality({ quality: 'original' })).ok, true);
  assert.equal(env.app.cfg.get('audio.ytQuality'), 'original');
  assert.equal((await env.H.ytAudio()).quality, 'original');
  assert.equal((await env.H.ytAudioFolder({ path: 'relative/folder' })).ok, false);
  await env.app.stop();
  const au = await makeApp({ root, profile: 'audio' });
  assert.equal(au.app.audio.player.S.ytQuality, 'original', 'the audio player starts with it');
  assert.equal((await au.H.ytQuality({ quality: '720' })).ok, true, 'the video downloads quality is not refused on an audio player');
  assert.equal((await au.H.ytTool()).quality, '720');
  await au.app.stop();
});

test('channels saved in the audio player before they were shared stay in the one list', async () => {
  const root = tmpDir();
  const first = await makeApp({ root, profile: '_all' });
  first.app.cfg.set({ 'audio.ytChannels': [{ url: 'https://www.youtube.com/@old/live', name: 'Old channel' }], ytChannels: undefined });
  first.app.cfg.saveNow();
  await first.app.stop();
  const again = await makeApp({ root, profile: '_all' });
  assert.deepEqual((await again.H.ytChannels()).items.map(c => c.name), ['Old channel']);
  assert.deepEqual(again.app.audio.player.ytChannels().map(c => c.name), ['Old channel']);
  await again.app.stop();
});

test('the YouTube tool updates itself unless "Update automatically" is off — one switch for both players', async (t) => {
  const env = await makeApp({ profile: '_all' });
  assert.equal((await env.H.ytTool()).auto, true, 'on by default');
  assert.equal((await env.H.ytAuto({ on: false })).ok, true);
  assert.equal(env.app.cfg.get('ytAuto'), false);
  assert.equal((await env.H.ytTool()).auto, false);
  assert.equal((await env.app.audio.handlers.ytTool()).auto, false, 'the audio player sees the same switch');
  await env.app.stop();
  // the timer: with the switch off nothing is started; on, an update is started once a day at most
  const fs = require('fs'), path = require('path');
  const { YouTube } = require('../server/youtube');
  const data = {}, cfg = { get: (k, d) => (k in data ? data[k] : d), set: (o) => Object.assign(data, o) };
  const dir = tmpDir(), saved = process.env.BKP_YTDLP; delete process.env.BKP_YTDLP;
  t.after(() => { if (saved !== undefined) process.env.BKP_YTDLP = saved; });
  const y = new YouTube({ dataDir: dir, cfg, defaultFolder: dir });
  fs.mkdirSync(y.toolDir, { recursive: true }); fs.writeFileSync(y.toolPath(), '');
  let started = 0; const real = global.setTimeout;
  global.setTimeout = () => { started++; return { unref() {} }; };
  try {
    data.ytAuto = false; y.autoUpdate(); assert.equal(started, 0, 'off: no update');
    data.ytAuto = true; y.autoUpdate(); assert.equal(started, 1, 'on: an update is started');
    data.ytChecked = Date.now(); y.autoUpdate(); assert.equal(started, 1, 'checked today: not again');
  } finally { global.setTimeout = real; }
  assert.ok(path.isAbsolute(y.toolPath()));
});
