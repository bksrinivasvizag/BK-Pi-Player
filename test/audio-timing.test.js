// Song timing on the Pi (ported from the BK Audio Player): play only part of a song (with a fade, Loop one, seeking past the
// end, the Long-songs rule), wait / stop after a song, an entry that plays at a set time, the numbers the pages see, what is
// saved with the queue, and the Play log texts. The rules run in the server (server/audio/timing.js); these tests drive the
// player with the pretend sound engine (time is moved on by the test; fades take real time, so they are kept short).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

async function setup(names = ['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3'], opts) {
  const env = await makeApp(opts);
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  // (the player learns a song's length when it opens it; tell it now, as the Timeline and the part rules need it)
  names.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) env.P.durations.set(env.files[i], +m[1]); });
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.setFadeNow(1);                                     // (the shortest fade: the tests wait for it)
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const id = (env, i) => env.P.entryId(env.P.S.queue[i]);
async function play(env, i = 0) { await env.H.playAt({ id: id(env, i) }); await settle(); }
async function finish(env) { env.main.advance(1e6); await settle(); }
const pad = (n) => String(n).padStart(2, '0');
const hmIn = (ms) => { const d = new Date(Date.now() + ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// ---------------------------------------------------------------------------------------------------- the part that plays
test('the part that plays: its own setting, then the folder option, then the Long songs rule — never for live, scheduled or folder entries', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H } = env, [a, b] = P.S.queue;
  assert.equal(P.cutRule(a), null);
  assert.deepEqual((await H.longCut({ on: true, over: 1, play: 1 })).longCut, { on: true, over: 1, play: 1 });
  assert.deepEqual(P.cutRule(a), { secs: 60, why: 'Settings › Long songs' });
  assert.equal(P.cutRule(b), null, 'a short song is not cut');
  const r = await H.timing({ ids: [id(env, 0)], cut: 90 });
  assert.equal(r.ok, true);
  assert.match(r.msg, /plays only 1:30/);
  assert.deepEqual(P.cutRule(a), { secs: 90, why: 'its own setting' });
  await H.timing({ ids: [id(env, 0)], cut: -1 });
  assert.equal(P.cutRule(a), null, '-1: always the whole song, also against the Long songs rule');
  await H.timing({ ids: [id(env, 0)], cut: 0 });
  assert.equal(a.cut, undefined);
  assert.deepEqual(P.cutRule(a), { secs: 60, why: 'Settings › Long songs' });
  // a folder's song: the folder's option "each song at most N min"
  const song = { ...a, ff: { g: 1, entry: { kind: 'folder', name: 'Bhajans', fo: { cut: 'cut', cutMin: 2 } } } };
  assert.deepEqual(P.cutRule(song), { secs: 120, why: 'the folder “Bhajans”' });
  assert.equal(P.cutRule({ ...song, ff: { g: 1, entry: { kind: 'folder', name: 'X', fo: { cut: 'whole' } } } }), null);
  assert.equal(P.cutRule({ ...a, live: true }), null);
  assert.equal(P.cutRule({ ...a, sched: { run: 1 } }), null);
  assert.equal(P.cutRule({ kind: 'folder', name: 'F', path: 'bkfolder:{}' }), null);
  assert.equal(P.cutPart({ ...a, cut: 300 }), null, 'a part longer than the song: it just plays to its end');
  await H.longCut({ on: false });
  assert.equal(P.cutRule(a), null);
  await env.app.stop();
});

