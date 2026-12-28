// The BK Audio Player's newer scheduler and queue options, on the Pi (server side), with the pretend sound engines:
//   1. Scheduler › “Starts at” / “Ends at” for each time of a schedule (finish: the times that are END times)
//   2. Scheduler › “When its time comes”: after the playing song (soft)
//   3. Queue › “End at a specific time…” (endAt)
//   4. Settings › “When the queue ends, play on from a default folder” (fillFolder), with the desktop's seven later rules
//   5. The desktop's bug list (BUG-REPORT.md, numbers 1–27): the ones the Pi shared (fixed here), and proof for some it did not
// The scheduler's clock is the tests' own (26 Nov 2026); what the player waits for takes real time (a second or two).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, wait, tmpDir } = require('./audio-helpers');
const { buildTimeline, timelineJson } = require('../server/audio/timeline');

let clock = new Date(2026, 10, 26, 6, 30, 0);          // Thu 26 Nov 2026, 06:30
const setClock = (h, m, s = 0, day = 26) => { clock = new Date(2026, 10, day, h, m, s); };
const pad = (n) => String(n).padStart(2, '0');
const hmOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hmsOf = (d) => `${hmOf(d)}:${pad(d.getSeconds())}`;

// the music a, b, c (300 s each) in the queue; p1 (300 s), p2 (120 s) and tc1 (60 s) for the schedules — their lengths
// known to the player (the tests' ffprobe reads nothing: len says what a file's length is)
async function setup(opts = {}) {
  setClock(6, 30, 0);
  const env = await makeApp({ schedNow: () => clock, ...opts });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3', 'p1__300s.mp3', 'p2__120s.mp3', 'tc1__60s.mp3', 'odd__50s.mp3']);
  const [a, b, c, p1, p2, tc1, odd] = env.files;
  Object.assign(env, { a, b, c, p1, p2, tc1, odd, sc: env.app.scheduler });
  env.len = (file, secs) => env.P.durations.set(file, secs);
  env.len(a, 300); env.len(b, 300); env.len(c, 300); env.len(p1, 300); env.len(p2, 120); env.len(tc1, 60);
  await env.H.add({ paths: [a, b, c] });
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;
const names = (P) => P.S.queue.map(t => t.name + (t.sched ? '*' : ''));
async function playA(env, at = 20) { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(); env.main.advance(at); }
const logLines = async (env) => (await env.app.merged.audio.ctx.logs.sched.recent()).join('\n');
// a schedule of p1 + p2 (7 minutes) that ENDS at 07:00
const morning = (env, x = {}) => env.H.scheduleSave({ item: { name: 'Morning', songs: [{ path: env.p1 }, { path: env.p2 }], times: ['07:00'], finish: ['07:00'], repeat: 'daily', ...x } });
// what the scheduler asks of the player (instead of playing it)
const calls = (env) => { const list = []; env.P.schedulePlay = async (it, label, o) => { list.push({ it, label, ...o }); return { ok: true }; }; return list; };

// ---------------------------------------------------------------------------------------------------------------------
// 1. “Starts at” / “Ends at”
// ---------------------------------------------------------------------------------------------------------------------
test('ends at: saved as the list of its times that are end times; “Starts at” stays the default; such a time has no “until”', async () => {
  const env = await setup();
  const { sc } = env;
  // nothing said: every time is a start, and nothing new is saved with the schedule
  let r = sc.upsert({ name: 'Plain', songs: [{ path: env.tc1 }], times: ['08:00'], repeat: 'daily' });
  assert.equal(r.ok, true, 'a schedule without “Ends at” is answered at once, as before (not a promise)');
  assert.equal('finish' in sc.items()[0], false);
  assert.equal(sc.list().items[0].summary, '08:00 — every day');
  // only its own times count, each once, in order; an “until” of an end time is dropped, the others stay
  const c = sc.check({ name: 'X', songs: [{ path: env.p1 }], times: ['12:00', '07:00', '18:00'], finish: ['18:00', '07:00', '09:99', '07:00', '11:11'],
    ends: { '07:00': '07:30', '12:00': '12:30' }, repeat: 'daily' });
  assert.deepEqual(c.item.finish, ['07:00', '18:00']);
  assert.deepEqual(c.item.ends, { '12:00': '12:30' });
  // a YouTube live has no length
  const live = sc.check({ name: 'Live', songs: [{ path: 'https://www.youtube.com/@SomeChannel/live' }], times: ['07:00'], finish: ['07:00'], repeat: 'daily' });
  assert.equal(live.error, 'A YouTube live has no length, so it can’t use “Ends at” — use “Starts at” with “until”');
  await env.app.stop();
});

test('ends at: the lengths are added up and the songs start that much earlier — in the save answer, the list and Coming up', async () => {
  const env = await setup();
  const { P, sc } = env;
  const r = await morning(env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.msg, 'Saved “Morning” — next: today 06:53:00, to end at 07:00');
  assert.deepEqual(env.toasts.filter(t => /^Saved/.test(t)), [r.msg], 'said once');
  assert.deepEqual(sc.items()[0].finish, ['07:00']);
  // the list
  const it = sc.list().items[0];
  assert.equal(it.summary, 'ends 07:00 — every day');
  assert.equal(it.runSecs, 420);
  assert.deepEqual(it.starts, { '07:00': '06:53:00' });
  assert.deepEqual(it.next, { date: '2026-11-26', time: '06:53', today: true, finish: true, ends: '07:00', start: '06:53:00' });
  assert.equal(hmsOf(sc.nextRun(sc.items()[0])), '06:53:00', 'its next run is when its songs start');
  // Coming up: the chosen time, when it starts, the fade-out of the music before it
  const soon = sc.upcoming();
  assert.equal(soon.length, 1);
  const s = soon[0];
  assert.equal(s.time, '07:00'); assert.equal(s.finish, true); assert.equal(s.start, '06:53:00'); assert.equal(s.secs, 420);
  assert.equal(s.at, new Date(2026, 10, 26, 6, 53, 0).getTime());
  assert.equal(s.mins, 23); assert.equal('until' in s, false);
  assert.equal(s.key, `${r.id} 2026-11-26 07:00`, 'Skip and “already played” go by the chosen time');
  assert.equal(s.pre, P.fadeNow(), 'on the player’s card the music’s fade-out ends as its songs start');
  assert.deepEqual(s.list.map(x => x.secs), [300, 120]);
  // saved again (the lengths are known now): answered at once
  const again = env.H.scheduleSave({ item: { ...sc.items()[0], name: 'Morning 2' } });
  assert.equal(typeof again.then, 'undefined');
  assert.equal(again.msg, 'Saved “Morning 2” — next: today 06:53:00, to end at 07:00');
  // a time that starts and one that ends, in one schedule
  await env.H.scheduleSave({ item: { ...sc.items()[0], times: ['07:00', '12:00'], ends: { '12:00': '12:30' } } });
  assert.equal(sc.list().items[0].summary, 'ends 07:00 · 12:00–12:30 — every day');
  await env.app.stop();
});

test('ends at: refused when a song’s length can’t be read, or the songs are longer than 12 hours', async () => {
  const env = await setup();
  const { sc } = env;
  let r = await morning(env, { songs: [{ path: env.p1 }, { path: env.odd }, { path: path.join(env.app.musicDir, 'S', 'gone.mp3') }] });
  assert.equal(r.ok, false);
  assert.equal(r.error, '“Ends at” needs every song’s length — it can’t be read for “odd__50s” and 1 more');
  assert.equal(sc.items().length, 0, 'nothing was saved');
  env.len(env.odd, 13 * 3600);
  r = await morning(env, { songs: [{ path: env.odd }] });
  assert.equal(r.error, '“Ends at”: the songs together are longer than 12 hours');
  // the same songs as a start: saved as always
  r = await morning(env, { songs: [{ path: env.odd }], finish: [] });
  assert.equal(r.ok, true);
  await env.app.stop();
});

test('ends at: the editor’s preview — how long the songs play and when they would start', async () => {
  const env = await setup();
  const { H } = env;
  let r = await H.schedulePreview({ item: { songs: [{ path: env.p1 }, { path: env.p2, name: 'Second' }], times: ['07:00', '00:02'], finish: ['07:00', '00:02', 'x'] } });
  assert.deepEqual(r, { ok: true, secs: 420, unknown: [], starts: { '07:00': '06:53:00', '00:02': '23:55:00' },
    songs: [{ path: env.p1, name: 'p1__300s', secs: 300 }, { path: env.p2, name: 'Second', secs: 120 }] });
  r = await H.schedulePreview({ item: { songs: [{ path: env.p1 }, { path: env.odd }], finish: ['07:00'] } });
  assert.deepEqual(r.unknown, ['odd__50s']); assert.equal(r.secs, 300);
  r = await H.schedulePreview({ item: { songs: [{ path: 'https://www.youtube.com/@SomeChannel/live' }], finish: ['07:00'] } });
  assert.equal(r.ok, false); assert.match(r.error, /YouTube live has no length/);
  assert.equal(env.sc.items().length, 0, 'it saves nothing');
  await env.app.stop();
});

test('ends at: the scheduler calls it early, with the second its songs start at — once, and marked by the chosen time', async () => {
  const env = await setup();
  const { P, sc } = env;
  await morning(env);
  const asked = calls(env), F = P.fadeNow();
  setClock(6, 52, 30); sc.fireDue(); assert.equal(asked.length, 0, '30 s before its start: not yet');
  setClock(6, 52, 55); const before = Date.now(); sc.fireDue();
  assert.equal(asked.length, 1, 'a few seconds before its start: now');
  assert.equal(asked[0].label, '07:00'); assert.equal(asked[0].finish, true); assert.equal(asked[0].starts, '06:53:00');
  assert.equal(asked[0].pre, F, 'the music fades out for the usual fade length, ending at the start');
  assert.ok(Math.abs(asked[0].startAt - (before + 5000)) < 300, 'its songs start at 06:53:00 itself');
  assert.deepEqual(sc.items()[0].fired, ['2026-11-26 07:00']);
  setClock(6, 53, 1); sc.fireDue(); setClock(7, 0, 0); sc.fireDue(); setClock(7, 1, 0); sc.fireDue();
  assert.equal(asked.length, 1, 'once: not again at the chosen time');
  assert.match(await logLines(env), /▶ {2}“Morning” to end at 07:00 \(starts 06:53:00\) — 2 songs/);
  assert.equal(sc.upcoming().length, 0, 'played: gone from Coming up');
  assert.equal(hmsOf(sc.nextRun(sc.items()[0])), '06:53:00');
  assert.equal(sc.nextRun(sc.items()[0]).getDate(), 27, 'its next run is tomorrow’s');
  await env.app.stop();
});

test('ends at: the playing speed and Skip silence are counted in on the player’s card — on another card the plain lengths', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await morning(env);
  await morning(env, { name: 'Elsewhere', card: 'mock/headphones' });
  const start = (name) => sc.upcoming().find(x => x.name === name).start;
  assert.equal(start('Morning'), '06:53:00'); assert.equal(start('Elsewhere'), '06:53:00');
  // at 1.25× the 7 minutes take 5:36
  await H.set({ what: 'speed', value: 1.25 });
  assert.equal(start('Morning'), '06:54:24');
  assert.equal(start('Elsewhere'), '06:53:00', 'another sound card plays at its own, plain speed');
  assert.equal(sc.list().items.find(x => x.name === 'Morning').runSecs, 336);
  await H.set({ what: 'speed', value: 1 });
  // Skip silence: 3 s at each song's start and 5 s at its end are skipped (as the player plays them: from 2.88 s, to 0.3 s into the end)
  env.P.silence = { get: async () => ({ a: 3, b: 5 }) };
  await H.set({ what: 'trimSilence', value: true });
  assert.equal(sc.lengthsWaiting(), true, 'the silence of its songs is read now');
  await sc.measureLengths();
  assert.equal(start('Morning'), '06:53:15');          // 420 − 2 × (2.88 + 4.7) = 404.84 s
  assert.equal(start('Elsewhere'), '06:53:00');
  await H.set({ what: 'trimSilence', value: false });
  assert.equal(start('Morning'), '06:53:00');
  // the fade-out before it: only where there is music to fade — the player's card
  assert.equal(sc.upcoming().find(x => x.name === 'Morning').pre, P.fadeNow());
  assert.equal('pre' in sc.upcoming().find(x => x.name === 'Elsewhere'), false);
  const asked = calls(env);
  setClock(6, 52, 55); sc.fireDue();
  assert.equal(asked.find(x => x.it.name === 'Elsewhere').pre, 0);
  assert.equal(asked.find(x => x.it.name === 'Morning').pre, P.fadeNow());
  await env.app.stop();
});

