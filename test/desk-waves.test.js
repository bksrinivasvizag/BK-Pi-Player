// The waveform on the time bar (the desktop player's report of 26 December 2026, part 1.10) and the level meters (1.11)
// on the Pi. The Pi does the work (server/audio/waves.js: ffmpeg reads a song once, behind everything else, and keeps 600
// numbers); the page only draws (audio/web/meters.js). Both are off until a page switches them on in Settings › Show /
// hide › Player. ffmpeg is a pretend one here; the page's code is run with stand-ins for the page (no browser).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { Waves, makeWaves, behind, PARTS, NONE } = require('../server/audio/waves');
const { makeApp, makeSongs, tmpDir, settle, wait } = require('./audio-helpers');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings (a plain `git archive` on Windows) must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const until = async (cond, ms = 4000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('waited too long'); await wait(5); } };
const waveFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.wave')) : []);

// a pretend ffmpeg: `secs` seconds of sound as ffmpeg gives it (8 kHz, 16 bit, mono), growing louder to its end.
// o: secs, code (how it ends), gate: (child) → a promise it waits for before it gives any sound, flat: the same loudness
// all through (quick to make: for hours of sound)
function pretend(o = {}) {
  const runs = [];
  const run = (args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.signals = []; c.args = args;
    let ended = false;
    const end = (code) => { if (ended) return; ended = true; c.emit('close', code); };
    c.kill = (sig) => { c.signals.push(sig); if (sig === 'SIGKILL') setImmediate(() => end(null)); return true; };
    runs.push(c);
    setImmediate(async () => {
      if (o.gate) await o.gate(c);
      const total = Math.round((o.secs ?? 30) * 8000), piece = 80000;
      const same = o.flat ? Buffer.alloc(piece * 2, 0x20) : null;
      for (let at = 0, k = 0; at < total && !ended; at += piece, k++) {
        const n = Math.min(piece, total - at);
        let b = same && n === piece ? same : Buffer.alloc(n * 2);
        if (!o.flat) for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(30000 * (at + i) / total) * (i & 1 ? -1 : 1), i * 2);
        if (k % 2) { c.stdout.emit('data', b.subarray(0, 1)); b = b.subarray(1); }      // (a piece cut in the middle of a number)
        c.stdout.emit('data', b);
        if (k % 8 === 7) await new Promise((r) => setImmediate(r));
      }
      end(o.code ?? 0);
    });
    return c;
  };
  run.runs = runs;
  return run;
}
function place(names = ['a.mp3']) {
  const dir = tmpDir('bkp-waves');
  return { dir: path.join(dir, 'waves'), songs: makeSongs(path.join(dir, 'music'), names) };
}

// ================= the 600 numbers =================
test('the shape: 600 numbers, the loudest part is 255, quiet parts are lifted a little, silence is 0', () => {
  const rising = Waves.shape(Array.from({ length: 2400 }, (_x, i) => i + 1));
  assert.equal(rising.length, 600); assert.equal(PARTS, 600);
  assert.equal(rising[599], 255, 'measured against the loudest of the song');
  assert.ok(rising[149] > 64 && rising[149] < 100, `a quarter as loud shows as a third (${rising[149]})`);
  for (let i = 1; i < 600; i++) assert.ok(rising[i] >= rising[i - 1]);
  assert.ok(Waves.shape(new Array(900).fill(0)).every((v) => v === 0), 'a silent song');
  // a short song: fewer values than numbers — every number still gets one
  const short = Waves.shape(Array.from({ length: 30 }, (_x, i) => (i < 15 ? 1000 : 4000)));
  assert.equal(short.length, 600); assert.ok(short[0] > 0 && short[0] < 255); assert.equal(short[599], 255);
});

// ================= read once, kept on the card =================
test('ffmpeg reads the song once — 8 kHz, mono, one thread — and the 600 numbers are kept: nothing is read the next time', async () => {
  const { dir, songs: [song] } = place();
  const run = pretend({ secs: 60 });
  const w = new Waves({ dir, run, tickMs: 5 });
  const b = await w.get(song);
  assert.equal(b.length, 600);
  assert.equal(b[599], 255); assert.ok(b[0] < b[300] && b[300] < b[599], 'the song grows louder: so does its shape');
  const a = run.runs[0].args, after = (k) => a[a.indexOf(k) + 1];
  assert.equal(after('-ar'), '8000', '8000 times a second'); assert.equal(after('-ac'), '1', 'mono'); assert.equal(after('-threads'), '1', 'one thread');
  assert.equal(after('-i'), song); assert.equal(after('-f'), 's16le'); assert.equal(a[a.length - 1], '-');
  assert.equal(after('-t'), String(4 * 3600 + 60), 'never more than a little over four hours is read');
  assert.ok(a.includes('-vn'), 'the sound only (a video file plays as sound on the Pi)');
  // kept: one file of 600 bytes
  const files = waveFiles(dir);
  assert.equal(files.length, 1); assert.equal(fs.statSync(path.join(dir, files[0])).size, 600);
  // asked again — and by a player that was started again: read from the card, ffmpeg does not run
  assert.deepEqual([...(await w.get(song))], [...b]);
  const w2 = new Waves({ dir, run, tickMs: 5 });
  assert.deepEqual([...(await w2.get(song))], [...b]);
  assert.equal(run.runs.length, 1); assert.equal(w.reads + w2.reads, 1);
  // a link (YouTube, a live stream) is never given to ffmpeg; without a folder nothing is read (it could not be kept)
  assert.equal(await w.get('https://www.youtube.com/watch?v=abcdefghijk'), null);
  assert.equal(await new Waves({ dir: '', run }).get(song), null);
  assert.equal(await w.get(path.join(path.dirname(song), 'gone.mp3')), null, 'a song that is not there');
  assert.equal(run.runs.length, 1);
});

test('a replaced file — another size or another date — is read again', async () => {
  const { dir, songs: [song] } = place();
  const run = pretend({ secs: 20 });
  const w = new Waves({ dir, run, tickMs: 5 });
  assert.equal((await w.get(song)).length, 600);
  fs.writeFileSync(song, 'another recording under the same name');
  assert.equal((await w.get(song)).length, 600);
  assert.equal(run.runs.length, 2, 'another size');
  fs.utimesSync(song, new Date('2024-01-02T03:04:05Z'), new Date('2024-01-02T03:04:05Z'));
  assert.equal((await w.get(song)).length, 600);
  assert.equal(run.runs.length, 3, 'another date');
  await w.get(song);
  assert.equal(run.runs.length, 3);
});

// ================= the music comes first =================
test('one song at a time; of those that wait only the newest is read; two pages get one reading', async () => {
  const { dir, songs: [A, B, C] } = place(['a.mp3', 'b.mp3', 'c.mp3']);
  const gates = [], run = pretend({ secs: 10, gate: () => new Promise((r) => gates.push(r)) });
  const w = new Waves({ dir, run, tickMs: 5 });
  const a = w.get(A), a2 = w.get(A);
  assert.equal(a, a2, 'the same song asked by two pages: one answer');
  await until(() => gates.length === 1);
  const b = w.get(B);
  await until(() => w.waiter);                         // (b waits for its turn: both asked at the same moment, the disk may answer for c first)
  const c = w.get(C), c2 = w.get(C);
  assert.equal(c, c2);
  assert.equal(await b, null, 'skipped past: the song asked for after it took its place');
  await wait(40);
  assert.equal(run.runs.length, 1, 'the second waits until the first is done');
  gates[0]();
  assert.equal((await a).length, 600);
  await until(() => gates.length === 2);
  gates[1]();
  assert.equal((await c).length, 600);
  assert.deepEqual(run.runs.map((r) => path.basename(r.args[r.args.indexOf('-i') + 1])), ['a.mp3', 'c.mp3'], 'b was never read');
  assert.equal(waveFiles(dir).length, 2);
});

