// The video player's parts that came from the audio player: queue tools and undo, playlists, the sleep timer,
// "between videos", long videos that remember where they were stopped, and the Scheduler (videos at set times).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeFiles, settle, wait } = require('./helpers');

async function setup(names = ['b.mp4', 'a.mp4', 'c.mkv']) {
  const env = await makeApp();
  const files = makeFiles(path.join(env.root, 'videos'), names);
  await env.H.add({ paths: files, how: 'end' });
  return { ...env, files };
}
const names = (env) => env.V.S.queue.map(e => e.name);

test('Stop during a timed schedule cancels the pending resume', async () => {
  const { V, H, files } = await setup();
  await H.play({ id: V.S.queue[0].id });
  await V.schedulePlay({ name: 'Timed', songs: [{ path: files[1] }], after: 'resume' }, '', { endIn: 350 });
  await H.cmd({ name: 'stop' });
  await wait(450);
  assert.equal(V.playing, false);
  assert.equal(V.schedRun, null);
  assert.equal(V.S.queue.some(e => e.sched), false);
});

test('Undo replace restores the previous selection and keeps later additions', async () => {
  const { H, V, files, screen } = await setup();
  const original = V.S.queue.map(e => e.id);
  await H.playlistSave({ name: 'Only B', ids: [original[0]] });
  await H.play({ id: original[1] });
  await H.playlistLoad({ name: 'Only B', how: 'replace' });
  const added = await H.add({ paths: [files[0]], how: 'end' });
  await H.queueUndo();
  assert.deepEqual(V.S.queue.map(e => e.id), [...original, ...added.ids]);
  assert.equal(V.cur().id, original[1]);
  assert.equal(screen.shown, files[1]);
});

test('sleep after this video disables native repeat until the next play', async () => {
  const { H, V, screen } = await setup();
  await H.option({ k: 'loop', v: 'one' });
  await H.play({ id: V.S.queue[0].id });
  assert.equal(screen.loop, true);
  await H.option({ k: 'sleep', v: 'end' });
  assert.equal(screen.loop, false);
  await H.option({ k: 'loop', v: 'one' });
  assert.equal(screen.loop, false);
  screen.finish(); await settle(20);
  assert.equal(V.playing, false);
  assert.equal(V.state().sleepSetting, 0);
  await H.play({ id: V.cur().id });
  assert.equal(screen.loop, true);
});

test('a gap saves the upcoming video with its own start point', async () => {
  const { H, V, app } = await setup();
  await H.setStart({ id: V.S.queue[1].id, s: 4 });
  await H.option({ k: 'gap', v: 30 });
  await H.play({ id: V.S.queue[0].id });
  V.pos = 72;
  await V.advance(false);
  assert.deepEqual(app.cfg.get('vresume'), { id: V.S.queue[1].id, pos: 4 });
});

test('removing something that is not in the queue keeps the last real Undo', async () => {
  const { H, V } = await setup();
  const first = V.S.queue[0].id;
  await H.remove({ ids: [first] });
  assert.deepEqual(names({ V }), ['a', 'c']);
  const r = await H.remove({ ids: ['not-there'] });          // a stale click, or a second page
  assert.equal(r.ok, false);
  assert.equal(V.state().undo, true);
  await H.queueUndo();
  assert.deepEqual(names({ V }), ['b', 'a', 'c'], 'the removal before it is still undone');
});

test('a weekly TV time whose next showing is skipped still shows the one after it', async () => {
  // 2026-12-04 is a Friday: the Monday time is on the 7th, then the 14th
  const { H } = await makeApp({ tvNow: () => new Date(2026, 11, 4, 12) });
  await H.tvSchedSave({ name: 'Mondays', from: '15:00', until: '16:00', show: 'black', repeat: 'days', days: [1], enabled: true });
  const [item] = (await H.tvSchedules()).items;
  assert.equal(item.next.date, '2026-12-07');
  await H.tvSchedSkip({ id: item.id, on: true });
  const [skipped] = (await H.tvSchedules()).items;
  assert.equal(skipped.skip.date, '2026-12-07');
  assert.equal(skipped.next && skipped.next.date, '2026-12-14', 'the next one stays');
  await H.tvSchedSkip({ id: item.id, on: false });
  assert.equal((await H.tvSchedules()).items[0].next.date, '2026-12-07');
});