test('ends at: the lengths are measured ahead and kept; a file replaced under its name is measured again', async () => {
  const env = await setup();
  const { sc } = env;
  let n = 0;
  const lens = { [env.p1]: 300, [env.p2]: 120 };
  sc.measure = async (f) => { n++; return lens[f] || 0; };
  await morning(env);
  assert.equal(n, 2, 'each song was read when the schedule was saved');
  const kept = env.app.cfg.get('schedLengths');
  assert.equal(kept[env.p1].d, 300); assert.equal(kept[env.p1].s, 1); assert.ok(kept[env.p1].m > 0);
  await sc.measureLengths(); await sc.measureLengths();
  assert.equal(n, 2, 'the same files are not read again');
  assert.equal(sc.upcoming()[0].start, '06:53:00');
  // p2 is replaced by a longer recording, under the same name
  fs.writeFileSync(env.p2, 'a longer one'); lens[env.p2] = 180;
  await sc.measureLengths();
  assert.equal(n, 3, 'only the replaced file was read again');
  assert.equal(env.app.cfg.get('schedLengths')[env.p2].d, 180);
  assert.equal(sc.upcoming()[0].start, '06:52:00', 'the start moved with it');
  // its drive is away: the length last seen stays
  fs.unlinkSync(env.p2);
  await sc.measureLengths();
  assert.equal(env.app.cfg.get('schedLengths')[env.p2].d, 180);
  // a new song in the schedule: measured with the next tick; until then that time is "pending" and is not started
  fs.writeFileSync(env.p2, 'a longer one');
  const list = sc.items().map(x => ({ ...x, songs: [...x.songs, { path: env.tc1, name: 'tc1' }] }));
  env.app.cfg.set({ schedules: list });
  assert.equal(sc.lengthsWaiting(), true);
  assert.equal(sc.upcoming()[0].pending, true);
  const asked = calls(env);
  setClock(6, 51, 58); sc.fireDue();
  assert.equal(asked.length, 0, 'not started on a guess');
  lens[env.tc1] = 60;
  await sc.measureLengths();
  assert.equal(sc.upcoming()[0].start, '06:51:00'); assert.equal('pending' in sc.upcoming()[0], false);
  // lengths no “ends at” schedule needs are forgotten
  await env.H.scheduleSave({ item: { ...sc.items()[0], songs: [{ path: env.p1 }] } });
  await sc.measureLengths();
  assert.deepEqual(Object.keys(env.app.cfg.get('schedLengths')), [env.p1]);
  await env.app.stop();
});

test('ends at: a song skipped in Coming up makes the rest start later; just after midnight its songs start the day before', async () => {
  const env = await setup();
  const { sc } = env;
  const r = await morning(env);
  const key = sc.upcoming()[0].key;
  assert.equal(sc.skipSong(r.id, sc.upcoming()[0].date, '07:00', env.p2, true).ok, true);
  let s = sc.upcoming()[0];
  assert.equal(s.start, '06:55:00', 'only the 5-minute song is left');
  assert.equal(s.key, key);
  const asked = calls(env);
  setClock(6, 53, 0); sc.fireDue(); assert.equal(asked.length, 0, 'not at the start of the whole list');
  setClock(6, 54, 56); sc.fireDue();
  assert.equal(asked.length, 1); assert.equal(asked[0].starts, '06:55:00');
  assert.deepEqual(asked[0].it.songs.map(x => path.basename(x.path)), ['p1__300s.mp3']);
  // 00:02 on the 27th: its 7 minutes start at 23:55 on the 26th
  await env.H.scheduleSave({ item: { ...sc.items()[0], id: r.id, times: ['00:02'], finish: ['00:02'] } });
  setClock(23, 30, 0);
  s = sc.upcoming()[0];
  assert.equal(s.start, '23:55:00'); assert.equal(s.date, '2026-11-27'); assert.equal(s.time, '00:02');
  assert.equal(s.at, new Date(2026, 10, 26, 23, 55, 0).getTime());
  asked.length = 0;
  setClock(23, 54, 56); sc.fireDue();
  assert.equal(asked.length, 1, 'called before midnight');
  assert.ok(sc.items()[0].fired.includes('2026-11-27 00:02'));
  setClock(0, 2, 0, 27); sc.fireDue();
  assert.equal(asked.length, 1, 'not again at the time itself');
  await env.app.stop();
});

test('ends at: music playing — it fades out just before, the songs start at the worked-out second, and the row says “to end at”', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await playA(env, 20);
  await H.scheduleSave({ item: { name: 'Murli', songs: [{ path: env.tc1 }], times: ['07:00'], finish: ['07:00'], repeat: 'daily' } });
  assert.equal(sc.upcoming()[0].start, '06:59:00');
  setClock(6, 58, 59);                      // (one second before its start: the fade takes that second)
  const startAt = Date.now() + 1000;
  sc.fireDue(); await settle(); await settle();
  for (let i = 0; i < 40 && !P.fading; i++) await wait(10);
  assert.equal(cur(P), 'a__300s', 'still the music, fading');
  assert.ok(env.toasts.some(t => /^Scheduled to end at 07:00: “Murli” — the music fades out for 1 s$/.test(t)), env.toasts.join('\n'));
  const row = (await H.queue()).items.find(x => x.sched);
  assert.deepEqual(row.sched, { name: 'Murli', time: '07:00', pre: P.fadeNow(), finish: true });
  let began = 0;
  for (let i = 0; i < 200 && !began; i++) { if (cur(P) === 'tc1__60s' && P.playing) began = Date.now(); else await wait(10); }
  assert.ok(began, 'its song plays');
  assert.ok(Math.abs(began - startAt) < 500, `it started at its second (${began - startAt} ms off)`);
  // the Timeline while it plays
  const tl = await H.timeline({});
  assert.equal(tl.rows.find(x => x.kind === 'schedSong').sub, 'scheduled to end at 07:00 · Murli');
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'a__300s', 'then back to the music');
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  assert.match(await logLines(env), /▶ {2}“Murli” to end at 07:00 \(starts 06:59:00\) — 1 song/);
  await env.app.stop();
});

test('ends at: nothing playing — the songs still start at their second; on another card too', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await H.scheduleSave({ item: { name: 'Murli', songs: [{ path: env.tc1 }], times: ['07:00'], finish: ['07:00'], repeat: 'daily' } });
  setClock(6, 58, 59);
  const startAt = Date.now() + 1000;
  sc.fireDue(); await settle(); await wait(300);
  assert.equal(P.playing, false, 'not before its second');
  let began = 0;
  for (let i = 0; i < 200 && !began; i++) { if (cur(P) === 'tc1__60s' && P.playing) began = Date.now(); else await wait(10); }
  assert.ok(began && Math.abs(began - startAt) < 500, `it started at its second (${began - startAt} ms off)`);
  env.main.advance(61); await settle(10);
  // another sound card, the next day
  await H.scheduleSave({ item: { ...sc.items()[0], card: 'mock/headphones' } });
  setClock(6, 58, 59, 27);
  sc.fireDue(); await settle(); await wait(300);
  assert.equal(P.schedAlong, null, 'not before its second');
  for (let i = 0; i < 200 && !P.schedAlong; i++) await wait(10);
  assert.ok(P.schedAlong, 'it plays there');
  await env.app.stop();
});

test('ends at: the Timeline shows when it starts and ends, and where the music fades out', async () => {
  const env = await setup({ schedNow: () => new Date() });
  const { P, H, sc } = env;
  await playA(env, 20);
  const end = new Date(Date.now() + 20 * 60000); end.setSeconds(0, 0);
  const t = hmOf(end), start = new Date(end.getTime() - 420000);
  await morning(env, { times: [t], finish: [t] });
  const data = buildTimeline(P, { hours: 2, sched: sc.upcoming(2 * 3600000) });
  const rows = timelineJson(P, data).rows, row = rows.find(x => x.kind === 'sched');
  assert.ok(row, JSON.stringify(rows.map(x => x.kind)));
  assert.equal(row.at, start.getTime()); assert.equal(row.end, end.getTime(), 'it ends at the chosen time');
  assert.equal(row.finish, true); assert.equal(row.ends, t);
  assert.ok(row.sub.includes(` · ends ${t} · starts ${hmsOf(start)}`), row.sub);
  const cut = rows.find(x => x.cutAt === start.getTime());
  assert.ok(cut, 'the song playing then is cut at its start');
  assert.equal(cut.pre, P.fadeNow());
  assert.match(cut.text, /^fades out from .* — “Morning” starts at /);
  // the page's own request gives the same
  const tl = await H.timeline({});
  assert.equal(tl.rows.find(x => x.kind === 'sched').ends, t);
  // on another card: its own row, alongside
  await morning(env, { name: 'Elsewhere', card: 'mock/headphones', times: [t], finish: [t] });
  const side = timelineJson(P, buildTimeline(P, { hours: 2, sched: sc.upcoming(2 * 3600000) })).rows.find(x => x.kind === 'side');
  assert.equal(side.at, start.getTime()); assert.equal(side.end, end.getTime()); assert.equal(side.finish, true);
  assert.ok(side.sub.includes(` · ends ${t} · starts ${hmsOf(start)} — on `), side.sub);
  await env.app.stop();
});

test('ends at: the overlap warning counts the songs back from the end time', async () => {
  const env = await setup();
  const { H, sc } = env;
  await H.scheduleSave({ item: { name: 'Bell', songs: [{ path: env.tc1 }], times: ['06:55'], repeat: 'daily' } });
  await H.scheduleSave({ item: { name: 'Later', songs: [{ path: env.tc1 }], times: ['07:00'], repeat: 'daily' } });
  await H.set({ what: 'schedOverlapWarn', value: true });
  await H.schedulePreview({ item: { songs: [{ path: env.p1 }, { path: env.p2 }], finish: ['07:00'] } });      // (as the editor does when “Ends at” is chosen)
  const r = await morning(env);
  assert.equal(r.ok, false); assert.equal(r.confirm, true);
  assert.equal(r.overlap.length, 1, 'it runs into the bell at 06:55 — not into what starts at 07:00, when it has ended');
  const o = r.overlap[0];
  assert.equal(o.text, '06:53–07:00 runs into “Bell” (06:55–06:56)');
  assert.equal(o.time, '07:00'); assert.equal(o.finish, true); assert.equal(o.start, '06:53'); assert.equal(o.end, '07:00');
  // saved anyway; then the other way round: a new start that runs into the end-time schedule
  assert.equal((await morning(env, { force: undefined, name: 'Morning' }) || {}).confirm, true);
  const saved = await H.scheduleSave({ item: { name: 'Morning', songs: [{ path: env.p1 }, { path: env.p2 }], times: ['07:00'], finish: ['07:00'], repeat: 'daily' }, force: true });
  assert.equal(saved.ok, true);
  const ov = sc.overlaps(sc.check({ name: 'Gong', songs: [{ path: env.tc1 }], times: ['06:54'], repeat: 'daily' }).item).filter(x => x.name === 'Morning');
  assert.equal(ov.length, 1);
  assert.equal(ov[0].otherFinish, true); assert.equal(ov[0].otherStart, '06:53');
  assert.equal(ov[0].text, '06:54–06:55 runs into “Morning” (06:53–07:00)');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. “When its time comes”: wait for the playing song to end (soft: -1, or the minutes to wait at most)
// ---------------------------------------------------------------------------------------------------------------------
const murli = (env, x = {}) => env.H.scheduleSave({ item: { name: 'Murli', songs: [{ path: env.tc1 }], times: ['19:00'], repeat: 'daily', soft: -1, ...x } });
// its time comes: the scheduler calls the player (finding its songs takes a moment)
async function due(env, h = 19, m = 0, s = 0, day = 26) {
  setClock(h, m, s, day); env.sc.fireDue();
  for (let i = 0; i < 60 && !env.P.softList.length && !env.P.schedRun && !env.P.schedAlong; i++) await wait(10);
  await settle();
}
const waitFor = async (f, ms = 2000) => { for (let i = 0; i < ms / 10 && !f(); i++) await wait(10); return !!f(); };
const position = (env) => Math.round(env.main.state.position);

test('soft: saved as -1 or the minutes; it replaces “fade out before”; Coming up shows it only where it is used', async () => {
  const env = await setup();
  const { sc } = env;
  await murli(env, { fadeBefore: 20 });
  assert.equal(sc.items()[0].soft, -1);
  assert.equal('fadeBefore' in sc.items()[0], false, 'with a wait there is no fade-out before the time');
  for (const v of [5, 10, 15, 30, 60]) { await murli(env, { id: sc.items()[0].id, soft: v }); assert.equal(sc.items()[0].soft, v); }
  for (const v of [0, 7, 'x', -2, undefined]) {
    await murli(env, { id: sc.items()[0].id, soft: v, fadeBefore: 20 });
    assert.equal('soft' in sc.items()[0], false, `${v}: it starts at the time`);
    assert.equal(sc.items()[0].fadeBefore, 20);
  }
  await murli(env, { id: sc.items()[0].id, soft: 10 });
  assert.equal(sc.list().items[0].soft, 10);
  setClock(18, 30, 0);
  let s = sc.upcoming()[0];
  assert.equal(s.soft, 10); assert.equal('pre' in s, false);
  // a time that is an end: to the second, never a wait; another sound card: alongside the music anyway
  env.len(env.tc1, 60);
  await env.H.scheduleSave({ item: { ...sc.items()[0], finish: ['19:00'] } });
  s = sc.upcoming()[0];
  assert.equal(s.finish, true); assert.equal('soft' in s, false);
  await env.H.scheduleSave({ item: { ...sc.items()[0], finish: [], card: 'mock/headphones' } });
  assert.equal('soft' in sc.upcoming()[0], false);
  assert.equal(sc.items()[0].soft, 10, 'the choice itself stays saved');
  await env.app.stop();
});

test('soft: the playing song plays to its end, then the scheduled songs, then the queue goes on with the next song', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  await murli(env);
  await due(env);
  assert.equal(cur(P), 'a__300s'); assert.equal(P.playing, true); assert.equal(P.fading, false, 'the music is not faded out');
  assert.equal(P.schedRun, null);
  assert.ok(env.toasts.includes('Scheduled 19:00: “Murli” plays after this song'), env.toasts.join('\n'));
  const st = P.state().softWait;
  assert.equal(st.length, 1);
  assert.deepEqual({ ...st[0], since: 0 }, { id: env.sc.items()[0].id, name: 'Murli', time: '19:00', since: 0, until: 0, song: 'a__300s' });
  env.main.advance(200); await wait(600);                // (it looks every half second: still the song)
  assert.equal(cur(P), 'a__300s'); assert.equal(P.softList.length, 1);
  env.main.advance(81); await settle(10);                 // the song ends
  assert.equal(cur(P), 'tc1__60s', 'its song plays now');
  assert.deepEqual(names(P), ['a__300s', 'tc1__60s*', 'b__300s', 'c__300s']);
  assert.deepEqual(P.state().softWait, []);
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'b__300s', 'the queue goes on: the next song, from its start');
  assert.equal(position(env), 0); assert.equal(P.playing, true);
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  const log = await logLines(env);
  assert.match(log, /· {2}“Murli” at 19:00: waits for the playing song to end: “a__300s”/);
  assert.match(log, /■ {2}“Murli” at 19:00 finished — 1 played/);
  await env.app.stop();
});

