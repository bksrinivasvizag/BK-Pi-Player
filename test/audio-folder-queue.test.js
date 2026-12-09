// A folder in the queue (server/audio/folder-queue.js + rotation.js): the song options of a folder entry, the round
// (no song twice until every song has played), a number of songs / a time / all, by name or at random, "pass over",
// songs added later, subfolders, and what it says when the folder can't be read. Real folders in a temp dir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./audio-helpers');
const FQ = require('../server/audio/folder-queue');
const { FolderQueue, makeFolderQueue, DEFAULTS, cleanOpts, parse, line, folderTrack, isFolderLine, PREFIX } = FQ;
const { scanFolder, pickRotation, advanceRotation, nextValid, emptyRot } = require('../server/audio/rotation');

const memCfg = (data = {}) => ({ data, get: (k, d) => (data[k] === undefined ? d : data[k]), set: (o) => Object.assign(data, o) });
const EXTS = ['.mp3'];
function makeFolder(names, root = tmpDir()) {
  const dir = path.join(root, 'Bhajans');
  for (const n of names) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); }
  return dir;
}
const base =(r) => r.paths.map(p => path.basename(p));
// a seeded random (the tests do not depend on luck)
const seeded = (seed = 7) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const five = ['1.mp3', '2.mp3', '3.mp3', '4.mp3', '5.mp3'];
const mk = (over = {}) => { const cfg = memCfg(); return { cfg, fq: new FolderQueue({ cfg, exts: EXTS, rand: seeded(), ...over }) }; };

test('the entry line: bkfolder:{p,o} — parsed, cleaned, and only for absolute folders', () => {
  const dir = makeFolder(['a.mp3']);
  assert.equal(line(dir, null), PREFIX + JSON.stringify({ p: dir }));
  assert.ok(isFolderLine(line(dir)) && !isFolderLine('/music/a.mp3') && !isFolderLine(null));
  const l = line(dir, { how: 'time', min: 12, order: 'name', junk: 1 });
  const p = parse(l);
  assert.equal(p.folder, dir);
  assert.deepEqual([p.opts.how, p.opts.min, p.opts.order, p.opts.junk], ['time', 12, 'name', undefined]);
  assert.equal(parse(line(dir)).opts, null, 'no options of its own: the defaults');
  assert.equal(parse(PREFIX + JSON.stringify({ p: 'relative/dir' })), null);
  assert.equal(parse(PREFIX + 'not json'), null);
  // options are cleaned: wrong values fall back, numbers are limited
  assert.deepEqual(cleanOpts({ how: 'bogus', n: 9999, min: 0, order: 'x', then: 'stop', sub: false }),
    { ...DEFAULTS, n: 200, min: DEFAULTS.min, then: 'stop', sub: false });
  assert.equal(cleanOpts(null), null);
  const t = folderTrack(l);
  assert.deepEqual([t.kind, t.folder, t.name, t.ext, t.fo.how], ['folder', dir, 'Bhajans', 'FOLDER', 'time']);
  assert.equal(folderTrack('nope'), null);
});

test('scanFolder: songs of the folder and its subfolders by name (1, 2, 10), hidden files left out, unreadable → null', async () => {
  const dir = makeFolder(['10.mp3', '2.mp3', '1.mp3', '.hidden.mp3', 'note.txt', 'sub/3.mp3', 'sub/deep/4.mp3', '$RECYCLE/x.mp3']);
  assert.deepEqual(await scanFolder(dir, new Set(EXTS)), ['1.mp3', '2.mp3', 'sub/3.mp3', 'sub/deep/4.mp3', '10.mp3']);
  assert.deepEqual(await scanFolder(dir, new Set(EXTS), 20000, 0), ['1.mp3', '2.mp3', '10.mp3'], 'no subfolders');
  assert.deepEqual(await scanFolder(dir, new Set(EXTS), 20000, 6, (n) => n !== '2.mp3'), ['1.mp3', 'sub/3.mp3', 'sub/deep/4.mp3', '10.mp3'], 'accept() leaves a file out');
  assert.equal(await scanFolder(path.join(dir, 'nope'), new Set(EXTS)), null);
});

