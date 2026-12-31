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

// ---- every TV option in a time, ticked under its card or not (1.7.1) ----
const LOOPS = { displayModes: { 'audio+display': ['videos'], 'video+display': ['youtube'] } };        // (as on the Pi it was asked for)
const ticked = (env) => env.app.cfg.get('displayModes');

test('a time may show a mode that is not ticked: tomorrow at 17:00 the slideshow in Video player + Display; the ticks stay as they were', async () => {
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }); assert.equal(env.tv(), 'videos');
  assert.equal((await env.H.profileTimeDefault({ profile: 'audio+display', show: 'videos' })).ok, true);
  await save(env, { from: '16:30', until: '21:30', repeat: 'today' }); await save(env, { from: '17:00', until: '18:00', show: 'slideshow', link: '', repeat: 'date', date: '2027-01-01' });
  assert.equal(env.tv(), 'videos', 'saving changes nothing on the TV'); assert.equal(env.is(), 'audio+display'); assert.deepEqual(ticked(env), LOOPS.displayModes);
  // today: YouTube, then the default
  await env.go(day(16, 30)); assert.deepEqual([env.is(), env.tv(), env.app.tv.opts().ytLink], ['video+display', 'youtube', YT]);
  await env.go(day(21, 30)); assert.deepEqual([env.is(), env.tv()], ['audio+display', 'videos']);
  // tomorrow
  await env.go(day(16, 59, 32)); assert.equal(env.is(), 'audio+display');
  await env.go(day(17, 0, 32)); assert.deepEqual([env.is(), env.tv()], ['video+display', 'slideshow']);
  let r = await env.H.profile(); assert.deepEqual(r.tvModes, ['queue', 'youtube', 'slideshow'], 'for its time it is there like the ticked ones'); assert.deepEqual(ticked(env), LOOPS.displayModes);
  assert.equal(r.profiles.find(p => p.id === 'video+display').choices.find(c => c.id === 'slideshow').on, false, 'the chip is not ticked');
  await env.app.applyProfile(); assert.equal(env.tv(), 'slideshow', 'it stays');
  // …also when the Pi is switched on in the middle of it
  const root = await env.off(), e = await on(day(17, 20, 32), { root }); assert.deepEqual([e.is(), e.tv()], ['video+display', 'slideshow']);
  await e.go(day(18, 0, 32)); assert.deepEqual([e.is(), e.tv()], ['audio+display', 'videos']); assert.deepEqual(ticked(e), LOOPS.displayModes);
  assert.equal((await e.H.profileSet({ profile: 'video+display' })).ok, true); r = await e.H.profile(); assert.deepEqual(r.tvModes, ['queue', 'youtube'], 'afterwards as ticked'); await e.off();
});

test('another choice of the ticks while such a time is on is saved as chosen — without the mode of the time', async () => {
  const env = await on(day(16, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }); await save(env, { show: 'slideshow', link: '' }); await env.go(day(16, 30)); assert.equal(env.tv(), 'slideshow');
  assert.equal((await env.H.profileModes({ profile: 'audio+display', tiles: ['videos', 'pictures'] })).ok, true); assert.deepEqual(ticked(env), { 'audio+display': ['pictures', 'videos'], 'video+display': ['youtube'] });
  assert.equal((await env.H.profileModes({ profile: 'video+display', tiles: ['youtube', 'pictures'] })).ok, true); assert.deepEqual(ticked(env)['video+display'], ['pictures', 'youtube']); assert.equal(env.tv(), 'slideshow', 'the time goes on'); await env.off();
});

test('the default shows a mode that is not ticked: it is ticked when it is saved, and again when the Pi comes back to it', async () => {
  const env = await on(day(16, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS });
  const r = await env.H.profileTimeDefault({ profile: 'audio+display', show: 'slideshow' }); assert.match(r.msg, /ticked under its card too/); assert.deepEqual(ticked(env)['audio+display'], ['videos', 'slideshow']); assert.equal(env.tv(), 'videos', 'the TV stays as it is');
  await save(env, {}); await env.go(day(16, 30)); await env.H.profileModes({ profile: 'audio+display', tiles: ['videos'] });
  await env.go(day(21, 30)); assert.deepEqual([env.is(), env.tv()], ['audio+display', 'slideshow']); assert.deepEqual(ticked(env)['audio+display'], ['videos', 'slideshow']); await env.off();
});