test('timing: a part is at least 5 s, a wait at least 1 s; a wait and a stop exclude each other; what is left out stays', async () => {
  const env = await setup();
  const { P, H } = env, [a] = P.S.queue, ids = [id(env, 0)];
  await H.timing({ ids, cut: 3 });
  assert.equal(a.cut, undefined, 'under 5 s is no part');
  await H.timing({ ids, cut: 20, wait: 8 });
  assert.equal(a.cut, 20); assert.equal(a.waitAfter, 8);
  await H.timing({ ids, stop: true });
  assert.equal(a.stopAfter, true); assert.equal(a.waitAfter, undefined, 'a stop replaces the wait'); assert.equal(a.cut, 20, 'the part stays');
  await H.timing({ ids, wait: 5 });
  assert.equal(a.waitAfter, 5); assert.equal(a.stopAfter, undefined, 'a wait replaces the stop');
  await H.timing({ ids, wait: 7, stop: true });
  assert.equal(a.stopAfter, true); assert.equal(a.waitAfter, undefined, 'both given: the stop wins');
  await H.timing({ ids, stop: false });
  assert.equal(a.stopAfter, undefined);
  await H.timing({ ids, wait: 99999 });
  assert.equal(a.waitAfter, 36000, 'at most 10 hours');
  await H.timing({ ids, wait: 0, cut: 0 });
  assert.equal(a.waitAfter, undefined); assert.equal(a.cut, undefined);
  assert.equal((await H.timing({ ids: [99999], cut: 20 })).ok, false);
  // several at once
  const two = [id(env, 0), id(env, 1)];
  await H.timing({ ids: two, cut: 15 });
  assert.deepEqual(P.S.queue.slice(0, 2).map(t => t.cut), [15, 15]);
  await env.app.stop();
});

test('a song with a part plays only that part: it fades out, the next song plays, the Play log says why', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  await play(env, 0);
  main.advance(3);
  assert.equal(P.cutting, null, 'not yet: the fade starts 1 s before the end of the part');
  main.advance(1.5);
  assert.ok(P.cutting, 'the fade-out has started');
  assert.equal(P.fading, true);
  await wait(1300); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.state().playing, true);
  assert.equal(P.cutting, null);
  assert.ok(env.log.some(l => /^♪ “a__200s” · .* played 0:0[45] of 3:20 — ✂ faded out after 0:05 \(its own setting\)$/.test(l)), env.log.join('\n'));
  await env.app.stop();
});

test('the fade at the end of a part is as long as the fade-out choice (at most a quarter of the part)', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  P.setFadeNow(30);
  await H.timing({ ids: [id(env, 0)], cut: 8 });
  await play(env, 0);
  main.advance(5.9);
  assert.equal(P.cutting, null, 'a quarter of 8 s is 2 s: it starts at 6 s');
  main.advance(0.3);
  assert.ok(P.cutting);
  await env.app.stop();
});

test('Loop one + a part: the part plays again (the song is not opened again)', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.set({ what: 'loop', value: 'one' });
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  await play(env, 0);
  for (let round = 0; round < 2; round++) {
    main.advance(4.5);
    assert.ok(P.cutting, 'round ' + round);
    await wait(1300); await settle();
    assert.equal(cur(P), 'a__200s'); assert.equal(P.state().playing, true);
    assert.ok(main.state.position < 1, 'back at the start of the part');
  }
  assert.equal(main.loads.length, 1);
  await env.app.stop();
});

test('seeking past the end of the part: this time the song plays on; a seek before it changes nothing', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  await play(env, 0);
  main.advance(0.5);
  P.seek(2); main.advance(3);
  assert.ok(P.cutting, 'a seek inside the part: it is still cut');
  await wait(1300); await settle();
  assert.equal(cur(P), 'b__30s');
  await play(env, 0);
  main.advance(0.5);
  P.seek(10); main.advance(10);
  assert.equal(P.cutting, null, 'the part was passed by hand: the song plays on');
  assert.equal(cur(P), 'a__200s');
  await env.app.stop();
});

test('a long song that was resumed: its part counts from where it starts', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  P.playIndex(0, { startAt: 100 }); await settle();
  main.advance(2);
  assert.equal(P.cutting, null);
  assert.ok(Math.abs(P.cutBase - 100.1) < 0.3, 'counted from ~100 s: ' + P.cutBase);
  main.advance(2.2);
  assert.ok(P.cutting, 'about 104 s: 1 s before the part ends');
  await env.app.stop();
});

