// Scheduler: songs at set times. Timing (every day / a date / selected days, once per time, not late), and
// playing: on the player's card the music fades out, the scheduled songs play (amber in the queue) and leave
// the queue, then back to the interrupted song / the next song / stop; on another card alongside the music.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { makeApp, makeSongs, settle, wait, tmpDir } = require('./audio-helpers');

let clock = new Date(2026, 10, 26, 18, 59, 0);          // Thu 26 Nov 2026, 18:59
const setClock = (h, m, s = 0, day = 26) => { clock = new Date(2026, 10, day, h, m, s); };

async function setup(opts = {}) {
  const env = await makeApp({ schedNow: () => clock, ...opts });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3', 'tc1__60s.mp3', 'tc2__60s.mp3']);
  const [a, b, c, tc1, tc2] = env.files;
  Object.assign(env, { a, b, c, tc1, tc2, sc: env.app.scheduler });
  await env.H.add({ paths: [a, b, c] });
  return env;
}
const names = (P) => P.S.queue.map(t => t.name + (t.sched ? '*' : ''));
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
async function playA(env, at = 20) { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(); env.main.advance(at); }
const save = (env, x) => env.H.scheduleSave({ item: { name: 'Traffic control', songs: [{ path: env.tc1 }], times: ['19:00'], repeat: 'daily', ...x } });

test('schedules are checked; the list says when each plays next', async () => {
  const env = await setup();
  assert.equal((await save(env, { songs: [] })).error, 'Add at least one song');
  assert.equal((await save(env, { times: ['25:00'] })).error, 'Add at least one time');
  assert.equal((await save(env, { repeat: 'days', days: [] })).error, 'Choose at least one day');
  const r = await save(env, { times: ['19:00', '07:00', '12:00'] });
  assert.match(r.msg, /next: today 19:00/);
  await save(env, { name: 'Murli', times: ['06:30'], repeat: 'days', days: [1, 2, 3, 4, 5, 6] });
  await save(env, { name: 'Class', times: ['17:45'], repeat: 'date', date: '2026-11-26' });
  const l = await env.H.schedules();
  // arranged by time of day (the earliest time of each), whatever order they were added in
  assert.deepEqual(l.items.map(i => i.summary), ['06:30 — Mon Tue Wed Thu Fri Sat', '07:00 · 12:00 · 19:00 — every day', '17:45 — today only']);
  assert.deepEqual(l.items.map(i => i.next && `${i.next.date} ${i.next.time}`), ['2026-11-27 06:30', '2026-11-26 19:00', null]);
  await save(env, { name: 'Late', times: ['22:00'] });
  await save(env, { name: 'Early', times: ['05:45'] });
  assert.deepEqual((await env.H.schedules()).items.map(i => i.times[0]), ['05:45', '06:30', '07:00', '17:45', '22:00']);
  await env.app.stop();
});

test('it plays at its time, once — not before, not twice, not late after the Pi was off', async () => {
  const env = await setup();
  let runs = 0; env.P.schedulePlay = async () => { runs++; return { ok: true }; };
  await save(env, {});
  setClock(18, 59, 50); env.sc.tick(); assert.equal(runs, 0);
  setClock(19, 0, 2); env.sc.tick(); assert.equal(runs, 1);
  setClock(19, 0, 30); env.sc.tick(); assert.equal(runs, 1, 'once per time');
  setClock(19, 0, 2, 27); env.sc.tick(); assert.equal(runs, 2, 'again the next day');
  setClock(19, 5, 0, 28); env.sc.tick(); assert.equal(runs, 2, 'missed by 5 minutes (Pi off): not played late');
  await env.H.schedulerOn({ on: false });
  setClock(19, 0, 5, 29); env.sc.tick(); assert.equal(runs, 2, 'scheduler off');
  await env.app.stop();
});

