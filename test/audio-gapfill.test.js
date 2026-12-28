// Music in the silences (server/audio/gap-fill.js): songs of a folder play where the queue is silent — before the set time of
// the next song, or in a wait after a song — start softly, and have faded out when the silence is over.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');
const { parseM3U, m3uText } = require('../server/audio/playlists');

const short = (t) => t.name.replace(/__.*/, '');
const line = (P) => P.S.queue.map((t, i) => (i === P.S.current ? '>' : '') + short(t) + (t.playAt ? '@' : '')).join(' ');
const get = (env, name) => env.P.S.queue.find(t => short(t) === name);
const id = (env, name) => env.P.entryId(get(env, name));
const cur = (P) => (P.S.queue[P.S.current] ? short(P.S.queue[P.S.current]) : '');
const until = async (ok, ms = 3000) => { const t = Date.now() + ms; while (!ok() && Date.now() < t) await wait(5); await settle(); return !!ok(); };
const silentFor = (P) => (P.gapUntil > Date.now() && P.gapWall ? short(P.gapWall) : '');
// the music in the silence: its song | ''
const mus = (env) => { const g = env.P.gapMus; return g.on() && g.eng && g.eng.state.loaded ? short(g.t) : ''; };
const plays = (env, not = null) => until(() => mus(env) && mus(env) !== not && !env.P.gapMus.busy());

// the queue one two three four, a folder “Soft” (s1 … s4, 100 s) — on: it is the default folder · min: the shortest silence
// that is filled (15 s in the player; here seconds count)
async function setup({ names = ['one__300s.mp3', 'two__284s.mp3', 'three__480s.mp3', 'four__200s.mp3'], on = true, min = 0.3, app = {}, soft = ['s1__100s.mp3', 's2__100s.mp3', 's3__100s.mp3', 's4__100s.mp3'], x = {} } = {}) {
  const env = await makeApp(app), { P } = env;
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  names.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) P.durations.set(env.files[i], +m[1]); });
  env.dir = path.join(env.app.musicDir, 'Soft'); makeSongs(env.dir, soft);
  env.log = []; P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; P.on('toast', t => env.toasts.push(t.msg));
  P.setFadeNow(1); P.gapMus.min = min;
  // one sound at a time on the card (HDMI): what is loaded while another engine still has a song is a fault
  env.clash = [];
  const watch = (e, other) => { const load = e.load.bind(e); e.load = (...a) => { const o = other(); if (o && o.state.loaded) env.clash.push(`${e.name} opened ${path.basename(String(a[0].file))} while ${o.name} had a song`); return load(...a); }; };
  watch(env.main, () => P.gapMus.eng);
  const make = P.makeEngine; P.makeEngine = (n) => { const e = make(n); if (n === 'gap') watch(e, () => env.main); return e; };
  if (on) { const r = env.H.fillFolder({ on: true, folder: env.dir, order: 'name', ...x }); assert.equal(r.ok, true, JSON.stringify(r)); }
  return env;
}
const play = async (env, name) => { await env.H.playAt({ id: id(env, name) }); await settle(); };
const finish = async (env) => { env.main.advance(1e6); await settle(); };
const at = (env, name, ms) => { const t = get(env, name); t.playAt = Date.now() + ms; env.P.queueChanged(); env.P.atTick(); return t; };
// song one has ended, and it is silent until three (two and four stand below it), in ms from now
async function silent(ms, opts) {
  const env = await setup(opts); await env.H.queueMove({ ids: [id(env, 'three')], to: 1 });
  await play(env, 'one'); at(env, 'three', ms); await finish(env); assert.equal(silentFor(env.P), 'three', line(env.P));
  return env;
}
const done = async (env) => { assert.deepEqual(env.clash, []); await env.app.stop(); };