test('what a time needs is made ready before it: the TV and the music stay as they are, nothing starts', async () => {
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }), { app, H } = env, films = env.films;
  await app.library.load([{ path: path.join(env.root, 'videos'), enabled: true }]); await until(() => app.library.folders.every(f => !f.scanning)); const seq = app.tv.cur && app.tv.cur.name;
  // the video queue, while the video player is off: only its list
  assert.match((await H.add({ paths: [films[0]] })).error, /switched off/); assert.match((await H.play({ id: 'x', prepare: true })).error, /switched off/); assert.match((await H.clear({ prepare: true })).error, /switched off/);
  assert.deepEqual((await H.search({ q: 'v', prepare: true })).items.map(x => path.basename(x.path)).sort(), ['v1.mp4', 'v2.mp4']);
  assert.equal((await H.add({ paths: films, how: 'now', prepare: true })).added, 2); assert.equal((await H.youtube({ text: YT, how: 'now', prepare: true })).added, 1);
  let q = await H.queue({ prepare: true }); assert.equal(q.items.length, 3); assert.equal((await H.remove({ ids: [q.items[2].id], prepare: true })).ok, true); await settle();
  assert.deepEqual([env.is(), env.tv(), app.player.playing], ['audio+display', 'videos', false]); assert.equal(app.tv.cur && app.tv.cur.name, seq);
  // the slideshow's settings
  assert.equal((await H.tvSet({ slideSecs: 20, slideOrder: 'shuffle' })).ok, true); assert.deepEqual([env.tv(), app.tv.opts().slideSecs], ['videos', 20]);
  // kept over a restart, and played at the time
  await save(env, { profile: 'video', show: 'play', link: '' }); const root = await env.off(), e = await on(day(16, 29), { root, up: 9999 }); assert.equal((await e.H.queue({ prepare: true })).items.length, 2);
  await e.go(day(16, 30)); assert.equal(e.is(), 'video'); assert.ok(await until(() => e.app.player.playing), 'the queue plays'); assert.equal(e.app.player.cur().path, films[0]); await e.off();
});

test('a video for the queue is sent while the video player is off — only from the editor of the times', async () => {
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999 }), k = env.app.cfg.get('remoteKey') || env.app.ctx.getKey(), dir = path.join(env.root, 'videos');
  const send = (x) => fetch(`http://127.0.0.1:${env.app.port}/api/upload?dir=${encodeURIComponent(dir)}&name=new.mp4${x}`, { method: 'POST', headers: { 'X-Key': k, 'Sec-Fetch-Site': 'same-origin' }, body: 'film' }).then(r => r.json());
  assert.match((await send('')).error, /switched off/); const r = await send('&prepare=1'); assert.equal(r.ok, true, r.error); assert.ok(fs.existsSync(path.join(dir, 'new.mp4')));
  assert.equal((await env.H.add({ paths: [r.path], prepare: true })).added, 1); assert.equal(env.is(), 'audio+display'); await env.off();
});

// the editor itself (web/profile-times.js), in a page of a few lines: what it draws, and what it does with a choice
function editor(P, answers = {}) {
  const vm = require('vm'), on = {}, sent = [], some = () => ({ innerHTML: '', textContent: '', dataset: {}, contains: () => false, querySelector: () => null }), el = some(), parts = { '[data-pt-content]': el, '[data-pt-songs]': some(), '[data-pt-sound]': some(), '[data-pt-soundnote]': some(), '[data-pt-saved]': some(), '[data-f="link"]': { value: '' }, '[data-f="saved"]': { value: '' }, '.pt-err': some() };
  const box = { innerHTML: '', offsetParent: 1, classList: { add() {} }, addEventListener: (n, f) => { (on[n] = on[n] || []).push(f); }, querySelector: (s) => parts[s] || null };
  const w = { document: { hidden: false, activeElement: null, body: {} }, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, console, encodeURIComponent }; w.window = w;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/profile-times.js'), 'utf8'), w);
  w.BkTimes.mount(box, { post: async (n, b) => { sent.push([n, JSON.parse(JSON.stringify(b))]); return answers[n] || { ok: true, ...P }; }, pin: async () => null, confirm: async () => true, say() {}, changed() {}, reload() {}, key: () => 'k', token: () => '' }); w.BkTimes.render(P);
  const fire = (n, t) => (on[n] || []).forEach(f => f({ type: n, target: t, preventDefault() {} }));
  return { box, el, home: (h) => w.BkTimes.home(h.el, h.host), songs: parts['[data-pt-songs]'], sound: parts['[data-pt-sound]'], note: parts['[data-pt-soundnote]'], saved: parts['[data-pt-saved]'], linkBox: parts['[data-f="link"]'], savedBox: parts['[data-f="saved"]'], sent, click: (d) => { const b = { dataset: d, closest: (s) => (/button/.test(s) ? b : null) }; fire('click', b); }, pick: (d, value) => fire('change', { dataset: d, value, matches: () => true }) };
}
test('the editor: every TV option is offered whichever card is chosen; one the card lacks changes the card, and says so', async () => {
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }), P = await env.H.profile(), tv = await env.H.tv(); await env.off();
  const shows = (h) => [...h.slice(h.indexOf('data-f="show"')).split('</select>')[0].matchAll(/value="(\w*)"/g)].map(m => m[1]).filter(Boolean).sort(), chosen = (h, f) => (/value="([^"]*)" selected/.exec(h.slice(h.indexOf(`data-f="${f}"`)).split('</select>')[0]) || [])[1];
  const all = ['pictures', 'play', 'queue', 'slideshow', 'videos', 'youtube'];
  for (const p of ['audio', 'video', 'audio+display', 'video+display', 'audio+video']) { const e = editor(P, { tv }); e.click({ pt: 'add' }); e.pick({ f: 'profile' }, p); assert.deepEqual(shows(e.box.innerHTML), all, p); assert.equal(chosen(e.box.innerHTML, 'profile'), p); }
  const goes = { 'video youtube': 'video+display', 'video slideshow': 'video+display', 'audio slideshow': 'audio+display', 'audio youtube': 'video+display', 'audio play': 'audio+video', 'audio+display videos': 'audio+display', 'audio+display youtube': 'video+display', 'audio+display play': 'audio+video', 'audio+video pictures': 'audio+display', 'audio+video queue': 'audio+video', 'video+display slideshow': 'video+display' };
  for (const [k, to] of Object.entries(goes)) {
    const [p, s] = k.split(' '), e = editor(P, { tv }); e.click({ pt: 'add' }); e.pick({ f: 'profile' }, p); e.pick({ f: 'show' }, s); const h = e.box.innerHTML;
    assert.deepEqual([chosen(h, 'profile'), chosen(h, 'show')], [to, s], k); assert.equal(/class="pt-moved"/.test(h), p !== to, k); assert.equal(/data-f="link"/.test(h), s === 'youtube', k);
  }
  // example 2, as it is sent: tomorrow, the slideshow (not ticked: it says so)
  const e = editor(P, { tv }); e.click({ pt: 'add' }); e.pick({ f: 'profile' }, 'video+display'); e.pick({ f: 'show' }, 'slideshow'); assert.match(e.box.innerHTML, /Slideshow is not ticked under Video player \+ Display/);
  await wait(5); assert.match(e.el.innerHTML, /\+ Add pictures/); assert.match(e.el.innerHTML, /The TV stays as it is now/); assert.match(e.el.innerHTML, /data-ptf="slideSecs"/);
  e.pick({ f: 'from' }, '17:00'); e.pick({ f: 'until' }, '18:00'); e.click({ ptr: 'tomorrow' }); e.click({ pt: 'save' }); await wait(5);
  const s = e.sent.find(x => x[0] === 'profileTimeSave')[1]; assert.deepEqual([s.from, s.until, s.profile, s.show, s.repeat, s.date], ['17:00', '18:00', 'video+display', 'slideshow', 'date', '2027-01-01']);
  assert.ok(!e.sent.some(x => x[1] && (x[1].mode || x[1].enabled === true && x[0] === 'tvSet')), 'the TV is not asked to change');
});

