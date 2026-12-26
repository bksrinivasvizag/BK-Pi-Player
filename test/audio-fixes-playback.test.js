// Playback fixes after the code review (player.js, timing.js, stop-at.js, scheduler.js, engine/mpv.js): one test (or a
// few) for each thing that went wrong before — scheduled songs that got stuck, “Stop at…” and the sleep timer with a
// schedule, a restart during a wait, a set time in a wait, the sound engine stopping, storage away for a moment, fades
// that ran late, schedules with an end time, a song ending while the next one opens, the Pi's clock not right yet.
// The pretend engine's time is moved on by the tests; fades and waits take real time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, wait, track } = require('./audio-helpers');
const { MpvEngine } = require('../server/audio/engine/mpv');
const fq = require('../server/audio/folder-queue');

const names = (P) => P.S.queue.map(t => t.name + (t.sched ? '*' : ''));
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const pad = (n) => String(n).padStart(2, '0');
// the songs go into the queue; names like "a__60s.mp3" last 60 s. Fade length: 1 s
async function setup(list, opts) {
  const env = await makeApp(opts);
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), list);
  await env.H.add({ paths: env.files });
  list.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) env.P.durations.set(env.files[i], +m[1]); });
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.setFadeNow(1);
  return env;
}
// the last n songs are not the queue's: they are a schedule's songs
function takeOut(env, n) { env.P.S.queue.splice(env.P.S.queue.length - n, n); env.P.queueChanged(); }
const play = async (env, i = 0) => { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[i]) }); await settle(); };
const sched = (env, id, i, extra = {}) => ({ id, name: id, songs: [{ path: env.files[i] }], after: 'resume', ...extra });
// “Stop at…” two minutes from now, every day: → the time (ms); the tests give tick() the moment themselves
function stopAtSoon(P, kind, fade) {
  const d = new Date(Date.now() + 120000), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  P.stopAt.put({ time: hm, kind, fade, daily: true });
  return P.stopAt.when(P.stopAt.list.find(c => c.time === hm));
}
// every volume the engine was given, with the song it had then and whether it was paused
function watchVolume(main) {
  const seen = [], real = main.setVolume.bind(main);
  main.setVolume = (g) => { seen.push({ v: g, file: main.basename, paused: main.state.paused }); real(g); };
  return seen;
}
// the song came back louder while it was still sounding (a fade that was dropped)
const cameBack = (seen, file) => seen.some((x, k) => k > 0 && x.file === file && !x.paused && x.v > seen[k - 1].v + 0.1);

// ======================= 1. scheduled songs that got stuck =======================
test('a scheduled song that cannot be played leaves, also with an empty queue — and the next schedule plays', async () => {
  const env = await makeApp({});
  const { P } = env;
  const [bad, good] = makeSongs(path.join(env.app.musicDir, 'S'), ['bell__err__10s.mp3', 'good__10s.mp3']);
  await P.schedulePlay({ id: 's1', name: 'Bell', songs: [{ path: bad }], after: 'resume' }, '06:00');
  await settle(); await wait(900); await settle();
  assert.equal(P.schedRun, null, 'the schedule is over (its only song could not be played)');
  assert.deepEqual(names(P), []);
  await P.schedulePlay({ id: 's2', name: 'Bell2', songs: [{ path: good }], after: 'resume' }, '07:00');
  await settle(); await wait(50); await settle();
  assert.equal(cur(P), 'good__10s'); assert.equal(P.playing, true);
  await env.app.stop();
});

test('“Stop at…” during a scheduled song: it plays on, the music does not come back after it, the next schedule plays', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__120s.mp3', 'ann2__60s.mp3']);
  const { P, main } = env;
  takeOut(env, 2);
  await play(env, 0); main.advance(20);
  await P.schedulePlay(sched(env, 'Ann', 2), '21:58');
  await wait(400); await settle(); main.advance(10);
  assert.equal(cur(P), 'ann__120s');
  const at = stopAtSoon(P, 'end', 1);
  assert.equal(P.stopAt.tick(at - 400), 'sched');
  assert.ok(env.toasts.some(t => /the music stays stopped after the scheduled songs/.test(t)), env.toasts.join('\n'));
  await wait(700); await settle();
  assert.equal(P.playing, true, 'scheduled songs still play'); assert.equal(cur(P), 'ann__120s');
  main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(P.schedRun, null);
  assert.equal(P.playing, false, 'the music stays stopped'); assert.equal(cur(P), 'a__300s');
  // the next morning's schedule
  await P.schedulePlay(sched(env, 'Morning', 3), '06:00');
  await wait(300); await settle();
  assert.equal(cur(P), 'ann2__60s'); assert.equal(P.playing, true);
  main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(P.playing, false, 'and the music is not started by it');
  await env.app.stop();
});