test('the clock is not right yet (no internet, no clock chip): nothing plays at a time until it is', async () => {
  let ok = false;
  const env = await setup({ schedClockOk: () => ok });
  let runs = 0; env.P.schedulePlay = async () => { runs++; return { ok: true }; };
  await save(env, {});
  setClock(18, 59, 0); env.sc.tick();
  assert.deepEqual(env.P.schedSoon, [], 'not shown as coming up by a wrong clock');
  assert.equal((await env.H.schedules()).clockWait, true);
  setClock(19, 0, 2); env.sc.tick(); assert.equal(runs, 0, 'a wrong clock: not played');
  // the clock is set (internet time / from a phone) within the 2 minutes: it plays (late), once
  ok = true;
  setClock(19, 1, 0); env.sc.tick(); assert.equal(runs, 1);
  setClock(19, 1, 30); env.sc.tick(); assert.equal(runs, 1, 'once');
  assert.equal((await env.H.schedules()).clockWait, false);
  await env.app.stop();
});

test('the scheduler goes by the TV’s clock check (internet time, a clock chip, set by hand)', async () => {
  const env = await makeApp({ schedNow: () => clock, schedClockOk: null });
  const tv = env.app.tv || env.app.ctx.tv;
  tv.clockOk = false; assert.equal(env.app.scheduler.clockOk(), false);
  tv.clockOk = null; assert.equal(env.app.scheduler.clockOk(), false, 'still being checked after power-on');
  tv.clockOk = true; assert.equal(env.app.scheduler.clockOk(), true);
  await env.app.stop();
});

test('on the player\'s card: the music fades out, the scheduled song plays (marked), leaves the queue, and the interrupted song carries on', async () => {
  const env = await setup();
  await playA(env, 20);
  await save(env, {});
  setClock(19, 0, 1); env.sc.tick();
  await wait(250); await settle(10);
  assert.equal(cur(env.P), 'tc1__60s');
  assert.deepEqual(names(env.P), ['a__300s', 'tc1__60s*', 'b__300s', 'c__300s']);
  assert.deepEqual(env.P.state().sched, { name: 'Traffic control', time: '19:00' });
  assert.equal((await env.H.queue()).items[1].sched.time, '19:00');
  assert.ok(env.main.volumes.some(v => v === 0), 'the music faded out');
  env.main.advance(61); await settle(10);                   // the scheduled song ends
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s'], 'it left the queue');
  assert.equal(cur(env.P), 'a__300s');
  assert.ok(Math.abs(env.main.loads.at(-1).startAt - 20) < 1, 'from where it was');
  assert.equal(env.P.state().playing, true);
  assert.equal(env.P.state().sched, null);
  await env.app.stop();
});

test('afterwards: "next song in the queue" and "stop"', async () => {
  const env = await setup();
  await playA(env, 20);
  const r = await save(env, { after: 'next' });
  await env.H.scheduleRunNow({ id: r.id }); await wait(250); await settle(10);
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'b__300s'); assert.equal(env.P.state().playing, true);
  const r2 = await save(env, { name: 'Quiet', after: 'stop' });
  await env.H.scheduleRunNow({ id: r2.id }); await wait(250); await settle(10);
  env.main.advance(61); await settle(10);
  assert.equal(env.P.state().playing, false);
  assert.equal(cur(env.P), 'b__300s', 'the interrupted song is ready, stopped');
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s']);
  await env.app.stop();
});

test('nothing playing: the scheduled songs play (two, one after the other), then the player waits again', async () => {
  const env = await setup();
  const r = await save(env, { songs: [{ path: env.tc1 }, { path: env.tc2 }] });
  await env.H.scheduleRunNow({ id: r.id }); await settle(10);
  assert.equal(cur(env.P), 'tc1__60s');
  env.main.advance(61); await settle(10);
  assert.equal(cur(env.P), 'tc2__60s');
  assert.deepEqual(names(env.P), ['tc2__60s*', 'a__300s', 'b__300s', 'c__300s']);
  env.main.advance(61); await settle(10);
  assert.equal(env.P.state().playing, false, 'music that was not playing is not started');
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s']);
  await env.app.stop();
});