// ---- the scheduled songs in a time of the video player: do they play · the sound card of that time ----
const USB = 'alsa/plughw:CARD=Device,DEV=0', HDMI = 'alsa/plughw:CARD=vc4hdmi0,DEV=0', CARDS = [{ id: USB, label: 'USB sound card' }, { id: HDMI, label: 'HDMI 0' }];
const SCHED = (songs, more = {}) => ({ 'audio.schedules': [{ id: 'x', name: 'Evening', times: ['17:30', '19:30'], repeat: 'daily', songs: songs.map(p => ({ path: p, name: path.basename(p, '.mp3') })), after: 'resume', card: 'main', volume: 80, enabled: true, ...more }] });
// (card: the audio player's · music: the first song plays, 40 seconds in)
async function songsOn(at, { root, up = 9999, card = USB, music = true, times = [], cfg = {} } = {}) {
  const engines = {}, dev = CARDS.map(c => ({ name: c.id, description: c.label }));
  const env = await on(at, { root, up, ...(root ? {} : { profile: 'audio+display' }), cfg: { 'audio.outputDeviceId': card, ...cfg }, audio: { engine: (n) => (engines[n] = new MockEngine(n, { devices: dev })), schedFade: 0.05 } });
  env.engines = engines; env.app.tv.devices = () => CARDS; env.P = () => env.app.audio.player; env.sound = () => { const s = env.app.tv.screen.sound; return s && s.device; };
  env.playing = () => { const p = env.music(); return p && p.playing ? p.S.queue[p.S.current].name.replace('__300s', '') : ''; }; env.quick = () => { const p = env.music(); if (p) p.fadeNow = () => 0.1; }; env.quick();
  if (!root) { await env.app.tv.set({ enabled: true, mode: 'videos', sound: 'tv' }); env.app.cfg.set(SCHED([env.songs[1]])); }
  for (const x of times) await save(env, x);
  if (music && !root) { await env.app.audio.handlers.add({ paths: [env.songs[0]] }); await env.app.audio.handlers.playAt({ i: 0, id: env.P().entryId(env.P().S.queue[0]) }); await until(() => env.P().playing); env.engines.main.advance(40); }
  // the scheduled song of that time plays, and ends
  env.song = async (t) => { env.app.tv.lent = {}; env.now = t; const ok = await until(() => env.playing() === 'b'); await env.app.tv.apply(); return ok; };
  env.ends = async () => { env.engines.main.advance(1e6); await until(() => env.playing() !== 'b'); await wait(30); env.app.tv.lent = {}; await env.app.tv.apply(); };
  return env;
}