test('a number of songs, at random: a round plays every song once before any plays again; then a new round', async () => {
  const dir = makeFolder(five);
  const { fq } = mk();
  const seen = [];
  for (let i = 0; i < 5; i++) {
    const r = await fq.pick(dir, { how: 'count', n: 1, order: 'random' });
    assert.ok(r.ok && r.paths.length === 1, JSON.stringify(r));
    seen.push(path.basename(r.paths[0]));
    assert.equal(r.total, 5);
  }
  assert.deepEqual([...seen].sort(), five, 'every song once in round 1');
  const info = await fq.info(dir, { how: 'count', n: 1 });
  assert.deepEqual([info.round, info.played, info.total], [2, 0, 5], 'all played: round 2 begins');
  const r6 = await fq.pick(dir, { how: 'count', n: 1 });
  assert.equal(r6.round, 2);
  assert.notEqual(path.basename(r6.paths[0]), seen[4], 'not the song that just played, while there are others');
});

test('by name: 1, 2, 3 … in order, going on from where it stopped, 10 after 9 (not after 1)', async () => {
  const dir = makeFolder(['1.mp3', '2.mp3', '3.mp3', '9.mp3', '10.mp3']);
  const { fq } = mk();
  const o = { how: 'count', n: 2, order: 'name' };
  assert.deepEqual(base(await fq.pick(dir, o)), ['1.mp3', '2.mp3']);
  assert.deepEqual(base(await fq.pick(dir, o)), ['3.mp3', '9.mp3']);
  const third = await fq.pick(dir, o);
  assert.equal(base(third)[0], '10.mp3');
  assert.equal(third.paths.length, 2, 'the last song, then the first of the next round');
});

test('all songs: everything not played yet in this round', async () => {
  const dir = makeFolder(five);
  const { fq } = mk();
  const first = await fq.pick(dir, { how: 'count', n: 2, order: 'name' });
  assert.equal(first.paths.length, 2);
  const rest = await fq.pick(dir, { how: 'all', order: 'name' });
  assert.deepEqual(base(rest), ['3.mp3', '4.mp3', '5.mp3']);
  assert.equal(rest.played, 0, 'the round is complete: a new one begins');
  assert.equal(rest.round, 2);
});