test('not while the player opens a song: a reading does not start then, and one that runs is stopped where it is until the song plays', async () => {
  const { dir, songs: [song, other] } = place(['a.mp3', 'b.mp3']);
  let busy = true, open = null;
  const run = pretend({ secs: 10, gate: () => new Promise((r) => { open = r; }) });
  const w = new Waves({ dir, run, busy: () => busy, tickMs: 5, canHold: true });
  const p = w.get(song);
  await wait(80);
  assert.equal(run.runs.length, 0, 'the player opens a song: ffmpeg is not started');
  busy = false;
  await until(() => run.runs.length === 1 && open);
  const c = run.runs[0];
  await wait(30); assert.deepEqual(c.signals, [], 'the way is free: it reads');
  busy = true; await until(() => c.signals.length === 1);
  assert.deepEqual(c.signals, ['SIGSTOP'], 'the next song is opened: ffmpeg stops where it is');
  await wait(40); assert.deepEqual(c.signals, ['SIGSTOP'], 'once');
  busy = false; await until(() => c.signals.length === 2);
  assert.deepEqual(c.signals, ['SIGSTOP', 'SIGCONT'], 'the song plays: it goes on');
  open();
  assert.equal((await p).length, 600, 'and what it read is whole');
  // a Windows PC (the tests, trying the server): every signal ends a program there — none is sent
  busy = false; open = null;
  const w2 = new Waves({ dir, run, busy: () => busy, tickMs: 5, canHold: false });
  const p2 = w2.get(other);
  await until(() => run.runs.length === 2 && open);
  busy = true; await wait(40); busy = false;
  assert.deepEqual(run.runs[1].signals, []);
  open();
  assert.equal((await p2).length, 600);
});

test('ffmpeg is started behind everything else: ionice “idle” for the drive, nice 19 for the processor', () => {
  assert.deepEqual(behind('linux', () => true), ['ionice', '-c', '3', 'nice', '-n', '19']);
  assert.deepEqual(behind('linux', (n) => n === 'nice'), ['nice', '-n', '19'], 'a Pi without ionice');
  assert.deepEqual(behind('linux', () => false), []);
  assert.deepEqual(behind('win32', () => true), [], 'a PC: ffmpeg by itself, at the lowest priority the system gives');
  const src = read('server/audio/waves.js');
  assert.match(src, /const cmd = \[\.\.\.wrap, process\.env\.BKP_FFMPEG \|\| 'ffmpeg', \.\.\.args\];/);
  assert.match(src, /os\.setPriority\(p\.pid, 19\)/);
});

// ================= no shape =================
test('a video file gets no shape: by the player\'s own list of video types, nothing of it is read', async () => {
  const media = require('../server/audio/media');
  const types = [...media.VIDEO_EXT];
  assert.ok(types.includes('.mp4') && types.includes('.mkv') && types.length >= 9);
  const names = [...types.map((e, i) => `film${i}__60s${e}`), 'FILM__60s.MP4', 'song__60s.mp3', 'talk__60s.webm'];
  const { dir, songs } = place(names);
  const run = pretend({ secs: 60 });
  const w = new Waves({ dir, run, tickMs: 5 });
  for (const f of songs.slice(0, types.length + 1)) assert.equal(await w.get(f), null, path.basename(f));
  assert.equal(run.runs.length, 0, 'ffmpeg never ran'); assert.equal(waveFiles(dir).length, 0, 'and nothing is kept for them');
  assert.equal(fs.existsSync(dir), false, 'not even the folder');
  // a song beside them, and a .webm (sound, unless the player found a picture in it — the request looks at that): read as before
  assert.equal((await w.get(songs[songs.length - 2])).length, 600);
  assert.equal((await w.get(songs[songs.length - 1])).length, 600);
  assert.equal(run.runs.length, 2);
  assert.match(read('server/audio/waves.js'), /isUrl\(p\) \|\| media\.isVideoExt\(p\)\) return Promise\.resolve\(null\);/);
});

test('over 4 hours: no shape — a known length is not read at all, an unknown one is stopped at 4 hours and not read again', async () => {
  const { dir, songs: [song, long] } = place(['a.mp3', 'long.mp3']);
  const run = pretend({ secs: 4 * 3600 + 300, flat: true });
  // its length is known (5 hours): ffmpeg is not started
  const w = new Waves({ dir, run, tickMs: 5, lengthOf: (p) => (p === song ? 5 * 3600 : 0) });
  assert.equal(await w.get(song), null);
  assert.equal(run.runs.length, 0); assert.equal(waveFiles(dir).length, 0);
  // not known: the reading is ended when it passes 4 hours, and that is remembered
  assert.equal(await w.get(long), null);
  assert.equal(run.runs.length, 1); assert.deepEqual(run.runs[0].signals, ['SIGKILL']);
  const files = waveFiles(dir);
  assert.equal(files.length, 1); assert.deepEqual([...fs.readFileSync(path.join(dir, files[0]))], [...NONE], 'a mark, not 600 numbers');
  assert.equal(await w.get(long), null);
  assert.equal(await new Waves({ dir, run, tickMs: 5 }).get(long), null);
  assert.equal(run.runs.length, 1, 'not read again');
});

test('a song that cannot be read: no shape, nothing kept, and not tried again at once; under a second of sound: no shape, kept', async () => {
  const { dir, songs: [bad, cut, blip] } = place(['bad.mp3', 'cut.mp3', 'blip.mp3']);
  const broken = pretend({ secs: 0, code: 1 });
  const w = new Waves({ dir, run: broken, tickMs: 5 });
  assert.equal(await w.get(bad), null);
  assert.equal(await w.get(bad), null);
  assert.equal(broken.runs.length, 1, 'not tried again for ten minutes');
  assert.equal(waveFiles(dir).length, 0);
  // a reading that broke off (a NAS that went away): the part read is not kept as the whole song
  const part = pretend({ secs: 30, code: 1 });
  const w2 = new Waves({ dir, run: part, tickMs: 5, lengthOf: () => 300 });
  assert.equal(await w2.get(cut), null);
  assert.equal(waveFiles(dir).length, 0);
  // half a second of sound: nothing to draw — kept as that
  const short = pretend({ secs: 0.5 });
  const w3 = new Waves({ dir, run: short, tickMs: 5 });
  assert.equal(await w3.get(blip), null); assert.equal(await w3.get(blip), null);
  assert.equal(short.runs.length, 1);
  assert.equal(waveFiles(dir).length, 1);
  // ffmpeg is not there at all
  const w4 = new Waves({ dir, run: () => { throw new Error('spawn ffmpeg ENOENT'); }, tickMs: 5 });
  assert.equal(await w4.get(bad), null);
});

