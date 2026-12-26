// Coming up (next hour): Skip / Undo a scheduled time, all its times that day, or one of its songs; a skipped time does
// not play; the schedule log says what happened. The scheduler by itself, with a pretend player and a pretend log, and
// the page's handlers (soonSkip, playLog, folder options) with pretend parts.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { Scheduler } = require('../server/audio/scheduler');
const { makeHandlers } = require('../server/audio/handlers');
const { FolderQueue, line } = require('../server/audio/folder-queue');
const { tmpDir } = require('./audio-helpers');
const fs = require('fs');

let clock = new Date(2026, 10, 26, 18, 30, 0);              // Thu 26 Nov 2026
const setClock = (h, m, s = 0, day = 26) => { clock = new Date(2026, 10, day, h, m, s); };
const A = '/music/a.mp3', B = '/music/b.mp3', C = '/music/c.mp3';

function rig(items, extra = {}) {
  const data = { schedules: items.map(i => ({ id: 's1', name: 'Traffic', songs: [{ path: A, name: 'Song A' }, { path: B }], times: ['19:00'], repeat: 'daily', card: 'main', after: 'resume', volume: 80, enabled: true, fired: [], ...i })) };
  const cfg = { get: (k, d) => (data[k] === undefined ? d : data[k]), set: (o) => Object.assign(data, o), saveNow() {} };
  const played = [], logged = [];
  const toasts = [];
  const player = { ver: { sched: 0 }, schedSoon: [], toasts, changed() {}, toast(m) { toasts.push(m); }, isMainCard: (c) => !c || c === 'main', deviceLabel: () => 'Headphones',
    dur: (t) => ({ [A]: 228.4 }[t.path] || 0), schedulePlay: async (item, label, o) => { played.push({ item, label, o }); return { ok: true }; } };
  const schedLog = { write: (lines) => logged.push(...(Array.isArray(lines) ? lines : [lines])) };
  const sc = new Scheduler({ cfg, player, log: () => {}, now: () => clock, schedLog, ...extra });
  return { sc, data, played, logged, player, cfg };
}
const soon = (sc) => sc.upcoming();

test('coming up: each time has a key, its songs (with lengths) and no skip marks', () => {
  setClock(18, 30);
  const { sc } = rig([{}]);
  const [s] = soon(sc);
  assert.equal(s.key, 's1 2026-11-26 19:00');
  assert.deepEqual([s.date, s.time, s.mins, s.count, s.songs], ['2026-11-26', '19:00', 30, 2, ['Song A', 'b']]);
  assert.deepEqual(s.list, [{ k: A, name: 'Song A', secs: 228 }, { k: B, name: 'b' }]);
  assert.equal(s.skipped, undefined); assert.equal(s.allSkipped, undefined);
});

test('Skip this time: it shows as skipped, does not play (not at its time, not twice), is written once; Undo plays it (late, within its time)', async () => {
  setClock(18, 30);
  const { sc, played, logged, data } = rig([{}]);
  const r = sc.skip('s1', '2026-11-26', '19:00');
  assert.deepEqual([r.ok, r.msg], [true, '“Traffic” at 19:00 skipped']);
  assert.deepEqual(data.schedules[0].skips, ['2026-11-26 19:00']);
  assert.equal(soon(sc)[0].skipped, true);
  assert.equal(sc.nextRun(data.schedules[0], clock).getDate(), 27, 'its next time is tomorrow');
  setClock(19, 0, 3); sc.tick(); sc.tick();
  assert.equal(played.length, 0, 'skipped: nothing plays');
  assert.equal(logged.filter(l => /skipped \(Coming up › Skip\)/.test(l)).length, 1, 'written once');
  assert.deepEqual(data.schedules[0].fired, [], 'not marked as played');
  const u = sc.unskip('s1', '2026-11-26', '19:00');
  assert.equal(u.msg, '“Traffic” at 19:00 plays again');
  setClock(19, 0, 40); sc.tick();
  assert.equal(played.length, 1, 'Undo within its time: it plays (late)');
  setClock(19, 1, 0); sc.tick(); assert.equal(played.length, 1, 'once');
  // tomorrow it plays as usual
  setClock(19, 0, 2, 27); sc.tick();
  assert.equal(played.length, 2);
});