test('a scheduled song that was paused is not waited for: the next schedule plays (not behind it)', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__120s.mp3', 'ann2__60s.mp3']);
  const { P, main } = env;
  takeOut(env, 2);
  await play(env, 0); main.advance(20);
  await P.schedulePlay(sched(env, 'Ann', 2), '10:00');
  await wait(400); await settle(); main.advance(10);
  P.pause(); await settle();
  assert.equal(P.playing, false); assert.ok(P.schedRun);
  await P.schedulePlay(sched(env, 'Next', 3), '11:00');
  await wait(300); await settle();
  assert.deepEqual(names(P), ['a__300s', 'ann2__60s*', 'b__300s'], 'the paused scheduled song has left');
  assert.equal(cur(P), 'ann2__60s'); assert.equal(P.playing, true);
  main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(cur(P), 'a__300s'); assert.equal(P.playing, false, 'the music was not playing: not started');
  assert.equal(Math.round(P.pos), 20, 'the interrupted song is still where it was');
  // …while scheduled songs that play are followed, as before
  await P.schedulePlay(sched(env, 'One', 2), '12:00'); await wait(300); await settle();
  await P.schedulePlay(sched(env, 'Two', 3), '12:00'); await settle();
  assert.deepEqual(names(P), ['a__300s', 'ann__120s*', 'ann2__60s*', 'b__300s']);
  assert.match(P.lastToast, /plays after the scheduled songs/);
  await env.app.stop();
});

test('“Stop at…” while the music fades out for a schedule: its songs still start; the music stays stopped after them', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__20s.mp3'], { schedFade: 1 });
  const { P, main } = env;
  takeOut(env, 1);
  await play(env, 0); main.advance(20);
  await P.schedulePlay(sched(env, 'Closing', 2), '22:00');
  assert.equal(P.fading, true);
  const at = stopAtSoon(P, 'start', 1);
  assert.equal(P.stopAt.tick(at + 100), 'sched');
  await wait(1400); await settle();
  assert.equal(cur(P), 'ann__20s'); assert.equal(P.playing, true);
  main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(P.schedRun, null); assert.equal(P.playing, false); assert.equal(cur(P), 'a__300s');
  await env.app.stop();
});

// ======================= 2. “Stop at…” / the sleep timer undone by a schedule =======================
test('a schedule that comes while “Stop at…” fades the music out: after it the music stays stopped; no jump back to full volume', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__20s.mp3']);
  const { P, main } = env;
  takeOut(env, 1);
  await play(env, 0); main.advance(20);
  const at = stopAtSoon(P, 'start', 5);
  assert.equal(P.stopAt.tick(at + 100), 'fade');
  await wait(300);
  const seen = watchVolume(main);
  await P.schedulePlay(sched(env, 'Closing', 2), '22:00');          // (the scheduler's tick, a few seconds after the time)
  await wait(300); await settle();
  assert.equal(cur(P), 'ann__20s'); assert.equal(P.playing, true);
  assert.equal(cameBack(seen, 'a__300s.mp3'), false, JSON.stringify(seen));
  main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(cur(P), 'a__300s'); assert.equal(P.playing, false, 'the music does not come back');
  await env.app.stop();
});

test('“Stop at…” / the sleep timer during a schedule with an end time: at the end time the music does not start again', async () => {
  for (const how of ['stopAt', 'sleep']) {
    const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__1200s.mp3']);
    const { P, main } = env;
    takeOut(env, 1);
    await play(env, 0); main.advance(20);
    await P.schedulePlay(sched(env, 'Long', 2), '21:00', { endIn: 1500 });
    await wait(400); await settle(); main.advance(10);
    if (how === 'stopAt') assert.equal(P.stopAt.tick(stopAtSoon(P, 'end', 1) - 400), 'sched');
    else { P.setSleep('1'); P.S.sleep.until = Date.now() - 1; P.sleepCheck(); assert.equal(P.S.sleep, null); }
    assert.equal(P.playing, true, 'the scheduled song plays on');
    await wait(1500); await settle();
    assert.equal(P.schedRun, null, how);
    assert.equal(cur(P), 'a__300s'); assert.equal(P.playing, false, how + ': the music stays stopped');
    await env.app.stop();
  }
});