test('Next skips a scheduled song (it leaves the queue); Stop ends the scheduled songs', async () => {
  const env = await setup();
  await playA(env, 20);
  const r = await save(env, { songs: [{ path: env.tc1 }, { path: env.tc2 }] });
  await env.H.scheduleRunNow({ id: r.id }); await wait(250); await settle(10);
  env.P.next(false); await settle(10);
  assert.equal(cur(env.P), 'tc2__60s');
  assert.ok(!names(env.P).includes('tc1__60s*'));
  env.P.stop(); await settle();
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(cur(env.P), 'a__300s'); assert.equal(env.P.state().playing, false);
  await env.app.stop();
});

test('scheduled songs are never saved in the queue (a restart does not leave them behind)', async () => {
  const env = await setup();
  await playA(env, 20);
  const r = await save(env, {});
  await env.H.scheduleRunNow({ id: r.id }); await wait(250); await settle(10);
  env.P.saveNow();
  const c = env.app.cfg.data;
  assert.equal(c.queue.length, 3);
  assert.equal(c.queue[c.current], env.a);
  assert.ok(Math.abs(c.position - 20) < 1);
  await env.app.stop();
});

test('coming up within the hour: the pages see the time and the songs; gone when it has played', async () => {
  const env = await setup();
  setClock(18, 20);
  await save(env, { songs: [{ path: env.tc1, name: 'Traffic control 1' }, { path: env.tc2 }] });   // 19:00, every day
  await save(env, { name: 'Later', times: ['20:30'] });
  await save(env, { name: 'Off', times: ['18:40'], enabled: false });
  await save(env, { name: 'Elsewhere', times: ['18:45'], card: 'mock/headphones' });
  env.sc.tick();
  let soon = env.P.state().soon;
  assert.deepEqual(soon.map(s => [s.name, s.time, s.mins, s.main]), [['Elsewhere', '18:45', 25, false], ['Traffic control', '19:00', 40, true]]);
  assert.deepEqual(soon[1].songs, ['Traffic control 1', 'tc2__60s']);
  assert.equal(soon[1].count, 2); assert.equal(soon[1].after, 'resume');
  assert.ok(soon[0].card, 'the other card is named');
  setClock(18, 55); env.sc.tick();
  assert.equal(env.P.state().soon.find(s => s.time === '19:00').mins, 5, 'counts down');
  let runs = 0; env.P.schedulePlay = async () => { runs++; return { ok: true }; };
  setClock(19, 0, 3); env.sc.tick();
  assert.equal(runs, 1);
  soon = env.P.state().soon;
  assert.ok(!soon.some(s => s.time === '19:00'), 'played: no longer coming up');
  // just before midnight: tomorrow's early time shows too
  await save(env, { name: 'Midnight', times: ['00:15'] });
  setClock(23, 50); env.sc.tick();
  assert.deepEqual(env.P.state().soon.map(s => [s.name, s.date, s.mins]), [['Midnight', '2026-11-27', 25]]);
  await env.H.schedulerOn({ on: false });
  assert.deepEqual(env.P.state().soon, [], 'scheduler off: nothing coming up');
  await env.app.stop();
});

// songs on the NAS / a pendrive are copied to the Pi (music/Scheduled)
async function nasSetup() {
  const root = tmpDir();
  const nas = path.join(root, 'nas'), media = path.join(root, 'media');
  const env = await setup({ root, storage: { nasRoot: nas, mediaRoot: media } });
  env.nasSong = makeSongs(path.join(nas, 'music', 'Bhajans'), ['Om Shanti__120s.mp3'])[0];
  env.usbSong = makeSongs(path.join(media, 'HP'), ['Usb song__60s.mp3'])[0];
  env.folder = path.join(env.app.musicDir, 'Scheduled');
  return env;
}
const copyOf = (env, name) => path.join(env.folder, name);