test('soft: Next starts it at once (no fade), and the song Next would have played plays after it; so does choosing another song', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  await murli(env);
  await due(env);
  assert.equal(P.softList.length, 1);
  P.next(false); await settle(10);                         // (the Next button)
  assert.equal(cur(P), 'tc1__60s'); assert.equal(P.playing, true);
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'b__300s'); assert.equal(P.playing, true);
  // the next day: another song is chosen while it waits
  env.main.advance(10);
  await due(env, 19, 0, 0, 27);
  assert.equal(P.softList.length, 1);
  await H.playAt({ id: P.entryId(P.S.queue[2]) }); await settle(10);
  assert.equal(cur(P), 'tc1__60s', 'the scheduled song first');
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'c__300s', 'then the song that was chosen');
  // the same song started again by hand: it still waits for it
  env.main.advance(10);
  await due(env, 19, 0, 0, 28);
  await H.playAt({ id: P.entryId(P.S.queue[2]) }); await settle(10);
  assert.equal(cur(P), 'c__300s'); assert.equal(P.softList.length, 1);
  await env.app.stop();
});

test('soft: at most so many minutes — then it cuts in as at its time, and the song comes back where it was', async () => {
  const env = await setup();
  const { P } = env;
  await playA(env, 20);
  await murli(env, { soft: 5 });
  const before = Date.now();
  await due(env);
  const h = P.softList[0];
  assert.ok(h && Math.abs(h.until - (before + 5 * 60000)) < 2000, 'it cuts in 5 minutes later at the latest');
  assert.equal(P.state().softWait[0].until, h.until);
  env.main.advance(30);
  h.until = Date.now() - 1;                              // (the 5 minutes have passed)
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), 'it cut in');
  assert.deepEqual(names(P), ['a__300s', 'tc1__60s*', 'b__300s', 'c__300s']);
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'a__300s', 'back to the interrupted song');
  assert.equal(position(env), 50);
  assert.match(await logLines(env), /· {2}“Murli” at 19:00: has waited 5 minutes: it cuts in now/);
  await env.app.stop();
});

test('soft: nothing playing — it starts at its time; a live stream is not waited for; paused while it waits — it starts, the music stays paused', async () => {
  const env = await setup();
  const { P, H } = env;
  await murli(env);
  await due(env);
  assert.equal(P.softList.length, 0);
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), 'nothing was playing: its song plays');
  env.main.advance(61); await settle(10);
  assert.equal(P.playing, false, 'and the music stays stopped');
  // a live stream never ends: the schedule cuts in
  await playA(env, 20);
  P.S.queue[P.S.current].live = true;
  await due(env, 19, 0, 0, 27);
  assert.equal(P.softList.length, 0);
  assert.ok(P.schedRun, 'it cut in');
  assert.ok(!env.toasts.includes('Scheduled 19:00: “Murli” plays after this song'));
  delete P.S.queue.find(t => t.name === 'a__300s').live;
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing));
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'a__300s');
  // it waits, then the music is paused: nothing to wait for
  env.main.advance(5);
  await due(env, 19, 0, 0, 28);
  assert.equal(P.softList.length, 1);
  P.pause(); await settle();
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), 'it started (within half a second)');
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'a__300s'); assert.equal(P.playing, false, 'the music was paused: it stays so');
  await env.app.stop();
});

test('soft: “Stop after each song” still stops the music; Loop one plays the song again after the scheduled songs', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'stopEach', value: true });
  await playA(env, 20);
  await murli(env);
  await due(env);
  env.main.advance(281); await settle(10);                // the song ends: the next one is made ready, not started
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), 'the scheduled song plays');
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'b__300s'); assert.equal(P.playing, false, 'the music stays stopped, the next song ready');
  await H.set({ what: 'stopEach', value: false });
  // Loop one
  await H.set({ what: 'loop', value: 'one' });
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle(); env.main.advance(20);
  assert.equal(env.main.want.loop, true);
  await due(env, 19, 0, 0, 27);
  assert.equal(P.softList.length, 1);
  assert.equal(env.main.want.loop, false, 'the song is not looped while a schedule waits for its end');
  env.main.advance(281); await settle(10);
  assert.equal(cur(P), 'tc1__60s');
  assert.deepEqual(names(P), ['tc1__60s*', 'a__300s', 'b__300s', 'c__300s']);
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'a__300s', 'the same song again'); assert.equal(position(env), 0); assert.equal(P.playing, true);
  assert.equal(env.main.want.loop, true, 'and it loops again');
  await env.app.stop();
});

test('soft: its end time comes while it waits — not played; the schedule turned off, deleted or the Scheduler stopped — called off', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  await playA(env, 20);
  const r = await murli(env, { ends: { '19:00': '19:02' } });
  await due(env);
  assert.equal(P.softList.length, 1);
  assert.ok(P.softList[0].endAt > Date.now());
  P.softList[0].endAt = Date.now() - 1;                   // (19:02 has come)
  P.softCheck();
  assert.equal(P.softList.length, 0);
  assert.ok(env.toasts.includes('Schedule “Murli”: its end time came before the song was over'));
  env.main.advance(281); await settle(10);
  assert.equal(cur(P), 'b__300s', 'the queue just goes on');
  assert.match(await logLines(env), /· {2}“Murli” at 19:00: not played: its end time came while it waited for the song to end/);
  // turned off while it waits
  await murli(env, { id: r.id });
  await due(env, 19, 0, 0, 27);
  assert.equal(P.softList.length, 1);
  await H.scheduleEnable({ id: r.id, enabled: false });
  assert.equal(P.softList.length, 0); assert.deepEqual(P.state().softWait, []);
  assert.match(await logLines(env), /· {2}“Murli” at 19:00: called off while it waited/);
  // deleted while it waits
  await H.scheduleEnable({ id: r.id, enabled: true });
  await due(env, 19, 0, 0, 28);
  assert.equal(P.softList.length, 1);
  await H.scheduleDelete({ id: r.id });
  assert.equal(P.softList.length, 0);
  // the Scheduler switched off / Scheduler › Stop
  const r2 = await murli(env);
  await due(env, 19, 0, 0, 29);
  assert.equal(P.softList.length, 1);
  await H.schedulerOn({ on: false });
  assert.equal(P.softList.length, 0);
  await H.schedulerOn({ on: true });
  await due(env, 19, 0, 0, 30);
  assert.equal(P.softList.length, 1);
  await H.schedStop();
  assert.equal(P.softList.length, 0);
  env.main.advance(301); await settle(10);
  assert.equal(cur(P), 'c__300s', 'nothing cut in');
  assert.ok(r2.ok);
  await env.app.stop();
});

test('soft: two schedules wait for the same song — both play after it, in their order', async () => {
  const env = await setup();
  const { P } = env;
  await playA(env, 20);
  await murli(env);
  await env.H.scheduleSave({ item: { name: 'Second', songs: [{ path: env.p2 }], times: ['19:01'], repeat: 'daily', soft: 10 } });
  await due(env);
  setClock(19, 1, 0); env.sc.fireDue(); await waitFor(() => P.softList.length === 2);
  assert.deepEqual(P.softList.map(h => h.title), ['Murli', 'Second']);
  env.main.advance(281); await settle(10);
  assert.deepEqual(names(P), ['a__300s', 'tc1__60s*', 'p2__120s*', 'b__300s', 'c__300s']);
  assert.equal(cur(P), 'tc1__60s');
  env.main.advance(61); await settle(10);
  assert.equal(cur(P), 'p2__120s');
  env.main.advance(121); await settle(10);
  assert.equal(cur(P), 'b__300s'); assert.equal(P.playing, true);
  await env.app.stop();
});

test('soft: the Timeline lets the song play to its end, then the schedule, then the next song — or cuts in after the minutes', async () => {
  const env = await setup({ schedNow: () => new Date() });
  const { P, sc } = env;
  await playA(env, 20);
  const at = new Date(Date.now() + 2 * 60000); at.setSeconds(0, 0);
  const t = hmOf(at);
  await murli(env, { times: [t] });
  const rowsOf = () => timelineJson(P, buildTimeline(P, { hours: 2, sched: sc.upcoming(2 * 3600000) })).rows;
  let rows = rowsOf();
  let i = rows.findIndex(x => x.kind === 'sched');
  const songEnd = rows[0].end;
  assert.equal(rows[0].current, true);
  assert.ok(Math.abs(songEnd - (Date.now() + 280000)) < 3000, 'the song playing is shown to its end');
  assert.equal(rows[0].cutAt, 0);
  assert.equal(rows[0].text, `plays to its end — “Murli” (${t}) follows`);
  assert.equal(rows[i].at, songEnd, 'the schedule starts when the song has ended');
  assert.equal(rows[i].soft, -1); assert.equal(rows[i].late, false);
  assert.ok(rows[i].sub.endsWith(' · after the song playing then'), rows[i].sub);
  assert.equal(rows[i + 1].kind, 'song'); assert.equal(rows[i + 1].name, 'b__300s', 'then the next song (no “back to”)');
  // 1 minute at most would be before the song's end — the Pi knows 5, 10 …: with 5 min the 4:40 left still fit
  await murli(env, { id: sc.items()[0].id, times: [t], soft: 5 });
  rows = rowsOf(); i = rows.findIndex(x => x.kind === 'sched');
  assert.equal(rows[i].at, rows[0].end);
  assert.ok(Math.abs(rows[i].at - songEnd) < 1000, 'the same end as before (worked out again from the clock)');
  assert.ok(rows[i].sub.endsWith(' · after the song playing then (5 min later at most)'), rows[i].sub);
  // a song much longer than the wait: it is cut when the minutes are over, and comes back
  env.len(env.a, 3000);
  rows = rowsOf(); i = rows.findIndex(x => x.kind === 'sched');
  assert.equal(rows[i].at, at.getTime() + 5 * 60000);
  assert.equal(rows[0].cutAt, at.getTime() + 5 * 60000);
  assert.match(rows[0].text, /^fades out at .* — “Murli” cuts in$/);
  assert.equal(rows[i + 1].kind, 'back');
  await env.app.stop();
});

test('soft: a schedule that is waiting right now is in the Timeline, after the song playing', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  await murli(env);
  await due(env);
  const tl = await H.timeline({});
  const i = tl.rows.findIndex(x => x.kind === 'sched');
  assert.ok(i > 0, JSON.stringify(tl.rows.map(x => x.kind)));
  assert.equal(tl.rows[i].waiting, true); assert.equal(tl.rows[i].soft, -1); assert.equal(tl.rows[i].name, 'Murli');
  assert.equal(tl.rows[i].at, tl.rows[0].end);
  assert.equal(tl.rows[i].len, 60);
  assert.equal(tl.rows[0].text, 'plays to its end — “Murli” (19:00) follows');
  assert.equal(tl.rows[i + 1].name, 'b__300s');
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. Queue: “End at a specific time…” (endAt on the queue entry; its start — playAt — is worked out from it)
// ---------------------------------------------------------------------------------------------------------------------
const idOf = (env, name) => env.P.entryId(env.P.S.queue.find(t => t.name === name));
const entry = (env, name) => env.P.S.queue.find(t => t.name === name);
// 'HH:MM' so many minutes from now (the whole minute), and that moment
const inMin = (n) => { const d = new Date(Date.now() + n * 60000); d.setSeconds(0, 0); return { hm: hmOf(d), ms: d.getTime() }; };
// the player's own Play log, as lines
const playLog = (env) => { env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } }; };
// the every-second check, until f() holds
const ticking = async (env, f, ms = 6000) => { for (let i = 0; i < ms / 100 && !f(); i++) { env.P.atTick(); await wait(100); } return !!f(); };

