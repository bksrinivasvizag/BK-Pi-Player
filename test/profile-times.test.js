// Settings › What this Pi does › Timed changes (server/profile-times.js): from a time until a time the Pi is something else,
// then the default again. The clock decides — also when the Pi is switched on in the middle of a time, or after its end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');
const { tmpDir, makeFiles, settle, wait, track } = require('./helpers');

const YT = 'https://www.youtube.com/watch?v=abcdefghijk', YT2 = 'https://www.youtube.com/watch?v=zzzzzzzzzzz';
const until = async (ok, ms = 3000) => { const t = Date.now() + ms; while (!ok() && Date.now() < t) await wait(5); await settle(); return !!ok(); };
const day = (h, m = 0, d = 31) => new Date(2026, 11, d, h, m);           // 31 December 2026 is a Thursday
const EVENING = { from: '16:30', until: '21:30', profile: 'video+display', show: 'youtube', link: YT, repeat: 'daily' };

// the Pi: its clock (env.at), its settings folder (root), switched on just now (up: seconds since then)
async function on(at, { root = tmpDir('bktimes'), up = 30, profile, clock, sync, boot = 40, ...more } = {}) {
  const env = { root, now: at, logs: [], engines: {}, up };
  const [a, b] = makeFiles(path.join(root, 'music'), ['a__300s.mp3', 'b__300s.mp3']); env.songs = [a, b]; env.films = makeFiles(path.join(root, 'videos'), ['v1.mp4', 'v2.mp4']);
  const app = env.app = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'music'), port: 0, host: '127.0.0.1', engine: 'mock', storagePoll: false, log: (m) => env.logs.push(String(m)),
    profile, uptime: () => env.up, resumeOnBoot: false, resumeTick: 10, tvNow: () => new Date(env.now), tvClock: clock, tvSyncTime: sync, profileBootMs: boot, schedNow: () => new Date(env.now), schedTickMs: 20,
    tvDrmDir: path.join(root, 'no-drm'), tvMakeStart: async () => { throw new Error('no ffmpeg in the tests'); }, probe: async () => 60,
    storage: { linux: false }, system: { linux: false }, sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: { engine: (n) => (env.engines[n] = new MockEngine(n, {})), timers: false, schedNow: () => new Date(env.now), schedTickMs: 20, probe: async () => 0, btLinux: false, bt: { pollMs: 3600000 }, uptime: () => env.up, ...(more.audio || {}) },
  });
  const stop = app.stop.bind(app); let off = false; app.stop = async () => { if (!off) { off = true; await stop(); } };
  env.H = app.handlers; env.toasts = []; app.player.on('toast', t => env.toasts.push(t.msg));
  if (more.cfg) app.cfg.set(more.cfg);
  await app.start(); app.tv.endStart(); track(env);
  env.go = async (t) => { env.now = t; await app.times.sync(); await settle(); };
  env.is = () => app.profile; env.tv = () => { const o = app.tv.opts(); return o.enabled ? o.mode : 'off'; };
  env.music = () => (app.audio.running ? app.audio.player : null);
  env.off = async () => { await app.stop(); return root; };
  return env;
}
const save = async (env, x) => { const r = await env.H.profileTimeSave({ ...EVENING, ...x }); assert.equal(r.ok, true, r.error); return r; };
const first = async (at, times = [{}], opts = {}) => { const env = await on(at, { profile: 'audio+display', up: 9999, ...opts }); await env.app.tv.set({ enabled: true, mode: 'slideshow' }); for (const x of times) await save(env, x); return env; };

