// The queue is changed by hand — or a schedule, a phone, a set time comes — at a moment when no song simply plays: in a wait
// between two songs, while the music fades out for a set time or a schedule, while scheduled songs play, while a song is
// still opening. No song is passed over, none is cut off, and the music does not stand still
// (server/audio/player.js: gapNow, gapSync, queueAt, schedBetween, schedSongOver · timing.js: atCheck, atWaitGone).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

async function setup(n = 4, opts) {
  const env = await makeApp(opts), names = ['a', 'b', 'c', 'd', 'e', 'f'];
  env.files = {}; makeSongs(path.join(env.app.musicDir, 'S'), names.map(x => `${x}__100s.mp3`)).forEach((f, i) => { env.files[names[i]] = f; env.P.durations.set(f, 100); });
  [env.bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']);
  env.soft = path.join(env.app.musicDir, 'Soft'); makeSongs(env.soft, ['n__3000s.mp3']); env.dir = path.join(env.app.musicDir, 'Fold'); makeSongs(env.dir, ['g__40s.mp3']);
  if (n) await env.H.add({ paths: names.slice(0, n).map(x => env.files[x]) });
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.fadeNow = () => 0.3; env.P.schedFade = 0.3; env.P.gapMus.min = 1;
  return env;
}
const short = (t) => (t ? t.name.replace(/__.*/, '') : '');
const line = (P) => P.S.queue.map((t, i) => (i === P.S.current ? '>' : '') + short(t) + (t.playAt ? '@' : '')).join(' ');
const get = (env, name) => env.P.S.queue.find(t => short(t) === name), id = (env, name) => env.P.entryId(get(env, name));
const cur = (P) => short(P.S.queue[P.S.current]);
const until = async (ok, ms = 3000) => { const t = Date.now() + ms; while (!ok() && Date.now() < t) await wait(5); await settle(); return ok(); };
const play = async (env, name) => { await env.H.playAt({ id: id(env, name) }); await until(() => env.P.playing && cur(env.P) === name); };
const waits = (P) => P.gapUntil > Date.now() && !P.gapWall, silent = (P) => (P.gapUntil > Date.now() && P.gapWall ? short(P.gapWall) : '');
const at = (env, name, ms, end = false) => { const t = get(env, name); t.playAt = Date.now() + ms; if (end) t.endAt = t.playAt + 100000; env.P.queueChanged(); env.P.atTick(); return t; };
const shift = (env, ms) => { for (const t of env.P.S.queue) if (t.playAt) { t.playAt -= ms; if (t.endAt) t.endAt -= ms; } };
const due = (env, name) => { shift(env, get(env, name).playAt - Date.now() + 20); env.P.atTick(); };          // (its time comes — the others' too, if set for before it)
const ring = (env, after = 'resume', more = {}) => env.P.schedulePlay({ id: 's1', name: 'Bell', songs: [{ path: env.bell }], after, ...more }, '10:00');
const rings = async (env, after) => { ring(env, after); assert.ok(await until(() => cur(env.P) === 'bell' && env.P.playing), 'the bell plays'); };
const end = async (env) => { env.main.advance(1e6); await settle(); };
const first = (env) => Math.min(...env.P.S.queue.filter(t => t.playAt).map(t => t.playAt));
// what plays from now on, one song after another, to the end of the queue (waits and silences are over at once)
async function plays(env) {
  const { P } = env, out = [];
  for (let i = 0; i < 14; i++) {
    const ok = await until(() => (P.playing && !P.fading) || (P.gapUntil > Date.now()) || P.queueEnded, 1500);
    if (ok && P.queueEnded && isFinite(first(env))) { shift(env, first(env) - Date.now() + 20); P.atTick(); await until(() => P.playing && !P.fading); }      // (one with a set time is still to come)
    else if (!ok || P.queueEnded) break;
    if (silent(P)) { const e = P.gapWall; shift(env, e.playAt - Date.now() + 20); P.atTick(); await until(() => P.playing && P.S.queue[P.S.current] === e); continue; }
    if (P.gapUntil > Date.now()) { if (P.gapAfter && P.gapAfter.waitNext) { shift(env, first(env) - Date.now() + 20); P.atTick(); } else P.endGap(); await until(() => P.playing || P.gapUntil > Date.now()); continue; }
    out.push(cur(P)); await end(env);
  }
  return out.join(' ');
}
const KINDS = { 'wait after a song': (env) => env.P.setTiming([get(env, 'a')], { wait: 60 }), 'pause between songs': (env) => { env.P.S.transition = 'gap10'; },
  'wait with music': (env) => { env.H.fillFolder({ on: false, folder: env.soft, gaps: false }); env.P.setTiming([get(env, 'a')], { wait: 60 }); get(env, 'a').waitFill = '*'; } };
async function inWait(kind = 'wait after a song', opts) {
  const env = await setup(4, opts); await play(env, 'a'); KINDS[kind](env); await end(env);
  assert.ok(await until(() => waits(env.P)), kind); assert.equal(line(env.P), 'a >b c d');
  return env;
}

for (const kind of Object.keys(KINDS)) {
  test(`${kind}: the queue is changed in it — what stands next when it is over plays, no song is passed over`, async () => {
    const cases = {
      'the next song goes to the bottom': [(e) => e.H.queueMany({ ids: [id(e, 'b')], act: 'bottom' }), 'a >c d b', 'c d b'],
      'the next song is removed': [(e) => e.H.removeAt({ id: id(e, 'b') }), 'a >c d', 'c d'],
      'the next two are removed': [(e) => e.H.queueMany({ ids: [id(e, 'b'), id(e, 'c')], act: 'remove' }), 'a >d', 'd'],
      'removed, and Undo': [async (e) => { await e.H.removeAt({ id: id(e, 'b') }); e.P.undo(); }, 'a >b c d', 'b c d'],
      'another one is dragged above it': [(e) => e.H.queueMove({ ids: [id(e, 'd')], to: 1 }), 'a >d b c', 'd b c'],
      'a new one is dropped above it': [(e) => e.H.add({ paths: [e.files.e], at: 1, onRow: true }), 'a >e b c d', 'e b c d'],
      'Play next': [(e) => e.H.nextAt({ id: id(e, 'd') }), 'a >d b c', 'd b c'],
      'the song that ended is to play again': [(e) => e.H.nextAt({ id: id(e, 'a') }), '>a b c d', 'a b c d'],
    };
    for (const [what, [change, now, then]] of Object.entries(cases)) {
      const env = await inWait(kind), { P } = env, over = P.gapUntil, len = P.gapLen, mus = P.gapMus.who;
      await change(env); await settle();
      assert.equal(line(P), now, what); assert.ok(waits(P), `${what}: the wait goes on`);
      assert.ok(Math.abs(P.gapUntil - over) < 100 && P.gapLen === len, `${what}: …as long as before`);
      if (kind === 'wait with music') assert.equal(P.gapMus.who, mus, `${what}: …and so does its music`);
      if (what.startsWith('the song that')) { P.S.transition = 'none'; delete get(env, 'a').waitAfter; }
      assert.equal(await plays(env), then, what); await env.app.stop();
    }
  });
}

test('a wait between songs: a folder that stands next, the last song removed, “Play now” of a library song', async () => {
  const env = await setup(3); await env.H.queueFolder({ path: env.dir, as: 'folder', at: 1 }); await play(env, 'a'); KINDS['wait after a song'](env); await end(env); await until(() => waits(env.P));
  assert.equal(line(env.P), 'a >Fold b c'); await env.H.queueMove({ ids: [id(env, 'c')], to: 1 }); assert.equal(line(env.P), 'a >c Fold b');
  await env.H.queueMany({ ids: [id(env, 'c')], act: 'bottom' }); assert.equal(line(env.P), 'a >Fold b c'); assert.equal(await plays(env), 'g b c'); await env.app.stop();
  // nothing is left: the queue has ended
  const e2 = await setup(2); await play(e2, 'a'); KINDS['wait after a song'](e2); await end(e2); await until(() => waits(e2.P)); await e2.H.removeAt({ id: id(e2, 'b') }); await settle();
  assert.equal(e2.P.gapUntil, 0); assert.equal(e2.P.queueEnded, true); assert.ok(e2.toasts.includes('End of queue')); await e2.app.stop();
  // a new song started by hand: the one that waited follows it
  const e3 = await inWait(); e3.P.queueAndPlay([e3.P.trackOf ? e3.P.trackOf(e3.files.e) : { ...get(e3, 'c'), path: e3.files.e, name: 'e__100s' }], e3.P.S.current + 1); await until(() => e3.P.playing); assert.equal(line(e3.P), 'a >e b c d'); assert.equal(await plays(e3), 'e b c d'); await e3.app.stop();
});

test('a wait between songs: “Play now” plays what stands next now; a schedule comes after a change; the wait goes on after a restart, and can be changed then', async () => {
  const env = await inWait(); await env.H.queueMany({ ids: [id(env, 'b')], act: 'bottom' }); assert.equal(env.P.waitNow(), true); assert.equal(await plays(env), 'c d b'); await env.app.stop();
  const e2 = await inWait(); await e2.H.queueMany({ ids: [id(e2, 'b')], act: 'bottom' }); await rings(e2); assert.equal(line(e2.P), 'a >bell c d b'); assert.equal(await plays(e2), 'bell c d b'); await e2.app.stop();
  const e3 = await inWait(); e3.P.saveNow(); await e3.app.stop();
  const e4 = await makeApp({ root: e3.root, uptime: () => 999 }); e4.P.fadeNow = () => 0.3; assert.equal(line(e4.P), 'a >b c d'); assert.ok(waits(e4.P), 'the wait goes on');
  await e4.H.queueMove({ ids: [id(e4, 'd')], to: 1 }); assert.equal(line(e4.P), 'a >d b c'); assert.ok(waits(e4.P)); assert.equal(await plays(e4), 'd b c'); await e4.app.stop();
});

test('a wait between songs, a phone plays through the Pi meanwhile: what stands next when it is done plays', async () => {
  for (const [what, change, then] of [['nothing changed', () => {}, 'b c d'], ['the next song removed', (e) => e.H.removeAt({ id: id(e, 'b') }), 'c d'], ['another dragged above it', (e) => e.H.queueMove({ ids: [id(e, 'd')], to: 1 }), 'd b c'], ['Play next', (e) => e.H.nextAt({ id: id(e, 'd') }), 'd b c']]) {
    const env = await inWait(), { P } = env; await P.phoneStart({ mac: 'AA', name: 'Ph' }); assert.equal(P.gapUntil, 0); await change(env); await settle();
    assert.equal(P.playing, false, what); P.phoneEnd('gone'); assert.equal(await plays(env), then, what); await env.app.stop();
  }
  // with Shuffle the song that was ready stays the next one
  for (let i = 0; i < 3; i++) { const e = await inWait(); e.P.S.shuffle = true; await e.P.phoneStart({ mac: 'AA', name: 'Ph' }); e.P.phoneEnd('gone'); await until(() => e.P.playing); assert.equal(cur(e.P), 'b'); await e.app.stop(); }
  // Stop meanwhile: the music does not come back · it came in the silence before a set time: a song put above that one plays first
  const env = await inWait(); await env.P.phoneStart({ mac: 'AA', name: 'Ph' }); env.H.cmd({ name: 'stop' }); env.P.phoneEnd('gone'); await wait(50); assert.equal(env.P.playing, false); assert.equal(env.P.gapUntil, 0); await env.app.stop();
  const e2 = await setup(); await play(e2, 'a'); at(e2, 'b', 600000); await end(e2); assert.equal(silent(e2.P), 'b'); await e2.P.phoneStart({ mac: 'AA', name: 'Ph' }); await e2.H.queueMove({ ids: [id(e2, 'd')], to: 1 }); e2.P.phoneEnd('gone'); assert.equal(await plays(e2), 'd b c'); await e2.app.stop();
});

test('“wait until the next set time”: the time of the song itself, or of the one that is ready, is not what it waits for', async () => {
  const go = async (name, ms) => { const env = await setup(); await play(env, 'a'); at(env, 'd', 600000); env.P.setTiming([get(env, 'a')], { waitNext: true }); await end(env); assert.ok(waits(env.P)); if (name) at(env, name, ms); const r = await plays(env); await env.app.stop(); return r; };
  assert.equal(await go(), 'd b c'); assert.equal(await go('b', 900000), 'd b c');
  assert.equal(await go('b', 300000), 'b c d', 'the one that is ready gets an earlier time: it plays at that time, the other one at its own');
  assert.equal(await go('a', 300000), 'a d b c', 'the song that ended gets an earlier time: it plays, and its wait is kept again');
});

test('Play next for a YouTube link, and for the song that is being pre-listened: before the one that waits', async () => {
  const env = await inWait(), { P } = env; P.rememberYt({ id: 'abcdefghijk', title: 'Y', d: 100 });
  P.ytAddRows([{ mode: 'stream', items: [{ id: 'abcdefghijk', title: 'Y', d: 100 }] }], 'next'); assert.equal(P.S.queue[1].yt, 'abcdefghijk'); assert.equal(P.S.current, 1); assert.ok(waits(P)); assert.equal(short(P.S.queue[2]), 'b'); await env.app.stop();
  const e2 = await inWait(); e2.P.cueTrack = { ...get(e2, 'c'), path: e2.files.e, name: 'e__100s' }; e2.P.cueToMain(); await until(() => e2.P.playing); assert.equal(line(e2.P), 'a >e b c d'); assert.equal(await plays(e2), 'e b c d'); await e2.app.stop();
});

// ---- the music fades out for a set time ----
async function inFade(name = 'd', opts = {}) {
  const env = await setup(4); await play(env, 'a'); at(env, name, 600000); if (opts.also) at(env, opts.also, 600000); due(env, name); assert.equal(env.P.fading, true); await wait(60); return env;
}
test('the fade-out before a set time: songs put behind the playing one follow the timed song, wherever that one was moved to', async () => {
  for (const [what, change, then] of [['Play next', (e) => e.H.nextAt({ id: id(e, 'c') }), 'd c b'], ['dropped', (e) => e.H.add({ paths: [e.files.e], at: 1, onRow: true }), 'd e b c'], ['the timed one to the bottom', (e) => e.H.queueMany({ ids: [id(e, 'd')], act: 'bottom' }), 'd b c']]) {
    const env = await inFade(); await change(env); await until(() => env.P.playing && cur(env.P) === 'd'); assert.equal(await plays(env), then, what); await env.app.stop();
  }
  // two of the same time: the first is removed, the second starts
  const env = await inFade('b', { also: 'c' }); await env.H.removeAt({ id: id(env, cur(env.P) === 'a' ? short(env.P.S.queue[1]) : 'b') }); await until(() => env.P.playing && cur(env.P) !== 'a'); assert.equal(await plays(env), 'c d'); await env.app.stop();
});

test('the fade-out before a set time: a later time given then — the music plays on, and it plays once, at its new time', async () => {
  const env = await inFade(), { P, main } = env, d = new Date(Date.now() + 3600000);
  const r = await env.H.setAt({ ids: [id(env, 'd')], time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }); assert.equal(r.ok, true);
  await wait(500); assert.equal(cur(P), 'a'); assert.equal(P.playing, true); assert.equal(P.fading, false); assert.equal(P.fadeMul, 1); assert.equal(main.state.paused, false);
  assert.equal(line(P), '>a d@ b c'); assert.equal(await plays(env), 'a d b c'); await env.app.stop();
});

test('the fade-out before a set time: a song started by hand, or a schedule — the set time is not lost', async () => {
  const env = await inFade(); await env.H.playAt({ id: id(env, 'c') }); await until(() => cur(env.P) === 'c' && env.P.playing); assert.ok(get(env, 'd').playAt, 'it has its time again');
  env.P.atTick(); await until(() => cur(env.P) === 'd' && env.P.playing); assert.equal(get(env, 'd').playAt, undefined); assert.equal(await plays(env), 'd'); await env.app.stop();
  // the timed song itself started by hand: no second time
  const e2 = await inFade(); await e2.H.playAt({ id: id(e2, 'd') }); await until(() => cur(e2.P) === 'd' && e2.P.playing); assert.equal(get(e2, 'd').playAt, undefined); await e2.app.stop();
  for (const [after, then] of [['resume', 'bell d a b c'], ['next', 'bell d b c']]) { const e3 = await inFade(); await rings(e3, after); assert.equal(await plays(e3), then, after); await e3.app.stop(); }
});

test('“ends at”, and it is too late: above the playing song it plays next', async () => {
  const late = async (env, name) => { const t = at(env, name, 900000, true); t.playAt = Date.now() - 400000; t.endAt = t.playAt + 100000; env.P.atTick(); await settle(); };
  const env = await setup(); await play(env, 'b'); await late(env, 'a'); assert.equal(line(env.P), '>b a c d'); assert.match(env.toasts.at(-1), /^“a__100s” did not start: .* — it plays next$/); assert.equal(await plays(env), 'b a c d'); await env.app.stop();
  // below it: in its turn · in a wait: before the one that is ready · in the silence before another set time: now · during a schedule: after the song that comes back
  const e2 = await setup(); await play(e2, 'b'); await late(e2, 'd'); assert.equal(line(e2.P), 'a >b c d'); assert.match(e2.toasts.at(-1), /in its turn$/); await e2.app.stop();
  const e3 = await setup(); await play(e3, 'b'); e3.P.setTiming([get(e3, 'b')], { wait: 60 }); await end(e3); await until(() => waits(e3.P)); await late(e3, 'a'); assert.equal(line(e3.P), 'b >a c d'); assert.equal(await plays(e3), 'a c d'); await e3.app.stop();
  const e4 = await setup(); await play(e4, 'b'); at(e4, 'c', 600000); await end(e4); assert.equal(silent(e4.P), 'c'); await late(e4, 'a'); assert.equal(await plays(e4), 'a c d'); await e4.app.stop();
  const e5 = await setup(); await play(e5, 'b'); await rings(e5); await late(e5, 'a'); assert.equal(await plays(e5), 'bell b a c d'); await e5.app.stop();
});

// ---- scheduled songs ----
test('“Play next” while scheduled songs play: that song is next also when they came in a wait or a silence — and after Stop', async () => {
  const env = await inWait(); await rings(env); await env.H.nextAt({ id: id(env, 'd') }); assert.equal(line(env.P), 'a >bell d b c');
  const tl = env.P.buildTimeline().items.filter(x => x.track && x.at > Date.now()).map(x => short(x.track)); assert.deepEqual(tl.slice(0, 3), ['d', 'b', 'c'], 'the Timeline says so too');
  assert.equal(await plays(env), 'bell d b c'); await env.app.stop();
  const e2 = await inWait(); await rings(e2); await e2.H.nextAt({ id: id(e2, 'd') }); e2.H.cmd({ name: 'stop' }); await settle(); assert.equal(line(e2.P), 'a >d b c'); assert.equal(e2.P.playing, false); e2.H.cmd({ name: 'play' }); assert.equal(await plays(e2), 'd b c'); await e2.app.stop();
  const e3 = await setup(); await play(e3, 'a'); at(e3, 'b', 600000); await end(e3); assert.equal(silent(e3.P), 'b'); await rings(e3); await e3.H.nextAt({ id: id(e3, 'd') }); assert.equal(await plays(e3), 'bell d b c'); await e3.app.stop();
  // they cut into a song: that song goes on first · it was dragged down meanwhile: the songs above it play, then the rest of it
  const e4 = await setup(); await play(e4, 'b'); e4.main.advance(40); await rings(e4); await e4.H.nextAt({ id: id(e4, 'd') }); assert.equal(await plays(e4), 'bell b d c'); await e4.app.stop();
  const e5 = await setup(); await play(e5, 'a'); e5.main.advance(40); await rings(e5); await e5.H.queueMany({ ids: [id(e5, 'a')], act: 'bottom' }); await end(e5); await until(() => e5.P.playing); assert.equal(line(e5.P), '>b c d a');
  for (const x of ['c', 'd', 'a']) { await end(e5); await until(() => e5.P.playing && cur(e5.P) === x); } assert.ok(e5.main.state.position >= 39 && e5.main.state.position < 60, String(e5.main.state.position)); await e5.app.stop();
  // dropped right above them, or among them: after them
  const e6 = await inWait(); await rings(e6); await e6.H.add({ paths: [e6.files.e], at: 1, onRow: true }); assert.equal(await plays(e6), 'bell e b c d'); await e6.app.stop();
});

test('the song ends while it fades out for a schedule: it has finished — what was to stop after it stops', async () => {
  const go = async (set) => { const env = await setup(); await play(env, 'a'); set(env); ring(env); assert.ok(await until(() => env.P.fading)); env.main.advance(1e6); assert.ok(await until(() => cur(env.P) === 'bell' && env.P.playing)); return env; };
  const env = await go(() => {}); assert.equal(await plays(env), 'bell b c d'); await env.app.stop();
  for (const set of [(e) => { e.P.S.stopEach = true; }, (e) => { get(e, 'a').stopAfter = true; }, (e) => { e.P.S.sleep = { mode: 'end' }; }]) {
    const e = await go(set); await end(e); await wait(50); assert.equal(e.P.playing, false, String(set)); assert.equal(line(e.P), 'a >b c d', 'the next one stands ready'); assert.ok(!e.P.S.sleep); e.P.S.stopEach = false; e.H.cmd({ name: 'play' }); assert.equal(await plays(e), 'b c d'); await e.app.stop();
  }
  // Loop one: the same song again, from its start
  const e2 = await go((e) => { e.main.advance(30); e.P.S.loopMode = 'one'; }); await end(e2); await until(() => e2.P.playing); assert.equal(cur(e2.P), 'a'); assert.ok(e2.main.state.position < 5); await e2.app.stop();
});

test('a song that is still opening when a schedule or a set time comes has not played: it follows — also with “then the next song”', async () => {
  const slow = async () => { const env = await setup(); await play(env, 'a'); const load = env.main.load.bind(env.main); env.main.load = async (...a) => { if (/[\\/]b__/.test(a[0].file || '')) await wait(150); return load(...a); }; env.main.advance(1e6); await until(() => env.P.loading && cur(env.P) === 'b'); return env; };
  const env = await slow(); await rings(env, 'next'); assert.equal(await plays(env), 'bell b c d'); await env.app.stop();
  const e2 = await slow(); at(e2, 'd', 600000); due(e2, 'd'); await until(() => e2.P.playing && cur(e2.P) === 'd'); assert.equal(await plays(e2), 'd b c'); await e2.app.stop();
});

test('a folder that is removed while its songs are being picked, or a set time that comes then: the queue goes on', async () => {
  const slow = async () => { const env = await setup(3); await env.H.queueFolder({ path: env.dir, as: 'folder', at: 1 }); await play(env, 'a'); const pick = env.P.pickFolder.bind(env.P); env.P.pickFolder = async (...a) => { const r = await pick(...a); await wait(150); return r; }; env.main.advance(1e6); await until(() => !!env.P.folderOpen); return env; };
  const env = await slow(); await env.H.removeAt({ id: id(env, 'Fold') }); assert.equal(await plays(env), 'b c'); await env.app.stop();
  const e4 = await slow(); await e4.H.nextAt({ id: id(e4, 'c') }); assert.equal(await plays(e4), 'g c b', 'Play next: after the folder'); await e4.app.stop();
  const e5 = await slow(); await e5.H.queueMove({ ids: [id(e5, 'c')], to: 1 }); assert.equal(await plays(e5), 'g c b'); await e5.app.stop();
  const e2 = await slow(); at(e2, 'c', 600000); due(e2, 'c'); await until(() => e2.P.playing && cur(e2.P) === 'c'); assert.equal(await plays(e2), 'c g b'); await e2.app.stop();
  const e3 = await slow(); await rings(e3, 'next'); assert.equal(await plays(e3), 'bell g b c'); await e3.app.stop();
});

test('cancelling a set time says whether that song still has its turn', async () => {
  const env = await setup(), { P, H } = env, off = async (...n) => (await H.setAt({ ids: n.map(x => id(env, x)), time: '' })).msg; await play(env, 'b'); for (const n of ['a', 'c', 'd']) at(env, n, 600000);
  assert.equal(await off('a'), 'The set time is cancelled — it stands above the playing song: drag it down, or choose Play next, if it is to play'); assert.equal(await off('c'), 'The set time is cancelled — it plays in its turn');
  at(env, 'c', 600000); assert.equal(await off('c', 'd'), 'The set times are cancelled — they play in their turn'); at(env, 'a', 600000); at(env, 'c', 600000); assert.match(await off('a', 'c'), /^The set times are cancelled — those above the playing song have had their turn: /);
  P.S.loopMode = 'all'; at(env, 'a', 600000); assert.equal(await off('a'), 'The set time is cancelled — it plays in its turn'); await env.app.stop();
});