test('at most 4000 songs are kept (here: 5) — before one more would be, the oldest go', async () => {
  const names = Array.from({ length: 9 }, (_x, i) => `s${i}.mp3`);
  const { dir, songs } = place(names);
  const run = pretend({ secs: 5 });
  const w = new Waves({ dir, run, tickMs: 5, keep: 5 });
  assert.equal(require('../server/audio/waves').KEEP, 4000);
  const fileOf = (p) => path.basename(w.fileOf(p, fs.statSync(p)));
  let most = 0;
  for (let i = 0; i < songs.length; i++) {
    assert.equal((await w.get(songs[i])).length, 600);
    // (each a minute older than the next, as if they were played on other days)
    fs.utimesSync(path.join(dir, fileOf(songs[i])), new Date(Date.now() - (100 - i) * 60000), new Date(Date.now() - (100 - i) * 60000));
    most = Math.max(most, waveFiles(dir).length);
  }
  assert.ok(most <= 5, `never more than 5 files (${most})`);
  const left = new Set(waveFiles(dir));
  assert.ok(left.has(fileOf(songs[8])) && left.has(fileOf(songs[7])), 'the newest stay');
  assert.ok(!left.has(fileOf(songs[0])) && !left.has(fileOf(songs[1])), 'the oldest went');
  // a shape that is used again moves to the back of the line
  const usedAgain = [...left].map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)[0];
  const song = songs.find((s) => path.join(dir, fileOf(s)) === usedAgain);
  const before = fs.statSync(usedAgain).mtimeMs;
  assert.equal((await w.get(song)).length, 600);
  await until(() => fs.statSync(usedAgain).mtimeMs > before + 1000);
});

test('the audio player switched off: a reading that runs is ended, and nothing is asked of ffmpeg after it', async () => {
  const { dir, songs: [A, B] } = place(['a.mp3', 'b.mp3']);
  let open = null;
  const run = pretend({ secs: 10, gate: () => new Promise((r) => { open = r; }) });
  const w = new Waves({ dir, run, tickMs: 5 });
  const a = w.get(A);
  await until(() => !!open);
  const b = w.get(B);
  w.close();
  assert.equal(await b, null);
  assert.equal(await a, null);
  assert.deepEqual(run.runs[0].signals, ['SIGKILL']);
  assert.equal(await w.get(A), null);
  assert.equal(run.runs.length, 1); assert.equal(waveFiles(dir).length, 0);
});