test('a song that ends by itself before its part: no fade', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 60 });
  assert.equal(P.cutPart(P.S.queue[0]), null);
  await play(env, 0);
  main.advance(29);
  assert.equal(P.cutting, null);
  await finish(env);
  assert.equal(cur(P), 'b__30s');
  await env.app.stop();
});

test('pausing while a part fades out stops the fade — the next song is not started', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  await play(env, 0);
  main.advance(4.5);
  assert.ok(P.cutting);
  P.pause(); await settle();
  assert.equal(P.cutting, null); assert.equal(P.fading, false);
  await wait(1300); await settle();
  assert.equal(cur(P), 'a__200s', 'still the same song, paused');
  assert.equal(P.state().playing, false);
  assert.equal(env.main.want.volume > 0, true, 'the volume is back');
  await env.app.stop();
});

test('the fade button during a part\'s fade stops there (it does not go on to the next song)', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5 });
  await play(env, 0);
  main.advance(4.5);
  assert.ok(P.cutting);
  P.fadeButton();
  assert.equal(P.cutting, null);
  await wait(1300); await settle();
  assert.equal(cur(P), 'a__200s');
  assert.equal(P.state().playing, false, 'faded out and stopped');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- wait / stop after a song
test('wait after a song: silence, then the next song; the pages see the countdown; Play ends it', async () => {
  const env = await setup();
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], wait: 1 });
  await play(env, 0);
  await finish(env);
  assert.equal(cur(P), 'b__30s'); assert.equal(main.state.paused, true, 'the next song waits');
  const st = P.state();
  assert.equal(st.playing, false);
  assert.ok(st.wait && st.wait.secs === 1 && st.wait.forId === id(env, 0) && st.wait.nextId === id(env, 1) && st.wait.next === 'b__30s', JSON.stringify(st.wait));
  assert.ok(st.wait.until > Date.now() && st.wait.until - st.wait.from === 1000);
  assert.ok(env.log.includes('⌛ Wait 0:01 after “a__30s”, then the next') || env.log.some(l => /Wait 0:01 after “a__30s”/.test(l)));
  await wait(1250); await settle();
  assert.equal(P.state().playing, true, 'the wait is over: it plays by itself'); assert.equal(P.state().wait, null);
  // Play during a wait ends it
  await H.timing({ ids: [id(env, 1)], wait: 30 });
  await finish(env);
  assert.equal(cur(P), 'c__30s'); assert.ok(P.state().wait);
  P.togglePlay(); await settle();
  assert.equal(P.state().playing, true); assert.equal(P.state().wait, null);
  await env.app.stop();
});

test('"Play now" (waitNow) ends a running wait; with none running it says so', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.timing({ ids: [id(env, 0)], wait: 30 });
  assert.equal((await H.waitNow()).ok, false);
  await play(env, 0); await finish(env);
  assert.ok(P.state().wait);
  assert.equal((await H.waitNow()).ok, true); await settle();
  assert.equal(P.state().playing, true); assert.equal(P.state().wait, null);
  assert.equal((await H.waitNow()).ok, false);
  await env.app.stop();
});

test('stop after a song: the next one waits for Play; Next / playing another song is not affected', async () => {
  const env = await setup();
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], stop: true });
  await play(env, 0); await finish(env);
  assert.equal(cur(P), 'b__30s'); assert.equal(P.state().playing, false); assert.equal(main.state.paused, true);
  assert.ok(env.toasts.some(m => /Stopped after “a__30s” \(its setting\) — press Play for the next one/.test(m)), env.toasts.join('|'));
  assert.ok(env.log.some(l => l === '■ Stopped after “a__30s” (its setting)'));
  P.togglePlay(); await settle();
  assert.equal(P.state().playing, true);
  await play(env, 0); P.next(false); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.state().playing, true, 'Next goes on at once');
  await env.app.stop();
});

test('a wait / a stop with a part: the part ends the song, then the wait / stop applies', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 5, stop: true });
  await play(env, 0);
  main.advance(4.5);
  await wait(1300); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.state().playing, false, 'stopped after the part');
  await env.app.stop();
});

