// The announcement button (1.3.0, from the BK Audio Player; off until it is turned on in Settings): the music is lowered
// to 10–50 % while someone speaks and comes back up; nothing else changes. A scheduled song that starts meanwhile is
// lowered too. The tests make the ramps instant (P.annMs) or short.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

async function setup() {
  const env = await makeApp();
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3']);
  await env.H.add({ paths: env.files });
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.annMs = [0, 0];
  return env;
}
const vol = (env) => env.main.want.volume;
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('off until it is turned on; on: the music goes down to the level, and back; the pages see it; kept in the settings', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'volume', value: 100 });
  assert.deepEqual(P.state().ann, { on: false, active: false, level: 20 });
  let r = await H.announce({});
  assert.equal(r.ok, false); assert.match(r.error, /turned off/);
  r = await H.announceSet({ on: true });
  assert.equal(r.ok, true); assert.equal(env.toasts.pop(), 'Announcement button: shown beside the volume');
  assert.equal((await H.announceSet({ level: 35 })).ok, false, 'the levels: 10, 20, 30, 40, 50');
  await H.announceSet({ level: 30 });
  assert.deepEqual((await H.settings()).announce, { on: true, level: 30 });
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  assert.ok(near(vol(env), 1));
  r = await H.announce({});
  assert.equal(r.ok, true); assert.equal(r.active, true);
  assert.ok(near(vol(env), 0.09), `lowered to 30 % (the volume curve: 0.3² — ${vol(env)})`);
  assert.deepEqual(P.state().ann, { on: true, active: true, level: 30 });
  assert.match(env.toasts.pop(), /^Announcement: the music is lowered to 30%/);
  assert.ok(env.log.includes('📢 Announcement: the music was lowered'));
  // the volume slider still works underneath
  await H.set({ what: 'volume', value: 50 });
  assert.ok(near(vol(env), 0.25 * 0.09));
  // a scheduled song that starts meanwhile is lowered too
  P.volumeFor({ sched: { vol: 80 } });
  assert.ok(near(vol(env), 0.64 * 0.09));
  P.volumeFor(null);
  // the level changed while it is on: the music goes there
  await H.announceSet({ level: 10 });
  assert.ok(near(vol(env), 0.25 * 0.01));
  r = await H.announce({});
  assert.equal(r.active, false);
  assert.ok(near(vol(env), 0.25));
  assert.equal(env.toasts.pop(), 'Announcement over: the music is back');
  assert.ok(env.log.includes('📢 Announcement over: the music came back'));
  // on / off given: no change when it already is
  await H.announce({ on: false });
  assert.equal(P.annActive, false);
  P.saveNow();
  assert.deepEqual(env.app.cfg.get('announce'), { on: true, level: 10 });
  await env.app.stop();
});

test('turned off while on: the music comes back quietly; the Stream Deck command; it ramps (down quicker than up)', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'volume', value: 100 });
  await H.announceSet({ on: true, level: 20 });
  env.app.runCommand('announce');
  assert.equal(P.annActive, true);
  env.log.length = 0;
  await H.announceSet({ on: false });
  assert.equal(P.annActive, false); assert.equal(P.annMul, 1);
  assert.equal(env.log.length, 0, 'quietly: no Play log line');
  env.toasts.length = 0;
  env.app.runCommand('announce');
  assert.equal(P.annActive, false);
  assert.match(env.toasts.pop(), /turned off/);
  // the ramps take time: half a second down, longer up
  await H.announceSet({ on: true });
  P.annMs = [120, 400];
  P.announce(true);
  await wait(60);
  assert.ok(P.annMul < 1 && P.annMul > 0.04, `on its way down (${P.annMul})`);
  await wait(150);
  assert.ok(near(P.annMul, 0.04), `down (${P.annMul})`);
  P.announce(false);
  await wait(150);
  assert.ok(P.annMul > 0.04 && P.annMul < 1, `on its way up (${P.annMul})`);
  await wait(350);
  assert.equal(P.annMul, 1);
  await env.app.stop();
});