test('a time: it begins, the YouTube link is on the TV; at its end the Pi is as before — the settings keep what was chosen by hand', async () => {
  const env = await first(day(16, 0)), { app } = env; assert.equal(env.is(), 'audio+display'); assert.ok(app.audio.running);
  await env.go(day(16, 29)); assert.equal(env.is(), 'audio+display');
  await env.go(day(16, 30)); assert.equal(env.is(), 'video+display'); assert.equal(app.audio.running, false); assert.equal(env.tv(), 'youtube'); assert.equal(app.tv.opts().ytLink, YT); assert.equal(app.cfg.get('profile'), 'audio+display');
  assert.match(env.toasts.at(-1), /^Timed change: Video player \+ Display — YouTube: .* until 21:30$/);
  const r = await env.H.profile(); assert.equal(r.profile, 'video+display'); assert.equal(r.usual, 'audio+display'); assert.deepEqual([r.timeNow.until, r.timeNow.aside], ['21:30', false]); assert.equal(r.times[0].on, true);
  await env.go(day(21, 29)); assert.equal(env.is(), 'video+display');
  await env.go(day(21, 30)); assert.equal(env.is(), 'audio+display'); assert.ok(app.audio.running); assert.equal(env.tv(), 'slideshow'); assert.equal((await env.H.profile()).timeNow, null);
  await env.go(day(16, 30, 32)); assert.equal(env.is(), 'video+display', 'the next day again'); await env.off();
});

test('it changes at its time by itself (nobody asks)', async () => {
  const env = await on(new Date(2026, 11, 31, 16, 29, 59, 900), { profile: 'audio+display', up: 9999 }), t0 = Date.now(), base = env.now.getTime();
  Object.defineProperty(env, 'now', { get: () => new Date(base + (Date.now() - t0)) }); await save(env, { show: '' });
  assert.ok(await until(() => env.is() === 'video+display', 2000)); await env.off();
});

test('the Pi is switched on in the middle of a time: it comes on as that time says, from the very start; after its end: as usual', async () => {
  const seen = (env) => env.logs.filter(l => /^BK \(Pi\) Player .* profile: /.test(l)).map(l => /profile: (\S+)/.exec(l)[1]);
  const root = await (await first(day(16, 0), [{ from: '17:30', until: '18:30' }])).off();        // (off before it begins)
  let env = await on(day(18, 0), { root }); assert.equal(env.is(), 'video+display'); assert.deepEqual(seen(env), ['video+display']); assert.equal(env.app.audio.running, false); assert.deepEqual(Object.keys(env.engines), [], 'the audio player was not even opened'); assert.equal(env.tv(), 'youtube');
  await env.go(day(18, 30)); assert.equal(env.is(), 'audio+display'); assert.equal(env.tv(), 'slideshow'); await env.off();
  // switched off in the middle of it, on again in it, and once more
  env = await on(day(17, 40, 32), { root }); assert.equal(env.is(), 'video+display'); await env.off(); env = await on(day(18, 29, 32), { root }); assert.equal(env.is(), 'video+display'); assert.equal(env.tv(), 'youtube'); await env.off();
  // …and on after its end
  env = await on(day(22, 0, 32), { root }); assert.equal(env.is(), 'audio+display'); assert.ok(env.app.audio.running); assert.equal(env.tv(), 'slideshow'); await env.off();
  // exactly at the start · a minute before the end · at the end
  for (const [t, want] of [[day(17, 29, 33), 'audio+display'], [day(17, 30, 33), 'video+display'], [day(18, 29, 33), 'video+display'], [day(18, 30, 33), 'audio+display']]) { env = await on(t, { root }); assert.equal(env.is(), want, String(t)); await env.off(); }
});

test('switched on in the middle of a time: “When the Pi is switched on” does not change what the TV shows then; a restart leaves a tab chosen by hand', async () => {
  const env = await first(day(16, 0)); await env.app.tv.set({ bootMode: 'slideshow' }); const root = await env.off();
  let e = await on(day(17, 0), { root }); assert.equal(e.tv(), 'youtube'); await e.app.tv.set({ mode: 'pictures' }); await e.off();
  e = await on(day(17, 10), { root, up: 9999 }); assert.equal(e.is(), 'video+display'); assert.equal(e.tv(), 'pictures', 'only restarted'); await e.off();
  e = await on(day(17, 20), { root }); assert.equal(e.tv(), 'youtube', 'switched off and on'); await e.off();
  e = await on(day(22, 0), { root }); assert.equal(e.tv(), 'slideshow'); await e.off();
});