test('“only the scheduled songs”: the music pauses and lets go of its card, each song plays at its time, then the music goes on from its place', async () => {
  const env = await songsOn(day(16, 0), { times: [{ songs: 'scheduled' }] }), { app } = env; assert.equal(env.playing(), 'a');
  await env.go(day(16, 30)); assert.equal(env.is(), 'video+display'); assert.equal(env.tv(), 'youtube'); assert.ok(app.audio.running, 'the audio player stays'); assert.equal(env.playing(), ''); assert.deepEqual(app.audio.soundInUse(), []); assert.match(env.toasts.at(-1), /until 21:30 · only the scheduled songs play$/);
  const r = await env.H.profile(); assert.deepEqual([r.features.audio, r.features.video, r.tiles[0].id, r.direct], [true, true, 'audio', null]); assert.deepEqual([r.times[0].plays.map(m => m.at), r.times[0].missed, r.times[0].asked], [['17:30', '19:30'], [], true]);
  await env.go(day(17, 0)); await wait(60); assert.equal(env.playing(), '', 'nothing by itself');
  assert.ok(await env.song(day(17, 30))); assert.equal(env.tv(), 'youtube'); await env.ends(); assert.equal(env.playing(), '', 'quiet again'); assert.deepEqual(app.audio.soundInUse(), []);
  assert.ok(await env.song(day(19, 30))); await env.ends();
  await env.go(day(21, 30)); assert.equal(env.is(), 'audio+display'); assert.ok(await until(() => env.playing() === 'a')); assert.ok(Math.abs(env.P().pos - 40) < 3, String(env.P().pos)); assert.equal(env.tv(), 'videos'); assert.equal((await env.H.profile()).timeNow, null); await env.off();
});

test('“they do not play” (also a time saved before this choice was there): the audio player is off; “the music goes on too”: nothing of it changes', async () => {
  for (const songs of ['off', undefined]) { const e = await songsOn(day(16, 0), { times: [{ songs }] }); await e.go(day(16, 30)); assert.equal(e.app.audio.running, false); const t = (await e.H.profile()).times[0]; assert.deepEqual([t.missed.map(m => m.at), t.plays, t.asked], [['17:30', '19:30'], [], songs === 'off']); await e.go(day(17, 30)); await wait(60); await e.go(day(21, 30)); e.quick(); assert.ok(await until(() => e.playing() === 'a')); await e.off(); }
  const env = await songsOn(day(16, 0), { times: [{ songs: 'all' }] }), vols = []; env.engines.main.setVolume = (v) => vols.push(v);
  await env.go(day(16, 30)); assert.equal(env.is(), 'video+display'); assert.equal(env.playing(), 'a'); assert.deepEqual(vols, [], 'no fade'); assert.match(env.toasts.at(-1), / · the music goes on$/);
  assert.ok(await env.song(day(17, 30))); await env.ends(); assert.ok(await until(() => env.playing() === 'a'), 'back to the music'); await env.go(day(21, 30)); assert.equal(env.playing(), 'a'); await env.off();
});

test('the sound cards: on the same one the video is silent only while a song plays; on two, both are heard', async () => {
  const same = await songsOn(day(16, 0), { card: HDMI, times: [{ songs: 'scheduled' }] }); await same.app.tv.apply(); assert.equal(same.sound(), null, 'the music has it');
  await same.go(day(16, 30)); same.app.tv.lent = {}; await same.app.tv.apply(); assert.equal(same.sound(), HDMI, 'the music let go of it'); assert.ok(await same.song(day(17, 30))); assert.equal(same.sound(), null); assert.match(same.app.tv.brief().soundNote, /^Muted while the music plays on “HDMI 0”/); await same.ends(); assert.equal(same.sound(), HDMI); await same.off();
  const two = await songsOn(day(16, 0), { times: [{ songs: 'scheduled' }] }); await two.go(day(16, 30)); await two.app.tv.apply(); assert.equal(two.sound(), HDMI); assert.ok(await two.song(day(17, 30))); assert.equal(two.sound(), HDMI, 'both are heard'); await two.off();
});

test('switched on in the middle of the time: it is quiet, the scheduled songs play, and music starts by itself afterwards only with “carry on playing”', async () => {
  for (const [boot, up, after] of [[false, 30, ''], [true, 30, 'a'], [false, 9999, 'a']]) {
    const env = await songsOn(day(16, 0), { times: [{ songs: 'scheduled' }], cfg: { 'audio.resumeOnBoot': boot } }); await env.go(day(17, 0)); const root = await env.off();
    const e = await songsOn(day(18, 0), { root, up }); assert.equal(e.is(), 'video+display'); assert.equal(e.tv(), 'youtube'); assert.ok(e.app.audio.running); await wait(40); assert.equal(e.playing(), '');
    assert.ok(await e.song(day(19, 30))); await e.ends(); assert.equal(e.playing(), ''); e.up = 9999; await e.go(day(21, 30)); if (after) assert.ok(await until(() => e.playing() === after)); else { await wait(80); assert.equal(e.playing(), '', 'a power-on does not start the music'); } await e.off();
  }
  // the audio player off in that time: the same after a power-on
  const env = await songsOn(day(16, 0), { times: [{ songs: 'off' }] }); await env.go(day(17, 0)); const root = await env.off(), e = await songsOn(day(18, 0), { root, up: 30 }); e.up = 9999; await e.go(day(21, 30)); await wait(80); assert.equal(e.is(), 'audio+display'); assert.equal(e.playing(), ''); await e.off();
});

