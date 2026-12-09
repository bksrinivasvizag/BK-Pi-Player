// Folders in the queue (ported from the BK Audio Player): one entry that, when its turn comes, puts some of the folder's songs
// in under it and plays them; then the queue goes on (or the folder again / stop); a folder that plays for a length of time or
// until a time of day; wait / stop after a folder; a folder in the saved queue and in playlists. The songs are picked by
// folder-queue.js — here a stub gives them in a fixed order (one test uses the real one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const media = require('../server/audio/media');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');
const { makeFolderQueue } = require('../server/audio/folder-queue');

// the songs a folder gives, in the order the test says: push { files: [...] } (or { ok: false, error } / { wait: promise, files })
class StubFolders {
  constructor() { this.calls = []; this.answers = []; this.resets = []; }
  defaults() { return { how: 'count', n: 4, min: 10, cut: 'whole', cutMin: 3, order: 'random', rep: 'round', newSongs: 'join', done: 'again', then: 'next', sub: true }; }
  async pickTracks(folder, o) {
    this.calls.push({ folder, o });
    const a = this.answers.shift();
    if (!a) return { ok: false, error: 'the stub has no more answers' };
    if (a.wait) await a.wait;
    if (a.ok === false) return a;
    const paths = a.files.map(f => path.join(folder, f));
    return { ok: true, paths, tracks: paths.map(p => media.makeTrack(p, folder)), played: a.played !== undefined ? a.played : paths.length, total: a.total || 6, round: a.round || 1, long: 0, secs: a.secs || 0 };
  }
  async info() { return { ok: true, total: 6, played: 2, round: 1 }; }
  async reset(folder, o) { this.resets.push({ folder, o }); return { ok: true }; }
}

async function setup(opts) {
  const env = await makeApp(opts);
  env.sdir = path.join(env.app.musicDir, 'S');
  env.fdir = path.join(env.app.musicDir, 'Bhajans');
  env.songs = makeSongs(env.sdir, ['x__30s.mp3', 'y__30s.mp3']);
  env.fsongs = makeSongs(env.fdir, ['f1__30s.mp3', 'f2__30s.mp3', 'f3__30s.mp3', 'f4__30s.mp3', 'f5__30s.mp3', 'f6__30s.mp3', 'q1__4s.mp3', 'q2__4s.mp3', 'q3__4s.mp3', 'q4__4s.mp3']);
  env.stub = env.P.folders = new StubFolders();
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.setFadeNow(1);
  return env;
}
// queue: the folder first, then x (and y)
async function withFolder(opts, songs = ['x__30s.mp3']) {
  const env = await setup(opts);
  const r = await env.H.queueFolder({ path: env.fdir, as: 'folder' });
  assert.equal(r.ok, true, JSON.stringify(r));
  await env.H.add({ paths: songs.map(s => path.join(env.sdir, s)) });
  env.F = env.P.S.queue[0];
  return env;
}
const nm = (P) => P.S.queue.map(t => (t.kind === 'folder' ? '[' + t.name + ']' : t.name));
const cur = (P) => { const t = P.S.queue[P.S.current]; return t ? (t.kind === 'folder' ? '[' + t.name + ']' : t.name) : null; };
const id = (env, t) => env.P.entryId(t);
async function playF(env, answer) { if (answer) env.stub.answers.push(answer); await env.H.playAt({ id: id(env, env.F) }); await settle(12); }
async function finish(env) { env.main.advance(1e6); await settle(12); }
const F3 = { files: ['f1__30s.mp3', 'f2__30s.mp3', 'f3__30s.mp3'], played: 3, total: 6, round: 1, secs: 90 };

// ---------------------------------------------------------------------------------------------------- adding folders
test('a folder is put in the queue as ONE entry; it shows as a folder, is added once, and asks nothing of the song lengths', async () => {
  const env = await setup();
  const { P, H } = env;
  const wanted = []; const was = P.durations.want.bind(P.durations); P.durations.want = (list) => { wanted.push(...list); return was(list); };
  const r = await H.queueFolder({ path: env.fdir, as: 'folder' });
  assert.equal(r.ok, true);
  assert.equal(P.S.queue.length, 1);
  const e = P.S.queue[0];
  assert.deepEqual([e.kind, e.ext, e.folder, e.fo, e.name], ['folder', 'FOLDER', env.fdir, null, 'Bhajans']);
  assert.equal(e.path, 'bkfolder:' + JSON.stringify({ p: env.fdir }));
  assert.ok(!wanted.some(p => p.startsWith('bkfolder:')), 'a folder has no length to measure');
  const again = await H.folderAdd({ path: env.fdir, as: 'folder' });
  assert.match(again.msg || '', /already in the queue/); assert.equal(P.S.queue.length, 1);
  const q = (await H.queue()).items[0];
  assert.equal(q.kind, 'folder'); assert.equal(q.folder, env.fdir); assert.equal(q.fo, null); assert.equal(q.sub, 'Folder'); assert.equal(q.dur, 0);
  assert.equal(q.foEff.how, 'count'); assert.equal(q.foEff.n, 4); assert.equal(q.finfo, null); assert.equal(q.pf, null); assert.equal(q.at, null); assert.equal(q.ffg, 0);
  assert.equal((await H.queueFolder({ path: path.join(env.fdir, 'nope'), as: 'folder' })).ok, false);
  assert.equal((await H.queueFolder({ path: require('os').tmpdir(), as: 'folder' })).ok, false, 'a place the pages may not use');
  assert.equal((await H.queueFolder({ path: 'relative/dir' })).ok, false);
  await env.app.stop();
});