test('over midnight, chosen days, one date; two times one after the other', async () => {
  let env = await first(day(20, 0), [{ from: '22:00', until: '05:00', show: '' }]);
  await env.go(day(23, 0)); assert.equal(env.is(), 'video+display'); const root = await env.off();
  env = await on(day(4, 0, 32), { root }); assert.equal(env.is(), 'video+display', 'switched on after midnight'); await env.go(day(5, 0, 32)); assert.equal(env.is(), 'audio+display'); await env.off();
  env = await first(day(12, 0), [{ repeat: 'days', days: [5], show: '' }]); await env.go(day(17, 0)); assert.equal(env.is(), 'audio+display', 'Thursday'); await env.go(day(17, 0, 32)); assert.equal(env.is(), 'video+display', 'Friday'); await env.off();
  env = await first(day(12, 0), [{ repeat: 'today', show: '' }]); await env.go(day(17, 0)); assert.equal(env.is(), 'video+display'); await env.go(day(17, 0, 32)); assert.equal(env.is(), 'audio+display', 'today only'); assert.equal((await env.H.profile()).times[0].over, true); await env.off();
  env = await first(day(16, 0), [{ from: '16:30', until: '18:00' }, { from: '18:00', until: '19:00', profile: 'audio+video', show: 'queue', link: '' }]);
  await env.go(day(17, 0)); assert.equal(env.tv(), 'youtube'); await env.go(day(18, 0)); assert.equal(env.is(), 'audio+video'); assert.equal(env.tv(), 'queue'); await env.go(day(19, 0)); assert.equal(env.is(), 'audio+display'); assert.equal(env.tv(), 'slideshow', 'as before the first one'); await env.off();
});

test('the default: the Pi goes back to it after a time — also when it was off then, or something else was chosen by hand', async () => {
  const D = { profile: 'audio+display', show: 'videos' }, env = await first(day(16, 0));
  let r = await env.H.profileTimeDefault(D); assert.equal(r.ok, true); assert.deepEqual([r.def.label, r.def.showLabel], ['Audio Player + Display', 'Videos (loop)']); assert.equal(env.tv(), 'slideshow', 'nothing changes right now');
  await env.go(day(17, 0)); assert.equal(env.is(), 'video+display'); await env.go(day(21, 30)); assert.equal(env.is(), 'audio+display'); assert.equal(env.tv(), 'videos'); assert.match(env.toasts.at(-1), /^Timed change over: Audio Player \+ Display — Videos \(loop\)$/);
  // a tab chosen later stays: until the next time is over
  await env.app.tv.set({ mode: 'pictures' }); await env.go(day(23, 0)); assert.equal(env.tv(), 'pictures'); await env.H.profileSet({ profile: 'video' }); await env.go(day(23, 30)); assert.equal(env.is(), 'video');
  // the Pi is off for the whole of the next time: switched on after it, it is on the default
  const root = await env.off(); let e = await on(day(22, 0, 32), { root }); assert.equal(e.is(), 'audio+display'); assert.equal(e.tv(), 'videos'); assert.equal(e.app.cfg.get('profile'), 'audio+display');
  // (…also when another mode is chosen for "When the Pi is switched on")
  await e.app.tv.set({ bootMode: 'slideshow' }); await e.off(); e = await on(day(12, 0, 33), { root }); assert.equal(e.tv(), 'slideshow', 'no time was over: as chosen for power-on'); await e.off(); e = await on(day(22, 0, 33), { root }); assert.equal(e.tv(), 'videos'); await e.app.tv.set({ bootMode: 'last' }); await e.off(); e = await on(day(12, 0, 33), { root, up: 9999 });
  // off in the middle of one, on after it
  await e.go(day(17, 0, 33)); assert.equal(e.tv(), 'youtube'); await e.off(); e = await on(day(22, 0, 33), { root }); assert.equal(e.is(), 'audio+display'); assert.equal(e.tv(), 'videos');
  // another card chosen while a time is on: that one now, the default at its end
  await e.go(day(17, 0, 34)); await e.H.profileSet({ profile: 'audio' }); assert.equal(e.is(), 'audio'); await e.go(day(20, 0, 34)); assert.equal(e.is(), 'audio'); await e.go(day(21, 30, 34)); assert.equal(e.is(), 'audio+display'); assert.equal(e.tv(), 'videos');
  // the end of one time passed while the Pi was off, and the next time (“as it was”) is on already: the default is what it was
  const two = await e.H.profileTimeSave({ from: '22:00', until: '23:00', profile: 'audio+display', show: '', repeat: 'daily' }); assert.equal(two.ok, true, two.error); await e.go(day(20, 0, 35)); assert.equal(e.tv(), 'youtube'); await e.off(); e = await on(day(22, 30, 35), { root }); assert.equal(e.tv(), 'videos'); await e.go(day(23, 0, 35)); assert.equal(e.tv(), 'videos'); await e.H.profileTimeDelete({ id: two.id });
  // no default any more: as chosen by hand
  assert.equal((await e.H.profileTimeDefault({ profile: '' })).def, null); await e.H.profileSet({ profile: 'video' }); await e.go(day(17, 0, 36)); assert.equal(e.is(), 'video+display'); await e.go(day(22, 0, 36)); assert.equal(e.is(), 'video'); await e.off();
  // a time or a default saved after today's end: nothing jumps
  const n = await first(day(22, 0), []); await n.H.profileTimeDefault({ profile: 'video', show: '' }); await save(n, {}); assert.equal(n.is(), 'audio+display'); await n.go(day(22, 5)); assert.equal(n.is(), 'audio+display'); assert.equal((await n.H.profileTimeDefault({ profile: 'audio', show: 'videos' })).ok, false); await n.off();
});

