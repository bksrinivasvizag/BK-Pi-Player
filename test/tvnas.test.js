// "From the NAS" in Pictures, Videos (loop) and Slideshow: new and changed files are copied in the background, a file
// deleted on the NAS is deleted on the Pi too, past days are not copied back, and at power-on it waits for the NAS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, tmpDir } = require('./helpers');

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
function clock(start) { let t = start.getTime(); const f = () => new Date(t); f.set = (d) => { t = d.getTime(); }; return f; }
async function setup(extra = {}) {
  const root = tmpDir('bkp-nas');
  const nasRoot = path.join(root, 'nas');
  const share = path.join(nasRoot, 'ds220', 'TV');
  fs.mkdirSync(share, { recursive: true });
  const env = await makeApp({ root, storage: { nasRoot }, tvNow: clock(new Date(2026, 10, 27, 12, 0)), ...extra });
  const put = (sub, name, buf = JPG) => { const d = path.join(share, sub); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name), buf); return d; };
  return { ...env, share, nasRoot, put, N: env.app.tvNas };
}
const ls = (d) => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);

test('an unreadable NAS entry leaves the entire local mirror intact', async (t) => {
  const e = await setup();
  const src = e.put('Slides', 'keep.jpg');
  await e.H.tvNasSet({ kind: 'slides', path: src });
  assert.equal((await e.N.update('slides')).ok, true);
  const stat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...args) => {
    if (p === path.join(src, 'keep.jpg')) throw new Error('simulated NAS I/O error');
    return stat(p, ...args);
  });
  const result = await e.N.update('slides');
  assert.equal(result.ok, false);
  assert.match(result.error, /keep\.jpg/);
  assert.deepEqual(fs.readFileSync(path.join(e.tv.slideFolder, 'keep.jpg')), JPG);
});

test('Slideshow from the NAS: new / changed copied, deleted there → deleted here; the TV keeps showing', async () => {
  const e = await setup();
  const src = e.put('Slides', '1.jpg'); e.put('Slides', '2.jpg'); e.put('Slides', 'notes.txt', Buffer.from('x'));
  assert.equal((await e.H.tvNasSet({ kind: 'slides', path: '/elsewhere' })).ok, false, 'only a NAS folder');
  assert.equal((await e.H.tvNasSet({ kind: 'slides', path: src })).ok, true);
  fs.mkdirSync(e.tv.slideFolder, { recursive: true }); fs.writeFileSync(path.join(e.tv.slideFolder, 'mine.jpg'), JPG);
  let r = await e.N.update('slides');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.added, r.changed, r.removed], [2, 0, 1]);
  assert.deepEqual(ls(e.tv.slideFolder), ['1.jpg', '2.jpg'], 'the tab matches the NAS folder');
  // again: nothing new; one changed, one deleted on the NAS, one added
  assert.match((await e.N.update('slides')).msg, /nothing new/);
  fs.writeFileSync(path.join(src, '1.jpg'), Buffer.concat([JPG, JPG]));
  fs.unlinkSync(path.join(src, '2.jpg')); e.put('Slides', '3.jpg');
  r = await e.N.update('slides');
  assert.deepEqual([r.added, r.changed, r.removed], [1, 1, 1]);
  assert.deepEqual(ls(e.tv.slideFolder), ['1.jpg', '3.jpg']);
  assert.equal(fs.statSync(path.join(e.tv.slideFolder, '1.jpg')).size, JPG.length * 2);
  const i = e.tv.info().nasPull.slides;
  assert.deepEqual([i.path, i.boot, i.running, i.last.added, i.last.how], [src, true, false, 1, 'by hand']);
  // the handler answers at once (in the background)
  const h = await e.H.tvNasUpdate({ kind: 'slides' });
  assert.match(h.msg, /in the background/);
  await e.N.running.slides;
  assert.equal((await e.H.tvNasUpdate({ kind: 'videos' })).ok, false, 'no folder chosen');
});

