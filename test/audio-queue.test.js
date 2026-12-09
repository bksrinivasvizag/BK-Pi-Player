// Queue rules copied from the desktop app: no duplicates, play next, undo, moves, queue tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle } = require('./audio-helpers');

async function setup(names = ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']) {
  const env = await makeApp();
  const files = makeSongs(path.join(env.root, 'music', 'Songs'), names);
  return { ...env, files };
}
const names = (P) => P.S.queue.map(t => t.name);

test('songs are added once: a song already in the queue is not added again', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files.slice(0, 2) });
  assert.deepEqual(names(P), ['a', 'b']);
  const r = await H.add({ paths: [files[0]] });
  assert.equal(r.ok, true);
  assert.match(r.msg, /already in the queue/);
  assert.deepEqual(names(P), ['a', 'b']);
  await H.add({ paths: files });
  assert.deepEqual(names(P), ['a', 'b', 'c', 'd']);
  await app.stop();
});

test('add at a position (drag & drop) and "play next" moves a queued song up', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: [files[0], files[1], files[2]] });
  await H.add({ paths: [files[3]], at: 1 });
  assert.deepEqual(names(P), ['a', 'd', 'b', 'c']);
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  await H.nextAt({ id: P.entryId(P.S.queue[3]) });
  assert.deepEqual(names(P), ['a', 'c', 'd', 'b']);
  assert.equal(P.S.current, 0);
  await app.stop();
});

test('removing several songs can be undone; clearing keeps the playing song', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files });
  const ids = P.S.queue.slice(1, 3).map(t => P.entryId(t));
  await H.queueMany({ ids, act: 'remove' });
  assert.deepEqual(names(P), ['a', 'd']);
  assert.equal(P.state().canUndo, true);
  assert.equal((await H.undo()).ok, true);
  assert.deepEqual(names(P), ['a', 'b', 'c', 'd']);
  await H.playAt({ id: P.entryId(P.S.queue[2]) }); await settle();
  await H.clearQueue();
  assert.deepEqual(names(P), ['c']);
  assert.equal(P.S.current, 0);
  await H.undo();
  assert.deepEqual(names(P), ['a', 'b', 'c', 'd']);
  assert.equal(P.S.queue[P.S.current].name, 'c');
  await app.stop();
});

test('moves: one entry up / down / top / bottom, several to the top, drag to a position', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files });
  const id = (n) => P.entryId(P.S.queue.find(t => t.name === n));
  await H.moveAt({ id: id('c'), to: 'up' }); assert.deepEqual(names(P), ['a', 'c', 'b', 'd']);
  await H.moveAt({ id: id('c'), to: 'down' }); assert.deepEqual(names(P), ['a', 'b', 'c', 'd']);
  await H.moveAt({ id: id('d'), to: 'top' }); assert.deepEqual(names(P), ['d', 'a', 'b', 'c']);
  await H.moveAt({ id: id('d'), to: 'bottom' }); assert.deepEqual(names(P), ['a', 'b', 'c', 'd']);
  await H.queueMany({ ids: [id('c'), id('d')], act: 'top' }); assert.deepEqual(names(P), ['c', 'd', 'a', 'b']);
  await H.queueMove({ ids: [id('c')], to: 4 }); assert.deepEqual(names(P), ['d', 'a', 'b', 'c']);
  await app.stop();
});

test('queue tools: remove duplicates, sort by name (track numbers skipped), reverse, remove played songs', async () => {
  const { app, P, H, files } = await setup(['075 Shiva.mp3', 'Amrit.mp3', '01 - Baba.mp3']);
  const tracks = await P.tracksFor([files[0], files[1], files[0], files[2]]);
  P.loadTracks(tracks, true, 0, 'test');            // a saved playlist loads exactly as saved, duplicates too
  assert.equal(P.S.queue.length, 4);
  await H.queueTool({ tool: 'dedupe' });
  assert.deepEqual(names(P), ['075 Shiva', 'Amrit', '01 - Baba']);
  await H.queueTool({ tool: 'sortName' });
  assert.deepEqual(names(P), ['Amrit', '01 - Baba', '075 Shiva']);
  await H.queueTool({ tool: 'reverse' });
  assert.deepEqual(names(P), ['075 Shiva', '01 - Baba', 'Amrit']);
  await H.playAt({ id: P.entryId(P.S.queue[2]) }); await settle();
  await H.queueTool({ tool: 'removePlayed' });
  assert.deepEqual(names(P), ['Amrit']);
  assert.equal(P.S.current, 0);
  await app.stop();
});