test('by hand while a time is on: it is set aside until its end; its own card, or “Use it again”, brings it back', async () => {
  const env = await first(day(16, 0)); await env.go(day(17, 0));
  let r = await env.H.profileSet({ profile: 'audio' }); assert.equal(env.is(), 'audio'); assert.match(r.msg, /\(the timed change is set aside until 21:30\)$/); assert.deepEqual([r.timeNow.aside, r.usual], [true, 'audio']); assert.equal(env.tv(), 'off');
  await env.go(day(18, 0)); assert.equal(env.is(), 'audio'); const root = await env.off(); const e = await on(day(18, 30), { root }); assert.equal(e.is(), 'audio', 'also after power-on');
  r = await e.H.profileTimeBack({}); assert.equal(r.ok, true); assert.equal(e.is(), 'video+display'); assert.equal(e.tv(), 'youtube'); assert.equal((await e.H.profileTimeBack({})).ok, false);
  await e.H.profileSet({ profile: 'audio+display' }); assert.equal(e.is(), 'audio+display'); assert.equal(e.tv(), 'slideshow'); await e.H.profileSet({ profile: 'video+display' }); assert.equal(e.is(), 'video+display'); assert.equal((await e.H.profile()).usual, 'audio+display', 'the card of the time itself: the usual one is not changed');
  await e.go(day(21, 30)); assert.equal(e.is(), 'audio+display'); await e.H.profileSet({ profile: 'video+display' }); await e.go(day(17, 0, 32)); assert.equal(e.is(), 'video+display'); await e.off();
});

test('the music: it fades out at the change and goes on from its place; paused or stopped before: it stays so', async () => {
  const env = await first(day(16, 0)), P = () => env.app.audio.player; P().fadeNow = () => 0.2; await env.app.audio.handlers.add({ paths: env.songs }); await env.app.audio.handlers.playAt({ i: 0, id: P().entryId(P().S.queue[0]) }); await until(() => P().playing); env.engines.main.advance(40);
  const vols = [], set = env.engines.main.setVolume.bind(env.engines.main); env.engines.main.setVolume = (v) => { vols.push(v); return set(v); };
  await env.go(day(16, 30)); assert.equal(env.is(), 'video+display'); assert.ok(vols.length > 2 && vols.at(-1) < vols[0] / 2, 'it was made softer first: ' + vols.map(v => v.toFixed(2))); assert.equal(env.app.cfg.get('audio.wasPlaying'), true);
  await env.go(day(21, 30)); assert.ok(await until(() => P() && P().playing)); assert.ok(Math.abs(P().pos - 40) < 3, String(P().pos)); assert.equal(P().S.current, 0);
  // the song ends in the fade: the next one goes on
  P().fadeNow = () => 0.2; env.now = day(16, 30, 32); const c = env.app.times.sync(); await until(() => P().fading); env.engines.main.advance(1e6); await c; await env.go(day(21, 30, 32)); assert.ok(await until(() => P() && P().playing)); assert.equal(P().S.current, 1); assert.ok(P().pos < 3);
  env.app.audio.handlers.cmd({ name: 'stop' }); await env.go(day(17, 0, 33)); await env.go(day(21, 30, 33)); await wait(60); assert.equal(P().playing, false); await env.off();
});