test('a wait / stop is also kept by the "gap between songs" setting: the wait replaces the gap', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'transition', value: 'gap10' });
  await H.timing({ ids: [id(env, 0)], wait: 2 });
  await play(env, 0); await finish(env);
  assert.equal(P.state().wait.secs, 2, 'its own wait, not the 10 s gap');
  P.waitNow();
  await settle(); await finish(env);
  assert.equal(P.state().wait, null, 'no wait of its own: the usual gap (no wait strip)');
  assert.ok(P.state().gap > 5);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- play at a set time
test('a set time: the entry is passed over until its time; the queue shows its time', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3']);
  const { P, H } = env;
  const hm = hmIn(10 * 60000);
  const r = await H.setAt({ ids: [id(env, 2)], time: hm });
  assert.equal(r.ok, true); assert.match(r.msg, new RegExp(`plays at (tomorrow )?${hm}`));
  const c = P.S.queue.find(t => t.name === 'c__30s');
  assert.ok(c.playAt > Date.now() + 9 * 60000 - 60000 && c.playAt < Date.now() + 11 * 60000);
  const q = (await H.queue()).items.find(i => i.name === 'c__30s');
  assert.equal(q.at.hm, hm); assert.equal(q.at.ms, c.playAt);
  await play(env, 0); await finish(env); await finish(env);
  assert.equal(P.state().playing, false, 'a and b played; c waits for its time');
  assert.ok(env.toasts.includes('End of queue'));
  // cancelling it
  const r2 = await H.setAt({ ids: [id(env, P.S.queue.indexOf(c))], time: '' });
  assert.equal(r2.ok, true); assert.equal(c.playAt, undefined);
  assert.equal((await H.setAt({ ids: [id(env, 0)], time: '25:99' })).ok, false);
  assert.equal((await H.setAt({ ids: [4321], time: hm })).ok, false);
  await env.app.stop();
});

test('playAt keeps both meanings: { id } plays the entry now, { ids, time } sets its time', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: id(env, 1) }); await settle();
  assert.equal(cur(P), 'b__30s'); assert.equal(P.state().playing, true);
  const r = await H.playAt({ ids: [id(env, 2)], time: hmIn(30 * 60000) });
  assert.equal(r.ok, true); assert.ok(P.S.queue[2].playAt);
  await env.app.stop();
});

test('its time has come: the song playing fades out and the entry plays; the queue goes on after it', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env;
  await play(env, 0);
  const d = P.S.queue[3];
  d.playAt = Date.now() + 100000;
  P.atTick();
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'c__30s', 'd__30s'].filter(() => true), 'not due yet');
  d.playAt = Date.now() - 50;
  P.atTick(); await settle();
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'd__30s', 'b__30s', 'c__30s'], 'it stands right after the song playing');
  assert.equal(d.playAt, undefined);
  assert.equal(P.fading, true, 'the song playing fades out first');
  await wait(1300); await settle();
  assert.equal(cur(P), 'd__30s'); assert.equal(P.state().playing, true);
  assert.ok(env.toasts.some(m => /“d__30s” plays now \(its set time\)/.test(m)));
  assert.ok(env.log.some(l => /^⏰ “d__30s” — its set time, /.test(l)));
  await finish(env);
  assert.equal(cur(P), 'b__30s', 'after it the queue goes on after the song it cut');
  await env.app.stop();
});

test('its time has come and nothing plays: it plays at once', async () => {
  const env = await setup();
  const { P } = env;
  const c = P.S.queue[2]; c.playAt = Date.now() - 50;
  P.atTick(); await settle();
  assert.equal(cur(P), 'c__30s'); assert.equal(P.state().playing, true);
  assert.equal(c.playAt, undefined);
  await env.app.stop();
});