test('a NAS folder with none of the tab’s files (empty, or only folders) deletes nothing here', async () => {
  const e = await setup();
  const good = e.put('Slides', '1.jpg');
  await e.H.tvNasSet({ kind: 'slides', path: good });
  assert.equal((await e.N.update('slides')).ok, true);
  assert.deepEqual(ls(e.tv.slideFolder), ['1.jpg']);
  // the wrong folder: a folder of folders, and one with other kinds of files
  const parent = path.join(e.share, 'Parent');
  fs.mkdirSync(path.join(parent, '2026'), { recursive: true }); fs.writeFileSync(path.join(parent, '2026', '9.jpg'), JPG);
  fs.writeFileSync(path.join(parent, 'notes.txt'), 'x');
  await e.H.tvNasSet({ kind: 'slides', path: parent });
  let r = await e.N.update('slides');
  assert.equal(r.ok, false);
  assert.match(r.error, /no pictures in it/);
  assert.match(r.error, /Nothing was changed/);
  assert.deepEqual(ls(e.tv.slideFolder), ['1.jpg'], 'the pictures on the Pi are kept');
  assert.match(e.tv.info().nasPull.slides.last.error, /Nothing was changed/);
  // a tab with nothing on the Pi yet is not held back by an empty folder
  const empty = path.join(e.share, 'Empty'); fs.mkdirSync(empty);
  await e.H.tvNasSet({ kind: 'videos', path: empty });
  r = await e.N.update('videos');
  assert.equal(r.ok, true);
  assert.match(r.msg, /nothing new/);
});

test('Pictures from the NAS: past days are not copied back; the default picture deleted there is no longer the default', async () => {
  const e = await setup();
  await e.H.tvSet({ keepDays: 7 });
  const src = e.put('Pics', '27-11-2026.jpg'); e.put('Pics', '01-11-2026.jpg'); e.put('Pics', 'image.jpg');
  await e.H.tvNasSet({ kind: 'pictures', path: src });
  let r = await e.N.update('pictures');
  assert.deepEqual(ls(e.tv.folder).filter(n => /\.jpg$/.test(n)), ['27-11-2026.jpg', 'image.jpg'], 'the 1st is before the 7 days kept');
  await e.tv.setDefault('image.jpg');
  fs.unlinkSync(path.join(src, 'image.jpg'));
  r = await e.N.update('pictures');
  assert.equal(r.removed, 1);
  assert.equal(e.tv.opts().defaultName, '');
});

test('a NAS folder that cannot be read changes nothing; at power-on it waits for the NAS, then updates', async () => {
  const e = await setup({ start: false });
  const src = e.put('Vids', '1.mp4', Buffer.from([0, 0, 0, 0x20, ...Buffer.from('ftypisom'), ...Buffer.alloc(30)]));
  e.app.cfg.set({ tvNas: { videos: { path: src, boot: true } } });
  fs.mkdirSync(e.tv.videoFolder, { recursive: true }); fs.writeFileSync(path.join(e.tv.videoFolder, '2.mp4'), 'x');
  // the NAS not connected yet: the first looks find nothing
  let up = false;
  e.app.storage.mountedFor = async () => up;
  Object.assign(e.N, { bootWait: 2000, bootEvery: 20 });
  assert.equal((await e.N.update('videos')).ok, false);
  assert.deepEqual(ls(e.tv.videoFolder), ['2.mp4'], 'nothing deleted');
  const b = e.N.boot();
  await new Promise(r => setTimeout(r, 80));
  up = true;
  await b;
  assert.deepEqual(ls(e.tv.videoFolder), ['1.mp4']);
  assert.equal(e.tv.info().nasPull.videos.last.how, 'when the Pi started');
  // never connected within the wait: a note, nothing changed
  up = false; Object.assign(e.N, { bootWait: 60 });
  await e.N.boot();
  assert.match(e.tv.info().nasPull.videos.last.error, /not connected within 5 minutes/);
  assert.deepEqual(ls(e.tv.videoFolder), ['1.mp4']);
  await e.app.stop();
});