// ======================= 3. a restart during a wait between songs =======================
test('a restart during a wait between songs: the wait goes on, then the song that waited plays', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [P.entryId(P.S.queue[0])], wait: 600 });
  await play(env, 0); main.advance(1e6); await settle();
  const until = P.gapUntil;
  assert.ok(until > Date.now(), 'waiting');
  P.saveNow();
  assert.equal(env.app.cfg.get('wasPlaying'), true, 'the music is on its way');
  assert.deepEqual(env.app.cfg.get('gap'), { until, k: 0 });
  await env.app.stop();
  const env2 = await makeApp({ root: env.root, uptime: () => 300 });         // (the player was restarted; the Pi kept running)
  const P2 = env2.P;
  assert.equal(cur(P2), 'b__30s'); assert.equal(P2.playing, false);
  assert.ok(Math.abs(P2.gapUntil - until) < 100, 'the same end');
  assert.equal(P2.state().wait.next, 'b__30s', 'the queue shows the wait after “a”');
  // its end is a time of the clock (the clock was set meanwhile: the time has come)
  P2.gapUntil = Date.now() - 1; P2.atTick(); await settle(12);
  assert.equal(cur(P2), 'b__30s'); assert.equal(P2.playing, true);
  // a wait that was ended (“Stop at…”) is not kept
  P2.setLoop('all');
  await env2.H.timing({ ids: [P2.entryId(P2.S.queue[1])], wait: 600 });
  env2.main.advance(1e6); await settle();
  assert.ok(P2.gapUntil > Date.now());
  assert.equal(P2.stopAt.tick(stopAtSoon(P2, 'start', 1) + 50), 'gap');
  P2.saveNow();
  assert.equal(env2.app.cfg.get('wasPlaying'), false); assert.equal(env2.app.cfg.get('gap'), null);
  await env2.app.stop();
});

// ======================= 4. the sleep timer in a wait =======================
test('the sleep timer runs out during the silence between songs: the next song does not start', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3']);
  const { P, main } = env;
  P.setTransition('gap2');
  await play(env, 0);
  P.setSleep('30');
  main.advance(1e6); await settle();
  assert.ok(P.gapUntil > Date.now());
  P.S.sleep.until = Date.now() - 1; P.sleepCheck(); await settle();
  assert.equal(P.lastToast, 'Sleep timer: playback stopped');
  assert.equal(P.gapUntil, 0, 'the wait is over');
  await wait(2300); await settle();
  assert.equal(P.playing, false, 'and nothing started');
  // …and with the next song still opening: it does not start
  await play(env, 0);
  P.setSleep('30'); P.S.sleep.until = Date.now() - 1;
  const p = P.playIndex(1);
  P.sleepCheck();
  await p; await settle();
  assert.equal(P.playing, false);
  await env.app.stop();
});

// ======================= 5. “fade before” behind another schedule =======================
test('a schedule with “fade before” that comes while another schedule plays: its songs start at its own time, not before', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'bell__2s.mp3', 'prog__60s.mp3']);
  const { P, main } = env;
  takeOut(env, 2);
  await play(env, 0); main.advance(20);
  const startAt = Date.now() + 2600;
  const r = await P.schedulePlay(sched(env, 'Program', 3), '12:00', { startAt, pre: 1 });
  assert.equal(r.waiting, true);
  await wait(300);
  await P.schedulePlay(sched(env, 'Bell', 2), '11:59');
  await wait(600); await settle();
  assert.equal(cur(P), 'bell__2s');
  assert.deepEqual(names(P), ['a__300s', 'bell__2s*', 'b__300s'], 'the program is not in the queue yet');
  main.advance(3); await settle(); await wait(50); await settle();
  assert.ok(Date.now() < startAt - 800, 'well before the program’s time');
  assert.equal(cur(P), 'a__300s', 'after the bell: the music again'); assert.equal(P.playing, true);
  await wait(startAt - Date.now() + 500); await settle();
  assert.equal(cur(P), 'prog__60s', 'at its time: the program'); assert.equal(P.playing, true);
  await env.app.stop();
});

