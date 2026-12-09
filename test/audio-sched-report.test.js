// The Schedule log, from the player: what each scheduled song really did (played · skipped · not reached, with why) and
// how each run ended (and what followed) — on the player's card and on another sound card — with the pretend sound
// engines. The player reports to the Scheduler (player.schedReport), which writes the lines of the Schedule log.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

let clock = new Date(2026, 10, 26, 18, 59, 0);          // Thu 26 Nov 2026, 18:59
const setClock = (h, m, s = 0, day = 26) => { clock = new Date(2026, 10, day, h, m, s); };

async function setup(opts = {}) {
  const env = await makeApp({ schedNow: () => clock, ...opts });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3', 'tc1__60s.mp3', 'tc2__60s.mp3']);
  const [a, b, c, tc1, tc2] = env.files;
  Object.assign(env, { a, b, c, tc1, tc2, sc: env.app.scheduler });
  await env.H.add({ paths: [a, b, c] });
  // what the player reports (and still on to the real Schedule log)
  env.evs = [];
  const orig = env.P.schedReport;
  env.P.schedReport = (ev) => { env.evs.push(ev); return orig(ev); };
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const names = (P) => P.S.queue.map(t => t.name + (t.sched ? '*' : ''));
async function playA(env, at = 20) { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(); env.main.advance(at); }
const save = (env, x) => env.H.scheduleSave({ item: { name: 'Traffic control', songs: [{ path: env.tc1 }, { path: env.tc2 }], times: ['19:00'], repeat: 'daily', ...x } });
async function runNow(env, x) { const r = await save(env, x); await env.H.scheduleRunNow({ id: r.id }); await wait(250); await settle(10); return r; }
const songs = (env) => env.evs.filter(e => e.kind === 'song').map(e => [e.title, e.outcome, e.why]);
const ends = (env) => env.evs.filter(e => e.kind === 'end');
const logLines = async (env) => (await env.app.merged.audio.ctx.logs.sched.recent()).join('\n');

test('every song played to its end: both are "played", the run "finished", and what follows is told', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(61); await settle(10);
  env.main.advance(61); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'played', ''], ['tc2__60s', 'played', '']]);
  const s = env.evs.find(e => e.kind === 'song');
  assert.equal(Math.round(s.secs), 60); assert.equal(Math.round(s.dur), 60);
  assert.ok(s.from > 0 && s.to >= s.from);
  const e = ends(env);
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].name, e[0].time.length > 0, e[0].how, e[0].then, e[0].played, e[0].skipped], ['Traffic control', true, 'finished', 'back to “a__300s”', 2, 0]);
  assert.equal(cur(env.P), 'a__300s');
  await env.app.stop();
});

test('the lines reach the Schedule log (the Scheduler writes what the player reports)', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(61); await settle(10);
  env.main.advance(61); await settle(10);
  const text = await logLines(env);
  assert.match(text, /▶  “Traffic control” at .* — 2 songs/);
  assert.match(text, /♪ played\s+tc1__60s — \d\d:\d\d:\d\d–\d\d:\d\d:\d\d \(1:00\)$/m);
  assert.match(text, /♪ played\s+tc2__60s/);
  assert.match(text, /■  “Traffic control” at .* finished — 2 played · \d\d:\d\d–\d\d:\d\d \(\d+ min\) · then back to “a__300s”/);
  await env.app.stop();
});

test('Next: a song left early is "skipped" (why: Next); one left after more than half still counts as played', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(10); env.P.next(false); await settle(10);
  assert.equal(cur(env.P), 'tc2__60s');
  env.main.advance(40); env.P.next(false); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'Next'], ['tc2__60s', 'played', 'more than half played — Next']]);
  const e = env.evs.filter(x => x.kind === 'song');
  assert.equal(Math.round(e[0].secs), 10); assert.equal(Math.round(e[0].dur), 60);
  assert.deepEqual([ends(env)[0].played, ends(env)[0].skipped, ends(env)[0].how], [1, 1, 'finished']);
  await env.app.stop();
});

test('Stop: the song playing is skipped, the songs waiting were not reached, the run "stopped"', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(5); env.P.stop(); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'Stop'], ['tc2__60s', 'notReached', 'Stop']]);
  assert.deepEqual(env.evs.filter(e => e.kind === 'song').map(e => e.from > 0), [true, false], 'a song that never started has no time');
  assert.deepEqual([ends(env)[0].how, ends(env)[0].then, ends(env)[0].played, ends(env)[0].skipped], ['stopped (Stop)', 'stopped', 0, 2]);
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s']);
  await env.app.stop();
});

test('another song chosen during the scheduled songs: the run ends, and the song chosen is named', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(5);
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue.find(t => t.name === 'b__300s')) }); await settle(10);
  assert.equal(cur(env.P), 'b__300s');
  assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'another song was chosen'], ['tc2__60s', 'notReached', 'another song was chosen']]);
  assert.deepEqual([ends(env)[0].how, ends(env)[0].then], ['ended — another song was chosen', '“b__300s”']);
  await env.app.stop();
});

