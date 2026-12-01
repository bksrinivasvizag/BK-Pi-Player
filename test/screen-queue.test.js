// The TV's mpv as the queue uses it (a pretend mpv speaks mpv's JSON IPC): start point, pause, seek, speed, loop, the
// "finished" event at the end of a video, and the position the page shows.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { MpvScreen } = require('../server/engine/screen');
const { track, wait } = require('./helpers');

const FAKE_MPV = path.join(__dirname, 'fake-mpv.js');
const port = { id: 'HDMI-A-1', device: '/dev/dri/card1' };
const prop = (s, name) => s.get(name);

let n = 0;
// (each screen has its own name: the control socket's name is made from it)
async function screen() {
  const s = track(new MpvScreen({ mpvPath: process.execPath, argsPrefix: [FAKE_MPV], name: 'q' + (++n) }));
  await s.start(port, { fit: 'fit', rotate: 0 });
  return s;
}

test('a queue video opens at its start point, at its speed, and reports its position', async () => {
  const s = await screen();
  await s.show('/v/clip__60000ms.mp4', { queue: true, start: 84.2, speed: 1.5 });
  assert.equal(await prop(s, 'start'), '84.2');
  assert.equal(await prop(s, 'speed'), 1.5);
  assert.equal(await prop(s, 'pause'), false);
  const p = await s.position();
  assert.equal(p.pos, 84.2);
  assert.equal(p.dur, 60);
  assert.equal(p.paused, false);
});

test('a queue video that is not from the start does not keep the old start point for the next', async () => {
  const s = await screen();
  await s.show('/v/a__60000ms.mp4', { queue: true, start: 30 });
  await s.show('/v/b__60000ms.mp4', { queue: true });
  assert.equal(await prop(s, 'start'), 'none');
  assert.equal((await s.position()).pos, 0);
});

test('pause, seek, jump, speed, loop', async () => {
  const s = await screen();
  await s.show('/v/clip__60000ms.mp4', { queue: true });
  await s.setPause(true);
  assert.equal((await s.position()).paused, true);
  await s.setPause(false);
  await s.seekTo(20);
  assert.equal((await s.position()).pos, 20);
  await s.setSpeed(2);
  assert.equal(await prop(s, 'speed'), 2);
  await s.setLoop(true);
  assert.equal(await prop(s, 'loop-file'), 'inf');
  await s.setLoop(false);
  assert.equal(await prop(s, 'loop-file'), 'no');
  await s.show('/v/loop__60000ms.mp4', { queue: true, loop: 'file' });
  assert.equal(await prop(s, 'loop-file'), 'inf');
});

test('"finished" comes when a queue video reaches its end (and not for the TV screen\'s own videos)', async () => {
  const s = await screen();
  let finished = 0;
  s.on('finished', () => finished++);
  await s.show('/v/short__150ms.mp4', { queue: true });
  await wait(400);
  assert.equal(finished, 1);
  // the TV screen's looping videos (not the queue) never report an end
  await s.show('/v/loop__150ms.mp4', { loop: true });
  await wait(400);
  assert.equal(finished, 1);
});

test('a queue picture stays (no end event); blank clears the queue flag', async () => {
  const s = await screen();
  let finished = 0;
  s.on('finished', () => finished++);
  await s.show('/v/pic__60000ms.jpg', { queue: true });
  await wait(100);
  assert.equal(finished, 0);
  await s.blank();
  assert.equal(s.queueFile, false);
  assert.equal((await s.position()).pos, 0);
});
