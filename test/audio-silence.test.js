// Skip the silence at the start and the end of songs (1.3.0, from the BK Audio Player; off until it is turned on): ffmpeg's
// silencedetect over the first and last 40 s of a file (silence.js — here with a pretend ffmpeg), each file measured
// once and remembered in silence.json; a song from the start begins at its first sound, and has ended when only
// silence is left (moving into that silence: this time it plays to the file's end). Files only — not YouTube, live, video.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, tmpDir } = require('./audio-helpers');
const { parse, leadOf, trailOf, analyse, Silence } = require('../server/audio/silence');

// what ffmpeg writes (stderr) for a part of a file
const ff = (dur, events, time) => [
  `Input #0, mp3, from 'x.mp3':`, `  Duration: 00:0${Math.floor(dur / 60)}:${String((dur % 60).toFixed(2)).padStart(5, '0')}, start: 0.000000, bitrate: 128 kb/s`,
  ...events.map(([k, v]) => `[silencedetect @ 0x1] silence_${k}: ${v}${k === 'end' ? ' | silence_duration: 1' : ''}`),
  `size=N/A time=00:00:${String(time.toFixed(2)).padStart(5, '0')} bitrate=N/A speed= 300x`,
].join('\n');

test('reading ffmpeg: the silence before the first sound and after the last one', () => {
  const head = ff(200, [['start', 0], ['end', 2.5], ['start', 30], ['end', 31]], 40);
  assert.equal(parse(head).dur, 200);
  assert.equal(leadOf(head), 2.5);
  assert.equal(leadOf(ff(200, [['start', 0.5], ['end', 2]], 40)), 0, 'sound first: no silence to skip');
  assert.equal(leadOf(ff(200, [['start', 0]], 40)), 0, 'nothing but silence in the part looked at: left alone');
  const tail = ff(200, [['start', 10], ['end', 11], ['start', 36]], 40);
  assert.equal(trailOf(tail), 4);
  assert.equal(trailOf(ff(200, [['start', 10], ['end', 12]], 40)), 0, 'sound after the last silence');
});

test('analyse: the head and the tail (a short file is heard once); almost no sound at all: nothing skipped', async () => {
  const calls = [];
  const run = (args) => { calls.push(args); return args.includes('-sseof') ? ff(200, [['start', 35]], 40) : ff(200, [['start', 0], ['end', 1.5]], 40); };
  assert.deepEqual(await analyse('/m/a.mp3', run), { a: 1.5, b: 5, d: 200 });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('-t') && calls[0].includes('silencedetect=noise=-50dB:d=0.3'));
  calls.length = 0;
  const short = () => { calls.push(1); return ff(20, [['start', 0], ['end', 1], ['start', 18]], 20); };
  assert.deepEqual(await analyse('/m/s.mp3', short), { a: 1, b: 2, d: 20 });
  assert.equal(calls.length, 1, 'a file shorter than 40 s is heard once');
  assert.deepEqual(await analyse('/m/q.mp3', () => ff(8, [['start', 0], ['end', 2], ['start', 3]], 8)), { a: 0, b: 0, d: 8 });
  assert.equal(await analyse('/m/none.mp3', () => ''), null, 'no ffmpeg: nothing known');
});

test('each file is measured once and remembered (silence.json); a changed file is measured again', async () => {
  const dir = tmpDir('sil');
  const f = path.join(dir, 'a.mp3'); fs.writeFileSync(f, 'x');
  const run = (args) => (args.includes('-sseof') ? ff(200, [['start', 37]], 40) : ff(200, [['start', 0], ['end', 2]], 40));
  const s = new Silence({ dataDir: dir, run, saveMs: 10 });
  assert.deepEqual(await s.get(f), { a: 2, b: 3 });
  assert.deepEqual(await s.get(f), { a: 2, b: 3 });
  assert.equal(s.jobs, 1);
  assert.equal(await s.get('https://example.com/x.mp3'), null);
  assert.equal(await s.get(path.join(dir, 'gone.mp3')), null);
  await s.save();
  const s2 = new Silence({ dataDir: dir, run });
  assert.deepEqual(await s2.get(f), { a: 2, b: 3 });
  assert.equal(s2.jobs, 0, 'remembered from silence.json');
  fs.writeFileSync(f, 'xx');
  await s2.get(f);
  assert.equal(s2.jobs, 1, 'changed: measured again');
});

async function setup() {
  const env = await makeApp();
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__60s.mp3', 'b__60s.mp3', 'c__60s.mp3']);
  await env.H.add({ paths: env.files });
  env.asked = [];
  env.P.silence = { get: async (p) => { env.asked.push(path.basename(p)); return { a: 3, b: 5 }; } };
  env.log = []; env.P.playLog = { write: (l) => { env.log.push(...[].concat(l)); return Promise.resolve(); } };
  env.toasts = []; env.P.on('toast', t => env.toasts.push(t.msg));
  return env;
}
const cur = (P) => (P.S.queue[P.S.current] || {}).name;