test('a schedule playing at that time goes first: the entry plays after it (its time is not lost)', async () => {
  const env = await setup();
  const { P } = env;
  const c = P.S.queue[2]; c.playAt = Date.now() - 50;
  P.schedRun = { id: 1 };
  P.atTick(); await settle();
  assert.ok(c.playAt, 'still waiting');
  assert.equal(P.state().playing, false);
  P.schedRun = null;
  P.atTick(); await settle();
  assert.equal(cur(P), 'c__30s'); assert.equal(c.playAt, undefined);
  await env.app.stop();
});

test('an entry with a set time started by hand: its time is cancelled; one above the song that is started stays where it is', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env;
  P.S.queue[1].playAt = Date.now() + 3600000;
  await play(env, 2);
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'c__30s', 'd__30s'], 'b (waiting for its time) keeps its place');
  assert.equal(P.S.current, 2);
  const b = P.S.queue[1];
  await H.playAt({ id: id(env, 1) }); await settle();
  assert.equal(b.playAt, undefined, 'started by hand: its time is done with');
  assert.ok(env.toasts.some(m => /“b__30s”: plays now — its time is cancelled/.test(m)), env.toasts.join('|'));
  await env.app.stop();
});

test('entries passed over until their set time stand where they play (in time order), and do not flip back and forth; the others are never moved', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P } = env;
  await play(env, 0);
  const d = P.S.queue[3];
  d.playAt = Date.now() + 40000;
  P.atTick();
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'c__30s', 'd__30s'], 'a set time moves nothing');
  d.atPass = true;                                            // “Fill with songs” — during b: it stands after b, before c
  P.atTick();
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'd__30s', 'c__30s']);
  assert.equal(P.atPlace(P.buildTimeline()), false, 'already in place: nothing to do');
  // a change of its time that would put it straight back where it just was: left alone (that would only swap them again)
  d.playAt = Date.now() + 10 * 60000;
  assert.equal(P.atPlace(P.buildTimeline()), false);
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'd__30s', 'c__30s']);
  P.atPlaceWas = [];                                          // (after the 10 s it moves: it plays last now)
  assert.equal(P.atPlace(P.buildTimeline()), true);
  assert.deepEqual(P.S.queue.map(t => t.name), ['a__30s', 'b__30s', 'c__30s', 'd__30s']);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- what the pages see
