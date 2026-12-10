// Scheduled songs on the player's own sound card play at their schedule's own volume (Scheduler › its Volume) — not at
// wherever the volume slider was left — and the player's volume is back after them. And the sound card's own (hardware)
// volume is put back to full before every song: something else on the Pi may have turned it down (a login starts
// PipeWire / WirePlumber, which set a USB card to 40 % = −22.5 dB: scheduled songs played very quiet on some days).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

let clock = new Date(2026, 11, 9, 18, 59, 0);
async function setup(opts = {}) {
  const env = await makeApp({ schedNow: () => clock, ...opts });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3', 'tc1__60s.mp3', 'tc2__60s.mp3', 'x__60s.mp3']);
  const [a, b, c, tc1, tc2, x] = env.files;
  Object.assign(env, { a, b, c, tc1, tc2, x });
  await env.H.add({ paths: [a, b, c] });
  env.P.setVolume(50);                                   // the operator's volume: 50 → the engine at 0.25
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const gain = (v) => Math.pow(v / 100, 2);
const near = (got, want, msg) => assert.ok(Math.abs(got - want) < 0.001, `${msg || 'engine volume'}: ${got} ≠ ${want}`);
async function playA(env, at = 20) { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(); env.main.advance(at); }
// a schedule starts now on the player's card (the music fades out first: schedFade 0.1 s in the tests)
async function sched(env, x = {}, o = {}) {
  const r = await env.P.schedulePlay({ id: 's1', name: 'Traffic control', songs: [{ path: env.tc1 }, { path: env.tc2 }], after: 'resume', volume: 90, ...x }, '19:00', o);
  await wait(250); await settle(10);
  return r;
}

test('a schedule on the player’s card plays at its own volume; the slider shows it; the player’s volume is back after it', async () => {
  const env = await setup();
  await playA(env);
  near(env.main.want.volume, gain(50), 'the music');
  assert.equal(env.P.state().volume, 50); assert.equal(env.P.state().volSched, undefined);
  await sched(env);
  assert.equal(cur(env.P), 'tc1__60s');
  near(env.main.want.volume, gain(90), 'the scheduled song');
  const st = env.P.state();
  assert.deepEqual([st.volume, st.volSched, st.volOwn], [90, true, 50]);
  assert.equal(env.P.S.volume, 50, 'the player’s own volume is not touched');
  env.P.saveNow(); assert.equal(env.app.cfg.get('volume'), 50, 'and it is what is saved');
  // its second song: the same volume
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'tc2__60s'); near(env.main.want.volume, gain(90));
  // done: back to the interrupted song, at the player's volume
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'a__300s');
  near(env.main.want.volume, gain(50), 'the music again');
  assert.deepEqual([env.P.state().volume, env.P.state().volSched, env.P.state().volOwn], [50, undefined, undefined]);
  await env.app.stop();
});

test('after the scheduled songs — next song / stop — the player’s volume is back too', async () => {
  for (const after of ['next', 'stop']) {
    const env = await setup();
    await playA(env);
    await sched(env, { after, songs: [{ path: env.tc1 }] });
    near(env.main.want.volume, gain(90), after);
    env.main.advance(61); await settle(10);
    assert.equal(env.P.schedRun, null);
    assert.equal(env.P.state().volume, 50, after); assert.equal(env.P.state().volSched, undefined, after);
    near(env.main.want.volume, gain(50), `after: ${after}`);
    if (after === 'next') assert.equal(cur(env.P), 'b__300s'); else assert.equal(env.P.playing, false);
    await env.app.stop();
  }
});