test('a future one-time showing can be unskipped', async () => {
  const { H } = await makeApp({ tvNow: () => new Date(2026, 11, 4, 12) });
  await H.tvSchedSave({ name: 'Once', from: '15:00', until: '16:00', show: 'black', repeat: 'date', date: '2026-12-04', enabled: true });
  const [item] = (await H.tvSchedules()).items;
  await H.tvSchedSkip({ id: item.id, on: true });
  const [skipped] = (await H.tvSchedules()).items;
  assert.equal(skipped.over, false);
  assert.equal(skipped.skip.time, '15:00');
  await H.tvSchedSkip({ id: item.id, on: false });
  assert.equal((await H.tvSchedules()).items[0].next.time, '15:00');
});

test('queue tools: duplicates out (and undo), sort, reverse, played ones out', async () => {
  const env = await setup();
  await env.H.add({ paths: [env.files[0]], how: 'end' });
  assert.deepEqual(names(env), ['b', 'a', 'c', 'b']);
  let r = await env.H.queueTool({ tool: 'dedupe' });
  assert.equal(r.ok, true); assert.equal(r.undo, true);
  assert.deepEqual(names(env), ['b', 'a', 'c']);
  assert.equal(env.V.state().undo, true);
  r = await env.H.queueUndo();
  assert.equal(r.ok, true);
  assert.deepEqual(names(env), ['b', 'a', 'c', 'b'], 'undo puts it back');
  await env.H.queueTool({ tool: 'dedupe' });
  await env.H.queueTool({ tool: 'sortName' });
  assert.deepEqual(names(env), ['a', 'b', 'c']);
  await env.H.queueTool({ tool: 'reverse' });
  assert.deepEqual(names(env), ['c', 'b', 'a']);
  await env.H.play({ id: env.V.S.queue[2].id });
  await env.H.queueTool({ tool: 'removePlayed' });
  assert.deepEqual(names(env), ['a'], 'the ones before the playing one are out');
  assert.equal(env.V.cur().name, 'a');
  await env.H.clear();
  assert.equal(env.V.S.queue.length, 0);
  await env.H.queueUndo();
  assert.equal(env.V.S.queue.length, 1, 'Clear can be undone too');
});

test('playlists: save the queue, load it (add or replace), rename, delete', async () => {
  const env = await setup();
  let r = await env.H.playlistSave({ name: '  Morning  ' });
  assert.equal(r.ok, true);
  assert.deepEqual((await env.H.playlists()).items.map(p => [p.name, p.count]), [['Morning', 3]]);
  assert.equal((await env.H.playlistSave({ name: '' })).ok, false);
  await env.H.clear();
  r = await env.H.playlistLoad({ name: 'Morning', how: 'end' });
  assert.equal(r.ok, true);
  assert.deepEqual(names(env), ['b', 'a', 'c']);
  await env.H.playlistLoad({ name: 'Morning', how: 'end' });
  assert.equal(env.V.S.queue.length, 6);
  await env.H.playlistLoad({ name: 'Morning', how: 'replace' });
  assert.equal(env.V.S.queue.length, 3, 'replace: the queue is the playlist');
  assert.equal((await env.H.playlistRename({ name: 'Morning', to: 'Evening' })).ok, true);
  assert.equal((await env.H.playlistLoad({ name: 'Morning' })).ok, false);
  assert.equal((await env.H.playlistDelete({ name: 'Evening' })).ok, true);
  assert.equal((await env.H.playlists()).items.length, 0);
});

test('sleep timer: after N minutes it stops; "after this video" stops at its end', async () => {
  const env = await setup();
  await env.H.play({ id: env.V.S.queue[0].id });
  assert.equal((await env.H.option({ k: 'sleep', v: 'end' })).ok, true);
  assert.equal(env.V.state().sleep, 'end');
  env.screen.finish(); await settle(20);
  assert.equal(env.V.state().playing, false, 'stopped after the video');
  assert.equal(env.V.state().index, 1, 'the next one is ready');
  assert.equal(env.V.state().sleep, 0);
  await env.H.play({ id: env.V.S.queue[0].id });
  // 1 minute = 60 × 20 ms in the tests
  await env.H.option({ k: 'sleep', v: 1 });
  assert.ok(env.V.state().sleep > 0);
  await wait(1400);
  assert.equal(env.V.state().playing, false);
  assert.equal((await env.H.option({ k: 'sleep', v: 9999 })).ok, false);
});

