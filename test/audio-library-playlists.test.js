// Library scanning / search / browse, and saved playlists (inside the app and as .m3u8 files).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, tmpDir } = require('./audio-helpers');
const { scanFolder, buildTree } = require('../server/audio/library');
const { parseM3U } = require('../server/audio/playlists');

test('scan: every desktop format, video files marked, hidden folders and unfinished downloads skipped', async () => {
  const root = tmpDir('lib');
  makeSongs(root, ['A/one.mp3', 'A/two.flac', 'A/B/three.opus', 'A/B/movie.mkv', 'four.m4a', 'five.wav', 'six.ogg', 'seven.aac', 'eight.wma.txt',
    '.hidden/x.mp3', '$RECYCLE.BIN/y.mp3', 'Song [abcdefghijk] [192k].webm', 'Song.mp3.part', 'clip.avi', 'tape.mpg', 'old.wmv', 'x.flv', 'y.m4b']);
  const t = await scanFolder(root);
  const n = t.map(x => x.name + '.' + x.ext.toLowerCase()).sort();
  assert.deepEqual(n, ['clip.avi', 'five.wav', 'four.m4a', 'movie.mkv', 'old.wmv', 'one.mp3', 'seven.aac', 'six.ogg', 'tape.mpg', 'three.opus', 'two.flac', 'x.flv', 'y.m4b'].sort());
  assert.equal(t.find(x => x.name === 'movie').video, true);
  assert.equal(t.find(x => x.name === 'one').video, undefined);
  const tree = buildTree(t);
  assert.equal(tree.count, 13);
  assert.equal(tree.children.get('A').count, 4);
  assert.equal(tree.children.get('A').children.get('B').count, 2);
});

test('library: add a folder, search ranking (names that start with the words first), browse, enable / disable', async () => {
  const env = await makeApp();
  const dir = path.join(env.root, 'music', 'Bhajans');
  makeSongs(dir, ['Om Shiva.mp3', '075 SHIVA BABA.mp3', 'Mera Shiv.mp3', 'Sub/Shiva sub.mp3', 'Sub/Other.mp3']);
  const r = await env.H.folderAdd({ path: dir });
  assert.equal(r.ok, true);
  await new Promise(res => setTimeout(res, 100)); await settle();
  const s = await env.H.search({ q: 'shiva' });
  assert.deepEqual(s.items.map(x => x.name), ['Shiva sub', '075 SHIVA BABA', 'Om Shiva']);   // starts with it · after a track number · a word starts with it
  const b = await env.H.browse({ root: dir });
  assert.deepEqual(b.subs.map(x => [x.name, x.count]), [['Sub', 2]]);
  assert.equal(b.songs.length, 3);
  const lib = env.app.library.payload();
  assert.equal(lib.folders[0].tracks.length, 5);
  assert.deepEqual(lib.folders[0].tracks.find(x => x[1] === 'Other'), [path.join(dir, 'Sub', 'Other.mp3'), 'Other', 'MP3', 'Sub', 0]);
  await env.H.folderEnable({ root: dir, enabled: false });
  assert.equal((await env.H.search({ q: 'shiva' })).total, 0);
  const outside = await env.H.folderAdd({ path: tmpDir('elsewhere') });
  assert.equal(outside.ok, false, 'only folders on the Pi music folder / pendrives / NAS');
  await env.app.stop();
});

test('fsList shows the places and subfolders, never folders outside them; mkdir makes a folder', async () => {
  const env = await makeApp();
  const music = env.app.musicDir;
  fs.mkdirSync(path.join(music, 'Morning'), { recursive: true });
  fs.mkdirSync(path.join(music, 'System Volume Information'), { recursive: true });   // Windows' hidden folder on pendrives
  fs.mkdirSync(path.join(music, '.Trashes'), { recursive: true });
  const places = await env.H.fsList({});
  assert.equal(places.places[0].path, music);
  const l = await env.H.fsList({ path: music });
  assert.deepEqual(l.dirs.map(d => d.name), ['Morning']);
  assert.equal((await env.H.fsList({ path: path.dirname(env.root) })).ok, false);
  const m = await env.H.mkdir({ path: music, name: 'YouTube' });
  assert.equal(m.ok, true); assert.ok(fs.existsSync(path.join(music, 'YouTube')));
  assert.equal((await env.H.mkdir({ path: music, name: '../escape' })).ok, false);
  await env.app.stop();
});

