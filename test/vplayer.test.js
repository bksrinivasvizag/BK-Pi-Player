// The video player's queue on the TV (pretend screen): play, next, loop, shuffle, stop after, remove played, start points,
// pictures (their timer), black, YouTube rows (stream / download), and the TV modes taking the screen over.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeFiles, settle, wait } = require('./helpers');

async function setup(names = ['a.mp4', 'b.mp4', 'c.mkv']) {
  const env = await makeApp();
  const files = makeFiles(path.join(env.root, 'videos'), names);
  await env.H.add({ paths: files, how: 'end' });
  return { ...env, files };
}
const ids = (env) => env.V.S.queue.map(e => e.id);

test('the TV starts in queue mode, on, with nothing playing', async () => {
  const env = await makeApp();
  assert.equal(env.tv.opts().mode, 'queue');
  assert.equal(env.tv.opts().enabled, true);
  assert.equal(env.V.state().playing, false);
});

test('add + play puts the file on the screen', async () => {
  const env = await setup();
  assert.equal(env.V.S.queue.length, 3);
  assert.equal(env.V.S.queue[2].kind, 'video');
  await env.H.play({ id: ids(env)[1] });
  await settle();
  assert.equal(env.screen.shown, env.files[1]);
  assert.equal(env.V.state().playing, true);
  assert.equal(env.V.state().index, 1);
  assert.equal(env.V.current().file, env.files[1]);
});

test('a video that ends goes to the next; the last one stops (default screen)', async () => {
  const env = await setup();
  await env.H.play({ id: ids(env)[0] });
  env.screen.finish(); await settle(20);
  assert.equal(env.screen.shown, env.files[1]);
  env.screen.finish(); await settle(20);
  assert.equal(env.screen.shown, env.files[2]);
  env.screen.finish(); await settle(20);
  assert.equal(env.V.state().playing, false);
  assert.equal(env.V.state().index, 0);
});

test('loop all wraps; loop one repeats with the screen\'s own loop', async () => {
  const env = await setup();
  env.V.option('loop', 'all');
  await env.H.play({ id: ids(env)[2] });
  env.screen.finish(); await settle(20);
  assert.equal(env.screen.shown, env.files[0]);
  env.V.option('loop', 'one'); await settle();
  assert.equal(env.screen.loop, true);
  env.screen.finish(); await settle(20);                 // (mpv would loop; the pretend screen reports an end) → stays on the same item
  assert.equal(env.screen.shown, env.files[0]);
  assert.equal(env.V.S.loop, 'one');
});

test('stop after: plays one and stops; Play carries on with the next', async () => {
  const env = await setup();
  env.V.option('stopAfter', true);
  await env.H.play({ id: ids(env)[0] });
  env.screen.finish(); await settle(20);
  assert.equal(env.V.state().playing, false);
  assert.equal(env.V.state().index, 1);
  await env.V.setPaused(false); await settle();
  assert.equal(env.screen.shown, env.files[1]);
});

test('remove played: finished items leave the queue; clear at end empties it', async () => {
  const env = await setup();
  env.V.option('removePlayed', true);
  await env.H.play({ id: ids(env)[0] });
  env.screen.finish(); await settle(20);
  assert.deepEqual(env.V.S.queue.map(e => e.name), ['b', 'c']);
  assert.equal(env.V.cur().name, 'b');
  env.V.option('removePlayed', false); env.V.option('clearAtEnd', true);
  env.screen.finish(); await settle(20); env.screen.finish(); await settle(20);
  assert.equal(env.V.S.queue.length, 0);
  assert.equal(env.V.state().playing, false);
});

test('next / previous, pause, seek, speed, black', async () => {
  const env = await setup();
  await env.H.play({ id: ids(env)[0] });
  await env.V.next(); await settle();
  assert.equal(env.screen.shown, env.files[1]);
  await env.V.setPaused(true);
  assert.equal(env.screen.paused, true);
  await env.V.setPaused(false);
  assert.equal(env.screen.paused, false);
  await env.V.seek(30);
  assert.equal(env.screen.pos, 30);
  await env.V.jump(-10);
  await env.V.pollPosition();
  assert.equal(env.screen.pos, 20);
  assert.equal(env.V.state().pos, 20);
  assert.equal((await env.H.speed({ x: 1.5 })).ok, true);
  assert.equal(env.screen.speed, 1.5);
  assert.equal((await env.H.speed({ x: 9 })).ok, false);
  await env.V.toggleBlack(); await settle();
  assert.equal(env.screen.shown, null);
  assert.equal(env.V.state().black, true);
  await env.V.toggleBlack(); await settle();
  assert.equal(env.screen.shown, env.files[1]);
  assert.equal(env.screen.pos, 20);                     // carries on from where it was
  await env.V.prev(); await settle();                   // played more than 3 s: starts again
  assert.equal(env.screen.shown, env.files[1]);
  assert.equal(env.screen.pos, 0);
});