test('“its queue plays”: the video queue starts at the time — also when the Pi is switched on in the middle of it; an empty queue: nothing', async () => {
  const env = await first(day(16, 0), []); await env.H.profileSet({ profile: 'video+display' }); await env.H.add({ paths: env.films }); await env.H.profileSet({ profile: 'audio+display' }); await save(env, { profile: 'video', show: 'play', link: '' });
  await env.go(day(16, 30)); assert.ok(await until(() => env.app.player.playing)); assert.equal(env.tv(), 'queue'); const root = await env.off();
  const e = await on(day(18, 0), { root }); assert.equal(e.is(), 'video'); assert.ok(await until(() => e.app.player.playing), 'switched on in it'); e.app.player.stop(); await settle(); await e.off();
  const r = await on(day(18, 10), { root, up: 9999 }); await wait(60); assert.equal(r.app.player.playing, false, 'a restart does not start a stopped queue'); await r.go(day(21, 30)); assert.equal(r.is(), 'audio+display'); await r.off();
  const n = await first(day(16, 0), [{ profile: 'video', show: 'play', link: '' }]); await n.go(day(16, 30)); await until(() => n.logs.some(l => /queue is empty/.test(l))); assert.equal(n.app.player.playing, false); await n.off();
});

test('schedules of the player that is on then play, also at the very minute of the change; those that do not play are named', async () => {
  const env = await first(day(16, 0), []); env.app.cfg.set({ 'audio.schedules': [{ id: 'x', name: 'Evening', times: ['18:00', '07:00'], repeat: 'daily', songs: [], enabled: true }, { id: 'y', name: 'Off', times: ['18:10'], repeat: 'daily', songs: [], enabled: false }, { id: 'z', name: 'Friday', times: ['17:00'], repeat: 'days', days: [5], songs: [], enabled: true }] });
  const r = await save(env, { show: '', link: '' }); assert.deepEqual(r.times[0].missed.map(m => `${m.at} ${m.name}`), ['17:00 Friday', '18:00 Evening']);
  assert.deepEqual((await env.H.profileTimeSave({ ...EVENING, id: r.id, repeat: 'days', days: [1] })).times[0].missed.map(m => m.name), ['Evening']); assert.deepEqual((await env.H.profileTimeSave({ ...EVENING, id: r.id, profile: 'audio+video', show: '' })).times[0].missed, []);
  env.app.cfg.set({ vschedules: [{ id: 'f', name: 'Film', times: ['16:30'], repeat: 'daily', songs: [{ path: env.films[0], name: 'v1' }], after: 'stop', enabled: true }] });
  await env.go(day(16, 30)); assert.equal(env.is(), 'audio+video'); assert.ok(await until(() => env.app.player.playing)); assert.equal(env.app.player.cur().name.replace(/\.mp4$/, ''), 'v1'); await env.off();
});