test('Stop, Scheduler › Stop, another song chosen, the end time: each ends the schedule’s volume', async () => {
  const ways = {
    stop: (env) => env.P.stop(),
    schedStop: (env) => env.P.schedStop(),
    other: (env) => env.H.playAt({ id: env.P.entryId(env.P.S.queue.find(t => t.name === 'c__300s')) }),
  };
  for (const [name, go] of Object.entries(ways)) {
    const env = await setup();
    await playA(env);
    await sched(env);
    near(env.main.want.volume, gain(90), name);
    await go(env); await settle(10);
    assert.equal(env.P.schedRun, null, name);
    assert.equal(env.P.state().volume, 50, name); assert.equal(env.P.state().volSched, undefined, name);
    near(env.main.want.volume, gain(50), name);
    await env.app.stop();
  }
  // its end time (Scheduler › until)
  const env = await setup();
  await playA(env);
  await sched(env, {}, { endIn: 600 });
  near(env.main.want.volume, gain(90));
  await wait(500); await settle(10);
  assert.equal(env.P.schedRun, null);
  assert.equal(cur(env.P), 'a__300s'); near(env.main.want.volume, gain(50), 'after the end time');
  await env.app.stop();
});

test('a schedule with no volume saved plays at 80; one out of range is kept within 0 – 100', async () => {
  const env = await setup();
  await playA(env);
  await sched(env, { volume: undefined, songs: [{ path: env.tc1 }] });
  assert.equal(env.P.state().volume, 80); near(env.main.want.volume, gain(80));
  env.main.advance(61); await settle(10);
  await sched(env, { volume: 250, songs: [{ path: env.tc1 }] });
  assert.equal(env.P.state().volume, 100); near(env.main.want.volume, 1);
  await env.app.stop();
});

test('the slider during scheduled songs changes only them — the rest of that schedule now, not the saved schedule, not the player', async () => {
  const env = await setup();
  const saved = await env.H.scheduleSave({ item: { name: 'Traffic control', songs: [{ path: env.tc1 }, { path: env.tc2 }], times: ['19:00'], repeat: 'daily', volume: 90 } });
  await playA(env);
  await env.H.scheduleRunNow({ id: saved.id }); await wait(250); await settle(10);
  assert.equal(cur(env.P), 'tc1__60s'); near(env.main.want.volume, gain(90));
  await env.H.set({ what: 'volume', value: 60 });
  near(env.main.want.volume, gain(60), 'the slider');
  assert.equal(env.P.S.volume, 50); assert.deepEqual([env.P.state().volume, env.P.state().volOwn], [60, 50]);
  assert.match(env.P.lastToast, /scheduled songs only/);
  env.P.changeVolume(5);                                 // the volume keys go from their volume too
  assert.equal(env.P.state().volume, 65);
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'tc2__60s'); near(env.main.want.volume, gain(65), 'its next song');
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'a__300s'); near(env.main.want.volume, gain(50)); assert.equal(env.P.S.volume, 50);
  assert.equal(env.app.scheduler.items().find(x => x.id === saved.id).volume, 90, 'the schedule keeps its own volume');
  // the slider after them is the player's again
  env.P.setVolume(40); assert.equal(env.P.S.volume, 40); near(env.main.want.volume, gain(40));
  await env.app.stop();
});

test('a second schedule that joins the run plays at its own volume', async () => {
  const env = await setup();
  await playA(env);
  await sched(env, { songs: [{ path: env.tc1 }] });
  await env.P.schedulePlay({ id: 's2', name: 'Evening', songs: [{ path: env.x }], after: 'resume', volume: 30 }, '19:01'); await settle(10);
  near(env.main.want.volume, gain(90), 'the first is still playing');
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'x__60s'); near(env.main.want.volume, gain(30), 'the second schedule');
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'a__300s'); near(env.main.want.volume, gain(50));
  await env.app.stop();
});