test('end at: the request answers the worked-out start before saving; saved as endAt with playAt; the row shows both', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  const T = inMin(30), id = idOf(env, 'c__300s'), c = entry(env, 'c__300s');
  let r = await H.setEndAt({ id, time: T.hm, preview: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.secs, 300); assert.equal(r.end, T.ms); assert.equal(r.start, T.ms - 300000);
  assert.equal(r.endHm, T.hm); assert.equal(r.startHms, hmsOf(new Date(T.ms - 300000))); assert.equal(r.tomorrow, new Date(T.ms).getDate() !== new Date().getDate());
  assert.match(r.note, /^It plays for 5:00: it starts (today|tomorrow) at \d\d:\d\d:\d\d and ends (today|tomorrow) at \d\d:\d\d\. The song playing then fades out just before\. It stays in its place in the queue: the songs above it play until then, the songs below it play after it\.$/);
  assert.equal('msg' in r, false);
  assert.equal(c.playAt, undefined, 'the preview saves nothing'); assert.equal(c.endAt, undefined);
  // saved
  r = await H.setEndAt({ id, time: T.hm });
  assert.equal(r.ok, true);
  assert.match(r.msg, /^“c__300s” ends at (tomorrow )?\d\d:\d\d — it starts at \d\d:\d\d:\d\d$/);
  assert.ok(env.toasts.includes(r.msg));
  assert.equal(c.endAt, T.ms); assert.equal(c.playAt, T.ms - 300000);
  const row = (await H.queue()).items.find(x => x.name === 'c__300s');
  assert.deepEqual(row.at, { hm: hmOf(new Date(T.ms - 300000)), ms: T.ms - 300000 });
  assert.deepEqual(row.endAt, { hm: T.hm, ms: T.ms, hms: hmsOf(new Date(T.ms - 300000)) });
  assert.equal('endAt' in (await H.queue()).items.find(x => x.name === 'b__300s'), false);
  // kept over a restart
  P.saveNow();
  await env.app.stop();
  const env2 = await makeApp({ root: env.root, schedNow: () => clock });
  const c2 = env2.P.S.queue.find(t => t.name === 'c__300s');
  assert.equal(c2.endAt, T.ms); assert.equal(c2.playAt, T.ms - 300000);
  // “Play at a specific time…” on it: a start time now; cancelling takes both away
  env2.P.durations.set(c2.path, 300);                     // (the tests' lengths are not kept in a file)
  await env2.H.setAt({ ids: [env2.P.entryId(c2)], time: T.hm });
  assert.equal(c2.playAt, T.ms); assert.equal(c2.endAt, undefined);
  await env2.H.setEndAt({ id: env2.P.entryId(c2), time: T.hm });
  assert.equal(c2.endAt, T.ms);
  r = await env2.H.setEndAt({ id: env2.P.entryId(c2), time: '' });
  assert.equal(r.msg, 'The set time is cancelled — it plays in its turn');
  assert.equal(c2.playAt, undefined); assert.equal(c2.endAt, undefined);
  await env2.app.stop();
});

test('end at: the speed, Skip silence and “Play only part of it” are counted in — and the start follows when they change', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  const T = inMin(30), id = idOf(env, 'c__300s'), c = entry(env, 'c__300s');
  await H.setEndAt({ id, time: T.hm });
  assert.equal(c.playAt, T.ms - 300000);
  await H.set({ what: 'speed', value: 1.25 });
  P.atTick();
  assert.equal(c.playAt, T.ms - 240000, 'at 1.25× it plays for 4 minutes');
  assert.equal(c.endAt, T.ms, 'its end stays');
  env.P.silence = { get: async () => ({ a: 3, b: 5 }) };
  await H.set({ what: 'trimSilence', value: true });
  let r = await H.setEndAt({ id, time: T.hm, preview: true });
  assert.equal(r.secs, 233.9);                              // (300 − 5 + 0.3 − 2.88) / 1.25
  P.atTick();
  assert.ok(Math.abs(c.playAt - (T.ms - 233936)) < 2, 'the start moved with Skip silence');
  // only one minute of it: 57 s (less the 2.88 s of silence) at 1.25×, then the part's own 3 s fade
  await H.timing({ ids: [id], cut: 60 });
  r = await H.setEndAt({ id, time: T.hm, preview: true });
  assert.equal(r.secs, 46.3);
  P.atTick();
  assert.ok(Math.abs(c.playAt - (T.ms - 46296)) < 2);
  await H.set({ what: 'speed', value: 1 }); await H.set({ what: 'trimSilence', value: false });
  P.atTick();
  assert.equal(c.playAt, T.ms - 60000);
  await env.app.stop();
});

test('end at: one song only — not a folder, a live stream, a scheduled song, the song playing, or one whose length can’t be read; too late today: tomorrow', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.add({ paths: [env.odd] });
  await playA(env, 20);
  const T = inMin(30);
  const err = async (name, time = T.hm) => (await H.setEndAt({ id: idOf(env, name), time, preview: true })).error;
  assert.equal(await err('odd__50s'), 'The length of this song can’t be read, so it can’t be set to end at a time');
  assert.equal(await err('a__300s'), '“a__300s” is playing now — a set time is for a song that is not playing');
  assert.equal(await err('b__300s', '25:00'), 'Choose the time');
  assert.equal((await H.setEndAt({ id: 12345, time: T.hm })).ok, false);
  entry(env, 'b__300s').live = true;
  assert.equal(await err('b__300s'), 'A live stream has no end, so it can’t be set to end at a time');
  delete entry(env, 'b__300s').live;
  P.S.queue.push({ kind: 'folder', path: path.join(env.app.musicDir, 'S'), name: 'Folder S' });
  assert.equal(await err('Folder S'), '“End at” is for one song — a folder can’t be set to end at a time');
  P.S.queue.pop();
  // a length that was not read yet is read when it is asked for
  let asked = 0;
  P.durations.probe = async () => { asked++; return 50; };
  const r0 = await H.setEndAt({ id: idOf(env, 'odd__50s'), time: T.hm, preview: true });
  assert.equal(asked, 1); assert.equal(r0.secs, 50);
  // 2 minutes from now a 5-minute song can't end: tomorrow at that time
  const near = inMin(2);
  const r = await H.setEndAt({ id: idOf(env, 'c__300s'), time: near.hm });
  assert.equal(r.end, near.ms + 86400000); assert.equal(r.tomorrow, true);
  assert.match(r.note, /it starts tomorrow at .* and ends tomorrow at /);
  assert.match(r.msg, /^“c__300s” ends at tomorrow /);
  await env.app.stop();
});

test('end at: at its start the music has faded out, the song starts to the second, and the queue goes on after it', async () => {
  const env = await setup();
  const { P } = env;
  playLog(env);
  P.setFadeNow(1);
  await playA(env, 20);
  const c = entry(env, 'c__300s');
  const startAt = Date.now() + 2600;
  c.playAt = startAt; c.endAt = startAt + 300000;         // (as if set a while ago: it starts in 2.6 s)
  P.atTick();
  assert.equal(P.fading, false, 'not yet: the fade takes one second, and it comes one more early');
  assert.ok(await ticking(env, () => P.fading), 'the music fades out before its start');
  assert.ok(startAt - Date.now() > 300, 'the fade began before the start');
  assert.equal(cur(P), 'a__300s');
  assert.deepEqual(names(P), ['a__300s', 'c__300s', 'b__300s'], 'it stands right after the song playing');
  assert.ok(env.toasts.some(t => /^“c__300s” starts, to end at \d\d:\d\d$/.test(t)), env.toasts.join('\n'));
  let began = 0;
  for (let i = 0; i < 400 && !began; i++) { if (cur(P) === 'c__300s' && P.playing) began = Date.now(); else await wait(10); }
  assert.ok(began && Math.abs(began - startAt) < 500, `it started at its second (${began - startAt} ms off)`);
  assert.equal(c.playAt, undefined); assert.equal(c.endAt, undefined);
  assert.ok(env.log.some(l => /^.*⏰ “c__300s” — starts at \d\d:\d\d:\d\d, to end at \d\d:\d\d/.test(l)), env.log.join('\n'));
  env.main.advance(301); await settle(10);
  assert.equal(cur(P), 'b__300s', 'the queue goes on after it');
  // nothing playing: it still starts at its second
  P.stop(); await settle();
  const b2 = entry(env, 'a__300s'), at2 = Date.now() + 1500;
  b2.playAt = at2; b2.endAt = at2 + 300000;
  P.atTick(); await wait(300); P.atTick(); await wait(300);
  assert.equal(P.playing, false, 'not before its second');
  for (began = 0; !began && Date.now() < at2 + 2000;) { P.atTick(); if (cur(P) === 'a__300s' && P.playing) began = Date.now(); else await wait(20); }
  assert.ok(began && Math.abs(began - at2) < 500, `it started at its second (${began - at2} ms off)`);
  await env.app.stop();
});

test('end at: a schedule playing at its start — it waits and starts right after; more than 2 minutes late — the time is cancelled', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  playLog(env);
  await playA(env, 20);
  const r = await H.scheduleSave({ item: { name: 'Bell', songs: [{ path: env.tc1 }], times: ['23:00'], repeat: 'daily' } });
  await H.scheduleRunNow({ id: r.id });
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), 'the schedule plays');
  const c = entry(env, 'c__300s');
  c.playAt = Date.now() + 200; c.endAt = c.playAt + 300000;
  await wait(400); P.atTick(); await settle();
  assert.equal(cur(P), 'tc1__60s', 'the scheduled song is not cut off');
  assert.ok(c.playAt && c.endAt, 'it waits');
  env.main.advance(61); await settle(10);                 // the schedule ends: it starts right then — not a moment of the old song first
  assert.equal(cur(P), 'c__300s'); assert.equal(P.playing, true);
  assert.ok(await ticking(env, () => cur(P) === 'c__300s' && P.playing), 'it starts right after the schedule');
  assert.ok(env.toasts.some(t => /^“c__300s” starts, to end at /.test(t)));
  // the other one: its start was more than 2 minutes ago when the schedule is over
  await H.scheduleRunNow({ id: r.id });
  assert.ok(await waitFor(() => cur(P) === 'tc1__60s' && P.playing));
  const b = entry(env, 'b__300s');
  b.playAt = Date.now() - 100000; b.endAt = b.playAt + 300000;
  P.atTick();
  assert.ok(b.playAt, '100 s late: it still waits');
  b.playAt = Date.now() - 121000; b.endAt = b.playAt + 300000;
  const label = hmOf(new Date(b.endAt));
  P.atTick();
  assert.equal(b.playAt, undefined); assert.equal(b.endAt, undefined);
  assert.ok(env.toasts.includes(`“b__300s” did not start: it is too late for it to end at ${label} — it plays in its turn`), env.toasts.join('\n'));
  assert.ok(env.log.some(l => l.includes(`⤼ “b__300s” — too late to end at ${label}: its set time is cancelled`)), env.log.join('\n'));
  assert.ok(P.S.queue.includes(b), 'it stays in the queue, to play in its turn');
  assert.ok(sc);
  await env.app.stop();
});