test('the choice is changed while the time is on: at once, and the music still goes on afterwards; stopped or started by hand: that counts', async () => {
  const env = await songsOn(day(16, 0), { times: [{ songs: 'scheduled' }] }), set = async (songs) => { const t = (await env.H.profile()).times[0]; await save(env, { id: t.id, songs }); env.quick(); }; await env.go(day(17, 0));
  await set('off'); assert.equal(env.app.audio.running, false); assert.equal(env.is(), 'video+display'); await set('scheduled'); assert.ok(env.app.audio.running); await wait(40); assert.equal(env.playing(), ''); assert.ok(await env.song(day(17, 30)));
  await set('off'); assert.equal(env.app.audio.running, false); await set('all'); assert.ok(await until(() => env.playing() === 'a'), 'the music, from its place'); assert.ok(Math.abs(env.P().pos - 40) < 3, String(env.P().pos)); await set('scheduled'); assert.equal(env.playing(), '');
  assert.equal(env.app.tv.opts().ytLink, YT); await env.go(day(21, 30)); assert.ok(await until(() => env.playing() === 'a'));
  // by hand: Stop — it stays silent afterwards; Play — it plays on, and through the end
  await env.go(day(16, 30, 32)); assert.equal(env.playing(), ''); env.app.audio.handlers.cmd({ name: 'stop' }); await env.go(day(21, 30, 32)); await wait(60); assert.equal(env.playing(), '');
  await env.go(day(16, 30, 33)); env.app.audio.handlers.cmd({ name: 'play' }); assert.ok(await until(() => env.playing() === 'a')); await env.go(day(21, 30, 33)); assert.equal(env.playing(), 'a'); await env.off();
});

test('a schedule that ends with “stop”: the music does not come back after the time; a queue song with its own set time does not play in it', async () => {
  const env = await songsOn(day(16, 0), { times: [{ songs: 'scheduled' }] }); env.app.cfg.set(SCHED([env.songs[1]], { after: 'stop' })); await env.go(day(16, 30)); assert.ok(await env.song(day(17, 30))); await env.ends(); await env.go(day(21, 30)); await wait(80); assert.equal(env.playing(), ''); await env.off();
  const q = await songsOn(day(16, 0), { music: false }), at = day(18, 5).getTime(); await q.app.audio.handlers.add({ paths: [q.songs[0]] }); q.app.cfg.set({ 'audio.queueTiming': [{ k: 0, p: q.songs[0], at }] });
  let t = (await save(q, { songs: 'scheduled' })).times[0]; assert.deepEqual([t.plays.map(m => m.at), t.missed.map(m => `${m.at} ${m.what}`)], [['17:30', '19:30'], ['18:05 queue']]); t = (await save(q, { id: t.id, songs: 'all' })).times[0]; assert.deepEqual([t.plays.length, t.missed.length], [3, 0]);
  await q.app.audio.player.setQuiet(true); const e = q.app.audio.player.S.queue[0]; e.playAt = Date.now() - 1000; q.app.audio.player.clockOk = () => true; q.app.audio.player.atTick(); await wait(40); assert.equal(q.playing(), ''); assert.ok(e.playAt); await q.off();
});

test('the TV’s sound card of a time: for its time only — afterwards, and after a power-on, the card of the settings again', async () => {
  const env = await songsOn(day(16, 0), { music: false, times: [{ songs: 'off', sound: USB }] }), { app } = env; await app.tv.apply(); assert.equal(env.sound(), HDMI); let t = (await env.H.profile()).times[0]; assert.deepEqual([t.sound, t.soundName, t.soundLabel], [USB, 'USB sound card', 'Sound from USB sound card']);
  await env.go(day(16, 30)); await app.tv.apply(); assert.equal(env.sound(), USB); assert.equal(app.tv.opts().sound, 'tv', 'the setting itself is not touched'); assert.deepEqual((await env.H.tv()).soundTimed, { sound: USB, soundName: 'USB sound card', until: '21:30' });
  assert.match((await env.H.tvSet({ sound: 'default' })).msg, /from 21:30 on: the timed change that is on uses “USB sound card”/); assert.equal(env.sound(), USB); await env.H.tvSet({ sound: 'tv' });
  const root = await env.off(), e = await songsOn(day(18, 0), { root, up: 30 }); await e.app.tv.apply(); assert.equal(e.sound(), USB, 'switched on in it'); await e.go(day(21, 30)); await e.app.tv.apply(); assert.equal(e.sound(), HDMI, 'its end'); assert.equal((await e.H.tv()).soundTimed, null); assert.equal(e.app.tv.opts().sound, 'tv');
  // off in the middle of the next one, on after its end; changed while it is on; none at all; not connected; pictures have no sound
  await e.go(day(17, 0, 32)); await e.app.tv.apply(); assert.equal(e.sound(), USB); const root2 = await e.off(), n = await songsOn(day(22, 0, 32), { root: root2, up: 30 }); await n.app.tv.apply(); assert.equal(n.sound(), HDMI, 'off when it ended');
  await n.go(day(17, 0, 33)); t = (await n.H.profile()).times[0]; await save(n, { id: t.id, sound: 'off' }); await n.app.tv.apply(); assert.equal(n.sound(), null); assert.equal(n.app.tv.brief().sound, false); await save(n, { id: t.id, sound: '' }); await n.app.tv.apply(); assert.equal(n.sound(), HDMI); assert.equal((await n.H.profile()).times[0].sound, undefined);
  assert.equal((await n.H.profileTimeSave({ ...EVENING, id: t.id, sound: 'alsa/plughw:CARD=Nope' })).ok, false); await save(n, { id: t.id, sound: USB }); n.app.tv.devices = () => CARDS.slice(1); assert.equal((await save(n, { id: t.id, sound: USB })).times[0].soundName, 'USB sound card', 'unplugged for now: kept'); assert.equal((await save(n, { id: t.id, show: 'pictures', link: '', sound: USB })).times[0].sound, undefined); await n.off();
});

