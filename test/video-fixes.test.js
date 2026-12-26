// Fixes to the video player and the TV screen, each with the case that went wrong before:
// a link in the queue that ends, an item that does not open, the queue while the TV shows something else, a download
// that moved, the place after mpv started again, the end of the queue (loop all + remove played, shuffle), removing the
// playing item, downloads across a restart, the memory cache, the YouTube tool's checksum, the sound cards' list.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { makeApp, makeFiles, settle, wait, tmpDir, track } = require('./helpers');
const { MpvScreen } = require('../server/engine/screen');
const { YouTube } = require('../server/youtube');
const { SoundCards } = require('../server/sound');

const FAKE_MPV = path.join(__dirname, 'fake-mpv.js');
const port = { id: 'HDMI-A-1', device: '/dev/dri/card1' };
let n = 0;
// the TV's mpv on its own (a pretend mpv that speaks mpv's JSON IPC) …
async function screen() {
  const s = track(new MpvScreen({ mpvPath: process.execPath, argsPrefix: [FAKE_MPV], name: 'vf' + (++n) }));
  await s.start(port, { fit: 'fit', rotate: 0 });
  return s;
}
// … and the whole player with it (not just switched on: no start screen first)
const mpvApp = (opts = {}) => makeApp({ uptime: () => 4000, ...opts, tvScreen: () => new MpvScreen({ mpvPath: process.execPath, argsPrefix: [FAKE_MPV], name: 'vfa' + (++n) }) });
async function setup(names = ['a.mp4', 'b.mp4', 'c.mp4'], opts = {}) {
  const env = await makeApp(opts);
  const files = makeFiles(path.join(env.root, 'videos'), names);
  await env.H.add({ paths: files, how: 'end' });
  return { ...env, files };
}
const ids = (env) => env.V.S.queue.map(e => e.id);
const names = (env) => env.V.S.queue.map(e => e.name);
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end && !fn();) await wait(25); return fn(); };
const toasts = (env) => { const said = []; env.V.on('toast', (t) => said.push(t.msg)); return said; };
const cmds = async (s, name) => (await s.send(['debug-log'])).filter(c => c[0] === 'set_property' && c[1] === name).map(c => c[2]);
// a settings store in memory (the YouTube tool on its own)
const memCfg = (data = {}) => ({ data, get(k, d) { return k in this.data ? this.data[k] : d; }, set(o) { Object.assign(this.data, o); } });

// ---------- 1 · a link in the queue ----------
test('the screen: a link the queue plays says "finished" at its end; the TV screen\'s own link says "ended"', async () => {
  const s = await screen();
  const got = [];
  s.on('finished', () => got.push('finished')); s.on('ended', () => got.push('ended'));
  await s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__150ms', { queue: true });
  await until(() => got.length);
  assert.deepEqual(got, ['finished']);
  await s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__150ms');
  await until(() => got.length > 1);
  assert.deepEqual(got, ['finished', 'ended']);
});

test('the screen: an error after it opened — "failed" for the queue\'s item, "ended" for the TV\'s own link; a playlist that goes on with its next video says nothing', async () => {
  const s = await screen();
  const got = [];
  for (const ev of ['failed', 'ended', 'finished']) s.on(ev, (why) => got.push([ev, why]));
  await s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__breaks__100ms', { queue: true });
  await until(() => got.length);
  assert.deepEqual(got, [['failed', 'loading failed']]);
  // a file of the queue that goes away while it plays (a NAS switched off)
  got.length = 0;
  await s.show('/nas/film__breaks__100ms.mp4', { queue: true });
  await until(() => got.length);
  assert.deepEqual(got, [['failed', 'loading failed']]);
  got.length = 0;
  await s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__breaks__100ms');
  await until(() => got.length);
  assert.deepEqual(got, [['ended', 'loading failed']]);
  // one video of a playlist does not play: mpv goes on with the next one — the link is not given up
  got.length = 0;
  await s.show('https://www.youtube.com/playlist?list=PLx__skips__100ms', { loop: 'playlist' });
  await wait(1200);
  assert.deepEqual(got, []);
  // something else opened meanwhile: the old one's error is not the new one's
  await s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__breaks__100ms', { queue: true });
  await wait(250);
  await s.show('/v/next__60000ms.mp4', { queue: true });
  await wait(900);
  assert.deepEqual(got, []);
});