test('end at: the Timeline shows its start and its end, and the fade-out of the song before it', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  const T = inMin(12), id = idOf(env, 'c__300s');        // a ends in 4:40, b plays until 9:40 — c starts in 6–7 minutes, inside b
  await H.setEndAt({ id, time: T.hm });
  await H.set({ what: 'speed', value: 1.25 }); P.atTick();
  const tl = await H.timeline({});
  const row = tl.rows.find(x => x.kind === 'at');
  assert.ok(row, JSON.stringify(tl.rows.map(x => x.kind)));
  assert.equal(row.at, T.ms - 240000); assert.equal(row.end, T.ms, 'it ends at the set time (the speed counted in)');
  assert.equal(row.endsAt, T.ms);
  assert.match(row.sub, /^set to end at \d\d:\d\d$/);
  const cut = tl.rows.find(x => x.cutAt === row.at);
  assert.ok(cut, 'the song playing then is cut at its start');
  assert.equal(cut.pre, P.fadeNow());
  assert.match(cut.text, /^fades out from .* — “c__300s” starts at /);
  await env.app.stop();
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Settings › “When the queue ends, play on from a default folder”
// ---------------------------------------------------------------------------------------------------------------------
// the queue a, b, c and the default folder “Night” (d1–d3 and, in a subfolder, d4 — 40 s each), turned on
async function fillSetup(opts = {}, { songs = ['d1__40s.mp3', 'd2__40s.mp3', 'd3__40s.mp3', 'sub/d4__40s.mp3'], order = '', on = true, make = true } = {}) {
  const env = await setup(opts);
  env.dir = path.join(env.app.musicDir, 'Night');
  env.night = () => makeSongs(env.dir, songs);
  if (make) env.night();
  if (on) { const r = env.H.fillFolder({ on: true, folder: env.dir, ...(order ? { order } : {}) }); assert.equal(r.ok, true, JSON.stringify(r)); }
  playLog(env);
  return env;
}
const fillCur = (P) => { const t = P.S.queue[P.S.current]; return t && t.fill ? t : null; };
// the queue's last song plays to its end
async function endQueue(env) { const P = env.P; await P.playIndex(P.S.queue.findIndex(t => t.name === 'c__300s')); await settle(); env.main.advance(301); await settle(); }
// a song of the default folder is on (not: another one than this)
const fillPlays = (env, not = null) => waitFor(() => { const t = fillCur(env.P); return !!t && t !== not && env.P.playing; });
// the song of the default folder that is on plays to its end → the one that plays then
async function fillNext(env) { const was = fillCur(env.P); env.main.advance(41); await fillPlays(env, was); return fillCur(env.P); }
const bell = (env, after = 'resume', x = {}) => ({ id: 'bell', name: 'Bell', songs: [{ path: env.tc1 }], after, ...x });
const quiet = async (env, ms = 250) => { await wait(ms); await settle(); };

test('default folder: off at first; the setting — a folder the player may read, at random or by name — is kept and shown in the state', async () => {
  const env = await fillSetup({}, { on: false });
  const { P, H } = env;
  assert.deepEqual(P.state().fill, { on: false, folder: '', name: '', order: 'random', gaps: false, soft: 5, playing: false, waiting: false });
  // off: the queue ends as it always did
  await endQueue(env);
  await quiet(env, 60);
  assert.equal(P.playing, false); assert.equal(P.queueEnded, true);
  assert.ok(env.toasts.includes('End of queue'));
  assert.equal(env.toasts.filter(t => t === 'End of queue').length, 1, 'said once');
  // the setting
  assert.deepEqual(H.fillFolder({ on: true }), { ok: false, error: 'Choose the folder first' });
  assert.deepEqual(H.fillFolder({ folder: path.resolve(env.root, '..', 'not-the-players') }), { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' });
  assert.deepEqual(H.fillFolder({ folder: 'Night' }), { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' });
  assert.equal(P.state().fill.on, false);
  let r = H.fillFolder({ folder: env.dir });
  assert.deepEqual(r, { ok: true, on: false, folder: env.dir, name: 'Night', order: 'random', gaps: false, soft: 5, msg: 'Default folder: off' });
  r = H.fillFolder({ on: true });
  assert.equal(r.msg, 'When the queue ends, “Night” plays on (at random)');
  assert.equal(env.toasts.at(-1), r.msg);
  r = H.fillFolder({ order: 'name' });
  assert.equal(r.msg, 'When the queue ends, “Night” plays on (by name)');
  assert.deepEqual(P.state().fill, { on: true, folder: env.dir, name: 'Night', order: 'name', gaps: true, soft: 5, playing: false, waiting: false });
  // turning it on starts nothing by itself
  await quiet(env, 60);
  assert.equal(P.playing, false);
  // kept
  P.saveNow(); env.app.cfg.saveNow();
  assert.deepEqual(env.app.cfg.get('fillFolder'), { on: true, folder: env.dir, order: 'name', gaps: null, soft: 5 });
  await env.app.stop();
  const env2 = await makeApp({ root: env.root });
  assert.deepEqual(env2.P.state().fill, { on: true, folder: env.dir, name: 'Night', order: 'name', gaps: true, soft: 5, playing: false, waiting: false });
  await quiet(env2, 60);
  assert.equal(env2.P.playing, false, 'nothing was playing: nothing starts');
  // the folder taken away: off again
  r = env2.H.fillFolder({ folder: '' });
  assert.equal(r.on, false); assert.equal(r.msg, 'Default folder: off');
  await env2.app.stop();
});

test('default folder: when the queue ends its songs play on, one after another — subfolders too, none twice until all have played', async () => {
  const env = await fillSetup();
  const { P } = env;
  await endQueue(env);
  assert.equal(await fillPlays(env), true, 'a song of the default folder plays');
  assert.ok(env.toasts.includes('End of the queue — “Night” plays on'));
  assert.equal(env.toasts.includes('End of queue'), false);
  assert.ok(env.log.includes('📁 End of the queue — the default folder “Night” plays on'), env.log.join('\n'));
  assert.equal(P.queueEnded, false);
  // its song is in the queue while it plays — after the queue's own songs, which stay
  assert.deepEqual(names(P).slice(0, 3), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(P.S.queue.length, 4); assert.equal(P.S.current, 3);
  const row = P.queueList().items[3];
  assert.equal(row.fill, true); assert.equal('fill' in P.queueList().items[0], false);
  assert.equal(P.state().fill.playing, true);
  // one after another, each once
  const seen = [cur(P)];
  for (let i = 0; i < 3; i++) { const t = await fillNext(env); assert.ok(t, `song ${i + 2} plays`); seen.push(t.name); assert.equal(P.S.queue.filter(x => x.fill).length, 1, 'only the one that plays is in the queue'); }
  assert.deepEqual(seen.slice().sort(), ['d1__40s', 'd2__40s', 'd3__40s', 'd4__40s'], 'all four, the one in the subfolder too, none twice');
  // … and round again
  const again = await fillNext(env);
  assert.ok(seen.includes(again.name));
  assert.equal(env.toasts.filter(t => /plays on$/.test(t)).length, 1, 'said when it took over — not for every song');
  // Next: its next song
  const was = fillCur(P);
  P.next(false);
  assert.equal(await fillPlays(env, was), true, 'Next on a song of the default folder: its next song');
  // its songs are not kept in the saved queue
  P.saveNow();
  assert.deepEqual(env.app.cfg.get('queue'), [env.a, env.b, env.c]);
  assert.equal(env.app.cfg.get('wasFill'), true);
  await env.app.stop();
});

test('default folder: by name — in order; “Clear at end” takes the ended list out (a song waiting for its set time stays); Loop all: the queue never ends', async () => {
  const env = await fillSetup({}, { order: 'name', gaps: false });      // (gaps: its music in the silence before a set time — audio-gapfill.test.js)
  const { P, H } = env;
  assert.equal(H.fillFolder({ gaps: false }).gaps, false);      // (its music in the silence before a set time: audio-gapfill.test.js)
  H.set({ what: 'clearEnd', value: true });
  await H.add({ paths: [env.odd] });
  const at = inMin(30);
  assert.equal(H.setAt({ ids: [idOf(env, 'odd__50s')], time: at.hm }).ok, true);
  await endQueue(env);
  assert.equal(await fillPlays(env), true);
  assert.deepEqual(names(P), ['odd__50s', 'd1__40s'], 'the ended list is gone; the song with a set time waits for it, in its place');
  const seen = [cur(P)];
  for (let i = 0; i < 3; i++) seen.push((await fillNext(env)).name);
  assert.deepEqual(seen, ['d1__40s', 'd2__40s', 'd3__40s', 'd4__40s']);
  await env.app.stop();
  // Loop all
  const env2 = await fillSetup();
  env2.H.set({ what: 'loop', value: 'all' });
  await endQueue(env2);
  assert.equal(await waitFor(() => cur(env2.P) === 'a__300s' && env2.P.playing), true, 'the queue starts again from the top');
  assert.equal(env2.P.S.queue.some(t => t.fill), false);
  await env2.app.stop();
});

test('default folder: a song added to the queue plays after the song that is on, then the folder goes on', async () => {
  const env = await fillSetup();
  const { P, H } = env;
  await endQueue(env);
  await fillPlays(env);
  const first = fillCur(P);
  env.main.advance(10);
  await H.add({ paths: [env.p1] });
  assert.equal(cur(P), first.name, 'the song that is on plays on');
  assert.equal(Math.round(env.main.state.position), 10);
  assert.deepEqual(names(P).slice(-2), [first.name, 'p1__300s']);
  const m3u = H.queueExport().text;
  assert.ok(m3u.includes('p1__300s') && !m3u.includes(first.name), 'the queue as a playlist: without the default folder’s song');
  env.main.advance(31);
  assert.equal(await waitFor(() => cur(P) === 'p1__300s' && P.playing), true, 'then the added song');
  assert.equal(P.S.queue.some(t => t.fill), false, 'the default folder’s song has left the queue');
  assert.equal(P.state().fill.playing, false);
  env.main.advance(301);
  assert.equal(await fillPlays(env), true, 'then the folder goes on');
  assert.notEqual(cur(P), first.name, 'with a song that has not played yet');
  // the same song may be put in the queue while it plays as the default folder's song
  const now = fillCur(P);
  await H.add({ paths: [now.path] });
  assert.equal(P.S.queue.filter(t => t.path === now.path).length, 2, env.toasts.at(-1));
  await env.app.stop();
});

test('default folder: Stop, “Stop after each song”, a song’s own “stop after it” and the sleep timer still stop the music', async () => {
  const env = await fillSetup();
  const { P, H } = env;
  await endQueue(env);
  await fillPlays(env);
  // Stop
  P.stop();
  await quiet(env);
  assert.equal(P.playing, false); assert.equal(P.loading, false);
  // Play: the song that was on, and the folder goes on after it
  P.togglePlay();
  assert.equal(await fillPlays(env), true);
  assert.ok(await fillNext(env));
  // Stop after each song
  H.set({ what: 'stopEach', value: true });
  env.main.advance(41);
  await quiet(env);
  assert.equal(P.playing, false, 'Stop after each song: the next one does not start');
  assert.equal(env.toasts.at(-1), 'End of queue');
  H.set({ what: 'stopEach', value: false });
  // the sleep timer: after this song
  await endQueue(env);
  await fillPlays(env);
  P.setSleep('end');
  env.main.advance(41);
  await quiet(env);
  assert.equal(P.playing, false, 'the sleep timer stopped it');
  // the sleep timer: its time
  await endQueue(env);
  await fillPlays(env);
  P.setSleep('1'); P.S.sleep.until = Date.now() - 1; P.sleepCheck();
  assert.equal(await waitFor(() => !P.playing, 8000), true, 'faded out and stopped');
  await quiet(env);
  assert.equal(P.playing, false);
  // the last song's own “stop after it”
  assert.equal(H.timing({ ids: [idOf(env, 'c__300s')], stop: true }).ok, true);
  await endQueue(env);
  await quiet(env);
  assert.equal(P.playing, false, 'the queue’s last song says stop: the default folder does not start');
  assert.equal(P.S.queue.some(t => t.fill && P.S.queue[P.S.current] === t), false);
  await env.app.stop();
});

test('default folder: schedules play at their times, then the folder goes on — back to its song, or its next one; not after “stop”', async () => {
  const env = await fillSetup();
  const { P } = env;
  await endQueue(env);
  await fillPlays(env);
  const first = fillCur(P);
  env.main.advance(10);
  // “back to the song”
  await P.schedulePlay(bell(env, 'resume'), '07:00');
  assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), true, 'the scheduled song cuts in');
  assert.ok(P.S.queue.includes(first), 'the folder’s song waits behind it');
  env.main.advance(61);
  assert.equal(await waitFor(() => fillCur(P) === first && P.playing), true, 'back to the folder’s song');
  assert.equal(Math.round(env.main.state.position), 10, 'where it was');
  // “the next song”: the folder's next one
  await P.schedulePlay(bell(env, 'next'), '07:10');
  await waitFor(() => cur(P) === 'tc1__60s' && P.playing);
  env.main.advance(61);
  assert.equal(await fillPlays(env, first), true, 'the folder’s next song');
  assert.equal(P.S.queue.filter(t => t.fill).length, 1);
  // “stop”
  await P.schedulePlay(bell(env, 'stop'), '07:20');
  await waitFor(() => cur(P) === 'tc1__60s' && P.playing);
  env.main.advance(61);
  await quiet(env);
  assert.equal(P.playing, false, 'the schedule says stop: the folder does not go on');
  // the queue's last song, a schedule that says “the next song”: nothing follows in the queue — the folder plays on
  await P.playIndex(2); await settle(); env.main.advance(10);
  await P.schedulePlay(bell(env, 'next'), '07:30');
  await waitFor(() => cur(P) === 'tc1__60s' && P.playing);
  env.main.advance(61);
  assert.equal(await fillPlays(env), true, 'after the schedule the queue has ended: the default folder plays on');
  await env.app.stop();
});

test('default folder: its folder can’t be read — said once, tried again every 20 seconds, and it starts when the folder is there', async () => {
  const env = await fillSetup({}, { make: false });
  const { P } = env;
  assert.equal(P.fillRetryMs, 20000, 'every 20 seconds');
  P.fillRetryMs = 50;
  await endQueue(env);
  assert.equal(await waitFor(() => P.state().fill.waiting), true);
  await wait(200);                  // (several tries)
  assert.equal(P.playing, false);
  const said = env.toasts.filter(t => /^The default folder/.test(t));
  assert.deepEqual(said, ['The default folder “Night” can’t be played: The folder “Night” can’t be read now — it is tried again every 20 seconds'], 'said once');
  assert.deepEqual(env.log.filter(l => /^⚠/.test(l)), ['⚠ The default folder “Night” can’t be played: The folder “Night” can’t be read now']);
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  // the drive is back
  env.night();
  assert.equal(await fillPlays(env), true, 'it starts by itself');
  assert.equal(P.state().fill.waiting, false);
  assert.ok(env.toasts.includes('End of the queue — “Night” plays on'));
  await env.app.stop();
  // a folder with no songs: the same
  const env2 = await fillSetup({}, { songs: ['readme.txt'] });
  env2.P.fillRetryMs = 50;
  await endQueue(env2);
  assert.equal(await waitFor(() => env2.P.state().fill.waiting), true);
  assert.match(env2.toasts.filter(t => /^The default folder/.test(t)).join('|'), /^The default folder “Night” can’t be played: No songs in the folder “Night” — it is tried again every 20 seconds$/);
  await env2.app.stop();
});

test('default folder: after a restart of the player it goes on (the queue’s own songs stay as they were)', async () => {
  const env = await fillSetup();
  await endQueue(env);
  await fillPlays(env);
  env.main.advance(5);
  env.P.saveNow(); env.app.cfg.saveNow();
  await env.app.stop();
  const env2 = await makeApp({ root: env.root, uptime: () => 300 });        // (the player was started again, the Pi kept running)
  assert.equal(await fillPlays(env2), true, 'the default folder goes on');
  assert.deepEqual(names(env2.P).slice(0, 3), ['a__300s', 'b__300s', 'c__300s']);
  await env2.app.stop();
  // after a power cut, without “carry on playing”: nothing starts by itself
  const env3 = await makeApp({ root: env.root, uptime: () => 30 });
  await quiet(env3);
  assert.equal(env3.P.playing, false);
  await env3.app.stop();
});

test('default folder: the Timeline shows it where “End of the queue” stood, and again after a later schedule (not after one that says stop)', async () => {
  const env = await fillSetup({ schedNow: () => new Date() }, { on: false });
  const { P, H, sc } = env;
  await playA(env, 20);
  const at = new Date(Date.now() + 22 * 60000); at.setSeconds(0, 0);
  await H.scheduleSave({ item: { name: 'Bell', songs: [{ path: env.tc1 }], times: [hmOf(at)], repeat: 'daily' } });
  const rowsOf = () => timelineJson(P, buildTimeline(P, { hours: 2, sched: sc.upcoming(2 * 3600000) })).rows;
  const kinds = (rows) => rows.map(x => x.kind).join(' ');
  // without it
  let rows = rowsOf();
  assert.equal(kinds(rows), 'song song song end sched stop');
  // with it
  H.fillFolder({ on: true, folder: env.dir });
  rows = rowsOf();
  assert.equal(kinds(rows), 'song song song fill sched fill', JSON.stringify(rows.map(x => x.name)));
  const row = rows[3];
  assert.equal(row.name, 'Default folder “Night”'); assert.equal(row.sub, 'the queue has ended: its songs play on');
  assert.equal(row.at, rows[2].end, 'where the queue ends');
  assert.equal(rows[5].at, rows[4].end, 'and after the schedule');
  // the schedule says stop
  await H.scheduleSave({ item: { ...sc.items()[0], after: 'stop' } });
  rows = rowsOf();
  assert.equal(kinds(rows), 'song song song fill sched stop');
  assert.equal(rows[5].name, 'The music stops — “Bell” says so');
  // “Stop after each song”: no default folder after it
  H.set({ what: 'stopEach', value: true });
  assert.equal(rowsOf().some(x => x.kind === 'fill'), false);
  H.set({ what: 'stopEach', value: false });
  // one of its songs playing
  await endQueue(env);
  await fillPlays(env);
  rows = rowsOf();
  assert.equal(rows[0].kind, 'song'); assert.equal(rows[0].current, true); assert.equal(rows[0].sub, 'Default folder — the queue has ended');
  assert.equal(rows[1].kind, 'fill');
  await env.app.stop();
});

// ---- the desktop's later rules (CHANGES 1.18) ----
test('default folder, rule 1: a song of it that can’t be played does not end the music — the next one is tried after 5 seconds', async () => {
  const env = await fillSetup({}, { songs: ['n1__err.mp3', 'n2__40s.mp3'], order: 'name' });
  const { P, H } = env;
  assert.equal(P.fillSkipMs, 5000, 'after 5 seconds');
  P.fillSkipMs = 150;
  H.set({ what: 'clearEnd', value: true });          // (its song is then the only one in the queue)
  await endQueue(env);
  assert.equal(await waitFor(() => env.toasts.includes("Couldn't play “n1__err” — skipping")), true, env.toasts.join(' | '));
  assert.equal(P.playing, false);
  assert.equal(P.gapUntil, 0, 'it is not put aside to be tried again every minute');
  assert.equal(env.toasts.some(t => /tried again every minute/.test(t)), false);
  await wait(60);
  assert.equal(cur(P), 'n1__err', 'not at once');
  assert.equal(await waitFor(() => cur(P) === 'n2__40s' && P.playing), true, 'the next song of the folder plays');
  assert.deepEqual(names(P), ['n2__40s']);
  await env.app.stop();
});

test('default folder, rule 2: the queue’s drive goes off — it takes over and the songs stay (also with “Clear at end”); Loop all tries the queue again, one song at a time, not one that failed in the last 10 minutes', async () => {
  const env = await fillSetup();
  const { P, H } = env;
  H.set({ what: 'clearEnd', value: true });
  P.fillSkipMs = 60;
  const mine = new Set([env.a, env.b, env.c]);
  env.main.fileExists = (f) => !mine.has(f);            // the queue's drive is off
  await P.playIndex(0);
  assert.equal(await fillPlays(env), true, 'the default folder takes over');
  assert.ok(env.toasts.includes("Couldn't play any song in the queue"), env.toasts.join(' | '));
  assert.equal(env.toasts.some(t => /tried again every minute/.test(t)), false);
  assert.ok(env.toasts.includes('The queue can’t be played now — “Night” plays on'));
  assert.ok(env.log.includes('📁 The queue can’t be played now — the default folder “Night” plays on'));
  await quiet(env, 500);
  assert.deepEqual(names(P).slice(0, 3), ['a__300s', 'b__300s', 'c__300s'], 'the songs stay in the queue, also with “Clear at end”');
  // Loop all: every song failed a moment ago — none is tried, the folder goes on
  H.set({ what: 'loop', value: 'all' });
  const tried = (from) => env.main.loads.slice(from).map(l => path.basename(l.src.file || '')).filter(f => /^[abc]__/.test(f));
  let n = env.main.loads.length;
  assert.ok(await fillNext(env));
  assert.deepEqual(tried(n), [], 'not a song that failed in the last 10 minutes');
  // 11 minutes later: one song is tried — it still can't be played, the folder goes on
  entry(env, 'a__300s').failAt = Date.now() - 11 * 60000;
  n = env.main.loads.length;
  const before = fillCur(P);
  env.main.advance(41);
  assert.equal(await fillPlays(env, before), true, 'the folder goes on');
  assert.deepEqual(tried(n), ['a__300s.mp3'], 'one song at a time');
  assert.ok(env.toasts.includes("Couldn't play “a__300s”"));
  assert.equal(env.log.filter(l => /^📁/.test(l)).length, 1, 'it did not take over anew');
  assert.deepEqual(names(P).slice(0, 3), ['a__300s', 'b__300s', 'c__300s']);
  // the drive is back: the queue plays again
  env.main.fileExists = null;
  entry(env, 'a__300s').failAt = Date.now() - 11 * 60000;
  env.main.advance(41);
  assert.equal(await waitFor(() => cur(P) === 'a__300s' && P.playing), true, 'the queue is back');
  assert.equal(P.S.queue.some(t => t.fill), false);
  env.main.advance(301);
  assert.equal(await waitFor(() => cur(P) === 'b__300s' && P.playing), true, 'and goes on');
  await env.app.stop();
});

test('default folder, rule 2: a folder of the queue that can’t be read, and the start-up with “carry on playing” — it takes over, the queue stays', async () => {
  // a folder in the queue whose drive is away
  const env = await fillSetup();
  const { P } = env;
  P.fillSkipMs = 60;
  P.stop(); P.S.queue = []; P.S.current = -1; P.queueChanged();
  assert.equal(P.addFolderEntry(path.join(env.app.musicDir, 'Away')).ok, true);
  await P.playIndex(0);
  assert.equal(await fillPlays(env), true, 'the default folder plays on');
  assert.equal(P.S.queue[0].name, 'Away'); assert.equal(P.S.queue.length, 2, 'the folder stays in the queue');
  assert.equal(P.gapUntil, 0, 'no “tried again every minute”');
  await env.app.stop();
  // start-up with “carry on playing”: the song that was playing can't be opened
  const root = tmpDir();
  const [bad] = makeSongs(path.join(root, 'music', 'S'), ['x__err.mp3']);
  const night = path.join(root, 'music', 'Night'); makeSongs(night, ['d1__40s.mp3']);
  const env2 = await makeApp({ root, start: false, config: { queue: [bad], current: 0, position: 12, wasPlaying: true, resumeOnBoot: true, clearEnd: true, fillFolder: { on: true, folder: night, order: 'random' } } });
  env2.P.fillSkipMs = 60;
  await env2.P.init();
  assert.equal(await fillPlays(env2), true, 'the default folder plays');
  assert.deepEqual(names(env2.P), ['x__err', 'd1__40s'], 'the queue’s song stays');
  await env2.app.stop();
});

test('default folder, rule 3: a schedule that comes while the folder is being read does not cancel it — the folder starts after the schedule, unless it says “stop”', async () => {
  for (const after of ['resume', 'next', 'stop']) {
    const env = await fillSetup();
    const { P } = env;
    const real = P.folders.pickTracks.bind(P.folders);
    let asked = 0;
    P.folders.pickTracks = async (...a) => { asked++; await wait(150); return real(...a); };        // (a slow drive)
    await endQueue(env);
    assert.equal(asked, 1); assert.ok(P.fillWait, 'the folder is being read');
    await P.schedulePlay(bell(env, after), '07:00');
    assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), true);
    await wait(300);                  // (the folder has answered meanwhile)
    assert.equal(cur(P), 'tc1__60s', `${after}: the scheduled song is not cut off`); assert.equal(P.playing, true);
    assert.equal(P.S.queue.some(t => t.fill), false);
    env.main.advance(61);
    if (after === 'stop') {
      await quiet(env, 400);
      assert.equal(P.playing, false, 'the schedule says stop: nothing starts');
      assert.equal(P.fillWait, null); assert.equal(P.fillT, null, 'and nothing will, later');
    } else {
      assert.equal(await fillPlays(env), true, `${after}: the folder starts after the schedule`);
      assert.ok(env.toasts.includes('End of the queue — “Night” plays on'));
    }
    await env.app.stop();
  }
});

test('default folder, rule 4: while its folder can’t be reached, Stop, a song started and paused, the sleep timer and “Stop at…” cancel the next try — nothing starts by itself later', async () => {
  const env = await fillSetup({}, { make: false });
  const { P } = env;
  P.fillRetryMs = 80;
  const waits = async () => { await endQueue(env); assert.equal(await waitFor(() => P.state().fill.waiting && !!P.fillT), true, 'it waits to try again'); };
  // the folder comes back right after: would the next try start the music?
  const nothing = async (what) => {
    env.night();
    await quiet(env, 400);
    assert.equal(P.playing, false, `${what}: the music does not start by itself`);
    assert.equal(P.S.queue.some(t => t.fill), false, what);
    assert.equal(P.fillT, null, `${what}: no further try`); assert.equal(P.state().fill.waiting, false);
    fs.rmSync(env.dir, { recursive: true, force: true });
  };
  await waits(); P.stop(); await nothing('Stop');
  // a song got ready, started with Play and paused again
  await waits();
  await P.playIndex(0, { autoplay: false }); P.togglePlay(); await settle(); assert.equal(P.playing, true); P.pause();
  await nothing('a song started and paused');
  assert.equal(cur(P), 'a__300s');
  // the sleep timer
  await waits(); P.setSleep('1'); P.S.sleep.until = Date.now() - 1; P.sleepCheck(); await nothing('the sleep timer');
  // “Stop at…”
  await waits();
  const r = P.stopAt.put({ time: '22:00' });
  assert.equal(r.ok, true);
  const when = P.stopAt.json()[0].when;
  assert.equal(P.stopAt.tick(when), 'fill');
  assert.equal(env.toasts.at(-1), 'Stop at 22:00: the default folder does not start');
  await nothing('Stop at…');
  // (without any of them it does start — the check above is a real one)
  await waits(); env.night();
  assert.equal(await fillPlays(env), true);
  await env.app.stop();
});

test('default folder, rule 5: songs added while it waits play first; “Clear at end” clears only the songs whose turn was over', async () => {
  const env = await fillSetup({}, { make: false });
  const { P, H } = env;
  P.fillRetryMs = 80;
  H.set({ what: 'clearEnd', value: true });
  await endQueue(env);
  assert.equal(await waitFor(() => P.state().fill.waiting), true);
  await quiet(env, 500);            // (longer than “Clear at end” takes)
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s'], 'while it waits for its folder the list stays');
  await H.add({ paths: [env.p1, env.p2] });
  assert.equal(await waitFor(() => cur(P) === 'p1__300s' && P.playing), true, 'the added song plays first');
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s', 'p1__300s', 'p2__120s'], 'nothing was cleared');
  assert.equal(P.state().fill.waiting, false);
  env.main.advance(301);
  assert.equal(await waitFor(() => cur(P) === 'p2__120s' && P.playing), true, 'and the one after it');
  // the queue ends again, the folder is there now: the list whose turn is over goes
  env.night();
  env.main.advance(121);
  assert.equal(await fillPlays(env), true);
  assert.equal(P.S.queue.length, 1); assert.equal(P.S.queue[0].fill, true);
  // a song added while the folder is being read: it plays first, and is not cleared with the ended list
  const real = P.folders.pickTracks.bind(P.folders);
  P.folders.pickTracks = async (...a) => { await wait(150); return real(...a); };
  await H.add({ paths: [env.a] });
  env.main.advance(41);             // (the folder's song ends: a plays, the folder's song leaves)
  assert.equal(await waitFor(() => cur(P) === 'a__300s' && P.playing), true);
  env.main.advance(301); await settle();
  assert.ok(P.fillWait, 'the queue has ended again: the folder is being read');
  await H.add({ paths: [env.b] });
  assert.equal(await waitFor(() => cur(P) === 'b__300s' && P.playing), true, 'the song just added plays first');
  assert.deepEqual(names(P), ['a__300s', 'b__300s'], 'and nothing was cleared for it');
  await env.app.stop();
});

test('default folder, rule 6: Shuffle — a song added during the default folder does not make the whole old queue play again', async () => {
  const env = await fillSetup();
  const { P, H } = env;
  H.set({ what: 'shuffle', value: true });
  await P.playIndex(0); await settle();
  for (let i = 0; i < 3 && !fillCur(P); i++) { env.main.advance(301); await waitFor(() => P.playing); }
  assert.equal(await fillPlays(env), true, 'every song has played once: the default folder plays on');
  const first = fillCur(P), n = env.main.loads.length;
  await H.add({ paths: [env.p1] });
  env.main.advance(41);
  assert.equal(await waitFor(() => cur(P) === 'p1__300s' && P.playing), true, 'the added song plays');
  env.main.advance(301);
  assert.equal(await fillPlays(env, first), true, 'then the default folder again');
  const played = env.main.loads.slice(n).map(l => path.basename(l.src.file));
  assert.equal(played.some(f => /^[abc]__/.test(f)), false, `the old queue did not play again: ${played.join(', ')}`);
  // a song of the old queue chosen by hand: the queue plays on from it (a new round)
  await P.playIndex(1); await settle();
  env.main.advance(301);
  assert.equal(await waitFor(() => /^(a|c|p1)__/.test(cur(P) || '') && P.playing), true, 'a new round of the queue');      // (at random: the song added above is one of its songs)
  await env.app.stop();
});

test('rule 7: a schedule whose only song can’t be played, with an empty queue, ends — a later schedule does not wait behind it (default folder off and on)', async () => {
  for (const on of [false, true]) {
    const env = await fillSetup({}, { on });
    const { P } = env;
    P.stop(); P.S.queue = []; P.S.current = -1; P.queueChanged();
    const [bad] = makeSongs(path.join(env.app.musicDir, 'S'), ['broken__err.mp3']);
    await P.schedulePlay({ id: 'bad', name: 'Broken', songs: [{ path: bad }], after: 'resume' }, '07:00');
    assert.ok(P.schedRun, 'it started');
    assert.equal(await waitFor(() => !P.schedRun, 3000), true, 'it ends');
    assert.deepEqual(names(P), [], 'its song has left the queue');
    assert.match(await logLines(env), /Broken/);
    // the next schedule plays at once
    await P.schedulePlay(bell(env), '07:05');
    assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), true, 'the later schedule plays');
    env.main.advance(61);
    await quiet(env, 300);
    assert.equal(P.schedRun, null);
    assert.equal(P.playing, false, on ? 'nothing was playing before: the default folder does not start either' : 'silence again');
    await env.app.stop();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. The desktop player's bug list (BUG-REPORT.md, numbers 1–27): the ones the Pi shared, and proof for some it did not
// ---------------------------------------------------------------------------------------------------------------------
const LIVE = 'https://www.youtube.com/channel/UCMlGqW0thjuApIp7DsYw3Ow/live';
// a folder “Bhajans” (three songs of 30 s) in the queue after a, and its turn started: a, [Bhajans], its songs, b, c
async function folderTurn(env) {
  const { P, H } = env;
  env.fdir = path.join(env.app.musicDir, 'Bhajans');
  makeSongs(env.fdir, ['f1__30s.mp3', 'f2__30s.mp3', 'f3__30s.mp3']);
  assert.equal((await H.queueFolder({ path: env.fdir, as: 'folder', at: 1 })).ok, true);
  await H.playAt({ id: P.entryId(P.S.queue[1]) });
  assert.equal(await waitFor(() => P.playing && !!(P.S.queue[P.S.current] || {}).ff), true, 'the folder’s first song plays');
}
// the queue in short: f for a song the folder picked
const shape = (P) => P.S.queue.map(t => (t.ff ? 'f' : t.name.replace(/__.*/, '')));
// the song that is on ends, and the next one plays
async function songEnds(env, secs = 31) { const P = env.P, was = P.S.queue[P.S.current]; env.main.advance(secs); await waitFor(() => P.S.queue[P.S.current] !== was && P.playing); }

test('desktop bugs 1 and 13: at start-up a song whose drive is off stays in the queue, with its set time; a set time on the stopped current song is kept', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: idOf(env, 'b__300s') }); await settle(); P.stop(); await settle();      // (b: the current song, stopped)
  assert.equal(H.setAt({ ids: [idOf(env, 'b__300s'), idOf(env, 'c__300s')], time: inMin(45).hm }).ok, true);
  P.saveNow(); env.app.cfg.saveNow(); await env.app.stop();
  fs.renameSync(env.c, env.c + '.off');                 // (c's drive is off)
  const env2 = await makeApp({ root: env.root, schedNow: () => clock });
  env2.P.atTick(); await quiet(env2);
  const P2 = env2.P;
  assert.deepEqual(P2.S.queue.map(t => t.name).sort(), ['a__300s', 'b__300s', 'c__300s'], 'the song that can’t be found stays');
  assert.deepEqual(P2.S.queue.filter(t => t.playAt > Date.now()).map(t => t.name).sort(), ['b__300s', 'c__300s'], 'both set times are kept');
  assert.equal(cur(P2), 'b__300s');
  // the drive is back: the song plays
  fs.renameSync(env.c + '.off', env.c);
  await env2.H.playAt({ id: P2.entryId(P2.S.queue.find(t => t.name === 'c__300s')) });
  assert.equal(await waitFor(() => P2.playing && cur(P2) === 'c__300s'), true);
  await env2.app.stop();
});