// ======================= 6. a set time that comes in a wait =======================
test('a set time that comes during the silence between two songs: it plays, then the song that was waiting', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, main } = env;
  P.setTransition('gap30');
  await play(env, 0);
  P.S.queue[2].playAt = Date.now() + 300;            // c: at a set time
  main.advance(1e6); await settle();                   // a ends: silence, b is ready
  assert.equal(cur(P), 'b__30s'); assert.ok(P.gapUntil > Date.now());
  await wait(400); P.atTick(); await settle();
  assert.equal(cur(P), 'c__30s'); assert.equal(P.playing, true);
  assert.deepEqual(names(P), ['a__30s', 'c__30s', 'b__30s', 'd__30s'], 'before the song that was waiting');
  main.advance(1e6); await settle();                   // c ends: silence again, then b
  assert.equal(cur(P), 'b__30s');
  P.waitNow(); await settle();
  assert.equal(P.playing, true); assert.equal(main.basename, 'b__30s.mp3');
  await env.app.stop();
});

// ======================= 7. the sound engine stops =======================
function engine(name) {
  return track(new MpvEngine(name + Date.now(), { mpvPath: process.execPath, argsPrefix: [path.join(__dirname, 'audio-fake-mpv.js')], ao: 'null' }));
}
const once = (em, ev, ms = 5000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('no ' + ev)), ms); em.once(ev, (v) => { clearTimeout(t); resolve(v); }); });

test('mpv stopped while a song plays: it is started again once — not a second time over the one the next song started', async () => {
  const e = engine('fx1');
  let starts = 0; const one = e.startOne.bind(e); e.startOne = () => { starts++; return one(); };
  await Promise.all([e.start(), e.start()]);
  assert.equal(starts, 1, 'asked twice at once: one mpv');
  await e.load({ file: '/music/a__60000ms.mp3' });
  const errors = []; e.on('error', (m) => errors.push(m));
  const stopped = once(e, 'error');
  e.proc.kill();
  await stopped;
  const restarted = once(e, 'restarted');              // (before the load: on a busy computer that can take longer than the engine's own restart)
  await wait(600);                                     // (the player goes on to the next song 0.6 s after an error)
  await e.load({ file: '/music/b__60000ms.mp3' });
  const second = e.proc;
  assert.equal(starts, 2);
  await wait(1000);                                    // (past the engine's own restart, 1 s after it stopped)
  await restarted;
  assert.equal(starts, 2, 'not started a second time');
  assert.equal(e.proc, second); assert.equal(second.exitCode, null, 'the mpv that plays the song is still there');
  assert.equal(e.state.loaded, true);
  assert.deepEqual(errors, ['The sound engine stopped']);
  await e.quit();
});

test('mpv: a loadfile that fails leaves no load waiting behind', async () => {
  const e = engine('fx2');
  await e.start();
  const send = e.send.bind(e);
  e.send = (cmd) => (cmd[0] === 'loadfile' ? Promise.reject(new Error('mpv is not connected')) : send(cmd));
  await assert.rejects(e.load({ file: '/music/a__5000ms.mp3' }), /not connected/);
  assert.equal(e.loadWait, null);
  e.send = send;
  assert.equal(await e.load({ file: '/music/b__5000ms.mp3' }), 5);
  await e.quit();
});

test('the sound engine stops while a song is opening: the song is opened once more (not silently left)', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, main } = env;
  await play(env, 0);
  const load = main.load.bind(main); let n = 0;
  main.load = async (src, o) => { if (/b__30s/.test(src.file) && !n++) { main.state.loaded = false; throw new Error('the sound engine stopped'); } return load(src, o); };
  main.advance(1e6); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.playing, false);
  await wait(1400); await settle();
  assert.equal(n, 2); assert.equal(P.playing, true, 'opened again'); assert.equal(main.basename, 'b__30s.mp3');
  await env.app.stop();
});