test('the silence before a set time: the default folder’s songs start softly, fade out, and the timed song starts at its second', async () => {
  const env = await silent(1500); const { P, H } = env, t = get(env, 'three'), want = t.playAt;
  assert.equal(await plays(env), true); assert.equal(mus(env), 's1');
  const eng = P.gapMus.eng, st = P.state();
  assert.equal(line(P), 'one >three@ two four', 'its songs are never in the queue');
  assert.equal(st.title.startsWith('s1'), true); assert.equal(st.playing, true); assert.equal(st.duration, 100); assert.equal(st.currentId, P.entryId(t));
  assert.equal(st.gapMus.name, 's1__100s'); assert.equal(st.gapMus.folder, 'Soft'); assert.equal(st.gapMus.held, false); assert.equal(st.gapMus.wait, false); assert.equal(st.wait.kind, 'hold'); assert.equal(st.next.startsWith('three'), true);
  assert.equal(P.playing, false, 'the queue itself waits'); assert.equal(env.app.merged.audio.isPlaying(), true, 'but music plays: videos stay silent');
  await until(() => P.playing); const late = Date.now() - want; assert.ok(late >= -5 && late < 250, `it started ${late} ms after its time`);
  assert.equal(line(P), 'one >three two four'); assert.equal(eng.state.loaded, false); assert.equal(P.state().gapMus, null); assert.ok(!env.toasts.some(m => /its time is cancelled/.test(m)));
  // softly up, and down to nothing before the end
  const v = eng.volumes.slice(eng.volumes.lastIndexOf(0, eng.volumes.findIndex(x => x > 0))), top = v.indexOf(Math.max(...v));
  assert.equal(v[0], 0); assert.ok(top > 3 && top < v.length - 3, 'it rises and falls: ' + v.map(x => x.toFixed(2)).join(' ')); assert.ok(Math.max(...v.slice(1).map((x, i) => Math.abs(x - v[i]))) < 0.35, 'no jump'); assert.equal(v.at(-1), 0);
  assert.ok(Math.max(...v) <= Math.pow(P.S.volume / 100, 2) + 1e-9, 'never louder than the player');
  await finish(env); assert.equal(cur(P), 'two'); void H; await done(env);
});

test('its songs follow one another; one that can’t be played is passed over; the Play log names them', async () => {
  const env = await silent(60000, { soft: ['s1__100s.mp3', 's2__err.mp3', 's3__100s.mp3'] }); const { P } = env;
  await plays(env); const eng = P.gapMus.eng;
  eng.advance(1e6); assert.equal(await plays(env, 's1'), true); assert.equal(mus(env), 's3', 'the broken one is passed over');
  assert.ok(env.log.some(l => /^♪ “s1__100s” · from folder “Soft”, in the silence · .* — played to the end$/.test(l)), env.log.join('\n'));
  assert.ok(env.log.some(l => /^⤼ “s2__err” · from folder “Soft” — could not be played/.test(l)), env.log.join('\n'));
  assert.equal(line(P), 'one >three@ two four'); await done(env);
});

test('the buttons while it plays: Next another song of the folder (never the timed song), Pause and Play, Previous, the bar, Stop, Play now', async () => {
  const env = await silent(60000); const { P, H } = env;
  // pressed at once, while the first song is still being chosen, and again and again
  for (let i = 0; i < 4; i++) { H.cmd({ name: 'next' }); await settle(1); }
  assert.equal(cur(P), 'three'); assert.ok(get(env, 'three').playAt, 'its time stands');
  await plays(env); const a = mus(env); await wait(120);
  H.cmd({ name: 'next' }); H.cmd({ name: 'next' }); assert.equal(await plays(env, a), true); assert.ok(get(env, 'three').playAt); assert.equal(P.playing, false);
  const eng = P.gapMus.eng; await wait(60);
  H.cmd({ name: 'pause' }); assert.equal(eng.state.paused, true); assert.equal(P.state().playing, false); assert.equal(P.state().gapMus.held, true); assert.equal(silentFor(P), 'three');
  H.cmd({ name: 'toggle' }); assert.equal(eng.state.paused, false); H.cmd({ name: 'toggle' }); H.cmd({ name: 'play' }); assert.equal(eng.state.paused, false); assert.equal(P.state().playing, true);
  H.cmd({ name: 'play' }); assert.equal(cur(P), 'three'); assert.equal(P.playing, false, 'Play while it plays starts nothing else');
  P.seek(40); assert.equal(Math.round(eng.state.position), 40); P.jump(10); assert.equal(Math.round(eng.state.position), 50);
  const m = mus(env); H.cmd({ name: 'prev' }); await settle(); assert.equal(mus(env), m); assert.ok(eng.state.position < 1, 'this song from its start');
  // Play now: the timed song
  assert.equal((await H.waitNow()).ok, true); await until(() => P.playing); assert.equal(cur(P), 'three'); assert.equal(get(env, 'three').playAt, undefined); assert.equal(eng.state.loaded, false);
  await done(env);
  // Previous at the start of its song: the song before
  let e2 = await silent(60000); await plays(e2); e2.H.cmd({ name: 'prev' }); await until(() => e2.P.playing); assert.equal(cur(e2.P), 'one'); assert.equal(mus(e2), ''); await done(e2);
  // Stop: silent, its time stands; Play: the music again until then
  e2 = await silent(60000); await plays(e2); e2.H.cmd({ name: 'stop' }); await until(() => !e2.P.gapMus.eng.state.loaded); assert.equal(e2.P.gapUntil, 0); assert.ok(get(e2, 'three').playAt);
  await wait(60); assert.equal(e2.P.gapMus.eng.state.loaded, false); e2.H.cmd({ name: 'play' }); await plays(e2); assert.equal(silentFor(e2.P), 'three'); assert.ok(mus(e2)); await done(e2);
});

