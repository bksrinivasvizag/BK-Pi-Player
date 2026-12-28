// The Timeline (ported from the BK Audio Player): what plays when, worked out in the server from the queue, the song playing, the
// waits, the folders, the entries with a set time and the schedules — one answer for every page (the `timeline` handler), and each
// queue item's own planned start / end. The pretend sound engine; lengths come from the file names (…__30s) and the durations.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');
const { makeFolderQueue } = require('../server/audio/folder-queue');
const { buildTimeline, timelineJson, schedLen } = require('../server/audio/timeline');

const LEN = { a: 200, b: 30, c: 30, d: 60, e: 45 };
async function setup(names = ['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__60s.mp3', 'e__45s.mp3'], n = 3, opts = {}) {
  const env = await makeApp({ schedNow: () => new Date(), ...opts });
  env.sdir = path.join(env.app.musicDir, 'S');
  env.files = makeSongs(env.sdir, names);
  env.files.forEach((f, i) => { const m = /__(\d+)s/.exec(names[i]); if (m) env.P.durations.set(f, +m[1]); });
  await env.H.add({ paths: env.files.slice(0, n) });
  env.P.setFadeNow(1);
  return env;
}
const id = (env, i) => env.P.entryId(env.P.S.queue[i]);
const tl = async (env, hours) => env.H.timeline(hours ? { hours } : {});
const kinds = (t) => t.rows.map(r => r.kind);
const names = (t) => t.rows.map(r => r.name);
const near = (a, b, ms = 1500) => Math.abs(a - b) <= ms;
async function play(env, i = 0) { await env.H.playAt({ id: id(env, i) }); await settle(); }
const hmIn = (ms) => { const d = new Date(Date.now() + ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const saveSched = (env, x) => env.H.scheduleSave({ item: { name: 'Bell', songs: [{ path: env.files[3] }], times: [hmIn(10 * 60000)], repeat: 'daily', ...x } });

test('the Timeline answer: what is playing, the rows with their times, the notes; hours is limited to 1–24 (6 by default)', async () => {
  const env = await setup();
  const { P, H, main } = env;
  await play(env, 0); main.advance(20);
  const t = await tl(env);
  assert.equal(t.ok, true); assert.equal(t.clock12, false); assert.equal(t.ended, false); assert.deepEqual(t.notes, []);
  assert.ok(near(t.until - t.now, 6 * 3600000, 5));
  const span = async (hours) => { const r = await tl(env, hours); return r.until - r.now; };      // (one answer: its own now and until)
  assert.equal(await span(99) >= 24 * 3600000 - 5, true);
  assert.ok(near(await span(0), 6 * 3600000, 5), 'no hours: the default');
  assert.ok(near(await span(-5), 1 * 3600000, 5));
  assert.equal(t.playing.name, 'a__200s'); assert.equal(t.playing.id, id(env, 0)); assert.equal(t.playing.paused, false);
  assert.equal(t.playing.live, false); assert.equal(t.playing.est, false);
  assert.ok(near(t.playing.left, 180, 2), 'left ' + t.playing.left);
  assert.ok(near(t.playing.endsAt, t.now + 180000, 2000));
  assert.deepEqual(kinds(t), ['song', 'song', 'song', 'end']);
  assert.deepEqual(names(t), ['a__200s', 'b__30s', 'c__30s', 'End of the queue']);
  assert.deepEqual(t.rows.map(r => r.current), [true, false, false, false]);
  assert.deepEqual(t.rows.slice(0, 3).map(r => r.id), [id(env, 0), id(env, 1), id(env, 2)]);
  assert.ok(near(t.rows[0].end - t.rows[0].at, 180000, 2000)); assert.ok(near(t.rows[0].len, 180, 2));
  assert.equal(t.rows[1].at, t.rows[0].end); assert.equal(t.rows[1].len, 30); assert.equal(t.rows[2].end - t.rows[2].at, 30000);
  assert.deepEqual(t.rows.map(r => r.sub), ['S', 'S', 'S', '']);
  assert.ok(t.rows.every(r => r.est === false && r.cont === false && r.late === false && r.skipped === false && r.live === false));
  assert.equal(t.rows[3].at, t.rows[2].end);
  await env.app.stop();
});

test('a part, a wait and a stop after a song: the part is its length, the silence is a row, the stop ends the list', async () => {
  const env = await setup();
  const { H, main } = env;
  await H.timing({ ids: [id(env, 0)], cut: 90 });
  await H.timing({ ids: [id(env, 1)], wait: 20 });
  await H.timing({ ids: [id(env, 2)], stop: true });
  await play(env, 0); main.advance(10);
  const t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'song', 'wait', 'song', 'stop']);
  assert.deepEqual(t.rows.map(r => r.part), [true, false, false, false, false]);
  assert.ok(near(t.rows[0].len, 80, 2), 'the part: 90 s, 10 s are played');
  assert.equal(t.rows[2].name, 'Silence — 0:20 after “b__30s”'); assert.equal(t.rows[2].len, 20); assert.equal(t.rows[2].id, id(env, 1), 'the wait belongs to the song before it');
  assert.equal(t.rows[3].at, t.rows[2].end);
  assert.equal(t.rows[4].name, 'The music stops after “c__30s” (its setting)'); assert.equal(t.rows[4].len, 0);
  assert.equal(t.playing.left > 79 && t.playing.left < 81, true);
  await env.app.stop();
});

