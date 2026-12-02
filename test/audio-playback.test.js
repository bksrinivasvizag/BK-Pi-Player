// Playback rules copied from the desktop app: next song, loops, shuffle rounds, stop after each, remove
// played, clear at end, gaps and fades between songs, fade out, sleep timer, long-track resume, play counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

async function setup(names = ['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3'], opts) {
  const env = await makeApp(opts);
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
async function play(env, i = 0) { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[i]) }); await settle(); }
async function finish(env) { env.main.advance(1e6); await settle(); }

test('a finished song is followed by the next; the queue ends after the last', async () => {
  const env = await setup();
  const toasts = []; env.P.on('toast', t => toasts.push(t.msg));
  await play(env);
  assert.equal(cur(env.P), 'a__30s'); assert.equal(env.P.state().playing, true);
  await finish(env); assert.equal(cur(env.P), 'b__30s'); assert.equal(env.P.state().playing, true);
  await finish(env); await finish(env);
  assert.equal(env.P.state().playing, false);
  assert.ok(toasts.includes('End of queue'));
  await env.app.stop();
});

test('Loop all starts again at the top; Loop one repeats the song (mpv loop-file)', async () => {
  const env = await setup();
  env.P.setLoop('all');
  await play(env, 2);
  await finish(env);
  assert.equal(cur(env.P), 'a__30s');
  env.P.setLoop('one');
  assert.equal(env.main.want.loop, true);
  env.main.advance(45); await settle();
  assert.equal(cur(env.P), 'a__30s'); assert.equal(env.P.state().playing, true);
  env.P.setSleep('end');                                  // "after this song" turns the repeat off
  assert.equal(env.main.want.loop, false);
  await env.app.stop();
});

test('Shuffle plays every song once per round, then stops (Loop off)', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3', 'e__30s.mp3']);
  env.P.setShuffle(true);
  await play(env, 0);
  const seen = new Set([cur(env.P)]);
  for (let k = 0; k < 4; k++) { await finish(env); seen.add(cur(env.P)); }
  assert.equal(seen.size, 5);
  await finish(env);
  assert.equal(env.P.state().playing, false);
  await env.app.stop();
});

test('Stop after each song: the next song is ready but waits for Play', async () => {
  const env = await setup();
  env.P.setStopEach(true);
  await play(env);
  await finish(env);
  assert.equal(cur(env.P), 'b__30s');
  assert.equal(env.P.state().playing, false);
  assert.equal(env.main.loads.at(-1).paused, true);
  env.P.togglePlay(); await settle();
  assert.equal(env.P.state().playing, true);
  await env.app.stop();
});

test('Remove played: finished and skipped songs leave the queue', async () => {
  const env = await setup();
  env.P.setRemovePlayed(true);
  await play(env);
  await finish(env);
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['b__30s', 'c__30s']);
  assert.equal(cur(env.P), 'b__30s');
  env.P.next(false); await settle();
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['c__30s']);
  await env.app.stop();
});

test('Clear at end: the list is emptied after the last song', async () => {
  const env = await setup();
  env.P.setClearEnd(true);
  await play(env, 2);
  await finish(env);
  await wait(500);
  assert.equal(env.P.S.queue.length, 0);
  await env.app.stop();
});

test('Between songs: seconds of silence, then the next song starts by itself', async () => {
  const env = await setup();
  env.P.setTransition('gap2');
  await play(env);
  await finish(env);
  assert.equal(cur(env.P), 'b__30s');
  assert.equal(env.P.state().playing, false);
  assert.ok(env.P.state().gap >= 1);
  await wait(2200); await settle();
  assert.equal(env.P.state().playing, true);
  assert.equal(env.P.state().gap, 0);
  await env.app.stop();
});

test('Between songs: smooth fade lowers the end and raises the start', async () => {
  const env = await setup();
  env.P.setTransition('fade3');
  env.P.setVolume(100);
  await play(env);
  env.main.advance(28.5); env.P.transitionTick();
  assert.ok(env.main.want.volume < 0.6, `volume near the end should be lowered, was ${env.main.want.volume}`);
  await finish(env);
  assert.ok(env.main.want.volume <= 0.06, 'the next song starts quiet');
  env.main.advance(1.5); env.P.transitionTick();
  assert.ok(env.main.want.volume > 0.3 && env.main.want.volume < 0.7);
  env.main.advance(2); env.P.transitionTick();
  assert.equal(env.main.want.volume, 1);
  await env.app.stop();
});

test('volume uses the desktop curve; mute; fade out pauses and restores the volume', async () => {
  const env = await setup();
  env.P.setVolume(50);
  assert.equal(env.main.want.volume, 0.25);
  env.P.setMuted(true); assert.equal(env.main.want.volume, 0);
  env.P.setMuted(false);
  await play(env);
  env.P.fadeOut(0.2);
  await wait(320);
  assert.equal(env.P.state().playing, false);
  assert.equal(env.main.want.volume, 0.25);
  await env.app.stop();
});

