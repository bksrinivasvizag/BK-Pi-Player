// The waits after a song (1.3.0, from the BK Audio Player): silence until a time of day (waitUntil), or until the next
// song's set time (waitNext — that song plays then, before the one made ready, and the queue goes on after it). Also: what
// is saved (the queue, .m3u8 playlists), the numbers the pages see, the Timeline, the Play log, and two entries set for the
// same moment. Time is moved on by the tests (the pretend engine); set times are a few minutes from now.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle } = require('./audio-helpers');
const { parseM3U, m3uText, m3uDecode } = require('../server/audio/playlists');

async function setup(names = ['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3'], opts) {
  const env = await makeApp(opts);
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), names);
  await env.H.add({ paths: env.files });
  names.forEach((n, i) => { const m = /__(\d+)s/.exec(n); if (m) env.P.durations.set(env.files[i], +m[1]); });
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  env.P.setFadeNow(1);
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const id = (env, i) => env.P.entryId(env.P.S.queue[i]);
async function play(env, i = 0) { await env.H.playAt({ id: id(env, i) }); await settle(); }
async function finish(env) { env.main.advance(1e6); await settle(); }
const pad = (n) => String(n).padStart(2, '0');
const hmIn = (ms) => { const d = new Date(Date.now() + ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

test('timing: waitUntil / waitNext are kinds of wait — one at a time, against the stop; a wrong time is refused', async () => {
  const env = await setup();
  const { P, H } = env, [a] = P.S.queue, ids = [id(env, 0)];
  const at = hmIn(3 * 3600000);
  let r = await H.timing({ ids, waitUntil: at });
  assert.equal(r.ok, true); assert.equal(a.waitUntil, at);
  assert.match(r.msg, new RegExp(`silence until ${at} after it`));
  r = await H.timing({ ids, waitNext: true });
  assert.equal(a.waitNext, true); assert.equal(a.waitUntil, undefined, 'one kind of wait at a time');
  assert.match(r.msg, /silence until the next song’s set time after it/);
  await H.timing({ ids, wait: 9 });
  assert.equal(a.waitAfter, 9); assert.equal(a.waitNext, undefined);
  await H.timing({ ids, waitUntil: at });
  assert.equal(a.waitAfter, undefined); assert.equal(a.waitUntil, at);
  await H.timing({ ids, stop: true });
  assert.equal(a.stopAfter, true); assert.equal(a.waitUntil, undefined, 'a stop replaces any wait');
  await H.timing({ ids, waitNext: true });
  assert.equal(a.waitNext, true); assert.equal(a.stopAfter, undefined, 'a wait replaces the stop');
  await H.timing({ ids, wait: 0 });
  assert.equal(a.waitNext, undefined, 'wait: 0 clears every kind');
  await H.timing({ ids, waitUntil: at });
  await H.timing({ ids, waitUntil: '' });
  assert.equal(a.waitUntil, undefined, "'' clears it");
  r = await H.timing({ ids, waitUntil: '25:00' });
  assert.equal(r.ok, false); assert.match(r.error, /time of day/);
  assert.equal(a.waitUntil, undefined);
  // the queue answer and the status show it
  await H.timing({ ids, waitUntil: at });
  const q = await H.queue();
  const row = q.items[0];
  assert.equal(q.hasAt, false);
  assert.equal(row.waitUntil, at);
  await H.timing({ ids, waitNext: true });
  const q2 = await H.queue();
  assert.equal(q2.items[0].waitNext, true);
  await env.app.stop();
});

test('hasAt: true while an entry of the queue has a set time within 12 hours', async () => {
  const env = await setup();
  const { P, H } = env;
  assert.equal(P.state().hasAt, false);
  await H.setAt({ ids: [id(env, 2)], time: hmIn(5 * 60000) });
  assert.equal(P.state().hasAt, true);
  await H.setAt({ ids: [id(env, 2)], time: '' });
  assert.equal(P.state().hasAt, false);
  await env.app.stop();
});

test('wait until a time of day: silence until then (status: kind until); a time that has passed: no wait', async () => {
  const env = await setup();
  const { P, H } = env;
  const at = hmIn(10 * 60000);
  await H.timing({ ids: [id(env, 0)], waitUntil: at });
  await play(env, 0);
  await finish(env);
  assert.equal(cur(P), 'b__30s', 'the next song is made ready');
  assert.equal(P.playing, false, '…and waits');
  const w = P.state().wait;
  assert.equal(w.kind, 'until'); assert.equal(w.hm, at);
  assert.ok(w.secs > 8 * 60 && w.secs <= 10 * 60 + 1, `about ten minutes (${w.secs})`);
  assert.ok(env.log.some(l => l.startsWith('⌛ Wait') && l.includes(`(until ${at})`)), env.log.join('\n'));
  // the Timeline shows the wait until the time, then the next song
  const tl = await H.timeline({ hours: 2 });
  const wr = tl.rows.find(x => x.kind === 'wait');
  assert.match(wr.name, new RegExp(`until ${at} after “a__30s”`));
  P.waitNow(); await settle();
  assert.equal(P.playing, true, 'Play now ends the wait');
  // a time that has passed (more than 12 hours ahead): no wait
  P.S.queue[1].waitUntil = hmIn(-5 * 60000);
  env.log.length = 0;
  await finish(env);
  assert.equal(cur(P), 'c__30s');
  assert.equal(P.playing, true, 'no wait: the next one plays at once');
  assert.ok(env.log.some(l => /^⌛ No wait after “b__30s”: \d\d:\d\d has passed$/.test(l)), env.log.join('\n'));
  await env.app.stop();
});

test('wait until the next song’s set time: that song plays then, before the one made ready; the queue goes on after it', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env, [, b, , d] = P.S.queue;
  await H.timing({ ids: [id(env, 0)], waitNext: true });
  await H.setAt({ ids: [id(env, 3)], time: hmIn(3 * 60000) });
  await play(env, 0);
  await finish(env);
  assert.equal(cur(P), 'b__30s', 'the next song is made ready');
  const w = P.state().wait;
  assert.equal(w.kind, 'next');
  assert.ok(Math.abs(P.gapUntil - d.playAt) < 1500, 'it waits until d’s set time');
  assert.ok(env.log.some(l => l.includes('(until the next song’s set time)')));
  // the Timeline: the wait, d at its time, then b (not dropped)
  const tl = await H.timeline({ hours: 2 });
  const kinds = tl.rows.map(x => `${x.kind}:${x.name}`);
  const iAt = kinds.findIndex(k => k === 'at:d__30s'), iB = kinds.findIndex(k => k === 'song:b__30s');
  assert.ok(iAt >= 0 && iB > iAt, kinds.join(' | '));
  // d's time comes (the set-time tick): the wait ends and d plays — b follows it
  d.playAt = Date.now() - 10;
  P.atCheck(); await settle();
  assert.equal(cur(P), 'd__30s');
  assert.equal(P.playing, true);
  assert.equal(d.playAt, undefined);
  assert.ok(env.log.some(l => l.startsWith('⏰ “d__30s” — its set time') && l.includes('(the song before it waited for it)')), env.log.join('\n'));
  assert.equal(P.S.queue[P.S.current + 1], b, 'the song made ready follows it');
  await finish(env);
  assert.equal(cur(P), 'b__30s');
  assert.equal(P.playing, true);
  await env.app.stop();
});

test('wait until the next set time: Play now plays that song at once (its set time is cancelled); none to come: no wait', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env, c = P.S.queue[2];
  await H.timing({ ids: [id(env, 0)], waitNext: true });
  await H.setAt({ ids: [id(env, 2)], time: hmIn(20 * 60000) });
  await play(env, 0);
  await finish(env);
  assert.equal(P.state().wait.kind, 'next');
  env.toasts.length = 0;
  H.waitNow(); await settle();
  assert.equal(cur(P), 'c__30s');
  assert.equal(c.playAt, undefined);
  assert.ok(env.toasts.some(t => /^“c__30s” plays now — its set time \(.+\) is cancelled$/.test(t)), env.toasts.join('\n'));
  // nothing with a set time any more: b's own waitNext does not wait
  await H.timing({ ids: [P.entryId(P.S.queue[P.S.queue.indexOf(c) + 1])], waitNext: true });
  env.log.length = 0;
  await finish(env);
  await finish(env);
  assert.ok(env.log.some(l => l === '⌛ No wait after “b__30s”: no song of the queue has a set time to come'), env.log.join('\n'));
  await env.app.stop();
});