test('the TV’s sound on the card of the songs, for that time: silent while a song plays, then heard again', async () => {
  const env = await songsOn(day(16, 0), { times: [{ songs: 'scheduled', sound: USB }] }); await env.go(day(16, 30)); env.app.tv.lent = {}; await env.app.tv.apply(); assert.equal(env.sound(), USB); assert.ok(await env.song(day(17, 30))); assert.equal(env.sound(), null); await env.ends(); assert.equal(env.sound(), USB); await env.go(day(21, 30)); env.app.tv.lent = {}; await env.app.tv.apply(); assert.equal(env.sound(), HDMI); assert.ok(await until(() => env.playing() === 'a')); await env.off();
});

test('for the editor: what is scheduled in a time that is not saved yet, and the sound cards; without an answer it is not saved', async () => {
  const env = await songsOn(day(16, 0), { music: false }), look = (x) => env.H.profileTimeLook({ ...EVENING, ...x }), list = (r) => r.songs.map(s => `${s.at} ${s.name} ${s.card} ${s.same}`);
  let r = await look(); assert.deepEqual([r.off, list(r), r.tv], [true, ['17:30 Evening USB sound card false', '19:30 Evening USB sound card false'], 'HDMI 0']); assert.equal(r.sound.usual, 'HDMI 0'); assert.deepEqual(r.sound.list, CARDS);
  assert.deepEqual((await look({ sound: USB })).songs.map(s => s.same), [true, true]); assert.equal((await look({ until: '18:00' })).songs.length, 1); assert.equal((await look({ from: '20:00' })).songs.length, 0); assert.equal((await look({ profile: 'audio+video' })).off, false); assert.equal((await look({ from: '', days: 'x', repeat: 'date' })).songs.length, 0); assert.equal((await look({ show: 'pictures' })).sound, undefined);
  env.app.cfg.set(SCHED([env.songs[1]], { card: HDMI })); r = await look(); assert.deepEqual(list(r).slice(0, 1), ['17:30 Evening HDMI 0 true'], 'a schedule with its own card');
  assert.equal(env.app.times.items().length, 0); r = await env.H.profileTimeSave({ ...EVENING, ask: true }); assert.deepEqual([r.ok, r.ask, env.app.times.items().length], [false, true, 0]); assert.equal((await env.H.profileTimeSave({ ...EVENING, ask: true, songs: 'scheduled' })).ok, true); await env.off();
});

test('the editor asks: do the scheduled songs play — and offers the sound card; Save waits for the answer', async () => {
  const env = await songsOn(day(16, 0), { music: false }), P = await env.H.profile(), tv = await env.H.tv(), A = await env.H.profileTimeLook(EVENING), S = await env.H.profileTimeLook({ ...EVENING, sound: USB }); await env.off();
  const open = async (a = A) => { const e = editor(P, { tv, profileTimeLook: a }); e.click({ pt: 'add' }); e.pick({ f: 'link' }, YT); await wait(5); return e; }, saved = (e) => e.sent.filter(x => x[0] === 'profileTimeSave').map(x => x[1]);
  let e = await open(); assert.match(e.songs.innerHTML, /Should the scheduled songs play in this time\?/); assert.match(e.songs.innerHTML, /Scheduled then: 17:30 Evening, 19:30 Evening/); assert.match(e.songs.innerHTML, /Both are heard at the same time/); assert.equal(/ checked/.test(e.songs.innerHTML), false); assert.equal((e.songs.innerHTML.match(/type="radio"/g) || []).length, 3);
  assert.match(e.sound.innerHTML, /Sound from <select data-f="sound"><option value="" selected>The default sound card — HDMI 0<\/option>.*USB sound card.*No sound/);
  e.click({ pt: 'save' }); await wait(5); assert.deepEqual(saved(e), []); assert.match(e.box.innerHTML, /Choose whether the scheduled songs play in this time/);
  e.pick({ f: 'songs' }, 'scheduled'); e.pick({ f: 'sound' }, USB); await wait(5); assert.equal(e.sent.filter(x => x[0] === 'profileTimeLook').at(-1)[1].sound, USB); assert.match(e.note.innerHTML, /For this time only\. Afterwards the sound comes from the default sound card again \(HDMI 0\)/); e.click({ pt: 'save' }); await wait(5); const s = saved(e)[0]; assert.deepEqual([s.songs, s.sound, s.ask, s.show], ['scheduled', USB, true, 'youtube']);
  assert.match((await open(S)).songs.innerHTML, /Same sound card as the TV \(USB sound card\): while a song plays, the video goes on without its sound/);
  // nothing scheduled in it: no answer is needed; the audio player is part of it: no question
  e = await open({ ...A, songs: [] }); assert.match(e.songs.innerHTML, /Nothing is scheduled in it right now/); e.click({ pt: 'save' }); await wait(5); assert.equal(saved(e)[0].songs, undefined); assert.equal((await open({ ...A, off: false, songs: [] })).songs.innerHTML, '');
  // the list: what plays, what does not, and that it can be chosen
  const row = (t) => { const b = editor({ ...P, times: [{ id: 'i', span: '16:30 – 21:30', label: 'V', when: 'every day', next: 'x', plays: [], missed: [], ...t }] }).box.innerHTML; return b.slice(b.indexOf('pt-row')); }, m = [{ at: '17:30', name: 'Evening', what: 'song' }];
  assert.match(row({ missed: m, asked: false }), /will not play: 17:30 Evening\. Tap Edit to choose/); assert.equal(/Tap Edit/.test(row({ missed: m, asked: true })), false); assert.match(row({ plays: m, songs: 'scheduled', soundLabel: 'Sound from X' }), /Sound from X.*These play in this time: 17:30 Evening/s);
});