test('the music keeps its volume while it fades out for a schedule (theirs starts with their first song)', async () => {
  const env = await setup({ schedFade: 0.3 });
  await playA(env);
  env.main.volumes.length = 0;
  env.P.schedulePlay({ id: 's1', name: 'T', songs: [{ path: env.tc1 }], volume: 100 }, '19:00');
  await wait(150);
  assert.equal(env.P.state().volume, 50, 'still the player’s volume during the fade-out');
  assert.ok(env.main.volumes.every(v => v <= gain(50) + 0.001), 'the fading music never jumps to the schedule’s volume');
  await wait(400); await settle(10);
  assert.equal(cur(env.P), 'tc1__60s'); near(env.main.want.volume, 1);
  await env.app.stop();
});

test('Mute still mutes scheduled songs', async () => {
  const env = await setup();
  await playA(env);
  env.P.setMuted(true);
  await sched(env, { songs: [{ path: env.tc1 }] });
  assert.equal(env.main.want.volume, 0);
  env.P.setMuted(false); near(env.main.want.volume, gain(90));
  await env.app.stop();
});

// ---- the sound card's own volume ----
test('the card’s own volume is put to full before every song — a scheduled one too — and on the schedule’s own card', async () => {
  const calls = [];
  const env = await setup({ hwVolume: async (id) => { calls.push(id); return []; } });
  await env.H.setDevice({ which: 'out', id: 'mock/speakers' });
  assert.deepEqual(calls, ['mock/speakers'], 'when the card is chosen');
  await playA(env);
  assert.deepEqual(calls, ['mock/speakers', 'mock/speakers'], 'before a song');
  await sched(env, { songs: [{ path: env.tc1 }] });
  assert.equal(cur(env.P), 'tc1__60s');
  assert.equal(calls.length, 3, 'before the scheduled song');
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'a__300s'); assert.equal(calls.length, 4, 'and before the song that comes back');
  // a schedule on another card: that card, before each of its songs
  calls.length = 0;
  await env.P.schedulePlay({ id: 's3', name: 'Hall', songs: [{ path: env.tc1 }, { path: env.tc2 }], card: 'mock/headphones', volume: 70 }, '19:05'); await settle(10);
  assert.deepEqual(calls, ['mock/headphones']);
  near(env.engines.sched.want.volume, gain(70));
  env.engines.sched.advance(61); await settle(10);
  assert.deepEqual(calls, ['mock/headphones', 'mock/headphones']);
  // once a minute: every card in use
  calls.length = 0;
  env.P.hwCheckAll(); await settle();
  assert.deepEqual(calls.sort(), ['mock/headphones', 'mock/speakers']);
  await env.app.stop();
});

test('a card that had been turned down: the log says so; a check that hangs does not hold the song back', async () => {
  let turned = ['Speaker'], hang = false;
  const env = await setup({ hwVolume: (id) => (hang ? new Promise(() => {}) : Promise.resolve(turned)) });
  const lines = []; env.P.log = (m) => lines.push(m);
  await env.H.setDevice({ which: 'out', id: 'mock/speakers' });
  assert.equal(lines.filter(l => /own volume \(Speaker\) was not at full — set to full/.test(l)).length, 1);
  turned = []; lines.length = 0;
  await playA(env);
  assert.equal(lines.filter(l => /own volume/.test(l)).length, 0, 'at full: nothing is said');
  // amixer hangs: the next song still starts (after half a second at most)
  hang = true;
  const t0 = Date.now();
  env.P.next(false); await wait(700); await settle(10);
  assert.equal(cur(env.P), 'b__300s'); assert.equal(env.P.playing, true);
  assert.ok(Date.now() - t0 < 2000);
  await env.app.stop();
});