test('off: nothing is measured or skipped; on: a song starts at its first sound and ends at its last (the next is measured ahead)', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle();
  assert.equal(env.asked.length, 0);
  assert.equal(P.main.state.position, 0);
  await H.set({ what: 'trimSilence', value: true });
  assert.equal(env.toasts.pop(), 'Skip silence at the start and end of songs: on');
  assert.equal((await H.settings()).trimSilence, true);
  assert.equal(P.state().trimSilence, true);
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle(); await settle();
  assert.ok(Math.abs(P.main.state.position - 2.88) < 0.01, `from its first sound (${P.main.state.position})`);
  assert.ok(env.asked.includes('b__60s.mp3'), 'the next song is measured ahead of its turn');
  env.main.advance(52); await settle();
  assert.equal(cur(P), 'a__60s', 'still sound');
  env.main.advance(0.6); await settle(); await settle();
  assert.equal(cur(P), 'b__60s', 'only silence was left: it has ended');
  assert.equal(P.playing, true);
  assert.ok(env.log.some(l => l.startsWith('♪ “a__60s”') && l.endsWith('played to the end')), env.log.join('\n'));
  // moving into the silence at its end: this time it plays to the file's end
  P.seek(57); env.main.advance(1); await settle();
  assert.equal(cur(P), 'b__60s');
  env.main.advance(3); await settle(); await settle();
  assert.equal(cur(P), 'c__60s');
  await H.set({ what: 'trimSilence', value: false });
  assert.equal(P.trimTail(), 0);
  await env.app.stop();
});

test('Between songs › fade: the fade-out is aimed at the song’s last sound, not at the end of the file', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'transition', value: 'fade5' });
  await H.set({ what: 'trimSilence', value: true });
  await H.playAt({ id: P.entryId(P.S.queue[0]) }); await settle(); await settle();
  assert.ok(P.trimTail() > 4, `the silence at its end is skipped (${P.trimTail()})`);
  const last = 60 - P.trimTail();                   // (where it ends: its last sound)
  P.seek(last - 2.5); env.main.advance(0.01); await settle();
  P.transitionTick();
  assert.ok(P.tGain > 0.4 && P.tGain < 0.6, `half way through the fade (${P.tGain})`);
  await env.app.stop();
});

test('only songs from files: not YouTube, live streams, videos or folder entries; Loop one goes back to its first sound', async () => {
  const env = await setup();
  const { P, H } = env;
  await H.set({ what: 'trimSilence', value: true });
  const a = P.S.queue[0];
  assert.equal(P.trimFor(a), true);
  assert.equal(P.trimFor({ ...a, yt: 'abc' }), false);
  assert.equal(P.trimFor({ ...a, live: true }), false);
  assert.equal(P.trimFor({ ...a, ext: 'mp4', video: true }), false);
  assert.equal(P.trimFor({ kind: 'folder', name: 'F', path: 'bkfolder:{}' }), false);
  assert.equal(P.trimFor({ ...a, path: 'https://x/y.mp3' }), false);
  await H.set({ what: 'loop', value: 'one' });
  await H.playAt({ id: P.entryId(a) }); await settle(); await settle();
  env.main.advance(53); await settle();
  assert.equal(cur(P), 'a__60s');
  assert.ok(P.main.state.position < 5, `Loop one: from its first sound again (${P.main.state.position})`);
  await env.app.stop();
});

test('a check that was cut off (the limit, an ffmpeg that failed) is not kept as an answer: it is made again', async () => {
  const { EventEmitter } = require('events');
  // like ffmpeg: it says something, then closes with a code (null: it was ended by a signal)
  const child = (text, code) => { const p = new EventEmitter(); p.stderr = new EventEmitter(); p.stdout = new EventEmitter(); p.kill = () => {};
    setImmediate(() => { p.stderr.emit('data', text); setImmediate(() => p.emit('close', code)); }); return p; };
  const head = '  Duration: 00:03:20.00, start: 0.000000\n[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 1.5 | silence_duration: 1.5\n';
  // the end is cut off just after a pause began: it looks like silence up to the end of the song
  const cut = '  Duration: 00:03:20.00, start: 0.000000\n[silencedetect @ 0x1] silence_start: 12\n';
  assert.equal(await analyse('/m/a.mp3', (args) => (args.includes('-sseof') ? child(cut, null) : child(head, 0))), null, 'ended by the limit');
  assert.equal(await analyse('/m/a.mp3', (args) => (args.includes('-sseof') ? child(cut, 1) : child(head, 0))), null, 'ffmpeg failed');
  assert.equal(await analyse('/m/a.mp3', () => child(head, null)), null, 'the beginning was cut off');
  // nothing is remembered: the next time it is measured again, and that answer is kept
  const dir = tmpDir('bksil'), file = path.join(dir, 'a.mp3'); fs.writeFileSync(file, 'x');
  let bad = true;
  const s = new Silence({ dataDir: dir, run: (args) => (args.includes('-sseof') ? child(bad ? cut : head, bad ? null : 0) : child(head, 0)) });
  assert.equal(await s.get(file), null);
  bad = false;
  const r = await s.get(file);
  assert.ok(r && r.a === 1.5, JSON.stringify(r));
  await s.get(file);
  assert.equal(s.jobs, 2, 'measured twice in all: the good answer is kept');
  await s.close();
});
