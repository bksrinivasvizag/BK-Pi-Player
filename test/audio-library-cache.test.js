// The library's speed fixes (1.3.0, from the BK Audio Player): folders read 12 at a time, level by level (the same songs
// in the same order as before); the last scan of each folder kept in library-cache/, so the library is there at once at
// the next start while it is read again (written only when the songs changed); search ranking with its patterns made once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./audio-helpers');
const { Library, scanFolder, rankResults, searchRank, mapPool } = require('../server/audio/library');

function tree(root, files) {
  for (const f of files) { const p = path.join(root, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); }
}

test('mapPool: n at a time, the results in order', async () => {
  let running = 0, most = 0;
  const out = await mapPool([5, 1, 4, 2, 3, 0, 6], 3, async (v) => { running++; most = Math.max(most, running); await new Promise(r => setTimeout(r, v * 3)); running--; return v * 10; });
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0, 60]);
  assert.equal(most, 3);
  assert.deepEqual(await mapPool([], 4, async () => 1), []);
});

test('the scan: songs of every level, hidden / $ / lost+found skipped, unfinished downloads skipped, sorted', async () => {
  const root = tmpDir('lib');
  tree(root, ['b.mp3', 'a.mp3', 'notes.txt', 'Z/2.mp3', 'Z/1.flac', 'A/x/y/deep.mp3', '.hidden/h.mp3', '$RECYCLE.BIN/r.mp3', 'lost+found/l.mp3',
    'Y/song.mp3.part', 'Y/ok.m4a']);
  const t = await scanFolder(root);
  assert.deepEqual(t.map(x => path.relative(root, x.path).split(path.sep).join('/')), ['a.mp3', 'b.mp3', 'A/x/y/deep.mp3', 'Y/ok.m4a', 'Z/1.flac', 'Z/2.mp3']);
});

test('the cache: shown at once at the next start while the folder is read again; written only when the songs changed', async () => {
  const root = tmpDir('lib'), cacheDir = path.join(tmpDir('libc'), 'library-cache');
  tree(root, ['a.mp3', 'S/b.mp3']);
  const l1 = new Library({ cacheDir });
  await l1.load([{ path: root }]);
  await new Promise(r => setTimeout(r, 50));
  const files = fs.readdirSync(cacheDir);
  assert.equal(files.length, 1);
  const file = path.join(cacheDir, files[0]);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.files.map(f => f.split(path.sep).join('/')), ['a.mp3', 'S/b.mp3']);
  const m1 = fs.statSync(file).mtimeMs;
  l1.close();
  // the next start: a song was added meanwhile — the cached list first, then the new scan
  tree(root, ['S/c.mp3']);
  const l2 = new Library({ cacheDir });
  const seen = [];
  l2.on('change', () => { const f = l2.folders[0]; if (f) seen.push(`${f.scanning ? 'scanning' : 'done'}:${f.tracks.length}`); });
  await l2.load([{ path: root }]);
  assert.ok(seen.includes('scanning:2'), `the cached songs while it is read again (${seen.join(' ')})`);
  assert.equal(seen[seen.length - 1], 'done:3');
  assert.ok(l2.track(path.join(root, 'S', 'c.mp3')));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).files.length, 3, 'renewed: the songs changed');
  const m2 = fs.statSync(file).mtimeMs;
  await l2.scan(l2.folders[0]);
  assert.equal(fs.statSync(file).mtimeMs, m2, 'nothing changed: not written again');
  assert.ok(m2 >= m1);
  // a folder taken out: its cache goes too
  l2.remove(root);
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(fs.readdirSync(cacheDir).filter(f => f.endsWith('.json')), []);
  l2.close();
  // no cache dir: nothing kept (as before)
  const l3 = new Library();
  await l3.load([{ path: root }]);
  assert.equal(l3.folders[0].tracks.length, 3);
  l3.close();
});

test('a scan that takes too long (a slow NAS at power-on): the songs of the last scan stay, and the cache is not emptied', async () => {
  const root = tmpDir('lib'), cacheDir = path.join(tmpDir('libc'), 'library-cache');
  tree(root, ['a.mp3', 'S/b.mp3']);
  const l1 = new Library({ cacheDir });
  await l1.load([{ path: root }]);
  await new Promise(r => setTimeout(r, 50));
  l1.close();
  const file = path.join(cacheDir, fs.readdirSync(cacheDir)[0]);
  const readdir = fs.promises.readdir;
  fs.promises.readdir = () => new Promise(() => {});          // (the folder does not answer)
  try {
    const l2 = new Library({ cacheDir, scanTimeoutMs: 80 });
    await l2.load([{ path: root }]);
    assert.equal(l2.folders[0].tracks.length, 2, 'the songs of the last scan');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).files.length, 2, 'the cache is kept');
    l2.close();
    const l3 = new Library({ scanTimeoutMs: 80 });               // (no cache: nothing to show, as before)
    await l3.load([{ path: root }]);
    assert.equal(l3.folders[0].tracks.length, 0);
    l3.close();
  } finally { fs.promises.readdir = readdir; }
});

test('search ranking: the same order as before (names that start with it first, then word starts, then anywhere)', () => {
  const songs = ['Om Shanti', '01 - Om Namah', 'Shanti Om', 'Baba Om', 'Atom song', 'Zoom', 'om', 'My Om Shanti', 'Omkar'].map(name => ({ name }));
  for (const q of ['om', 'om shanti', 'shanti']) {
    const terms = q.split(' ');
    const old = songs.map((t, i) => ({ t, i, r: searchRank(t, q, terms[0]) }))
      .sort((a, b) => a.r - b.r || new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare(a.t.name.replace(/^[\s\d._\-–—()[\]#]+/, ''), b.t.name.replace(/^[\s\d._\-–—()[\]#]+/, '')) || a.i - b.i)
      .map(x => x.t.name);
    assert.deepEqual(rankResults(songs, q, terms).map(t => t.name), old, q);
  }
  assert.deepEqual(rankResults(songs, 'om shanti', ['om', 'shanti']).slice(0, 3).map(t => t.name), ['Om Shanti', 'My Om Shanti', 'om']);
  assert.equal(rankResults(songs, '', []), songs);
});