// ======================= 8. storage away for a moment =======================
test('a folder that cannot be read for a moment (NAS / pendrive away) is tried again — the queue does not end', async () => {
  const env = await makeApp({});
  const { P, main } = env;
  P.retrySecs = 0.3;
  const dir = path.join(env.app.musicDir, 'F');
  makeSongs(dir, ['x1__10s.mp3', 'x2__10s.mp3', 'x3__10s.mp3']);
  const toasts = []; P.on('toast', t => toasts.push(t.msg));
  P.addToQueue([fq.folderTrack(fq.line(dir, { how: 'count', n: 1, then: 'again' }))]); await settle();
  await play(env, 0); await settle(20); await wait(100); await settle();
  assert.equal(P.playing, true, 'its first turn plays');
  fs.renameSync(dir, dir + '-gone');
  main.advance(1e6); await settle(20); await wait(500); await settle(20);
  assert.equal(P.playing, false);
  assert.equal(P.queueEnded, false); assert.equal(toasts.includes('End of queue'), false, toasts.join('\n'));
  assert.ok(P.gapUntil > Date.now() || P.loading, 'waiting to try again');
  assert.equal(P.S.queue[P.S.current].name, 'F', 'the folder is the current entry');
  fs.renameSync(dir + '-gone', dir);
  for (let i = 0; i < 30 && !P.playing; i++) { await wait(100); await settle(); }
  assert.equal(P.playing, true, 'the folder is back: it plays');
  await env.app.stop();
});

test('no song of the queue can be played (their files are away): tried again until one plays, said once', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, main } = env;
  P.retrySecs = 0.3;
  let there = false; main.fileExists = () => there;
  await play(env, 0);
  await wait(1700); await settle();                    // (a, then b, are skipped; then it waits and tries again)
  assert.equal(P.playing, false);
  assert.equal(env.toasts.filter(t => /Couldn't play any song in the queue/.test(t)).length, 1, env.toasts.join('\n'));
  assert.ok(main.loads.length >= 3, 'tried again');
  there = true;
  for (let i = 0; i < 30 && !P.playing; i++) { await wait(100); await settle(); }
  assert.equal(P.playing, true, 'the files are back: the music plays');
  assert.equal(env.toasts.filter(t => /Couldn't play any song in the queue/.test(t)).length, 1, 'said once');
  // Stop ends the trying
  there = false;
  main.advance(1e6); await settle(); await wait(1700); await settle();
  P.stop();
  const n = main.loads.length;
  await wait(700);
  assert.equal(main.loads.length, n, 'Stop: no more tries');
  await env.app.stop();
});

// ======================= 9. fades that ran late =======================
test('a fade ends on time also when the Pi is busy meanwhile (it goes by the clock)', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3']);
  const { P, main } = env;
  await play(env, 0); main.advance(20);
  P.fadeOut(1);
  setTimeout(() => { const t = Date.now(); while (Date.now() - t < 600) { /* busy */ } }, 150);
  await wait(1250);
  assert.equal(P.fading, false, 'over after its second'); assert.equal(main.state.paused, true);
  await env.app.stop();
});

test('“fade before” with the Pi busy in the fade: the scheduled song starts at the time, the old song does not jump back to full volume', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'prog__60s.mp3']);
  const { P, main } = env;
  takeOut(env, 1);
  await play(env, 0); main.advance(20);
  const seen = watchVolume(main);
  const startAt = Date.now() + 2600;
  await P.schedulePlay(sched(env, 'Program', 2), '12:00', { startAt, pre: 2 });
  setTimeout(() => { const t = Date.now(); while (Date.now() - t < 700) { /* busy */ } }, 1500);
  await wait(3300); await settle();
  assert.equal(cur(P), 'prog__60s'); assert.equal(P.playing, true);
  assert.equal(cameBack(seen, 'a__300s.mp3'), false, JSON.stringify(seen.slice(-12)));
  await env.app.stop();
});

// ======================= 10. schedules with an end time =======================
test('a schedule with an end time after midnight (23:00 – 01:00): a Pi switched on after midnight still plays it, once', async () => {
  let clock = new Date(2026, 10, 28, 0, 10, 0);
  const env = await makeApp({ schedNow: () => clock });
  const [x] = makeSongs(path.join(env.app.musicDir, 'S'), ['x__60s.mp3']);
  const calls = []; env.P.schedulePlay = async (it, label, o) => { calls.push({ label, endIn: o.endIn }); return { ok: true }; };
  await env.H.scheduleSave({ item: { name: 'Night', songs: [{ path: x }], times: ['23:00', '06:00'], ends: { '23:00': '01:00' }, repeat: 'daily' } });
  const sc = env.app.scheduler;
  sc.fireDue();
  assert.equal(calls.length, 1, 'yesterday’s 23:00 – 01:00 is still on');
  assert.equal(calls[0].label, '23:00'); assert.equal(calls[0].endIn, 50 * 60000, 'until 01:00');
  assert.ok(sc.items()[0].fired.includes('2026-11-27 23:00'));
  sc.fireDue();
  assert.equal(calls.length, 1, 'once');
  clock = new Date(2026, 10, 28, 1, 5, 0); sc.fireDue();
  assert.equal(calls.length, 1, 'after its end: not any more (and yesterday’s 06:00, without an end, is not played late)');
  await env.app.stop();
});