test('chosen for one silence: silent, another folder, the default folder; for every silence; the setting', async () => {
  const env = await silent(60000, { on: false }); const { P, H } = env, other = path.join(env.app.musicDir, 'Other'); makeSongs(other, ['o1__50s.mp3']);
  const item = async (n = 'three') => (await H.queue()).items.find(x => x.name.startsWith(n));
  await wait(40); assert.equal(mus(env), '', 'off by itself'); assert.equal((await item()).holdMus, undefined);
  assert.deepEqual(H.gapFill({ id: id(env, 'three'), with: '*' }), { ok: false, error: 'Choose the default folder first', noFolder: true });
  assert.equal(H.gapFill({ id: id(env, 'three'), with: path.resolve(env.root, '..') }).ok, false, 'a folder the player may not read'); assert.equal(H.gapFill({ id: id(env, 'two'), with: other }).ok, false, 'no set time'); assert.equal(H.gapFill({ id: id(env, 'two'), kind: 'wait', with: other }).ok, false); assert.equal(H.gapFill({ id: 99999, with: '' }).ok, false);
  let r = H.gapFill({ id: id(env, 'three'), with: other }); assert.equal(r.ok, true); assert.equal(r.msg, 'Music from “Other” fills the silence before “three__480s”'); assert.equal(env.toasts.at(-1), r.msg);
  await plays(env); assert.equal(mus(env), 'o1'); assert.equal((await item()).gapFill, other); assert.equal((await item()).holdMus, 'Other');
  // the default folder: chosen later — this silence keeps its own; then the default one, then silent
  assert.equal(H.fillFolder({ on: true, folder: env.dir, order: 'name' }).gaps, true, 'on with it, until it is chosen'); await wait(30); assert.equal(mus(env), 'o1');
  H.gapFill({ id: id(env, 'three'), with: '*' }); await until(() => /^s/.test(mus(env))); assert.equal(mus(env), 's1');
  H.gapFill({ id: id(env, 'three'), with: '' }); assert.match(env.toasts.at(-1), /^The silence before “three__480s” stays silent$/); await until(() => !P.gapMus.eng.state.loaded); assert.equal(silentFor(P), 'three'); assert.equal(P.state().gapMus, null);
  // every silence there is
  P.setTiming([get(env, 'four')], { wait: 60 }); r = H.gapFill({ all: true, with: '*' }); assert.equal(r.msg, 'Music from “Soft” fills the 2 silences in the queue'); await plays(env); assert.ok(mus(env)); assert.equal((await item('four')).waitFill, '*');
  H.gapFill({ all: true, with: '' }); await until(() => !P.gapMus.eng.state.loaded); assert.equal((await item('four')).waitFill, undefined);
  // the setting: off for the ones that are not chosen by hand · the default folder itself stays on
  delete get(env, 'three').gapFill; P.gapMus.sync(); await plays(env); assert.ok(mus(env));
  r = H.fillFolder({ gaps: false }); assert.equal(r.on, true); assert.match(r.msg, /stays silent/); await until(() => !P.gapMus.eng.state.loaded); assert.equal(mus(env), '');
  assert.equal(H.fillFolder({ gaps: true }).ok, true); await plays(env); assert.ok(mus(env));
  assert.equal(H.fillFolder({ soft: 99 }).soft, 30); assert.equal(H.fillFolder({ soft: 2 }).soft, 2); assert.equal(P.S.fill.on, true);
  assert.equal(H.fillFolder({ on: false }).gaps, true, 'chosen by hand: it stays'); await done(env);
  const e2 = await setup({ on: false }); assert.deepEqual(e2.H.fillFolder({ gaps: true }), { ok: false, error: 'Choose the folder first' }); assert.equal(e2.H.gapFill({ all: true, with: '' }).error, 'There is no silence in the queue'); await done(e2);
});