test('the end time: the song playing and the songs waiting say so, at the time as the player shows it (12 or 24 hours)', async () => {
  for (const clock12 of [false, true]) {
    const env = await setup();
    env.P.setClock12(clock12);
    await playA(env, 20);
    await env.P.schedulePlay({ id: 'x1', name: 'Timed', songs: [{ path: env.tc1 }, { path: env.tc2 }], after: 'resume' }, '19:00', { endIn: 500 });
    await wait(300); await settle(10);
    env.main.advance(20);
    await wait(400); await settle(10);
    assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'its end time came'], ['tc2__60s', 'notReached', 'its end time came']], `clock12=${clock12}`);
    const e = ends(env)[0];
    assert.match(e.how, clock12 ? /^stopped at its end time \d{1,2}:\d\d (AM|PM)$/ : /^stopped at its end time \d\d:\d\d$/);
    assert.equal(e.then, 'back to “a__300s”');
    await env.app.stop();
  }
});

test('nothing was playing: what follows says the music was not started (next song) or that it stopped', async () => {
  const env = await setup();
  await runNow(env, { after: 'next', songs: [{ path: env.tc1 }] });
  env.main.advance(61); await settle(10);
  assert.equal(ends(env)[0].then, 'the next song “a__300s” (not started: the music wasn’t playing)');
  const r = await runNow(env, { name: 'Quiet', after: 'stop', songs: [{ path: env.tc2 }] });
  env.main.advance(61); await settle(10);
  assert.ok(r.ok);
  assert.equal(ends(env)[1].name, 'Quiet');
  assert.match(ends(env)[1].then, /^stopped( at “.*”)?$/);
  await env.app.stop();
});

test('two schedules in one run: each has its own tally and its own end line', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env, { name: 'First', songs: [{ path: env.tc1 }] });
  await runNow(env, { name: 'Second', songs: [{ path: env.tc2 }] });          // it joins: its song follows
  assert.deepEqual(names(env.P), ['a__300s', 'tc1__60s*', 'tc2__60s*', 'b__300s', 'c__300s']);
  env.main.advance(61); await settle(10);
  env.main.advance(10); env.P.next(false); await settle(10);                   // the second one's song: left early
  assert.deepEqual(songs(env), [['tc1__60s', 'played', ''], ['tc2__60s', 'skipped', 'Next']]);
  assert.deepEqual(ends(env).map(e => [e.name, e.played, e.skipped]), [['First', 1, 0], ['Second', 0, 1]]);
  await env.app.stop();
});

test('a song skipped beforehand in "Coming up" is logged as already done and does not count in the tallies', async () => {
  const env = await setup();
  await playA(env, 20);
  const r = await save(env, {});
  assert.equal(env.sc.skipSong(r.id, '2026-11-26', '19:00', env.tc2, true).ok, true);
  setClock(19, 0, 2); env.sc.tick(); await wait(250); await settle(10);
  assert.deepEqual(names(env.P), ['a__300s', 'tc1__60s*', 'b__300s', 'c__300s']);
  env.main.advance(61); await settle(10);
  assert.deepEqual(ends(env).map(e => [e.played, e.skipped]), [[1, 0]]);
  const text = await logLines(env);
  assert.match(text, /skipped beforehand \(Coming up\): tc2__60s/);
  assert.match(text, /— 1 played · /);
  await env.app.stop();
});

test('on another sound card: the songs are logged there too — played, then "finished (on the card)"', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env, { card: 'mock/headphones' });
  const sch = env.engines.sched;
  sch.advance(61); await settle(10);
  assert.equal(sch.basename, 'tc2__60s.mp3');
  sch.advance(61); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'played', ''], ['tc2__60s', 'played', '']]);
  assert.equal(ends(env).length, 1);
  assert.match(ends(env)[0].how, /^finished \(on .+\)$/);
  assert.deepEqual([ends(env)[0].played, ends(env)[0].skipped, ends(env)[0].then], [2, 0, '']);
  assert.equal(env.P.state().playing, true, 'the music was not touched');
  await env.app.stop();
});

test('on another sound card: Scheduler › Stop leaves the song playing as skipped and the others as not reached', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env, { card: 'mock/headphones' });
  const sch = env.engines.sched;
  sch.advance(5);
  await env.H.schedStop(); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'Scheduler › Stop'], ['tc2__60s', 'notReached', 'Scheduler › Stop']]);
  assert.match(ends(env)[0].how, /^stopped \(Scheduler › Stop\) \(on .+\)$/);
  assert.deepEqual([ends(env)[0].played, ends(env)[0].skipped], [0, 2]);
  await env.app.stop();
});

test('Scheduler › Stop on the player\'s card: the song playing is skipped, the run "stopped (Scheduler › Stop)"', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.main.advance(5);
  await env.H.schedStop(); await settle(10);
  assert.deepEqual(songs(env), [['tc1__60s', 'skipped', 'Scheduler › Stop'], ['tc2__60s', 'notReached', 'Scheduler › Stop']]);
  assert.equal(ends(env)[0].how, 'stopped (Scheduler › Stop)');
  assert.equal(ends(env)[0].then, 'back to “a__300s”');
  await env.app.stop();
});

test('a run is reported once: no second end line when something else ends it afterwards', async () => {
  const env = await setup();
  await playA(env, 20);
  await runNow(env);
  env.P.stop(); await settle(10);
  env.P.stop(); env.P.next(false); await env.H.schedStop(); await settle(10);
  assert.equal(ends(env).length, 1);
  assert.equal(songs(env).length, 2);
  await env.app.stop();
});
