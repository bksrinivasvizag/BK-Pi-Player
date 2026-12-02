// This Pi's own name (Settings › This Pi › Name): one name, shared by the video side and the audio player.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { makeApp, tmpDir } = require('./helpers');

test('the name set in the app is the audio player\'s name too, and the pages\' state carries it', async () => {
  const env = await makeApp({ profile: '_all' });
  const r = await env.H.playerName({ name: '  Hall\u0007 2   stage  ' });
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Hall 2 stage');                                   // control characters and extra spaces cleaned
  assert.equal(env.app.cfg.get('playerName'), 'Hall 2 stage');            // stored once, not under audio.*
  assert.equal(env.app.cfg.get('audio.playerName'), undefined);
  assert.equal(env.app.audio.player.playerName(), 'Hall 2 stage');        // the audio player shows the same name
  const sys = await env.H.system();
  assert.equal(sys.playerName, 'Hall 2 stage');
  assert.equal(sys.name, 'Hall 2 stage');
  assert.equal((await env.H.playerName({ name: 'x'.repeat(60) })).name.length, 40);
  const back = await env.H.playerName({ name: '' });                       // empty: the Pi's network name again
  assert.equal(back.name, os.hostname());
  await env.app.stop();
});

test('a name chosen in the audio player before the merge becomes the shared name', async () => {
  const root = tmpDir();
  const first = await makeApp({ root, profile: '_all' });
  first.app.cfg.set({ 'audio.playerName': 'Old audio name' });
  first.app.cfg.set({ playerName: undefined });
  first.app.cfg.saveNow();
  await first.app.stop();
  const again = await makeApp({ root, profile: '_all' });
  assert.equal(again.app.cfg.get('playerName'), 'Old audio name');
  assert.equal(again.app.audio.player.playerName(), 'Old audio name');
  await again.app.stop();
});