test('a schedule with an end time that was playing when the player was restarted goes on until its end — once; one that had finished does not', async () => {
  let clock = new Date(2026, 10, 26, 23, 30, 0);
  const env = await makeApp({ schedNow: () => clock });
  const [a, x] = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'x__600s.mp3']);
  await env.H.add({ paths: [a] });
  await env.H.scheduleSave({ item: { name: 'Night', songs: [{ path: x }], times: ['23:00'], ends: { '23:00': '01:00' }, repeat: 'daily' } });
  env.app.scheduler.fireDue(); await settle(12); await wait(200); await settle();
  assert.equal(cur(env.P), 'x__600s'); assert.ok(env.P.schedRun.endAt > Date.now());
  await env.app.stop();                                // (the player is restarted while it plays)
  clock = new Date(2026, 10, 26, 23, 40, 0);
  const env2 = await makeApp({ root: env.root, schedNow: () => clock });
  const sc2 = env2.app.scheduler;
  assert.equal(sc2.items()[0].fired.length, 1);
  sc2.fireDue(); await settle(12); await wait(200); await settle();
  assert.equal(cur(env2.P), 'x__600s', 'it goes on'); assert.equal(env2.P.playing, true);
  assert.equal(sc2.items()[0].fired.length, 1, 'not marked twice');
  sc2.fireDue(); await settle(12);
  assert.equal(env2.P.S.queue.filter(t => t.sched).length, 1, 'once');
  // it plays to its end; another restart: it is not started again
  env2.main.advance(1e6); await settle(); await wait(100); await settle();
  assert.equal(env2.P.schedRun, null);
  await env2.app.stop();
  clock = new Date(2026, 10, 26, 23, 50, 0);
  const env3 = await makeApp({ root: env.root, schedNow: () => clock });
  env3.app.scheduler.fireDue(); await settle(12); await wait(200); await settle();
  assert.equal(env3.P.schedRun, null, 'it had finished');
  assert.equal(env3.P.S.queue.some(t => t.sched), false);
  await env3.app.stop();
});

// ======================= 11. the old song ends while the next one opens =======================
test('the song playing ends while the one chosen is still opening: the one chosen plays (it is not skipped, nor removed)', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3']);
  const { P, main } = env;
  P.setRemovePlayed(true);
  await play(env, 0); main.advance(28);
  let release; const gate = new Promise(r => { release = r; });
  const sourceFor = P.sourceFor.bind(P);
  P.sourceFor = async (t) => { await gate; return sourceFor(t); };          // (finding the song takes a while: a YouTube link, a slow NAS)
  P.next(false); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.loading, true);
  assert.equal(main.basename, 'a__30s.mp3', 'the old song still sounds');
  main.advance(3); await settle();                     // …and ends
  assert.equal(cur(P), 'b__30s', 'still the song chosen');
  release(); await settle(12);
  assert.equal(main.basename, 'b__30s.mp3'); assert.equal(P.playing, true);
  assert.deepEqual(names(P), ['b__30s', 'c__30s']);
  await env.app.stop();
});