test('a running wait is the first row: the silence now, then the next song', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.timing({ ids: [id(env, 0)], wait: 30 });
  await play(env, 0); env.main.advance(1e6); await settle();
  const t = await tl(env);
  assert.equal(t.playing.paused, false, 'waiting counts as playing: the music is due');
  assert.equal(t.rows[0].kind, 'wait'); assert.equal(t.rows[0].name, 'Silence — waiting after “a__200s”');
  assert.ok(near(t.rows[0].end, P.gapUntil, 5));
  assert.equal(t.rows[1].name, 'b__30s'); assert.equal(t.rows[1].at, t.rows[0].end);
  assert.equal(t.rows[1].current, true, 'the next song is the current entry (it waits)');
  await env.app.stop();
});

test('the "gap between songs" setting adds its silence before each song — not where a wait of its own already is', async () => {
  const env = await setup();
  const { H } = env;
  await H.set({ what: 'transition', value: 'gap10' });
  await H.timing({ ids: [id(env, 1)], wait: 20 });
  await play(env, 0);
  const t = await tl(env);
  const [a, b, c] = t.rows;
  assert.equal(b.at - a.end, 10000, 'the gap before b');
  assert.equal(t.rows[2].kind, 'wait'); assert.equal(t.rows[2].at, b.end);
  assert.equal(t.rows[3].at, t.rows[2].end, 'after b\'s own wait there is no extra gap');
  assert.equal(c.kind, 'wait');
  await env.app.stop();
});

test('nothing is known of a length yet: it is an estimate (4 minutes), marked as one', async () => {
  const env = await setup(['u1__30s.mp3', 'u2__30s.mp3'], 2);
  const { P } = env;
  P.durations.delete ? P.durations.delete(env.files[1]) : P.durations.map && P.durations.map.delete(env.files[1]);
  P.dur = () => 0;
  await play(env, 0);
  const t = await tl(env);
  assert.equal(t.rows[1].est, true); assert.equal(t.rows[1].len, 240);
  assert.equal(t.playing.est, true);
  await env.app.stop();
});

