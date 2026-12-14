// A schedule that fades the music out before its time (1.3.0, from the BK Audio Player; Scheduler › “fade out … s before”):
// the scheduler calls it early, the music fades out so it is silent at the time, and the schedule's songs start at the time
// itself. Nothing playing: they just start at the time. The song ends in the fade: they still start at the time (and the
// queue goes on with the next song afterwards). The scheduler's clock is the tests' own; the fades take real time.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

let clock = new Date(2026, 10, 26, 18, 59, 0);
const setClock = (h, m, s = 0, ms = 0) => { clock = new Date(2026, 10, 26, h, m, s, ms); };

async function setup() {
  const env = await makeApp({ schedNow: () => clock });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'tc1__60s.mp3']);
  const [a, b, tc1] = env.files;
  Object.assign(env, { a, b, tc1, sc: env.app.scheduler });
  await env.H.add({ paths: [a, b] });
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const save = (env, x) => env.H.scheduleSave({ item: { name: 'Murli', songs: [{ path: env.tc1 }], times: ['19:00'], repeat: 'daily', ...x } });

test('saved with the schedule (0–300 s); Coming up shows it (the player’s card only); the scheduler calls it that early', async () => {
  const env = await setup();
  const { P, sc } = env;
  let r = await save(env, { fadeBefore: 999 });
  assert.equal(r.ok, true);
  assert.equal(sc.items()[0].fadeBefore, 300);
  r = await save(env, { id: sc.items()[0].id, fadeBefore: 0 });
  assert.equal('fadeBefore' in sc.items()[0], false, '0: the usual short fade at the time');
  await save(env, { id: sc.items()[0].id, fadeBefore: 20 });
  setClock(18, 59, 0);
  const soon = sc.upcoming();
  assert.equal(soon[0].pre, 20);
  // the calls: not before the fade is due (plus a tick), with the time it starts at
  const calls = []; P.schedulePlay = async (it, label, o) => { calls.push(o); return { ok: true }; };
  setClock(18, 59, 30); sc.fireDue(); assert.equal(calls.length, 0, '30 s before: not yet');
  setClock(18, 59, 40); const before = Date.now(); sc.fireDue();
  assert.equal(calls.length, 1, '20 s before (and a tick): now');
  assert.equal(calls[0].pre, 20);
  assert.ok(Math.abs(calls[0].startAt - (before + 20000)) < 200, 'its songs start at the time itself');
  setClock(19, 0, 1); sc.fireDue(); assert.equal(calls.length, 1, 'once');
  await env.app.stop();
});

test('music playing: it fades out until the time, then the scheduled songs start', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle(); env.main.advance(20);
  await save(env, { fadeBefore: 5 });
  setClock(18, 59, 59);                    // (one second before: the fade takes that second)
  sc.fireDue(); await settle(); await settle();
  for (let i = 0; i < 40 && !P.fading; i++) await wait(10);          // (finding the scheduled songs takes a moment on a busy machine)
  assert.equal(cur(P), 'a__300s', 'still the music, fading');
  assert.equal(P.fading, true);
  assert.ok(env.toasts.some(t => /^Scheduled 19:00: “Murli” — the music fades out for 1 s$/.test(t)), env.toasts.join('\n'));
  const row = (await H.queue()).items.find(x => x.sched);
  assert.deepEqual(row.sched, { name: 'Murli', time: '19:00', pre: 5 });
  await wait(1400); await settle();
  assert.equal(cur(P), 'tc1__60s', 'at the time: the scheduled song');
  assert.equal(P.playing, true);
  await env.app.stop();
});

test('nothing playing: the songs start at the time; the song ends in the fade: they still start at the time, then the next song', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await save(env, { fadeBefore: 5, after: 'resume' });
  setClock(18, 59, 59);
  sc.fireDue(); await settle();
  assert.equal(P.schedRun, null, 'nothing to fade: it waits for its time');
  await wait(1300); await settle();
  assert.equal(cur(P), 'tc1__60s');
  env.main.advance(1e6); await settle(); await settle();
  // the song ends during the fade
  await save(env, { id: sc.items()[0].id, times: ['19:10'], fadeBefore: 5 });
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  env.main.advance(298.5);
  setClock(19, 9, 58, 800);
  sc.fireDue(); await settle(); await settle();
  assert.equal(P.fading, true);
  env.main.advance(5); await settle();       // (a ends)
  assert.equal(cur(P), 'a__300s', 'its songs wait for the time');
  assert.equal(P.schedRun.after, 'next', 'the interrupted song has finished: afterwards the next one');
  await wait(1400); await settle();
  assert.equal(cur(P), 'tc1__60s');
  env.main.advance(1e6); await settle(); await settle();
  assert.equal(cur(P), 'b__300s');
  await env.app.stop();
});

test('the Timeline: the song fades out before the schedule (its fade’s start), and the schedule row says so', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  const at = Date.now() + 120000;
  const tl = require('../server/audio/timeline').timelineJson(P, P.buildTimeline({ hours: 1, sched: [{ id: 'x', key: 'x', at, name: 'Murli', time: '19:00', main: true, pre: 30, count: 1, songs: ['tc1'], list: [{ k: env.tc1, name: 'tc1', secs: 60 }], after: 'resume' }] }));
  const cut = tl.rows.find(x => x.cutAt);
  assert.equal(cut.cutAt, at);
  assert.equal(cut.pre, 30); assert.equal(cut.fadeAt, at - 30000);
  assert.match(cut.text, /^fades out from .+ — “Murli” starts at /);
  assert.match(tl.rows.find(x => x.kind === 'sched').sub, /the music fades out 30 s before it/);
  await env.app.stop();
});