test('the queue goes on after a link ends, and past an item that does not open — the TV\'s mpv keeps running', async () => {
  const env = await mpvApp();
  const files = makeFiles(path.join(env.root, 'videos'), ['gone__err.mp4', 'c__60000ms.mp4']);
  await env.V.add([{ path: 'https://www.youtube.com/watch?v=AAAAAAAAAAA__200ms', kind: 'url', name: 'Link' }, { path: files[0] }, { path: files[1] }], 'end');
  let exits = 0; env.screen.on('exit', () => exits++);
  const said = toasts(env);
  await env.V.play(0);
  assert.equal(env.V.cur().name, 'Link');
  const pid = env.screen.proc.pid;
  await until(() => env.V.cur().name === 'c__60000ms' && env.tv.cur.shown, 8000);
  assert.deepEqual([env.V.cur().name, env.V.playing, env.tv.cur.shown], ['c__60000ms', true, true]);
  assert.deepEqual([exits, env.screen.proc.pid, env.tv.fails, env.tv.err], [0, pid, 0, ''], 'the same mpv, no error on the TV screen');
  assert.ok(said.includes('“gone__err” could not be played: unrecognized file format'), said.join(' | '));
  assert.equal(names(env).length, 3, 'nothing left the queue');
});

// ---------- 2 · an item that does not open ----------
test('an item that does not open: the next one plays; nothing in the queue plays: it stops and says so (the screen stays open)', async () => {
  const env = await setup(['a.mp4', 'bad.mp4', 'c.mp4']);
  env.screen.bad = /bad/;
  const said = toasts(env);
  await env.H.play({ id: ids(env)[0] }); await settle();
  env.screen.finish(); await settle(40);
  assert.equal(env.screen.shown, env.files[2], 'past the bad one');
  assert.deepEqual([env.V.cur().name, env.V.playing, names(env).length], ['c', true, 3]);
  assert.ok(said.includes('“bad” could not be played: unrecognized file format'));
  // Remove played is on: the one that did not play stays in the queue (a NAS that is off must not empty it)
  env.V.option('removePlayed', true);
  await env.H.play({ id: ids(env)[1] }); await settle(40);
  assert.deepEqual([env.V.cur().name, names(env)], ['c', ['a', 'bad', 'c']]);
  // every item fails, loop all: once round, then it stops
  const all = await setup(['bad1.mp4', 'bad2.mp4', 'bad3.mp4']);
  all.screen.bad = /bad/;
  all.V.option('loop', 'all');
  const words = toasts(all);
  await all.H.play({ id: ids(all)[0] });
  await until(() => !all.V.playing);
  assert.equal(all.V.playing, false);
  assert.equal(words.filter(m => /could not be played/.test(m)).length, 3, words.join(' | '));
  assert.match(words[words.length - 1], /could not be played: unrecognized file format — stopped: nothing in the queue plays$/);
  assert.deepEqual([all.screen.running(), all.screen.starts, all.tv.fails, all.tv.err], [true, 1, 0, ''], 'the screen was not closed and opened again');
  assert.equal(all.tv.brief().what, 'none', 'the default screen');
  // a queue that loops with one bad item: said once, not every round
  const round = await setup(['a.mp4', 'bad.mp4']);
  round.screen.bad = /bad/;
  round.V.option('loop', 'all');
  const told = toasts(round);
  await round.H.play({ id: ids(round)[0] }); await settle();
  for (let i = 0; i < 3; i++) { round.screen.finish(); await settle(40); assert.equal(round.screen.shown, round.files[0]); }
  assert.equal(told.filter(m => /could not be played/.test(m)).length, 1, told.join(' | '));
  // shuffle, loop off: the bad one was the last of the round — the queue ends, it does not start a new round
  const sh = await setup(['a.mp4', 'bad.mp4']);
  sh.screen.bad = /bad/;
  sh.V.option('shuffle', true);
  await sh.H.play({ id: ids(sh)[0] }); await settle();
  sh.screen.finish(); await settle(40);
  assert.deepEqual([sh.V.playing, sh.screen.shows], [false, 1]);
});

