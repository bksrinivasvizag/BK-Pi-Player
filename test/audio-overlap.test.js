// The overlap warning (1.3.0, from the BK Audio Player; Settings › Scheduler, off until it is turned on): saving a schedule
// that runs into another on the same days and the same sound card (or into one of its own times) asks first —
// scheduleSave answers { ok:false, confirm:true, overlap } and saves only with force. Lengths: its end time, else its
// songs (4 minutes for a song not measured yet — then "about").
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs } = require('./audio-helpers');

async function setup() {
  const env = await makeApp({ schedNow: () => new Date(2026, 10, 26, 8, 0, 0) });
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__300s.mp3', 'b__300s.mp3']);
  env.P.durations.set(env.files[0], 600);          // a: 10 minutes; b: not measured (4 minutes, "about")
  return env;
}
const item = (env, x) => ({ name: 'Murli', songs: [{ path: env.files[0] }], times: ['07:00'], repeat: 'daily', ...x });

test('off: saved as before; on: an overlap is asked about first, and saved with force', async () => {
  const env = await setup();
  const { H } = env;
  assert.equal((await H.scheduleSave({ item: item(env) })).ok, true);
  assert.equal((await H.scheduleSave({ item: item(env, { name: 'Class', times: ['07:05'] }) })).ok, true, 'off: no warning');
  await H.set({ what: 'schedOverlapWarn', value: true });
  assert.equal((await H.settings()).schedOverlapWarn, true);
  const r = await H.scheduleSave({ item: item(env, { name: 'Song', songs: [{ path: env.files[1] }], times: ['07:08'] }) });
  assert.equal(r.ok, false); assert.equal(r.confirm, true);
  assert.equal(r.overlap.length, 2, 'it runs into both');
  const m = r.overlap.find(o => o.name === 'Murli');
  assert.deepEqual({ time: m.time, end: m.end, about: m.about, otherTime: m.otherTime, otherEnd: m.otherEnd, otherAbout: m.otherAbout, own: m.own },
    { time: '07:08', end: '07:12', about: true, otherTime: '07:00', otherEnd: '07:10', otherAbout: false, own: false });
  assert.equal(m.text, '07:08–about 07:12 runs into “Murli” (07:00–07:10)');
  assert.equal(env.app.scheduler.items().length, 2, 'not saved');
  const f = await H.scheduleSave({ item: item(env, { name: 'Song', songs: [{ path: env.files[1] }], times: ['07:08'] }), force: true });
  assert.equal(f.ok, true);
  assert.equal(env.app.scheduler.items().length, 3);
  await env.app.stop();
});

test('what counts: the same days and the same card; its own times; an end time; off or disabled schedules do not', async () => {
  const env = await setup();
  const { H } = env, sc = env.app.scheduler;
  await H.scheduleSave({ item: item(env, { repeat: 'days', days: [1, 3] }) });                // Mon, Wed 07:00–07:10
  await H.set({ what: 'schedOverlapWarn', value: true });
  const ov = (x) => sc.overlaps(sc.check(item(env, x)).item);
  assert.equal(ov({ repeat: 'days', days: [2, 4], times: ['07:05'] }).length, 0, 'other days');
  assert.equal(ov({ repeat: 'days', days: [3], times: ['07:05'] }).length, 1, 'a day in common');
  assert.equal(ov({ repeat: 'date', date: '2026-11-25', times: ['07:05'] }).length, 1, 'a Wednesday');
  assert.equal(ov({ repeat: 'date', date: '2026-11-26', times: ['07:05'] }).length, 0, 'a Thursday');
  assert.equal(ov({ times: ['07:10'] }).length, 0, 'starting as the other ends');
  assert.equal(ov({ times: ['06:55'], ends: { '06:55': '07:01' } }).length, 1, 'its end time runs into it');
  assert.equal(ov({ times: ['07:05'], card: 'hw:CARD=Other,DEV=0' }).length, 0, 'another sound card plays alongside');
  const own = ov({ times: ['07:00', '07:05'], repeat: 'daily' });
  assert.ok(own.some(o => o.own && o.text === '07:00–07:10 runs into its own time 07:05–07:15'), JSON.stringify(own));
  await H.scheduleEnable({ id: sc.items()[0].id, enabled: false });
  assert.equal(ov({ repeat: 'days', days: [3], times: ['07:05'] }).length, 0, 'a schedule turned off');
  // a disabled schedule being saved is not asked about
  assert.equal((await H.scheduleSave({ item: item(env, { times: ['07:00', '07:05'], enabled: false }) })).ok, true);
  await env.app.stop();
});