// ================= the Pi's request =================
function post(port, name, key, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/q/${name}?k=${key}`, headers: { 'Content-Type': 'application/json' } }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { reject(e); } });
    });
    r.on('error', reject); r.end(JSON.stringify(body || {}));
  });
}
async function appWith(run, opts = {}) {
  const env = await makeApp(opts);
  const A = env.app.merged.audio;
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['one__60s.mp3', 'two__60s.mp3']);
  await env.H.add({ paths: env.files });
  env.waves = A.ctx.waves = makeWaves(A.ctx, { run, tickMs: 5, settle: 60 });
  env.play = async (i) => { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[i]) }); await settle(); };
  return env;
}

test('the request “wave”: the shape of the song that is on — 600 numbers as base64 — and of no other', async () => {
  const run = pretend({ secs: 60 });
  const env = await appWith(run);
  const [one, two] = env.files;
  assert.deepEqual(await env.H.wave({ path: one }), { ok: true, wave: '' }, 'nothing is on');
  await env.play(0);
  const r = await env.H.wave({ path: one });
  assert.equal(r.ok, true);
  const b = Buffer.from(r.wave, 'base64');
  assert.equal(b.length, 600); assert.equal(b[599], 255);
  assert.equal(run.runs.length, 1);
  // kept in the audio data folder
  assert.equal(env.waves.dir, path.join(env.app.dataDir, 'waves'));
  assert.equal(waveFiles(env.waves.dir).length, 1);
  // another song than the one that is on, a file outside the queue, nonsense: no shape, nothing is read
  assert.deepEqual(await env.H.wave({ path: two }), { ok: true, wave: '' });
  assert.deepEqual(await env.H.wave({ path: path.join(env.root, 'data', 'config.json') }), { ok: true, wave: '' });
  assert.deepEqual(await env.H.wave({}), { ok: true, wave: '' });
  assert.deepEqual(await env.H.wave({ path: 5 }), { ok: true, wave: '' });
  assert.equal(run.runs.length, 1);
  // the next song: its own shape
  await env.play(1);
  assert.equal(Buffer.from((await env.H.wave({ path: two })).wave, 'base64').length, 600);
  assert.equal(run.runs.length, 2);
  await env.app.stop();
});

test('the request “wave”: not for YouTube, a live stream, a video or a folder\'s row; a song over 4 hours is not read', async () => {
  const run = pretend({ secs: 60 });
  const env = await appWith(run);
  const P = env.P, [one] = env.files;
  await env.play(0);
  const cur = P.S.queue[P.S.current];
  // (video: a file the player has marked as one — a .webm it found a picture in)
  for (const [k, v] of [['yt', 'abcdefghijk'], ['live', true], ['video', true], ['kind', 'folder']]) {
    cur[k] = v;
    assert.deepEqual(await env.H.wave({ path: one }), { ok: true, wave: '' }, k);
    delete cur[k];
  }
  // a link, as a stream's path is
  const was = cur.path; cur.path = 'https://example.com/live.m3u8';
  assert.deepEqual(await env.H.wave({ path: cur.path }), { ok: true, wave: '' });
  cur.path = was;
  // its length is known to the player: 5 hours
  P.durations.set(one, 5 * 3600);
  assert.deepEqual(await env.H.wave({ path: one }), { ok: true, wave: '' });
  // a video file in the queue, playing (the Pi plays its sound): the player's state calls it a video, and it gets no shape
  const [film] = makeSongs(path.join(env.app.musicDir, 'S'), ['film__60s.mp4']);
  await env.H.add({ paths: [film] });
  const at = P.S.queue.findIndex((t) => t.path === film);
  assert.ok(at >= 0, 'the player takes video files (their sound)');
  await env.play(at);
  assert.equal(P.S.queue[P.S.current].path, film);
  assert.equal(P.rTrack(P.S.queue[at]).video, true, 'as the pages are told');
  assert.deepEqual(await env.H.wave({ path: film }), { ok: true, wave: '' });
  assert.equal(run.runs.length, 0, 'ffmpeg never ran');
  await env.app.stop();
});

test('the Pi reads a shape only when the player is not opening a song, and not in the first moments after one started', async () => {
  const run = pretend({ secs: 60 });
  const env = await appWith(run);
  const P = env.P, [one] = env.files;
  await wait(80);                                    // (the moments after the shapes were made ready)
  assert.equal(env.waves.busy(), false);
  P.loading = true; assert.equal(env.waves.busy(), true, 'a song is being opened');
  P.loading = false; assert.equal(env.waves.busy(), false);
  await env.play(0);
  assert.equal(env.waves.busy(), true, 'it has just started (two seconds on the Pi; 60 ms here)');
  const asked = env.H.wave({ path: one });
  await wait(25); assert.equal(run.runs.length, 0, 'ffmpeg waits');
  assert.equal(Buffer.from((await asked).wave, 'base64').length, 600);
  assert.equal(env.waves.busy(), false);
  // pre-listen opens a song on the other card: the same
  env.cue.emit('loaded', 10); assert.equal(env.waves.busy(), true);
  const src = read('server/audio/waves.js');
  assert.match(src, /const SETTLE = 2000;/);
  assert.match(src, /busy: \(\) => !!P\.loading \|\| Date\.now\(\) - opened < settle/);
  await env.app.stop();
});

test('nothing of the waveform is there until a page asks: no part made, no folder, no ffmpeg — and asking pushes no state', async () => {
  const env = await makeApp({ listen: true });
  const A = env.app.merged.audio, key = env.app.merged.ctx.getKey();
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['one__60s.mp3']);
  await env.H.add({ paths: env.files });
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle();
  assert.equal(A.ctx.waves, undefined, 'not made');
  assert.equal(fs.existsSync(path.join(env.app.dataDir, 'waves')), false);
  assert.equal(env.main.listenerCount('loaded'), 1, 'only the player listens to its engine');
  // the first request makes it (here with a pretend ffmpeg put in its place)
  const src = read('server/audio/handlers.js');
  assert.match(src, /wave: \(p\) => \(ctx\.waves \|\| \(ctx\.waves = require\('\.\/waves'\)\.makeWaves\(ctx\)\)\)\.ask\(p\),/);
  const run = pretend({ secs: 60 });
  A.ctx.waves = makeWaves(A.ctx, { run, tickMs: 5, settle: 0 });
  const r = await post(env.app.port, 'wave', key, { path: env.files[0] });
  assert.equal(r.ok, true); assert.equal(Buffer.from(r.wave, 'base64').length, 600);
  assert.equal(run.runs.length, 1);
  assert.match(read('server/audio/http.js'), /const READ_ONLY = new Set\(\[[^\]]*'wave'[^\]]*\]\);/, 'a request that only reads');
  await env.app.stop();
});

// ================= the page: it only draws =================
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), pageJs = read('audio/web/meters.js'), pageCss = read('audio/web/meters.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };

// the page's meters.js run with stand-ins for the page: what is shown (Show / hide), the Pi's state, its answers
function page(o = {}) {
  const cls = () => { const s = new Set(); return { toggle(k, on) { on ? s.add(k) : s.delete(k); }, contains: (k) => s.has(k), has: (k) => s.has(k) }; };
  // (a canvas is wiped when its width is set)
  const canvas = () => ({ w: 0, height: 0, rects: [], fill: '', get width() { return this.w; }, set width(v) { this.w = v; this.rects = []; },
    getContext() { const c = this; return { set fillStyle(v) { c.fill = v; }, fillRect(...a) { c.rects.push(a); } }; } });
  const bar = { p: '', style: { getPropertyValue: (k) => (k === '--p' ? bar.p : ''), setProperty(k, v) { bar.p = v; } } };
  const box = { classList: cls(), p: null, style: { setProperty(k, v) { if (k === '--p') box.p = v; } }, getBoundingClientRect: () => ({ width: 600, height: 34 }) };
  const part = () => ({ style: {} });
  const lv = { classList: cls(), title: '', bars: [{ children: [part(), part()] }, { children: [part(), part()] }], querySelectorAll: () => lv.bars };
  const els = { '#seek': bar, '#seekWrap': box, '#waveBase': canvas(), '#waveDone': canvas(), '#app': {}, '#lvl': lv };
  const env = {
    shown: { wave: false, lvl: false, ...(o.shown || {}) }, ST: { path: '', live: false, ...(o.ST || {}) }, asked: [], waits: [], obs: [], els, bar, box, lv,
    // the meters: their timers are run by the test (tick(ms): every timer of that pace once), the clock is the test's
    connected: true, timers: [], t: 0, performance: { now: () => env.t }, clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    setInterval: (f, ms) => { const x = { f, ms }; env.timers.push(x); return x; }, clearInterval: (x) => { env.timers = env.timers.filter((y) => y !== x); },
    tick: async (ms) => { for (const x of env.timers.filter((y) => y.ms === ms)) await x.f(); env.t += ms; },
    levels: o.levels || (() => ({ ok: true, on: true, l: -12, r: -24 })),
    answer: o.answer || (() => ({ ok: true, wave: Buffer.from(Array.from({ length: 600 }, (_x, i) => i % 256)).toString('base64') })),
    document: { hidden: false, addEventListener(type, f) { if (type === 'visibilitychange') env.seen = f; } }, window: { devicePixelRatio: 1 },
    $: (s) => els[s],
    // (the page's own: is this track a video — app.js's line as it is; the playing song as a track)
    isVideo: new Function(`${/^const isVideo = .*$/m.exec(js)[0]}\n return isVideo;`)(), track: o.track || null, nowTrack: () => env.track,
    debounce: (f) => f, requestAnimationFrame: (f) => f(),
    getComputedStyle: () => ({ getPropertyValue: (k) => ({ '--muted': ' #8a92a6', '--accent': ' #9d86ff' }[k] || '') }),
    setTimeout: (f, ms) => { env.waits.push(ms); return setTimeout(f, 5); },
    MutationObserver: class { constructor(f) { this.f = f; this.on = false; env.obs.push(this); } observe(el, opt) { this.on = true; this.el = el; this.opt = opt; } disconnect() { this.on = false; } },
  };
  env.isShown = (k) => !!env.shown[k];
  env.q = async (name, params, quiet) => { env.asked.push([name, params, quiet]); return name === 'levels' ? env.levels(params) : env.answer(params); };
  Object.assign(env, new Function('env', `with (env) { ${pageJs}\n return { wave, waveSync, waveDraw, waveBytes, metersState, metersSync, lvl }; }`)(env));
  env.pos = () => env.lv.bars.map((b) => b.children[0].style.transform);      // (where the two covers stand)
  env.rest = () => wait(40);                 // (the 400 ms before the Pi is asked are 5 ms here)
  return env;
}

test('the page: off at first — the Pi is asked nothing and the bar stays plain', async () => {
  assert.ok(/const SHOW_OFF = new Set\(\['resDur'\]\);\n\/\/ [^\n]*\nSHOW_OFF\.add\('wave'\)/.test(js), 'hidden until it is switched on');
  const items = grab(js, 'const SHOW_ITEMS', 'const isShown');
  assert.match(grab(items, "['Player', [", "['Panel divider'"), /\['wave', 'Waveform on the time bar \(the shape of the song\)'\]/, 'in Show / hide › Player');
  assert.ok(grab(js, 'const HIDE_TARGETS', 'const showLabel').includes("['#seekWrap.wave', 'wave']"), 'right-click › Hide');
  const p = page({ ST: { path: '/music/a.mp3' } });
  for (let i = 0; i < 3; i++) p.metersState();
  await p.rest();
  assert.deepEqual(p.asked, []);
  assert.equal(p.box.classList.has('wave'), false); assert.equal(p.box.classList.has('wave-on'), false);
  assert.equal(p.obs.length, 0, 'nothing watches the bar');
  assert.equal(p.els['#waveBase'].width, 0);
});

test('the page: switched on — the song that is on is asked for once, and its shape is drawn behind the bar', async () => {
  const p = page({ shown: { wave: true }, ST: { path: '/music/a.mp3' } });      // (meters.js runs metersSync() as it loads)
  assert.equal(p.box.classList.has('wave-on'), true, 'the bar\'s box has the shape\'s height from the start');
  assert.equal(p.box.classList.has('wave'), false, 'not there yet: the plain bar');
  for (let i = 0; i < 5; i++) p.metersState();                                  // (a state every second)
  await p.rest();
  assert.deepEqual(p.asked, [['wave', { path: '/music/a.mp3' }, true]], 'once, and quietly');
  assert.deepEqual(p.waits, [400], 'the song itself starts first');
  assert.equal(p.box.classList.has('wave'), true);
  const base = p.els['#waveBase'], done = p.els['#waveDone'];
  assert.deepEqual([base.width, base.height, done.width, done.height], [600, 34, 600, 34]);
  assert.equal(base.fill, '#8a92a6', 'the whole song in grey'); assert.equal(done.fill, '#9d86ff', 'what has played in the theme\'s colour');
  assert.equal(base.rects.length, 200); assert.equal(done.rects.length, 200);
  for (const [x, y, w, h] of base.rects) { assert.ok(x >= 0 && x + w <= 600 && w === 2); assert.ok(h >= 1 && h <= 34 && y === Math.round((34 - h) / 2), 'each bar around the middle'); }
  assert.equal(base.rects[0][3], 1, 'a silent part is still a thin line'); assert.ok(base.rects[84][3] >= 33, 'a loud part fills the height');
  // how far the song is: the page writes it on the bar, the coloured half follows
  assert.equal(p.obs.length, 1); assert.equal(p.obs[0].el, p.bar); assert.deepEqual(p.obs[0].opt, { attributes: true, attributeFilter: ['style'] });
  p.bar.p = '37.5%'; p.obs[0].f();
  assert.equal(p.box.p, '37.5%');
  assert.match(pageCss, /\.seek-wrap\.wave #waveDone \{ clip-path: inset\(0 calc\(100% - var\(--p, 0%\)\) 0 0\); \}/);
  // more states of the same song: nothing is asked again, nothing is drawn again
  for (let i = 0; i < 5; i++) p.metersState();
  await p.rest();
  assert.equal(p.asked.length, 1); assert.equal(base.rects.length, 200);
  // another theme: drawn again, in its colours — the Pi is not asked again
  const first = base.rects;
  p.metersSync();
  assert.notEqual(base.rects, first); assert.equal(base.rects.length, 200); assert.equal(p.asked.length, 1);
});

test('the page: another song — the plain bar at once, then its own shape; of quick Nexts only the last is asked for', async () => {
  const p = page({ shown: { wave: true }, ST: { path: '/music/a.mp3' } });
  await p.rest();
  assert.equal(p.box.classList.has('wave'), true);
  p.ST.path = '/music/b.mp3'; p.metersState();
  assert.equal(p.box.classList.has('wave'), false, 'the old shape is gone at once'); assert.equal(p.els['#waveBase'].width, 0);
  assert.equal(p.obs[0].on, false);
  p.ST.path = '/music/c.mp3'; p.metersState();
  p.ST.path = '/music/d.mp3'; p.metersState();
  await p.rest();
  assert.deepEqual(p.asked.map((a) => a[1].path), ['/music/a.mp3', '/music/d.mp3']);
  assert.equal(p.box.classList.has('wave'), true);
  // an answer that comes after the song has changed is not drawn
  let late; p.answer = () => new Promise((r) => { late = r; });
  p.ST.path = '/music/e.mp3'; p.metersState(); await p.rest();
  p.answer = () => ({ ok: true, wave: '' });
  p.ST.path = '/music/f.mp3'; p.metersState(); await p.rest();
  late({ ok: true, wave: Buffer.alloc(600, 200).toString('base64') }); await p.rest();
  assert.equal(p.box.classList.has('wave'), false, 'f has no shape: the plain bar stays');
});

test('the page: no shape for YouTube, a live stream, a video, a hidden page; the Pi has none: the plain bar; no answer: asked again', async () => {
  for (const ST of [{ path: 'https://www.youtube.com/watch?v=abcdefghijk' }, { path: '/music/a.mp3', live: true }, { path: '' }]) {
    const p = page({ shown: { wave: true }, ST });
    p.metersState(); await p.rest();
    assert.deepEqual(p.asked, [], JSON.stringify(ST));
  }
  // a video (the Pi plays its sound): the page asks nothing; the song after it gets its shape as always
  const v = page({ shown: { wave: true }, ST: { path: '/music/film.mp4' }, track: { path: '/music/film.mp4', video: true } });
  v.metersState(); await v.rest();
  assert.deepEqual(v.asked, []); assert.equal(v.box.classList.has('wave'), false);
  v.ST.path = '/music/a.mp3'; v.track = { path: '/music/a.mp3', video: false }; v.metersState(); await v.rest();
  assert.deepEqual(v.asked, [['wave', { path: '/music/a.mp3' }, true]]);
  assert.match(js, /^function nowTrack\(\) \{/m, 'the page\'s own: the playing song as a track');
  // nobody sees the page: asked when it is shown again
  const h = page({ shown: { wave: true } });
  h.document.hidden = true; h.ST.path = '/music/a.mp3'; h.metersState(); await h.rest();
  assert.deepEqual(h.asked, []);
  h.document.hidden = false; h.metersState(); await h.rest();
  assert.equal(h.asked.length, 1);
  // the Pi has no shape for it (not read yet by the time it answered, over 4 hours, it can't be read)
  const n = page({ shown: { wave: true }, ST: { path: '/music/a.mp3' }, answer: () => ({ ok: true, wave: '' }) });
  await n.rest(); n.metersState(); await n.rest();
  assert.equal(n.asked.length, 1); assert.equal(n.box.classList.has('wave'), false);
  assert.equal(n.box.classList.has('wave-on'), true, 'the box keeps its height: nothing jumps from song to song');
  // the Pi did not answer (the connection was away): the next state asks again
  const o = page({ shown: { wave: true }, ST: { path: '/music/a.mp3' }, answer: () => ({ ok: false, error: 'offline' }) });
  await o.rest();
  assert.equal(o.box.classList.has('wave'), false);
  o.answer = () => ({ ok: true, wave: Buffer.alloc(600, 90).toString('base64') });
  o.metersState(); await o.rest();
  assert.equal(o.asked.length, 2); assert.equal(o.box.classList.has('wave'), true);
  assert.equal(o.waveBytes('not base64 !!'), null); assert.equal(o.waveBytes(''), null);
});

test('the page: switched off again in Show / hide — the plain bar, and nothing watches or asks any more', async () => {
  const p = page({ shown: { wave: true }, ST: { path: '/music/a.mp3' } });
  await p.rest();
  assert.equal(p.box.classList.has('wave'), true);
  p.shown.wave = false; p.metersSync();
  assert.equal(p.box.classList.has('wave'), false); assert.equal(p.box.classList.has('wave-on'), false);
  assert.equal(p.obs[0].on, false); assert.equal(p.els['#waveDone'].width, 0);
  p.ST.path = '/music/b.mp3'; p.metersState(); await p.rest();
  assert.equal(p.asked.length, 1);
});

test('the page\'s files: the tags, the place the shape is drawn into, the calls — and the Pi serves them', async () => {
  assert.match(html, /<link rel="stylesheet" href="\/app\.css">\n<link rel="stylesheet" href="\/audio\/meters\.css">/);
  assert.match(html, /<script src="\/app\.js"><\/script>\n<script src="\/audio\/meters\.js"><\/script>/, 'after the page\'s own script');
  assert.match(html, /<span class="seek-wrap" id="seekWrap"><canvas id="waveBase"><\/canvas><canvas id="waveDone"><\/canvas><input type="range" id="seek" class="range" min="0" max="1000" value="0" step="1" aria-label="Position"><\/span>/);
  assert.match(grab(js, 'function applyShow()', '$(\'#showChecks\').addEventListener'), /if \(typeof metersSync === 'function'\) metersSync\(\);/, 'shown or hidden');
  assert.match(grab(js, 'function onState(s)', '// the clock:'), /if \(typeof metersState === 'function'\) statePart\(metersState\);/, 'with every state');
  assert.match(grab(js, 'function applyTheme(t)', '// ================= LAYOUT'), /if \(typeof metersSync === 'function'\) metersSync\(\);/, 'another theme');
  assert.match(pageCss, /\.seek-wrap canvas \{ display: none;[^}]*pointer-events: none; \}/, 'the shape never takes a click from the bar');
  assert.match(pageCss, /\.seek-wrap\.wave-on \{ height: 34px;/);
  assert.match(pageCss, /#app \.seek-wrap\.wave #seek \{ position: relative; height: 100%; background: none;/);
  assert.doesNotMatch(pageJs, /fetch\(|EventSource|XMLHttpRequest/, 'the Pi is asked through the page\'s q() only');
  // served under /audio/ like the page itself
  const env = await makeApp({ listen: true });
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.merged.port, path: p }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: t })); }).on('error', reject);
  });
  const mjs = await get('/audio/meters.js'), mcss = await get('/audio/meters.css'), idx = await get('/audio/');
  assert.equal(mjs.status, 200); assert.match(mjs.type, /javascript/); assert.match(mjs.text, /function waveSync\(\)/);
  assert.equal(mcss.status, 200); assert.match(mcss.type, /css/);
  assert.match(idx.text, /<script src="\/audio\/app\.js"><\/script>\n<script src="\/audio\/meters\.js"><\/script>/);
  assert.match(idx.text, /href="\/audio\/meters\.css"/);
  await env.app.stop();
});

// =====================================================================================================
// LEVEL METERS (1.11): two thin bars, left and right, for the loudness before the volume
// =====================================================================================================
const { Levels, makeLevels, parse: parseLevels, FILTER, LABEL } = require('../server/audio/levels');
const { MpvEngine } = require('../server/audio/engine/mpv');
const { track } = require('./audio-helpers');

// a pretend sound engine as levels.js sees mpv: its filter chain (labels), what it measured, every command it got
function pretendMpv(o = {}) {
  const e = new EventEmitter();
  Object.assign(e, { state: { loaded: false, paused: true, position: 0, duration: 0 }, sent: [], chain: [], refuse: o.refuse || '', away: false,
    meta: { 'lavfi.astats.1.Peak_level': '-6.020600', 'lavfi.astats.2.Peak_level': '-12.041200' } });
  e.send = async (cmd) => {
    e.sent.push(cmd);
    if (e.away) throw new Error('mpv is not connected');
    const [name, a, b] = cmd;
    if (name === 'af' && a === 'add') { if (e.refuse) throw new Error(e.refuse); const label = /^@([^:]+):/.exec(b)[1]; e.chain = [...e.chain.filter((x) => x !== label), label]; return null; }
    if (name === 'af' && a === 'remove') { e.chain = e.chain.filter((x) => '@' + x !== b); return null; }
    if (name === 'get_property' && a === 'af') return e.chain.map((label) => ({ name: 'lavfi', label, enabled: true }));
    if (name === 'get_property' && a.startsWith('af-metadata/')) {
      if (!e.state.loaded) throw new Error('property unavailable');
      if (!e.chain.includes(a.slice(12))) throw new Error('property not found');
      return e.meta;
    }
    throw new Error('invalid parameter');
  };
  // a song is opened (playing or paused) / paused / goes on
  e.open = (paused = false) => { e.state.loaded = true; e.state.paused = paused; e.emit('loaded', 60); };
  e.pauseNow = () => { e.state.paused = true; e.emit('pause'); };
  e.adds = () => e.sent.filter((c) => c[0] === 'af' && c[1] === 'add').length;
  e.takes = () => e.sent.filter((c) => c[0] === 'af' && c[1] === 'remove').length;
  e.asksFor = () => e.sent.filter((c) => c[0] === 'get_property' && c[1] === 'af-metadata/' + LABEL).length;
  return e;
}

test('levels: what mpv measured → left and right in dB', () => {
  assert.equal(FILTER, '@bklvl:lavfi=[astats=metadata=1:reset=1:measure_perchannel=Peak_level:measure_overall=none]', 'only the loudest value of each channel is worked out');
  assert.deepEqual(parseLevels({ 'lavfi.astats.1.Peak_level': '-6.020600', 'lavfi.astats.2.Peak_level': '-12.041200' }), [-6.0206, -12.0412]);
  assert.deepEqual(parseLevels({ 'lavfi.astats.1.Peak_level': '-inf', 'lavfi.astats.2.Peak_level': '-3' }), [-120, -3], 'silence');
  assert.deepEqual(parseLevels({ 'lavfi.astats.1.Peak_level': '-9.5' }), [-9.5, -9.5], 'a mono song: both bars');
  assert.deepEqual(parseLevels({ 'lavfi.astats.1.Peak_level': '0.3', 'lavfi.astats.2.Peak_level': 'x' }), [0, -120], 'never over the top');
  assert.equal(parseLevels({}), null); assert.equal(parseLevels(null), null); assert.equal(parseLevels('x'), null);
});

test('levels: the filter is put into mpv\'s chain only at a moment that cannot be heard — a paused song, or one only just opened', async () => {
  const e = pretendMpv(), L = new Levels({ engine: e });
  assert.deepEqual(e.sent, [], 'made: mpv is told nothing');
  // a song plays; a page that shows the meters asks, again and again: nothing is changed in the sound
  e.open(false); await settle();
  for (let i = 0; i < 5; i++) assert.deepEqual(await L.ask({}), { ok: true, on: false, l: null, r: null, wait: true });
  assert.deepEqual(e.sent, [], 'not in the middle of a song');
  // the next song is opened: now
  e.open(false); await settle();
  assert.deepEqual(e.sent, [['af', 'add', FILTER]]);
  assert.deepEqual(await L.ask({}), { ok: true, on: true, l: -6.0206, r: -12.0412 });
  // …or the music is paused once
  const e2 = pretendMpv(), L2 = new Levels({ engine: e2 });
  e2.open(false); await settle();
  await L2.ask({}); assert.equal(e2.adds(), 0);
  e2.pauseNow(); await settle();
  assert.equal(e2.adds(), 1, 'paused: put in');
  // …or it is paused already when the page asks; nothing loaded at all: not yet (mpv could not try the filter)
  const e3 = pretendMpv(), L3 = new Levels({ engine: e3 });
  assert.deepEqual(await L3.ask({ rest: true }), { ok: true, on: false, l: null, r: null, wait: true });
  assert.equal(e3.adds(), 0, 'nothing is loaded');
  e3.open(true); await settle();
  assert.equal(e3.adds(), 1);
  assert.deepEqual(await L3.ask({ rest: true }), { ok: true, on: true, l: null, r: null });
});

test('levels: mpv is asked a few times a second at most, however many pages ask — and not at all while paused or muted', async () => {
  let now = 1000, muted = false;
  const e = pretendMpv(), L = new Levels({ engine: e, now: () => now, rest: () => muted });
  e.open(true); await L.ask({ rest: true }); await settle();
  assert.equal(e.adds(), 1);
  e.state.paused = false;
  // five pages at the same moment: one question to mpv, the same answer for all
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => L.ask({})));
  assert.equal(e.asksFor(), 1);
  for (const r of all.slice(1)) assert.equal(r.on, true);
  assert.deepEqual(await L.ask({}), { ok: true, on: true, l: -6.0206, r: -12.0412 });
  assert.equal(e.asksFor(), 1, 'within 150 ms: what was read last');
  now += 100; await L.ask({}); assert.equal(e.asksFor(), 1);
  now += 60; await L.ask({}); assert.equal(e.asksFor(), 2);
  // a second of five pages asking five times each
  for (let i = 0; i < 25; i++) { now += 40; await L.ask({}); }
  assert.ok(e.asksFor() <= 2 + 7, `at most seven times a second (${e.asksFor() - 2})`);
  const before = e.asksFor();
  // paused
  e.pauseNow(); now += 1000; await settle();
  assert.deepEqual(await L.ask({}), { ok: true, on: true, l: null, r: null });
  // muted
  e.state.paused = false; muted = true; now += 1000;
  assert.deepEqual(await L.ask({}), { ok: true, on: true, l: null, r: null });
  // the page only says it shows them
  muted = false; now += 1000;
  assert.deepEqual(await L.ask({ rest: true }), { ok: true, on: true, l: null, r: null });
  assert.equal(e.asksFor(), before, 'mpv was asked nothing');
  assert.equal(L.asks, before);
});

test('levels: an mpv that can\'t do it says so — its chain stays as it was, and it is not tried again', async () => {
  const logs = [], e = pretendMpv({ refuse: 'error running command' }), L = new Levels({ engine: e, log: (m) => logs.push(m) });
  e.open(true); await settle();
  await L.ask({ rest: true }); await settle();
  assert.equal(e.adds(), 1); assert.deepEqual(e.chain, []);
  const r = await L.ask({});
  assert.deepEqual(r, { ok: true, on: false, l: null, r: null, error: 'The level meters can’t be used on this Pi (its mpv does not measure the sound)' });
  e.open(false); e.pauseNow(); await settle(); await L.ask({}); await settle();
  assert.equal(e.adds(), 1, 'once');
  assert.equal(logs.length, 1); assert.match(logs[0], /level meters: mpv refused the measuring filter \(error running command\)/);
  // mpv itself was away for a moment (it is started again): that is not “can't” — tried again at the next quiet moment
  const e2 = pretendMpv(), L2 = new Levels({ engine: e2 });
  e2.away = true; e2.open(true); await L2.ask({ rest: true }); await settle();
  assert.equal(L2.why, ''); assert.equal(L2.in, false);
  e2.away = false; await L2.ask({ rest: true }); await settle();
  assert.equal(L2.in, true); assert.deepEqual(e2.chain, [LABEL]);
  // the pretend engine (tests, a PC without mpv) has no filter chain at all
  const L3 = new Levels({ engine: new EventEmitter() });
  assert.deepEqual(await L3.ask({}), { ok: true, on: false, l: null, r: null, error: 'There are no level meters with this sound engine' });
});

test('levels: “Even out loudness” sets mpv\'s whole chain anew — the meters wait, and are put back at the next quiet moment', async () => {
  let now = 1000;
  const e = pretendMpv(), L = new Levels({ engine: e, now: () => now });
  e.open(true); await L.ask({ rest: true }); await settle();
  e.state.paused = false;
  assert.equal((await L.ask({})).on, true);
  e.chain = [];                                         // (mpv.js: set af '…' — the leveller on or off)
  now += 200;
  assert.deepEqual(await L.ask({}), { ok: true, on: false, l: null, r: null, wait: true });
  now += 200; await L.ask({});
  assert.equal(e.adds(), 1, 'not while the song plays');
  e.open(false); await settle();
  assert.equal(e.adds(), 2); now += 200;
  assert.equal((await L.ask({})).on, true);
  // it went while nobody asked for values (paused): seen at the next quiet moment, by looking at the chain only
  e.pauseNow(); await settle();
  e.chain = [];
  e.open(false); await settle(); await settle();
  assert.deepEqual(e.sent.slice(-2), [['get_property', 'af'], ['af', 'add', FILTER]]);
  assert.deepEqual(e.chain, [LABEL]);
  // mpv was started again: its chain is as it always was
  e.chain = []; e.emit('restarted');
  assert.equal(L.in, false);
  e.open(false); await settle();
  assert.deepEqual(e.chain, [LABEL]);
});

test('levels: two minutes after the last page asked, the filter is taken out — again only at a quiet moment', async () => {
  let now = 1000;
  const e = pretendMpv(), L = new Levels({ engine: e, now: () => now });
  e.open(true); await L.ask({ rest: true }); await settle();
  e.state.paused = false;
  now += 60000; e.open(false); await settle();
  assert.equal(e.takes(), 0, 'a page asked a minute ago: it stays');
  now += 61000;                                         // (the page was closed)
  assert.equal(e.takes(), 0, 'the song still plays: nothing is changed');
  e.open(false); await settle();
  assert.deepEqual(e.sent[e.sent.length - 1], ['af', 'remove', '@bklvl']);
  assert.deepEqual(e.chain, []); assert.equal(L.in, false);
  // …or at a pause; and with nothing loaded
  const e2 = pretendMpv(), L2 = new Levels({ engine: e2, now: () => now });
  e2.open(true); await L2.ask({ rest: true }); await settle();
  e2.state.paused = false; now += 130000;
  e2.pauseNow(); await settle();
  assert.deepEqual(e2.chain, []);
  assert.match(read('server/audio/levels.js'), /const IDLE_MS = 120000;/);
  assert.match(read('server/audio/levels.js'), /const MIN_MS = 150;/);
});

test('levels: nothing of the meters is there until a page asks — and with the real engine class a refusing mpv keeps playing', async () => {
  // the app (pretend engines): not made, the engine has no listener of theirs, the request is a read-only one
  const env = await makeApp();
  const A = env.app.merged.audio;
  assert.equal(A.ctx.levels, undefined);
  assert.equal(env.main.listenerCount('pause'), 1, 'only the player listens to its engine');
  assert.match(read('server/audio/handlers.js'), /levels: \(p\) => \(ctx\.levels \|\| \(ctx\.levels = require\('\.\/levels'\)\.makeLevels\(ctx\)\)\)\.ask\(p\),/);
  assert.match(read('server/audio/http.js'), /const READ_ONLY = new Set\(\[[^\]]*'levels'[^\]]*\]\);/);
  assert.deepEqual(await env.H.levels({}), { ok: true, on: false, l: null, r: null, error: 'There are no level meters with this sound engine' });
  assert.ok(A.ctx.levels instanceof Levels);
  // muted: the Pi's own word for “at rest”
  const e = pretendMpv(); env.P.main = e;
  const L = makeLevels(A.ctx);
  e.open(true); await L.ask({ rest: true }); await settle(); e.state.paused = false;
  env.P.S.muted = true; assert.deepEqual(await L.ask({}), { ok: true, on: true, l: null, r: null });
  env.P.S.muted = false; assert.equal((await L.ask({})).l, -6.0206);
  await env.app.stop();
  // mpv.js itself is not changed for the meters
  assert.doesNotMatch(read('server/audio/engine/mpv.js'), /astats|bklvl|levels/);
  // the real engine class over mpv's own protocol, with a pretend mpv that does not know the command
  const real = track(new MpvEngine('lv' + Date.now(), { mpvPath: process.execPath, argsPrefix: [path.join(__dirname, 'audio-fake-mpv.js')], ao: 'null' }));
  await real.start();
  const R = new Levels({ engine: real });
  await real.load({ file: '/music/song__5000ms.mp3' }, { paused: true });
  await R.ask({ rest: true });
  await until(() => !!R.why);
  assert.equal((await R.ask({})).error, 'The level meters can’t be used on this Pi (its mpv does not measure the sound)');
  assert.equal(real.state.loaded, true, 'the song is still loaded');
  real.play(); await until(() => !real.state.paused);
  await real.quit();
});

// ---------------- the page ----------------
test('the page: the meters are off at first — nothing is asked, no timer runs, the bars are not there', async () => {
  assert.ok(/SHOW_OFF\.add\('wave'\)\.add\('lvl'\);/.test(js), 'hidden until they are switched on');
  const items = grab(js, 'const SHOW_ITEMS', 'const isShown');
  assert.match(grab(items, "['Player', [", "['Panel divider'"), /\['lvl', 'Level meters \(how loud the music is, left and right\)'\]/, 'in Show / hide › Player');
  assert.ok(grab(js, 'const HIDE_TARGETS', 'const showLabel').includes("['#lvl', 'lvl']"), 'right-click › Hide');
  assert.match(html, /<div class="lvl" id="lvl" title="How loud the music is — left and right \(before the volume\)"><span class="lvl-b"><i><\/i><b><\/b><\/span><span class="lvl-b"><i><\/i><b><\/b><\/span><\/div>\n\s*<div class="seek-row">/, 'two bars above the time bar');
  assert.match(pageCss, /\.lvl \{ display: none;/); assert.match(pageCss, /\.lvl\.lvl-on \{ display: grid; \}/);
  const p = page({ ST: { path: '/music/a.mp3', playing: true } });
  for (let i = 0; i < 3; i++) p.metersState();
  await p.rest();
  assert.deepEqual(p.asked, []); assert.deepEqual(p.timers, []);
  assert.equal(p.lv.classList.has('lvl-on'), false);
});

test('the page: switched on — five times a second while the music plays; the bars go up at once and come down slowly', async () => {
  const p = page({ shown: { lvl: true }, ST: { playing: true } });
  assert.equal(p.lv.classList.has('lvl-on'), true);
  await p.rest();
  assert.deepEqual(p.timers.map((x) => x.ms), [200], 'five times a second');
  assert.deepEqual(p.asked, [['levels', {}, true]], 'asked at once, quietly');
  // −12 dB of −48: three quarters; −24 dB: half (the cover is moved that far off the colours)
  assert.deepEqual(p.pos(), ['translateX(75.0%)', 'translateX(50.0%)']);
  // more states while it plays: still one timer
  for (let i = 0; i < 4; i++) p.metersState();
  assert.equal(p.timers.length, 1);
  // louder: up at once
  p.levels = () => ({ ok: true, on: true, l: 0, r: -6 });
  await p.tick(200);
  assert.deepEqual(p.pos(), ['translateX(100.0%)', 'translateX(87.5%)']);
  // quiet: down slowly, 18 hundredths a step
  p.levels = () => ({ ok: true, on: true, l: -120, r: -120 });
  await p.tick(200);
  assert.deepEqual(p.pos(), ['translateX(82.0%)', 'translateX(69.5%)']);
  // the loudest moment stays a little (the thin line), then comes down too
  const holds = () => p.lv.bars.map((b) => b.children[1].style.transform);
  assert.deepEqual(holds(), ['translateX(100.0%)', 'translateX(87.5%)']);
  for (let i = 0; i < 6; i++) await p.tick(200);                     // (1.2 seconds on)
  assert.deepEqual(holds(), ['translateX(91.0%)', 'translateX(78.5%)']);
  // the Pi has not answered yet: no second question is piled up
  let late; p.levels = () => new Promise((r) => { late = r; });
  const n = p.asked.length;
  const a = p.tick(200); await settle(); p.timers[0].f(); p.timers[0].f(); await settle();
  assert.equal(p.asked.length, n + 1);
  late({ ok: true, on: true, l: -3, r: -3 }); await a;
});

test('the page: paused, muted, a phone over Bluetooth, the page not on screen, the Pi away — the meters rest', async () => {
  const p = page({ shown: { lvl: true }, ST: { playing: true } });
  await p.rest();
  assert.deepEqual(p.pos(), ['translateX(75.0%)', 'translateX(50.0%)']);
  // paused: at rest at once; the Pi only hears, every five seconds, that the page shows them
  p.ST.playing = false; p.metersState(); await p.rest();
  assert.deepEqual(p.pos(), ['translateX(0.0%)', 'translateX(0.0%)']);
  assert.deepEqual(p.timers.map((x) => x.ms), [5000]);
  assert.deepEqual(p.asked[p.asked.length - 1], ['levels', { rest: true }, true]);
  const n = p.asked.length;
  await p.tick(5000);
  assert.deepEqual(p.asked.slice(n), [['levels', { rest: true }, true]]);
  // it plays again
  p.ST.playing = true; p.metersState(); await p.rest();
  assert.deepEqual(p.timers.map((x) => x.ms), [200]);
  // muted, a phone playing through the Pi: the same rest
  for (const k of ['muted', 'phone']) {
    p.ST[k] = k === 'phone' ? { name: 'Phone' } : true; p.metersState(); await p.rest();
    assert.deepEqual(p.timers.map((x) => x.ms), [5000], k); assert.deepEqual(p.pos(), ['translateX(0.0%)', 'translateX(0.0%)']);
    p.ST[k] = k === 'phone' ? null : false; p.metersState(); await p.rest();
    assert.deepEqual(p.timers.map((x) => x.ms), [200]);
  }
  // the page goes to the background: no timer at all, nothing is asked
  p.document.hidden = true; p.seen(); await p.rest();
  assert.deepEqual(p.timers, []);
  const m = p.asked.length;
  p.metersState(); await p.rest();
  assert.equal(p.asked.length, m);
  p.document.hidden = false; p.seen(); await p.rest();
  assert.deepEqual(p.timers.map((x) => x.ms), [200]);
  // the connection to the Pi is lost (no state comes any more): the next tick stops them
  p.connected = false; await p.tick(200);
  assert.deepEqual(p.timers, []);
  // switched off in Show / hide
  p.connected = true; p.metersState(); await p.rest();
  p.shown.lvl = false; p.metersSync(); await p.rest();
  assert.deepEqual(p.timers, []); assert.equal(p.lv.classList.has('lvl-on'), false);
});

test('the page: what the Pi says about the meters is their tooltip — they begin with the next song; this Pi can\'t', async () => {
  const p = page({ shown: { lvl: true }, ST: { playing: true }, levels: () => ({ ok: true, on: false, l: null, r: null, wait: true }) });
  await p.rest();
  assert.deepEqual(p.pos(), ['translateX(0.0%)', 'translateX(0.0%)']);
  assert.equal(p.lv.title, 'How loud the music is — left and right (before the volume)\nThey begin with the next song, or when the music is paused once — nothing in the sound is changed while a song plays');
  assert.equal(p.lv.classList.has('lvl-wait'), true, 'grey meanwhile');
  p.levels = () => ({ ok: true, on: true, l: -12, r: -12 });
  await p.tick(200);
  assert.equal(p.lv.title, 'How loud the music is — left and right (before the volume)'); assert.equal(p.lv.classList.has('lvl-wait'), false);
  p.levels = () => ({ ok: true, on: false, l: null, r: null, error: 'The level meters can’t be used on this Pi (its mpv does not measure the sound)' });
  await p.tick(200);
  assert.match(p.lv.title, /\nThe level meters can’t be used on this Pi/);
  assert.match(pageCss, /\.lvl\.lvl-wait \.lvl-b \{ filter: grayscale\(1\); opacity: \.5; \}/);
});