test('the YouTube link of a time: pasted, or chosen from the live links saved on this Pi — the links played before are not offered', async () => {
  const CH = 'https://www.youtube.com/@awakeningtv/live', CH2 = 'https://www.youtube.com/@peaceofmindtv/live', OLD = 'https://www.youtube.com/watch?v=playedbefor';
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }), none = await env.H.profile(); env.app.cfg.set({ tv: { ...env.app.cfg.get('tv'), ytLinks: [{ link: OLD, title: 'LIVE: played before' }, { link: CH, title: 'LIVE: the title of one day' }] } });
  assert.deepEqual(none.live, []); assert.equal((await env.H.ytChannelSave({ url: 'youtube.com/@awakeningtv/live', name: 'Awakening <TV>' })).ok, true); assert.equal((await env.H.ytChannelSave({ url: CH2, name: 'Peace of Mind' })).ok, true);
  const P = await env.H.profile(), A = await env.H.profileTimeLook(EVENING), tv = await env.H.tv(); assert.deepEqual(P.live, [{ link: CH, title: 'Awakening <TV> — live' }, { link: CH2, title: 'Peace of Mind — live' }]); assert.deepEqual(A.live, P.live); assert.equal(P.links, undefined);
  const open = (p, a) => { const e = editor(JSON.parse(JSON.stringify(p)), { tv, ...(a ? { profileTimeLook: a } : {}) }); e.click({ pt: 'add' }); e.pick({ f: 'profile' }, 'video+display'); e.pick({ f: 'show' }, 'youtube'); return e; }, sent = (e) => e.sent.filter(x => x[0] === 'profileTimeSave').map(x => x[1]).at(-1);
  // none saved yet: it says so, and where they are saved; one saved meanwhile is there without opening the window again
  let e = open(none, A); assert.match(e.box.innerHTML, /From saved live links <select data-f="saved" disabled>.*None saved on this Pi yet/); assert.match(e.box.innerHTML, /Settings › YouTube › Live channels/); assert.equal(/played before/.test(e.box.innerHTML), false); await wait(5); assert.match(e.saved.innerHTML, /<option value="0">Awakening &lt;TV&gt; — live<\/option><option value="1">Peace of Mind — live/);
  // chosen: it stands in the link's box, and is saved with its name
  e = open(P, { ...A, songs: [] }); assert.match(e.box.innerHTML, /<option value="">Choose one…<\/option><option value="0">Awakening/); assert.equal(/LIVE: /.test(e.box.innerHTML), false); e.pick({ f: 'saved' }, '1'); assert.deepEqual([e.linkBox.value, e.savedBox.value], [CH2, '1']); await wait(5); e.click({ pt: 'save' }); await wait(5); assert.deepEqual([sent(e).link, sent(e).title, 'saved' in sent(e)], [CH2, 'Peace of Mind — live', false]);
  // “Choose one…” takes nothing away; a pasted link of its own: nothing is chosen; a pasted live page that is saved: it is the chosen one
  e = open(P, { ...A, songs: [] }); e.pick({ f: 'saved' }, '0'); e.pick({ f: 'saved' }, ''); assert.deepEqual([e.linkBox.value, e.savedBox.value], [CH, '0']); e.pick({ f: 'link' }, YT); assert.equal(e.savedBox.value, ''); await wait(5); e.click({ pt: 'save' }); await wait(5); assert.deepEqual([sent(e).link, sent(e).title], [YT, '']);
  e = open(P, { ...A, songs: [] }); e.pick({ f: 'link' }, ' youtube.com/@peaceofmindtv/live/ '); assert.equal(e.savedBox.value, '1');
  // on the Pi: the name of the saved link, not the title it once had; opened again it is the chosen one; removed from the list the time still has it
  const r = await env.H.profileTimeSave({ ...EVENING, link: 'youtube.com/@awakeningtv/live' }); assert.equal(r.ok, true, r.error); assert.deepEqual([r.times[0].link, r.times[0].showLabel], [CH, 'YouTube: Awakening <TV> — live']);
  e = editor({ ...r, live: P.live }, { tv }); e.click({ pt: 'edit' }); await env.go(day(17, 0)); assert.equal(env.tv(), 'youtube'); assert.equal(env.app.tv.opts().ytLink, CH);
  env.app.cfg.set({ tv: { ...env.app.cfg.get('tv'), ytTitle: 'LIVE: what it is called today', ytLinks: [{ link: CH, title: 'LIVE: what it is called today' }] } }); assert.equal((await env.H.profile()).times[0].showLabel, 'YouTube: Awakening <TV> — live', 'the saved name stays while it plays');
  assert.equal((await env.H.ytChannelDelete({ url: CH })).ok, true); assert.equal((await env.H.profile()).times[0].link, CH); assert.deepEqual((await env.H.profile()).live.map(l => l.link), [CH2]); await env.off();
});