test('desktop bug 3: “Clear at end” keeps a song that still waits for its set time (no default folder)', async () => {
  const env = await setup();
  const { P, H } = env;
  H.set({ what: 'clearEnd', value: true });
  await H.add({ paths: [env.odd] });
  assert.equal(H.setAt({ ids: [idOf(env, 'odd__50s')], time: inMin(30).hm }).ok, true);
  await endQueue(env);
  assert.equal(await waitFor(() => P.S.queue.length === 1), true, names(P).join());
  assert.deepEqual(names(P), ['odd__50s']);
  assert.ok(entry(env, 'odd__50s').playAt > Date.now(), 'its time is kept');
  assert.ok(env.toasts.includes('Queue finished — the list was cleared (songs still waiting for their set time stay)'), env.toasts.join('\n'));
  await env.app.stop();
  // nothing waits: the whole list is cleared, as before
  const env2 = await setup();
  env2.H.set({ what: 'clearEnd', value: true });
  await endQueue(env2);
  assert.equal(await waitFor(() => env2.P.S.queue.length === 0), true);
  assert.ok(env2.toasts.includes('Queue finished — the list was cleared'));
  await env2.app.stop();
});

test('desktop bug 7: a NAS song replaced under the same name is copied to the Pi again — the schedule keeps its Pi copy', async () => {
  const root = tmpDir(), nas = path.join(root, 'nas');
  const env = await setup({ root, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') } });
  const { H, sc } = env;
  const [song] = makeSongs(path.join(nas, 'music'), ['Om Shanti__120s.mp3']);
  fs.writeFileSync(song, 'the first recording');
  await H.scheduleSave({ item: { name: 'Murli', songs: [{ path: song }], times: ['19:00'], repeat: 'daily' } });
  await sc.syncing;
  const copy = path.join(env.app.musicDir, 'Scheduled', 'Om Shanti__120s.mp3');
  assert.equal(sc.items()[0].songs[0].path, copy);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'the first recording');
  // not changed: not copied again
  const made = fs.statSync(copy).mtimeMs;
  assert.equal((await sc.syncCopies()).copied, 0);
  assert.equal(fs.statSync(copy).mtimeMs, made);
  // replaced on the NAS: copied again, over the same Pi copy
  fs.writeFileSync(song, 'a newer recording, and longer');
  assert.equal((await sc.syncCopies()).copied, 1);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'a newer recording, and longer');
  assert.equal(sc.items()[0].songs[0].path, copy, 'the schedule keeps its path');
  assert.deepEqual(fs.readdirSync(path.dirname(copy)), ['Om Shanti__120s.mp3'], 'no second copy');
  // the scheduler looks again every 10 minutes
  fs.writeFileSync(song, 'the third');
  sc.lastSync = Date.now() - 5 * 60000; sc.tick(); await sc.syncing;
  assert.equal(fs.readFileSync(copy, 'utf8'), 'a newer recording, and longer', '5 minutes: not yet');
  sc.lastSync = Date.now() - 11 * 60000; sc.tick(); await sc.syncing;
  assert.equal(fs.readFileSync(copy, 'utf8'), 'the third');
  // the NAS is off: the copy is all there is — it stays
  env.app.storage.mountedFor = async () => false;
  fs.writeFileSync(song, 'never seen');
  assert.equal((await sc.syncCopies()).copied, 0);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'the third');
  await env.app.stop();
});