test('Skip today: every time of that day; a day that does not match adds only the time asked', () => {
  setClock(6, 0);
  const { sc, data } = rig([{ times: ['07:00', '19:00'], repeat: 'days', days: [4] }]);      // Thursdays
  const r = sc.skip('s1', '2026-11-26', '19:00', true);
  assert.equal(r.msg, '“Traffic” skipped today');
  assert.deepEqual(data.schedules[0].skips.sort(), ['2026-11-26 07:00', '2026-11-26 19:00']);
  assert.deepEqual(soon(sc).map(s => [s.time, !!s.skipped]), [['07:00', true]], 'only the 07:00 time is within the hour');
  const f = sc.skip('s1', '2026-11-27', '19:00', true);              // a Friday: not a day of this schedule
  assert.equal(f.msg, '“Traffic” at 19:00 skipped');
  assert.ok(sc.skip('s1', 'x', '19:00').error && sc.skip('s1', '2026-11-26', '25:00').error && sc.skip('nope', '2026-11-26', '19:00').error);
});

test('skip one song at one time: the others play, it is left out of what the player gets, and written as "skipped beforehand"; Undo puts it back', async () => {
  setClock(18, 30);
  const { sc, played, logged, data } = rig([{ songs: [{ path: A, name: 'Song A' }, { path: B, name: 'Song B' }, { path: C, name: 'Song C' }] }]);
  assert.equal(sc.skipSong('s1', '2026-11-26', '19:00', B, true).msg, '“Song B” skipped at 19:00');
  let s = soon(sc)[0];
  assert.deepEqual([s.count, s.songs, s.list.map(x => !!x.skipped)], [2, ['Song A', 'Song C'], [false, true, false]]);
  setClock(19, 0, 2); sc.tick();
  assert.equal(played.length, 1);
  assert.deepEqual(played[0].item.songs.map(x => x.name), ['Song A', 'Song C']);
  assert.equal(played[0].label, '19:00');
  assert.ok(logged.some(l => /skipped beforehand \(Coming up\): b/.test(l)), logged.join('\n'));
  assert.ok(logged.some(l => /▶  “Traffic” at 19:00 — 2 songs/.test(l)));
  assert.ok(logged.some(l => /songs: Song A · Song C/.test(l)));
  // put back
  setClock(18, 30, 0, 27);
  sc.skipSong('s1', '2026-11-27', '19:00', B, true);
  assert.equal(sc.skipSong('s1', '2026-11-27', '19:00', B, false).msg, '“Song B” plays at 19:00 again');
  assert.deepEqual(data.schedules[0].songSkips && data.schedules[0].songSkips['2026-11-27 19:00'], undefined);
  s = soon(sc)[0];
  assert.deepEqual(s.list.map(x => !!x.skipped), [false, false, false]);
  setClock(19, 0, 2, 27); sc.tick();
  assert.equal(played[1].item.songs.length, 3, 'all three');
});

test('every song skipped: nothing plays and it says so; the time still counts as done', async () => {
  setClock(18, 30);
  const { sc, played, logged, data } = rig([{}]);
  sc.skipSong('s1', '2026-11-26', '19:00', A, true); sc.skipSong('s1', '2026-11-26', '19:00', B, true);
  const s = soon(sc)[0];
  assert.deepEqual([s.allSkipped, s.count, s.songs], [true, 0, []]);
  setClock(19, 0, 2); sc.tick();
  assert.equal(played.length, 0);
  assert.ok(logged.some(l => /every song was skipped — nothing played/.test(l)));
  assert.deepEqual(data.schedules[0].fired, ['2026-11-26 19:00']);
});

test('skips are kept when the schedule is saved again, the schedule list carries them (for the calendar), and old ones are dropped', () => {
  setClock(18, 30);
  const { sc, data } = rig([{}]);
  sc.skip('s1', '2026-11-26', '19:00'); sc.skipSong('s1', '2026-11-26', '19:00', A, true);
  const old = '2026-11-20 19:00';
  data.schedules[0].skips.push(old);
  assert.deepEqual(sc.keepSkips(data.schedules[0].skips), ['2026-11-26 19:00'], 'a week old: dropped; today kept');
  assert.deepEqual(sc.keepSongSkips({ '2026-11-20 19:00': [A], '2026-11-25 19:00': [A, 5] }), { '2026-11-25 19:00': [A] }, 'yesterday on');
  const r = sc.upsert({ id: 's1', name: 'Traffic', songs: [{ path: A }], times: ['19:00'], repeat: 'daily' });
  assert.ok(r.ok);
  assert.ok(data.schedules[0].skips.includes('2026-11-26 19:00') && data.schedules[0].songSkips['2026-11-26 19:00']);
  const l = sc.list().items[0];
  assert.deepEqual(l.skips, ['2026-11-26 19:00']); assert.equal(l.songSkips, undefined);
  // all its times on a day: the words say which day
  assert.match(sc.skip('s1', '2026-11-28', '19:00', true).msg, /at 19:00 skipped$/);
  assert.ok(sc.upsert({ id: 's1', name: 'Traffic', songs: [{ path: A }], times: ['19:00', '20:00'], repeat: 'daily', skips: ['2026-11-29 19:00'] }).ok);
  assert.deepEqual(sc.list().items[0].skips, ['2026-11-26 19:00', '2026-11-28 19:00'], 'a page can’t write them with Save');
  assert.match(sc.skip('s1', '2026-11-26', '19:00', true).msg, /skipped today$/);
  assert.match(sc.skip('s1', '2026-11-27', '19:00', true).msg, /skipped on 2026-11-27$/);
});

