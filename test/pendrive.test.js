// A new pendrive: the Library asks once (Add to Library · Always add · Not now), on the video and the audio player.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PendriveOffer } = require('../server/pendrive');
const { Library } = require('../server/library');
const videoMedia = require('../server/media');
const audioMedia = require('../server/audio/media');

const libs = [];          // (their file watchers are closed at the end)
test.after(() => { for (const l of libs) l.close(); });
function setup(isMedia = videoMedia.isMedia) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bkp-pd-'));
  const media = path.join(root, 'media');
  fs.mkdirSync(media);
  const drives = [];
  const plug = (label, files) => {
    const p = path.join(media, label);
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(p, f)), { recursive: true }); fs.writeFileSync(path.join(p, f), 'x'); }
    drives.push({ label, path: p });
    return p;
  };
  const unplug = (label) => { const i = drives.findIndex(d => d.label === label); if (i >= 0) drives.splice(i, 1); };
  const store = {};
  const cfg = { get: (k, d) => (k in store ? store[k] : d), set: (o) => Object.assign(store, o) };
  const library = new Library();
  libs.push(library);
  const toasts = [];
  let changes = 0, saves = 0;
  const pd = new PendriveOffer({ cfg, library, storage: { drives: async () => drives.slice() }, isMedia, words: ['video or picture', 'videos and pictures'],
    save: () => { saves++; }, toast: (m) => toasts.push(m), changed: () => { changes++; } });
  return { pd, plug, unplug, cfg, store, library, toasts, get changes() { return changes; }, get saves() { return saves; } };
}

test('a new pendrive with videos is offered; Add puts it in the Library', async () => {
  const t = setup();
  const p = t.plug('BK-USB', ['a.mp4', 'Class/b.mkv', 'pic.jpg', 'notes.txt']);
  await t.pd.look();
  assert.deepEqual(t.pd.list(), [{ label: 'BK-USB', path: p, count: 3, more: false }]);
  assert.ok(t.changes > 0);
  const r = await t.pd.answer(p, 'add');
  assert.equal(r.ok, true);
  assert.equal(t.library.folders.length, 1);
  assert.equal(t.library.folders[0].path, path.resolve(p));
  assert.equal(t.saves, 1);
  assert.match(t.toasts[0], /BK-USB.*3 videos and pictures/);
  assert.deepEqual(t.pd.list(), []);
  await t.pd.look();
  assert.deepEqual(t.pd.list(), [], 'in the Library now: not offered again');
});

test('nothing to play, or already in the Library (or a folder on it): not offered', async () => {
  const t = setup();
  t.plug('Docs', ['a.txt', 'song.mp3']);                 // the video player plays no songs
  const p = t.plug('Mixed', ['Videos/a.mp4']);
  await t.library.add(path.join(p, 'Videos'));
  await t.pd.look();
  assert.deepEqual(t.pd.list(), []);
  // the audio player: the songs are offered there
  const a = setup(audioMedia.isMedia);
  a.plug('Docs', ['a.txt', 'song.mp3']);
  await a.pd.look();
  assert.equal(a.pd.list().length, 1);
  assert.equal(a.pd.list()[0].count, 1);
});

test('Not now: not asked again while it stays in (also after a restart); asked again when plugged in again', async () => {
  const t = setup();
  const p = t.plug('BK-USB', ['a.mp4']);
  await t.pd.look();
  assert.equal((await t.pd.answer(p, 'skip')).ok, true);
  assert.deepEqual(t.pd.list(), []);
  assert.deepEqual(t.store.pdSkip, [p]);
  await t.pd.look();
  assert.deepEqual(t.pd.list(), []);
  // a restart: a new offer object with the same settings
  const again = new PendriveOffer({ ...t.pd, counts: new Map(), offers: [] });
  await again.look();
  assert.deepEqual(again.list(), []);
  // taken out, then plugged in again: asked again
  t.unplug('BK-USB');
  await t.pd.look();
  assert.deepEqual(t.store.pdSkip, []);
  t.plug('BK-USB', []);
  await t.pd.look();
  assert.equal(t.pd.list().length, 1);
});

test('Always add: this one and every new pendrive go in by themselves (and it can be switched off)', async () => {
  const t = setup();
  const p = t.plug('One', ['a.mp4']);
  await t.pd.look();
  await t.pd.answer(p, 'always');
  assert.equal(t.store.pdAuto, true);
  assert.equal(t.library.folders.length, 1);
  t.plug('Two', ['b.mp4']);
  await t.pd.look();
  assert.equal(t.library.folders.length, 2, 'the next one went in without asking');
  assert.deepEqual(t.pd.list(), []);
  assert.match(t.toasts.at(-1), /Two.*by themselves/);
  t.pd.setAuto(false);
  t.plug('Three', ['c.mp4']);
  await t.pd.look();
  assert.equal(t.pd.list().length, 1, 'asks again');
  assert.equal((await t.pd.answer('/nope', 'add')).ok, false);
});

test('the video and audio players answer the bar (pdAnswer / pdAuto) and show the offer in their state', async () => {
  const { makeApp } = require('./helpers');
  const env = await makeApp();
  assert.ok(env.app.ctx.pendrive, 'the video player has one');
  assert.deepEqual(env.app.ctx.pendrive.list(), []);
  const r = await env.H.pdAnswer({ path: '/not/there', how: 'add' });
  assert.equal(r.ok, false);
  const a = await env.H.pdAuto({ on: true });
  assert.equal(a.ok, true);
  assert.equal(env.app.cfg.get('pdAuto'), true);
  await env.H.pdAuto({ on: false });
});