test('a folder’s own waitUntil after its turn; the saved queue keeps wu / wn; a playlist line keeps them (00:00 too)', async () => {
  const env = await setup();
  const { P, H } = env, [a, b] = P.S.queue;
  await H.timing({ ids: [id(env, 0)], waitUntil: '07:30' });
  await H.timing({ ids: [id(env, 1)], waitNext: true });
  const saved = P.timingSave(P.S.queue);
  assert.deepEqual(saved.find(x => x.k === 0), { k: 0, p: a.path, wu: '07:30' });
  assert.deepEqual(saved.find(x => x.k === 1), { k: 1, p: b.path, wn: 1 });
  // back from a saved queue / a playlist (an .m3u8 gives numbers: 0730, 0000)
  assert.equal(P.takeTiming({ path: 'x' }, { wu: '07:30' }).waitUntil, '07:30');
  assert.equal(P.takeTiming({ path: 'x' }, { wu: 730 }).waitUntil, '07:30');
  assert.equal(P.takeTiming({ path: 'x' }, { wu: 0 }).waitUntil, '00:00');
  assert.equal(P.takeTiming({ path: 'x' }, { wn: 1 }).waitNext, true);
  const both = P.takeTiming({ path: 'x' }, { wait: 9, wu: '06:00' });
  assert.equal(both.waitAfter, undefined, 'one kind of wait'); assert.equal(both.waitUntil, '06:00');
  // the playlist line (the same as the BK Audio Player's)
  const text = m3uText('T', [{ path: '/m/a.mp3', ...P.plTiming(a) }, { path: '/m/b.mp3', ...P.plTiming(b) }, { path: '/m/c.mp3', wu: '00:00' }]);
  assert.match(text, /#BKTIMING:cut=0,wait=0,stop=0,pf=0,wu=0730\n\/m\/a\.mp3/);
  assert.match(text, /#BKTIMING:cut=0,wait=0,stop=0,pf=0,wn=1\n\/m\/b\.mp3/);
  const back = parseM3U(text, '/m');
  assert.equal(P.takeTiming({ path: 'a' }, back[0].timing).waitUntil, '07:30');
  assert.equal(P.takeTiming({ path: 'b' }, back[1].timing).waitNext, true);
  assert.equal(P.takeTiming({ path: 'c' }, back[2].timing).waitUntil, '00:00', 'wu=0000 is midnight');
  // moving an entry keeps its waits (swapEntry keys)
  assert.equal(P.waitKind(a), 'until'); assert.equal(P.waitKind(b), 'next'); assert.equal(P.waitKind({ waitAfter: 3 }), 'secs');
  await env.app.stop();
});

test('playlist files: UTF-8, or the Windows code page for a file saved by another program', () => {
  const utf = Buffer.from('#EXTM3U\n#EXTINF:-1,Café\n/m/Café.mp3\n', 'utf8');
  assert.equal(parseM3U(m3uDecode(utf), '/m')[0].title, 'Café');
  const cp = Buffer.from([...Buffer.from('#EXTM3U\n#EXTINF:-1,Caf'), 0xe9, ...Buffer.from('\n/m/Caf'), 0xe9, ...Buffer.from('.mp3\n')]);
  const e = parseM3U(m3uDecode(cp), '/m')[0];
  assert.equal(e.title, 'Café'); assert.equal(e.path, '/m/Café.mp3');
});

test('two entries set for the same moment: both play, one after the other (not each cutting the other off)', async () => {
  const env = await setup(['a__30s.mp3', 'b__30s.mp3', 'c__30s.mp3', 'd__30s.mp3']);
  const { P, H } = env, [, , c, d] = P.S.queue;
  await play(env, 0);
  const t = hmIn(5 * 60000);
  await H.setAt({ ids: [id(env, 2), id(env, 3)], time: t });
  c.playAt = d.playAt = Date.now() - 50;
  env.toasts.length = 0;
  P.atCheck();
  await new Promise(r => setTimeout(r, 1300)); await settle();
  assert.equal(c.playAt, undefined); assert.equal(d.playAt, undefined);
  assert.equal(cur(P), 'c__30s');
  assert.equal(P.S.queue[P.S.current + 1], d, 'the other follows it');
  assert.ok(env.toasts.some(x => /“c__30s” plays now \(its set time\) — then “d__30s”$/.test(x)), env.toasts.join('\n'));
  await finish(env);
  assert.equal(cur(P), 'd__30s');
  await env.app.stop();
});