test('notes: nothing playing, paused, the queue ended, shuffle, loop one, stop after each song, the sleep timer', async () => {
  const env = await setup();
  const { P, H, main } = env;
  let t = await tl(env);
  assert.match(t.notes[0], /^Nothing is playing — the times are as if you press Play now\./);
  assert.equal(t.playing, null, 'no song is current'); assert.equal(t.rows[0].kind, 'song'); assert.equal(t.rows[0].name, 'a__200s'); assert.ok(near(t.rows[0].at, t.now, 5));
  await play(env, 0); main.advance(5);
  P.pause(); await settle();
  t = await tl(env);
  assert.deepEqual(t.notes, ['Paused — the times are as if you press Play now.']); assert.equal(t.playing.paused, true);
  P.togglePlay(); await settle();
  await H.set({ what: 'stopEach', value: true });
  t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'stop']); assert.equal(t.rows[1].name, 'Stops after this song (Stop after each song is on)');
  await H.set({ what: 'stopEach', value: false });
  await H.set({ what: 'loop', value: 'one' });
  t = await tl(env);
  assert.deepEqual(kinds(t), ['song']); assert.deepEqual(t.notes, ['Loop one: this song plays again and again.']);
  await H.set({ what: 'loop', value: 'off' });
  await H.set({ what: 'shuffle', value: true });
  t = await tl(env);
  assert.deepEqual(kinds(t), ['song']); assert.match(t.notes[0], /^Shuffle is on: which song comes after this one isn’t known yet/);
  await H.set({ what: 'shuffle', value: false });
  P.S.sleep = { mode: 'end', until: 0 };
  t = await tl(env);
  assert.equal(t.rows[1].name, 'The sleep timer stops the music after this song');
  P.S.sleep = null;
  // the queue played to its end
  await finish(env); await finish(env); await finish(env);
  t = await tl(env);
  assert.equal(t.ended, true); assert.equal(t.playing, null);
  assert.match(t.notes[0], /^The queue has played to its end — the times are as if you press Play now: it starts again from the top\./);
  assert.equal(t.rows[0].name, 'a__200s'); assert.equal(t.rows[0].current, false);
  await env.app.stop();
});
async function finish(env) { env.main.advance(1e6); await settle(); }

test('the sleep timer at a time of day: the song playing ends there and "the sleep timer stops the music" follows', async () => {
  const env = await setup();
  const { P } = env;
  await play(env, 0);
  P.S.sleep = { mode: 'time', until: Date.now() + 60000 };
  const t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'stop']);
  assert.ok(near(t.rows[0].end, Date.now() + 60000, 1500)); assert.equal(t.rows[1].name, 'The sleep timer stops the music');
  await env.app.stop();
});

test('Loop all: the list goes round once more and says the queue starts again', async () => {
  const env = await setup(['b__30s.mp3', 'c__30s.mp3', 'd__60s.mp3'], 3);
  const { H } = env;
  await H.set({ what: 'loop', value: 'all' });
  await play(env, 1);
  const t = await tl(env);
  assert.deepEqual(names(t), ['c__30s', 'd__60s', 'b__30s']);
  assert.deepEqual(t.notes, ['Loop all: the queue starts again from the top.']);
  assert.equal(t.rows[2].at, t.rows[1].end);
  await env.app.stop();
});