test('a start point: the video opens there', async () => {
  const env = await setup();
  assert.equal(env.V.setStart(ids(env)[0], 84.2).ok, true);
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.equal(env.screen.pos, 84.2);
  assert.equal(env.V.S.queue[0].start, 84.2);
});

test('pictures show for their seconds, then the next item', async () => {
  const env = await makeApp();
  const files = makeFiles(path.join(env.root, 'videos'), ['p.jpg', 'v.mp4']);
  env.V.option('picSecs', 2);
  await env.H.add({ paths: files });
  assert.equal(env.V.S.queue[0].kind, 'picture');
  await env.H.play({ id: ids(env)[0] });
  await settle();
  assert.equal(env.screen.shown, files[0]);
  await wait(120);                                       // 2 pretend seconds = 40 ms
  assert.equal(env.screen.shown, files[1]);
  assert.equal((await env.H.option({ k: 'picSecs', v: 0 })).ok, false);
});

test('queue editing: next, move, remove (also the playing one), clear', async () => {
  const env = await setup(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4']);
  const [a, b, c, d] = ids(env);
  await env.H.play({ id: a });
  const extra = makeFiles(path.join(env.root, 'videos'), ['e.mp4']);
  await env.H.add({ paths: extra, how: 'next' });
  assert.equal(env.V.S.queue[1].name, 'e');
  env.V.move([d], 0);
  assert.deepEqual(env.V.S.queue.map(x => x.name), ['d', 'a', 'e', 'b', 'c']);
  assert.equal(env.V.cur().name, 'a');                   // the playing one is followed
  await env.H.remove({ ids: [a] }); await settle();
  assert.equal(env.V.cur().name, 'e');                   // the one that took its place plays
  assert.equal(env.screen.shown.endsWith('e.mp4'), true);
  await env.H.clear(); await settle();
  assert.equal(env.V.S.queue.length, 0);
  assert.equal(env.V.state().playing, false);
});

test('shuffle plays every item once before repeating', async () => {
  const env = await setup(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4']);
  env.V.option('shuffle', true);
  await env.H.play({ id: ids(env)[0] });
  const seen = [env.screen.shown];
  for (let i = 0; i < 3; i++) { env.screen.finish(); await settle(20); seen.push(env.screen.shown); }
  assert.equal(new Set(seen).size, 4);
  env.screen.finish(); await settle(20);
  assert.equal(env.V.state().playing, false);            // loop off: all played → stops
});

test('YouTube: stream rows play the link; download rows wait, then take their place', async () => {
  // (the pretend download never ends by itself: one that ends without a file fails, and its row leaves the queue)
  const env = await makeApp({ youtube: { runTool: () => new Promise(() => {}), ensure: async () => '/x/yt-dlp' } });
  const r = await env.H.ytAdd({ rows: [
    { id: 'AAAAAAAAAAA', title: 'Stream me', duration: 90, mode: 'stream' },
    { id: 'BBBBBBBBBBB', title: 'Save me', duration: 60, mode: 'download' }], where: 'end' });
  assert.equal(r.ok, true);
  const [s, d] = env.V.S.queue;
  assert.equal(s.kind, 'url'); assert.equal(s.path, 'https://www.youtube.com/watch?v=AAAAAAAAAAA');
  assert.equal(d.wait, true);
  await env.H.play({ id: s.id }); await settle();
  assert.equal(env.screen.shown, s.path);
  // the download is not playable yet
  assert.equal(await env.V.play(1), false);
  const file = makeFiles(path.join(env.root, 'videos', 'YouTube'), ['Save me [BBBBBBBBBBB] [1080p].mp4'])[0];
  env.V.jobUpdate({ id: 'BBBBBBBBBBB', state: 'saving', pct: 40 });
  assert.equal(env.V.S.queue[1].pct, 40);
  env.V.jobUpdate({ id: 'BBBBBBBBBBB', state: 'done', file });
  assert.equal(env.V.S.queue[1].wait, undefined);
  assert.equal(env.V.S.queue[1].path, file);
  // a failed download leaves the queue
  await env.H.ytAdd({ rows: [{ id: 'CCCCCCCCCCC', title: 'Nope', mode: 'download' }] });
  env.V.jobUpdate({ id: 'CCCCCCCCCCC', state: 'error', error: 'This video is private' });
  assert.equal(env.V.S.queue.some(e => e.yt === 'CCCCCCCCCCC'), false);
  assert.equal((await env.H.ytAdd({ rows: [{ id: 'bad' }] })).ok, false);
});

test('the four TV modes take the screen over; "useQueue" gives it back', async () => {
  const env = await setup();
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.equal(env.screen.shown, env.files[0]);
  await env.H.tvSet({ mode: 'slideshow' }); await settle();
  assert.equal(env.tv.opts().mode, 'slideshow');
  assert.notEqual(env.screen.shown, env.files[0]);
  assert.equal(env.V.state().active, false);
  await env.H.useQueue(); await settle();
  assert.equal(env.tv.opts().mode, 'queue');
  assert.equal(env.screen.shown, env.files[0]);
  for (const m of ['pictures', 'videos', 'youtube']) assert.equal((await env.H.tvSet({ mode: m })).ok, true);
});

test('the queue is remembered after a restart (not playing)', async () => {
  const env = await setup();
  env.V.setStart(ids(env)[1], 12);
  env.V.save(); env.app.cfg.saveNow();
  const again = await makeApp({ root: env.root });
  assert.deepEqual(again.V.S.queue.map(e => e.name), ['a', 'b', 'c']);
  assert.equal(again.V.S.queue[1].start, 12);
  assert.equal(again.V.state().playing, false);
});

// Settings › Start screen › When the Pi is switched on: "Last played mode" (the default) — the video that was playing
// plays on from its place after the start screen; Stop forgets it; a player restart later (not a power-on) does not.
test('switched on with "Last played mode": the video playing before plays on from its place', async () => {
  const env = await setup();
  await env.H.play({ id: ids(env)[1] }); await settle();
  env.V.pos = 95; env.V.keepResume(true);
  assert.deepEqual(env.app.cfg.get('vresume'), { id: ids(env)[1], pos: 95 });
  env.app.cfg.set({ tv: { ...env.app.cfg.get('tv', {}), startOn: false } });      // (no start screen to wait for)
  env.V.save(); env.app.cfg.saveNow(); await env.app.stop();
  const again = await makeApp({ root: env.root, resumeOnBoot: true });
  for (let i = 0; i < 100 && !again.V.playing; i++) await wait(20);
  assert.equal(again.V.playing, true, 'plays on');
  assert.deepEqual([again.V.cur().name, again.V.startAt], ['b', 95], 'the same video, from its place');
  await again.V.stop();
  assert.equal(again.app.cfg.get('vresume'), null, 'Stop: nothing plays on next time');
  await again.app.stop();
  // a restart long after power-on: not played on
  const env2 = await setup();
  await env2.H.play({ id: ids(env2)[0] }); await settle();
  env2.app.cfg.saveNow(); await env2.app.stop();
  const later = await makeApp({ root: env2.root, resumeOnBoot: true, uptime: () => 4000 });
  await wait(150);
  assert.equal(later.V.playing, false, 'not a power-on');
  await later.app.stop();
});

test('switched on with a default mode: the TV starts in it, whatever was on before; nothing plays on', async () => {
  const env = await setup();
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.equal((await env.H.tvSet({ bootMode: 'nope' })).ok, false);
  const r = await env.H.tvSet({ bootMode: 'pictures' });
  assert.equal(r.ok, true); assert.match(r.msg, /When the Pi is switched on: Pictures/);
  assert.equal((await env.H.tv()).bootMode, 'pictures');
  assert.ok((await env.H.tv()).modes.includes('queue'));
  env.app.cfg.saveNow(); await env.app.stop();
  const again = await makeApp({ root: env.root, resumeOnBoot: true });
  await wait(150);
  assert.equal(again.tv.opts().mode, 'pictures');
  assert.equal(again.V.playing, false);
  await again.app.stop();
  // a mode the profile does not have is refused
  const a = await makeApp({ profile: 'audio+display' });
  assert.equal((await a.app.tv.set({ bootMode: 'queue' })).ok, false);
  await a.app.stop();
});
