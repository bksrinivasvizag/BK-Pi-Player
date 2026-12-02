// The Video player's Library, like the audio player's: Favourites, Recently played, Most played, YouTube videos (the
// download folder), and a folder showing everything in it (its sub-folders too).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeFiles, settle, tmpDir } = require('./helpers');

test('playing fills Recently played and Most played; ♡ keeps Favourites — remembered after a restart', async () => {
  const root = tmpDir();
  const env = await makeApp({ root });
  const files = makeFiles(path.join(root, 'videos'), ['a.mp4', 'b.mp4']);
  await env.H.add({ paths: files, how: 'end' });
  const id = (i) => env.V.S.queue[i].id;
  await env.H.play({ id: id(0) }); await settle();
  await env.H.play({ id: id(1) }); await settle();
  await env.H.play({ id: id(1) }); await settle();
  const recent = await env.H.coll({ name: 'recent' });
  assert.deepEqual(recent.items.map(x => x.name), ['b', 'a'], 'newest first, each once');
  assert.ok(recent.items[0].at > 0);
  const most = await env.H.coll({ name: 'most' });
  assert.deepEqual(most.items.map(x => [x.name, x.n]), [['b', 2], ['a', 1]]);
  // ♡ the playing one
  assert.equal(env.V.state().fav, false);
  const f = await env.H.fav({});
  assert.equal(f.ok, true); assert.equal(f.fav, true);
  assert.equal(env.V.state().fav, true);
  // ♡ a library file by its path, then off again
  assert.equal((await env.H.fav({ path: files[0], on: true })).fav, true);
  assert.deepEqual((await env.H.coll({ name: 'favs' })).items.map(x => x.name), ['b', 'a']);
  assert.equal((await env.H.fav({ path: files[0], on: false })).fav, false);
  const c = await env.H.collCounts();
  assert.deepEqual([c.favs, c.recent, c.most], [1, 2, 2]);
  // taken out of a list / the list emptied
  await env.H.collForget({ name: 'recent', paths: [files[1]] });
  assert.deepEqual((await env.H.coll({ name: 'recent' })).items.map(x => x.name), ['a']);
  await env.app.stop();
  const again = await makeApp({ root });
  assert.deepEqual((await again.H.coll({ name: 'favs' })).items.map(x => x.name), ['b'], 'Favourites kept');
  assert.deepEqual((await again.H.coll({ name: 'most' })).items.map(x => x.n), [2, 1], 'Most played kept');
  await again.H.collForget({ name: 'most' });
  assert.equal((await again.H.collCounts()).most, 0);
  assert.equal((await again.H.coll({ name: 'nope' })).ok, false);
  await again.app.stop();
});

test('a file that is gone leaves the lists; YouTube videos lists the download folder, newest first', async () => {
  const root = tmpDir();
  const env = await makeApp({ root });
  const [a] = makeFiles(path.join(root, 'videos'), ['gone.mp4']);
  await env.H.add({ paths: [a], how: 'end' });
  await env.H.play({ id: env.V.S.queue[0].id }); await settle();
  require('fs').unlinkSync(a);
  assert.equal((await env.H.coll({ name: 'recent' })).items.length, 0);
  // the YouTube download folder (Settings › YouTube › Video player)
  const yt = env.app.youtube.saveFolder();
  makeFiles(yt, ['old.mp4']);
  await new Promise(r => setTimeout(r, 20));
  makeFiles(yt, ['new.mp4', 'sub/inner.webm', 'half.mp4.part', 'notes.txt']);
  const y = await env.H.coll({ name: 'yt' });
  assert.equal(y.ok, true);
  assert.deepEqual(y.items.map(x => x.name).sort(), ['inner', 'new', 'old']);
  assert.equal(y.items[y.items.length - 1].name, 'old', 'the oldest last');
  assert.equal((await env.H.collCounts()).yt, 3);
  await env.app.stop();
});

test('a folder shows everything in it, its sub-folders too (deep); the folder itself only its own files', async () => {
  const root = tmpDir();
  const env = await makeApp({ root });
  const lib = path.join(root, 'videos', 'lib');
  makeFiles(lib, ['top.mp4', 'one/a.mp4', 'one/two/b.jpg']);
  assert.equal((await env.H.folderAdd({ path: lib })).ok, true);
  const scanned = () => { const f = (env.app.library.list() || []).find(x => x.root === lib); return f && !f.scanning && f.count === 3; };
  for (let i = 0; i < 150 && !scanned(); i++) await new Promise(r => setTimeout(r, 20));
  assert.ok(scanned(), 'the folder was read');
  const flat = await env.H.browse({ root: lib });
  assert.deepEqual(flat.songs.map(s => s.name), ['top']);
  assert.deepEqual(flat.subs.map(s => s.name), ['one']);
  const deep = await env.H.browse({ root: lib, deep: true });
  assert.deepEqual(deep.songs.map(s => s.name).sort(), ['a', 'b', 'top']);
  const sub = await env.H.browse({ root: lib, key: 'one', deep: true });
  assert.deepEqual(sub.songs.map(s => s.name).sort(), ['a', 'b']);
  await env.app.stop();
});

test('the lists are refused while the Pi is an audio player (no video player)', async () => {
  const env = await makeApp({ profile: 'audio' });
  assert.equal((await env.H.coll({ name: 'favs' })).ok, false);
  assert.equal((await env.H.fav({})).ok, false);
  await env.app.stop();
});