test('a live stream plays on: no rows after it, and a note', async () => {
  const env = await setup();
  const { P } = env;
  P.S.queue[0] = Object.assign(P.S.queue[0], { live: true });
  await play(env, 0);
  const t = await tl(env);
  assert.deepEqual(kinds(t), ['song']); assert.equal(t.rows[0].live, true); assert.equal(t.playing.live, true); assert.equal(t.playing.endsAt, 0);
  assert.deepEqual(t.notes, ['A live stream plays on until it is stopped.']);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- set times
test('an entry with a set time: its own row, the song playing fades out for it, then the queue goes on after it', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__60s.mp3'], 4);
  const { P, H } = env;
  await play(env, 0);
  await H.setAt({ ids: [id(env, 3)], time: hmIn(2 * 60000) });
  const d = P.S.queue.find(x => x.name === 'd__60s');
  d.playAt = Date.now() + 100000;                               // (exactly: not on a minute)
  const t = await tl(env);
  const row = t.rows.find(r => r.kind === 'at');
  assert.ok(row, kinds(t).join());
  assert.equal(row.name, 'd__60s'); assert.match(row.sub, /^set to play at /); assert.equal(row.id, id(env, P.S.queue.indexOf(d)));
  assert.ok(near(row.at, d.playAt, 50)); assert.equal(row.len, 60);
  assert.equal(row.cont, false);
  const first = t.rows[0];
  assert.equal(first.name, 'a__200s'); assert.equal(first.end, d.playAt); assert.match(first.text, /^fades out at \d\d:\d\d — “d__60s” cuts in$/);
  assert.equal(first.cutAt, d.playAt);
  assert.deepEqual(kinds(t), ['song', 'at', 'song', 'song', 'end'], 'after the entry the queue goes on with the song after the one it cut (that one is not played again)');
  assert.equal(t.rows[2].name, 'b__30s'); assert.equal(t.rows[2].at, row.end);
  assert.ok(!t.rows.some(r => r.kind === 'song' && r.name === 'd__60s'), 'not again in the queue order');
  await env.app.stop();
});

test('an entry with a set time at the very start, or past the end of the list: still shown; one beyond the hours is not', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3', 'c__30s.mp3'], 3);
  const { P } = env;
  P.S.queue[2].playAt = Date.now() + 8 * 3600000;
  let t = await tl(env, 6);
  assert.ok(!t.rows.some(r => r.kind === 'at'), 'beyond 6 hours');
  assert.deepEqual(names(t), ['a__200s', 'b__30s', 'End of the queue']);
  t = await tl(env, 12);
  assert.ok(t.rows.some(r => r.kind === 'at' && r.name === 'c__30s'));
  assert.equal(t.rows[t.rows.length - 1].kind, 'stop'); assert.equal(t.rows[t.rows.length - 1].name, 'Then silence (no music was playing)');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- schedules
// (a long first song, so the schedules — a few minutes away — fall inside it)
async function longSetup(n = 3) { return setup(['a__1800s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__60s.mp3', 'e__45s.mp3'], n); }

test('a schedule due while a song plays: the song fades out, the schedule plays, then it goes back to the song (resume)', async () => {
  const env = await longSetup();
  const { H, main } = env;
  await play(env, 0); main.advance(30);
  const r = await saveSched(env, { after: 'resume' });
  assert.equal(r.ok, true);
  const t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'sched', 'back', 'song', 'song', 'song', 'end'], kinds(t).join());
  const [a, sc, back, rest] = t.rows;
  assert.match(a.text, /^fades out at \d\d:\d\d — “Bell” cuts in$/); assert.equal(a.cutAt, a.end);
  assert.equal(sc.name, 'Bell'); assert.equal(sc.sub, '1 song: d__60s'); assert.equal(sc.len, 60); assert.equal(sc.at, a.end);
  assert.equal(back.name, 'Back to “a__1800s”'); assert.match(back.sub, /left of it$/);
  assert.equal(rest.name, '…a__1800s (the rest)'); assert.equal(rest.cont, true); assert.equal(rest.at, sc.end);
  assert.ok(near(a.len * 1000 + rest.len * 1000, 1770000, 3000), 'the two stretches add up to what was left of the song: ' + (a.len + rest.len));
  const q = (await H.queue()).items;
  assert.equal(q[0].cutBy.name, 'Bell'); assert.equal(q[0].cutBy.at, a.end);
  await env.app.stop();
});

test('after: next → no "back"; after: stop → the music stops', async () => {
  const env = await longSetup();
  const { main } = env;
  await play(env, 0); main.advance(30);
  await saveSched(env, { after: 'next' });
  let t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'sched', 'song', 'song', 'end']);
  assert.equal(t.rows[2].name, 'b__30s', 'the queue goes on with the next song');
  await env.H.scheduleDelete({ id: env.app.scheduler.items()[0].id });
  await saveSched(env, { after: 'stop' });
  t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'sched', 'stop']);
  assert.equal(t.rows[2].name, 'The music stops — “Bell” says so');
  await env.app.stop();
});