test('an item that stops with an error after it opened (a link whose stream broke off): the next one plays', async () => {
  const env = await makeApp();
  const files = makeFiles(path.join(env.root, 'videos'), ['a.mp4']);
  await env.V.add([{ path: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', kind: 'url', name: 'Link' }, { path: files[0] }], 'end');
  const said = toasts(env);
  await env.V.play(0); await settle();
  assert.equal(env.screen.shown, 'https://www.youtube.com/watch?v=AAAAAAAAAAA');
  env.screen.broke('ERROR: [youtube] AAAAAAAAAAA: Private video. Sign in if you\'ve been granted access to this video');
  await settle(40);
  assert.equal(env.screen.shown, files[0]);
  assert.ok(said.includes('“Link” could not be played: This video is private'), said.join(' | '));
  // an error of what the TV shows by itself (not the queue's item) is not the queue's
  await env.V.stop(); await settle();
  env.screen.broke('x'); await settle(20);
  assert.equal(env.V.playing, false);
});

test('scheduled videos: one that does not open leaves and the schedule goes on; a live stream that is not on yet is tried again until it plays', async () => {
  const env = await setup(['a.mp4']);
  const bad = makeFiles(path.join(env.root, 'videos'), ['bad.mp4'])[0];
  env.screen.bad = /bad/;
  const said = toasts(env);
  await env.H.play({ id: ids(env)[0] }); await settle();
  await env.V.schedulePlay({ name: 'Timed', songs: [{ path: bad }], after: 'resume' }, '');
  await until(() => !env.V.schedRun && env.screen.shown === env.files[0]);
  assert.deepEqual([env.V.schedRun, env.screen.shown, names(env)], [null, env.files[0], ['a']], 'back to the video it interrupted');
  assert.ok(said.includes('“bad” could not be played: unrecognized file format'), said.join(' | '));
  // a live stream (no end time): not on yet at its time — black, tried again every 30 (pretend) seconds, said once
  const live = 'https://www.youtube.com/@bkchannel/live';
  env.screen.ytFail = 'ERROR: [youtube] bkchannel: This channel is not currently live';
  said.length = 0;
  await env.V.schedulePlay({ name: 'Class', songs: [{ path: live }], after: 'resume' }, '07:00');
  await settle(40);
  assert.ok(env.V.gapUntil > 0 && env.V.cur().sched.live, 'waiting for it, black');
  assert.equal(env.screen.shown, null);
  await wait(1400);                                     // (tried again twice meanwhile: 30 pretend seconds = 600 ms)
  assert.deepEqual(said.filter(m => /could not be played/.test(m)), ['“YouTube live” could not be played: The channel is not live now']);
  env.screen.ytFail = '';
  await until(() => env.screen.shown === live);
  assert.deepEqual([env.screen.shown, env.V.playing, env.tv.fails], [live, true, 0]);
});

test('the playing item is removed and a download\'s place took its place: the next one that can play — or the screen stops', async () => {
  const env = await makeApp({ youtube: { runTool: () => new Promise(() => {}), ensure: async () => '/x/yt-dlp' } });
  const files = makeFiles(path.join(env.root, 'videos'), ['a.mp4', 'c.mp4']);
  await env.H.add({ paths: [files[0]] });
  await env.H.ytAdd({ rows: [{ id: 'BBBBBBBBBBB', title: 'Save me', duration: 60, mode: 'download' }], where: 'end' });
  await env.H.add({ paths: [files[1]] });
  assert.deepEqual(env.V.S.queue.map(e => !!e.wait), [false, true, false]);
  await env.H.play({ id: ids(env)[0] }); await settle();
  await env.H.remove({ ids: [ids(env)[0]] }); await settle(20);
  assert.deepEqual([env.V.cur().name, env.screen.shown, env.V.playing], ['c', files[1], true]);
  await env.H.remove({ ids: [env.V.cur().id] }); await settle(20);
  assert.equal(env.V.playing, false, 'only the download\'s place is left: stopped');
  await env.tv.apply();
  assert.equal(env.tv.brief().what, 'none');
  assert.equal(env.tv.fails, 0);
});

// ---------- 3 · the TV shows something else ----------
test('the TV shows something else (another tab, the TV off): the queue waits — it does not go on, and does not take the TV back', async () => {
  const env = await makeApp();
  const files = makeFiles(path.join(env.root, 'videos'), ['p.jpg', 'v.mp4']);
  env.V.option('picSecs', 3);                           // 3 pretend seconds = 60 ms
  await env.H.add({ paths: files });
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.equal(env.screen.shown, files[0]);
  await env.H.tvSet({ mode: 'slideshow' }); await settle();
  await wait(200);                                      // the picture's time has passed
  assert.deepEqual([env.tv.opts().mode, env.V.cur().name, env.V.playing], ['slideshow', 'p', true]);
  await env.H.tvSet({ enabled: false }); await settle();
  await wait(150);
  assert.equal(env.tv.opts().enabled, false, 'the TV screen stays off');
  // the queue on the TV again: the picture again, for its seconds, then the next item
  await env.H.useQueue(); await settle();
  assert.equal(env.screen.shown, files[0]);
  await until(() => env.screen.shown === files[1], 2000);
  assert.equal(env.screen.shown, files[1]);
  // the black between two videos ends while the TV shows something else: the next one is ready, the TV is not taken back
  const g = await setup(['a.mp4', 'b.mp4']);
  g.V.option('gap', 2);                                  // 2 pretend seconds = 40 ms
  await g.H.play({ id: ids(g)[0] }); await settle();
  g.screen.finish(); await settle(20);
  assert.ok(g.V.gapUntil > 0, 'the gap');
  await g.H.tvSet({ mode: 'slideshow' }); await settle();
  await wait(200);
  assert.deepEqual([g.tv.opts().mode, g.V.playing, g.V.cur().name, g.V.gapUntil], ['slideshow', true, 'b', 0]);
  await g.H.useQueue(); await settle();
  assert.equal(g.screen.shown, g.files[1]);
});

test('the place and length shown are the queue\'s own video\'s, not another tab\'s; back on the TV it carries on from its place', async () => {
  const env = await setup(['long.mp4', 'b.mp4'], { probe: async () => 77 });
  makeFiles(env.tv.videoFolder, ['default.mp4']);
  await env.H.play({ id: ids(env)[0] }); await settle();
  await wait(60);                                       // (the length from the file: 77)
  env.screen.pos = 3000; env.screen.dur = 5400;         // (the pretend screen: where the video is, how long it is)
  await env.V.pollPosition();
  assert.deepEqual([env.V.pos, env.V.dur, env.app.ctx.durations.get(env.files[0])], [3000, 5400, 5400]);
  await env.H.tvSet({ mode: 'videos' }); await settle();
  assert.equal(path.basename(env.screen.shown), 'default.mp4');
  env.screen.pos = 7; env.screen.dur = 60;              // the loop video's own place and length
  await env.V.pollPosition();
  assert.deepEqual([env.V.pos, env.V.dur, env.app.ctx.durations.get(env.files[0])], [3000, 5400, 5400]);
  env.V.option('loop', 'all');                          // the queue's Loop is not the TV's own video's loop
  assert.equal(env.screen.loop, true);
  await env.H.useQueue(); await settle();
  assert.deepEqual([env.screen.shown, env.screen.pos], [env.files[0], 3000]);
});

// ---------- 6 · shown again ----------
test('the TV\'s mpv stopped by itself and started again: the video carries on from where it was', async () => {
  const env = await setup();
  env.V.setStart(ids(env)[0], 12);
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.equal(env.screen.pos, 12, 'first from its start point');
  env.screen.pos = 3000; await env.V.pollPosition();
  env.screen.crash(); await settle();
  assert.equal(env.screen.running(), false);
  env.tv.retryAt = 0; await env.tv.apply(); await settle();
  assert.deepEqual([env.screen.running(), env.screen.shown, env.screen.pos], [true, env.files[0], 3000]);
  // a live stream is taken as it comes
  await env.V.add([{ path: 'https://www.youtube.com/watch?v=LLLLLLLLLLL', kind: 'url', name: 'Live', live: true }], 'now'); await settle();
  env.screen.pos = 500; await env.V.pollPosition();
  env.screen.crash(); await settle();
  env.tv.retryAt = 0; await env.tv.apply(); await settle();
  assert.deepEqual([env.screen.shown, env.screen.pos], ['https://www.youtube.com/watch?v=LLLLLLLLLLL', 0]);
});

// ---------- 4 · a download that moved ----------
test('a download that waited on the Pi reaches its save folder: the queue, the playlists and the Library\'s lists follow it — the one playing is not opened again', async () => {
  const env = await setup(['a.mp4']);
  const from = makeFiles(path.join(env.root, 'data', 'pending'), ['Clip [AAAAAAAAAAA] [1080p].mp4'])[0];
  const to = path.join(env.root, 'videos', 'YouTube', path.basename(from));
  await env.V.add([{ path: from }], 'end');
  assert.equal(env.V.plSave('Mine').ok, true);
  env.V.setFav(env.V.S.queue[1], true);
  env.V.places[from] = 700;
  await env.V.play(1); await settle();                  // (Recently played, Most played)
  const shows = env.screen.shows;
  env.app.youtube.emit('moved', { from, to, folder: path.dirname(to) });      // as youtube.js says it; app.js passes it to the queue
  await env.tv.apply(); await settle();
  assert.equal(env.V.S.queue[1].path, to);
  assert.equal(env.V.playlists()[0].items[1].path, to);
  for (const list of ['favs', 'recent', 'most']) assert.deepEqual(env.V.history(list).map(x => x.path), [to], list);
  assert.deepEqual([env.V.places[to], env.V.places[from]], [700, undefined]);
  assert.equal(env.app.cfg.get('vq').queue[1].path, to, 'saved');
  assert.deepEqual([env.screen.shows, env.V.playing], [shows, true]);
  assert.equal(env.V.pathMoved(from, to), false, 'nothing names the old place any more');
});

// ---------- 7 · 8 · 9 · the end of the queue, removing ----------
test('loop all + remove played: the last one has played and left — the queue stops', async () => {
  const env = await setup(['a.mp4', 'b.mp4']);
  env.V.option('loop', 'all'); env.V.option('removePlayed', true);
  await env.H.play({ id: ids(env)[0] }); await settle();
  env.screen.finish(); await settle(20);
  assert.deepEqual([names(env), env.V.playing], [['b'], true]);
  env.screen.finish(); await settle(20);
  assert.deepEqual([env.V.S.queue.length, env.V.state().index, env.V.playing], [0, -1, false]);
  // a video added now does not start by itself
  const more = makeFiles(path.join(env.root, 'videos'), ['new.mp4']);
  await env.H.add({ paths: more }); await env.tv.apply(); await settle();
  assert.deepEqual([env.V.playing, env.screen.shown === more[0]], [false, false]);
});

test('the playing item removed together with earlier ones: the one that came after it plays', async () => {
  const env = await setup(['A.mp4', 'B.mp4', 'C.mp4', 'D.mp4', 'E.mp4']);
  const [a, , c] = ids(env);
  await env.H.play({ id: c }); await settle();
  await env.H.remove({ ids: [a, c] }); await settle(20);
  assert.deepEqual([names(env), env.V.cur().name, path.basename(env.screen.shown)], [['B', 'D', 'E'], 'D', 'D.mp4']);
});

test('shuffle, loop off: after the queue stopped, Play starts a new round of everything', async () => {
  const env = await setup(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4']);
  env.V.option('shuffle', true);
  await env.H.play({ id: ids(env)[0] }); await settle();
  for (let i = 0; i < 4; i++) { env.screen.finish(); await settle(20); }
  assert.equal(env.V.playing, false);
  await env.V.setPaused(false); await settle();
  const seen = [env.screen.shown];
  for (let i = 0; i < 3 && env.V.playing; i++) { env.screen.finish(); await settle(20); if (env.V.playing) seen.push(env.screen.shown); }
  assert.equal(new Set(seen).size, 4, 'all four again');
  env.screen.finish(); await settle(20);
  assert.equal(env.V.playing, false);
});

// ---------- 10 · downloads across a restart ----------
test('a download that was running when the player stopped: its place in the queue is kept and the download starts again', async () => {
  const env = await makeApp({ youtube: { runTool: () => new Promise(() => {}), ensure: async () => '/x/yt-dlp' } });
  await env.H.ytAdd({ rows: [{ id: 'BBBBBBBBBBB', title: 'Save me', duration: 60, mode: 'download', quality: '720' }], where: 'end' });
  await until(() => env.app.youtube.jobs.some(j => j.state === 'saving'));
  assert.equal(env.app.youtube.busy(), 1, 'a download is running');
  assert.deepEqual(env.app.cfg.get('ytJobs'), [{ id: 'BBBBBBBBBBB', quality: '720', title: 'Save me', mode: 'download' }]);
  await env.app.stop();
  assert.deepEqual(env.app.cfg.get('vq').queue.map(e => [e.path, e.wait]), [['yt:BBBBBBBBBBB', true]]);
  // started again: the tool now saves the video
  const asked = [];
  const tool = { ensure: async () => '/x/yt-dlp', runTool: async (args, { onLine } = {}) => {
    asked.push(args.find(a => /height<=/.test(a)));
    const f = path.join(args[args.indexOf('-P') + 1], 'Save me [BBBBBBBBBBB] [720p].mp4');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x');
    onLine('BKF ' + JSON.stringify(f));
    return { code: 0, out: '', err: '' };
  } };
  const again = await makeApp({ root: env.root, youtube: tool });
  assert.equal(again.V.S.queue.length, 1);
  again.app.youtube.resume();                           // (app.js does this when it starts; a second time changes nothing)
  await until(() => !again.V.S.queue[0].wait);
  assert.deepEqual([again.V.S.queue[0].wait, path.basename(again.V.S.queue[0].path)], [undefined, 'Save me [BBBBBBBBBBB] [720p].mp4']);
  assert.match(asked[0], /height<=720/, 'in the quality asked for');
  assert.equal(asked.length, 1, 'once');
  assert.deepEqual(again.app.cfg.get('ytJobs'), [], 'done: not started again next time');
  assert.equal(again.app.youtube.resume(), 0);
  // a download that failed is not started again either
  await again.H.ytAdd({ rows: [{ id: 'CCCCCCCCCCC', title: 'Live', mode: 'download', live: true }] });
  assert.deepEqual(again.app.cfg.get('ytJobs'), []);
});

// ---------- 11 · the memory cache ----------
test('the screen: the big memory cache only for a video that plays in a loop', async () => {
  const s = await screen();
  await s.show('/v/film__60000ms.mp4', { queue: true });
  assert.deepEqual([await cmds(s, 'demuxer-max-bytes'), await cmds(s, 'demuxer-max-back-bytes')], [['75MiB'], ['75MiB']]);
  await s.show('/v/loop__60000ms.mp4', { queue: true, loop: 'file' });
  assert.equal((await cmds(s, 'demuxer-max-bytes')).pop(), '400MiB');
  await s.show('/v/film__60000ms.mp4', { queue: true });
  await s.setLoop(true);                                // "loop one" switched on while it plays
  assert.deepEqual((await cmds(s, 'demuxer-max-bytes')).slice(-2), ['75MiB', '400MiB']);
  await s.setLoop(false);
  assert.equal((await cmds(s, 'demuxer-max-back-bytes')).pop(), '75MiB');
  await s.show('/tv/Videos/Loops/video__60000ms.mp4', { loop: true });      // the TV screen's own video
  assert.equal((await cmds(s, 'demuxer-max-bytes')).pop(), '400MiB');
});

// ---------- smaller ones ----------
test('a file of the queue is opened as a file (no YouTube quality); the TV\'s volume is in the pages\' state', async () => {
  const env = await setup(['a.mp4']);
  await env.V.add([{ path: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', kind: 'url', name: 'Link' }], 'end');
  await env.H.play({ id: ids(env)[0] }); await settle();
  assert.deepEqual([env.screen.shown, env.screen.format], [env.files[0], '']);
  await env.H.play({ id: ids(env)[1] }); await settle();
  assert.match(env.screen.format, /height<=\?1080/);
  assert.equal(env.tv.brief().volume, 100);
  await env.H.tvSet({ volume: 40 });
  assert.deepEqual([env.tv.brief().volume, env.tv.brief().mute], [40, false]);
  // … with pictures (no sound of their own) and with the TV screen off too: the pages' slider follows
  await env.H.tvSet({ mode: 'pictures' });
  assert.deepEqual([env.tv.brief().mode, env.tv.brief().volume, env.tv.brief().mute], ['pictures', 40, undefined]);
  await env.H.tvSet({ enabled: false });
  assert.deepEqual([env.tv.brief().on, env.tv.brief().volume], [false, 40]);
});

test('the YouTube tool is installed only when the release lists its checksum and it matches', async () => {
  const ASSET = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
  const data = Buffer.from('#!/bin/sh\necho 2026.01.01\n');
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const rig = (sums, ok = true) => {
    const asked = [];
    const y = new YouTube({ dataDir: tmpDir(), cfg: memCfg(), defaultFolder: tmpDir(), fetch: async (url) => {
      asked.push(path.basename(url));
      if (/SUMS$/.test(url)) return { ok, status: ok ? 200 : 404, text: async () => sums };
      return { ok: true, status: 200, headers: { get: () => String(data.length) }, body: (async function* () { yield data; })() };
    } });
    return { y, asked, there: () => fs.existsSync(y.toolPath()) };
  };
  const good = rig(`${'0'.repeat(64)}  yt-dlp.zip\n${sha}  ${ASSET}\n`);
  await good.y.download();
  assert.equal(good.there(), true);
  const none = rig(`${'0'.repeat(64)}  yt-dlp.zip\n`);
  await assert.rejects(none.y.download(), /lists no checksum/);
  assert.deepEqual([none.asked, none.there()], [['SHA2-256SUMS'], false], 'the program was not even fetched');
  const noList = rig('Not Found', false);
  await assert.rejects(noList.y.download(), /checksum list could not be fetched \(404\)/);
  assert.equal(noList.there(), false);
  const wrong = rig(`${'1'.repeat(64)}  ${ASSET}\n`);
  await assert.rejects(wrong.y.download(), /checksum mismatch/);
  assert.equal(wrong.there(), false);
});

test('files waiting on the Pi go to the save folder once (two askers at a time), and never half a file under its real name', async () => {
  const data = tmpDir(), save = path.join(tmpDir(), 'YouTube');
  const file = makeFiles(path.join(data, 'pending'), ['Clip [AAAAAAAAAAA] [1080p].mp4'])[0];
  const cfg = memCfg({ ytPending: [{ file, folder: save, key: 'k' }] });
  const y = new YouTube({ dataDir: data, cfg, defaultFolder: save });
  // the copy breaks off (the NAS went away): nothing under the video's name, nothing left over; it waits on
  const copy = fs.promises.copyFile;
  fs.promises.copyFile = async (a, b) => { await copy(a, b); throw new Error('EIO'); };
  try { assert.equal(await y.movePending(), 0); } finally { fs.promises.copyFile = copy; }
  assert.deepEqual([fs.readdirSync(save), fs.existsSync(file), cfg.data.ytPending.length], [[], true, 1]);
  // the timer and the NAS coming back ask at the same moment: moved once
  const moved = []; y.on('moved', (m) => moved.push(m.to));
  assert.deepEqual(await Promise.all([y.movePending(), y.movePending()]), [1, 1]);
  assert.deepEqual([fs.readdirSync(save), fs.existsSync(file), cfg.data.ytPending], [['Clip [AAAAAAAAAAA] [1080p].mp4'], false, []]);
  assert.deepEqual(moved, [path.join(save, 'Clip [AAAAAAAAAAA] [1080p].mp4')]);
  assert.equal(cfg.data.ytSaved.k, moved[0]);
});

test('a download that takes too long is stopped with a clear error, and the next one goes on', async () => {
  const save = path.join(tmpDir(), 'YouTube'), limits = [];
  const cfg = memCfg();
  const y = new YouTube({ dataDir: tmpDir(), cfg, defaultFolder: save, ensure: async () => '/x/yt-dlp', runTool: async (args, o) => {
    limits.push(o.timeout);
    if (limits.length === 1) return { code: null, out: '', err: '', timedOut: true };       // (stopped at its limit)
    const f = path.join(args[args.indexOf('-P') + 1], 'B [BBBBBBBBBBB] [1080p].mp4');
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x');
    o.onLine('BKF ' + JSON.stringify(f));
    return { code: 0, out: '', err: '' };
  } });
  const a = y.save('AAAAAAAAAAA', '1080', 'A'), b = y.save('BBBBBBBBBBB', '1080', 'B');
  assert.equal((await a).error, 'The download took too long and was stopped — try it again');
  assert.equal((await b).file, path.join(save, 'B [BBBBBBBBBBB] [1080p].mp4'));
  assert.deepEqual(limits, [3 * 3600000, 3 * 3600000]);
  assert.deepEqual([y.busy(), cfg.data.ytJobs], [0, []]);
});

test('the sound cards: no card found — asked again once a minute, not every 10 seconds', async () => {
  let runs = 0, list = [];
  const sc = new SoundCards({ run: async () => { runs++; return list; }, cardsFile: path.join(tmpDir(), 'cards') });
  await sc.refresh(); await sc.refresh(); await sc.refresh();
  assert.equal(runs, 1);
  sc.at -= 61000;                                       // a minute later
  list = [{ id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' }];
  await sc.refresh();
  assert.deepEqual([runs, sc.list.length], [2, 1]);
  sc.at -= 61000; await sc.refresh();
  assert.equal(runs, 2, 'a card is there: asked again only when the cards change');
  await sc.refresh(true);
  assert.equal(runs, 3);
});

// ---------- the small leftovers ----------
test('a YouTube playlist whose first videos do not play opens with the first that does; none of them: the link is given up', async () => {
  const s = await screen();
  const said = [];
  for (const ev of ['failed', 'ended', 'finished']) s.on(ev, (why) => said.push([ev, why]));
  await s.show('https://www.youtube.com/playlist?list=PLx__dead2', { loop: 'playlist' });
  assert.equal(s.loadWait, null);
  await wait(700);
  assert.deepEqual(said, [], 'the videos passed over are not reported');
  // the queue's item too
  await s.show('https://www.youtube.com/playlist?list=PLy__dead1', { queue: true });
  await assert.rejects(s.show('https://www.youtube.com/playlist?list=PLz__deadall', { loop: 'playlist' }), /^Error: YouTube: loading failed$/);
  // a single video that does not play is given up at once, as before
  const t0 = Date.now();
  await assert.rejects(s.show('https://www.youtube.com/watch?v=AAAAAAAAAAA__err'), /^Error: YouTube: /);
  assert.ok(Date.now() - t0 < 450, 'at once');
  // something else is opened while a playlist looks for a video that plays: that one's wait is not touched
  const first = s.show('https://www.youtube.com/playlist?list=PLx__dead9', { loop: 'playlist' });
  await wait(120);
  await Promise.all([assert.rejects(first, /replaced/), s.show('/v/next__60000ms.mp4', { queue: true })]);
  await wait(700);
  assert.deepEqual(said, []);
});

test('the log: nothing about the graphics device the screen does not use; a port that cannot be opened is still said', async () => {
  const lines = [];
  const s = new MpvScreen({ log: (m) => lines.push(m) });
  s.note('MESA: error: Opening /dev/dri/renderD128 failed: Permission denied\n[vo/drm] Failed to open DRM device: Permission denied');
  assert.deepEqual(lines, ['[mpv tv] [vo/drm] Failed to open DRM device: Permission denied']);
  assert.equal(s.lastErr, 'Failed to open DRM device: Permission denied');
  const t = new MpvScreen({});
  t.note('MESA: error: Opening /dev/dri/renderD128 failed: Permission denied');
  assert.equal(t.lastErr, '', 'not taken for the reason a screen did not open');
});

test('Play pressed while the start screen is still opening: the queue plays, the start screen is over', async () => {
  const env = await setup();
  let let1; const gate = new Promise(r => { let1 = r; });
  const show = env.screen.show.bind(env.screen); let first = true;
  const blank = env.screen.blank.bind(env.screen);
  env.screen.show = async (...a) => { if (first) { first = false; await gate; } return show(...a); };
  env.screen.blank = async (...a) => { if (first) { first = false; await gate; } return blank(...a); };
  env.tv.shownSig = null;
  env.tv.startShownAt = 0; env.tv.armStart(90000);         // (as at power-on)
  const opening = env.tv.apply();
  await until(() => !first);
  assert.equal(env.tv.starting(), true);
  const played = env.H.play({ id: ids(env)[1] });
  await wait(30);
  let1();
  await Promise.all([opening, played]); await settle();
  assert.equal(env.tv.starting(), false, 'its minute does not start');
  assert.deepEqual([env.screen.shown, env.V.playing], [env.files[1], true]);
});

test('pause, seek and speed on the queue\'s page leave another tab\'s video alone; the queue\'s video has them when it is on the TV again', async () => {
  const env = await setup();
  makeFiles(env.tv.videoFolder, ['default.mp4']);
  await env.H.play({ id: ids(env)[0] }); await settle();
  // on the TV: at once
  await env.V.seek(20); await env.V.setSpeed(1.5); await env.V.setPaused(true);
  assert.deepEqual([env.screen.pos, env.screen.speed, env.screen.paused], [20, 1.5, true]);
  await env.V.setPaused(false); await env.V.setSpeed(1);
  await env.H.tvSet({ mode: 'videos' }); await settle();
  assert.equal(path.basename(env.screen.shown), 'default.mp4');
  env.screen.pos = 7; env.screen.speed = 1; env.screen.paused = false;
  await env.V.seek(33); await env.V.setSpeed(1.25); await env.V.setPaused(true);
  assert.deepEqual([env.screen.pos, env.screen.speed, env.screen.paused], [7, 1, false], 'the loop video plays on');
  await env.H.useQueue(); await settle();
  assert.deepEqual([env.screen.shown, env.screen.pos, env.screen.speed, env.screen.paused], [env.files[0], 33, 1.25, true]);
});

test('after a schedule with “next”: a row still being downloaded is passed over; none left: the queue stops', async () => {
  const env = await setup();
  const [timed] = makeFiles(path.join(env.root, 'videos'), ['timed.mp4']);
  await env.H.play({ id: ids(env)[0] }); await settle();
  env.V.S.queue[1].wait = true;
  await env.V.schedulePlay({ name: 'Timed', songs: [{ path: timed }], after: 'next' }, '07:00'); await settle();
  assert.equal(env.screen.shown, timed);
  env.screen.finish(); await settle(20);
  assert.deepEqual([env.V.cur().name, env.V.playing, env.screen.shown], ['c', true, env.files[2]]);
  // nothing after it is there yet: stopped — not “playing” with nothing on the TV
  await env.H.play({ id: ids(env)[0] }); await settle();
  env.V.S.queue[2].wait = true;
  await env.V.schedulePlay({ name: 'Timed', songs: [{ path: timed }], after: 'next' }, '08:00'); await settle();
  env.screen.finish(); await settle(20);
  assert.deepEqual([env.V.cur().name, env.V.playing], ['a', false]);
});

test('a scheduled video paused by hand: at its end time the interrupted one does not start by itself', async () => {
  const env = await setup();
  const [timed] = makeFiles(path.join(env.root, 'videos'), ['timed.mp4']);
  await env.H.play({ id: ids(env)[0] }); await settle();
  await env.V.schedulePlay({ name: 'Timed', songs: [{ path: timed }], after: 'resume' }, '', { endIn: 300 }); await settle();
  await env.V.setPaused(true);
  await until(() => !env.V.schedRun); await settle();
  assert.deepEqual([names(env), env.V.cur().name, env.V.playing], [['a', 'b', 'c'], 'a', false]);
  // not paused: it comes back, as before
  await env.H.play({ id: ids(env)[0] }); await settle();
  await env.V.schedulePlay({ name: 'Timed', songs: [{ path: timed }], after: 'resume' }, '', { endIn: 300 }); await settle();
  await until(() => !env.V.schedRun); await settle();
  assert.deepEqual([env.V.cur().name, env.V.playing], ['a', true]);
});

test('a download that reached its save folder: the video schedules that name it follow, with what is skipped of them', async () => {
  const env = await setup(['a.mp4']);
  const from = path.join(env.root, 'data', 'pending', 'Clip.mp4'), to = path.join(env.root, 'videos', 'YouTube', 'Clip.mp4');
  const day = '2099-01-01 07:00', other = { id: 'o', name: 'Other', times: ['09:00'], repeat: 'daily', enabled: true, songs: [{ path: env.files[0], name: 'a' }] };
  env.app.cfg.set({ vschedules: [{ id: 's', name: 'Morning', times: ['07:00'], repeat: 'daily', enabled: true, songs: [{ path: env.files[0], name: 'a' }, { path: from, name: 'Clip' }], songSkips: { [day]: [from] } }, other] });
  env.app.youtube.emit('moved', { from, to, folder: path.dirname(to) });
  const [s, o] = env.app.cfg.get('vschedules');
  assert.deepEqual(s.songs, [{ path: env.files[0], name: 'a' }, { path: to, name: 'Clip' }]);
  assert.deepEqual(s.songSkips, { [day]: [to] });
  assert.deepEqual(o, other, 'the others are as they were');
});