test('queue items carry their timing, the part that applies, their set time and when they are planned to play', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3']);
  const { P, H } = env;
  await H.longCut({ on: true, over: 1, play: 1 });
  await H.timing({ ids: [id(env, 1)], wait: 20 });
  await H.timing({ ids: [id(env, 2)], stop: true });
  await play(env, 0);
  const items = (await H.queue()).items;
  assert.equal(items[0].cutEff.secs, 60); assert.equal(items[0].cutEff.why, 'Settings › Long songs');
  assert.equal(items[1].waitAfter, 20); assert.equal(items[2].stopAfter, true);
  assert.equal(items[0].cut, undefined);
  assert.equal(items[1].at, null); assert.equal(items[1].kind, undefined); assert.equal(items[1].ffg, 0);
  assert.ok(Math.abs(items[0].end - items[0].start - 60000) < 1500, 'the part: 60 s, not the 200 s of the song');
  assert.ok(Math.abs(items[1].start - items[0].end) < 1500);
  assert.ok(Math.abs(items[1].end - items[1].start - 30000) < 1500);
  assert.ok(Math.abs(items[1].waitFrom - items[1].end) < 1500 && Math.abs(items[1].waitTo - items[1].waitFrom - 20000) < 1500, 'its wait follows it');
  assert.ok(Math.abs(items[2].start - items[1].waitTo) < 1500);
  assert.equal(typeof (await H.queue()).now, 'number');
  const st = P.state();
  assert.equal(typeof st.now, 'number'); assert.equal(st.queueEnded, false);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- settings
test('settings: Long songs, the 12 / 24 hour clock and the fade length are kept and shown', async () => {
  const env = await setup();
  const { P, H } = env;
  assert.deepEqual(P.state().fadeLens, [1, 2, 3, 5, 8, 10, 15, 20, 30]);
  assert.deepEqual((await H.options()).fadeLens.map(x => x.value), ['1', '2', '3', '5', '8', '10', '15', '20', '30']);
  assert.equal(P.state().clock12, false);
  assert.equal((await H.clock12({ on: true })).clock12, true);
  assert.equal(P.state().clock12, true);
  assert.deepEqual(P.state().longCut, { on: false, over: 10, play: 3 });
  await H.longCut({ on: true, over: 12, play: 4 });
  assert.deepEqual(P.state().longCut, { on: true, over: 12, play: 4 });
  await H.longCut({ over: 999999, play: 0 });
  assert.deepEqual(P.state().longCut, { on: true, over: 600, play: 3 }, 'out of range: limited / the default');
  assert.equal((await H.fadeNow({ secs: 4 })).ok, false);
  const f = await H.fadeNow({ secs: 15 });
  assert.equal(f.ok, true); assert.equal(f.fadeNow, 15); assert.equal(P.state().fadeNow, 15); assert.equal(P.state().fadeLen, 3);
  await H.set({ what: 'fadeLen', value: 30 });
  assert.equal(P.state().fadeLen, 30);
  await H.fadeNow({ secs: 30 });
  assert.equal(P.state().fadeNow, 30); assert.equal(P.S.fadeChoice, 0, 'the same as the default: nothing extra is kept');
  const s = await H.settings();
  assert.deepEqual([s.clock12, s.longCut.on, s.fadeNow], [true, true, 30]);
  // kept across a restart
  await H.fadeNow({ secs: 8 }); P.saveNow(); env.app.cfg.saveNow(); await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  assert.equal(env2.P.state().clock12, true); assert.equal(env2.P.state().fadeNow, 8); assert.equal(env2.P.state().fadeLen, 30);
  assert.deepEqual(env2.P.state().longCut, { on: true, over: 600, play: 3 });
  await env2.app.stop();
});

test('every automatic fade is as long as the fade-out choice (the top bar), not the default length', async () => {
  const env = await setup();
  const { P } = env;
  P.setFadeNow(10);
  const seen = []; P.fadeOut = (secs, then) => { seen.push(secs); if (then) then(); };
  await play(env, 0);
  P.S.queue[2].playAt = Date.now() - 50; P.atTick();
  assert.deepEqual(seen, [10], 'a set time');
  await settle();
  P.S.sleep = { mode: 'time', until: Date.now() - 1 }; P.sleepCheck();
  assert.deepEqual(seen, [10, 10], 'the sleep timer');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- saved queue, playlists
test('the queue keeps each song\'s timing across a restart; a set time that is still to come is kept, one that passed is dropped', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env;
  await H.timing({ ids: [id(env, 0)], cut: 90 });
  await H.timing({ ids: [id(env, 1)], wait: 12 });
  await H.timing({ ids: [id(env, 2)], stop: true });
  const future = Date.now() + 3600000;
  P.S.queue[3].playAt = future;
  P.saveNow();
  const saved = env.app.cfg.data.queueTiming;
  assert.deepEqual(saved.map(x => [x.k, x.cut, x.wait, x.stop, x.at]), [[0, 90, undefined, undefined, undefined], [1, undefined, 12, undefined, undefined], [2, undefined, undefined, 1, undefined], [3, undefined, undefined, undefined, future]]);
  assert.equal(saved[0].p, env.files[0]);
  env.app.cfg.saveNow(); await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  const q = env2.P.S.queue;
  assert.deepEqual([q[0].cut, q[1].waitAfter, q[2].stopAfter, q[3].playAt], [90, 12, true, future]);
  assert.equal(q[0].waitAfter, undefined);
  // a time that passed while the player was off
  q[3].playAt = Date.now() - 5 * 60000; env2.P.saveNow(); env2.app.cfg.saveNow(); await env2.app.stop();
  const env3 = await makeApp({ root: env.root });
  const msgs = []; env3.P.on('toast', t => msgs.push(t.msg));
  assert.equal(env3.P.S.queue[3].playAt, undefined);
  assert.equal(env3.P.S.queue[0].cut, 90);
  await wait(1700);
  assert.ok(msgs.some(m => /“d__30s” was set to play at .* that time passed while the player was off/.test(m)), msgs.join('|'));
  await env3.app.stop();
});

test('a playlist keeps each song\'s own timing: saved, added to, loaded, exported and imported (.m3u8 #BKTIMING lines)', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3']);
  const { P, H, app } = env;
  await H.folderAdd({ path: app.musicDir }); await wait(200); await settle();       // (the songs are in the library: its track objects are shared)
  await H.timing({ ids: [id(env, 0)], cut: 90, wait: 12 });
  await H.timing({ ids: [id(env, 1)], stop: true });
  // inside the app (a .json): its `timing` by the song's place
  assert.equal((await H.playlistSave({ name: 'Morning' })).ok, true);
  const jf = path.join(app.dataDir, 'playlists', 'Morning.json');
  const j = JSON.parse(require('fs').readFileSync(jf, 'utf8'));
  assert.deepEqual(j.timing, { 0: { cut: 90, wait: 12 }, 1: { stop: 1 } });
  await H.clearQueue(); P.S.queue = []; P.S.current = -1;
  assert.equal((await H.playlistLoad({ name: 'Morning', replace: true })).ok, true);
  assert.deepEqual(P.S.queue.map(t => [t.cut, t.waitAfter, t.stopAfter]), [[90, 12, undefined], [undefined, undefined, true], [undefined, undefined, undefined]]);
  // adding a queued song to another playlist takes its timing along
  const r = await H.playlistAdd({ name: 'Other', ids: [id(env, 0), id(env, 2)] });
  assert.equal(r.ok, true);
  const o = JSON.parse(require('fs').readFileSync(path.join(app.dataDir, 'playlists', 'Other.json'), 'utf8'));
  assert.deepEqual(o.timing, { 0: { cut: 90, wait: 12 } });
  // as .m3u8 files in a folder
  const folder = path.join(app.musicDir, 'Lists'); require('fs').mkdirSync(folder, { recursive: true });
  assert.equal((await H.playlistFolder({ path: folder })).ok, true);
  await H.playlistSave({ name: 'M3U' });
  const text = require('fs').readFileSync(path.join(folder, 'M3U.m3u8'), 'utf8');
  assert.match(text, /#BKTIMING:cut=90,wait=12,stop=0,pf=0\n[^\n]*a__200s\.mp3/);
  assert.match(text, /#BKTIMING:cut=0,wait=0,stop=1,pf=0\n[^\n]*b__30s\.mp3/);
  assert.doesNotMatch(text, /#BKTIMING[^\n]*\n[^\n]*c__30s/);
  P.S.queue = []; P.S.current = -1;
  await H.playlistLoad({ name: 'M3U', replace: true });
  assert.deepEqual(P.S.queue.map(t => [t.cut, t.waitAfter, t.stopAfter]), [[90, 12, undefined], [undefined, undefined, true], [undefined, undefined, undefined]]);
  const ex = await H.playlistExport({ name: 'M3U' });
  assert.match(ex.text, /#BKTIMING:cut=90,wait=12,stop=0,pf=0/);
  P.S.queue = []; P.S.current = -1;
  await H.playlistImport({ name: 'Imported', text: ex.text });
  assert.deepEqual(P.S.queue.map(t => [t.cut, t.waitAfter, t.stopAfter]), [[90, 12, undefined], [undefined, undefined, true], [undefined, undefined, undefined]]);
  // the queue as a playlist file (queueExport)
  assert.match((await H.queueExport()).text, /#BKTIMING:cut=90,wait=12,stop=0,pf=0/);
  // the library's own tracks were not changed by the timing of a queue entry
  assert.equal(app.library.track(env.files[0]).cut, undefined);
  await env.app.stop();
});

test('a damaged or odd #BKTIMING line is ignored safely', async () => {
  const env = await setup();
  const { P, H } = env;
  const text = `#EXTM3U\n#BKTIMING:cut=2,wait=999999,stop=0,pf=0\n${env.files[0]}\n#BKTIMING:nonsense\n${env.files[1]}\n${env.files[2]}\n`;
  P.S.queue = []; P.S.current = -1;
  await H.playlistImport({ name: 'Odd', text });
  assert.equal(P.S.queue.length, 3);
  assert.equal(P.S.queue[0].cut, undefined, 'under 5 s: no part');
  assert.equal(P.S.queue[0].waitAfter, undefined, 'over 10 hours: none');
  assert.equal(P.S.queue[1].cut, undefined);
  await env.app.stop();
});

test('replacing a queue entry (a moved file, a saved YouTube song) keeps its timing, its id and its place in the round', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, H } = env;
  await H.timing({ ids: [id(env, 0)], cut: 20, wait: 5 });
  P.S.queue[1].playAt = Date.now() + 3600000;
  const old = P.S.queue[0], oldId = id(env, 0);
  P.shuffleDone.add(old);
  const to = path.join(env.app.musicDir, 'S', 'moved__30s.mp3'); require('fs').writeFileSync(to, 'x');
  P.fileMoved(env.files[0], to, path.join(env.app.musicDir, 'S'), true);
  const now = P.S.queue[0];
  assert.notEqual(now, old); assert.equal(now.path, to);
  assert.deepEqual([now.cut, now.waitAfter], [20, 5]);
  assert.equal(P.entryId(now), oldId);
  assert.equal(P.shuffleDone.has(now), true); assert.equal(P.shuffleDone.has(old), false);
  // a YouTube song saved as a file
  const yt = { path: 'https://www.youtube.com/watch?v=abcdefghijk', name: 'Y', yt: 'abcdefghijk', ext: 'YT' };
  P.S.queue.push({ ...yt, stopAfter: true, cut: -1 });
  P.replaceYt('abcdefghijk', { path: to.replace('moved', 'yt'), name: 'Y' });
  const y = P.S.queue[2];
  assert.equal(y.stopAfter, true); assert.equal(y.cut, -1); assert.equal(y.yt, undefined);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- the Play log
test('the Play log: what played, for how long, and why it ended — in 12 or 24 hour times', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, H, main } = env;
  await play(env, 0);
  main.advance(12); P.stop();
  assert.ok(env.log.some(l => /^♪ “a__30s” · \d\d:\d\d:\d\d–\d\d:\d\d:\d\d · played 0:12 of 0:30 — stopped at 0:12$/.test(l)), env.log.join('\n'));
  await play(env, 0); await settle();
  await play(env, 1);
  assert.ok(env.log.some(l => /^⤼ “a__30s” — not played \(another song was started\)$/.test(l)), env.log.join('\n'));
  await finish(env);
  assert.ok(env.log.some(l => /^♪ “b__30s” · .* played 0:30 of 0:30 — played to the end$/.test(l)), env.log.join('\n'));
  assert.ok(env.log.includes('■ End of the queue'));
  assert.equal(P.state().queueEnded, true);
  await H.clock12({ on: true });
  await play(env, 0); env.main.advance(3); P.stop();
  assert.ok(env.log.some(l => /^♪ “a__30s” · \d{1,2}:\d\d:\d\d [AP]M–\d{1,2}:\d\d:\d\d [AP]M · played 0:03/.test(l)), env.log.join('\n'));
  await env.app.stop();
});

test('with no Play log (a plain player) nothing is written and nothing fails', async () => {
  const env = await setup();
  env.P.playLog = null;
  await play(env, 0); env.main.advance(5); env.P.stop();
  assert.doesNotThrow(() => env.P.plog('x'));
  await env.app.stop();
});

test('Play after the queue has played to its end starts it again from the top', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P } = env;
  await play(env, 0); await finish(env); await finish(env);
  assert.equal(P.queueEnded, true); assert.equal(P.state().queueEnded, true);
  P.togglePlay(); await settle();
  assert.equal(cur(P), 'a__30s'); assert.equal(P.state().playing, true); assert.equal(P.queueEnded, false);
  await env.app.stop();
});