test('NAS and pendrive songs are copied to the Pi when a schedule is saved; it plays the Pi copy', async () => {
  const env = await nasSetup();
  const r = await save(env, { songs: [{ path: env.nasSong, name: 'Om Shanti' }, { path: env.usbSong }, { path: env.tc1 }] });
  assert.match(r.msg, /copying 2 songs to the Pi/);
  await env.sc.syncing;
  const it = env.sc.items()[0];
  assert.deepEqual(it.songs.map(s => s.path), [copyOf(env, 'Om Shanti__120s.mp3'), copyOf(env, 'Usb song__60s.mp3'), env.tc1]);
  assert.deepEqual(it.songs.map(s => s.from || ''), [env.nasSong, env.usbSong, '']);
  assert.ok(fs.existsSync(copyOf(env, 'Om Shanti__120s.mp3')));
  const l = await env.H.schedules();
  assert.deepEqual(l.items[0].songs.map(s => s.where), ['pi', 'pi', 'pi']);
  assert.equal(l.folder, env.folder); assert.equal(l.copies.count, 2); assert.equal(l.waiting, 0);
  // the NAS is off at its time: the Pi copy plays
  fs.rmSync(path.join(env.root, 'nas'), { recursive: true, force: true });
  await env.H.scheduleRunNow({ id: r.id }); await settle(10);
  assert.equal(env.P.S.queue[env.P.S.current].path, copyOf(env, 'Om Shanti__120s.mp3'));
  await env.app.stop();
});

test('one Pi copy for a song in two schedules; removed when no schedule uses it (uploaded files are kept)', async () => {
  const env = await nasSetup();
  const a = await save(env, { name: 'A', songs: [{ path: env.nasSong }] }); await env.sc.syncing;
  const b = await save(env, { name: 'B', songs: [{ path: env.nasSong }] }); await env.sc.syncing;
  assert.deepEqual(fs.readdirSync(env.folder), ['Om Shanti__120s.mp3'], 'copied once');
  assert.equal(env.sc.items()[1].songs[0].path, copyOf(env, 'Om Shanti__120s.mp3'));
  const uploaded = makeSongs(env.folder, ['From my PC__30s.mp3'])[0];
  await save(env, { name: 'C', songs: [{ path: uploaded }] }); await env.sc.syncing;
  await env.H.scheduleDelete({ id: a.id }); await env.sc.syncing;
  assert.ok(fs.existsSync(copyOf(env, 'Om Shanti__120s.mp3')), 'B still uses it');
  await env.H.scheduleDelete({ id: b.id }); await env.sc.syncing;
  assert.ok(!fs.existsSync(copyOf(env, 'Om Shanti__120s.mp3')), 'no schedule uses it: removed');
  const c = env.sc.items().find(x => x.name === 'C');
  await env.H.scheduleDelete({ id: c.id }); await env.sc.syncing;
  assert.ok(fs.existsSync(uploaded), 'a file uploaded into the folder is never removed');
  await env.app.stop();
});

test('NAS off when the schedule is saved: the song waits, and is copied when the NAS is back', async () => {
  const env = await nasSetup();
  const toasts = []; env.P.on('toast', (x) => toasts.push(x.msg));
  let up = false; env.app.storage.mountedFor = async () => up;
  await save(env, { songs: [{ path: env.nasSong }] }); await env.sc.syncing;
  assert.equal(env.sc.items()[0].songs[0].path, env.nasSong, 'not copied yet');
  const l = await env.H.schedules();
  assert.equal(l.items[0].songs[0].where, 'wait'); assert.equal(l.waiting, 1);
  assert.ok(toasts.some(t => /could not be copied to the Pi yet/.test(t)), toasts.join(' | '));
  up = true;
  env.sc.lastSync = 0; env.sc.tick(); await env.sc.syncing;         // tried again (every minute)
  assert.equal(env.sc.items()[0].songs[0].path, copyOf(env, 'Om Shanti__120s.mp3'));
  // the Pi copy was deleted by hand: it plays from the NAS, and is copied again
  fs.unlinkSync(copyOf(env, 'Om Shanti__120s.mp3'));
  assert.equal((await env.H.schedules()).items[0].songs[0].where, 'wait');
  await env.H.scheduleRunNow({ id: env.sc.items()[0].id }); await settle(10);
  assert.equal(env.P.S.queue[env.P.S.current].path, env.nasSong);
  await env.sc.syncCopies();
  assert.ok(fs.existsSync(copyOf(env, 'Om Shanti__120s.mp3')));
  await env.app.stop();
});