test('between videos: seconds of black, then the next one (Play starts it at once)', async () => {
  const env = await setup();
  assert.equal((await env.H.option({ k: 'gap', v: 5 })).ok, true);
  assert.equal((await env.H.option({ k: 'gap', v: 7 })).ok, false);
  await env.H.play({ id: env.V.S.queue[0].id });
  env.screen.finish(); await settle(20);
  assert.deepEqual(env.V.current(), { black: true }, 'black between');
  assert.ok(env.V.state().gapLeft > 0);
  assert.equal(env.V.state().index, 1);
  await wait(200);                                   // 5 "seconds" = 100 ms
  assert.equal(env.V.current().file, env.files[1]);
  env.screen.finish(); await settle(20);
  assert.deepEqual(env.V.current(), { black: true });
  await env.H.pause({ on: false });                  // Play: the next one now
  assert.equal(env.V.current().file, env.files[2]);
});

test('a long video remembers where it was stopped and carries on there', async () => {
  const env = await setup();
  const id0 = env.V.S.queue[0].id;
  await env.H.play({ id: id0 });
  env.V.dur = 1800; env.V.pos = 600;                 // 30 minutes long, stopped at 10:00
  await env.H.cmd({ name: 'stop' }); await settle();
  assert.equal(env.app.cfg.get('vplaces')[env.files[0]], 600);
  await env.H.play({ id: id0 });
  assert.equal(env.V.current().start, 600, 'carries on from 10:00');
  // played to its end: from the start next time
  env.screen.finish(); await settle(20);
  assert.equal(env.app.cfg.get('vplaces')[env.files[0]], undefined);
  // switched off: nothing is remembered
  await env.H.option({ k: 'placeLong', v: false });
  await env.H.play({ id: id0 }); env.V.dur = 1800; env.V.pos = 300;
  await env.H.cmd({ name: 'stop' }); await settle();
  assert.equal(env.app.cfg.get('vplaces')[env.files[0]], undefined);
});

test('the Scheduler: videos at their time go after the playing one, then the interrupted video carries on', async () => {
  const env = await setup();
  const extra = makeFiles(path.join(env.root, 'videos'), ['news.mp4'])[0];
  let r = await env.H.scheduleSave({ item: { name: 'News', songs: [], times: ['10:00'] } });
  assert.equal(r.ok, false); assert.match(r.error, /video/);
  r = await env.H.scheduleSave({ item: { name: 'News', songs: [{ path: extra, name: 'news' }], times: ['10:00'], after: 'resume' } });
  assert.equal(r.ok, true);
  const id = r.id;
  assert.equal((await env.H.schedules()).items.length, 1);
  await env.H.play({ id: env.V.S.queue[1].id });
  env.V.pos = 42;
  r = await env.H.scheduleRunNow({ id });
  assert.equal(r.ok, true);
  assert.equal(env.V.current().file, extra, 'the scheduled video plays');
  assert.equal(env.V.state().sched.name, 'News');
  assert.deepEqual(names(env), ['b', 'a', 'news', 'c'], 'after the playing one');
  env.screen.finish(); await settle(20);
  assert.deepEqual(names(env), ['b', 'a', 'c'], 'it leaves the queue when it has played');
  assert.equal(env.V.current().file, env.files[1], 'back to the interrupted video');
  assert.equal(env.V.current().start, 42, 'from its place');
  assert.equal(env.V.state().sched, null);
  // saved queues never keep scheduled videos
  await env.H.scheduleRunNow({ id });
  env.V.save();
  assert.deepEqual(env.app.cfg.get('vq').queue.map(e => e.name), ['b', 'a', 'c']);
  // choosing another video ends the schedule
  await env.H.play({ id: env.V.S.queue.find(e => e.name === 'c').id });
  assert.deepEqual(names(env), ['b', 'a', 'c']);
  assert.equal(env.V.state().sched, null);
  // stop
  await env.H.scheduleRunNow({ id });
  assert.equal((await env.H.schedStop()).ok, true);
  assert.equal(env.V.state().sched, null);
  assert.equal((await env.H.scheduleDelete({ id })).ok, true);
});

test('the TV Scheduler is there on the video player too (one list with the audio page)', async () => {
  const env = await makeApp();
  const r = await env.H.tvSchedules();
  assert.equal(r.ok !== false, true);
  assert.ok(Array.isArray(r.items));
});

test('one video removed can be undone — it goes back to its place; only the last removal', async () => {
  const env = await setup();
  const id = (n) => env.V.S.queue.find(e => e.name === n).id;
  await env.H.remove({ ids: [id('a')] });
  assert.deepEqual(names(env), ['b', 'c']);
  assert.equal(env.V.state().undo, true);
  await env.H.remove({ ids: [id('c')] });
  assert.equal((await env.H.queueUndo()).ok, true);
  assert.deepEqual(names(env), ['b', 'c'], 'only the last one comes back');
  assert.equal(env.V.state().undo, false);
});