test('playlists inside the app: save, list, load exactly as saved, add (no duplicates), delete', async () => {
  const env = await makeApp();
  const files = makeSongs(path.join(env.root, 'music', 'S'), ['a.mp3', 'b.mp3', 'c.mp3']);
  await env.H.add({ paths: files.slice(0, 2) });
  assert.equal((await env.H.playlistSave({ name: 'Morning' })).ok, true);
  let pl = await env.H.playlists();
  assert.deepEqual(pl.items.map(p => [p.name, p.count]), [['Morning', 2]]);
  const add = await env.H.playlistAdd({ name: 'Morning', paths: [files[1], files[2]] });
  assert.match(add.msg, /Added 1 song to “Morning” \(1 already in it\)/);
  await env.H.playlistLoad({ name: 'Morning', replace: true });
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['a', 'b', 'c']);
  const exp = await env.H.playlistExport({ name: 'Morning' });
  assert.match(exp.text, /^#EXTM3U\n#PLAYLIST:Morning\n#EXTINF:-1,a\n/);
  await env.H.playlistDelete({ name: 'Morning' });
  pl = await env.H.playlists();
  assert.equal(pl.items.length, 0);
  await env.app.stop();
});

test('playlists folder: saved as .m3u8 files (app playlists copied there)', async () => {
  const env = await makeApp();
  const files = makeSongs(path.join(env.root, 'music', 'S'), ['a.mp3', 'b.mp3']);
  await env.H.add({ paths: files });
  await env.H.playlistSave({ name: 'Evening' });
  const folder = path.join(env.app.musicDir, 'Playlists'); fs.mkdirSync(folder);
  const r = await env.H.playlistFolder({ path: folder });
  assert.equal(r.ok, true); assert.match(r.msg, /copied 1 existing playlist/);
  assert.ok(fs.existsSync(path.join(folder, 'Evening.m3u8')));
  await env.H.playlistSave({ name: 'Night' });
  assert.match(fs.readFileSync(path.join(folder, 'Night.m3u8'), 'utf8'), /#EXTINF:-1,b\n/);
  const pl = await env.H.playlists();
  assert.deepEqual(pl.items.map(p => p.name).sort(), ['Evening', 'Night']);
  await env.app.stop();
});

test('a playlist made on a Windows PC finds the same songs in the Pi library by folder + file name', async () => {
  const env = await makeApp();
  const dir = path.join(env.root, 'music', 'Bhajans');
  makeSongs(dir, ['Om Shanti.mp3', 'Baba.flac']);
  await env.H.folderAdd({ path: dir });
  await new Promise(res => setTimeout(res, 100)); await settle();
  const text = '#EXTM3U\r\n#EXTINF:-1,Om Shanti\r\nD:\\Music\\Bhajans\\Om Shanti.mp3\r\n#EXTINF:-1,Baba\r\nD:\\Music\\Bhajans\\Baba.flac\r\nD:\\Music\\Other\\Missing.mp3\r\n#EXTINF:-1,My video\r\nhttps://www.youtube.com/watch?v=abcdefghijk\r\n';
  const r = await env.H.playlistImport({ name: 'From PC', text });
  assert.equal(r.ok, true);
  assert.match(r.msg, /3 songs \(1 missing\)/);
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['Om Shanti', 'Baba', 'My video']);
  assert.equal(env.P.S.queue[0].path, path.join(dir, 'Om Shanti.mp3'));
  await env.app.stop();
});

test('m3u parsing: titles, relative paths, file:// addresses, YouTube', () => {
  const b = path.resolve('/srv/music/b.mp3');
  const e = parseM3U(`﻿#EXTM3U\n#EXTINF:12,First\nsub/a.mp3\n${require('url').pathToFileURL(b).href}\n#EXTINF:-1,YouTube\nhttps://youtu.be/abcdefghijk\n`, '/srv/music');
  assert.deepEqual(e, [
    { path: path.resolve('/srv/music', 'sub/a.mp3'), title: 'First' },
    { path: b, title: '' },
    { path: 'https://youtu.be/abcdefghijk', title: '' },
  ]);
});

test('favourites: toggle, several at once, clear', async () => {
  const env = await makeApp();
  const files = makeSongs(path.join(env.root, 'music', 'S'), ['a.mp3', 'b.mp3']);
  await env.H.fav({ path: files[0] });
  assert.equal(env.P.isFav({ path: files[0] }), true);
  await env.H.favMany({ paths: files });
  assert.equal((await env.H.coll({ which: 'fav' })).items.length, 2);
  await env.H.fav({ path: files[0] });
  assert.equal((await env.H.coll({ which: 'fav' })).items.length, 1);
  await env.H.collClear({ which: 'fav' });
  assert.equal((await env.H.coll({ which: 'fav' })).items.length, 0);
  await env.app.stop();
});