test('"Add file from the Pi / NAS": the folder list can include its songs', async () => {
  const env = await nasSetup();
  await env.app.library.add(path.join(env.root, 'nas', 'music')); await wait(50);
  const r = await env.H.fsList({ path: path.join(env.root, 'nas', 'music', 'Bhajans'), files: true });
  assert.deepEqual(r.files, [{ name: 'Om Shanti__120s.mp3', path: env.nasSong }]);
  assert.equal((await env.H.fsList({ path: path.join(env.root, 'nas', 'music', 'Bhajans') })).files, undefined);
  await env.app.stop();
});

// a YouTube channel's live page in a schedule, from a start to an end time
function liveStub(env, live = true) {
  const Y = env.app.youtube, asked = [];
  Y.liveNow = async (url) => { asked.push(url); return live === true ? { id: 'LIVEabc1234', title: 'Morning class', channel: 'BK Channel', live: true } : live; };
  Y.stream = async () => ({ url: 'https://live.example/LIVEabc1234.m3u8', headers: {}, duration: 0, live: true, expires: Date.now() + 3600000 });
  return { asked, set: (v) => { live = v; } };
}
const LIVE = 'https://www.youtube.com/channel/UCMlGqW0thjuApIp7DsYw3Ow/live';

test('a YouTube live (a channel’s …/live page) at set times: start and end time; it needs the end; the times show it', async () => {
  const env = await setup();
  const { liveLinkOf } = require('../server/audio/util');
  assert.equal(liveLinkOf('youtube.com/channel/UCMlGqW0thjuApIp7DsYw3Ow/live?si=x'), LIVE);
  assert.equal(liveLinkOf('https://www.youtube.com/@bkchannel/live'), 'https://www.youtube.com/@bkchannel/live');
  assert.equal(liveLinkOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '');
  assert.match((await save(env, { songs: [{ path: LIVE, name: 'BK — live' }], times: ['19:00'] })).error, /needs an end time/);
  assert.match((await save(env, { times: ['19:00'], ends: { '19:00': '19:00' } })).error, /same as its start/);
  const r = await save(env, { name: 'Live class', songs: [{ path: LIVE, name: 'BK — live' }], times: ['19:00', '06:00'], ends: { '19:00': '20:30', '06:00': '07:15' } });
  assert.equal(r.ok, true, r.error);
  const l = await env.H.schedules();
  assert.equal(l.items[0].summary, '06:00–07:15 · 19:00–20:30 — every day');
  assert.equal(l.items[0].songs[0].where, 'yt');
  // coming up within the hour: with its end
  setClock(18, 30); env.sc.tick();
  assert.deepEqual(env.P.state().soon.map(s => [s.time, s.until]), [['19:00', '20:30']]);
  await env.app.stop();
});