test('under 15 seconds it stays silent; “Stop after each song”: no music', async () => {
  const env = await silent(14000, { min: 15 }); await wait(60); assert.equal(mus(env), ''); assert.equal(env.P.gapMus.who, null); assert.equal(env.P.buildTimeline().items[0].mus, undefined);
  at(env, 'three', 16000); env.P.gapMus.sync(); assert.equal(await plays(env), true, 'a second longer: it plays'); await done(env);
  const e2 = await setup(); await e2.H.queueMove({ ids: [id(e2, 'three')], to: 1 }); await play(e2, 'one'); at(e2, 'three', 60000); e2.P.S.stopEach = true; await finish(e2); await wait(40);
  assert.equal(mus(e2), ''); assert.equal(e2.P.playing, false); await done(e2);
});

test('a wait after a song: music in it, the next song starts when it is over; the wait’s music goes with a playlist and with the saved queue', async () => {
  const env = await setup(); const { P, H } = env, other = path.join(env.app.musicDir, 'Other'); makeSongs(other, ['o1__50s.mp3']);
  await play(env, 'one'); P.setTiming([get(env, 'one')], { wait: 2 }); await finish(env); await wait(40);
  assert.equal(mus(env), '', 'a wait stays silent until it is chosen'); assert.equal(P.main.state.loaded, true, 'the next song is ready');
  assert.equal(H.gapFill({ id: id(env, 'one'), kind: 'wait', with: '*' }).msg, 'Music from “Soft” fills the wait after “one__300s”');
  await plays(env); assert.equal(P.main.state.loaded, false, 'it let go of the card'); const st = P.state(); assert.equal(st.gapMus.wait, true); assert.equal(st.wait.kind, 'secs'); assert.equal(st.wait.next, 'two__284s');
  await until(() => P.playing); assert.equal(line(P), 'one >two three four'); assert.equal(P.gapMus.eng.state.loaded, false); assert.ok(P.main.state.position < 1, 'from its start');
  // chosen before: the next song is only opened after the music; Play now
  P.setTiming([get(env, 'two')], { wait: 60 }); H.gapFill({ id: id(env, 'two'), kind: 'wait', with: other }); await finish(env); await plays(env); assert.equal(mus(env), 'o1'); assert.equal(P.main.state.loaded, false);
  H.cmd({ name: 'next' }); await wait(30); assert.equal(cur(P), 'three'); assert.equal(P.playing, false, 'Next: another song of the folder'); await H.waitNow(); await until(() => P.playing); assert.equal(cur(P), 'three');
  // kept in the saved queue and in a playlist
  P.saveNow(); const saved = env.app.cfg.get('queueTiming'); assert.deepEqual(saved.map(x => x.wf), ['*', other]);
  const items = P.S.queue.slice(0, 2).map(t => ({ path: t.path, ...P.plTiming(t) })); const text = m3uText('P', items);
  assert.match(text, /#BKTIMING:cut=0,wait=2,stop=0,pf=0,wf=1\n/); assert.ok(text.includes(`#BKTIMING:cut=0,wait=60,stop=0,pf=0\n#BKWAITFILL:${other}\n`), text);
  const back = parseM3U(text, '').map(e => P.takeTiming({ path: e.path, name: 'x' }, e.timing)); assert.deepEqual(back.map(t => [t.waitAfter, t.waitFill]), [[2, '*'], [60, other]]);
  assert.equal((await H.playlistSave({ name: 'With music' })).ok, true); const pl = await env.app.playlists.load('With music'); assert.deepEqual(pl.tracks.slice(0, 2).map(t => t.waitFill), ['*', other]);
  // the wait cancelled: its music goes too
  P.setTiming([get(env, 'two')], { wait: 0 }); assert.equal(get(env, 'two').waitFill, undefined); await done(env);
});

test('the last song has played, and one with a set time is still to come: music until then; “Clear at end”; then the default folder goes on', async () => {
  const env = await setup({ names: ['one__300s.mp3', 'two__284s.mp3'] }); const { P, H } = env;
  H.set({ what: 'clearEnd', value: true }); await play(env, 'one'); at(env, 'two', 1200); await finish(env);
  assert.equal(await plays(env), true); assert.equal(line(P), '>two@', 'the list that ended is gone'); assert.equal(P.queueEnded, false);
  await until(() => P.playing); assert.equal(cur(P), 'two'); assert.equal(P.S.queue.some(t => t.fill), false);
  await finish(env); await until(() => P.playing && P.S.queue[P.S.current].fill); assert.equal(P.S.queue[P.S.current].fill, true, 'the queue has ended: the folder plays on'); await done(env);
  // without the default folder: as it always was — the queue ends, and it plays at its time
  const e2 = await setup({ names: ['one__300s.mp3', 'two__284s.mp3'], on: false }); await play(e2, 'one'); at(e2, 'two', 60000); await finish(e2); assert.equal(e2.P.queueEnded, true); assert.equal(e2.P.gapUntil, 0);
  // … and music chosen for it now starts at once
  e2.H.gapFill({ id: id(e2, 'two'), with: e2.dir }); await plays(e2); assert.ok(mus(e2)); assert.equal(silentFor(e2.P), 'two'); await done(e2);
});

test('Play from the top with a timed song first: music until its time, or silence — it is not started early', async () => {
  for (const on of [true, false]) {
    const env = await setup({ on }); const { P, H } = env; await H.queueMove({ ids: [id(env, 'three')], to: 0 }); at(env, 'three', 60000); assert.equal(line(P), 'three@ one two four');
    H.cmd({ name: 'play' }); await wait(30); await settle(); assert.equal(silentFor(P), 'three'); assert.ok(get(env, 'three').playAt);
    assert.match(env.toasts.at(-1), on ? /^Music from “Soft” until .*, then “three__480s”$/ : /^Silence until .*, then “three__480s” — press Play to start it now$/);
    if (on) { await plays(env); assert.ok(mus(env)); } else { H.cmd({ name: 'play' }); await until(() => P.playing); assert.equal(cur(P), 'three'); assert.equal(get(env, 'three').playAt, undefined); }
    await done(env);
  }
});

test('a schedule in the music: it fades out, the scheduled songs play, then the music again until the time', async () => {
  const env = await silent(60000); const { P } = env; await plays(env); const [bell] = makeSongs(path.join(env.app.musicDir, 'B'), ['bell__20s.mp3']);
  await P.schedulePlay({ id: 's1', name: 'Bell', songs: [{ path: bell }], after: 'resume' }, '10:00'); await until(() => cur(P) === 'bell' && P.playing); assert.equal(cur(P), 'bell'); assert.equal(P.gapMus.eng.state.loaded, false); assert.equal(P.state().gapMus, null);
  await finish(env); await plays(env); assert.equal(silentFor(P), 'three'); assert.ok(mus(env)); assert.equal(line(P), 'one >three@ two four'); await done(env);
});

test('the Fade button, the sleep timer and “Stop at…” end the music; the timed song still plays at its time', async () => {
  let env = await silent(60000); let { P, H } = env; await plays(env); await wait(100);
  P.fadeButton(); assert.match(env.toasts.at(-1), /^The music was faded out — “three__480s” still plays at /); assert.equal(P.gapUntil, 0); assert.equal(P.gapMus.eng.state.loaded, true, 'it fades, not cut off'); await until(() => !P.gapMus.eng.state.loaded); assert.ok(get(env, 'three').playAt);
  await wait(60); assert.equal(P.gapMus.eng.state.loaded, false); at(env, 'three', -20); await until(() => P.playing); assert.equal(cur(P), 'three'); await done(env);
  env = await silent(60000); ({ P, H } = env); await plays(env); await wait(60); P.S.sleep = { mode: 'time', until: Date.now() - 1 }; P.sleepCheck(); assert.match(env.toasts.at(-1), /^Sleep timer: playback stopped — “three__480s” still plays at /);
  // (a long fade-out is cut short when something else is started)
  await play(env, 'four'); await until(() => P.playing); assert.equal(cur(P), 'four'); await done(env);
});

test('the folder can’t be read: silent, said once, asked again, and it starts when it is there', async () => {
  const env = await setup(); const { P } = env, pick = P.folders.pickTracks.bind(P.folders); let asked = 0; P.gapMus.retryMs = 40;
  P.folders.pickTracks = async () => { asked++; return { ok: false, away: true, error: 'it can’t be read (not connected?)' }; };
  await env.H.queueMove({ ids: [id(env, 'three')], to: 1 }); await play(env, 'one'); at(env, 'three', 60000); await finish(env); await until(() => asked >= 3);
  assert.equal(env.toasts.filter(m => /^“Soft” can’t fill the silence: it can’t be read/.test(m)).length, 1, env.toasts.join('\n')); assert.equal(silentFor(P), 'three'); assert.equal(mus(env), '');
  P.folders.pickTracks = pick; assert.equal(await plays(env), true); await done(env);
});

test('the player is restarted in the music: it goes on until the time; paused by hand, it stays paused', async () => {
  for (const paused of [false, true]) {
    const env = await silent(60000); await plays(env); if (paused) env.H.cmd({ name: 'pause' });
    env.P.saveNow(); env.app.cfg.saveNow(); await env.app.stop();
    const e2 = await makeApp({ root: env.root, uptime: () => 300 }), P = e2.P; P.gapMus.sync(); await until(() => P.gapMus.eng && P.gapMus.eng.state.loaded);
    assert.equal(silentFor(P), 'three'); assert.equal(P.gapMus.held, paused); assert.equal(P.state().playing, !paused); assert.equal(P.S.fill.soft, 5); assert.equal(line(P), 'one >three@ two four'); await e2.app.stop();
  }
});

test('a phone plays through the Pi in the music: the music lets go of the card, and goes on after it', async () => {
  const env = await silent(60000); const { P } = env; await plays(env); await P.phoneStart({ mac: 'AA', name: 'My phone' }); assert.equal(P.gapMus.eng.state.loaded, false); assert.equal(mus(env), '');
  P.phoneEnd('gone'); await plays(env); assert.equal(silentFor(P), 'three'); assert.ok(mus(env)); await done(env);
  // in a plain wait: the song that was ready plays when the phone is done
  const e2 = await setup(); await play(e2, 'one'); e2.P.setTiming([get(e2, 'one')], { wait: 60 }); await finish(e2); await e2.P.phoneStart({ mac: 'AA', name: 'My phone' }); e2.P.phoneEnd('gone'); await until(() => e2.P.playing); assert.equal(cur(e2.P), 'two'); assert.equal(e2.P.playing, true); await done(e2);
});

test('the sound follows the player: volume, mute, the announcement button, speed, another sound card', async () => {
  const env = await silent(60000, { x: { soft: 1 } }); const { P, H } = env; await plays(env); const eng = P.gapMus.eng, full = () => Math.pow(P.S.volume / 100, 2);
  await until(() => Math.abs(eng.want.volume - full()) < 1e-6); assert.ok(Math.abs(eng.want.volume - full()) < 1e-6);
  H.set({ what: 'volume', value: 40 }); assert.ok(Math.abs(eng.want.volume - 0.16) < 0.001, String(eng.want.volume)); H.set({ what: 'muted', value: true }); assert.equal(eng.want.volume, 0); H.set({ what: 'muted', value: false }); assert.ok(eng.want.volume > 0.15);
  P.setSpeed(1.25); assert.equal(eng.want.speed, 1.25); P.setLeveling(true); assert.equal(eng.want.leveling, true);
  await P.route('out', 'mock/speakers'); assert.equal(eng.want.device, 'mock/speakers'); assert.ok(mus(env), 'it plays on'); await done(env);
});

test('a song that fits the time that is left is chosen when there is one, else any; none plays again until all have played', async () => {
  const env = await setup({ soft: ['a__300s.mp3', 'b__290s.mp3', 'c__60s.mp3', 'd__310s.mp3'] }); const { P } = env, F = P.folders, o = { how: 'count', n: 1, order: 'random', rep: 'round', done: 'again', cut: 'whole', sub: true, newSongs: 'join', then: 'next' };
  for (const n of ['a__300s.mp3', 'b__290s.mp3', 'c__60s.mp3', 'd__310s.mp3']) P.durations.set(path.join(env.dir, n), +/__(\d+)s/.exec(n)[1]);
  const one = async (fit) => { const r = await F.pickTracks(env.dir, { ...o, fit }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.tracks.length, 1); return r.tracks[0].name[0]; };
  assert.equal(await one(65), 'c', 'the only one that fits'); const next = await one(65); assert.notEqual(next, 'c', 'its turn is over: another one, faded out at the end');
  const rest = [await one(9999), await one(9999)]; assert.deepEqual([next, ...rest].sort(), ['a', 'b', 'd'], 'every song once'); await done(env);
});

test('the Timeline and the queue’s rows say what plays in the silence', async () => {
  const env = await setup({ min: 15 }); const { P, H } = env; await H.queueMove({ ids: [id(env, 'three')], to: 1 }); await play(env, 'one'); env.main.advance(180); at(env, 'three', 300000);
  let row = (await H.timeline({})).rows.find(r => r.kind === 'wait'); assert.equal(row.mus, 'Soft'); assert.equal(row.name, '“Soft” plays — until “three__480s” at its set time');
  assert.equal((await H.queue()).items.find(x => x.hold).holdMus, 'Soft'); H.gapFill({ id: id(env, 'three'), with: '' }); row = (await H.timeline({})).rows.find(r => r.kind === 'wait'); assert.equal(row.mus, undefined); assert.match(row.name, /^Silence — until/);
  P.setTiming([get(env, 'two')], { wait: 30 }); H.gapFill({ id: id(env, 'two'), kind: 'wait', with: '*' }); row = (await H.timeline({})).rows.filter(r => r.kind === 'wait')[1]; assert.equal(row.name, '“Soft” plays — 0:30 after “two__284s”'); assert.equal((await H.queue()).items.find(x => x.name.startsWith('two')).waitMus, 'Soft');
  await done(env);
});

test('two songs set for the same time, the queue is over before it: music until then, and they play in the order they stand', async () => {
  for (const names of [['one', 'two'], ['two', 'four']]) {
    const env = await setup({ x: { on: false, gaps: true } }); const { P } = env; await play(env, 'three'); if (names[1] === 'four') P.moveEntries([get(env, 'four')], 0);
    const order = P.S.queue.filter(t => names.includes(short(t))).map(short), t = Date.now() + 600000; for (const n of names) get(env, n).playAt = t; P.queueChanged();
    for (let i = 0; i < 4 && !silentFor(P); i++) { await finish(env); await wait(30); }
    assert.equal(silentFor(P), order[0]); assert.deepEqual(P.S.queue.slice(-2).map(short), order, 'they stand together, in their order');
    for (const n of names) get(env, n).playAt = Date.now() - 5; P.atTick(); await until(() => P.playing); assert.equal(cur(P), order[0]); await finish(env); await until(() => P.playing); assert.equal(cur(P), order[1]); await done(env);
  }
});

test('a song starts while the first music of a silence is still being chosen: it plays on, the music does not take the sound card from it', async () => {
  for (const what of ['the timed song', 'another song', 'a schedule']) {
    const env = await setup({ x: { on: false, gaps: true } }); const { P, H } = env; await play(env, 'one'); at(env, 'two', 600000);
    const pick = P.folders.pickTracks.bind(P.folders); let started = false;
    P.folders.pickTracks = async (...a) => { const r = await pick(...a); if (!started) { started = true; if (what === 'a schedule') P.schedulePlay({ id: 's', name: 'Bell', songs: [{ path: env.files[3] }], after: 'resume' }, '10:00'); else H.playAt({ id: P.entryId(get(env, what === 'another song' ? 'four' : 'two')) }); await wait(8); } return r; };
    await finish(env); assert.ok(await until(() => started) !== false); await wait(250);
    assert.equal(P.playing, true, what); assert.equal(env.main.state.loaded, true, what); assert.equal(P.gapMus.who, null); await done(env);
  }
});
