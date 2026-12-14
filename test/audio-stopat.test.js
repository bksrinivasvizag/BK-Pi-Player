// Stop at a time (1.3.0, from the BK Audio Player): the music fades out and stops at a time of day — once or every day,
// several times can be set; 'end': silent at the time, 'start': the fade starts then. Kept in the settings; the pages see
// the next one (status.stopAt), the Timeline shows it, the Play log says so. The half-second tick is called by the tests
// with the time they choose.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle, wait } = require('./audio-helpers');

async function setup(names = ['a__600s.mp3', 'b__600s.mp3']) {
  const env = await makeApp();
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  names.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) env.P.durations.set(env.files[i], +m[1]); });
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  return env;
}
const pad = (n) => String(n).padStart(2, '0');
const hmOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// a time of day some minutes ahead, and the epoch ms of it (seconds 0)
const ahead = (min) => { const d = new Date(Date.now() + min * 60000); d.setSeconds(0, 0); return { hm: hmOf(d.getTime()), at: d.getTime() }; };

test('the list: add (once / every day), the same time again changes it, take one out, all off — kept in the settings', async () => {
  const env = await setup();
  const { P, H } = env;
  assert.deepEqual((await H.stopAtList()).list, []);
  assert.equal(P.state().stopAt, null);
  let r = await H.stopAtSave({ item: { time: '7:5' } });
  assert.equal(r.ok, false); assert.match(r.error, /HH:MM/);
  const t1 = ahead(90), t2 = ahead(150);
  r = await H.stopAtSave({ item: { time: t1.hm, kind: 'end', fade: 20 } });
  assert.equal(r.ok, true); assert.ok(r.id);
  assert.match(env.toasts.pop(), new RegExp(`^The music stops at ${t1.hm}`));
  const once = (await H.stopAtList()).list[0];
  assert.equal(once.daily, false); assert.equal(once.at, t1.at, 'a once-only time: the next time it comes');
  r = await H.stopAtSave({ item: { time: t2.hm, kind: 'start', fade: 999, daily: true } });
  assert.equal(env.toasts.pop(), `The music stops at ${t2.hm} every day`);
  const l = (await H.stopAtList()).list;
  assert.equal(l.length, 2);
  assert.equal(l.find(x => x.daily).fade, 300, 'the fade: 1 to 300 s');
  // the next one, for the pages
  const st = P.state().stopAt;
  assert.equal(st.time, t1.hm); assert.equal(st.at, t1.at); assert.equal(st.kind, 'end'); assert.equal(st.fade, 20);
  assert.equal(st.fadeAt, t1.at - 20000, "'end': the fade ends at the time");
  assert.equal(st.more, 1);
  // the same time and the same "once" again: that one is changed, not a second one
  await H.stopAtSave({ item: { time: t1.hm, kind: 'start', fade: 5 } });
  const l2 = (await H.stopAtList()).list;
  assert.equal(l2.length, 2);
  assert.equal(l2.find(x => !x.daily).kind, 'start');
  assert.equal(P.state().stopAt.fadeAt, t1.at, "'start': the fade starts at the time");
  // kept in the settings, and back after a restart (load)
  P.saveNow();
  const saved = env.app.cfg.get('stopAt');
  assert.equal(saved.length, 2);
  P.stopAt.load(saved);
  assert.equal(P.stopAt.list.length, 2);
  r = await H.stopAtDelete({ id: l2.find(x => x.daily).id });
  assert.equal(r.ok, true); assert.equal(env.toasts.pop(), `Stop at ${t2.hm}: taken out`);
  assert.equal((await H.stopAtDelete({ id: 'nope' })).ok, false);
  await H.stopAtClear();
  assert.equal(env.toasts.pop(), 'Stop at a time: off');
  assert.equal(P.state().stopAt, null);
  await env.app.stop();
});

test('its time comes while music plays: the music fades out and stops; a once-only time leaves the list; the Play log says so', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  assert.equal(P.playing, true);
  const t = ahead(60);
  await H.stopAtSave({ item: { time: t.hm, kind: 'end', fade: 10 } });
  assert.equal(P.stopAt.tick(t.at - 11000), null, 'not yet: its fade is 10 s before the time');
  env.toasts.length = 0;
  assert.equal(P.stopAt.tick(t.at - 300), 'fade', 'silent at the time: the fade takes the time that is left');
  assert.equal(P.fading, true);
  assert.ok(env.toasts.includes(`Stop at ${t.hm}: the music fades out and stops`));
  assert.ok(env.log.some(l => l.startsWith(`■ Stopped at ${t.hm} (Stop at a time)`)), env.log.join('\n'));
  assert.equal(P.stopAt.list.length, 0, 'once: done');
  await wait(700); await settle();
  assert.equal(P.playing, false, 'faded out and stopped');
  assert.equal(P.main.state.paused, true);
  await env.app.stop();
});