test('amixer’s text: which playback controls are not at full (as on the real Pi: Speaker at 50 % = −22.5 dB)', () => {
  const { playbackControls, lowControls } = require('../server/audio/alsa');
  const speaker = (n, pct, sw) => `Simple mixer control 'Speaker',0\n  Capabilities: pvolume pswitch pswitch-joined\n  Playback channels: Front Left - Front Right\n  Limits: Playback 0 - 30\n  Mono:\n` +
    `  Front Left: Playback ${n} [${pct}%] [-22.50dB] [${sw}]\n  Front Right: Playback ${n} [${pct}%] [-22.50dB] [${sw}]\n`;
  const mic = "Simple mixer control 'Mic',0\n  Capabilities: cvolume cvolume-joined cswitch cswitch-joined\n  Capture channels: Mono\n  Limits: Capture 0 - 35\n  Mono: Capture 20 [57%] [8.00dB] [on]\n" +
    "Simple mixer control 'Auto Gain Control',0\n  Capabilities: pswitch pswitch-joined\n  Playback channels: Mono\n  Mono: Playback [on]\n";
  assert.deepEqual(playbackControls(speaker(15, 50, 'on') + mic), ['Speaker']);
  assert.deepEqual(lowControls(speaker(15, 50, 'on') + mic), ['Speaker'], 'turned down');
  assert.deepEqual(lowControls(speaker(30, 100, 'on') + mic), [], 'at full: nothing to do');
  assert.deepEqual(lowControls(speaker(30, 100, 'off') + mic), ['Speaker'], 'switched off');
  // one channel down is enough; a control whose level the text does not say is set anyway; one volume for both ways
  assert.deepEqual(lowControls("Simple mixer control 'PCM',0\n  Capabilities: pvolume\n  Front Left: Playback 255 [100%] [0.00dB]\n  Front Right: Playback 200 [78%] [-5.00dB]\n"), ['PCM']);
  assert.deepEqual(lowControls("Simple mixer control 'PCM',1\n  Capabilities: volume volume-joined\n"), ['PCM,1']);
  assert.deepEqual(lowControls("Simple mixer control 'Master',0\n  Capabilities: volume\n  Mono: 255 [100%] [0.00dB]\n"), []);
  assert.deepEqual(lowControls("Simple mixer control 'Master',0\n  Capabilities: volume\n  Mono: 120 [47%] [-20.00dB]\n"), ['Master']);
});

// ---- the pages, the helper and the installer (their text) ----
test('the pages, the helper and the installer are wired for it', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const web = read('audio', 'web', 'app.js'), html = read('audio', 'web', 'index.html'), css = read('audio', 'web', 'app.css'), phone = read('audio', 'phone', 'app.js');
  // the Scheduler editor: the Volume row for the player's card too
  assert.ok(!/seVolRow'\)\.hidden/.test(web), 'the Volume row is never hidden');
  assert.match(html, /<label class="set-row" id="seVolRow">Volume /);
  assert.match(web, /the scheduled songs play at the volume set here/);
  // the volume slider: amber while it is the scheduled songs'
  assert.match(web, /classList\.toggle\('vol-sched', !!ST\.volSched\)/);
  assert.match(css, /\.vol-g\.vol-sched \.range\.vol/);
  assert.match(phone, /classList\.toggle\('vol-sched', !!st\.volSched\)/);
  assert.match(html, /id="help-sched-volume"/);
  // the helper: saving the cards' volume, PipeWire off; the installer runs it, and --uninstall turns PipeWire on again
  const helper = read('deploy', 'bk-helper'), inst = read('deploy', 'install.sh'), mount = read('server', 'audio-mount.js');
  for (const c of ['alsa-store)   [ $# -eq 0 ]', 'pipewire-off) [ $# -eq 0 ]']) assert.ok(helper.includes(c), c);
  assert.match(helper, /systemctl --global mask \$PW_UNITS/);
  assert.match(helper, /get-default 2>\/dev\/null\)" = graphical\.target \]; then echo desktop/);
  assert.match(inst, /bk-helper pipewire-off/);
  assert.match(inst, /systemctl --global unmask \$PW_UNITS/);
  assert.match(mount, /runHelper\(\['alsa-store'\]\)/);
  assert.ok(!helper.includes('\r') && !inst.includes('\r'), 'the scripts keep Unix line ends');
});