test('desktop bug 10: “Play next” while a folder’s songs play — it goes after all of them, and plays then', async () => {
  const env = await setup();
  const { P, H } = env;
  await folderTurn(env);
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'b', 'c']);
  await H.nextAt({ id: idOf(env, 'c__300s') });                              // a song of the queue
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'c', 'b']);
  await H.add({ paths: [env.odd], how: 'next' });                            // a new song
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'odd', 'c', 'b']);
  // added or moved to a place among the folder's songs: after them too
  await H.add({ paths: [env.p1], at: P.S.current + 1 });
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'p1', 'odd', 'c', 'b']);
  await H.queueMove({ ids: [idOf(env, 'b__300s')], to: P.S.current + 2 });
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'b', 'p1', 'odd', 'c']);
  // one of the folder's own songs: right after the one playing
  const last = P.S.queue[4];
  await H.nextAt({ id: P.entryId(last) });
  assert.equal(P.S.queue[P.S.current + 1], last);
  assert.deepEqual(shape(P), ['a', 'Bhajans', 'f', 'f', 'f', 'b', 'p1', 'odd', 'c']);
  // the folder's songs play to their end, then the song put “next”
  for (let i = 0; i < 3; i++) await songEnds(env);
  assert.equal(cur(P), 'b__300s');
  await env.app.stop();
});

test('desktop bug 11: a set time that comes after “Stop after each song” stopped the music — the song that was made ready is not skipped', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.add({ paths: [env.odd] });
  H.set({ what: 'stopEach', value: true });
  await playA(env, 20);
  env.main.advance(281);
  assert.equal(await waitFor(() => cur(P) === 'b__300s' && !P.playing && !P.loading), true, 'b is made ready; the music has stopped');
  entry(env, 'odd__50s').playAt = Date.now() - 50;             // (its set time comes now)
  P.atTick();
  assert.equal(await waitFor(() => cur(P) === 'odd__50s' && P.playing), true, 'the song plays at its set time');
  assert.deepEqual(names(P), ['a__300s', 'odd__50s', 'b__300s', 'c__300s'], 'it went in before b, which has not played');
  env.main.advance(51);
  assert.equal(await waitFor(() => cur(P) === 'b__300s' && !P.playing), true, 'then b is the next one again');
  await env.app.stop();
});

test('desktop bugs 9 and 14 do not exist here: a removed folder row’s songs play on and then leave; a folder made a favourite plays as that folder, a live channel as the broadcast it streams', async () => {
  const env = await setup();
  const { P, H } = env;
  await folderTurn(env);
  const fe = P.S.queue[1];
  assert.equal((await H.fav({ path: fe.path })).ok, true);
  assert.deepEqual(P.S.favs.map(t => [t.name, t.ext]), [['Bhajans', 'FOLDER']]);
  // 9: the folder's row is taken out while its songs play
  await H.removeAt({ id: P.entryId(fe) });
  assert.deepEqual(shape(P), ['a', 'f', 'f', 'f', 'b', 'c'], 'its songs are rows of the queue: they play on');
  for (let i = 0; i < 3; i++) await songEnds(env);
  assert.deepEqual(shape(P), ['a', 'b', 'c'], 'their turn is over: they have left');
  assert.equal(cur(P), 'b__300s');
  // 14: the favourite plays as the folder it is
  P.stop(); P.clearQueue();
  assert.equal((await H.add({ paths: [P.S.favs[0].path], how: 'play' })).ok, true);
  assert.equal(await waitFor(() => P.playing && !!(P.S.queue[P.S.current] || {}).ff), true, 'a song of the folder plays');
  assert.equal(shape(P)[0], 'Bhajans');
  // a live channel: not live — nothing is saved; live — the broadcast it streams now
  let live = { error: 'not live' };
  env.app.youtube.liveNow = async () => live;
  assert.equal((await H.fav({ path: LIVE })).ok, false);
  assert.equal(P.S.favs.length, 1);
  live = { id: 'LIVEabc1234', title: 'Morning class', channel: 'BK Channel', live: true };
  assert.equal((await H.fav({ path: LIVE })).ok, true);
  assert.equal(P.S.favs[0].yt, 'LIVEabc1234');
  await env.app.stop();
});