test('its time comes while the next song is opening: it fades out once it plays — or, when the fade would be over by then, it does not start', async () => {
  const env = await setup();
  const { P, H } = env;
  clearInterval(P.stopAtTimer);                     // (the tests call the tick themselves, with the time they choose)
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  const t = ahead(60);
  await H.stopAtSave({ item: { time: t.hm, kind: 'start', fade: 5 } });
  let p = P.playIndex(1);
  assert.equal(P.loading, true);
  assert.equal(P.stopAt.tick(t.at + 100), 'later', 'the song is opening: waited for');
  assert.equal(P.stopAt.list.length, 0, 'once: used');
  await p; await settle();
  assert.equal(P.playing, true);
  assert.equal(P.stopAt.tick(t.at + 400), 'fade', 'it plays: it fades out (over what is left of the fade)');
  assert.equal(P.fading, true);
  assert.ok(env.log.some(l => l.startsWith(`■ Stopped at ${t.hm} (Stop at a time) — the music fades out`)), env.log.join('\n'));
  // the fade would already be over: the song that is opening does not start
  const u = ahead(70);
  await H.stopAtSave({ item: { time: u.hm, kind: 'start', fade: 3 } });
  p = P.playIndex(0);
  env.log.length = 0;
  assert.equal(P.stopAt.tick(u.at + 3500), 'stopped');
  await p; await settle();
  assert.equal(P.playing, false);
  assert.equal(P.main.state.paused, true);
  assert.ok(env.log.some(l => l.includes('the next song did not start')), env.log.join('\n'));
  await env.app.stop();
});

test('every day: once a day (not again the same day); in a wait between songs the next song does not start; old once-only times go', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3']);
  const { P, H } = env;
  const t = ahead(30);
  await H.stopAtSave({ item: { time: t.hm, kind: 'start', fade: 3, daily: true } });
  const c = P.stopAt.list[0];
  assert.equal(P.stopAt.when(c, t.at - 5000), t.at);
  // nothing plays: nothing to stop, but the time is used
  assert.equal(P.stopAt.tick(t.at + 100), 'idle');
  const tomorrow = new Date(t.at); tomorrow.setDate(tomorrow.getDate() + 1);
  assert.equal(P.stopAt.when(c, t.at + 200), tomorrow.getTime(), 'the next one is tomorrow');
  assert.equal(P.stopAt.tick(t.at + 600), null, 'not twice the same day');
  assert.equal(P.stopAt.list.length, 1, 'every day: it stays');
  // in a wait between songs
  await H.timing({ ids: [P.entryId(P.S.queue[0])], wait: 60 });
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  env.main.advance(1e6); await settle();
  assert.ok(P.gapUntil > Date.now(), 'waiting');
  const u = ahead(45);
  await H.stopAtSave({ item: { time: u.hm, kind: 'start', fade: 3 } });
  env.log.length = 0;
  assert.equal(P.stopAt.tick(u.at + 50), 'gap');
  assert.equal(P.gapUntil, 0, 'the wait is over');
  assert.equal(P.playing, false, 'and the next song does not start');
  assert.ok(env.log.some(l => l.includes('the next song did not start')));
  // a once-only time that passed while the player was off: dropped
  await H.stopAtSave({ item: { time: u.hm, at: u.at } });
  assert.equal(P.stopAt.list.some(x => !x.daily), true);
  P.stopAt.tick(u.at + 3 * 60000);
  assert.equal(P.stopAt.list.some(x => !x.daily), false);
  await env.app.stop();
});

test('the Timeline: the music stops at the time (row stopAt), whichever comes first of it and the sleep timer', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  const t = ahead(5);
  await H.stopAtSave({ item: { time: t.hm, kind: 'end', fade: 10 } });
  let tl = await H.timeline({ hours: 1 });
  let row = tl.rows.find(x => x.kind === 'stopAt');
  assert.ok(row, tl.rows.map(x => x.kind).join(' '));
  assert.equal(row.at, t.at);
  assert.match(row.name, new RegExp(`set to stop at ${t.hm}`));
  assert.equal(tl.rows.some(x => x.kind === 'end' || (x.kind === 'song' && x.at > t.at)), false, 'nothing after it');
  // the sleep timer first: it is the one shown
  await H.set({ what: 'sleep', value: '1' });
  tl = await H.timeline({ hours: 1 });
  assert.equal(tl.rows.some(x => x.kind === 'stopAt'), false);
  await H.set({ what: 'sleep', value: '0' });
  assert.ok(tl.rows.some(x => x.kind === 'stop' && /sleep timer/.test(x.name)));
  await env.app.stop();
});