test('Home says what runs now or is set for later, with Edit; open pages hear of it at once', async () => {
  const env = await on(day(12, 0), { profile: 'audio+display', up: 9999, cfg: LOOPS }), status = async () => { const r = await fetch(`http://127.0.0.1:${env.app.port}/api/status`, { headers: { 'X-Key': env.app.cfg.get('remote').key, Referer: `http://127.0.0.1:${env.app.port}/` } }); return (await r.json()).timesV; }, none = await env.H.profile(), tv = await env.H.tv(), seen = [];
  assert.equal(await status(), ''); await env.H.profileTimeSave({ ...EVENING, repeat: 'today' }); seen.push(await status()); const set = await env.H.profile();
  await env.H.profileTimeSave({ ...EVENING, from: '22:00', until: '23:00', repeat: 'days', days: [6] }); await env.H.profileTimeSave({ ...EVENING, from: '14:00', until: '15:00', repeat: 'date', date: '2027-01-01' }); seen.push(await status()); const three = await env.H.profile();
  await env.go(day(17, 0)); seen.push(await status()); const runs = await env.H.profile(); await env.H.profileSet({ profile: 'audio+display' }); seen.push(await status()); const aside = await env.H.profile(); await env.go(day(21, 40)); seen.push(await status()); const over = await env.H.profile(); await env.off();
  assert.equal(new Set(seen).size, seen.length, 'another sign after every change'); assert.ok(seen.every(Boolean));
  const home = (p) => { const e = editor(p, { tv, profileTimeLook: { ok: true, off: true, songs: [] }, profileTimeSave: { ok: true, ...p } }), h = { innerHTML: '', hidden: true, classList: { add() {} }, addEventListener: (n, f) => { h.on = f; }, contains: () => false, querySelectorAll: () => [] }, did = []; e.home({ el: h, host: { open: () => did.push('open'), close: () => did.push('close') } }); const press = (a, id) => { const row = { dataset: { id } }, b = { dataset: { pt: a }, closest: (s) => (s === '[data-pt]' ? b : id ? row : null) }; h.on({ target: b }); }; return { e, h, did, press }; };
  let x = home(none); assert.deepEqual([x.h.hidden, x.h.innerHTML], [true, '']);
  x = home(set); assert.equal(x.h.hidden, false); assert.match(x.h.innerHTML, /<b>Timed change set: today 16:30 – 21:30<\/b>/); assert.match(x.h.innerHTML, /Video player \+ Display — YouTube: /); assert.equal((x.h.innerHTML.match(/data-pt="edit"/g) || []).length, 1);
  // Edit: Settings opens with that very time, and closes when it is saved or cancelled; opened in Settings itself, it stays open
  x.press('edit', set.times[0].id); assert.deepEqual(x.did, ['open']); assert.match(x.e.box.innerHTML, /Change the time/); assert.match(x.e.box.innerHTML, /data-f="from" value="16:30"/); await wait(5); x.e.click({ pt: 'save' }); await wait(5); assert.deepEqual(x.did, ['open', 'close']); assert.equal(x.e.sent.find(s => s[0] === 'profileTimeSave')[1].id, set.times[0].id);
  x.press('edit', set.times[0].id); x.e.click({ pt: 'cancel' }); assert.deepEqual(x.did, ['open', 'close', 'open', 'close']); x.e.click({ pt: 'add' }); x.e.click({ pt: 'cancel' }); assert.equal(x.did.length, 4);
  // two at most, the next one first; the rest by a button
  const heads = (h) => [...h.innerHTML.matchAll(/<div><b>([^<]*)<\/b>/g)].map(m => m[1]); x = home(three); assert.deepEqual(heads(x.h), ['Timed change set: today 16:30 – 21:30', 'Timed change set: tomorrow 14:00 – 15:00']); assert.match(x.h.innerHTML, /1 more timed change…/); x.press('all'); assert.deepEqual(x.did, ['open']);
  // running · set aside by hand (Use it again) · over: the next ones · one that is off is not there
  x = home(runs); assert.equal(heads(x.h)[0], 'Timed change running now, until 21:30'); assert.match(x.h.innerHTML, /then <b>Audio Player \+ Display<\/b>/);
  x = home(aside); assert.equal(heads(x.h)[0], 'Timed change set aside until 21:30'); x.press('back', aside.times[0].id); await wait(5); assert.ok(x.e.sent.some(s => s[0] === 'profileTimeBack'));
  assert.deepEqual(heads(home(over).h), ['Timed change set: tomorrow 14:00 – 15:00', 'Timed change set: Sat 02-01 22:00 – 23:00']); assert.equal(home({ ...set, times: set.times.map(t => ({ ...t, enabled: false })) }).h.hidden, true);
});