// ======================= 12. the Pi's clock is not right yet =======================
test('the Pi’s clock is not right yet: no “Stop at…” and no set time is due; a set time kept at start-up is dropped once the clock is right', async () => {
  let ok = false;
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3'], { schedClockOk: () => ok });
  const { P } = env;
  await play(env, 0);
  const at = stopAtSoon(P, 'start', 30);
  assert.equal(P.stopAt.tick(at + 100), null, 'not due: the clock may be wrong');
  P.S.queue[2].playAt = Date.now() - 500;
  P.atTick(); await settle();
  assert.equal(cur(P), 'a__300s'); assert.ok(P.S.queue[2].playAt, 'its time is not acted on');
  ok = true;
  P.atTick(); await wait(1300); await settle();
  assert.equal(cur(P), 'c__300s', 'the clock is right: its set time');
  assert.equal(P.stopAt.tick(at + 200), 'fade', 'and “Stop at…”');
  await wait(200);
  // start-up: with the right clock a time that has passed is dropped at once; with a clock not right yet it is kept
  // until the clock is right
  const b = P.S.queue.find(t => t.name === 'b__300s');
  b.playAt = Date.now() - 5 * 60000; P.saveNow();
  await env.app.stop();
  ok = false;
  const env2 = await makeApp({ root: env.root, schedClockOk: () => ok });
  const P2 = env2.P, b2 = P2.S.queue.find(t => t.name === 'b__300s');
  const toasts = []; P2.on('toast', t => toasts.push(t.msg));
  assert.ok(b2.playAt, 'kept: it cannot be told yet whether it has passed');
  P2.atTick(); assert.ok(b2.playAt);
  ok = true; P2.atTick();
  assert.equal(b2.playAt, undefined, 'the clock is right: it has passed');
  assert.ok(toasts.some(t => /that time passed while the player was off/.test(t)), toasts.join('\n'));
  assert.equal(P2.playing, false);
  await env2.app.stop();
});

// ======================= smaller things =======================
test('“play only part”: a schedule that cuts in at the end of the part does not make the part start again', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__5s.mp3']);
  const { P, H, main } = env;
  takeOut(env, 1);
  await H.timing({ ids: [P.entryId(P.S.queue[0])], cut: 60 });
  await play(env, 0); main.advance(59.2);
  assert.ok(P.cutting, 'its part is fading out');
  await P.schedulePlay(sched(env, 'Ann', 2), '12:00');
  await wait(300); await settle();
  assert.equal(cur(P), 'ann__5s');
  main.advance(6); await settle(); await wait(50); await settle();
  assert.equal(cur(P), 'a__300s', 'back on the interrupted song');
  main.advance(0.5); await wait(1400); await settle();
  assert.equal(cur(P), 'b__300s', 'its part was over: the next song');
  await env.app.stop();
});

test('“Stop at…” every day, the fade starts at the time: looked at a few seconds late it still stops the music; set just after the time: from tomorrow', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3']);
  const { P } = env;
  await play(env, 0);
  const at = stopAtSoon(P, 'start', 10);
  assert.equal(P.stopAt.tick(at - 100), null);
  assert.equal(P.stopAt.tick(at + 3000), 'fade', 'the Pi was busy for 3 s');
  assert.equal(P.stopAt.tick(at + 3600), null, 'once a day');
  // set three seconds after its time of the day: the music is not stopped at once
  P.cancelFade();
  const d = new Date(at), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  P.stopAt.clear();
  P.stopAt.put({ time: hm, kind: 'start', fade: 10, daily: true }, at + 3000);
  const c = P.stopAt.list[0];
  const tomorrow = new Date(at); tomorrow.setDate(tomorrow.getDate() + 1);
  assert.equal(P.stopAt.when(c, at + 3100), tomorrow.getTime());
  assert.equal(P.stopAt.tick(at + 3500), null);
  await env.app.stop();
});

test('a schedule ended (Next) while its song was still opening leaves nothing "opening": Play starts the music', async () => {
  const env = await setup(['a__300s.mp3', 'ann__20s.mp3']);
  const { P, main } = env;
  takeOut(env, 1);
  await P.playIndex(0, { autoplay: false }); await settle();
  await P.schedulePlay(sched(env, 'Ann', 1), '12:00');
  assert.equal(P.loading, true, 'the scheduled song is opening');
  P.next(false); await settle();
  assert.equal(P.schedRun, null); assert.equal(cur(P), 'a__300s');
  assert.equal(P.loading, false);
  P.togglePlay(); await settle();
  assert.equal(P.playing, true); assert.equal(main.basename, 'a__300s.mp3');
  await env.app.stop();
});