test('run now (to try it): written as "tried by hand"; a schedule on another card says so', async () => {
  setClock(12, 0);
  const { sc, logged, played } = rig([{ card: 'alsa/usb' }]);
  await sc.runNow('s1');
  assert.equal(played.length, 1);
  assert.ok(logged[0].includes('(Run now — tried by hand)') && logged[0].includes('2 songs') && logged[0].includes('on another sound card'), logged[0]);
  const ended = rig([{ times: ['07:00'], ends: { '07:00': '08:30' } }]);
  setClock(7, 30);
  ended.sc.fireDue();
  assert.match(ended.logged[0], /— 2 songs, until 08:30/);
});

test('report(): what really played goes into the schedule log (played, skipped, taken out, the end, a note); with no log it does nothing', () => {
  setClock(19, 0);
  const { sc, logged } = rig([{}]);
  const f = new Date(2026, 10, 26, 19, 0, 5).getTime(), t = new Date(2026, 10, 26, 19, 3, 50).getTime();
  assert.deepEqual(sc.report({ kind: 'song', id: 's1', title: 'Song A', outcome: 'played', from: f, to: t, secs: 225, dur: 228 }), { ok: true });
  sc.report({ kind: 'song', id: 's1', title: 'Song B', outcome: 'skipped', from: f, to: t, secs: 12, dur: 300, why: 'Next' });
  sc.report({ kind: 'song', id: 's1', title: 'Song C', outcome: 'notReached', why: 'the schedule ended first' });
  sc.report({ kind: 'song', id: 's1', title: 'Song D', outcome: 'played', from: f, to: t, secs: 100, dur: 400, why: 'cut at 1:40' });
  sc.report({ kind: 'end', id: 's1', time: '19:00', how: 'finished', played: 2, skipped: 1, from: f, to: t, then: 'back to the song' });
  sc.report({ kind: 'note', id: 's1', time: '19:00', text: 'a note' });
  assert.equal(sc.report({ kind: 'what' }).ok, false);
  assert.equal(sc.report(null).ok, false);
  assert.match(logged[0], /♪ played\s+Song A — 19:00:05–19:03:50 \(3:45\)$/, 'a length within 3 s of the song: no "of …"');
  assert.match(logged[1], /⤼ skipped\s+Song B — 19:00:05–19:03:50, after 0:12 of 5:00 \(Next\)/);
  assert.match(logged[2], /⤼ not played\s+Song C \(the schedule ended first\)/);
  assert.match(logged[3], /♪ played\s+Song D — .* \(1:40 of 6:40\) · cut at 1:40/);
  assert.match(logged[4], /^■ {2}“Traffic” at 19:00 finished — 2 played, 1 skipped · 19:00–19:03 \(4 min\) · then back to the song$/);
  assert.match(logged[5], /^· {2}“Traffic” at 19:00: a note$/);
  // no schedLog given: the scheduler works, nothing is written
  const bare = rig([{}], { schedLog: null });
  assert.doesNotThrow(() => { bare.sc.skip('s1', '2026-11-26', '19:00'); bare.sc.report({ kind: 'note', id: 's1', text: 'x' }); });
});

// ---- the page's handlers ----
function handlerRig() {
  const queue = [], ids = new Map();
  const toasts = [];
  const player = { S: { queue }, ver: { queue: 0, settings: 0 }, toasts, lastToast: '', changed() {}, toast(m) { toasts.push(m); this.lastToast = m; }, said: () => ({ ok: true }),
    entryIndex: (id) => queue.findIndex(t => ids.get(t) === +id), queueChanged() { this.ver.queue++; }, ids };
  const add = (t, id) => { queue.push(t); ids.set(t, id); return t; };
  return { player, add, ids };
}