test('a schedule on another sound card plays alongside; a skipped one is shown as skipped; one after the music is followed by silence', async () => {
  const env = await longSetup(2);
  const { main } = env;
  const sc = env.app.scheduler;
  await play(env, 0); main.advance(30);
  await saveSched(env, { name: 'Headphones', card: 'mock/headphones', times: [hmIn(20 * 60000)] });
  await saveSched(env, { name: 'Skipped', songs: [{ path: env.files[4] }], times: [hmIn(25 * 60000)] });
  const up = sc.upcoming(3600000 * 6).find(x => x.name === 'Skipped');
  assert.equal(sc.skip(up.id, up.date, up.time).ok, true);
  await saveSched(env, { name: 'Late', times: [hmIn(50 * 60000)] });          // (the music ends about 30 minutes from now)
  const t = await tl(env);
  const side = t.rows.find(r => r.kind === 'side'), skip = t.rows.find(r => r.kind === 'skip');
  assert.equal(side.name, 'Headphones'); assert.match(side.sub, /on .*, alongside the music$/); assert.equal(side.len, 60);
  assert.equal(skip.name, 'Skipped'); assert.equal(skip.skipped, true); assert.equal(skip.len, 0); assert.match(skip.sub, /skipped this time/);
  assert.deepEqual(kinds(t).filter(k => k !== 'side' && k !== 'skip'), ['song', 'song', 'end', 'sched', 'stop'], kinds(t).join());
  assert.equal(t.rows.find(r => r.kind === 'sched').name, 'Late');
  assert.equal(t.rows.find(r => r.kind === 'stop').name, 'Then silence (no music was playing)');
  assert.ok(t.rows.indexOf(side) < t.rows.indexOf(t.rows.find(r => r.kind === 'end')), 'sorted by time');
  assert.ok(t.rows.indexOf(skip) > t.rows.indexOf(side));
  await env.app.stop();
});