test('no clock chip: internet time is waited for a little at power-on; without it, what was on when the Pi went off stays until the clock is right', async () => {
  const root = await (await first(day(16, 0))).off(); let right = false;
  const clock = async () => ({ available: true, synced: right }), late = (ms) => async () => { await wait(ms); right = true; return { ok: true, synced: true, msg: '' }; };
  // internet time comes at once: the right parts from the start
  let env = await on(day(17, 0), { root, clock, sync: late(5), boot: 2000 }); assert.equal(env.is(), 'video+display'); assert.deepEqual(Object.keys(env.engines), []); await env.off();
  // it does not come: switched off in the time, so that stays — also when the wrong clock says it is over
  right = false; env = await on(day(22, 0), { root, clock, sync: async () => ({ ok: false, error: 'no' }) }); assert.equal(env.is(), 'video+display'); assert.equal((await env.H.profile()).clockWait, true); right = true; await env.app.tv.checkClock(); await env.go(day(22, 1)); assert.equal(env.is(), 'audio+display'); await env.off();
  // switched off before it: the usual one, and the time's as soon as the clock is right
  right = false; env = await on(day(16, 0, 32), { root, clock, sync: async () => ({ ok: false, error: 'no' }) }); assert.equal(env.is(), 'audio+display'); env.now = day(18, 0, 32); right = true; await env.app.times.tick(); assert.equal(env.is(), 'video+display'); await env.off();
  // a card tapped before the clock is right is a choice by hand: the end that passed while the Pi was off does not undo it
  right = false; const d = await first(day(16, 0)); await d.H.profileTimeDefault({ profile: 'audio+display', show: 'videos' }); const r2 = await d.off();
  env = await on(day(16, 5), { root: r2, clock, sync: async () => ({ ok: false, error: 'no' }) }); await env.H.profileSet({ profile: 'video' }); env.now = day(23, 0); right = true; await env.app.times.tick(); assert.equal(env.is(), 'video'); await env.go(day(21, 30, 32)); assert.equal(env.is(), 'audio+display'); await env.off();
  // no timed changes: nothing is waited for
  right = false; const t0 = Date.now(); env = await on(day(17, 0), { profile: 'audio+display', clock, sync: late(5000), boot: 4000 }); assert.ok(Date.now() - t0 < 3000); await env.off();
});

test('the audio player only as usual: a time puts a picture on the HDMI port, and it is dark again after it', async () => {
  const env = await on(day(16, 0), { profile: 'audio', up: 9999 }); assert.equal(env.tv(), 'off'); await save(env, {}); await env.go(day(17, 0)); assert.equal(env.tv(), 'youtube'); await env.go(day(21, 30)); assert.equal(env.is(), 'audio'); assert.equal(env.tv(), 'off');
  await env.H.profileSet({ profile: 'audio+display' }); assert.notEqual(env.tv(), 'off', 'the screen comes back with the next choice that has one'); await env.off();
});

test('what can be saved, and what is said; on / off, change, delete — each counts at once', async () => {
  const env = await first(day(17, 0), []), H = env.H, no = async (x) => { const r = await H.profileTimeSave({ ...EVENING, ...x }); assert.equal(r.ok, false, JSON.stringify(x)); return r.error; };
  assert.match(await no({ from: '' }), /start time/); assert.match(await no({ until: '25:00' }), /end time/); assert.match(await no({ until: '16:30' }), /same as the start/); assert.match(await no({ profile: 'all' }), /what this Pi does/); assert.match(await no({ profile: 'audio+display' }), /does not have YouTube link/); assert.match(await no({ link: 'x' }), /YouTube link/);
  assert.match(await no({ repeat: 'days', days: [] }), /one day/); assert.match(await no({ repeat: 'date', date: '2026-02-31' }), /date/); assert.match(await no({ repeat: 'date', date: '2026-12-01' }), /passed already/); assert.match(await no({ id: 'nope' }), /not found/);
  const r = await save(env, {}); assert.equal(env.is(), 'video+display', 'it is 17:00: on at once'); assert.match(await no({ from: '21:00', until: '22:00' }), /same time as 16:30 – 21:30 Video player \+ Display \(every day\)/); assert.match(await no({ from: '21:00', until: '02:00', repeat: 'days', days: [0] }), /same time/);
  await H.profileTimeSave({ ...EVENING, id: r.id, link: YT2 }); assert.equal(env.app.tv.opts().ytLink, YT2); await H.profileTimeSave({ ...EVENING, id: r.id, until: '17:00' }); assert.equal(env.is(), 'audio+display'); await H.profileTimeSave({ ...EVENING, id: r.id }); assert.equal(env.is(), 'video+display');
  await H.profileTimeEnable({ id: r.id, enabled: false }); assert.equal(env.is(), 'audio+display'); assert.equal(env.tv(), 'slideshow'); await H.profileTimeEnable({ id: r.id, enabled: true }); assert.equal(env.is(), 'video+display'); await H.profileTimeDelete({ id: r.id }); assert.equal(env.is(), 'audio+display'); assert.deepEqual((await H.profile()).times, []);
  // AM / PM as the player shows its times
  await env.app.audio.handlers.clock12({ on: true }); const p = await save(env, { from: '18:30' }); assert.equal(p.times[0].span, '6:30 PM – 9:30 PM');
  // the PIN of the section
  await H.modeLockSet({ pin: '2468' }); for (const [n, x] of [['profileTimeSave', { ...EVENING, id: p.id }], ['profileTimeDelete', { id: p.id }], ['profileTimeEnable', { id: p.id, enabled: false }], ['profileTimeDefault', { profile: 'audio' }]]) { const a = await H[n](x); assert.deepEqual([a.ok, a.needPin], [false, true], n); }
  assert.equal((await H.profileTimeEnable({ id: p.id, enabled: false, pin: '2468' })).ok, true); assert.equal((await H.profileTimeBack({})).needPin, true); await env.go(day(19, 0)); assert.equal(env.is(), 'audio+display'); await H.profileTimeEnable({ id: p.id, enabled: true, pin: '2468' }); assert.equal(env.is(), 'video+display', 'a time itself needs no PIN'); await env.off();
});