test('"Play all (replace queue)" plays the new songs and can be undone', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files.slice(0, 2) });
  await H.playAt({ id: P.entryId(P.S.queue[1]) }); await settle();
  const r = await H.add({ paths: [files[2], files[3], files[2]], how: 'replace' }); await settle();
  assert.match(r.msg, /Playing 2 songs/);
  assert.deepEqual(names(P), ['c', 'd']);
  assert.equal(P.S.queue[P.S.current].name, 'c');
  assert.equal(P.state().canUndo, true);
  await H.undo();
  assert.deepEqual(names(P), ['a', 'b']);
  await app.stop();
});

test('one song can leave the history / most played list', async () => {
  const { app, P, H, files } = await setup();
  const [a, b] = await P.tracksFor(files.slice(0, 2));
  P.recordPlay(a); P.recordPlay(b);
  assert.equal((await H.collRemove({ which: 'recent', path: files[0] })).ok, true);
  assert.deepEqual((await H.coll({ which: 'recent' })).items.map(t => t.name), ['b']);
  assert.equal((await H.collRemove({ which: 'most', path: files[1] })).ok, true);
  assert.deepEqual((await H.coll({ which: 'most' })).items.map(t => t.name), ['a']);
  assert.equal((await H.collRemove({ which: 'most', path: files[1] })).ok, false);
  await app.stop();
});

test('shuffle once keeps the playing song first', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files });
  await H.playAt({ id: P.entryId(P.S.queue[2]) }); await settle();
  await H.queueTool({ tool: 'shuffleOnce' });
  assert.equal(P.S.queue[0].name, 'c');
  assert.equal(P.S.current, 0);
  assert.equal(P.S.queue.length, 4);
  await app.stop();
});

test('one song removed can be undone too — only the last removal', async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files });
  await H.removeAt({ id: P.entryId(P.S.queue[1]) });
  assert.deepEqual(names(P), ['a', 'c', 'd']);
  assert.equal(P.state().canUndo, true);
  await H.removeAt({ id: P.entryId(P.S.queue[2]) });
  assert.deepEqual(names(P), ['a', 'c']);
  assert.equal((await H.undo()).ok, true);
  assert.deepEqual(names(P), ['a', 'c', 'd'], 'only the last one comes back');
  assert.equal(P.state().canUndo, false);
  assert.equal((await H.undo()).ok, false);
  await app.stop();
});

test("shuffle with Loop off: the queue ends after a round; Play or Next by hand then begins a new round (never stuck at the end)", async () => {
  const { app, P, H, files } = await setup();
  await H.add({ paths: files });
  P.S.shuffle = true; P.S.loopMode = "off"; P.S.current = 0;
  P.shuffleDone = new Set(P.S.queue);                    // every song had its turn
  assert.equal(P.nextIndex(true, true), -1, "by itself the queue ends (peeking changes nothing)");
  assert.equal(P.shuffleDone.size, P.S.queue.length);
  assert.equal(P.nextIndex(true), -1);
  assert.equal(P.shuffleDone.size, 0, "…and the round is forgotten");
  P.shuffleDone = new Set(P.S.queue);
  const j = P.nextIndex(false);                          // Next by hand: a new round
  assert.ok(j >= 0 && j !== P.S.current, "a song of the new round: " + j);
  assert.equal(P.shuffleDone.size, 1);
  await app.stop();
});