test('a schedule that has an end time plays until then; a schedule with no known lengths is an estimate', async () => {
  const env = await setup();
  const P = env.P;
  const at = Date.now() + 600000;
  const mk = (x) => ({ at, name: 'S', list: [{ k: '/x/a.mp3', secs: 60 }, { k: '/x/b.mp3' }], count: 2, ...x });
  assert.deepEqual(schedLen(P, mk({})), { secs: 60 + 240, est: true });
  assert.deepEqual(schedLen(P, mk({ list: [{ k: '/x/a.mp3', secs: 60 }, { k: '/x/b.mp3', secs: 30 }] })), { secs: 90, est: false });
  assert.deepEqual(schedLen(P, mk({ list: [{ k: '/x/a.mp3', secs: 60 }, { k: '/x/b.mp3', secs: 30, skipped: true }] })), { secs: 60, est: false }, 'a skipped song is not counted');
  assert.deepEqual(schedLen(P, { at, count: 3, name: 'x' }), { secs: 720, est: true });
  const d = new Date(at), end = new Date(d.getTime() + 20 * 60000);
  const hm = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  const r = schedLen(P, mk({ until: hm, list: [{ k: 'https://www.youtube.com/@chan/live' }] }));
  assert.equal(r.est, false); assert.ok(r.secs > 19 * 60 && r.secs <= 20 * 60 + 60, '' + r.secs);
  assert.deepEqual(schedLen(P, mk({ list: [{ k: 'https://www.youtube.com/@chan/live' }] })), { secs: 240, est: true }, 'a live with no end time: an estimate');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- folders
test('a folder entry in the queue: one row, its length from its options (an estimate), then the queue goes on', async () => {
  const env = await setup(['a__200s.mp3', 'b__30s.mp3'], 1);
  const { P, H, main } = env;
  const fdir = path.join(env.app.musicDir, 'Bhajans'); makeSongs(fdir, ['f1__30s.mp3', 'f2__30s.mp3', 'f3__30s.mp3']);
  await H.queueFolder({ path: fdir, as: 'folder' });
  await H.add({ paths: [env.files[1]] });
  await play(env, 0); main.advance(5);
  const t = await tl(env);
  const f = t.rows.find(r => r.name === 'Bhajans');
  assert.ok(f, names(t).join('|'));
  assert.equal(f.kind, 'folder'); assert.equal(f.est, true); assert.equal(f.id, id(env, 1));
  assert.match(f.sub, /^folder · 4 songs/); assert.equal(f.len, 4 * 240);
  assert.deepEqual(kinds(t), ['song', 'folder', 'song', 'end']);
  // with options: a number of minutes / every song, each cut
  await H.folderOptions({ id: id(env, 1), opts: { how: 'time', min: 20 } });
  assert.equal((await tl(env)).rows[1].len, 1200); assert.match((await tl(env)).rows[1].sub, /^folder · 20 min of songs/);
  await H.folderOptions({ id: id(env, 1), opts: { how: 'count', n: 3, cut: 'cut', cutMin: 2 } });
  assert.equal((await tl(env)).rows[1].len, 360);
  // plays for a length of time: that time, and it says so
  await H.playFor({ ids: [id(env, 1)], forSecs: 900 });
  const t2 = await tl(env);
  assert.equal(t2.rows[1].len, 900); assert.equal(t2.rows[1].est, false); assert.equal(t2.rows[1].sub, 'folder · plays for 15:00');
  // a wait after the folder, and "then stop"
  await H.timing({ ids: [id(env, 1)], wait: 30 });
  const t3 = await tl(env);
  assert.deepEqual(kinds(t3), ['song', 'folder', 'wait', 'song', 'end']); assert.equal(t3.rows[2].id, id(env, 1));
  await H.timing({ ids: [id(env, 1)], wait: 0 });
  await H.folderOptions({ id: id(env, 1), opts: { then: 'stop' } });
  const t4 = await tl(env);
  assert.deepEqual(kinds(t4), ['song', 'folder', 'stop']); assert.equal(t4.rows[2].name, 'The music stops after “Bhajans” (its option)');
  await H.folderOptions({ id: id(env, 1), opts: { then: 'again' } });
  const t4b = await tl(env);                                    // (a folder with a time of its own does not go on and on: the queue goes on after its time)
  assert.deepEqual(kinds(t4b), ['song', 'folder', 'song', 'end']);
  await H.playFor({ ids: [id(env, 1)], clear: true });
  const t5 = await tl(env);
  assert.deepEqual(kinds(t5), ['song', 'folder']); assert.ok(t5.notes.some(n => /“Bhajans” plays again and again \(its option\)/.test(n)));
  await env.app.stop();
});

test('while a folder\'s songs play: they are rows "from the folder", then what the folder says (wait, stop); a timed folder shows the rest of its time', async () => {
  const env = await setup(['a__200s.mp3', 'x__30s.mp3'], 0);
  const { P, H, main } = env;
  const fdir = path.join(env.app.musicDir, 'Bhajans'); const fs_ = makeSongs(fdir, ['f1__30s.mp3', 'f2__30s.mp3', 'f3__30s.mp3']);
  P.folders = {
    defaults: () => ({}),
    async pickTracks(folder) { const paths = fs_.slice(0, 2); return { ok: true, paths, tracks: paths.map(p => require('../server/audio/media').makeTrack(p, folder)), played: 2, total: 3, round: 1 }; },
    async info() { return { ok: true }; }, async reset() { return { ok: true }; },
  };
  fs_.forEach(f => P.durations.set(f, 30));
  await H.queueFolder({ path: fdir, as: 'folder' });
  await H.add({ paths: [env.files[1]] });
  await H.timing({ ids: [id(env, 0)], wait: 15 });
  await H.playAt({ id: id(env, 0) }); await settle(12); main.advance(10);
  let t = await tl(env);
  assert.deepEqual(kinds(t), ['song', 'song', 'wait', 'song', 'end'], kinds(t).join());
  assert.equal(t.rows[0].sub, 'from “Bhajans”'); assert.equal(t.rows[1].sub, 'from “Bhajans”');
  assert.equal(t.rows[2].name, 'Silence — 0:15 after “Bhajans”'); assert.equal(t.rows[3].name, 'x__30s');
  assert.equal(t.playing.name, 'f1__30s');
  // up to a time: its songs are one stretch of the rest of that time
  await H.playFor({ ids: [id(env, 0)], forSecs: 300 });
  await H.playAt({ id: id(env, 0) }); await settle(12); main.advance(10);
  t = await tl(env);
  const more = t.rows.find(r => r.kind === 'folder');
  assert.ok(more, kinds(t).join()); assert.equal(more.name, 'Bhajans'); assert.match(more.sub, /^more of its songs — it plays for 5:00/);
  assert.ok(more.len > 250 && more.len < 285, '' + more.len);
  assert.deepEqual(t.rows.filter(r => r.kind === 'song').map(r => r.name), ['f1__30s', 'x__30s'], 'the song playing and the one after the folder; the folder\'s other song is in its time');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- what the queue shows
test('each queue item carries its planned start / end — the same times as the Timeline rows', async () => {
  const env = await setup();
  const { H, main } = env;
  await H.timing({ ids: [id(env, 1)], wait: 20 });
  await play(env, 0); main.advance(10);
  const [q, t] = [await H.queue(), await tl(env)];
  const same = (x, y, what) => assert.ok(near(x, y, 250), what + ': ' + x + ' vs ' + y);     // (two answers, asked a moment apart: the times are from "now")
  same(q.items[0].start, t.rows[0].at, 'start 0'); same(q.items[0].end, t.rows[0].end, 'end 0');
  same(q.items[1].start, t.rows[1].at, 'start 1'); same(q.items[1].end, t.rows[1].end, 'end 1');
  same(q.items[1].waitFrom, t.rows[2].at, 'wait from'); same(q.items[1].waitTo, t.rows[2].end, 'wait to');
  same(q.items[2].start, t.rows[3].at, 'start 2');
  assert.equal(typeof q.now, 'number');
  assert.equal(q.items[2].waitFrom, undefined);
  // an entry with a set time shows its own planned start
  await env.H.setAt({ ids: [id(env, 2)], time: hmIn(5 * 60000) });
  const q2 = await H.queue();
  const c = q2.items.find(i => i.name === 'c__30s');
  assert.ok(c.start >= c.at.ms - 5000 && c.start <= c.at.ms + 1000, 'it starts at its time');
  await env.app.stop();
});

test('a queue that has ended or has nothing in it: nothing fails; the times are as if Play is pressed now', async () => {
  const env = await setup(undefined, 0);
  let t = await tl(env);
  assert.deepEqual(kinds(t), ['end']); assert.equal(t.playing, null); assert.equal(t.ended, false);
  assert.match(t.notes[0], /^Nothing is playing/);
  const items = (await env.H.queue()).items;
  assert.deepEqual(items, []);
  await env.app.stop();
});

test('buildTimeline works on its own with a given clock and schedules (the server side of the pages)', async () => {
  const env = await setup();
  const { P } = env;
  const now = Date.now() + 1000;
  const data = buildTimeline(P, { hours: 2, now, sched: [{ at: now + 120000, name: 'Gong', list: [{ k: '/x.mp3', secs: 30 }], count: 1, songs: ['x'], after: 'next', main: true }] });
  assert.equal(data.until - data.now, 7200000);
  assert.deepEqual(data.items.map(x => x.kind), ['song', 'sched', 'song', 'song', 'end']);   // (nothing playing: the queue from the top; the gong cuts the first song, then the next goes on)
  const j = timelineJson(P, data);
  assert.equal(j.ok, true); assert.deepEqual(j.rows.map(r => r.name), ['a__200s', 'Gong', 'b__30s', 'c__30s', 'End of the queue']);
  assert.equal(j.rows[1].sub, '1 song: x'); assert.equal(j.rows[0].end, now + 120000); assert.match(j.rows[0].text, /“Gong” cuts in$/); assert.equal(j.playing, null);
  await env.app.stop();
});

test('times written inside the Timeline\'s words follow the 12 / 24 hour clock (a set time, a fade, a folder that plays until a time)', async () => {
  const env = await setup(['a__1800s.mp3', 'b__30s.mp3', 'c__30s.mp3'], 3);
  const { P, H, main } = env;
  const fdir = path.join(env.app.musicDir, 'Bhajans'); makeSongs(fdir, ['f1__30s.mp3']);
  await H.queueFolder({ path: fdir, as: 'folder' });
  const F = P.S.queue.find(x => x.kind === 'folder');
  await H.playFor({ ids: [P.entryId(F)], until: '16:00' });
  await play(env, 0); main.advance(5);
  await H.setAt({ ids: [id(env, 1)], time: hmIn(20 * 60000) });
  const row = async () => { const t = await tl(env); return { sub: t.rows.find(r => r.kind === 'folder').sub, at: t.rows.find(r => r.kind === 'at').sub, text: t.rows[0].text }; };
  let r = await row();
  assert.equal(r.sub, 'folder · plays until 16:00'); assert.match(r.at, /^set to play at (tomorrow )?\d\d:\d\d$/); assert.match(r.text, /^fades out at \d\d:\d\d — /);
  await H.clock12({ on: true });
  r = await row();
  assert.equal(r.sub, 'folder · plays until 4:00 PM'); assert.match(r.at, /^set to play at (tomorrow )?\d{1,2}:\d\d (AM|PM)$/); assert.match(r.text, /^fades out at \d{1,2}:\d\d (AM|PM) — /);
  assert.match((await H.setAt({ ids: [id(env, 2)], time: hmIn(40 * 60000) })).msg, /plays at (tomorrow )?\d{1,2}:\d\d (AM|PM)\. The songs below play after it — \d+:\d\d of silence before it$/);
  await env.app.stop();
});

test("a folder waiting for Play (after a wait or a stop) is a folder row of its own, not a song marked as playing", async () => {
  const env = await setup(["a__200s.mp3", "b__30s.mp3"], 1);
  const { P, H } = env;
  const fdir = path.join(env.app.musicDir, "Bhajans"); makeSongs(fdir, ["f1__30s.mp3", "f2__30s.mp3"]);
  await H.queueFolder({ path: fdir, as: "folder" });
  await H.add({ paths: [env.files[1]] });                       // a, Bhajans, b
  await H.folderOptions({ id: id(env, 1), opts: { how: "time", min: 20 } });
  P.S.current = 1; P.stopped = true; P.needsLoad = { startAt: 0 };   // what a wait or a stop before a folder leaves
  const t = await tl(env);
  assert.deepEqual(kinds(t), ["folder", "song", "end"], names(t).join("|"));
  assert.equal(t.rows[0].name, "Bhajans"); assert.equal(t.rows[0].len, 1200);
  assert.equal(t.rows.some(r => r.current), false, "nothing is playing: no row is the current one");
  await env.app.stop();
});

test("a schedule whose songs are all skipped is not in the Timeline (it will not play)", async () => {
  const env = await setup();
  const now = Date.now() + 1000;
  const data = buildTimeline(env.P, { hours: 2, now, sched: [{ at: now + 120000, name: "Gong", list: [], count: 0, songs: [], allSkipped: true, after: "next", main: true }] });
  assert.deepEqual(data.items.map(x => x.kind), ["song", "song", "song", "end"]);
  await env.app.stop();
});
