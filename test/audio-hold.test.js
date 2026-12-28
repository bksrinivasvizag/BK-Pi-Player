// The songs below a song with a set time ("Play at" / "End at a specific time") play after it: the queue plays up to that
// song, then there is silence until its time (server/audio/timing.js: atHeld, atWall, atWaitFor …). A set time never moves a
// song. "Fill with the songs below it" (atPass — also what a set time from before version 1.6 keeps): the queue passes the
// timed song over and it cuts in at its time.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

const NAMES = ['one__300s.mp3', 'two__284s.mp3', 'three__480s.mp3', 'four__200s.mp3'];
async function setup(names = NAMES, opts) {
  const env = await makeApp(opts);
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  names.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) env.P.durations.set(env.files[i], +m[1]); });
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.setFadeNow(1);
  return env;
}
const short = (t) => t.name.replace(/__.*/, '');
// the queue in words: '>one three@ two' — > the current one, @ a set time
const line = (P) => P.S.queue.map((t, i) => (i === P.S.current ? '>' : '') + short(t) + (t.playAt ? '@' : '')).join(' ');
const get = (env, name) => env.P.S.queue.find(t => short(t) === name);
const cur = (P) => (P.S.queue[P.S.current] ? short(P.S.queue[P.S.current]) : '');
const play = async (env, name) => { await env.H.playAt({ id: env.P.entryId(get(env, name)) }); await settle(); };
const finish = async (env) => { env.main.advance(1e6); await settle(); };
const drag = async (env, name, below) => { const r = await env.H.queueMove({ ids: [env.P.entryId(get(env, name))], to: env.P.S.queue.indexOf(get(env, below)) + 1 }); assert.equal(r.ok, true); };
const at = (env, name, ms, end = false) => { const t = get(env, name); t.playAt = Date.now() + ms; if (end) t.endAt = t.playAt + env.P.dur(t) * 1000; env.P.queueChanged(); env.P.atTick(); return t; };
// “Fill with the songs below it” — and what a set time from before version 1.6 is after the update
const passed = (env, name) => { const t = get(env, name); t.atPass = true; env.P.atPlaceWas = []; env.P.queueChanged(); env.P.atTick(); return t; };
const holds = (env, name) => env.P.atHeld(env.P.S.queue.indexOf(get(env, name)));
// its time has come
const due = async (env, name) => { const t = get(env, name), d = Date.now() - 20 - t.playAt; t.playAt += d; if (t.endAt) t.endAt += d; env.P.atTick(); await settle(); };
const hmIn = (min) => { const d = new Date(Date.now() + min * 60000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const until = async (ok, ms = 3000) => { const t = Date.now() + ms; while (!ok() && Date.now() < t) await wait(10); await settle(); };      // (reading a folder takes a moment)
const silentFor = (P) => (P.gapUntil > Date.now() && P.gapWall ? short(P.gapWall) : '');
// song one plays with 2 minutes left, three has a set time in 5 minutes, two was dragged below it
async function held(opts = {}) {
  const env = await setup(opts.names, opts.app);
  await play(env, 'one'); env.main.advance(180); await settle();
  at(env, 'three', 300000, opts.end);
  assert.equal(line(env.P), '>one two three@ four', 'its time moves no song');
  await drag(env, 'two', 'three');
  return env;
}

for (const end of [false, true]) {
  test(`${end ? 'End' : 'Play'} at a specific time: a song dragged below it stays there, there is silence until its time, then the queue goes on`, async () => {
    const env = await held({ end }); const { P, H } = env;
    assert.equal(line(P), '>one three@ two four');
    for (let i = 0; i < 3; i++) { P.atPlaceWas = []; P.atTick(); }
    assert.equal(line(P), '>one three@ two four', 'it does not go back up');
    assert.match(env.toasts.at(-1), /^“two__284s” plays after “three__480s” — (2:59|3:00) of silence before “three__480s”, until /);
    const q = (await H.queue()).items.find(x => x.name.startsWith('three'));
    assert.equal(q.hold, true); assert.ok(q.holdSecs >= 179 && q.holdSecs <= 181, String(q.holdSecs));
    assert.ok(Math.abs(q.holdTo - get(env, 'three').playAt) < 50 && Math.abs(q.holdTo - q.holdFrom - q.holdSecs * 1000) < 1100);
    // song one ends: silence, and nothing plays before the time
    await finish(env);
    assert.equal(P.playing, false); assert.equal(silentFor(P), 'three'); assert.equal(line(P), 'one >three@ two four');
    const st = P.state();
    assert.equal(st.wait.kind, 'hold'); assert.equal(st.wait.nextId, P.entryId(get(env, 'three'))); assert.equal(st.wait.next, 'three__480s'); assert.ok(st.gap > 290);
    P.atTick(); P.atTick(); await settle();
    assert.equal(P.playing, false); assert.equal(line(P), 'one >three@ two four');
    assert.ok(env.log.some(l => /^⌛ Silence for (4:59|5:00) — until “three__480s” at its set time, /.test(l)), env.log.join('\n'));
    // its time
    await due(env, 'three');
    assert.equal(line(P), 'one >three two four'); assert.equal(P.playing, true); assert.equal(get(env, 'three').atHold, undefined);
    assert.ok(!env.toasts.some(m => /its time is cancelled/.test(m)));
    // then the dragged song, whole, then the rest
    await finish(env); assert.equal(line(P), 'one three >two four'); assert.equal(P.playing, true);
    await finish(env); assert.equal(cur(P), 'four');
    await env.app.stop();
  });
}

test('the silence ends by itself to the second, and an “End at” song is not started early', async () => {
  const env = await held({ end: true }); const { P } = env, t = get(env, 'three');
  const d = Date.now() + 1500 - t.playAt; t.playAt += d; t.endAt += d;
  await finish(env); assert.equal(silentFor(P), 'three');
  await wait(900); P.atTick(); await settle();
  assert.equal(P.playing, false, 'a second early: still silent'); assert.equal(silentFor(P), 'three', 'and the row still counts down');
  const want = t.playAt; await wait(want - Date.now() + 120); await settle();
  assert.equal(cur(P), 'three'); assert.equal(P.playing, true);
  await env.app.stop();
});

test('a set time alone, no drag: the songs above it play first, the songs below it wait until it has played', async () => {
  const env = await setup(); const { P, H } = env;
  await play(env, 'one'); env.main.advance(180); at(env, 'three', 300000);
  assert.equal(line(P), '>one two three@ four'); assert.equal((await H.queue()).items[2].hold, true);
  assert.match((await H.setAt({ ids: [P.entryId(get(env, 'three'))], time: hmIn(60) })).msg, /^“three__480s” plays at .*\. The songs below play after it — \d+:\d\d of silence before it$/);
  await finish(env); assert.equal(cur(P), 'two'); assert.equal(P.playing, true);
  await finish(env); assert.equal(silentFor(P), 'three'); assert.equal(line(P), 'one two >three@ four');
  await due(env, 'three'); assert.equal(cur(P), 'three'); await finish(env); assert.equal(cur(P), 'four');
  await env.app.stop();
  // the last song of the queue: nothing waits for it, and nothing is said
  const e2 = await setup(); await play(e2, 'one');
  assert.match((await e2.H.setAt({ ids: [e2.P.entryId(get(e2, 'four'))], time: hmIn(60) })).msg, /^“four__200s” plays at [^.]*$/); assert.equal(holds(e2, 'four'), false);
  await e2.app.stop();
});

test('“Fill with songs”, or a set time from before version 1.6: the queue passes it over and it cuts in at its time', async () => {
  const env = await setup(); const { P, H } = env;
  await play(env, 'one'); env.main.advance(180); at(env, 'three', 300000); passed(env, 'three');
  await finish(env);
  assert.equal(line(P), 'one >two three@ four'); assert.equal(P.playing, true); assert.equal(silentFor(P), '');
  assert.equal((await H.queue()).items.some(x => x.hold || x.holdSecs), false);
  await due(env, 'three'); await wait(1200); await settle();
  assert.equal(cur(P), 'three');
  await env.app.stop();
});

test('every way of moving it by hand does it: the timed song up, Move down / to the bottom, a library song dropped right under it', async () => {
  const env = await setup([...NAMES, 'five__100s.mp3', 'six__100s.mp3', 'seven__100s.mp3', 'eight__100s.mp3']); const { P, H, app } = env;
  await play(env, 'one'); const e = at(env, 'three', 3600000);
  assert.equal(line(P), '>one two three@ four five six seven eight', 'its place is kept');
  // passed over until its time, it stands where its time falls (as before version 1.6) — until songs are put below it by hand
  passed(env, 'three'); assert.equal(line(P), '>one two four five six seven eight three@');
  const id = (n) => P.entryId(get(env, n)), waits = () => !e.atPass && holds(env, 'three'), again = () => { passed(env, 'three'); assert.equal(line(P).endsWith('three@') || line(P).includes('three@ '), true); };
  await H.moveAt({ id: id('three'), to: 'up' }); assert.equal(waits(), true, 'Move up'); P.atTick(); assert.equal(line(P), '>one two four five six seven three@ eight'); again();
  await H.queueMany({ ids: [id('two')], act: 'bottom' }); assert.equal(waits(), true, 'Move to the bottom'); P.atTick(); assert.ok(line(P).endsWith('three@ two')); again();
  // a song moved past no timed song: nothing
  await H.moveAt({ id: id('two'), to: 'up' }); assert.equal(waits(), false);
  // several dragged together
  await H.queueMove({ ids: [id('four'), id('five')], to: P.S.queue.length }); assert.equal(waits(), true);
  assert.match(env.toasts.at(-1), /^2 entries play after “three__480s”/); again();
  // new songs: dropped beside the row right above them they play after it; added below the queue they do not
  const [a, b, c] = makeSongs(path.join(app.musicDir, 'S'), ['a__60s.mp3', 'b__60s.mp3', 'c__60s.mp3']); for (const f of [a, b, c]) P.durations.set(f, 60);
  await H.queueMany({ ids: [id('three')], act: 'bottom' }); e.atPass = true;
  await H.add({ paths: [a], how: 'end', at: P.S.queue.length }); assert.equal(e.atPass, true, 'the empty place below the queue: added at its end, it is still passed over');
  await H.add({ paths: [b], how: 'end', at: P.S.queue.indexOf(e) + 1, onRow: true }); assert.equal(waits(), true, 'right under it');
  P.atTick(); assert.match(line(P), /three@ b/); e.atPass = true;
  await H.add({ paths: [c], how: 'end', at: P.S.queue.indexOf(e), onRow: true }); assert.equal(e.atPass, true, 'above it: it plays before');
  // songs added below one that is not passed over: said right away
  delete e.atPass; const [d] = makeSongs(path.join(app.musicDir, 'S'), ['d__60s.mp3']); await H.add({ paths: [d] });
  assert.match(env.toasts.at(-1), /^Added “d__60s” — it plays after “three__480s” \(.+\)$/);
  await env.app.stop();
});

test('Play now, Play and Next in the silence start it at once; Next while a song plays goes to the silence', async () => {
  for (const how of ['waitNow', 'play', 'next', 'toggle']) {
    const env = await held(); const { P, H } = env;
    H.cmd({ name: 'next' }); await settle();
    assert.equal(silentFor(P), 'three', 'Next on song one'); assert.equal(P.playing, false);
    assert.match(env.toasts.at(-1), /^Silence until .*, then “three__480s” — press Play to start it now$/);
    assert.ok(env.log.some(l => /^♪|^⤼/.test(l) && /one__300s/.test(l) && /the queue went on/.test(l)), env.log.join('\n'));
    if (how === 'waitNow') assert.equal((await H.waitNow()).ok, true); else H.cmd({ name: how });
    await settle();
    assert.equal(line(P), 'one >three two four', how); assert.equal(P.playing, true, how); assert.equal(silentFor(P), '');
    assert.ok(env.toasts.some(m => /its time is cancelled/.test(m)));
    await finish(env); assert.equal(cur(P), 'two');
    await env.app.stop();
  }
});

test('in the silence: another song played by hand, a song put before it, Previous, Stop', async () => {
  let env = await held(); let { P, H } = env;
  await finish(env); await play(env, 'four');
  assert.equal(P.playing, true); assert.equal(silentFor(P), ''); assert.ok(get(env, 'three').playAt, 'its time stays');
  await due(env, 'three'); await wait(1200); await settle(); assert.equal(cur(P), 'three');
  await env.app.stop();
  // dragged above it: it plays now
  env = await held(); ({ P, H } = env); await finish(env);
  await H.queueMove({ ids: [P.entryId(get(env, 'two'))], to: 1 }); await settle();
  assert.equal(cur(P), 'two'); assert.equal(P.playing, true); assert.equal(line(P), 'one >two three@ four');
  await finish(env); assert.equal(silentFor(P), 'three', 'four is still behind it');
  // Previous: the song before it, then the silence again
  H.cmd({ name: 'prev' }); await settle(); assert.equal(cur(P), 'two'); await finish(env); assert.equal(silentFor(P), 'three');
  // Stop: the silence is over, but its time stands
  H.cmd({ name: 'stop' }); await settle(); assert.equal(silentFor(P), ''); assert.equal(P.gapUntil, 0);
  assert.equal(cur(P), 'three'); await due(env, 'three'); assert.equal(P.playing, true); assert.equal(cur(P), 'three');
  await env.app.stop();
  // the timed song dragged below the song it held back: that one plays now
  env = await held(); ({ P, H } = env); await finish(env);
  await drag(env, 'three', 'two'); await settle(); assert.equal(cur(P), 'two'); assert.equal(P.playing, true);
  await env.app.stop();
});

test('its time cancelled in the silence: it plays now; changed: silent until the new time; another song with an earlier time: that one first', async () => {
  const env = await held(); const { P, H } = env, t = get(env, 'three');
  await finish(env);
  t.playAt += 60000; P.atTick(); assert.ok(Math.abs(P.gapUntil - t.playAt) < 60, 'later'); assert.equal(silentFor(P), 'three');
  t.playAt -= 200000; P.atTick(); assert.ok(Math.abs(P.gapUntil - t.playAt) < 60, 'earlier');
  const four = get(env, 'four'); four.playAt = t.playAt - 60000; P.queueChanged(); P.atTick();
  assert.equal(silentFor(P), 'three', 'it stays silent for three'); assert.equal(line(P), 'one >three@ two four@', 'nothing is moved'); P.atTick(); assert.equal(silentFor(P), 'three');
  await due(env, 'four'); assert.equal(line(P), 'one >four three@ two', 'at its time it cuts in, before the one that waits'); assert.equal(P.playing, true);
  await finish(env); assert.equal(silentFor(P), 'three', 'then silent until the other: two is behind it');
  const r = await H.setAt({ ids: [P.entryId(t)], time: '' }); assert.equal(r.ok, true); await settle();
  assert.equal(cur(P), 'three'); assert.equal(P.playing, true); assert.equal(t.playAt, undefined);
  await finish(env); assert.equal(cur(P), 'two');
  await env.app.stop();
});

test('it is removed in the silence: the queue goes on with the songs behind it (one removed, several, the last one)', async () => {
  let env = await held(); let { P, H } = env; await finish(env);
  await H.removeAt({ id: P.entryId(get(env, 'three')) }); await settle();
  assert.equal(line(P), 'one >two four'); assert.equal(P.playing, true); await env.app.stop();
  env = await held(); ({ P, H } = env); await finish(env);
  await H.queueMany({ ids: ['three', 'two'].map(n => P.entryId(get(env, n))), act: 'remove' }); await settle();
  assert.equal(line(P), 'one >four'); assert.equal(P.playing, true); await env.app.stop();
  env = await held(); ({ P, H } = env); await finish(env);
  await H.queueMany({ ids: ['three', 'two', 'four'].map(n => P.entryId(get(env, n))), act: 'remove' }); await settle();
  assert.equal(P.playing, false); assert.equal(silentFor(P), ''); assert.ok(env.toasts.includes('End of queue')); await env.app.stop();
  // the songs behind it are removed: nothing waits for it
  env = await held(); ({ P, H } = env);
  await H.queueMany({ ids: ['two', 'four'].map(n => P.entryId(get(env, n))), act: 'remove' }); P.atTick();
  assert.equal(holds(env, 'three'), false); await env.app.stop();
});

test('a schedule in the silence: it plays, then it is silent again until the time — or it plays right after it, when its time has passed', async () => {
  const bell = (env, after) => ({ id: 's1', name: 'Bell', songs: [{ path: env.bell }], after });
  for (const after of ['resume', 'next']) for (const passed of [false, true]) {
    const env = await held(); const { P } = env; [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']);
    await finish(env); assert.equal(silentFor(P), 'three');
    await P.schedulePlay(bell(env, after), '10:00'); await settle();
    assert.equal(cur(P), 'bell'); assert.equal(P.playing, true); assert.equal(silentFor(P), '');
    const rows = P.buildTimeline().items.filter(x => ['song', 'schedSong', 'timed', 'wait'].includes(x.kind)).map(x => x.kind + ':' + (x.wall ? short(x.wall) : x.name.replace(/__.*/, ''))).slice(0, 4);
    assert.deepEqual(rows, ['schedSong:bell', 'wait:three', 'timed:three', 'song:two']);
    if (passed) { await due(env, 'three'); assert.equal(cur(P), 'bell', 'the schedule goes first'); }
    await finish(env);
    if (!passed) { assert.equal(silentFor(P), 'three', after); assert.equal(P.playing, false); await due(env, 'three'); }
    else { await wait(120); await settle(); }
    assert.equal(line(P), 'one >three two four', after); assert.equal(P.playing, true);
    assert.ok(!env.toasts.some(m => /its time is cancelled/.test(m)), env.toasts.join('\n'));
    await env.app.stop();
  }
  // it cuts into song one, and says "the next song" after it: the next is the timed one — silence until its time
  const env = await held(); const { P } = env; [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']);
  await P.schedulePlay(bell(env, 'next'), '10:00'); await wait(300); await settle(); assert.equal(cur(P), 'bell');
  await finish(env); assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false); await env.app.stop();
  // it says "stop": the music stays stopped, the set time stands
  const e2 = await held(); [e2.bell] = makeSongs(path.join(e2.app.musicDir, 'B'), ['bell__20s.mp3']); await finish(e2);
  await e2.P.schedulePlay(bell(e2, 'stop'), '10:00'); await settle(); await finish(e2);
  assert.equal(e2.P.playing, false); assert.equal(silentFor(e2.P), ''); await due(e2, 'three'); assert.equal(cur(e2.P), 'three'); assert.equal(e2.P.playing, true);
  await e2.app.stop();
});

test('the default folder does not start in the silence, and does not go past the timed song', async () => {
  const env = await held(); const { P, H } = env; const dir = path.join(env.app.musicDir, 'Night'); makeSongs(dir, ['n1__30s.mp3', 'n2__30s.mp3']);
  const r = H.fillFolder({ on: true, folder: dir, gaps: false }); assert.equal(r.ok, true, JSON.stringify(r));      // (gaps: with its music in every silence — audio-gapfill.test.js)
  await finish(env); await wait(60); await settle();
  assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false); assert.equal(P.S.queue.some(t => t.fill), false);
  await env.app.stop();
  // the folder plays already (the queue had ended): a song is put below the timed one — silence until its time, then both play
  const e2 = await setup(['one__30s.mp3', 'three__30s.mp3']); const P2 = e2.P; const d2 = path.join(e2.app.musicDir, 'Night'); makeSongs(d2, ['n1__30s.mp3', 'n2__30s.mp3']);
  assert.equal(e2.H.fillFolder({ on: true, folder: d2, order: 'name', gaps: false }).ok, true);
  await play(e2, 'one'); at(e2, 'three', 600000); await finish(e2); await wait(60); await settle(); assert.equal(cur(P2), 'n1');
  const [x] = makeSongs(path.join(e2.app.musicDir, 'S'), ['x__60s.mp3']); P2.atTick();
  await e2.H.add({ paths: [x], how: 'end', at: P2.S.queue.indexOf(get(e2, 'three')) + 1, onRow: true });
  assert.equal(holds(e2, 'three'), true); assert.equal(line(P2), 'one >n1 three@ x', 'the folder’s song plays on, before them');
  assert.match(e2.toasts.at(-1), /^“x__60s” plays after “three__30s” — .* of silence before “three__30s”/); await finish(e2); await wait(60); await settle();
  assert.equal(silentFor(P2), 'three', line(P2)); assert.equal(P2.playing, false);
  await due(e2, 'three'); await settle(); assert.equal(cur(P2), 'three'); assert.equal(P2.playing, true); await finish(e2); assert.equal(cur(P2), 'x');
  await e2.app.stop();
});

test('Remove played, Loop all, Shuffle, a sorted queue', async () => {
  let env = await held(); let P = env.P; P.S.removePlayed = true;
  await finish(env); assert.equal(line(P), '>three@ two four'); assert.equal(silentFor(P), 'three');
  await due(env, 'three'); await finish(env); assert.equal(line(P), '>two four'); await env.app.stop();
  env = await held(); P = env.P; P.S.removePlayed = true; env.H.cmd({ name: 'next' }); await settle(); assert.equal(line(P), '>three@ two four'); assert.equal(silentFor(P), 'three'); await env.app.stop();
  // Loop all: it waits there too; after the last song the queue starts again
  env = await held(); P = env.P; P.S.loopMode = 'all';
  await finish(env); assert.equal(silentFor(P), 'three'); await due(env, 'three'); await finish(env); await finish(env); assert.equal(cur(P), 'four'); await finish(env); assert.equal(cur(P), 'one'); await env.app.stop();
  // Shuffle: there is no order to keep
  env = await held(); P = env.P; P.S.shuffle = true;
  await finish(env); assert.equal(P.playing, true); assert.equal(silentFor(P), ''); assert.ok(['two', 'four'].includes(cur(P)));
  assert.equal(holds(env, 'three'), false); await env.app.stop();
  // put in another order by a queue tool: the songs below it now wait for it, and it says so
  env = await held(); P = env.P; await env.H.queueTool({ tool: 'dedupe' }); assert.equal(line(P), '>one three@ two four'); assert.equal(holds(env, 'three'), true);
  await env.H.queueTool({ tool: 'sortName' }); assert.equal(line(P).replace('>', ''), 'four one three@ two'); assert.match(env.toasts.at(-1), /\. The songs below “three__480s” play after it \(.+\)$/); await env.app.stop();
  // “Remove the songs played”: one with a set time to come has not played
  env = await setup(); P = env.P; await play(env, 'three'); at(env, 'two', 600000); await env.H.queueTool({ tool: 'removePlayed' }); assert.equal(line(P), 'two@ >three four'); await env.app.stop();
});

test('“Fill with songs”: before the silence, and during it', async () => {
  let env = await held(); let { P, H } = env, r = await H.atFill({ id: P.entryId(get(env, 'three')) });
  assert.equal(r.ok, true); assert.match(r.msg, /^The songs below it play until .*, then “three__480s” cuts in$/);
  assert.equal(line(P), '>one two three@ four', 'it stands where its time falls, at once'); await finish(env); assert.equal(cur(P), 'two'); assert.equal(P.playing, true);
  assert.equal((await H.queue()).items.find(x => x.name.startsWith('three')).pass, true); assert.equal((await H.atFill({ id: 9999 })).ok, false); assert.equal((await H.atFill({ id: P.entryId(get(env, 'four')) })).ok, false, 'no set time');
  // and back: it keeps its place, the songs below it play after it
  r = await H.atFill({ id: P.entryId(get(env, 'three')), on: false }); assert.equal(r.ok, true); assert.match(r.msg, /^“three__480s” keeps its place\. The songs below play after it/);
  await finish(env); assert.equal(silentFor(P), 'three'); await env.app.stop();
  env = await held(); ({ P, H } = env); await finish(env); r = await H.atFill({ id: P.entryId(get(env, 'three')) }); await settle();
  assert.equal(r.ok, true); assert.equal(cur(P), 'two'); assert.equal(P.playing, true); assert.ok(get(env, 'three').playAt); await env.app.stop();
});

test('Stop after each song, stop after this song, the sleep timer, “Stop at…”: the music stops, the set time stands', async () => {
  for (const how of ['each', 'song']) {
    const env = await held(); const { P } = env; if (how === 'each') P.S.stopEach = true; else get(env, 'one').stopAfter = true;
    await finish(env); assert.equal(silentFor(P), ''); assert.equal(P.playing, false); assert.equal(cur(P), 'three'); assert.ok(get(env, 'three').playAt, 'its time is not cancelled');
    assert.match(env.toasts.at(-1), /press Play for “three__480s” \(it plays by itself at /);
    P.S.stopEach = false; await due(env, 'three'); assert.equal(P.playing, true); assert.equal(line(P), 'one >three two four'); await env.app.stop();
  }
  let env = await held(); await finish(env); env.P.S.sleep = { mode: 'time', until: Date.now() - 1 }; env.P.sleepCheck();
  assert.equal(env.P.gapUntil, 0); assert.match(env.toasts.at(-1), /^Sleep timer: playback stopped — “three__480s” still plays at /); await due(env, 'three'); assert.equal(env.P.playing, true); await env.app.stop();
});

test('the player is restarted in the silence: the order stays, and it is silent again until the time', async () => {
  let env = await held(); await finish(env); env.P.saveNow(); env.app.cfg.saveNow(); const root = env.root; await env.app.stop();
  let e2 = await makeApp({ root, uptime: () => 300 }), P = e2.P;
  assert.equal(line(P), 'one >three@ two four'); assert.equal(holds(e2, 'three'), true); assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false);
  P.atTick(); await due(e2, 'three'); assert.equal(cur(P), 'three'); assert.equal(P.playing, true); await e2.app.stop();
  // after a power cut nothing starts by itself (unless "carry on playing" is chosen) — but the set time stands
  env = await held(); await finish(env); env.P.saveNow(); env.app.cfg.saveNow(); await env.app.stop();
  e2 = await makeApp({ root: env.root, uptime: () => 30 }); P = e2.P; assert.equal(silentFor(P), ''); assert.equal(holds(e2, 'three'), true);
  await due(e2, 'three'); assert.equal(cur(P), 'three'); assert.equal(P.playing, true); await e2.app.stop();
});

test('the Pi’s clock is set back in the silence: it stays silent until the time (it does not start early)', async () => {
  const env = await held(); const { P } = env, t = get(env, 'three'); await finish(env);
  t.playAt += 3600000; P.endGap(); await settle();                 // (the timer ran out, but by the clock it is an hour too early)
  assert.equal(P.playing, false); assert.equal(silentFor(P), 'three'); assert.ok(Math.abs(P.gapUntil - t.playAt) < 60); assert.ok(t.playAt);
  await env.app.stop();
});

test('a phone plays through the Pi in the silence: silent again when it is done', async () => {
  const env = await held(); const { P } = env; await finish(env);
  await P.phoneStart({ mac: 'AA', name: 'My phone' }); assert.equal(P.gapUntil, 0); P.phoneEnd('gone'); await settle();
  assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false); await env.app.stop();
  const e2 = await held(); await e2.P.phoneStart({ mac: 'AA', name: 'My phone', after: 'next' }); e2.P.phoneEnd('gone'); await settle();
  assert.equal(silentFor(e2.P), 'three', 'after the phone “the next song”: that is the timed one'); assert.equal(e2.P.playing, false); await e2.app.stop();
});

test('folders: a folder’s songs before it, a folder that can’t be played before it, a folder with a set time', async () => {
  const env = await setup(['two__100s.mp3', 'three__100s.mp3']); const { P, H } = env, dir = path.join(env.app.musicDir, 'F'); makeSongs(dir, ['f1__20s.mp3']);
  assert.equal((await H.queueFolder({ path: dir, as: 'folder', at: 0 })).ok, true);
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await until(() => cur(P) === 'f1' && P.playing); assert.equal(cur(P), 'f1');
  at(env, 'three', 900000); await H.queueMany({ ids: [P.entryId(get(env, 'two'))], act: 'bottom' }); assert.equal(holds(env, 'three'), true);
  await finish(env); await until(() => silentFor(P)); assert.equal(silentFor(P), 'three', line(P)); assert.equal(line(P), 'F >three@ two', 'its songs left the queue');
  await env.app.stop();
  // (the folder is gone from the disk: its turn is passed over, and it is silent)
  const e2 = await setup(['one__100s.mp3', 'two__100s.mp3']); const d2 = path.join(e2.app.musicDir, 'G'); makeSongs(d2, ['g1__20s.mp3']);
  await e2.H.queueFolder({ path: d2, as: 'folder', at: 1 }); await play(e2, 'one');
  const g = e2.P.S.queue.find(t => t.kind === 'folder'); g.playAt = Date.now() + 900000; e2.P.atTick(); await e2.H.queueMany({ ids: [e2.P.entryId(get(e2, 'two'))], act: 'bottom' });
  assert.equal(line(e2.P), '>one G@ two'); await finish(e2);
  assert.equal(e2.P.gapWall, g); g.playAt = Date.now() - 20; e2.P.atTick(); await until(() => cur(e2.P) === 'g1' && e2.P.playing); assert.equal(cur(e2.P), 'g1'); assert.equal(e2.P.playing, true); await finish(e2); await until(() => cur(e2.P) === 'two'); assert.equal(cur(e2.P), 'two');
  await e2.app.stop();
  const e3 = await setup(['one__100s.mp3', 'three__100s.mp3', 'two__100s.mp3']); const d3 = path.join(e3.app.musicDir, 'E'); makeSongs(d3, ['e1__20s.mp3']);
  await e3.H.queueFolder({ path: d3, as: 'folder', at: 1 }); await play(e3, 'one'); const t3 = get(e3, 'three'); t3.playAt = Date.now() + 900000;
  e3.P.pickFolder = async () => ({ ok: false, error: 'it can’t be read' }); await finish(e3); await until(() => silentFor(e3.P));
  assert.equal(silentFor(e3.P), 'three', line(e3.P)); await e3.app.stop();
});

test('the song becomes another entry in the silence (a YouTube song saved, a file moved): it still starts at its time', async () => {
  const env = await held(); const { P } = env, t = get(env, 'three'); await finish(env);
  const e = P.swapEntry(t, { ...t, path: t.path }); P.S.queue[P.S.queue.indexOf(t)] = e; e.playAt = Date.now() + 200; P.atWaitSync(); await wait(420); await settle();
  assert.equal(P.S.queue[P.S.current], e); assert.equal(P.playing, true); await env.app.stop();
});

test('the Timeline and the next song’s name (OBS text)', async () => {
  const env = await held(); const { P, H } = env;
  const rows = () => P.buildTimeline().items.map(x => [x.kind, x.wall ? short(x.wall) : short({ name: x.name }), Math.round((x.end - x.at) / 1000)]);
  assert.deepEqual(rows().slice(0, 5), [['song', 'one', 120], ['wait', 'three', 180], ['timed', 'three', 480], ['song', 'two', 284], ['song', 'four', 200]]);
  const j = (await H.timeline({})).rows[1]; assert.equal(j.id, P.entryId(get(env, 'three'))); assert.equal(j.name, 'Silence — until “three__480s” at its set time');
  const { NowText } = require('../server/audio/now-text');
  if (NowText) { const nt = new NowText({ cfg: { get: () => null }, player: P }); assert.match(nt.words({ ...nt.settings(), text: '{song} > {next}' }), /^one.* > three/); }
  // a schedule due in the silence plays in it (the row's seconds are the silence alone)
  const t0 = Date.now(), soon = [{ at: t0 + 180000, name: 'Bell', count: 1, songs: ['b'], list: [{ k: 'b', secs: 30 }], after: 'resume', main: true }];
  const got = P.buildTimeline({ sched: soon }).items.slice(0, 5).map(x => [x.kind, Math.round((x.end - x.at) / 1000)]);
  assert.deepEqual(got, [['song', 120], ['wait', 60], ['sched', 30], ['wait', 90], ['timed', 480]]);
  // in the silence: from now to its time
  await finish(env); assert.deepEqual(rows().slice(0, 3), [['wait', 'three', 300], ['timed', 'three', 480], ['song', 'two', 284]]);
  // a time later than the Timeline looks: silent until then, and nothing of what stands behind it before
  get(env, 'three').playAt = t0 + 8 * 3600000; P.atTick(); assert.deepEqual(rows().map(r => r[0]), ['wait']); assert.equal(line(P), 'one >three@ two four');
  await env.app.stop();
});

test('the saved queue keeps it; a playlist does not', async () => {
  const env = await held(); env.P.saveNow(); const x = env.app.cfg.get('queueTiming').find(y => y.at); assert.equal(x.ah, 1);
  assert.equal(env.P.plTiming(get(env, 'three')), null);
  // (without the mark it is passed over until its time: “Fill with songs” — and every set time saved before version 1.6)
  passed(env, 'three'); env.P.saveNow(); assert.equal(env.app.cfg.get('queueTiming').find(y => y.at).ah, undefined);
  await env.app.stop();
});

test('moved above the song playing: it stays there, nothing waits for it, and at its time it cuts in after the song playing', async () => {
  let env = await held(); let { P, H } = env; const id = (n) => P.entryId(get(env, n));
  await finish(env); assert.equal(silentFor(P), 'three'); assert.equal(P.state().wait.hm, require('../server/audio/timing').hmOf(get(env, 'three').playAt)); await env.app.stop();
  for (const how of ['up', 'drag']) {
    env = await held(); ({ P, H } = env);
    if (how === 'up') await H.moveAt({ id: id('three'), to: 'up' }); else await H.queueMove({ ids: [id('one')], to: 2 });
    P.atTick(); P.atTick(); assert.equal(line(P), 'three@ >one two four', how);
    assert.equal(P.buildTimeline().items.some(x => x.kind === 'wait'), false, 'no silence before it');
    if (how === 'up') { await finish(env); assert.equal(cur(P), 'two'); await due(env, 'three'); await until(() => cur(P) === 'three'); assert.equal(line(P), 'one two >three four'); }
    else { await due(env, 'three'); await until(() => cur(P) === 'three'); assert.equal(line(P), 'one >three two four'); }
    assert.equal(P.playing, true); await env.app.stop();
  }
});

test('while the music fades out for a song with a set time: that song removed — the queue goes on (the music stood still); saved as another file — it starts', async () => {
  const fading = async (names) => { const env = await setup(names); await play(env, 'one'); at(env, 'three', -5); await wait(60); assert.equal(env.P.fading, true); return env; };
  let env = await fading(); let { P, H } = env;
  await H.removeAt({ id: P.entryId(get(env, 'three')) }); await until(() => P.playing && cur(P) === 'two');
  assert.equal(line(P), 'one >two four'); assert.equal(P.playing, true); await env.app.stop();
  env = await fading(['one__300s.mp3', 'three__480s.mp3']); ({ P, H } = env);       // (nothing after it: the end of the queue)
  await H.removeAt({ id: P.entryId(get(env, 'three')) }); await until(() => P.queueEnded); assert.equal(P.queueEnded, true); assert.equal(P.playing, false); await env.app.stop();
  env = await fading(); ({ P, H } = env); const t = get(env, 'three'), e = P.swapEntry(t, { ...t }); P.S.queue[P.S.queue.indexOf(t)] = e;
  await until(() => P.S.queue[P.S.current] === e && P.playing); assert.equal(P.S.queue[P.S.current], e); assert.equal(P.playing, true); await env.app.stop();
});

test('a schedule with “then the next song”: a song with a set time is not the next song — it keeps its time (Play started it hours early)', async () => {
  const bell = (env) => ({ id: 's1', name: 'Bell', songs: [{ path: env.bell }], after: 'next' });
  const make = async () => { const env = await setup(); [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']); env.P.durations.set(env.bell, 20); return env; };
  // the player is stopped: the first song stands ready, nothing starts by itself
  let env = await make(); let { P, H } = env; at(env, 'four', 4 * 3600000);
  await P.schedulePlay(bell(env), '10:00'); await settle(); P.atTick(); assert.equal(cur(P), 'bell'); await finish(env); P.atTick();
  assert.equal(P.playing, false); assert.equal(line(P), '>one two three four@');
  H.cmd({ name: 'play' }); await settle(); assert.equal(cur(P), 'one'); assert.equal(P.playing, true); assert.ok(get(env, 'four').playAt, 'its time stays'); await env.app.stop();
  // the song it cut into was removed meanwhile: the next one plays, not the timed one that is passed over …
  env = await make(); ({ P, H } = env); await play(env, 'one'); at(env, 'two', 60000); passed(env, 'two'); assert.equal(line(P), '>one two@ three four');
  await P.schedulePlay(bell(env), '10:00'); await until(() => cur(P) === 'bell'); await H.removeAt({ id: P.entryId(get(env, 'one')) }); await finish(env); await settle();
  assert.equal(cur(P), 'three'); assert.equal(P.playing, true); assert.ok(get(env, 'two').playAt); await env.app.stop();
  // (an ordinary queue: no song is skipped for the one removed above the scheduled song)
  env = await make(); ({ P, H } = env); await play(env, 'two'); await P.schedulePlay(bell(env), '10:00'); await until(() => cur(P) === 'bell');
  await H.queueMany({ ids: [P.entryId(get(env, 'one')), P.entryId(get(env, 'two'))], act: 'remove' }); await finish(env); await settle();
  assert.equal(line(P), '>three four'); assert.equal(P.playing, true); await env.app.stop();
  // … and with songs put behind the timed one: silence until its time
  env = await held(); ({ P, H } = env); [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']);
  await P.schedulePlay(bell(env), '10:00'); await until(() => cur(P) === 'bell'); await H.removeAt({ id: P.entryId(get(env, 'one')) }); await finish(env); await settle();
  assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false); await due(env, 'three'); assert.equal(cur(P), 'three'); assert.equal(P.playing, true); await env.app.stop();
});

test('it keeps its place: Loop one, Stop after each song, a stop after this song, or a time before the songs above it — those still play before it', async () => {
  // one plays, two stands above three (its time is after two), four below it
  const make = async () => { const env = await setup(); await play(env, 'one'); env.main.advance(180); at(env, 'three', 1800000); assert.equal(line(env.P), '>one two three@ four'); return env; };
  const ticks = (P) => { for (let i = 0; i < 3; i++) { P.atPlaceWas = []; P.atTick(); } };
  const ways = [['Loop one', (P) => { P.S.loopMode = 'one'; }, (P) => { P.S.loopMode = 'off'; }], ['Stop after each song', (P) => { P.S.stopEach = true; }, (P) => { P.S.stopEach = false; }],
    ['stop after this song', (P, env) => { get(env, 'one').stopAfter = true; }, (P, env) => { delete get(env, 'one').stopAfter; }], ['an earlier time', (P, env) => { get(env, 'three').playAt -= 1740000; }, (P, env) => { get(env, 'three').playAt += 1740000; }]];
  for (const [name, on, off] of ways) {
    const env = await make(); const { P } = env;
    on(P, env); ticks(P); assert.equal(line(P), '>one two three@ four', name);
    off(P, env); ticks(P); assert.equal(line(P), '>one two three@ four', name + ', off again');
    await finish(env); assert.equal(cur(P), 'two', name + ': two plays, no silence'); assert.equal(P.playing, true);
    await finish(env); assert.equal(silentFor(P), 'three'); await env.app.stop();
  }
  // its time comes while one plays: it cuts in, then two, then four — the Timeline says so before
  const env = await make(); const { P } = env; get(env, 'three').playAt -= 1740000; ticks(P);
  assert.deepEqual(P.buildTimeline().items.filter(x => ['song', 'timed'].includes(x.kind) && !x.cont).map(x => short({ name: x.name })), ['one', 'three', 'two', 'four']);
  await due(env, 'three'); await until(() => cur(P) === 'three'); await finish(env); assert.equal(cur(P), 'two'); await finish(env); assert.equal(cur(P), 'four'); await env.app.stop();
});

test('a song that has played, above it, makes no silence — dragged below it, it plays again after it', async () => {
  const env = await setup(); const { P, H } = env, id = (n) => P.entryId(get(env, n));
  await play(env, 'two'); env.main.advance(200); at(env, 'three', 60000); assert.equal(line(P), 'one >two three@ four');
  await H.queueMany({ ids: [id('three')], act: 'top' }); P.atTick(); assert.equal(line(P), 'three@ one >two four');
  H.cmd({ name: 'next' }); await settle(); assert.equal(cur(P), 'four', 'no silence'); assert.equal(P.playing, true); await env.app.stop();
  // the last of the queue: the song that has played, dragged below it by hand, plays again after it
  const e2 = await setup(['one__300s.mp3', 'two__284s.mp3', 'three__480s.mp3']); await play(e2, 'two'); at(e2, 'three', 600000); assert.equal(holds(e2, 'three'), false);
  await drag(e2, 'one', 'three'); assert.equal(line(e2.P), '>two three@ one'); assert.equal(holds(e2, 'three'), true); assert.match(e2.toasts.at(-1), /^“one__300s” plays after “three__480s”/);
  await finish(e2); assert.equal(silentFor(e2.P), 'three'); await due(e2, 'three'); await finish(e2); assert.equal(cur(e2.P), 'one'); await e2.app.stop();
});

const withBell = async (names) => { const env = await setup(names); [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']); env.P.durations.set(env.bell, 20); env.ring = async (after = 'resume') => { await env.P.schedulePlay({ id: 's1', name: 'Bell', songs: [{ path: env.bell }], after }, '10:00'); await until(() => cur(env.P) === 'bell' && env.P.playing); }; return env; };

test('while a schedule plays, the song it cut into is removed: the queue goes on with the next one (it stopped for good)', async () => {
  for (const after of ['resume', 'next']) {
    const env = await withBell(); const { P, H } = env; await play(env, 'two'); await env.ring(after);
    await H.removeAt({ id: P.entryId(get(env, 'two')) }); await finish(env); await until(() => P.playing);
    assert.equal(line(P), 'one >three four', after); assert.equal(P.playing, true); await env.app.stop();
  }
  // the music was not playing: it does not start by itself
  const env = await withBell(); const { P, H } = env; await play(env, 'two'); H.cmd({ name: 'pause' }); await env.ring(); await H.removeAt({ id: P.entryId(get(env, 'two')) }); await finish(env); await wait(60);
  assert.equal(P.playing, false); H.cmd({ name: 'play' }); await until(() => P.playing); assert.equal(cur(P), 'three'); await env.app.stop();
});

test('while a schedule plays in the silence, the song it waits for is removed, moved to the bottom, or its time cancelled: the queue goes on, no song is skipped', async () => {
  for (const how of ['remove', 'bottom', 'cancel']) {
    const env = await withBell(); const { P, H } = env; await play(env, 'one'); at(env, 'two', 600000); await finish(env); assert.equal(silentFor(P), 'two'); await env.ring();
    const id = P.entryId(get(env, 'two'));
    if (how === 'remove') await H.removeAt({ id }); else if (how === 'bottom') await H.queueMany({ ids: [id], act: 'bottom' }); else await H.setAt({ ids: [id], time: '' });
    await finish(env); await until(() => P.playing); assert.equal(line(P), { remove: 'one >three four', bottom: 'one >three four two@', cancel: 'one >two three four' }[how], how); assert.equal(P.playing, true); await env.app.stop();
  }
});

test('set times that come while a schedule plays: right after it they play, one after another, whole — not a moment of another song first; then the interrupted song goes on', async () => {
  const env = await withBell(); const { P } = env, seen = []; await play(env, 'one'); env.main.advance(100); at(env, 'three', 600000); at(env, 'four', 660000); await env.ring();
  const load = env.main.load.bind(env.main); env.main.load = (s, o) => { seen.push(path.basename(s.file).replace(/__.*/, '') + (o && o.startAt ? '+' + Math.round(o.startAt) : '')); return load(s, o); };
  get(env, 'three').playAt = Date.now() - 4000; get(env, 'four').playAt = Date.now() - 2000; P.atTick(); await settle(); assert.equal(cur(P), 'bell', 'the schedule goes first');
  for (let i = 0; i < 4; i++) { await finish(env); await until(() => P.playing); P.atTick(); await settle(); }
  assert.deepEqual(seen, ['three', 'four', 'one+100', 'two']); await env.app.stop();
});

test('the playing song is removed by hand, then a set time comes: it plays there, and the songs that have played do not play again', async () => {
  const env = await setup(); const { P, H } = env; await play(env, 'one'); await finish(env); assert.equal(cur(P), 'two'); at(env, 'four', 600000);
  await H.removeAt({ id: P.entryId(get(env, 'two')) }); assert.equal(P.playing, false); await due(env, 'four'); await until(() => P.playing);
  assert.equal(line(P), 'one >four three'); await finish(env); assert.equal(cur(P), 'three'); await finish(env); assert.equal(P.queueEnded, true); await env.app.stop();
});

// the Pi was off (or updated): the saved list is changed in the file, after the player has stopped and saved for the last time
const offline = async (env, change) => { env.P.saveNow(); const cfg = env.app.cfg, root = env.root; await env.app.stop(); const saved = cfg.get('queueTiming'); assert.equal(saved.length, 1); change(saved[0]); cfg.set({ queueTiming: saved }); cfg.saveNow(); return root; };

test('after the update from a version before 1.6: a saved set time keeps the earlier way; one kept as “held” waits as it did', async () => {
  for (const ah of [undefined, 1]) {
    const env = await setup(); await play(env, 'one'); at(env, 'three', 600000); const root = await offline(env, x => { assert.equal(x.ah, 1); if (!ah) delete x.ah; });
    const e2 = await makeApp({ root, uptime: () => 300 }), P = e2.P; await until(() => P.playing); e2.main.advance(1e6); await settle(); assert.equal(cur(P), 'two'); e2.main.advance(1e6); await settle();
    if (ah) { assert.equal(silentFor(P), 'three'); assert.equal(P.playing, false); } else { assert.equal(cur(P), 'four', 'no silence on an unattended Pi'); assert.equal(P.playing, true); assert.equal((await e2.H.queue()).items.find(x => x.name.startsWith('three')).pass, true); }
    await e2.app.stop();
  }
});

test('a set time that passed while the Pi was off: dropped — with “carry on playing” on, the song plays when the Pi starts, before the old song goes on', async () => {
  for (const on of [false, true]) {
    const env = await setup(); await play(env, 'one'); env.main.advance(50); at(env, 'three', 600000); if (on) env.H.set({ what: 'resumeOnBoot', value: true }); const root = await offline(env, x => { x.at = Date.now() - 1800000; });
    const e2 = await makeApp({ root, uptime: () => 30 }), P = e2.P; if (on) await until(() => P.playing); else await wait(60);
    assert.equal(get(e2, 'three').playAt, undefined); assert.equal(P.playing, on); assert.equal(line(P), on ? 'one >three two four' : '>one two three four');
    if (on) assert.equal(e2.main.loads.some(l => /one__/.test(l.src.file)), false, 'not a moment of the old song'); await e2.app.stop();
  }
});

test('“Play next” in the silence, for another song with a set time: it stands before the one waited for, and the silence goes on for the same song', async () => {
  const env = await setup(); const { P, H } = env; await play(env, 'one'); at(env, 'two', 600000); at(env, 'four', 900000); await finish(env); assert.equal(silentFor(P), 'two');
  await H.nextAt({ id: P.entryId(get(env, 'four')) }); await settle();
  assert.equal(line(P), 'one four@ >two@ three'); assert.equal(silentFor(P), 'two'); assert.equal(P.S.queue[P.S.current], P.gapWall, 'the one it waits for is the current one');
  await due(env, 'two'); await until(() => P.playing); assert.equal(cur(P), 'two'); await env.app.stop();
});

test('a phone connects, and something else ends the fade: the request is answered all the same (it hung for good)', async () => {
  // the fade is only ended: the phone gets the sound, and the player goes on where it was
  const env = await setup(); const { P } = env; await play(env, 'one'); env.main.advance(12); let done = false; P.phoneStart({ mac: 'AA', name: 'Ph' }).then(() => { done = true; }); await wait(100); P.cancelFade();
  await until(() => done, 3000); assert.equal(P.playing, false); assert.equal(env.main.state.loaded, false, 'the sound card is free'); P.phoneEnd('gone'); await until(() => P.playing); assert.equal(cur(P), 'one'); assert.equal(Math.round(env.main.loads.at(-1).startAt), 12); await env.app.stop();
  // a song is started by hand meanwhile: the player keeps the sound, the phone is let go
  const e2 = await setup(); await play(e2, 'one'); done = false; e2.P.phoneStart({ mac: 'AA', name: 'Ph' }).then(() => { done = true; }); await wait(100); await e2.H.playAt({ id: e2.P.entryId(get(e2, 'three')) });
  await until(() => done, 3000); await settle(); assert.equal(e2.P.phone, null); assert.equal(cur(e2.P), 'three'); assert.equal(e2.P.playing, true); await e2.app.stop();
});

test('the same entry given twice in one request is moved once', async () => {
  const env = await setup(); const { P, H } = env, id = P.entryId(get(env, 'one')); await H.queueMany({ ids: [id, id], act: 'bottom' }); assert.equal(line(P), 'two three four one'); await H.queueMove({ ids: [id, id], to: 0 }); assert.equal(line(P), 'one two three four'); await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- the pages
const root = path.join(__dirname, '..'), read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const js = read('audio/web/app.js'), pjs = read('audio/phone/app.js');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to}`); return src.slice(a, b); };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

test('the page: the row above it with the silence, “Fill with songs”, and the countdown', () => {
  const env = { ST: {}, srvNow: () => 1e12, icon: () => '', esc, clamp: (v, a, b) => Math.min(b, Math.max(a, v)), fmtTime: (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, clockFmt: (ms) => 'T' + (ms - 1e12) / 1000 };
  const strip = new Function('env', `with (env) { ${grab(js, 'const musBtn = ', 'async function gapSet(')} ${grab(js, 'function holdStripHtml(t) {', "\nqList.addEventListener('click'")}; return holdStripHtml; }`)(env);
  const t = { id: 7, name: 'A <b>', at: { ms: 1e12 + 300000 }, hold: true, holdSecs: 180, holdFrom: 1e12 + 120000, holdTo: 1e12 + 300000 };
  assert.match(strip(t), /Silence <b>3:00<\/b> · <b>T120<\/b> – <b>T300<\/b>, then “A &lt;b&gt;”/); assert.match(strip(t), /data-wact="fill" data-id="7"/); assert.doesNotMatch(strip(t), /A <b>”/);
  assert.equal(strip({ id: 8, name: 'x', at: { ms: 1 } }), ''); assert.equal(strip({ ...t, at: null }), ''); assert.equal(strip({ ...t, holdSecs: 0 }), '');
  env.ST.wait = { kind: 'hold', nextId: 7, until: 1e12 + 60000, secs: 240 };
  assert.match(strip(t), /class="qwait hold on"/); assert.match(strip(t), /plays in <b class="qw-left">1:00<\/b>/); assert.match(strip(t), /width:75\.0%/); assert.match(strip(t), /data-wact="now"/);
  // music in it: before it — the folder; while it plays — its song
  env.ST.wait = null; assert.match(strip({ ...t, holdMus: 'Soft <x>' }), /class="qwait hold mus" data-gap="7"[^]*“Soft &lt;x&gt;” plays <b>3:00<\/b> · /); assert.match(strip({ ...t, holdIdle: true }), /Silence <b>until T300<\/b>, then/); assert.match(strip(t), /data-wact="mus"/);
  assert.doesNotMatch(strip({ ...t, hold: false }), /data-wact="fill"/, 'nothing stands below it: no “Fill with songs”');
  env.ST.wait = { kind: 'hold', nextId: 7, until: 1e12 + 60000, secs: 240 }; env.ST.gapMus = { name: 'Rain', folder: 'Soft', held: false, who: 7 }; assert.match(strip(t), /class="qwait hold on mus"[^]*“Rain” from “Soft” — “A &lt;b&gt;” plays in <b class="qw-left">1:00/); env.ST.gapMus.held = true; assert.match(strip(t), /“Rain” from “Soft” \(paused\)/);
  assert.match(js, /if \(strips\) html \+= holdStripHtml\(x\);\n    html \+= queueRowHtml/, 'above the row');
  assert.match(js, /'fill'\) q\('atFill', \{ id: \+b\.dataset\.id \}\)/);
  assert.match(js, /addToQueue\(d\.tracks, to, !!dropRow\(e\)\)/); assert.match(js, /t\.hold && \{ label: 'No silence before it/);
});

test('the page: what a silence is filled with — the menu of its row, for one or for all, and without a default folder it is chosen first', async () => {
  const sent = [], calls = []; let menu = null, chosen = '/m/Rain';
  const env = { ST: { fill: { folder: '/m/Soft', name: 'Soft', gaps: true, on: true } }, Q: [], icon: () => '', esc, hasWait: (t) => t.waitAfter > 0, tlSoon: () => {}, showMenu: (e, l) => { menu = l.filter(Boolean); }, q: async (n, p) => { sent.push([n, p]); return { ok: true }; },
    pickFolder: async () => chosen, fillChoose: async () => { calls.push('choose'); env.ST.fill.folder = '/m/New'; return { ok: true }; }, openTiming: (l, k) => calls.push(k), openSettings: (s) => calls.push(s) };
  const f = new Function('env', `with (env) { ${grab(js, 'const musBtn = ', '// a silence row → the entry')}; return { gapMenu, gapAllItem }; }`)(env);
  const t = { id: 7, name: 'A', at: { ms: 1 }, hold: true }, labels = () => menu.filter(x => x !== '-').map(x => x.label), press = async (l) => { const it = menu.find(x => x.label === l); assert.ok(it, l + ' in ' + labels().join(' | ')); await it.action(); };
  env.Q = [t, { id: 8, name: 'B', waitAfter: 60 }];
  f.gapMenu({}, t, 'wall'); assert.deepEqual(labels(), ['The silence before “A”', 'Fill with music from “Soft”', 'Fill from another folder…', 'Fill with the songs below it', 'Leave it silent', 'Fill every silence in the queue', 'Settings…']); assert.equal(menu[2].icon, 'check', 'as Settings say');
  await press('Fill from another folder…'); await press('Leave it silent'); await press('Fill with the songs below it'); await press('Fill every silence in the queue'); await press('Settings…');
  assert.deepEqual(sent, [['gapFill', { id: 7, kind: 'wall', with: '/m/Rain' }], ['gapFill', { id: 7, kind: 'wall', with: '' }], ['atFill', { id: 7 }], ['gapFill', { all: true, with: '*' }]]); assert.deepEqual(calls, ['Playback']);
  // its own folder · a wait · all filled · nothing chosen in the folder chooser
  f.gapMenu({}, { ...t, gapFill: '/m/Rain/' }, 'wall'); assert.ok(labels().includes('Music from “Rain” — another folder…')); f.gapMenu({}, { ...t, gapFill: '' }, 'wall'); assert.ok(!labels().includes('Leave it silent'));
  f.gapMenu({}, env.Q[1], 'wait'); assert.deepEqual(labels(), ['The wait after “B”', 'Fill with music from “Soft”', 'Fill from another folder…', 'Fill every silence in the queue', 'Change the wait…', 'Settings…']); sent.length = 0; chosen = null; await press('Fill from another folder…'); assert.deepEqual(sent, []);
  env.Q[1].waitFill = '*'; assert.equal(f.gapAllItem().label, 'Leave every silence in the queue silent'); env.Q = [{ id: 1, name: 'x' }]; assert.equal(f.gapAllItem().disabled, true);
  env.ST.fill = { folder: '', gaps: false }; calls.length = 0; f.gapMenu({}, t, 'wall'); await press('Fill with music from the default folder…'); assert.deepEqual(calls, ['choose']); assert.deepEqual(sent, [['gapFill', { id: 7, kind: 'wall', with: '*' }]]);
  // Settings › Playback
  const html = read('audio/web/index.html'); assert.match(html, /id="fillGaps"> Play its music in the silence before a song with a set time too/); assert.match(html, /<select id="fillSoft">/); assert.match(js, /fillSend\(\{ gaps: true \}\)/); assert.match(js, /fillSend\(\{ soft: /);
});

test('the page: a drop on the silence row goes above the timed song, also when that is the first row', () => {
  const dropRow = new Function(grab(js, 'function dropRow(e) {', '\nfunction dropIndex') + '; return dropRow;')();
  const el = (cls, prev, next) => ({ classList: { contains: (c) => cls === c }, get previousElementSibling() { return prev && prev(); }, get nextElementSibling() { return next && next(); } });
  const above = el('q'), below = el('q'); const strip = el('qwait', () => above, () => below), first = el('qwait', () => null, () => below);
  const e = (s) => ({ target: { closest: (c) => (c === '.qwait' ? s : null) } });
  assert.deepEqual(dropRow(e(strip)), { row: above, after: true }); assert.deepEqual(dropRow(e(first)), { row: below, after: false }); assert.equal(dropRow(e(null)), null);
});

test('the phone: the row says it, and its menu ends it; the help tells about it', () => {
  // the line under the buttons: silent until when (not "Next: …", the song after that one)
  const nx = { textContent: '' }, say = (st) => { new Function('env', `with (env) { ${grab(pjs, "    const hold = st.wait && st.wait.kind === 'hold'", "\n    $('#cueMini').hidden")} }`)({ st, $: () => nx, hm12: (x) => x + '!' }); return nx.textContent; };
  assert.equal(say({ next: 'Two', wait: { kind: 'hold', hm: '18:04' } }), 'Silence until 18:04! — press Play to start it now'); assert.equal(say({ next: 'Two', wait: { kind: 'secs' } }), 'Next: Two'); assert.equal(say({ next: 'Two', wait: null }), 'Next: Two'); assert.equal(say({}), '');
  assert.equal(say({ next: 'Two', gapMus: { folder: 'Soft' }, wait: { kind: 'hold', hm: '18:04', next: 'Two' } }), 'Music from “Soft” until 18:04! — then Two');
  const gapAct = new Function('env', `with (env) { ${grab(pjs, '  const hasWait = (t)', '  function songActions(')}; return gapActions; }`), acts = (st, t) => gapAct({ st, q: () => {} })(t).map(x => x.label), F = { folder: '/m/Soft', name: 'Soft', gaps: false };
  assert.deepEqual(acts({ fill: F }, { at: { hm: '1' } }), ['Music before it — from “Soft”']); assert.deepEqual(acts({ fill: { ...F, gaps: true } }, { at: { hm: '1' }, waitAfter: 60 }), ['No music before it — silence', 'Music in the wait after it — from “Soft”']); assert.deepEqual(acts({ fill: F }, { at: { hm: '1' }, pass: true }), ['Keep its place — the songs below play after it']); assert.deepEqual(acts({}, {}), []);
  const extra = new Function('env', `with (env) { ${grab(pjs, 'function timingExtra(t) {', '\n  }')}\n}; return timingExtra; }`)({ hm12: (x) => x, hms12: (x) => x, isFolder: () => false, fmt: (s) => s + ' s' });
  assert.equal(extra({ at: { hm: '17:36' }, hold: true, holdSecs: 180 }), 'at 17:36 · silence before it 180 s'); assert.equal(extra({ at: { hm: '17:36' } }), 'at 17:36'); assert.equal(extra({ at: { hm: '17:36' }, hold: true, holdMus: 'Soft', holdSecs: 180 }), 'at 17:36 · music from “Soft” before it 180 s');
  assert.equal(pjs.split("t.hold && { label: 'No silence before it — fill with songs', icon: 'list', run: () => q('atFill', { id: t.id }) }").length - 1, 2, 'a song’s menu and a folder’s');
  assert.match(read('audio/web/index.html'), /Want the songs below it to play until then\?/); assert.match(read('audio/web/index.html'), /Music in the silences \(before a set time, or in a wait\)/); assert.match(read('audio/web/help-words.js'), /\*\*Fill with songs\*\* — the songs below it in the queue play after it/);
});