test('a YouTube song that was moved to the NAS is found there — only once it has left its old place (asked without holding the player up)', async () => {
  const env = await makeApp({});
  const { P } = env;
  const [old, moved, here] = makeSongs(path.join(env.app.musicDir, 'S'), ['old__10s.mp3', 'moved__10s.mp3', 'here__10s.mp3']);
  fs.unlinkSync(old);                                  // (it has left: it is on the NAS now)
  const real = P.youtube.movedTo;
  for (const movedTo of [(p) => (p === old || p === here ? moved : null), async (p) => (p === old || p === here ? moved : null)]) {
    P.youtube.movedTo = movedTo;                       // (answered at once, or after a look at the NAS)
    const r = P.movedTo(old);
    assert.ok(r && typeof r.then === 'function', 'not answered while everything else waits');
    assert.equal(await r, moved);
    assert.equal(await P.movedTo(here), null, 'still in its old place: that one');
    assert.deepEqual((await P.tracksFor([old, here])).map(t => t.path), [moved, here]);
    const got = await P.resolveEntries([{ path: old }, { path: here }]);
    assert.deepEqual(got.tracks.map(t => t.path), [moved, here]); assert.equal(got.missing, 0);
  }
  P.youtube.movedTo = real;
  await env.app.stop();
});

test('the state carries a value that stays the same while the player runs, and is another one after a restart', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const run = env.P.state().run;
  assert.equal(typeof run, 'number'); assert.ok(run > 0);
  await play(env, 0); env.main.advance(1e6); await settle();
  assert.equal(env.P.state().run, run, 'the same through playing, the next song…');
  await env.app.stop();
  await wait(5);
  const env2 = await makeApp({ root: env.root });
  assert.notEqual(env2.P.state().run, run, 'started again: another one');
  await env2.app.stop();
});

test('a set time for the song that is playing is refused with the reason (not "plays at …")', async () => {
  const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3']);
  const { P, H } = env;
  await play(env, 0);
  const d = new Date(Date.now() + 30 * 60000), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const r = await H.setAt({ ids: [P.entryId(P.S.queue[0])], time: hm });
  assert.equal(r.ok, false);
  assert.match(r.error, /“a__300s” is playing now/);
  assert.equal(P.S.queue[0].playAt, undefined);
  // with others: they get the time, and the answer says which one did not
  const r2 = P.setPlayAt([P.S.queue[0], P.S.queue[2]], hm);
  assert.equal(r2.ok, true);
  assert.match(r2.msg, /^“c__300s” plays at .* — not “a__300s”: it is playing now$/);
  assert.ok(P.S.queue.find(t => t.name === 'c__300s').playAt);
  await env.app.stop();
});

test('scheduled songs faded out or paused by hand: at the end time, and after a restart, the music does not start by itself; Play: it comes back after them', async () => {
  const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end && !f();) { await wait(20); await settle(); } assert.ok(f(), 'waited for it in vain'); };
  for (const how of ['fade', 'pause', 'still fading', 'play again', 'nothing']) {
    const env = await setup(['a__300s.mp3', 'b__300s.mp3', 'ann__120s.mp3']);
    const { P, main } = env;
    takeOut(env, 1);
    await play(env, 0); main.advance(20);
    await P.schedulePlay(sched(env, 'Ann', 2), '10:00', { endIn: 60000 });
    await until(() => cur(P) === 'ann__120s' && P.playing); main.advance(10);
    P.saveNow(); assert.equal(env.app.cfg.get('wasPlaying'), true, 'the scheduled song plays: after a restart the music goes on');
    if (how === 'still fading') { P.setFadeNow(5); P.fadeButton(); await wait(200); assert.equal(P.playing && P.fading, true); }
    else if (how === 'pause') P.pause();
    else if (how !== 'nothing') { P.fadeButton(); await until(() => !P.playing); }
    if (how === 'play again') { P.play(); await until(() => P.playing); }
    const goesOn = how === 'nothing' || how === 'play again';
    P.saveNow(); assert.equal(env.app.cfg.get('wasPlaying'), goesOn, how + ': saved for a restart');
    // its end time comes
    for (const t of P.runSongs(P.schedRun)) t.sched.end = Date.now() - 1;
    P.schedEndDue(P.schedRun);
    await settle(); await wait(150); await settle();
    assert.equal(P.schedRun, null, how); assert.deepEqual(names(P), ['a__300s', 'b__300s'], how);
    assert.deepEqual([cur(P), P.playing, Math.round(P.pos)], ['a__300s', goesOn, 20], how + ': the interrupted song, where it was');
    assert.equal(P.fading, false, how);
    await env.app.stop();
  }
});