test('a folder\'s own options are part of its line; "at" puts it where it is dropped', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.add({ paths: env.songs });
  await H.queueFolder({ path: env.fdir, as: 'folder', at: 1 });
  assert.deepEqual(nm(P), ['x__30s', '[Bhajans]', 'y__30s']);
  // (the options handler is folder-queue's own: the line follows the options)
  const e = P.S.queue[1];
  const r = await H.folderOptions({ id: id(env, e), opts: { how: 'all', then: 'again' } });
  assert.equal(r.ok, true);
  assert.equal(e.fo.how, 'all'); assert.match(e.path, /^bkfolder:\{"p":.*"o":\{"how":"all"/);
  await env.app.stop();
});

test('"as songs": all the songs of a library folder at once', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.folderAdd({ path: env.app.musicDir }); await wait(250); await settle();
  const r = await H.queueFolder({ path: env.fdir, as: 'songs' });
  assert.equal(r.ok, true);
  assert.equal(P.S.queue.length, 10);
  assert.ok(P.S.queue.every(t => t.kind !== 'folder'));
  assert.equal((await H.queueFolder({ path: path.join(env.app.musicDir, 'Empty'), as: 'songs' })).ok, false);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- playing a folder
test('a folder\'s turn: its songs go in under it and the first plays; each song knows its folder and its turn', async () => {
  const env = await withFolder();
  const { P, H, stub } = env;
  await playF(env, F3);
  assert.deepEqual(nm(P), ['[Bhajans]', 'f1__30s', 'f2__30s', 'f3__30s', 'x__30s']);
  assert.equal(P.S.current, 1); assert.equal(P.state().playing, true); assert.equal(P.state().title, 'f1__30s');
  const kids = P.S.queue.slice(1, 4);
  assert.ok(kids.every(k => k.ff && k.ff.entry === env.F && k.ff.g === kids[0].ff.g && k.ff.g > 0));
  assert.deepEqual(env.F.finfo, { played: 3, total: 6, round: 1, long: 0 });
  assert.deepEqual(stub.calls, [{ folder: env.fdir, o: null }]);
  assert.ok(env.log.includes('📁 Folder “Bhajans” — 3 songs picked (1:30) · 3 of 6 played this round'), env.log.join('\n'));
  assert.ok(env.toasts.includes('“Bhajans”: 3 songs (1:30) · 3 of 6 played this round'));
  const items = (await H.queue()).items;
  assert.equal(items[1].ffg, kids[0].ff.g); assert.equal(items[1].ffEntry, id(env, env.F)); assert.equal(items[0].ffg, 0);
  assert.equal(items[1].sub !== 'Folder', true);
  assert.equal(P.state().next, 'f2__30s');
  await env.app.stop();
});

test('after the last song of a folder\'s turn the queue goes on; the folder\'s songs leave the queue', async () => {
  const env = await withFolder();
  const { P } = env;
  await playF(env, F3);
  await finish(env); assert.equal(cur(P), 'f2__30s');
  await finish(env); assert.equal(cur(P), 'f3__30s');
  await finish(env);
  assert.equal(cur(P), 'x__30s'); assert.equal(P.state().playing, true);
  assert.deepEqual(nm(P), ['[Bhajans]', 'x__30s'], 'its songs left with the turn');
  assert.ok(env.log.some(l => /^♪ “f3__30s” · from folder “Bhajans” ·|^♪ “f3__30s” · .* — played to the end$/.test(l)) || env.log.some(l => /“f3__30s” · from folder “Bhajans”/.test(l)), env.log.join('\n'));
  await env.app.stop();
});

test('"then" the folder plays again: new songs are picked after the last one', async () => {
  const env = await withFolder();
  const { P, stub } = env;
  env.F.fo = { then: 'again' };
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'], round: 1 });
  stub.answers.push({ files: ['f3__30s.mp3', 'f4__30s.mp3'], round: 1 });
  await finish(env); await finish(env);
  assert.equal(stub.calls.length, 2);
  assert.deepEqual(nm(P), ['[Bhajans]', 'f3__30s', 'f4__30s', 'x__30s'], 'the first turn left, the second came');
  assert.equal(cur(P), 'f3__30s'); assert.equal(P.state().playing, true);
  await env.app.stop();
});

test('"then" stop: the music stops after the folder\'s songs (its songs leave, Play starts the queue again)', async () => {
  const env = await withFolder();
  const { P } = env;
  env.F.fo = { then: 'stop' };
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  await finish(env); await finish(env);
  assert.equal(P.state().playing, false); assert.equal(P.S.current, -1);
  assert.deepEqual(nm(P), ['[Bhajans]', 'x__30s']);
  assert.ok(env.toasts.includes('“Bhajans” has played — stopped'));
  await env.app.stop();
});

test('a folder with nothing to play: said so; passed over when the queue came to it by itself', async () => {
  const env = await setup();
  const { P, H, stub } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  await H.add({ paths: [env.songs[1]] });
  const F = P.S.queue[1];
  // by hand: only a message
  stub.answers.push({ ok: false, error: 'No songs in the folder “Bhajans”' });
  await H.playAt({ id: id(env, F) }); await settle(12);
  assert.ok(env.toasts.includes('No songs in the folder “Bhajans”'));
  assert.equal(P.state().playing, false); assert.deepEqual(nm(P), ['x__30s', '[Bhajans]', 'y__30s']);
  assert.equal(F.finfo.error, 'No songs in the folder “Bhajans”');
  // the queue comes to it by itself: it goes on to the next entry
  stub.answers.push({ ok: false, done: true, error: 'Every song of “Bhajans” has played — start its round again to play it again' });
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle(12);
  await finish(env); await settle(12);
  assert.equal(cur(P), 'y__30s'); assert.equal(P.state().playing, true);
  assert.equal(F.finfo.done, true);
  await env.app.stop();
});

test('a folder that has nothing to play at the end of the queue ends the queue', async () => {
  const env = await setup();
  const { P, H, stub } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  stub.answers.push({ ok: false, error: 'No songs in the folder “Bhajans”' });
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle(12);
  await finish(env); await settle(12);
  assert.equal(P.state().playing, false); assert.ok(env.toasts.includes('End of queue'));
  assert.equal(P.queueEnded, true);
  await env.app.stop();
});

test('Stop, or playing something else, while a folder is still picking its songs: the folder does not start afterwards', async () => {
  const env = await withFolder();
  const { P, H, stub } = env;
  let release; const gate = new Promise(r => { release = r; });
  stub.answers.push({ wait: gate, files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(4);
  P.stop();
  release(); await settle(12);
  assert.deepEqual(nm(P), ['[Bhajans]', 'x__30s'], 'no songs came in');
  assert.equal(P.state().playing, false);
  // another song started meanwhile
  let release2; const gate2 = new Promise(r => { release2 = r; });
  stub.answers.push({ wait: gate2, files: ['f1__30s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(4);
  await H.playAt({ id: id(env, P.S.queue[1]) }); await settle(12);
  release2(); await settle(12);
  assert.deepEqual(nm(P), ['[Bhajans]', 'x__30s']); assert.equal(cur(P), 'x__30s'); assert.equal(P.state().playing, true);
  await env.app.stop();
});

test('Next and Previous inside a folder\'s turn; Next after its last song goes to the next entry; Previous never lands on the folder', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  await H.add({ paths: [env.songs[1]] });
  env.F = P.S.queue[1];
  await playF(env, F3);
  assert.deepEqual(nm(P), ['x__30s', '[Bhajans]', 'f1__30s', 'f2__30s', 'f3__30s', 'y__30s']);
  P.next(false); await settle(); assert.equal(cur(P), 'f2__30s');
  P.next(false); await settle(); assert.equal(cur(P), 'f3__30s');
  env.main.advance(4);
  P.prev(); await settle(); assert.equal(cur(P), 'f3__30s', 'more than 3 s in: back to the start of the song');
  assert.ok(env.main.state.position < 1);
  P.prev(); await settle(); assert.equal(cur(P), 'f2__30s', 'then the song before it, in the same turn');
  P.next(false); await settle(); assert.equal(cur(P), 'f3__30s');
  P.next(false); await settle();
  assert.equal(cur(P), 'y__30s'); assert.deepEqual(nm(P), ['x__30s', '[Bhajans]', 'y__30s']);
  // back from the first song of a turn: the entry before the folder
  await playF(env, { files: ['f4__30s.mp3', 'f5__30s.mp3'] });
  assert.equal(cur(P), 'f4__30s');
  P.seek(0); P.prev(); await settle();
  assert.equal(cur(P), 'x__30s', 'not the folder entry itself');
  assert.deepEqual(nm(P), ['x__30s', '[Bhajans]', 'y__30s'], 'its songs left');
  await env.app.stop();
});

test('shuffle: a folder\'s songs play in their turn; the shuffle picks among the other entries, never a folder\'s song', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  await H.add({ paths: [env.songs[1]] });
  env.F = P.S.queue[1];
  await H.set({ what: 'shuffle', value: true });
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  assert.equal(P.nextIndex(true), 3, 'the next song of its turn');
  P.S.current = 3;
  const j = P.nextIndex(true);
  assert.ok([0, 4].includes(P.S.queue[j] === env.F ? -1 : j) || P.S.queue[j].name === 'x__30s' || P.S.queue[j].name === 'y__30s', 'x or y, not a folder song');
  assert.ok(!P.S.queue[j].ff);
  await env.app.stop();
});

test('"Remove played" takes a folder\'s songs out as they finish', async () => {
  const env = await withFolder();
  const { P, H } = env;
  await H.set({ what: 'removePlayed', value: true });
  await playF(env, F3);
  await finish(env);
  assert.deepEqual(nm(P), ['[Bhajans]', 'f2__30s', 'f3__30s', 'x__30s']);
  assert.equal(cur(P), 'f2__30s');
  await env.app.stop();
});

test('removing the folder entry while its songs play: they play on, then the queue goes on', async () => {
  const env = await withFolder();
  const { P, H } = env;
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  await H.removeAt({ id: id(env, env.F) });
  assert.deepEqual(nm(P), ['f1__30s', 'f2__30s', 'x__30s']); assert.equal(cur(P), 'f1__30s');
  await finish(env); assert.equal(cur(P), 'f2__30s');
  await finish(env); assert.equal(cur(P), 'x__30s');
  await env.app.stop();
});

test('a folder\'s song is not saved with the queue: the folder entry is (and it is the current one)', async () => {
  const env = await withFolder();
  const { P } = env;
  await playF(env, F3);
  P.S.queue[2].playAt = undefined;
  P.saveNow();
  const d = env.app.cfg.data;
  assert.deepEqual(d.queue, [env.F.path, env.songs[0]]);
  assert.equal(d.current, 0); assert.equal(d.position, 0);
  env.app.cfg.saveNow(); await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  env2.P.folders = new StubFolders();
  assert.deepEqual(nm(env2.P), ['[Bhajans]', 'x__30s']);
  assert.equal(cur(env2.P), '[Bhajans]'); assert.equal(env2.P.state().playing, false);
  assert.equal(env2.P.state().title, 'Bhajans');
  env2.P.folders.answers.push({ files: ['f4__30s.mp3'] });
  env2.P.togglePlay(); await settle(12);
  assert.equal(cur(env2.P), 'f4__30s'); assert.equal(env2.P.state().playing, true, 'Play starts the folder');
  await env2.app.stop();
});

// ---------------------------------------------------------------------------------------------------- wait / stop after a folder, before a folder
test('wait after a folder: after its last song, silence, then the next entry', async () => {
  const env = await withFolder();
  const { P, H } = env;
  const r = await H.timing({ ids: [id(env, env.F)], wait: 1 });
  assert.equal(r.ok, true); assert.equal(env.F.waitAfter, 1);
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  await finish(env);
  assert.equal(P.state().wait, null, 'no wait between its own songs');
  await finish(env);
  assert.equal(cur(P), 'x__30s'); assert.equal(P.state().playing, false);
  const w = P.state().wait;
  assert.ok(w && w.forId === id(env, env.F) && w.next === 'x__30s' && w.secs === 1, JSON.stringify(w));
  assert.ok(env.log.some(l => l === '⌛ Wait 0:01 after “Bhajans”, then the next'));
  await wait(1250); await settle();
  assert.equal(P.state().playing, true);
  await env.app.stop();
});

test('stop after a folder: the music stops after its songs; Play goes on with the next entry', async () => {
  const env = await withFolder();
  const { P, H } = env;
  await H.timing({ ids: [id(env, env.F)], stop: true });
  await playF(env, { files: ['f1__30s.mp3'] });
  await finish(env);
  assert.equal(cur(P), 'x__30s'); assert.equal(P.state().playing, false);
  assert.ok(env.toasts.some(m => /Stopped after “Bhajans” \(its setting\) — press Play for the next one/.test(m)));
  assert.ok(env.log.includes('■ Stopped after “Bhajans” (its setting)'));
  P.togglePlay(); await settle();
  assert.equal(P.state().playing, true);
  await env.app.stop();
});

test('a wait / stop before a folder: Play, or "Play now", starts the folder — and it starts only once', async () => {
  const env = await setup();
  const { P, H, stub } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  env.F = P.S.queue[1];
  await H.timing({ ids: [id(env, P.S.queue[0])], wait: 1 });
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle();
  await finish(env);
  // the folder is next: it waits (its songs are picked when it starts)
  assert.equal(cur(P), '[Bhajans]'); assert.equal(P.state().playing, false);
  assert.ok(P.state().wait && P.state().wait.next === 'Bhajans', JSON.stringify(P.state().wait));
  assert.equal(stub.calls.length, 0, 'nothing picked yet');
  stub.answers.push({ files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  P.togglePlay(); await settle(12);                              // Play during the wait
  assert.equal(cur(P), 'f1__30s'); assert.equal(P.state().playing, true); assert.equal(P.state().wait, null);
  await wait(1300); await settle();
  assert.equal(stub.calls.length, 1, 'the wait\'s timer did not start it again');
  assert.equal(cur(P), 'f1__30s');
  // "Play now" in the wait strip does the same
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle();
  await finish(env);
  assert.equal(cur(P), '[Bhajans]');
  stub.answers.push({ files: ['f3__30s.mp3'] });
  assert.equal((await H.waitNow()).ok, true); await settle(12);
  assert.equal(cur(P), 'f3__30s'); assert.equal(P.state().playing, true);
  await env.app.stop();
});

test('a wait before a folder that runs out: the folder starts by itself', async () => {
  const env = await setup();
  const { P, H, stub } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  await H.timing({ ids: [id(env, P.S.queue[0])], wait: 1 });
  stub.answers.push({ files: ['f1__30s.mp3'] });
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle();
  await finish(env);
  await wait(1300); await settle(12);
  assert.equal(cur(P), 'f1__30s'); assert.equal(P.state().playing, true);
  assert.equal(stub.calls.length, 1);
  await env.app.stop();
});

test('"stop after each song" (and a stop) before a folder: it waits as the current entry; Play starts it', async () => {
  const env = await setup();
  const { P, H, stub } = env;
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: env.fdir, as: 'folder' });
  await H.set({ what: 'stopEach', value: true });
  await H.playAt({ id: id(env, P.S.queue[0]) }); await settle();
  await finish(env);
  assert.equal(cur(P), '[Bhajans]'); assert.equal(P.state().playing, false);
  assert.ok(env.toasts.includes('Stopped after the song — press Play for “Bhajans”'), env.toasts.join('|'));
  stub.answers.push({ files: ['f1__30s.mp3'] });
  P.togglePlay(); await settle(12);
  assert.equal(cur(P), 'f1__30s'); assert.equal(P.state().playing, true);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- a folder plays for a time
test('"play for" / "play until": the dialog\'s answers are checked, the entry shows them, clearing puts the usual songs back', async () => {
  const env = await withFolder();
  const { P, H } = env;
  const ids = [id(env, env.F)];
  assert.equal((await H.playFor({ ids, forSecs: 3 })).ok, false, 'at least 5 s');
  const r = await H.playFor({ ids, forSecs: 600 });
  assert.equal(r.ok, true); assert.match(r.msg, /“Bhajans” plays for 10:00/);
  assert.equal(env.F.playFor, 600);
  assert.deepEqual((await H.queue()).items[0].pf, { for: 600, until: '', on: false, left: 600 });
  assert.equal((await H.playFor({ ids, until: '7:30' })).ok, false);
  assert.equal((await H.playFor({ ids, until: '25:00' })).ok, false);
  const u = await H.playFor({ ids, until: '07:30' });
  assert.match(u.msg, /plays until 07:30/); assert.equal(env.F.playUntil, '07:30'); assert.equal(env.F.playFor, undefined);
  await H.clock12({ on: true });
  assert.match((await H.playFor({ ids, until: '19:05' })).msg, /plays until 7:05 PM/);
  assert.deepEqual((await H.queue()).items[0].pf, { for: 0, until: '19:05', on: false, left: 0 });
  const c = await H.playFor({ ids, clear: true });
  assert.equal(c.ok, true); assert.equal(env.F.playUntil, undefined); assert.equal((await H.queue()).items[0].pf, null);
  assert.equal((await H.playFor({ ids: [id(env, P.S.queue[1])], forSecs: 60 })).ok, false, 'a song is not a folder');
  await env.app.stop();
});

test('a folder that plays for a time: more songs are picked while time is left; at the time the song fades out and the queue goes on', async () => {
  const env = await withFolder();
  const { P, H, stub, main } = env;
  await H.playFor({ ids: [id(env, env.F)], forSecs: 12 });
  stub.answers.push({ files: ['q1__4s.mp3', 'q2__4s.mp3'] }, { files: ['q3__4s.mp3', 'q4__4s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  assert.equal(env.F.pfOn, true);
  assert.deepEqual((await H.queue()).items[0].pf.on, true);
  main.advance(5); await settle(12);                          // q1 over → q2
  assert.equal(cur(P), 'q2__4s');
  main.advance(5); await settle(12);                          // q2 over: 8 s used, 4 left → another pick
  assert.equal(stub.calls.length, 2, 'time left: more songs');
  assert.equal(cur(P), 'q3__4s'); assert.ok(Math.abs(env.F.pfUsed - 8) < 0.6, 'used ' + env.F.pfUsed);
  main.advance(2.9); assert.equal(P.pfEnding, false, 'about 11 s: not yet');
  main.advance(0.5);
  assert.equal(P.pfEnding, true, 'the last second: the fade starts');
  await wait(1300); await settle(12);
  assert.equal(cur(P), 'x__30s'); assert.equal(P.state().playing, true);
  assert.equal(env.F.pfOn, false);
  assert.deepEqual(nm(P), ['[Bhajans]', 'x__30s']);
  assert.ok(env.toasts.includes('“Bhajans” has played for 0:12'));
  assert.ok(env.log.some(l => l === '📁 Folder “Bhajans” — played for 0:12 (its time)'), env.log.join('\n'));
  assert.ok(env.log.some(l => /faded out — folder “Bhajans” played for 0:12$/.test(l)));
  await env.app.stop();
});

test('a folder that plays until a time of day: the time counts on the clock; past a time more than 12 h away it plays its usual songs', async () => {
  const env = await withFolder();
  const { P, H, stub, main } = env;
  const hm = (ms) => { const d = new Date(Date.now() + ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  await H.playFor({ ids: [id(env, env.F)], until: hm(2 * 3600000) });
  stub.answers.push({ files: ['f1__30s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  assert.equal(env.F.pfOn, true);
  assert.ok(env.F.pfEnd > Date.now() + 3600000);
  const left = (await H.queue()).items[0].pf.left;
  assert.ok(left > 3600 && left <= 7200, 'left ' + left);
  env.F.pfEnd = Date.now() + 700;                              // (its time comes in a moment)
  await wait(300); main.advance(0.2);
  assert.equal(P.pfEnding, true);
  await wait(1300); await settle(12);
  assert.equal(cur(P), 'x__30s');
  // a time 13 hours away is "passed": the usual songs
  await H.playFor({ ids: [id(env, env.F)], until: hm(13 * 3600000) });
  stub.answers.push({ files: ['f2__30s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  assert.equal(env.F.pfOn, false);
  assert.ok(env.toasts.some(m => /“Bhajans”: it is past .* — its usual songs play/.test(m)));
  assert.equal(cur(P), 'f2__30s');
  await env.app.stop();
});

test('started by hand, a folder\'s time starts again', async () => {
  const env = await withFolder();
  const { H, stub, main } = env;
  await H.playFor({ ids: [id(env, env.F)], forSecs: 600 });
  stub.answers.push({ files: ['q1__4s.mp3'] }, { files: ['q2__4s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  main.advance(2);
  assert.ok(env.F.pfUsed > 1.5);
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  assert.equal(env.F.pfOn, true); assert.equal(env.F.pfUsed, 0);
  await env.app.stop();
});

test('a schedule cutting in does not use up a folder\'s time; its songs stay and it carries on there', async () => {
  const env = await withFolder();
  const { P, H, stub, main } = env;
  const tc = path.join(env.sdir, 'tc__60s.mp3'); makeSongs(env.sdir, ['tc__60s.mp3']);
  await H.playFor({ ids: [id(env, env.F)], forSecs: 600 });
  stub.answers.push({ files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  main.advance(10);
  const used = env.F.pfUsed; assert.ok(used > 9);
  const r = await H.scheduleSave({ item: { name: 'Bell', songs: [{ path: tc }], times: ['19:00'], repeat: 'daily' } });
  await H.scheduleRunNow({ id: r.id }); await wait(300); await settle(12);
  assert.equal(P.S.queue[P.S.current].name, 'tc__60s');
  assert.ok(P.S.queue.some(t => t.ff), 'its songs stay in the queue');
  main.advance(30);
  assert.equal(env.F.pfUsed, used, 'the schedule\'s time is not the folder\'s');
  main.advance(40); await settle(12);                          // the scheduled song is over
  assert.equal(cur(P), 'f1__30s'); assert.equal(P.state().playing, true);
  assert.deepEqual(nm(P).filter(n => n.startsWith('f')), ['f1__30s', 'f2__30s']);
  main.advance(5);
  assert.ok(env.F.pfUsed > used + 4, 'counting again');
  await env.app.stop();
});

test('pausing while a folder\'s end-of-time fade is on stops the fade; nothing else is started', async () => {
  const env = await withFolder();
  const { P, H, stub, main } = env;
  await H.playFor({ ids: [id(env, env.F)], forSecs: 6 });
  stub.answers.push({ files: ['q1__4s.mp3', 'q2__4s.mp3'] });
  await H.playAt({ id: id(env, env.F) }); await settle(12);
  main.advance(3.9);
  assert.equal(P.pfEnding, false, '4 s of 6 are not used yet');
  main.advance(0.3); await settle(12);                        // the first song is over: 4 s used
  assert.equal(cur(P), 'q2__4s');
  main.advance(1.3);
  assert.equal(P.pfEnding, true, 'under a second of the time is left: the fade starts');
  P.pause(); await settle();
  assert.equal(P.pfEnding, false); assert.equal(P.fading, false);
  await wait(1300); await settle();
  assert.equal(cur(P), 'q2__4s'); assert.equal(P.state().playing, false);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- saved queue and playlists
test('a folder\'s time, wait and stop are saved with the queue and come back', async () => {
  const env = await withFolder();
  const { P, H } = env;
  await H.playFor({ ids: [id(env, env.F)], forSecs: 900 });
  await H.timing({ ids: [id(env, env.F)], wait: 7 });
  await H.add({ paths: [env.songs[1]] });
  P.S.queue[2].playAt = undefined;
  P.saveNow();
  const t = env.app.cfg.data.queueTiming;
  assert.deepEqual(t.map(x => [x.k, x.pf, x.pu, x.wait]), [[0, 900, undefined, 7]]);
  assert.equal(t[0].p, env.F.path);
  await H.playFor({ ids: [id(env, env.F)], until: '18:30' });
  P.saveNow();
  assert.deepEqual(env.app.cfg.data.queueTiming.map(x => [x.pf, x.pu]), [[undefined, '18:30']]);
  env.app.cfg.saveNow(); await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  const F = env2.P.S.queue[0];
  assert.deepEqual([F.kind, F.playUntil, F.playFor, F.waitAfter], ['folder', '18:30', undefined, 7]);
  await env2.app.stop();
});

test('a playlist keeps a folder (its options, its time) as one entry, in the app and as an .m3u8 file; its songs are not in it', async () => {
  const env = await withFolder();
  const { P, H, app } = env;
  await H.folderOptions({ id: id(env, env.F), opts: { how: 'time', min: 20, then: 'again' } });
  await H.playFor({ ids: [id(env, env.F)], forSecs: 1800 });
  await H.timing({ ids: [id(env, env.F)], wait: 9 });
  await playF(env, { files: ['f1__30s.mp3', 'f2__30s.mp3'] });
  assert.ok(P.S.queue.some(t => t.ff));
  assert.equal((await H.playlistSave({ name: 'Eve' })).ok, true);
  const j = JSON.parse(fs.readFileSync(path.join(app.dataDir, 'playlists', 'Eve.json'), 'utf8'));
  assert.equal(j.paths.length, 2, 'the folder and x — not the folder\'s songs');
  assert.match(j.paths[0], /^bkfolder:/); assert.deepEqual(j.timing, { 0: { wait: 9, pf: 1800 } });
  P.stop(); P.S.queue = []; P.S.current = -1;
  await H.playlistLoad({ name: 'Eve', replace: true });
  const F = P.S.queue[0];
  assert.deepEqual([F.kind, F.name, F.fo.how, F.fo.min, F.fo.then, F.playFor, F.waitAfter], ['folder', 'Bhajans', 'time', 20, 'again', 1800, 9]);
  assert.equal(F.path, env.F.path);
  // as an .m3u8 file
  const folder = path.join(app.musicDir, 'Lists'); fs.mkdirSync(folder, { recursive: true });
  await H.playlistFolder({ path: folder });
  await H.playlistSave({ name: 'Eve2' });
  const text = fs.readFileSync(path.join(folder, 'Eve2.m3u8'), 'utf8');
  assert.match(text, /#EXTINF:-1,Bhajans\n#BKTIMING:cut=0,wait=9,stop=0,pf=1800\nbkfolder:\{"p":/);
  P.S.queue = []; P.S.current = -1;
  await H.playlistLoad({ name: 'Eve2', replace: true });
  assert.deepEqual([P.S.queue[0].kind, P.S.queue[0].playFor, P.S.queue[0].waitAfter, P.S.queue[0].name], ['folder', 1800, 9, 'Bhajans']);
  // a folder that plays until a time
  await H.playFor({ ids: [id(env, P.S.queue[0])], until: '06:45' });
  assert.match((await H.queueExport()).text, /#BKTIMING:cut=0,wait=9,stop=0,pf=0,pu=0645\nbkfolder:/);
  const ex = await H.playlistExport({ name: 'Eve2' });
  P.S.queue = []; P.S.current = -1;
  await H.playlistImport({ name: 'Imp', text: ex.text });
  assert.equal(P.S.queue[0].kind, 'folder');
  // adding a queued folder to another playlist
  const added = await H.playlistAdd({ name: 'More', ids: [id(env, P.S.queue[0])] });
  assert.equal(added.ok, true);
  assert.match(fs.readFileSync(path.join(folder, 'More.m3u8'), 'utf8'), /#BKTIMING:cut=0,wait=9,stop=0,pf=1800\nbkfolder:/);
  await env.app.stop();
});

test('a folder from a playlist made on another player still opens (the line is the same on every player)', async () => {
  const env = await setup();
  const { P, H } = env;
  const line = 'bkfolder:' + JSON.stringify({ p: env.fdir, o: { how: 'all', order: 'name' } });
  await H.playlistImport({ name: 'Win', text: `#EXTM3U\n#EXTINF:-1,Evening bhajans\n#BKTIMING:cut=0,wait=0,stop=0,pf=900\n${line}\n${env.songs[0]}\n` });
  const F = P.S.queue[0];
  assert.deepEqual([F.kind, F.name, F.fo.how, F.fo.order, F.playFor], ['folder', 'Evening bhajans', 'all', 'name', 900]);
  assert.equal(P.S.queue[1].name, 'x__30s');
  // a line that is not a usable folder is not added
  P.S.queue = [];
  await H.playlistImport({ name: 'Bad', text: `#EXTM3U\nbkfolder:{"p":"not/absolute"}\n${env.songs[0]}\n` });
  assert.deepEqual(nm(P), ['x__30s']);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------- with the real folder-queue
test('with the real folder-queue: the picks follow its rules, each round plays every song once', async () => {
  const env = await setup();
  const { P, H } = env;
  const only = path.join(env.app.musicDir, 'Five');
  makeSongs(only, ['r1__20s.mp3', 'r2__20s.mp3', 'r3__20s.mp3', 'r4__20s.mp3', 'r5__20s.mp3']);
  P.folders = makeFolderQueue({ cfg: env.app.cfg, durations: P.durations, rand: () => 0.3, measure: async () => 20 });
  const until = async (fn) => { for (let k = 0; k < 100 && !fn(); k++) await wait(20); await settle(6); };
  await H.add({ paths: [env.songs[0]] });
  await H.queueFolder({ path: only, as: 'folder', at: 0 });
  const F = P.S.queue[0];
  await H.playAt({ id: id(env, F) }); await until(() => P.S.queue.some(t => t.ff));
  const first = P.S.queue.filter(t => t.ff).map(t => t.name);
  assert.equal(first.length, 4, 'four songs a turn (the default)');
  assert.equal(new Set(first).size, 4);
  assert.deepEqual(F.finfo, { played: 4, total: 5, round: 1, long: 0 });
  for (let k = 0; k < 4; k++) await finish(env);
  assert.equal(cur(P), 'x__30s');
  // the next turn: the one song left in the round, then a new round fills up
  await H.playAt({ id: id(env, F) }); await until(() => P.S.queue.some(t => t.ff));
  const second = P.S.queue.filter(t => t.ff).map(t => t.name);
  assert.equal(second.length, 4);
  assert.ok(second.includes(first.length ? ['r1__20s', 'r2__20s', 'r3__20s', 'r4__20s', 'r5__20s'].find(n => !first.includes(n)) : ''), 'the song not played yet comes first');
  assert.equal(F.finfo.round, 2);
  // the options handler and the info handler (folder-queue's own) agree
  const info = await H.folderInfo({ id: id(env, F) });
  assert.equal(info.ok, true); assert.equal(info.total, 5);
  await env.app.stop();
});