test('the TV Scheduler’s own times go before what a timed change shows, and it is back after them', async () => {
  const env = await first(day(16, 0)); assert.equal((await env.app.tv.schedSave({ from: '18:00', until: '18:30', show: 'slideshow', repeat: 'daily' })).ok, true);
  await env.go(day(17, 0)); assert.equal(env.app.tv.live().mode, 'youtube'); await env.go(day(18, 10)); assert.equal(env.app.tv.live().mode, 'slideshow'); await env.go(day(18, 30)); assert.equal(env.app.tv.live().mode, 'youtube'); await env.off();
});

test('both pages have the same part under the five cards', async () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['web/index.html', 'audio/web/index.html']) { assert.ok(read(f).includes('<script src="/profile-times.js"></script>'), f); assert.ok(read(f).includes('href="/profile-times.css"'), f); }
  assert.match(read('web/index.html'), /<div id="profTimes"><\/div>/); for (const f of ['web/settings.js', 'web/chrome.js']) { assert.match(read(f), /BkTimes\.mount\(/, f); assert.match(read(f), /BkTimes\.render\(PROF\)/, f); }
  const js = read('web/profile-times.js'); for (const n of ['Save', 'Delete', 'Enable', 'Back', 'Default']) assert.ok(js.includes(`'profileTime${n}'`), n);
});

test('the audio player’s own schedule at the very minute it comes back plays', async () => {
  const env = await first(day(16, 0), [{}]); const f = env.songs[1];
  const r = await env.app.audio.handlers.scheduleSave({ item: { name: 'Night', times: ['21:30'], repeat: 'daily', songs: [{ path: f, name: 'b' }], after: 'stop', enabled: true } }); assert.ok(r && r.ok !== false, JSON.stringify(r));
  await env.go(day(17, 0)); assert.equal(env.is(), 'video+display'); await env.go(day(21, 30)); assert.equal(env.is(), 'audio+display');
  const P = env.app.audio.player; assert.ok(await until(() => P.playing), 'it plays'); assert.equal(P.S.queue[P.S.current].path, f); await env.off();
});

test('a time of today that is over does not stand in the way of a new one at the same hours; one still to come does', async () => {
  const env = await first(day(9, 26), [{ from: '09:27', until: '09:30', repeat: 'today' }]); await env.go(day(9, 28)); assert.equal(env.is(), 'video+display');
  assert.equal((await env.H.profileTimeSave({ ...EVENING, from: '09:28', until: '10:00' })).ok, false); await env.go(day(9, 30));
  await save(env, { from: '09:28', until: '10:00' }); assert.equal(env.is(), 'video+display'); assert.equal((await env.H.profile()).times.length, 2); await env.off();
});