test('a time: as many whole songs as fit; none cut off; songs longer than the time are left out; nothing fits → a plain reason', async () => {
  const dir = makeFolder(['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'long.mp3']);
  const len = { 'a.mp3': 100, 'b.mp3': 80, 'c.mp3': 60, 'd.mp3': 200, 'long.mp3': 900 };
  const measure = (f) => len[path.basename(f)] || 0;
  const { fq } = mk({ measure });
  const r = await fq.pick(dir, { how: 'time', min: 4, order: 'name' });      // 240 s
  assert.ok(r.ok);
  assert.deepEqual(base(r), ['a.mp3', 'b.mp3', 'c.mp3'], 'by name: in order until the next would not fit (d = 200 s)');
  assert.equal(r.secs, 240);
  assert.equal(r.long, 1, 'the 15 min song is longer than the time');
  assert.equal(r.total, 4, 'the long one is not in the round');
  const rnd = await fq.pick(dir, { how: 'time', min: 4, order: 'random' });
  assert.ok(rnd.secs <= 240 && rnd.secs > 0);
  assert.ok(!base(rnd).includes('long.mp3'));
  const none = await fq.pick(dir, { how: 'time', min: 1 });                // 60 s: only c fits
  assert.ok(none.ok, 'c fits in a minute');
  const tiny = new FolderQueue({ cfg: memCfg(), exts: EXTS, measure: () => 500 });
  const e = await tiny.pick(dir, { how: 'time', min: 1 });
  assert.equal(e.ok, false);
  assert.match(e.error, /No song in “Bhajans” is 1 min or shorter/);
});

test('each song at most N min: a long song counts as N min (it is faded out then)', async () => {
  const dir = makeFolder(['a.mp3', 'b.mp3', 'c.mp3']);
  const { fq } = mk({ measure: () => 600 });                                // 10 min each
  const whole = await fq.pick(dir, { how: 'time', min: 5, cut: 'whole' });
  assert.equal(whole.ok, false, 'whole songs of 10 min do not fit in 5 min');
  const cut = await fq.pick(dir, { how: 'time', min: 5, cut: 'cut', cutMin: 2, order: 'name' });
  assert.ok(cut.ok);
  assert.equal(cut.paths.length, 2, 'two parts of 2 min fit in 5 min');
  assert.equal(cut.secs, 240);
});

test('"any song, chosen afresh": a song may come again, but not the ones that just played while there are others', async () => {
  const dir = makeFolder(['a.mp3', 'b.mp3', 'c.mp3']);
  const { fq, cfg } = mk();
  const o = { how: 'count', n: 2, rep: 'fresh' };
  const r1 = await fq.pick(dir, o), r2 = await fq.pick(dir, o);
  const left = ['a.mp3', 'b.mp3', 'c.mp3'].filter(f => !base(r1).includes(f))[0];
  assert.ok(base(r2).includes(left), 'the song left out comes next');
  assert.equal(base(r2).length, 2);
  assert.deepEqual((await fq.info(dir, o)).played, 0, 'nothing is counted as played');
  assert.ok(Object.keys(cfg.data.folderRot).length >= 1);
});

test('when every song has played: "start a new round" or "pass the folder over" until its round is started again', async () => {
  const dir = makeFolder(['a.mp3', 'b.mp3', 'c.mp3']);
  const { fq } = mk();
  const o = { how: 'count', n: 2, order: 'name', done: 'skip' };
  assert.deepEqual(base(await fq.pick(dir, o)), ['a.mp3', 'b.mp3']);
  const last = await fq.pick(dir, o);
  assert.deepEqual(base(last), ['c.mp3'], 'only what is left of the round');
  const over = await fq.pick(dir, o);
  assert.equal(over.ok, false); assert.equal(over.done, true);
  assert.match(over.error, /Every song of “Bhajans” has played/);
  await fq.reset(dir, o);
  const again = await fq.pick(dir, o);
  assert.ok(again.ok);
  assert.equal(again.round, 2);
  assert.deepEqual(base(again), ['a.mp3', 'b.mp3']);
});

test('songs added to the folder later: they join the round, or play first', async () => {
  const dir = makeFolder(['1.mp3', '2.mp3', '3.mp3', '4.mp3']);
  const { fq } = mk();
  const join = { how: 'count', n: 1, order: 'name', newSongs: 'join' }, first = { ...join, newSongs: 'first' };
  assert.deepEqual(base(await fq.pick(dir, join)), ['1.mp3']);
  fs.writeFileSync(path.join(dir, '0new.mp3'), 'x');
  assert.deepEqual(base(await fq.pick(dir, join)), ['0new.mp3'], 'join: it takes its place by name in the round (0new sorts before 2)');
  assert.deepEqual(base(await fq.pick(dir, join)), ['2.mp3']);
  // the other folder: "first" puts the new song first
  const dir2 = makeFolder(['1.mp3', '2.mp3', '3.mp3'], tmpDir());
  const q2 = mk().fq;
  assert.deepEqual(base(await q2.pick(dir2, first)), ['1.mp3']);
  fs.writeFileSync(path.join(dir2, '9new.mp3'), 'x');
  assert.deepEqual(base(await q2.pick(dir2, first)), ['9new.mp3'], 'the new song plays first');
  assert.deepEqual(base(await q2.pick(dir2, first)), ['2.mp3']);
});

test('subfolders: with them (default) the songs of subfolders play too; without, only the folder; each has its own round', async () => {
  const dir = makeFolder(['1.mp3', 'sub/2.mp3']);
  const { fq } = mk();
  const withSub = await fq.pick(dir, { how: 'all', order: 'name', sub: true });
  assert.deepEqual(withSub.paths.map(p => path.relative(dir, p).replace(/\\/g, '/')), ['1.mp3', 'sub/2.mp3']);
  const top = await fq.pick(dir, { how: 'all', order: 'name', sub: false });
  assert.deepEqual(base(top), ['1.mp3'], 'its own round: only the top folder');
  assert.equal(top.total, 1);
});

test('a folder that can\'t be read, or has no songs → a plain reason, nothing counted', async () => {
  const { fq } = mk();
  const gone = await fq.pick(path.join(tmpDir(), 'missing'), {});
  assert.equal(gone.ok, false); assert.match(gone.error, /can’t be read now/);
  const empty = path.join(tmpDir(), 'Empty'); fs.mkdirSync(empty);
  const none = await fq.pick(empty, {});
  assert.equal(none.ok, false); assert.match(none.error, /No songs in the folder “Empty”/);
  assert.equal((await fq.info(path.join(tmpDir(), 'missing'))).ok, false);
});

test('the defaults of Settings apply to an entry with no options of its own; the round is remembered (config), also after a restart', async () => {
  const dir = makeFolder(five);
  const cfg = memCfg();
  const a = new FolderQueue({ cfg, exts: EXTS, rand: seeded() });
  assert.deepEqual(a.defaults(), DEFAULTS);
  assert.deepEqual(a.setDefaults({ how: 'all', order: 'name' }).how, 'all');
  const all = await a.pick(dir, null);
  assert.equal(all.paths.length, 5, 'the default: all songs');
  const o = { how: 'count', n: 2, order: 'name' };
  const r1 = await a.pick(dir, o);
  // a new FolderQueue on the same config (the player restarted): the round goes on
  const b = new FolderQueue({ cfg, exts: EXTS, rand: seeded() });
  const r2 = await b.pick(dir, o);
  assert.deepEqual([...base(r1), ...base(r2)].sort(), ['1.mp3', '2.mp3', '3.mp3', '4.mp3'], 'no song twice');
  const i = await b.info(dir, o);
  assert.deepEqual([i.total, i.played], [5, 4]);
  await b.reset(dir, o);
  assert.equal((await b.info(dir, o)).played, 0);
});

test('only the last 300 rounds are kept; pickTracks gives the track objects the queue needs', async () => {
  const cfg = memCfg();
  const fq = new FolderQueue({ cfg, exts: EXTS });
  for (let i = 0; i < 305; i++) fq.setRot(`k${i}`, { played: [], last: [], seen: [], round: 1, len: {} });
  assert.equal(Object.keys(cfg.data.folderRot).length, 300);
  const dir = makeFolder(['a.mp3']);
  const r = await fq.pickTracks(dir, { how: 'count', n: 1 });
  assert.ok(r.ok);
  assert.deepEqual(r.tracks.map(t => [t.name, t.ext]), [['a', 'MP3']]);
  assert.equal((await fq.pickTracks('relative', {})).ok, false);
});

test('makeFolderQueue (the Pi): lengths from the durations (ffprobe) when needed, unfinished downloads left out, tracks from the library', async () => {
  const dir = makeFolder(['a.mp3', 'b.mp3', 'c.mp3.part', 'Song [abcdefghijk] [128k].mp3']);
  const known = { [path.join(dir, 'a.mp3')]: 100 };
  const probed = [];
  const durations = { get: (p) => known[p] || 0, probe: async (p) => { probed.push(path.basename(p)); return 90; } };
  const fq = makeFolderQueue({ cfg: memCfg(), durations, rand: seeded() });
  const r = await fq.pickTracks(dir, { how: 'time', min: 10, order: 'name' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(!probed.includes('a.mp3'), 'a length that is known is not measured again');
  assert.ok(probed.includes('b.mp3'));
  assert.ok(r.tracks.every(t => t.root === dir && t.path), 'library tracks (root, name, ext)');
  assert.ok(!base(r).includes('c.mp3.part'));
});

test('pickRotation / advanceRotation / nextValid: the rules by themselves', () => {
  const files = ['a', 'b', 'c', 'd'];
  const seq = [];
  let rot = emptyRot();
  for (let i = 0; i < 4; i++) { const p = pickRotation(files, rot, { k: 1 }, 'name'); seq.push(p[0]); rot = advanceRotation(files, rot, p); }
  assert.deepEqual(seq, ['a', 'b', 'c', 'd']);
  assert.deepEqual([rot.round, rot.played.length], [2, 0]);
  assert.equal(pickRotation(files, rot, { k: 1 }, 'name', Math.random, ['a'])[0], 'b', '"play another": not the excluded song');
  assert.equal(nextValid(files, { next: ['a'], played: [] }, { k: 1 }), true);
  assert.equal(nextValid(files, { next: ['a', 'a'], played: [] }, { k: 2 }), false, 'no song twice');
  assert.equal(nextValid(files, { next: ['z'], played: [] }, { k: 1 }), false, 'a song taken out of the folder');
  assert.equal(nextValid(files, { next: ['a'], played: ['a'] }, { k: 1 }), false, 'already played, others left');
});