test('desktop bug 17: removing the scheduled song that is playing — its run ends, the interrupted song is the current one again, the Schedule log says “taken out”', async () => {
  const env = await setup();
  const { P, H } = env;
  await playA(env, 20);
  await P.schedulePlay(bell(env, 'resume'), '07:00');
  assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), true);
  env.main.advance(10);
  await H.removeAt({ id: idOf(env, 'tc1__60s') });
  await settle();
  assert.equal(P.schedRun, null, 'its run is over');
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(cur(P), 'a__300s', 'the interrupted song is the current one');
  assert.equal(P.playing, false);
  assert.equal(Math.round(P.pos), 20, 'where it was');
  assert.match(await logLines(env), /⤼ taken out {4}tc1__60s.*\(removed from the queue\)/);
  P.togglePlay();
  assert.equal(await waitFor(() => P.playing && cur(P) === 'a__300s'), true, 'Play: the music goes on');
  assert.equal(position(env), 20);
  // several rows at once (the playing scheduled song among them)
  await P.schedulePlay({ id: 'two', name: 'Two', songs: [{ path: env.tc1 }, { path: env.p2 }], after: 'resume' }, '07:10');
  assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing), true);
  await H.queueMany({ ids: [idOf(env, 'tc1__60s'), idOf(env, 'p2__120s')], act: 'remove' });
  await settle();
  assert.equal(P.schedRun, null);
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(cur(P), 'a__300s');
  await env.app.stop();
});

test('desktop bug 19: a schedule turned off or deleted while its start waits — in the fade before its time, for its time, for a YouTube live — does not start', async () => {
  const env = await setup();
  const { P, H, sc } = env;
  // the music fades out for it (its songs are in the queue already)
  await playA(env, 20);
  const r = await H.scheduleSave({ item: { name: 'Murli', songs: [{ path: env.tc1 }], times: ['19:00'], repeat: 'daily', fadeBefore: 60 } });
  setClock(18, 59, 30); sc.fireDue();
  assert.equal(await waitFor(() => P.fading && !!P.schedRun), true, 'the music fades out for it');
  assert.ok(names(P).includes('tc1__60s*'));
  await H.scheduleEnable({ id: r.id, enabled: false });
  assert.equal(P.schedRun, null); assert.equal(P.fading, false);
  assert.deepEqual(names(P), ['a__300s', 'b__300s', 'c__300s']);
  assert.equal(P.playing, true, 'the music plays on'); assert.equal(cur(P), 'a__300s');
  assert.match(await logLines(env), /“Murli” at 19:00 called off before it started/);
  // nothing playing: it waits for its time — deleted meanwhile
  P.stop(); await settle();
  await H.scheduleEnable({ id: r.id, enabled: true });
  setClock(18, 59, 30, 27); sc.fireDue();
  assert.equal(await waitFor(() => !!(P.schedPreT && P.schedPreT[r.id])), true, 'it waits for its time');
  await H.scheduleDelete({ id: r.id });
  assert.deepEqual(Object.keys(P.schedPreT), []);
  await quiet(env, 700);
  assert.equal(P.schedRun, null); assert.equal(P.playing, false);
  // a YouTube live that has not begun is asked for again and again — the Scheduler is switched off meanwhile
  let live = { error: 'not live' };
  env.app.youtube.liveNow = async () => live;
  env.app.youtube.stream = async () => ({ url: 'https://live.example/LIVEabc1234.m3u8', headers: {}, duration: 0, live: true, expires: Date.now() + 3600000 });
  P.liveWaitMs = 80;
  const l = await H.scheduleSave({ item: { name: 'Live class', songs: [{ path: LIVE, name: 'BK — live' }], times: ['20:00'], ends: { '20:00': '21:00' }, repeat: 'daily' } });
  setClock(20, 0, 1, 27); sc.fireDue();
  assert.equal(await waitFor(() => !!(P.schedWaits && P.schedWaits[l.id])), true, 'it waits for the live to begin');
  await H.schedulerOn({ on: false });
  assert.deepEqual(Object.keys(P.schedWaits), []);
  live = { id: 'LIVEabc1234', title: 'Morning class', channel: 'BK Channel', live: true };
  await quiet(env, 400);
  assert.equal(P.schedRun, null, 'the live began, but nothing waits for it any more');
  assert.equal(P.playing, false);
  await env.app.stop();
});

test('desktop bug 20: one schedule’s end time does not remove a later schedule queued behind it — each stops at its own', async () => {
  const env = await setup();
  const { P } = env;
  await playA(env, 20);
  const sched = () => names(P).filter(n => n.endsWith('*'));
  await P.schedulePlay({ id: 's1', name: 'First', songs: [{ path: env.p1 }], after: 'resume' }, '07:00', { endAt: Date.now() + 900 });
  assert.equal(await waitFor(() => cur(P) === 'p1__300s' && P.playing), true);
  await P.schedulePlay({ id: 's2', name: 'Second', songs: [{ path: env.tc1 }, { path: env.p2 }], after: 'resume' }, '07:01', { endAt: Date.now() + 2600 });
  assert.deepEqual(sched(), ['p1__300s*', 'tc1__60s*', 'p2__120s*']);
  // First's end time: only its song leaves, and Second's songs start
  assert.equal(await waitFor(() => cur(P) === 'tc1__60s' && P.playing, 3000), true, 'the schedule behind it plays');
  assert.deepEqual(sched(), ['tc1__60s*', 'p2__120s*']);
  assert.equal(P.state().sched.name, 'Second');
  assert.ok(env.toasts.some(t => /^Schedule “First” ended at \d\d:\d\d$/.test(t)), env.toasts.join('\n'));
  assert.match(await logLines(env), /■ {2}“First” at 07:00 stopped at its end time .* then the next scheduled songs/);
  // Second's own end time: the run is over, the music comes back
  assert.equal(await waitFor(() => !P.schedRun && cur(P) === 'a__300s' && P.playing, 5000), true, 'at its own end time the music comes back');
  assert.deepEqual(sched(), []);
  assert.match(await logLines(env), /■ {2}“Second” at 07:01 stopped at its end time/);
  await env.app.stop();
});

test('desktop bugs 21 and 22: on another sound card — a file that can’t be played does not skip the song after it; a schedule that follows there stops at its own end time', async () => {
  const env = await setup();
  const { P } = env;
  const [bad] = makeSongs(path.join(env.app.musicDir, 'S'), ['broken__err.mp3']);
  const card = 'mock/headphones';
  await playA(env, 20);
  // 21
  await P.schedulePlay({ id: 'x', name: 'Three', songs: [{ path: env.tc1 }, { path: bad }, { path: env.p2 }], card }, '07:00');
  const sch = env.engines.sched;
  const there = (file, ms = 2000) => waitFor(() => sch.state.loaded && sch.basename === file, ms);      // (that song plays on the other card)
  assert.equal(await there('tc1__60s.mp3'), true);
  sch.advance(61);
  assert.equal(await there('p2__120s.mp3'), true, 'the song after the broken one plays');
  sch.advance(121);
  assert.equal(await waitFor(() => !P.schedAlong), true);
  assert.match(await logLines(env), /■ {2}“Three” at 07:00 finished \(on .*\) — 2 played, 1 skipped/);
  // 22: Second follows First there, and its end time comes while First still plays — only its songs leave
  await P.schedulePlay({ id: 'y1', name: 'First', songs: [{ path: env.p1 }], card }, '07:10');
  assert.equal(await there('p1__300s.mp3'), true);
  await P.schedulePlay({ id: 'y2', name: 'Second', songs: [{ path: env.tc1 }, { path: env.p2 }], card }, '07:11', { endAt: Date.now() + 500 });
  assert.deepEqual(P.schedAlong.list.map(t => t.name), ['p1__300s', 'tc1__60s', 'p2__120s']);
  await quiet(env, 800);
  assert.deepEqual(P.schedAlong.list.map(t => t.name), ['p1__300s'], 'Second’s songs have left at its end time');
  assert.equal(sch.basename, 'p1__300s.mp3', 'First plays on');
  assert.equal(P.state().schedAlong.name, 'First');
  assert.match(await logLines(env), /■ {2}“Second” at 07:11 stopped at its end time .*\(on /);
  P.schedStop(); await settle();
  assert.equal(P.schedAlong, null);
  // …and First's end time does not take Second with it: Second's songs play then
  await P.schedulePlay({ id: 'z1', name: 'First', songs: [{ path: env.p1 }], card }, '07:20', { endAt: Date.now() + 500 });
  assert.equal(await there('p1__300s.mp3'), true);
  await P.schedulePlay({ id: 'z2', name: 'Second', songs: [{ path: env.tc1 }], card }, '07:21');
  assert.equal(await there('tc1__60s.mp3', 3000), true, 'at First’s end time Second’s song starts');
  assert.deepEqual([P.state().schedAlong.name, P.state().schedAlong.time], ['Second', '07:21']);
  assert.equal(P.playing, true, 'the music was not touched');
  await env.app.stop();
});

test('desktop bug 24: “fade out before” at a time just after midnight — it comes the evening before, so the fade is not lost', async () => {
  const env = await setup();
  const { H, sc } = env;
  await H.scheduleSave({ item: { name: 'Midnight', songs: [{ path: env.tc1 }], times: ['00:00'], repeat: 'daily', fadeBefore: 30 } });
  const asked = calls(env);
  setClock(23, 58, 0); sc.fireDue(); assert.equal(asked.length, 0, 'two minutes before: not yet');
  setClock(23, 59, 40); const before = Date.now(); sc.fireDue();
  assert.equal(asked.length, 1, '20 seconds before midnight: it comes, to fade the music out');
  assert.equal(asked[0].label, '00:00'); assert.equal(asked[0].pre, 30);
  assert.ok(Math.abs(asked[0].startAt - (before + 20000)) < 300, 'its songs start at midnight itself');
  assert.deepEqual(sc.items()[0].fired, ['2026-11-27 00:00'], 'marked as the next day’s time');
  setClock(0, 0, 1, 27); sc.fireDue(); setClock(0, 1, 0, 27); sc.fireDue();
  assert.equal(asked.length, 1, 'once: not again at midnight');
  await env.app.stop();
});

test('desktop bug 26: a folder with “pass over when every song has played” and “new songs first” — the new song first, and no song of the round again', async () => {
  const { FolderQueue } = require('../server/audio/folder-queue');
  const dir = path.join(tmpDir(), 'Bhajans');
  const put = (n) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, n), 'x'); };
  ['1.mp3', '2.mp3', '3.mp3', '4.mp3', '5.mp3'].forEach(put);
  const data = {}, cfg = { data, get: (k, d) => (data[k] === undefined ? d : data[k]), set: (o) => Object.assign(data, o) };
  const fq = new FolderQueue({ cfg, exts: ['.mp3'] });
  const o = { how: 'count', n: 3, order: 'name', done: 'skip', newSongs: 'first' };
  const base = (r) => r.paths.map(p => path.basename(p));
  assert.deepEqual(base(await fq.pick(dir, o)), ['1.mp3', '2.mp3', '3.mp3']);
  assert.deepEqual(base(await fq.pick(dir, o)), ['4.mp3', '5.mp3'], 'the two that are left — never into a new round');
  assert.equal((await fq.pick(dir, o)).done, true, 'every song has played: the folder is passed over');
  put('6.mp3');                 // a new song, after every other one has played
  assert.deepEqual(base(await fq.pick(dir, o)), ['6.mp3'], 'only the new one — not two that played already with it');
  const r = await fq.pick(dir, o);
  assert.equal(r.ok, false); assert.equal(r.done, true, 'passed over again');
  // a new song while songs of the round are still to play: the new one first, then those
  put('7.mp3'); put('8.mp3'); put('9.mp3'); put('91.mp3');
  assert.deepEqual(base(await fq.pick(dir, o)), ['7.mp3', '8.mp3', '9.mp3']);
  put('0.mp3');
  assert.deepEqual(base(await fq.pick(dir, o)), ['0.mp3', '91.mp3'], 'the new one, then the one still to play — not a third that played already');
});

test('desktop bug 27, for a set time: “Stop at…” in the moment the music fades out for a song’s set time — the song still starts', async () => {
  const env = await setup();
  const { P, H } = env;
  H.set({ what: 'fadeLen', value: 2 });
  await playA(env, 20);
  entry(env, 'c__300s').playAt = Date.now() - 50;
  P.atTick();
  assert.equal(P.fading, true, 'the music fades out for it');
  const d = new Date(Date.now() + 120000), hm = hmOf(d);
  P.stopAt.put({ time: hm, kind: 'start', fade: 1, daily: true });
  const at = P.stopAt.when(P.stopAt.list.find(x => x.time === hm));
  assert.equal(P.stopAt.tick(at + 100), 'due');
  assert.equal(env.toasts.at(-1), `Stop at ${P.hmShow(hm)}: the music stops — what is due at that moment still plays`);
  assert.equal(await waitFor(() => cur(P) === 'c__300s' && P.playing, 4000), true, 'the song starts at its set time');
  await env.app.stop();
});

test('desktop bug 12 does not exist here: the queue holds copies — what is set on a queue row does not reach the library’s own song', async () => {
  const env = await setup();
  const { P, H } = env;
  assert.equal((await H.folderAdd({ path: path.join(env.app.musicDir, 'S') })).ok, true);
  assert.equal(await waitFor(() => !!P.library.track(env.a)), true, 'the song is in the library');
  await H.add({ paths: [env.a, env.b], how: 'replace' });                    // (“Play all”)
  assert.notEqual(entry(env, 'a__300s'), P.library.track(env.a));
  assert.equal(H.setAt({ ids: [idOf(env, 'b__300s')], time: inMin(30).hm }).ok, true);
  assert.ok(entry(env, 'b__300s').playAt > Date.now());
  assert.equal(P.library.track(env.b).playAt, undefined, 'the library’s song has no set time');
  // loading a saved playlist, and “play now”: copies too
  await H.add({ paths: [env.c], how: 'play' });
  assert.notEqual(entry(env, 'c__300s'), P.library.track(env.c));
  await env.app.stop();
});