test('handlers: soonSkip (skip, skip the day, one song, undo) and playLog', async () => {
  setClock(18, 30);
  const r = rig([{ times: ['19:00', '20:00'] }]);
  const H = makeHandlers({ player: r.player, scheduler: r.sc, cfg: r.cfg, logs: { play: { recent: async (n) => [`play ${n}`], file: () => '/d/Play log/2026-11.txt', dir: '/d/Play log' },
    sched: { recent: async (n) => [`sched ${n}`], file: () => '/d/Schedule log/2026-11.txt', dir: '/d/Schedule log' } } }).handlers;
  assert.equal((await H.soonSkip({ key: 'junk' })).ok, false);
  assert.equal((await H.soonSkip({ key: 's1 2026-11-26 19:00', skip: true })).ok, true);
  assert.equal(r.sc.upcoming().find(s => s.time === '19:00').skipped, true);
  assert.equal((await H.soonSkip({ key: 's1 2026-11-26 19:00', skip: false })).msg, '“Traffic” at 19:00 plays again');
  assert.equal(r.sc.upcoming().find(s => s.time === '19:00').skipped, undefined);
  assert.equal((await H.soonSkip({ key: 's1 2026-11-26 19:00', day: true })).msg, '“Traffic” skipped today');
  assert.deepEqual(r.data.schedules[0].skips.sort(), ['2026-11-26 19:00', '2026-11-26 20:00']);
  const one = await H.soonSkip({ key: 's1 2026-11-26 19:00', song: A, skip: true });
  assert.equal(one.msg, '“Song A” skipped at 19:00');
  assert.equal((await H.soonSkip({ key: 'nope 2026-11-26 19:00' })).ok, false);
  const play = await H.playLog({ kind: 'play' }), sched = await H.playLog({ kind: 'sched' });
  assert.deepEqual([play.lines, play.kind, play.file], [['play 3000'], 'play', '/d/Play log/2026-11.txt']);
  assert.deepEqual([sched.lines, sched.kind, sched.folder], [['sched 1500'], 'sched', '/d/Schedule log']);
  assert.equal((await makeHandlers({ player: r.player, cfg: r.cfg }).handlers.playLog({})).ok, false, 'no logs: a plain answer');
  assert.ok(r.player.toasts.length >= 3, 'the answers are shown on every open page');
});

test('handlers: a folder entry — info, its own options, a new round, the defaults', async () => {
  const dir = path.join(tmpDir(), 'Bhajans');
  for (const n of ['1.mp3', '2.mp3', '3.mp3']) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, n), 'x'); }
  const data = {}; const cfg = { get: (k, d) => (data[k] === undefined ? d : data[k]), set: (o) => Object.assign(data, o), saveNow() {} };
  const folderQueue = new FolderQueue({ cfg, exts: ['.mp3'] });
  const { player, add } = handlerRig();
  const e = add({ path: line(dir, null), kind: 'folder', folder: dir, fo: null, name: 'Bhajans', ext: 'FOLDER' }, 11);
  const song = add({ path: '/music/a.mp3', name: 'a' }, 12);
  const H = makeHandlers({ player, folderQueue, cfg, scheduler: {} }).handlers;
  // info: the round shows on the row
  const i = await H.folderInfo({ id: 11 });
  assert.deepEqual([i.ok, i.total, i.played, i.round], [true, 3, 0, 1]);
  assert.deepEqual(e.finfo, { played: 0, total: 3, round: 1 });
  assert.equal((await H.folderInfo({ id: 12 })).ok, false, 'a song is not a folder');
  assert.equal((await H.folderInfo({ id: 99 })).ok, false);
  // its own options: the entry's line follows, the old round info goes
  const o = await H.folderOptions({ id: 11, opts: { how: 'time', min: 15, order: 'name', bogus: 1 } });
  assert.deepEqual([o.ok, o.fo.how, o.fo.min, o.fo.bogus, o.foEff.order], [true, 'time', 15, undefined, 'name']);
  assert.equal(e.fo.min, 15); assert.equal(e.finfo, null);
  assert.equal(e.path, line(dir, e.fo));
  const back = await H.folderOptions({ id: 11, opts: null });
  assert.deepEqual([back.fo, back.foEff.how, e.fo, e.path], [null, 'count', null, line(dir, null)]);
  assert.ok(player.ver.queue >= 2, 'saved with the queue');
  // a new round
  await folderQueue.pick(dir, { how: 'all', order: 'name' });
  const r = await H.folderNewRound({ id: 11 });
  assert.match(r.msg, /“Bhajans”: a new round/);
  assert.equal((await folderQueue.info(dir, null)).played, 0);
  // defaults
  assert.equal((await H.folderDefaults({})).defaults.n, 4);
  const d = await H.folderDefaults({ opts: { how: 'all', order: 'name' } });
  assert.deepEqual([d.defaults.how, d.defaults.order], ['all', 'name']);
  assert.equal(data.folderDefaults.how, 'all');
  assert.equal(song.finfo, undefined);
  assert.equal((await makeHandlers({ player, cfg }).handlers.folderInfo({ id: 11 })).ok, false, 'no folder queue: a plain answer');
});