test('a YouTube live plays from its start: what the channel streams now; a drop reconnects; at the end time it stops, then back to the song', async () => {
  const env = await setup();
  env.P.liveRetryDelays = [20, 20, 20];
  const stub = liveStub(env);
  await playA(env, 20);
  await save(env, { name: 'Live class', songs: [{ path: LIVE, name: 'BK — live' }], times: ['19:00'], ends: { '19:00': '20:30' } });
  setClock(19, 0, 1); env.sc.tick();
  await wait(250); await settle(10);
  assert.deepEqual(stub.asked, [LIVE], 'the channel asked what it streams now');
  assert.equal(cur(env.P), 'Morning class');
  assert.deepEqual([env.P.state().live, env.P.state().sched && env.P.state().sched.name], [true, 'Live class']);
  assert.equal(env.main.file, 'https://live.example/LIVEabc1234.m3u8');
  // the feed drops before the end time: reconnected (not "done")
  env.main.fail('the live feed stopped'); await wait(120); await settle(10);
  assert.equal(cur(env.P), 'Morning class', 'still the live stream');
  assert.ok(names(env.P).includes('Morning class*'));
  // the end time (here: in a moment) — it stops, and the interrupted song carries on
  env.P.schedEndAt(env.P.schedRun, Date.now() + 50, 'Live class');
  await wait(150); await settle(10);
  assert.equal(cur(env.P), 'a__300s');
  assert.deepEqual(names(env.P), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(env.P.state().sched, null);
  await env.app.stop();
});

test('a YouTube live: switched on during its time it still plays (late); not live yet: tried again until it is', async () => {
  const env = await setup();
  const stub = liveStub(env, { error: 'The channel is not live now' });
  env.P.liveWaitMs = 60;
  await save(env, { name: 'Live class', songs: [{ path: LIVE, name: 'BK — live' }], times: ['19:00'], ends: { '19:00': '20:30' } });
  // the Pi was switched on at 19:40 — inside 19:00 – 20:30: played late
  setClock(19, 40); env.sc.tick(); await settle(10);
  assert.equal(stub.asked.length, 1);
  assert.equal(env.P.state().sched, null, 'not live yet: nothing plays meanwhile');
  stub.set(true);                                                    // the broadcast starts
  await wait(150); await settle(10);
  assert.equal(cur(env.P), 'Morning class');
  assert.ok(stub.asked.length >= 2, 'asked again');
  // a song schedule without an end time is not played late
  let runs = 0; env.P.schedulePlay = async () => { runs++; return { ok: true }; };
  await save(env, { name: 'Song', times: ['19:10'] });
  setClock(19, 41); env.sc.tick();
  assert.equal(runs, 0);
  await env.app.stop();
});

test('a channel’s live page in the YouTube window and the phone remote: what it streams now; a new broadcast is followed', async () => {
  const env = await setup();
  env.P.liveRetryDelays = [20, 20, 20];
  const stub = liveStub(env);
  // the YouTube window (the page): read → the live video, remembered with its channel
  const r = await env.H.ytResolve({ text: LIVE });
  assert.equal(r.ok, true);
  assert.deepEqual([r.items[0].id, r.items[0].items[0].live, r.items[0].error], ['LIVEabc1234', true, '']);
  assert.equal(env.P.S.ytInfo.LIVEabc1234.h, LIVE);
  // the phone remote: added and played (stream)
  const a = await env.H.youtube({ text: LIVE, mode: 'stream', where: 'end' });
  assert.equal(a.ok, true, a.error);
  const t = env.P.S.queue.find(x => x.yt === 'LIVEabc1234');
  assert.ok(t && t.live && t.ch === LIVE, 'a live track that knows its channel');
  // not live: said so
  stub.set({ error: 'The channel is not live now' });
  assert.match((await env.H.youtube({ text: LIVE, mode: 'stream' })).error, /not live now/);
  // playing it; the broadcast ends and the channel starts a new one: the new one plays
  stub.set(true);
  await env.H.playAt({ id: env.P.entryId(t) }); await settle(10);
  assert.equal(env.main.file, 'https://live.example/LIVEabc1234.m3u8');
  stub.set({ id: 'LIVEnew5678', title: 'Evening class', channel: 'BK Channel', live: true });
  env.app.youtube.stream = async (id) => ({ url: `https://live.example/${id}.m3u8`, headers: {}, duration: 0, live: true, expires: Date.now() + 3600000 });
  env.main.fail('the live feed stopped'); await wait(150); await settle(10);
  assert.equal(env.main.file, 'https://live.example/LIVEnew5678.m3u8', 'the channel’s new broadcast');
  await env.app.stop();
});

test('on another sound card: it plays there, alongside — the music keeps playing', async () => {
  const env = await setup();
  await playA(env, 20);
  const loads = env.main.loads.length;
  const r = await save(env, { card: 'mock/headphones', volume: 50 });
  await env.H.scheduleRunNow({ id: r.id }); await settle(10);
  const sch = env.engines.sched;
  assert.ok(sch, 'its own engine');
  assert.equal(sch.want.device, 'mock/headphones'); assert.equal(sch.want.volume, 0.25);
  assert.equal(sch.basename, 'tc1__60s.mp3');
  assert.equal(env.main.loads.length, loads, 'the main player was not touched');
  assert.equal(env.P.state().playing, true);
  assert.equal(env.P.state().schedAlong.title, 'tc1__60s');
  sch.advance(61); await settle(10);
  assert.equal(env.P.state().schedAlong, null);
  await env.app.stop();
});