test('"Fade out and stop": when the song ends during the fade, the next song does not start', async () => {
  const env = await setup();
  await play(env);
  env.main.advance(29.5);
  env.P.fadeOut(2);
  await finish(env);
  assert.equal(env.P.state().playing, false);
  assert.equal(cur(env.P), 'a__30s');
  assert.ok(Math.abs(env.main.want.volume - 0.64) < 1e-9, 'volume back to normal (80 %) for the next Play');
  await env.app.stop();
});

test('sleep timer "after this song" stops at the end of the song', async () => {
  const env = await setup();
  await play(env);
  env.P.setSleep('end');
  assert.equal(env.P.state().sleep, 'end');
  await finish(env);
  assert.equal(env.P.state().playing, false);
  assert.equal(env.P.state().sleep, null);
  assert.equal(cur(env.P), 'a__30s');
  await env.app.stop();
});

test('long tracks remember where you stopped and resume there', async () => {
  const env = await setup(['long__700s.mp3', 'b__30s.mp3']);
  await play(env);
  env.main.advance(300); env.P.pause(); await settle();
  assert.ok(Math.abs(env.P.S.resume[env.files[0]] - 300) <= 1);
  await play(env, 1);
  await play(env, 0);
  await settle();
  assert.ok(Math.abs(env.main.state.position - 300) <= 1, 'resumed at 5:00');
  await env.app.stop();
});

test('a play is counted after 10 s really listened (recent + most played)', async () => {
  const env = await setup();
  await play(env);
  env.main.advance(5); assert.equal(Object.keys(env.P.S.counts).length, 0);
  env.main.advance(6);
  assert.equal(env.P.S.counts[env.files[0]].n, 1);
  assert.equal(env.P.S.recent[0].track.path, env.files[0]);
  const r = await env.H.coll({ which: 'most' });
  assert.equal(r.items[0].extra, '1 play');
  await env.app.stop();
});

test('a song that cannot be played is skipped', async () => {
  const env = await setup(['bad__err.mp3', 'good__30s.mp3']);
  const toasts = []; env.P.on('toast', t => toasts.push(t.msg));
  await play(env);
  await wait(700); await settle();
  assert.equal(cur(env.P), 'good__30s');
  assert.equal(env.P.state().playing, true);
  assert.ok(toasts.some(t => /Couldn't play .*skipping/.test(t)));
  await env.app.stop();
});

test('Previous: back to the start after 3 s, otherwise the song before', async () => {
  const env = await setup();
  await play(env, 1);
  env.main.advance(10);
  env.P.prev(); await settle();
  assert.equal(cur(env.P), 'b__30s'); assert.ok(env.main.state.position < 1);
  env.P.prev(); await settle();
  assert.equal(cur(env.P), 'a__30s');
  await env.app.stop();
});

test('after a restart the queue and position come back, and nothing plays by itself', async () => {
  const env = await setup();
  await play(env, 1);
  env.main.advance(12); env.P.pause(); await settle();
  env.P.saveNow(); env.app.cfg.saveNow();
  await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  assert.deepEqual(env2.P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'c__30s']);
  // once the library is scanned the songs show their library folder ("music › S")
  await env2.H.folderAdd({ path: env2.app.musicDir });
  await wait(150); await settle();
  assert.equal((await env2.H.queue()).items[0].sub, 'music › S');
  assert.equal(cur(env2.P), 'b__30s');
  assert.equal(env2.P.state().playing, false);
  assert.ok(Math.abs(env2.P.state().position - 12) < 1);
  assert.equal(env2.main.loads.length, 0, 'nothing opened until Play');
  env2.P.togglePlay(); await settle();
  assert.equal(env2.P.state().playing, true);
  assert.ok(Math.abs(env2.main.loads[0].startAt - 12) < 1);
  await env2.app.stop();
});

test('a restart of the player only (update, Restart player) carries on playing where it was', async () => {
  const env = await setup();
  await play(env, 1);
  env.main.advance(7); await settle();
  await env.app.stop();                                   // saves "was playing" like the SIGTERM handler does
  const env2 = await makeApp({ root: env.root, uptime: () => 3600 });
  await settle();
  assert.equal(env2.P.state().playing, true);
  assert.equal(cur(env2.P), 'b__30s');
  assert.ok(Math.abs(env2.main.loads[0].startAt - 7) < 1);
  await env2.app.stop();
});

test('"resume after power-on" goes on playing by itself', async () => {
  const env = await setup();
  env.P.S.resumeOnBoot = true;
  await play(env);
  env.main.advance(5); await settle();
  env.P.saveNow(); env.app.cfg.saveNow();
  await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  await settle();
  assert.equal(env2.P.state().playing, true);
  await env2.app.stop();
});
