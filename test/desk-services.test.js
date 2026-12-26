// What the audio player took over from the desktop BK Audio Player on 26 December 2026 (server side): the Recorder's
// "New file", "Warn when no sound comes in" and the drive that is nearly full; the song playing now as text; a log made
// ready for printing; Recorders 1, 2 and 3; and the desktop's bug fixes that apply here. With pretend arecord and ffmpeg.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Writable } = require('stream');
const { makeRecorder, recHandlers, SPLIT_LIST, SILENCE_LIST } = require('../server/audio/rec-handlers');
const R = require('../server/audio/recorder');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const until = async (f, ms = 3000) => { for (let i = 0; i < ms / 10 && !f(); i++) await wait(10); assert.ok(f(), 'waited for it in vain'); };
const tmp = (tag = 'bkdesk') => fs.mkdtempSync(path.join(os.tmpdir(), tag + '-'));
function fakeCfg(data = {}) { return { data, get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }, set(p) { Object.assign(this.data, p); }, saveSoon() {}, saveNow() {} }; }
const MB = 1048576;

const ARECORD_L = ['card 2: Device [USB Audio Device], device 0: USB Audio [USB Audio]', 'card 3: Device_1 [USB PnP Sound Device], device 0: USB Audio [USB Audio]',
  'card 4: Mixer [USB Mixer], device 0: USB Audio [USB Audio]', 'card 5: Line [Line In], device 0: USB Audio [USB Audio]', ''].join('\n');
const MIC = 'plughw:CARD=Device_1,DEV=0', MIXER = 'plughw:CARD=Mixer,DEV=0', LINE = 'plughw:CARD=Line,DEV=0';
// pretend arecord and ffmpeg: ffmpeg writes what it gets into its file (4 bytes of its own first) and closes when its input ends
function fakeProcs(o = {}) {
  const procs = [];
  const spawn = (cmd, args) => {
    const p = new EventEmitter();
    Object.assign(p, { cmd, args, stdout: new EventEmitter(), stderr: new EventEmitter(), done: false });
    p.kill = () => { if (p.done) return; p.done = true; setImmediate(() => p.emit('close', null)); };
    procs.push(p);
    if (cmd === 'arecord') {
      p.dev = args[1];
      p.feed = (buf) => { if (!p.done) p.stdout.emit('data', buf); };
      p.die = (msg) => { p.stderr.emit('data', msg + '\n'); p.done = true; p.emit('close', 1); };
      if (o.noInput && o.noInput(p.dev)) setImmediate(() => p.die('arecord: main:850: audio open error: No such file or directory'));
      return p;
    }
    const file = args[args.length - 1];
    if (o.noFile && o.noFile(file)) { p.stdin = new Writable({ write(_c, _e, cb) { cb(); } }); setImmediate(() => { p.stderr.emit('data', 'No space left on device\n'); p.done = true; p.emit('close', 1); }); return p; }
    fs.writeFileSync(file, Buffer.from('fLaC', 'latin1'));
    p.file = file;
    p.stdin = new Writable({
      write(c, _e, cb) { if (!p.done) fs.appendFileSync(file, c); cb(); },
      // (o.endMs: an ffmpeg that takes this long to finish its file)
      final(cb) { cb(); const end = () => { p.done = true; p.emit('close', 0); }; if (o.endMs) setTimeout(end, o.endMs); else setImmediate(end); },
    });
    return p;
  };
  return { spawn, procs, last: (cmd) => procs.filter(p => p.cmd === cmd).pop(), caps: (dev) => procs.filter(p => p.cmd === 'arecord' && p.dev === dev && !p.done) };
}
// a Recorder with everything pretend: the player plays on card "Device", the clock is clock.t, the drive has env.free bytes
function recSetup(o = {}) {
  const dir = o.dir || tmp('bkdeskrec'), clock = o.clock || { t: new Date(2026, 11, 10, 7, 0, 0).getTime() };
  const cfg = o.cfg || fakeCfg(o.cfgData || {}), fx = fakeProcs(o), toasts = [], logs = [], hist = [];
  const env = { dir, clock, cfg, fx, toasts, logs, hist, free: 50e9, music: path.join(dir, 'music') };
  env.rec = makeRecorder({
    cfg, dataDir: path.join(dir, 'data'), musicDir: env.music, log: (m) => logs.push(m), toast: (m, e) => toasts.push({ m, e: !!e }), hist: (l) => hist.push(...l),
    outCard: () => 'alsa/default:CARD=Device', clockOk: () => (o.clockOk ? o.clockOk() : true), spawn: fx.spawn, run: async (cmd) => (cmd === 'arecord' ? (env.arecordL !== undefined ? env.arecordL : ARECORD_L) : ''), readFile: () => '',
    freeSpace: async () => env.free, now: () => clock.t, idleMs: 3000, folderOk: () => true,
  });
  env.h = recHandlers(env.rec, {});
  env.recDir = path.join(env.music, 'Recordings');
  env.sizeOf = (name) => fs.statSync(path.join(env.recDir, name)).size - 4;       // the sound in a pretend file
  return env;
}
const pcm = (frames, v = 1000) => { const b = Buffer.alloc(frames * 4); for (let i = 0; i < frames; i++) { b.writeInt16LE(v, i * 4); b.writeInt16LE(v, i * 4 + 2); } return b; };
const at = (h, m, s = 0, ms = 0) => new Date(2026, 11, 10, h, m, s, ms).getTime();

// ---------------- item 2: the Recorder's "New file", "Warn when no sound comes in", the drive nearly full ----------------
test('Recorder settings: “New file” and “Warn when no sound comes in” beside the old ones; their lists and words', async () => {
  const { h, rec, cfg } = recSetup();
  assert.deepEqual([R.cleanSettings({}).split, R.cleanSettings({}).silence], [0, 60], 'one file, a warning after a minute');
  assert.deepEqual([R.cleanSettings({ split: 45, silence: 7 }).split, R.cleanSettings({ split: 45, silence: 7 }).silence], [0, 60]);
  let info = await h.recInfo();
  assert.deepEqual(info.splitList.map(x => [x.value, x.label]), [[0, 'One file for the whole recording'], [15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour, on the hour'], [120, 'Every 2 hours'], [240, 'Every 4 hours']]);
  assert.deepEqual(info.silenceList.map(x => [x.value, x.label]), [[0, 'Never'], [30, 'After 30 seconds'], [60, 'After a minute'], [120, 'After 2 minutes'], [300, 'After 5 minutes']]);
  assert.deepEqual([SPLIT_LIST.length, SILENCE_LIST.length, info.minFree], [6, 5, 500 * MB]);
  assert.deepEqual([info.settings.split, info.settings.silence, info.settings.format, info.settings.askStop], [0, 60, 'mp3', true]);
  assert.equal((await h.recSettings({ split: 45 })).error, 'New file: choose one of the list');
  assert.equal((await h.recSettings({ silence: 10 })).error, 'Warn when no sound comes in: choose one of the list');
  assert.equal((await h.recSettings({ split: '' })).ok, false);
  const r = await h.recSettings({ input: MIC, split: '60', silence: 0, format: 'flac' });
  assert.deepEqual([r.ok, r.settings.split, r.settings.silence], [true, 60, 0]);
  assert.deepEqual([cfg.data.rec.split, cfg.data.rec.silence], [60, 0]);
  await h.recSettings({ gain: 80 });                                         // (another setting leaves them alone)
  assert.deepEqual([rec.settings().split, rec.settings().silence, rec.settings().gain], [60, 0, 80]);
  // the next time of the clock a new file begins: on the hour, and never a file shorter than a minute
  assert.equal(R.nextFileAt(0, at(7, 0)), 0);
  assert.equal(R.nextFileAt(15, at(7, 0)), at(7, 15));
  assert.equal(R.nextFileAt(60, at(7, 20)), at(8, 0));
  assert.equal(R.nextFileAt(60, at(7, 59, 30)), at(9, 0));
  assert.equal(R.nextFileAt(240, at(7, 0)), at(8, 0));
  await rec.close();
});

test('a new file every hour: the sound moves over from one piece to the next — nothing is lost between two files', async () => {
  const env = recSetup(), { h, rec, fx, clock, hist } = env;
  await h.recSettings({ input: MIC, format: 'flac', split: 60, name: 'Class', silence: 0 });
  clock.t = at(7, 20);
  assert.equal((await h.recStart({})).ok, true);
  const ar = fx.last('arecord');
  let fed = 0; const feed = (frames) => { ar.feed(pcm(frames)); fed += frames * 4; };
  feed(48000);
  let st = rec.state();
  assert.deepEqual([st.part, st.split, st.nextFileAt, st.secs, st.allSecs, st.file], [1, 60, at(8, 0), 1, 1, 'Class 2026-12-10 07-20-00.flac']);
  assert.equal(h.recMark({}).ok, true);                                    // a marker in the first file
  // 08:00: the next file — while it is opened, the sound keeps coming
  clock.t = at(8, 0, 0, 200);
  rec.tick();
  for (let i = 0; i < 40 && rec.state().part === 1; i++) { feed(480); await settle(1); }
  await until(() => rec.state().part === 2);
  feed(24000);
  await until(() => rec.lastSaved && rec.lastSaved.file === 'Class 2026-12-10 07-20-00.flac');
  st = rec.state();
  assert.deepEqual([st.part, st.file, st.nextFileAt, st.marks], [2, 'Class 2026-12-10 08-00-00.flac', at(9, 0), 0]);
  assert.ok(Math.abs(st.allSecs - fed / 192000) < 1e-9 && st.secs < st.allSecs, 'the whole recording’s time goes on; the file’s own starts again');
  const r = await h.recStop();
  assert.equal(r.file, 'Class 2026-12-10 08-00-00.flac');
  const names = fs.readdirSync(env.recDir).filter(n => n.endsWith('.flac')).sort();
  assert.deepEqual(names, ['Class 2026-12-10 07-20-00.flac', 'Class 2026-12-10 08-00-00.flac']);
  assert.equal(env.sizeOf(names[0]) + env.sizeOf(names[1]), fed, 'every piece of sound is in one of the two files');
  assert.ok(env.sizeOf(names[0]) >= 48000 * 4 && env.sizeOf(names[1]) >= 24000 * 4);
  assert.ok(fs.existsSync(path.join(env.recDir, 'Class 2026-12-10 07-20-00 markers.csv')), 'the first file kept its marker');
  // the Schedule log says what it did
  assert.equal(hist[0], '●  Recorder: records — Class 2026-12-10 07-20-00.flac');
  assert.match(hist[1], /^●  Recorder: saved Class 2026-12-10 07-20-00\.flac \(0:0\d, \d+ MB\) — it goes on in Class 2026-12-10 08-00-00\.flac$/);
  assert.match(hist[2], /^●  Recorder: saved Class 2026-12-10 08-00-00\.flac \(0:0\d, 1 MB\)$/);
  await rec.close();
});

test('a new file: not while paused, not in the last seconds before its end; a change of “New file” counts at once; a file that can’t be opened', async () => {
  const env = recSetup({ noFile: (f) => / 09-00-/.test(f) }), { h, rec, fx, clock, toasts, hist } = env;
  await h.recSettings({ input: MIC, format: 'flac', split: 60, silence: 0 });
  clock.t = at(7, 20);
  await h.recStart({});
  const ar = fx.last('arecord');
  ar.feed(pcm(4800));
  // paused at 08:00: no new file; it comes when the recording goes on
  h.recPause();
  clock.t = at(8, 0, 1); rec.tick(); await settle(20);
  assert.equal(rec.state().part, 1);
  h.recResume(); rec.tick();
  await until(() => rec.state().part === 2);
  // 09:00: that file can't be opened — it goes on in the one it has, and says so once
  clock.t = at(9, 0, 1); rec.tick(); ar.feed(pcm(4800));
  await until(() => toasts.some(t => /the next file could not be opened/.test(t.m)));
  assert.equal(rec.state().part, 2, 'still the second file');
  assert.ok(rec.state().on && !rec.state().stopping);
  assert.match(toasts.find(t => /next file/.test(t.m)).m, /^Recorder: the next file could not be opened — it goes on in the same file \(/);
  assert.ok(hist.some(l => /^●  Recorder: ⚠ a new file could not be opened — it goes on in the same file/.test(l)));
  assert.equal(rec.state().nextFileAt, at(10, 0), 'tried again at the next hour, not every half second');
  // "every 15 minutes" chosen while it records: the next file begins at the next quarter
  await h.recSettings({ split: 15 });
  assert.equal(rec.state().nextFileAt, at(9, 15));
  // it stops by itself at 09:15:03: no new file three seconds before the end
  assert.equal(h.recStopAt({ kind: 'in', mins: 15 }).ok, true);          // 09:15:01
  clock.t = at(9, 15, 0, 500); rec.tick(); await settle(20);
  assert.equal(rec.state().part, 2);
  await h.recSettings({ split: 0 });
  assert.equal(rec.state().nextFileAt, 0);
  await rec.close();
});

test('no sound comes in: a warning after the chosen time, and it goes on recording; the sound is back; never when turned off', async () => {
  const env = recSetup(), { h, rec, fx, clock, toasts, hist } = env;
  await h.recSettings({ input: MIC, format: 'flac', silence: 30 });
  await h.recStart({});
  const ar = fx.last('arecord');
  ar.feed(pcm(4800, 1000));
  clock.t += 20000; ar.feed(pcm(4800, 0)); rec.tick();
  assert.equal(rec.state().quiet, false);
  clock.t += 11000; ar.feed(pcm(4800, 20)); rec.tick();                  // (20 of 32767: under −60 dB, nothing is heard)
  let st = rec.state();
  assert.deepEqual([st.quiet, st.silence, st.on], [true, 30, true]);
  assert.deepEqual(toasts.pop(), { m: 'Recorder: it records, but no sound has come in for 30 seconds — look at the cable, the mixer or the microphone', e: true });
  assert.equal(hist[hist.length - 1], '●  Recorder: ⚠ it records, but no sound has come in for 30 seconds');
  rec.tick(); rec.tick();
  assert.equal(toasts.length, 0, 'said once');
  const before = rec.job.bytes;
  clock.t += 5000; ar.feed(pcm(4800, 900)); rec.tick();
  assert.equal(rec.state().quiet, false);
  assert.equal(hist[hist.length - 1], '●  Recorder: the sound is back');
  assert.equal(rec.job.bytes, before + 4800 * 4, 'it went on recording');
  // paused: no warning; "Never": no warning
  h.recPause(); clock.t += 120000; ar.feed(pcm(480, 0)); rec.tick();
  assert.equal(rec.state().quiet, false);
  h.recResume();
  await h.recSettings({ silence: 0 });
  clock.t += 600000; ar.feed(pcm(480, 0)); rec.tick();
  assert.equal(rec.state().quiet, false);
  assert.deepEqual([R.silenceWords(30), R.silenceWords(60), R.silenceWords(120), R.silenceWords(300)], ['30 seconds', 'a minute', '2 minutes', '5 minutes']);
  await rec.close();
});

test('the drive nearly full: no recording starts under 500 MB, and one that runs is stopped and saved', async () => {
  const env = recSetup(), { h, rec, fx, clock, toasts, hist } = env;
  await h.recSettings({ input: MIC, format: 'flac' });
  env.free = 300 * MB;
  assert.equal((await h.recStart({})).error, 'Not enough room on the disk for a recording (300 MB free)');
  env.free = 600 * MB;
  assert.equal((await h.recStart({})).ok, true);
  fx.last('arecord').feed(pcm(48000));
  clock.t += 5000; rec.tick(); await settle();
  env.free = 400 * MB;
  clock.t += 3000; rec.tick(); await settle();
  assert.ok(rec.state() && !rec.state().stopping, 'looked at every ten seconds');
  clock.t += 3000; rec.tick();
  await until(() => !rec.state());
  await settle();
  assert.deepEqual(toasts.pop(), { m: 'The recording was stopped and saved: only 400 MB is free on that drive', e: true });
  assert.ok(hist.includes('●  Recorder: ⚠ stopped and saved: its drive is almost full (400 MB free)'));
  assert.equal(rec.lastSaved.secs, 1);
  assert.equal(fs.readdirSync(env.recDir).filter(n => n.endsWith('.flac')).length, 1);
  await rec.close();
});

test('two recordings never get the same file name, nor one whose markers list is another’s', async () => {
  const dir = tmp('bkdeskname');
  const [a, b, c] = await Promise.all([R.freeFile(dir, 'Talk 2026-12-10 07-00-00', 'mp3'), R.freeFile(dir, 'Talk 2026-12-10 07-00-00', 'mp3'), R.freeFile(dir, 'Talk 2026-12-10 07-00-00', 'wav')]);
  const M = require('../server/audio/rec-markers');
  assert.equal(new Set([a, b, c]).size, 3, 'three names');
  assert.equal(new Set([a, b, c].map(f => M.listFile(f))).size, 3, 'and three markers lists (the WAV of a name would share the MP3’s)');
  // (which of the three gets which name depends on who looked first: one has the plain name, the others (2) and (3))
  assert.deepEqual([a, b, c].map(f => path.basename(f).replace(/\.\w+$/, '')).sort(), ['Talk 2026-12-10 07-00-00', 'Talk 2026-12-10 07-00-00 (2)', 'Talk 2026-12-10 07-00-00 (3)']);
  fs.writeFileSync(path.join(dir, 'Class markers.csv'), 'x');
  assert.equal(path.basename(await R.freeFile(dir, 'Class', 'flac')), 'Class (2).flac');
});

// ---------------- item 3: the song playing now, as text (for OBS and other programs) ----------------
const http = require('http');
const { makeApp, makeSongs, queueSongs } = require('./audio-helpers');
const NOW = require('../server/audio/now-text');
function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], cache: res.headers['cache-control'], text: Buffer.concat(parts).toString('utf8') }));
    }).on('error', reject);
  });
}
const playEntry = async (env, i) => { await env.H.playAt({ id: env.P.entryId(env.P.S.queue[i]) }); await settle(); };

test('the song playing now as text: off at first; /api/now.txt answers the words with {song} {next} {folder} {start}', async () => {
  const env = await makeApp({ listen: true }), key = env.app.ctx.getKey(), port = env.app.port;
  await queueSongs(env, makeSongs(path.join(env.root, 'music', 'Morning'), ['Wake up.mp3', 'Sunrise.mp3']));
  // off at first: nothing is at the address; the key is needed like everywhere
  let info = await env.H.nowOut();
  assert.deepEqual(info.settings, { on: false, text: '{song}', idle: '', folder: '' });
  assert.deepEqual([info.path, info.page, info.file, info.bad, info.example], ['/audio/api/now.txt', '/audio/api/now.html', '', '', 'Now: {song} · Next: {next}']);
  assert.deepEqual(info.places, ['{song}', '{next}', '{folder}', '{start}']);
  assert.deepEqual([(await get(port, `/api/now.txt?k=${key}`)).status, (await get(port, `/api/now.txt?k=${key}`)).text], [404, '']);
  assert.equal((await get(port, `/api/now.html?k=${key}`)).status, 404);
  assert.equal((await get(port, '/api/now.txt?k=wrong')).status, 403);
  // turned on
  let r = await env.H.nowOutSet({ on: true, text: '  Now: {song} · Next: {NEXT} · in {folder} · since {start} {other}  ', idle: 'Silence' });
  assert.deepEqual([r.ok, r.msg, r.settings.on, r.settings.text], [true, 'The song playing now is given as text', true, 'Now: {song} · Next: {NEXT} · in {folder} · since {start} {other}']);
  assert.deepEqual(env.app.cfg.get('nowOut'), { on: true, text: r.settings.text, idle: 'Silence', folder: '' }, 'saved as nowOut');
  let a = await get(port, `/api/now.txt?k=${key}`);
  assert.deepEqual([a.status, a.text, a.type, a.cache], [200, 'Silence', 'text/plain; charset=utf-8', 'no-store'], 'nothing plays');
  await playEntry(env, 0);
  const hm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const since = hm(env.P.plogCur.at);
  assert.equal((await get(port, `/api/now.txt?k=${key}`)).text, `Now: Wake up · Next: Sunrise · in Morning · since ${since} {other}`);
  assert.equal((await env.H.nowOut()).words, `Now: Wake up · Next: Sunrise · in Morning · since ${since} {other}`);
  // the last song: no next one; at random the next one is not known
  await playEntry(env, 1);
  assert.match((await get(port, `/api/now.txt?k=${key}`)).text, /^Now: Sunrise · Next:  · in Morning · since \d\d:\d\d \{other\}$/);
  await playEntry(env, 0);
  env.P.S.shuffle = true;
  assert.match((await get(port, `/api/now.txt?k=${key}`)).text, /^Now: Wake up · Next:  · in Morning/);
  env.P.S.shuffle = false;
  // the times as the player shows them (AM / PM)
  env.P.S.clock12 = true;
  assert.match((await get(port, `/api/now.txt?k=${key}`)).text, /since \d{1,2}:\d\d (AM|PM) \{other\}$/);
  env.P.S.clock12 = false;
  // paused: the words for when nothing plays
  env.app.runCommand('pause'); await settle();
  assert.equal((await get(port, `/api/now.txt?k=${key}`)).text, 'Silence');
  // the page for an OBS "Browser" source asks for the words by itself, and never reads them as HTML
  const page = await get(port, `/api/now.html?k=${key}`);
  assert.deepEqual([page.status, page.type], [200, 'text/html; charset=utf-8']);
  assert.ok(page.text.includes("'now.txt'+location.search") && page.text.includes('setInterval(ask,1000)') && page.text.includes('textContent') && !page.text.includes('innerHTML'));
  assert.ok(!page.text.includes(key), 'the key is not written into the page');
  // cleaned: one line, 200 characters at most; an empty "It says" is {song}
  r = await env.H.nowOutSet({ text: '', idle: 'a\nb' + 'x'.repeat(300) });
  assert.deepEqual([r.settings.text, r.settings.idle.length, r.settings.idle.slice(0, 4), r.msg], ['{song}', 200, 'a bx', undefined]);
  r = await env.H.nowOutSet({ on: false });
  assert.deepEqual([r.msg, r.settings.on, r.settings.text], ['Now-playing text: off', false, '{song}']);
  assert.equal((await get(port, `/api/now.txt?k=${key}`)).status, 404);
  // changing it is locked like Settings; reading is not
  assert.ok(env.app.merged.audio.lock.locked.has('nowOutSet') && !env.app.merged.audio.lock.locked.has('nowOut'));
  await env.app.stop();
});

test('the song playing now, also in a file: written when the song changes, left empty when turned off; a folder that can’t be written is a warning', async () => {
  const env = await makeApp({}), N = env.app.merged.audio.parts.nowText;
  const dir = path.join(env.root, 'music', 'OBS'); fs.mkdirSync(dir, { recursive: true });
  await queueSongs(env, makeSongs(path.join(env.root, 'music', 'Morning'), ['Wake up.mp3', 'Sunrise.mp3']));
  const file = path.join(dir, 'Now playing.txt'), read = () => fs.readFileSync(file, 'utf8');
  // the folder: one the player may use, and there
  assert.equal((await env.H.nowOutSet({ folder: path.join(os.tmpdir(), 'somewhere-else') })).error, 'Choose a folder on the Pi, a pendrive or a NAS');
  assert.equal((await env.H.nowOutSet({ folder: 'OBS' })).error, 'Choose a folder on the Pi, a pendrive or a NAS');
  assert.equal((await env.H.nowOutSet({ folder: path.join(env.root, 'music', 'Not there') })).error, 'That folder was not found');
  let r = await env.H.nowOutSet({ folder: dir, text: 'Now: {song}', idle: '—' });
  assert.deepEqual([r.ok, r.file, r.fileName, r.settings.on], [true, file, 'Now playing.txt', false]);
  await wait(60);
  assert.ok(!fs.existsSync(file), 'not written while it is turned off');
  await env.H.nowOutSet({ on: true });
  await until(() => fs.existsSync(file) && read() === '—');
  await playEntry(env, 0);
  await until(() => read() === 'Now: Wake up');
  await playEntry(env, 1);
  await until(() => read() === 'Now: Sunrise');
  // the same words are not written again
  const writes = []; const real = N.writeFile; N.writeFile = (f, t) => { writes.push(t); return real(f, t); };
  env.P.changed(); await wait(500);
  assert.deepEqual(writes, []);
  // a folder that can't be written: a warning, one toast — the address still answers
  const toasts = []; env.P.on('toast', (t) => toasts.push(t));
  N.writeFile = async () => { throw new Error('EROFS: read-only file system'); };
  await playEntry(env, 0);
  await until(() => N.bad);
  assert.equal((await env.H.nowOut()).bad, 'The file could not be written: EROFS: read-only file system');
  await playEntry(env, 1); await wait(500);
  assert.equal(toasts.filter(t => /Now-playing text: the file could not be written \(EROFS/.test(t.msg || t.text || JSON.stringify(t))).length, 1, 'said once');
  assert.equal((await env.H.nowOut()).words, 'Now: Sunrise');
  // it works again: the warning goes
  N.writeFile = real;
  await playEntry(env, 0);
  await until(() => read() === 'Now: Wake up');
  await until(() => !N.bad);
  // turned off: the file is left empty (OBS shows nothing old)
  await env.H.nowOutSet({ on: false });
  await until(() => read() === '');
  // another folder: the old file is emptied, the new one gets the words
  await env.H.nowOutSet({ on: true });
  await until(() => read() === 'Now: Wake up');
  const dir2 = path.join(env.root, 'music', 'OBS 2'); fs.mkdirSync(dir2);
  await env.H.nowOutSet({ folder: dir2 });
  await until(() => read() === '' && fs.existsSync(path.join(dir2, 'Now playing.txt')) && fs.readFileSync(path.join(dir2, 'Now playing.txt'), 'utf8') === 'Now: Wake up');
  // no folder: no file
  r = await env.H.nowOutSet({ folder: '' });
  assert.deepEqual([r.file, r.settings.folder], ['', '']);
  await until(() => fs.readFileSync(path.join(dir2, 'Now playing.txt'), 'utf8') === '');
  assert.deepEqual(NOW.clean({ on: 1, text: 5, folder: 7 }), { on: false, text: '5', idle: '', folder: '' });
  await env.app.stop();
});

test('the player closes (stopped, restarted): the now-playing text file gets its “nothing plays” words — OBS does not go on showing the last song', async () => {
  // stopped (the service is stopped, the Pi restarts or shuts down)
  let env = await makeApp({});
  const dir = path.join(env.root, 'music', 'OBS'); fs.mkdirSync(dir, { recursive: true });
  const words = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };      // (null: the file is not there yet)
  const file = path.join(dir, 'Now playing.txt'), read = () => words(file);
  await queueSongs(env, makeSongs(path.join(env.root, 'music', 'Morning'), ['Wake up.mp3', 'Sunrise.mp3']));
  await env.H.nowOutSet({ on: true, folder: dir, text: 'Now: {song}', idle: 'No music now' });
  await playEntry(env, 0);
  await until(() => read() === 'Now: Wake up');
  assert.equal(env.app.merged.audio.nowText, env.app.merged.audio.parts.nowText, 'the app can reach it (its “Restart player”)');
  await env.app.stop();
  assert.equal(read(), 'No music now');
  // "Restart player" on the audio page (the player ends itself: the service's stop is not run)
  let left = 0;
  env = await makeApp({ system: { exit: () => { left++; } } });
  const dir2 = path.join(env.root, 'music', 'OBS'); fs.mkdirSync(dir2, { recursive: true });
  const file2 = path.join(dir2, 'Now playing.txt');
  await queueSongs(env, makeSongs(path.join(env.root, 'music', 'Morning'), ['Wake up.mp3']));
  await env.H.nowOutSet({ on: true, folder: dir2, text: 'Now: {song}', idle: '' });
  await playEntry(env, 0);
  await until(() => words(file2) === 'Now: Wake up');
  assert.equal(env.H.restartPlayer({}).ok, true);
  await until(() => left === 1);
  assert.equal(fs.readFileSync(file2, 'utf8'), '', 'nothing plays, and no words for it: the file is empty');
  await env.app.stop();
});

// the now-playing text by itself, with a pretend player and a pretend folder
function nowUnit(o = {}) {
  const P = Object.assign(new EventEmitter(), { S: { queue: [{ name: 'Wake up', rel: 'Morning' }, { name: 'Sunrise', rel: 'Morning' }], current: 0, shuffle: false }, playing: true, nextIndex: () => -1 });
  const u = { P, writes: [], held: [], toasts: [], logs: [], hold: false, fail: '' };
  u.cfg = fakeCfg({ nowOut: { on: true, text: 'Now: {song}', idle: 'No music now', folder: path.join(os.tmpdir(), 'bk-obs'), ...(o.nowOut || {}) } });
  // the folder: every write is noted when it lands; held — it lands when the test lets it (a slow or a hanging NAS)
  const land = (t) => { if (u.fail) throw new Error(u.fail); u.writes.push(t); };
  u.N = new NOW.NowText({ cfg: u.cfg, player: P, allowed: () => true, toast: (m, e) => u.toasts.push((e ? '! ' : '') + m), log: (m) => u.logs.push(m), closeMs: o.closeMs,
    writeFile: (_f, t) => (u.hold ? new Promise((res, rej) => u.held.push(() => { try { land(t); res(); } catch (e) { rej(e); } })) : Promise.resolve().then(() => land(t))) });
  u.play = (i) => { P.S.current = i; P.emit('change'); };
  return u;
}

test('the now-playing text file when the player closes: after a write still on its way, once, nothing after it; a folder that does not answer does not hold up the exit', async () => {
  // a slow folder: the last song's words are still on their way when the player closes — the "nothing plays" words land after them
  let u = nowUnit();
  u.hold = true; u.N.write(); await settle();            // "Now: Wake up" is on its way
  u.hold = false;
  const done = u.N.close();
  assert.equal(u.N.close(), done, 'asked twice: the same one');
  await settle();
  assert.deepEqual(u.writes, [], 'not written past the one on its way');
  u.held.shift()();
  assert.equal(await done, true);
  assert.deepEqual(u.writes, ['Now: Wake up', 'No music now']);
  // closed: the player's later changes write nothing more (the last song would come back)
  u.play(1); u.N.write(); u.N.soon(); await wait(450);
  assert.deepEqual([u.writes.length, u.P.listenerCount('change'), u.N.timer], [2, 0, null]);
  // nothing was on its way: written at once
  u = nowUnit();
  u.N.write(); await settle();
  assert.equal(await u.N.close(), true);
  assert.deepEqual(u.writes, ['Now: Wake up', 'No music now']);
  // the words were "nothing plays" already (nothing played): written all the same — it costs nothing, and the file is surely right
  u = nowUnit(); u.P.playing = false;
  u.N.write(); await settle();
  assert.equal(await u.N.close(), true);
  assert.deepEqual(u.writes, ['No music now', 'No music now']);
  // a NAS that does not answer: the exit is not held up — 2 seconds at most (here: 60 ms)
  assert.equal(NOW.CLOSE_MS, 2000);
  u = nowUnit({ closeMs: 60 });
  u.hold = true;
  let t0 = Date.now();
  assert.equal(await u.N.close(), false);
  assert.ok(Date.now() - t0 < 1000, 'not waited for');
  assert.deepEqual([u.writes, u.toasts], [[], []]);
  u.held.shift()();                                      // (it answers after all: the words it was given were the right ones)
  await settle();
  assert.deepEqual(u.writes, ['No music now']);
  // a NAS that hangs on the last song's words: the same — and the "nothing plays" words wait behind them, they do not pile up
  u = nowUnit({ closeMs: 60 });
  u.hold = true; u.N.write();
  t0 = Date.now();
  assert.equal(await u.N.close(), false);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(u.held.length, 1, 'one write at a time');
  u.hold = false; u.held.shift()(); await settle();
  assert.deepEqual(u.writes, ['Now: Wake up', 'No music now']);
  // a folder that can't be written: no page is left to be told — it is noted in the player's log, and the exit goes on
  u = nowUnit(); u.fail = 'EROFS: read-only file system';
  assert.equal(await u.N.close(), false);
  assert.deepEqual([u.toasts, u.logs.length, /EROFS/.test(u.logs[0])], [[], 1, true]);
  // turned off, or no folder for a file: nothing is written
  for (const nowOut of [{ on: false }, { folder: '' }]) {
    u = nowUnit({ nowOut });
    assert.equal(await u.N.close(), false);
    await settle();
    assert.deepEqual([u.writes, u.P.listenerCount('change')], [[], 0]);
  }
});

// ---------------- item 4: a log made ready for paper (the browser prints it or saves it as a PDF) ----------------
const LP = require('../server/audio/log-print');
const PLAY_DEC = [
  '──────── Friday 25 December 2026 ────────',
  '07:03:48  ♪ “Morning Song” · 07:00:00–07:03:48 · played 3:48 of 3:48 — played to the end',
  '07:05:00  ♪ “Tom & <Jerry>” · scheduled “Morning class” (07:00) · 07:03:50–07:05:00 · played 1:10 of 4:00 — stopped at 1:10',
  '',
  '──────── Saturday 26 December 2026 ────────',
  '06:59:00  ⏰ “Morning Song” — its set time, 07:00',
  '07:03:48  ♪ “Morning Song” · 07:00:00–07:03:48 · played 3:48 of 3:48 — played to the end',
  '07:04:00  ⤼ “Broken” — not played (the file was not found)',
  '07:10:00  ♪ “Evening Song” · from folder “Bhajans” · 07:04:00–07:10:00 · played 6:00 of 6:00 — played to the end',
  ''].join('\n');
const SCHED_DEC = [
  '──────── Saturday 26 December 2026 ────────',
  '07:00:00  ▶ “Morning class” (07:00) started — 2 songs',
  '07:00:01    ♪ “Morning Song” 07:00:00–07:03:48',
  '09:00:00  ●  Recorder: saved Class 2026-12-26 07-00-00.mp3 (2:00:00, 165 MB)',
  ''].join('\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
async function printSetup(opts = {}) {
  const env = await makeApp(opts);
  const A = env.app.merged.audio;
  env.LP = A.parts.logPrint;
  env.LP.now = () => new Date(2026, 11, 26, 10, 30);                    // Saturday 26 December 2026
  for (const [dir, text] of [['Play log', PLAY_DEC], ['Schedule log', SCHED_DEC]]) {
    fs.mkdirSync(path.join(A.dataDir, dir), { recursive: true });
    fs.writeFileSync(path.join(A.dataDir, dir, '2026-12.txt'), text);
  }
  fs.writeFileSync(path.join(A.dataDir, 'Play log', '2026-11.txt'), '──────── Monday 30 November 2026 ────────\n08:03:00  ♪ “November Song” · 08:00:00–08:03:00 · played 3:00 of 3:00 — played to the end\n');
  return env;
}

test('print a log: the days (today, yesterday, this week, this month, last month, from – to) by the Pi’s clock', () => {
  const sat = new Date(2026, 11, 26, 10, 30);
  assert.deepEqual(LP.daysOf('today', sat), ['2026-12-26', '2026-12-26']);
  assert.deepEqual(LP.daysOf('yesterday', sat), ['2026-12-25', '2026-12-25']);
  assert.deepEqual(LP.daysOf('week', sat), ['2026-12-21', '2026-12-26'], 'from Monday');
  assert.deepEqual(LP.daysOf('week', new Date(2026, 11, 27, 9, 0)), ['2026-12-21', '2026-12-27'], 'a Sunday ends the week');
  assert.deepEqual(LP.daysOf('month', sat), ['2026-12-01', '2026-12-26']);
  assert.deepEqual(LP.daysOf('last', sat), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(LP.daysOf('last', new Date(2027, 0, 5)), ['2026-12-01', '2026-12-31'], 'over the new year');
  assert.equal(LP.daysOf('own', sat), null);
  assert.deepEqual(LP.months('2026-11-30', '2027-01-02'), ['2026-11', '2026-12', '2027-01']);
  assert.equal(LP.datesWords('2026-12-25', '2026-12-26'), 'Friday 25 December 2026 to Saturday 26 December 2026');
});

test('print a log: “Everything played” — only the songs that played, each song’s total, the name and the logo at the top', async () => {
  const env = await printSetup();
  await env.H.printHeadSet({ name: 'Peace Centre <Vizag>', logo: 'data:image/png;base64,' + PNG.toString('base64') });
  // this week, only the songs that played, with each song's total
  let r = await env.LP.make({ kind: 'play', days: 'week', totals: '1' });
  assert.deepEqual([r.ok, r.rows, r.title, r.ask.from, r.ask.to, r.ask.songs, r.ask.totals], [true, 4, 'Songs played', '2026-12-21', '2026-12-26', true, true]);
  const h = r.html;
  assert.ok(h.includes('<h1>Peace Centre &lt;Vizag&gt;</h1>') && !h.includes('<Vizag>'), 'the name, never as HTML');
  assert.ok(h.includes(`<img alt="" src="data:image/png;base64,${PNG.toString('base64')}">`), 'the logo is in the page itself');
  assert.ok(h.includes('<h2>Songs played — Monday 21 December 2026 to Saturday 26 December 2026</h2>'));
  assert.ok(h.includes('<h3>Friday 25 December 2026</h3>') && h.includes('<h3>Saturday 26 December 2026</h3>'));
  assert.ok(h.includes('<td class="t">07:00:00</td><td class="t">07:03:48</td><td>Morning Song</td><td class="dim">Queue</td><td class="n">3:48</td><td class="dim">to the end</td>'));
  assert.ok(h.includes('<td>Tom &amp; &lt;Jerry&gt;</td><td class="dim">Schedule: Morning class (07:00)</td><td class="n">1:10</td><td class="dim">stopped at 1:10</td>'));
  assert.ok(h.includes('<td class="dim">Folder: Bhajans</td>'));
  assert.ok(!h.includes('Broken') && !h.includes('its set time'), 'no notes, no songs that did not play');
  assert.ok(h.includes('<h3>Each song</h3>') && h.includes('<tr><td>Morning Song</td><td class="n">2</td><td class="n">0:07:36</td></tr>'));
  assert.ok(h.includes('<p><b>4 songs played</b> (3 different) · 0:14:46 of music</p>'));
  assert.ok(h.includes('<title>Peace Centre &lt;Vizag&gt; — Songs played — Monday 21 December 2026 to Saturday 26 December 2026</title>'));
  assert.match(h, /Made by BK \(Pi\) Player [\d.]+<br>26 December 2026 at 10:30/);
  assert.ok(!h.includes('November Song'));
  // everything, one day: the notes and what did not play are there; no day headings; no totals unless asked for
  r = await env.LP.make({ kind: 'play', days: 'today', songs: '0' });
  assert.deepEqual([r.rows, r.title, r.ask.totals], [4, 'Everything played', false]);
  assert.ok(r.html.includes('<td>Broken</td><td>Queue</td><td class="n">—</td><td>not played (the file was not found)</td>'));
  assert.ok(r.html.includes('<td colspan="4">Set time: “Morning Song” — its set time, 07:00</td>'));
  assert.ok(!r.html.includes('<h3>') && !r.html.includes('Each song'));
  // last month reads last month's file; from – to the wrong way round is put right
  r = await env.LP.make({ kind: 'play', days: 'last' });
  assert.ok(r.rows === 1 && r.html.includes('November Song') && r.html.includes('Songs played — Sunday 1 November 2026 to Monday 30 November 2026'));
  r = await env.LP.make({ kind: 'play', days: 'own', from: '2026-12-25', to: '2026-11-30' });
  assert.deepEqual([r.ask.from, r.ask.to, r.rows], ['2026-11-30', '2026-12-25', 3]);
  // nothing in the log; no days chosen
  r = await env.LP.make({ kind: 'play', days: 'own', from: '2026-12-01', to: '2026-12-02' });
  assert.ok(r.ok && r.rows === 0 && r.html.includes('<p>Nothing is in the log for these days.</p>'));
  assert.equal((await env.H.printLog({ kind: 'play', days: 'own', from: '2026-12-01', to: '2026-12-02' })).error, 'Nothing is in the log for these days.');
  assert.equal((await env.H.printLog({ kind: 'play', days: 'own', from: '2026-12-01' })).error, 'Choose both days.');
  assert.equal((await env.H.printLog({ kind: 'play', days: 'own', from: '2026-12-01', to: 'tomorrow' })).error, 'Choose both days.');
  // the request the dialog asks first: how many lines, and the address to open
  r = await env.H.printLog({ kind: 'play', days: 'today', songs: true, totals: true });
  assert.deepEqual(r, { ok: true, rows: 2, title: 'Songs played', from: '2026-12-26', to: '2026-12-26', dates: 'Saturday 26 December 2026', path: '/audio/api/logprint.html',
    query: 'kind=play&days=own&from=2026-12-26&to=2026-12-26&songs=1&totals=1' });
  await env.app.stop();
});

test('print a log: the “Schedule log”; the page the Pi serves has the button “Print or save as PDF…” and one script of its own', async () => {
  const env = await printSetup({ listen: true }), key = env.app.ctx.getKey(), port = env.app.port;
  let r = await env.LP.make({ kind: 'sched', days: 'today', totals: '1' });
  assert.deepEqual([r.rows, r.title, r.ask.songs, r.ask.totals], [3, 'Schedule log', false, false]);
  assert.ok(r.html.includes('<th class="t">Time</th><th>What happened</th>'));
  assert.ok(r.html.includes('<tr><td class="t">07:00:00</td><td>▶ “Morning class” (07:00) started — 2 songs</td></tr>'));
  assert.ok(r.html.includes('<tr><td class="t">07:00:01</td><td class="in">♪ “Morning Song” 07:00:00–07:03:48</td></tr>'), 'a detail line is set in');
  assert.ok(r.html.includes('●  Recorder: saved Class 2026-12-26 07-00-00.mp3 (2:00:00, 165 MB)'), 'what the recorder did is in the Schedule log');
  // over HTTP
  let a = await get(port, `/api/logprint.html?k=${key}&kind=sched&days=today`);
  assert.deepEqual([a.status, a.type, a.cache], [200, 'text/html; charset=utf-8', 'no-store']);
  assert.ok(a.text.includes('<button type="button" id="go">Print or save as PDF…</button>') && a.text.includes('In the print window choose your printer — or “Save as PDF”.'));
  assert.ok(a.text.includes('@media print { .bar { display: none; } }'), 'the bar is not printed');
  const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(a.text);
  assert.ok(nonce && a.text.includes(`<script nonce="${nonce[1]}">`) && (a.text.match(/<script/g) || []).length === 1, 'one script, allowed by its own number');
  assert.ok(a.text.includes("default-src 'none'; img-src data:; style-src 'unsafe-inline'"));
  assert.ok(!a.text.includes('setTimeout(function(){window.print()}') && !a.text.includes(key));
  const b = await get(port, `/api/logprint.html?k=${key}&kind=sched&days=today`);
  assert.notEqual(/nonce-([A-Za-z0-9+/=]+)/.exec(b.text)[1], nonce[1], 'a new number each time');
  // &print=1: the print window opens by itself
  a = await get(port, `/api/logprint.html?k=${key}&kind=play&days=own&from=2026-12-26&to=2026-12-26&songs=1&totals=1&print=1`);
  assert.ok(a.status === 200 && a.text.includes('setTimeout(function(){window.print()},300)') && a.text.includes('<h3>Each song</h3>'));
  // nothing in the log: the page says so; no days: an error; the key is needed
  a = await get(port, `/api/logprint.html?k=${key}&kind=play&days=own&from=2026-12-01&to=2026-12-01`);
  assert.ok(a.status === 200 && a.text.includes('Nothing is in the log for these days.'));
  a = await get(port, `/api/logprint.html?k=${key}&kind=play&days=own`);
  assert.deepEqual([a.status, JSON.parse(a.text)], [400, { ok: false, error: 'Choose both days.' }]);
  assert.equal((await get(port, '/api/logprint.html?k=nope&days=today')).status, 403);
  await env.app.stop();
});

test('print a log: the name and the logo are kept, checked, locked like Settings — and both are in the settings backup', async () => {
  const env = await printSetup(), A = env.app.merged.audio, logo = path.join(A.dataDir, 'print-logo');
  assert.deepEqual(await env.H.printHead(), { ok: true, name: '', logo: '', logoMax: 1048576 });
  const url = 'data:image/png;base64,' + PNG.toString('base64');
  let r = await env.H.printHeadSet({ name: '  Peace Centre\nVizag ' + 'x'.repeat(200), logo: url });
  assert.deepEqual([r.ok, r.name.length, r.name.slice(0, 19), r.logo], [true, 120, 'Peace Centre Vizag ', url]);
  assert.ok(fs.readFileSync(logo).equals(PNG));
  assert.equal(env.app.cfg.get('printName'), r.name);
  // not a picture (an SVG can carry a script), too big: refused, the old one stays
  for (const bad of ['data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64'),
    'data:image/png;base64,' + Buffer.from('this is no picture at all').toString('base64'), 'https://example.com/logo.png', 'data:text/html;base64,PGI+']) {
    assert.equal((await env.H.printHeadSet({ logo: bad })).error, 'That picture could not be read. Use a PNG or JPG file.');
  }
  assert.equal((await env.H.printHeadSet({ logo: 'data:image/png;base64,' + Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]).toString('base64') })).error, 'That picture is too big (1 MB at most)');
  assert.ok(fs.readFileSync(logo).equals(PNG));
  // a JPG, a GIF and a WebP are pictures too
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 1)]);
  assert.equal((await env.H.printHeadSet({ logo: 'data:image/jpeg;base64,' + jpg.toString('base64') })).logo, 'data:image/jpeg;base64,' + jpg.toString('base64'));
  assert.deepEqual([LP.pictureType(Buffer.from('GIF89a' + 'x'.repeat(10), 'latin1')), LP.pictureType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), LP.pictureType(Buffer.from('<svg xmlns="x">    ', 'latin1'))], ['image/gif', 'image/webp', '']);
  // a name alone leaves the logo; '' takes the logo away
  r = await env.H.printHeadSet({ name: 'Hall' });
  assert.deepEqual([r.name, r.logo.slice(0, 15)], ['Hall', 'data:image/jpeg']);
  await env.H.printHeadSet({ logo: url });
  // both are in the backup (the name with the settings, the logo as a settings file), and a restore puts them back
  const snap = env.app.backup.snapshot();
  assert.equal(snap.config.printName, 'Hall');
  assert.equal(snap.files['audio/print-logo'], PNG.toString('base64'));
  r = await env.H.printHeadSet({ logo: '', name: '' });
  assert.deepEqual([r.name, r.logo, fs.existsSync(logo)], ['', '', false]);
  const back = await env.app.backup.restore(snap);
  assert.equal(back.ok, true, back.error);
  assert.ok(fs.readFileSync(logo).equals(PNG), 'the logo is back');
  assert.equal(back.next.printName, 'Hall');
  // changing is locked like Settings; looking and printing are not
  const locked = A.lock.locked;
  assert.deepEqual([locked.has('printHeadSet'), locked.has('printHead'), locked.has('printLog')], [true, false, false]);
  await env.app.stop();
});

// ---------------- item 5: Recorders 1, 2 and 3, beside the Recorder ----------------
const { RecRack, rackHandlers, RACK_LOCKED } = require('../server/audio/rec-rack');
// the Recorder and the three recorders, on pretend sound cards: the player plays on "Device"; Device_1, Mixer and Line have inputs
function rackSetup(o = {}) {
  const env = recSetup(o);
  env.rack = new RecRack({ cfg: env.cfg, main: env.rec, dataDir: path.join(env.dir, 'data'), musicDir: env.music, log: (m) => env.logs.push(m), toast: (m, e) => env.toasts.push({ m, e: !!e }),
    hist: (l) => env.hist.push(...l), outCard: () => 'alsa/default:CARD=Device', clockOk: () => (o.clockOk ? o.clockOk() : true), folderOk: (p) => p.startsWith(env.dir), now: () => env.clock.t,
    engine: { spawn: env.fx.spawn, run: async (cmd) => (cmd === 'arecord' ? (env.arecordL !== undefined ? env.arecordL : ARECORD_L) : ''), readFile: () => '',
      freeSpace: async (d) => (env.freeOf ? env.freeOf(d) : env.free), idleMs: 3000 } });
  env.RH = rackHandlers(env.rack);
  env.fedOf = {};                                        // the bytes of sound each input has given
  // sound for every input that is open (480 frames = 1920 bytes each)
  env.feed = (frames = 480, v = 1000) => { for (const p of env.fx.procs) if (p.cmd === 'arecord' && !p.done) { p.feed(pcm(frames, v)); env.fedOf[p.dev] = (env.fedOf[p.dev] || 0) + frames * 4; } };
  env.open = () => env.fx.procs.filter(p => p.cmd === 'arecord' && !p.done).map(p => p.dev).sort();
  env.to = async (t, v = 1000) => { env.clock.t = t; env.feed(480, v); await env.rack.tick(); await settle(); };       // the clock is set, sound comes in, the recorders look
  env.step = (ms = 500, v = 1000) => env.to(env.clock.t + ms, v);
  env.files = (dir = env.recDir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /\.(mp3|wav|flac)$/.test(n)).sort() : []);
  env.soundIn = (name, dir = env.recDir) => fs.statSync(path.join(dir, name)).size - 4;
  env.said = () => env.toasts.splice(0).map(t => (t.e ? '! ' : '') + t.m);
  return env;
}

test('Recorders 1, 2 and 3: only Recorder 1 is there at first; their settings are kept as recRack (a list of three) and checked like the desktop’s editor', async () => {
  const env = rackSetup(), { RH, cfg, h } = env;
  env.clock.t = at(6, 0);
  let info = await RH.rackInfo();
  assert.deepEqual(info.units.map(u => [u.n, u.title, u.name, u.settings.use, u.state.state, u.state.on]),
    [[0, 'Recorder 1', 'Recorder 1', true, 'Ready', false], [1, 'Recorder 2', 'Recorder 2', false, 'Ready', false], [2, 'Recorder 3', 'Recorder 3', false, 'Ready', false]]);
  assert.deepEqual(info.units[0].settings, { use: true, name: '', input: '', inputName: '', format: 'mp3', kbps: 192, mono: false, gain: 100, folder: '', split: 0, silence: 60,
    enabled: false, times: [], repeat: 'daily', days: [], date: '' });
  // the inputs: a sound card's input, never the card the player plays on — and no "what the player plays"
  assert.deepEqual(info.inputs.map(i => i.id).sort(), [LINE, MIC, MIXER].sort());
  assert.equal(info.sourceNote, 'On the Pi a recorder records from a sound card’s input. “What this player plays” is not a source here.');
  assert.deepEqual([info.units[0].folder, info.defaultFolder, info.units[0].fileExample, info.minFree, info.clockWait], [env.recDir, env.recDir, 'Recorder 1 2026-12-10 06-00-00.mp3', 500 * MB, false]);
  assert.deepEqual([info.splitList.length, info.silenceList.length, info.formats, RACK_LOCKED], [6, 5, ['mp3', 'wav', 'flac'], ['rackSave', 'rackUse']]);
  // saved: cleaned, the times in order
  let r = await RH.rackSave({ n: 0, item: { name: 'Hall: Mic?', input: MIXER, format: 'flac', mono: true, gain: 250, split: 60, silence: 120, enabled: true,
    times: [{ t: '08:00', until: '09:00' }, { t: '07:00', until: '08:00' }, { t: '19:00' }], repeat: 'days', days: [1, 3, 9, 1, 4] } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.msg, 'Hall Mic: saved');
  const s = r.unit.settings, label = info.inputs.find(i => i.id === MIXER).label;
  assert.deepEqual([s.name, s.input, s.inputName, s.format, s.mono, s.gain, s.split, s.silence, s.enabled, s.repeat, s.days], ['Hall Mic', MIXER, label, 'flac', true, 200, 60, 120, true, 'days', [1, 3, 4]]);
  assert.deepEqual(s.times, [{ t: '07:00', until: '08:00' }, { t: '08:00', until: '09:00' }, { t: '19:00', until: '' }]);
  assert.ok(Array.isArray(cfg.data.recRack) && cfg.data.recRack.length === 3 && cfg.data.recRack[0].name === 'Hall Mic' && cfg.data.recRack[1].use === false, 'saved as recRack, a list of three');
  assert.deepEqual([r.unit.state.state, r.unit.state.bad, r.unit.fileExample], ['Next 07:00–08:00', false, 'Hall Mic 2026-12-10 06-00-00.flac']);      // (a Thursday, 06:00)
  r = await RH.rackSave({ n: 0, item: { gain: 80 } });                       // one setting alone leaves the others
  assert.deepEqual([r.unit.settings.gain, r.unit.settings.name, r.unit.settings.times.length], [80, 'Hall Mic', 3]);
  // what the editor refuses, in its words
  const bad = async (item, n = 0) => (await RH.rackSave({ n, item })).error;
  assert.equal(await bad({ times: [{ t: '07:00', until: '08:30' }, { t: '08:00', until: '09:00' }] }), '07:00–08:30 runs into 08:00. One recorder makes one recording at a time: use another recorder for one of them.');
  assert.equal(await bad({ times: [{ t: '07:00', until: '08:00' }, { t: '' }] }), 'Type the time it starts in every row, or take the row out.');
  assert.equal(await bad({ times: [{ t: '07:00' }, { t: '07:00', until: '09:00' }] }), 'Two rows start at the same time.');
  assert.equal(await bad({ times: [] }), 'Add the time it starts, or take the tick off “Record by itself”.');
  assert.equal(await bad({ days: [] }), 'Choose at least one day.');
  assert.equal(await bad({ repeat: 'date', date: '' }), 'Choose the date.');
  assert.equal(await bad({ repeat: 'date', date: '2026-12-09' }), 'That date is over.');
  assert.equal(await bad({ input: 'default' }), 'Choose a sound input from the list');
  assert.match(await bad({ input: 'plughw:CARD=Device,DEV=0' }), /^The player plays on “.+” — a recorder records from another sound card$/);
  assert.equal(await bad({ folder: 'Recordings' }), 'Recordings can go to a folder of the music library, a pendrive or the NAS');
  assert.equal(await bad({ folder: path.join(os.tmpdir(), 'elsewhere') }), 'Recordings can go to a folder of the music library, a pendrive or the NAS');
  assert.equal(await bad({ split: 45 }), 'New file: choose one of the list');
  assert.equal(await bad({ silence: 10 }), 'Warn when no sound comes in: choose one of the list');
  assert.equal(await bad({ enabled: true, times: [{ t: '10:00', until: '11:00' }] }, 1), 'Choose the sound input it records from.');
  assert.equal(await bad({ gain: 50 }, 3), 'There is no such recorder');
  assert.equal((await RH.rackInfo()).units[0].settings.times.length, 3, 'nothing of it was saved');
  // one date; a time that ends the next day; times off: a row that is not filled in does not matter
  r = await RH.rackSave({ n: 0, item: { repeat: 'date', date: '2026-12-12', times: [{ t: '22:00', until: '01:00' }] } });
  assert.deepEqual([r.ok, r.unit.state.state], [true, 'Next: Sat 12 Dec 22:00–01:00']);
  r = await RH.rackSave({ n: 0, item: { enabled: false, times: [{ t: '' }, { t: '09:00', until: '09:00' }] } });
  assert.deepEqual([r.ok, r.unit.settings.times, r.unit.state.state], [true, [{ t: '09:00', until: '' }], 'Its times are off']);
  // Recorder 2 and 3 are turned on in Settings; Recorder 1 is always there; their settings are kept while off
  assert.equal(RH.rackUse({ n: 0, use: false }).error, 'Recorder 1 is always there');
  assert.equal((await RH.rackStart({ n: 1 })).error, 'Recorder 2 is turned off');
  assert.deepEqual(RH.rackUse({ n: 1, use: true }), { ok: true, use: true, msg: 'Recorder 2: on' });
  r = await RH.rackSave({ n: 1, item: { input: MIXER, name: 'Second' } });
  assert.equal(r.note, '“Hall Mic” records from this input too: one input goes to one recorder at a time.');
  await h.recSettings({ input: MIXER });
  r = await RH.rackSave({ n: 1, item: { gain: 90 } });
  assert.equal(r.note, 'The Recorder and “Hall Mic” record from this input too: one input goes to one recorder at a time.');
  info = await RH.rackInfo();
  assert.deepEqual(info.inputs.find(i => i.id === MIXER).usedBy, [{ n: -1, name: 'Recorder' }, { n: 0, name: 'Hall Mic' }, { n: 1, name: 'Second' }]);
  assert.deepEqual(info.inputs.find(i => i.id === LINE).usedBy, []);
  assert.deepEqual(RH.rackUse({ n: 1, use: false }), { ok: true, use: false, msg: 'Recorder 2: off' });
  assert.deepEqual([cfg.data.recRack[1].use, cfg.data.recRack[1].input, cfg.data.recRack[1].name, cfg.data.recRack[2].use], [false, MIXER, 'Second', false]);
  assert.deepEqual(env.rack.brief().map(b => [b.n, b.use, b.name, b.on, b.secs, b.secsAt]), [[0, true, 'Hall Mic', false, 0, 0], [1, false, 'Second', false, 0, 0], [2, false, 'Recorder 3', false, 0, 0]]);
  await env.rack.close(); await env.rec.close();
});

const DESK = 'plughw:CARD=Desk,DEV=0';
test('the three recorders and the Recorder record at the same time, each from its own input and into its own file; two never get the same file name', async () => {
  const env = rackSetup(), { RH, h, cfg } = env;
  env.arecordL = ARECORD_L.trimEnd() + '\ncard 6: Desk [Desk Mixer], device 0: USB Audio [USB Audio]\n';
  await h.recSettings({ input: MIC, format: 'flac' });
  RH.rackUse({ n: 1, use: true }); RH.rackUse({ n: 2, use: true });
  assert.equal((await RH.rackStart({ n: 0 })).error, 'Recorder 1 can’t record: no sound input is chosen');
  await RH.rackSave({ n: 0, item: { input: MIXER, format: 'flac' } });
  await RH.rackSave({ n: 1, item: { input: LINE, format: 'wav', name: 'Talk' } });
  await RH.rackSave({ n: 2, item: { input: DESK, format: 'wav', name: 'Talk' } });         // the same name, the same folder, the same second
  assert.equal((await h.recStart({})).ok, true);
  let r = await RH.rackStart({ n: 0 });
  assert.deepEqual([r.ok, r.file, r.msg], [true, 'Recorder 1 2026-12-10 07-00-00.flac', 'Recorder 1: records — Recorder 1 2026-12-10 07-00-00.flac']);
  assert.equal((await RH.rackStart({ n: 0 })).error, 'Recorder 1 is recording already');
  const [a, b] = await Promise.all([RH.rackStart({ n: 1 }), RH.rackStart({ n: 2 })]);
  assert.deepEqual([a.ok, b.ok], [true, true]);
  assert.deepEqual([a.file, b.file].sort(), ['Talk 2026-12-10 07-00-00 (2).wav', 'Talk 2026-12-10 07-00-00.wav'], 'two recorders never choose the same file name');
  assert.deepEqual(env.open(), [DESK, LINE, MIC, MIXER].sort(), 'four inputs, one for each');
  assert.equal(env.rack.recording(), true);
  env.feed(48000);
  assert.deepEqual(env.rack.brief().map(x => [x.on, x.secs, x.planned, x.state]), [[true, 1, false, 'Records until you press Stop'], [true, 1, false, 'Records until you press Stop'], [true, 1, false, 'Records until you press Stop']]);
  assert.equal(env.rec.state().secs, 1);
  assert.deepEqual(env.files(), ['Recorder 1 2026-12-10 07-00-00.flac', 'Recording 2026-12-10 07-00-00.flac', 'Talk 2026-12-10 07-00-00 (2).wav', 'Talk 2026-12-10 07-00-00.wav']);
  for (const n of env.files()) assert.equal(env.soundIn(n), 48000 * 4, n);
  // each has its own note of what it records (a power cut: each one's file is finished)
  assert.deepEqual(fs.readdirSync(path.join(env.dir, 'data')).filter(n => /^recording/.test(n)).sort(), ['recording-rack1.json', 'recording-rack2.json', 'recording-rack3.json', 'recording.json']);
  // the player may not move onto a card one of them records from
  assert.match(env.rack.cardBusy('alsa/plughw:CARD=Mixer,DEV=0'), /^“Recorder 1” is recording from “.+” — stop the recording first, or let the player play on another sound card$/);
  assert.match(env.rec.cardBusy('alsa/plughw:CARD=Device_1,DEV=0'), /^The Recorder is recording from /);
  assert.equal(env.rack.cardBusy('alsa/plughw:CARD=Other,DEV=0'), null);
  // on or off while it records: not; stop and save
  assert.equal(RH.rackUse({ n: 1, use: false }).error, 'Talk is recording now — stop it first');
  r = await RH.rackStop({ n: 0 });
  assert.deepEqual([r.ok, r.file, r.planned, r.msg], [true, 'Recorder 1 2026-12-10 07-00-00.flac', false, 'Recorder 1: saved — Recorder 1 2026-12-10 07-00-00.flac (0:01, 1 MB)']);
  assert.equal((await RH.rackStop({ n: 0 })).error, 'Recorder 1 is not recording');
  assert.deepEqual(env.hist.filter(l => /Recorder 1:/.test(l)), ['●  Recorder 1: ⚠ can’t record: no sound input is chosen',          // (what it did, and what it could not do, is in the Schedule log)
    '●  Recorder 1: records — Recorder 1 2026-12-10 07-00-00.flac', '●  Recorder 1: saved Recorder 1 2026-12-10 07-00-00.flac (0:01, 1 MB)']);
  assert.equal(env.rack.brief()[0].state, 'Saved: Recorder 1 2026-12-10 07-00-00.flac');
  // one input goes to one recorder at a time — for the three and for the Recorder
  await RH.rackSave({ n: 0, item: { input: LINE } });
  r = await RH.rackStart({ n: 0 });
  assert.match(r.error, /^Recorder 1 can’t record: “Talk” is recording from “.+” — one sound input goes to one recorder at a time$/);
  assert.deepEqual([env.rack.brief()[0].bad, env.rack.brief()[0].state.slice(0, 40)], [true, 'Can’t record: “Talk” is recording from “']);
  await h.recStop();
  await h.recSettings({ input: DESK });
  assert.match((await h.recStart({})).error, /^“Talk” is recording from “.+” — one sound input goes to one recorder at a time$/);
  assert.equal(h.recLevels().error, '“Talk” is recording from this input');
  // never the card the player plays on (a setting put there by hand)
  cfg.set({ recRack: cfg.data.recRack.map((c, n) => (n === 0 ? { ...c, input: 'plughw:CARD=Device,DEV=0' } : c)) });
  assert.match((await RH.rackStart({ n: 0 })).error, /^Recorder 1 can’t record: the player plays on “.+” — choose another sound input$/);
  assert.equal(env.toasts.length, 0, 'what a page asked for is answered to that page, not said to all');
  await env.rack.close(); await env.rec.close();
  assert.deepEqual([env.open(), env.rack.recording()], [[], false]);
  assert.equal(env.files().length, 4);
});

test('a recorder records by itself at its times — “Scheduler on” does not turn them off; two times that meet give two files with nothing lost', async () => {
  const env = rackSetup(), { RH, cfg } = env;
  cfg.set({ schedulerOn: false });
  env.clock.t = at(6, 59, 50);
  await RH.rackSave({ n: 0, item: { name: 'Class', input: MIXER, format: 'flac', silence: 0, enabled: true, times: [{ t: '07:00', until: '08:00' }, { t: '08:00', until: '09:00' }] } });
  await env.step();
  assert.deepEqual([env.open(), env.rack.brief()[0].state], [[], 'Next 07:00–08:00']);
  await env.to(at(7, 0, 0, 200));
  assert.deepEqual(env.said(), ['Class: records until 08:00']);
  assert.equal(env.hist[env.hist.length - 1], '●  Class: records until 08:00');
  let b = env.rack.brief()[0];
  assert.deepEqual([b.on, b.planned, b.until, b.state, b.file, b.bad], [true, true, at(8, 0), 'Records until 08:00', 'Class 2026-12-10 07-00-00.flac', false]);
  assert.ok(cfg.data.recRackRuns['rack0|2026-12-10|07:00'].started);
  for (const t of [at(7, 0, 5), at(7, 30), at(7, 59, 59, 800)]) await env.to(t);
  assert.deepEqual(env.files(), ['Class 2026-12-10 07-00-00.flac']);
  // 08:00: the next time begins where this one ends — the sound moves over into a new file
  env.clock.t = at(8, 0, 0, 300);
  const look = env.rack.tick();
  for (let i = 0; i < 60 && env.rack.brief()[0].file === 'Class 2026-12-10 07-00-00.flac'; i++) { env.feed(); await settle(1); }
  await look; await settle();
  assert.deepEqual(env.said(), ['Class: records until 09:00']);
  b = env.rack.brief()[0];
  assert.deepEqual([b.on, b.until, b.file, b.part], [true, at(9, 0), 'Class 2026-12-10 08-00-00.flac', 2]);
  assert.deepEqual([cfg.data.recRackRuns['rack0|2026-12-10|07:00'].done, !!cfg.data.recRackRuns['rack0|2026-12-10|08:00'].started], [true, true]);
  await env.to(at(8, 30));
  // 09:00: stopped and saved
  await env.to(at(9, 0, 0, 100));
  assert.match(env.said().join('|'), /^Class: saved — Class 2026-12-10 08-00-00\.flac \(0:0\d\)$/);
  assert.deepEqual([env.open(), env.files()], [[], ['Class 2026-12-10 07-00-00.flac', 'Class 2026-12-10 08-00-00.flac']]);
  assert.equal(env.soundIn('Class 2026-12-10 07-00-00.flac') + env.soundIn('Class 2026-12-10 08-00-00.flac'), env.fedOf[MIXER], 'every piece of sound is in one of the two files');
  assert.ok(env.soundIn('Class 2026-12-10 07-00-00.flac') > 0 && env.soundIn('Class 2026-12-10 08-00-00.flac') > 0);
  assert.equal(cfg.data.recRackRuns['rack0|2026-12-10|08:00'].done, true);
  assert.equal(env.rack.brief()[0].state, 'Saved: Class 2026-12-10 08-00-00.flac · Next: tomorrow 07:00–08:00');
  const lines = env.hist.filter(l => /Class:/.test(l));
  assert.equal(lines[0], '●  Class: records until 08:00');
  assert.match(lines[1], /^●  Class: saved Class 2026-12-10 07-00-00\.flac \(0:0\d, 1 MB\) — it goes on in Class 2026-12-10 08-00-00\.flac$/);
  assert.equal(lines[2], '●  Class: records until 09:00');
  assert.match(lines[3], /^●  Class: saved Class 2026-12-10 08-00-00\.flac \(0:0\d, 1 MB\)$/);
  assert.equal(lines.length, 4);
  // nothing more today
  await env.to(at(9, 0, 5)); await env.to(at(12, 0));
  assert.deepEqual([env.open(), env.said()], [[], []]);
  await env.rack.close(); await env.rec.close();
});

test('a recorder’s times wait for the Pi’s clock; chosen days and one date; a time without an end records until Stop', async () => {
  let ok = false;
  const env = rackSetup({ clockOk: () => ok }), { RH } = env;
  env.clock.t = at(6, 59);
  await RH.rackSave({ n: 0, item: { input: MIXER, format: 'flac', silence: 0, enabled: true, times: [{ t: '07:00', until: '08:00' }] } });
  await env.to(at(7, 0, 1)); await env.to(at(7, 5));
  assert.deepEqual([env.open(), env.said(), env.rack.brief()[0].state, env.rack.brief()[0].bad, (await RH.rackInfo()).clockWait], [[], [], 'Waits for the Pi’s clock to be set', true, true]);
  ok = true;                                             // the clock is right: the rest of its time is recorded
  await env.to(at(7, 5, 1));
  assert.deepEqual(env.said(), ['Recorder 1: records until 08:00 (its time began at 07:00)']);
  await env.to(at(8, 0, 1)); env.said();
  // chosen days: Thursday is not among them
  await RH.rackSave({ n: 0, item: { repeat: 'days', days: [5, 6], times: [{ t: '10:00', until: '11:00' }] } });
  await env.to(at(10, 0, 1));
  assert.deepEqual([env.open(), env.rack.brief()[0].state], [[], 'Saved: Recorder 1 2026-12-10 07-05-01.flac · Next: tomorrow 10:00–11:00']);
  // one date, without an end: it records until Stop is pressed
  await RH.rackSave({ n: 0, item: { repeat: 'date', date: '2026-12-10', times: [{ t: '11:00' }] } });
  await env.to(at(11, 0, 1));
  assert.deepEqual(env.said(), ['Recorder 1: records — press Stop to end it']);
  await env.to(at(15, 0));
  assert.deepEqual([env.rack.brief()[0].on, env.rack.brief()[0].until, env.rack.brief()[0].state], [true, 0, 'Records until you press Stop']);
  const r = await RH.rackStop({ n: 0 });
  assert.deepEqual([r.ok, r.planned], [true, true]);
  await env.to(at(15, 0, 30));
  assert.deepEqual([env.open(), env.rack.brief()[0].state], [[], 'Saved: Recorder 1 2026-12-10 11-00-01.flac · Its date is over']);
  await env.rack.close(); await env.rec.close();
});

test('the input unplugged or the drive gone during a time: what was recorded is saved, and it is tried again until the end of its time', async () => {
  const env = rackSetup(), { RH } = env, eng = env.rack.units[0].eng;
  env.clock.t = at(6, 59);
  await RH.rackSave({ n: 0, item: { name: 'Class', input: MIXER, format: 'flac', silence: 0, enabled: true, times: [{ t: '07:00', until: '08:00' }] } });
  await env.to(at(7, 0, 1));
  assert.deepEqual(env.said(), ['Class: records until 08:00']);
  env.feed(4800);
  // the mixer is unplugged
  env.arecordL = ARECORD_L.split('\n').filter(l => !/Mixer/.test(l)).join('\n');
  env.fx.last('arecord').die('arecord: pcm_read:2221: read error: No such device');
  await until(() => !eng.job); await settle();
  assert.deepEqual(env.said(), ['! Class: the sound input went away — what was recorded is saved, and it is tried again until 08:00']);
  assert.deepEqual([env.files(), env.soundIn('Class 2026-12-10 07-00-01.flac')], [['Class 2026-12-10 07-00-01.flac'], env.fedOf[MIXER]]);
  let b = env.rack.brief()[0];
  assert.deepEqual([b.on, b.bad, b.state], [false, true, 'The sound input went away — what was recorded is saved, and it is tried again until 08:00']);
  assert.ok(!env.rack.runs()['rack0|2026-12-10|07:00'].done, 'its time is not over');
  // five seconds later it is tried: the input is not there — said once, tried again every 15 seconds
  await env.to(at(7, 0, 4));
  assert.deepEqual(env.said(), []);
  await env.to(at(7, 0, 7));
  const cant = env.said();
  assert.equal(cant.length, 1);
  assert.match(cant[0], /^! Class: can’t record: The sound input “.+” is not connected — it is tried again until 08:00$/);
  await env.to(at(7, 0, 12)); await env.to(at(7, 0, 23)); await env.to(at(7, 0, 39));
  assert.deepEqual([env.said(), env.open()], [[], []], 'the same thing is said once');
  // plugged in again: it records the rest, in a new file
  env.arecordL = undefined;
  await env.to(at(7, 0, 55));
  assert.deepEqual([env.said(), env.open(), env.rack.brief()[0].state], [['Class: records until 08:00'], [MIXER], 'Records until 08:00']);
  env.feed(4800);
  // the drive goes away: ffmpeg stops
  const ff = env.fx.last('ffmpeg');
  ff.stderr.emit('data', 'av_interleaved_write_frame(): Input/output error\n'); ff.done = true; ff.emit('close', 1);
  await until(() => !eng.job); await settle();
  assert.deepEqual(env.said(), ['! Class: the recording stopped: av_interleaved_write_frame(): Input/output error — what was recorded is saved, and it is tried again until 08:00']);
  await env.to(at(7, 1, 5));
  assert.deepEqual(env.said(), []);
  await env.to(at(7, 1, 12));
  assert.deepEqual(env.said(), ['Class: records until 08:00']);
  // the input no longer gives anything (no sound arrives for six seconds, looked at twice)
  env.clock.t = at(7, 2, 0); await env.rack.tick(); await settle();
  assert.equal(!!eng.job, true);
  env.clock.t = at(7, 2, 0, 500); await env.rack.tick(); await settle();
  assert.deepEqual(env.said(), ['! Class: the sound input stopped answering — what was recorded is saved, and it is tried again until 08:00']);
  await env.to(at(7, 2, 6));
  assert.deepEqual(env.said(), ['Class: records until 08:00 (its time began at 07:00)']);
  // the end of its time
  await env.to(at(8, 0, 0, 100));
  assert.match(env.said().join('|'), /^Class: saved — Class 2026-12-10 07-02-06\.flac/);
  assert.deepEqual([env.open(), env.files().length, env.rack.runs()['rack0|2026-12-10|07:00'].done], [[], 4, true]);
  const log = env.hist.filter(l => /Class:/.test(l));
  assert.ok(log.includes('●  Class: ⚠ the sound input went away — what was recorded is saved, and it is tried again until 08:00'));
  assert.equal(log.filter(l => /can’t record/.test(l)).length, 1);
  assert.equal(log.filter(l => /^●  Class: saved /.test(l)).length, 4);
  // a time that could not start at all: when it is over, it is no longer tried — and no longer says so
  env.arecordL = ARECORD_L.split('\n').filter(l => !/Mixer/.test(l)).join('\n');
  await RH.rackSave({ n: 0, item: { times: [{ t: '09:00', until: '09:10' }] } });
  await env.to(at(9, 0, 1));
  assert.match(env.said().join('|'), /^! Class: can’t record: The sound input “.+” is not connected — it is tried again until 09:10$/);
  await env.to(at(9, 10, 1));
  assert.match(env.rack.brief()[0].state, /^Can’t record: The sound input “.+” is not connected$/);
  assert.deepEqual([env.rack.units[0].tryAt, env.rack.units[0].fails], [0, 0]);
  await env.rack.close(); await env.rec.close();
});

test('a recorder’s drive nearly full: it does not start under 700 MB, and stops and saves under 500 MB; its own “New file” and “no sound” warning', async () => {
  const env = rackSetup(), { RH } = env, eng = env.rack.units[0].eng;
  env.clock.t = at(6, 59);
  const hall = path.join(env.music, 'Hall');
  await RH.rackSave({ n: 0, item: { name: 'Hall', input: MIXER, format: 'flac', folder: hall, split: 60, silence: 30, enabled: true, times: [{ t: '07:00', until: '09:00' }] } });
  env.free = 600 * MB;
  await env.to(at(7, 0, 1));
  assert.deepEqual(env.said(), ['! Hall: can’t record: its drive is almost full (600 MB free) — it is tried again until 09:00']);
  env.free = 5000 * MB;
  await env.to(at(7, 0, 17));
  assert.deepEqual(env.said(), ['Hall: records until 09:00']);
  assert.deepEqual([env.files(hall), env.files()], [['Hall 2026-12-10 07-00-17.flac'], []], 'in its own folder');
  // no sound comes in: a warning, and it goes on recording
  await env.to(at(7, 0, 30));
  await env.to(at(7, 0, 50), 0); await env.to(at(7, 1, 1), 0);
  assert.deepEqual(env.said(), ['! Hall: it records, but no sound has come in for 30 seconds — look at the cable, the mixer or the microphone']);
  assert.deepEqual([env.rack.brief()[0].on, env.rack.brief()[0].quiet, env.rack.brief()[0].state, env.rack.brief()[0].bad], [true, true, 'Records, but no sound comes in', true]);
  await env.to(at(7, 1, 5));
  assert.equal(env.hist[env.hist.length - 1], '●  Hall: the sound is back');
  assert.equal(env.rack.brief()[0].quiet, false);
  // 08:00: its "new file every hour"
  for (const t of [at(7, 30), at(7, 59, 58)]) await env.to(t);
  env.clock.t = at(8, 0, 0, 300); env.feed(); await env.rack.tick();
  for (let i = 0; i < 60 && env.rack.brief()[0].part === 1; i++) { env.feed(); await settle(1); }
  await until(() => env.hist.some(l => /it goes on in Hall 2026-12-10 08-00-00\.flac$/.test(l)));
  assert.deepEqual([env.rack.brief()[0].part, env.rack.brief()[0].file, env.files(hall).length], [2, 'Hall 2026-12-10 08-00-00.flac', 2]);
  assert.equal(env.soundIn('Hall 2026-12-10 07-00-17.flac', hall) + env.soundIn('Hall 2026-12-10 08-00-00.flac', hall), env.fedOf[MIXER]);
  // the drive fills up
  env.free = 400 * MB;
  await env.to(at(8, 0, 20));
  await until(() => !eng.job); await settle();
  assert.deepEqual(env.said(), ['! Hall: stopped and saved: its drive is almost full (400 MB free)']);
  assert.equal(env.hist.filter(l => /Hall: ⚠ stopped and saved: its drive is almost full \(400 MB free\)/.test(l)).length, 1);
  await env.to(at(8, 0, 40));
  assert.deepEqual(env.said(), ['! Hall: can’t record: its drive is almost full (400 MB free) — it is tried again until 09:00']);
  env.free = 5000 * MB;
  await env.to(at(8, 1, 0));
  assert.deepEqual(env.said(), ['Hall: records until 09:00 (its time began at 07:00)']);
  // its files, and one of them as a download
  const list = await RH.rackFiles({ n: 0 });
  assert.deepEqual([list.folder, list.files.length, list.files.filter(x => x.recording).length], [hall, 3, 1]);
  await env.rack.close(); await env.rec.close();
});

test('the player started again during a recorder’s time: the rest is recorded; stopped by hand, it does not start again for that time; a power cut', async () => {
  const env = rackSetup(), { RH } = env;
  env.clock.t = at(6, 59);
  await RH.rackSave({ n: 0, item: { name: 'Class', input: MIXER, format: 'wav', silence: 0, enabled: true, times: [{ t: '07:00', until: '08:00' }, { t: '09:00', until: '10:00' }] } });
  await env.to(at(7, 0, 1)); env.feed(4800);
  // the player is closed: the file is finished
  await env.rack.close(); await env.rec.close();
  assert.deepEqual([env.files(), env.open(), !!env.rack.runs()['rack0|2026-12-10|07:00'].done], [['Class 2026-12-10 07-00-01.wav'], [], false]);
  assert.ok(!fs.existsSync(path.join(env.dir, 'data', 'recording-rack1.json')));
  // started again at 07:20: the rest of its time is recorded, in a new file
  const env2 = rackSetup({ dir: env.dir, cfg: env.cfg, clock: env.clock });
  await env2.to(at(7, 20));
  assert.deepEqual(env2.said(), ['Class: records until 08:00 (its time began at 07:00)']);
  assert.deepEqual(env2.files(), ['Class 2026-12-10 07-00-01.wav', 'Class 2026-12-10 07-20-00.wav']);
  // stopped by hand: it does not start again for this time
  const r = await env2.RH.rackStop({ n: 0 });
  assert.deepEqual([r.ok, r.planned, r.msg.slice(0, 44)], [true, true, 'Class: saved — Class 2026-12-10 07-20-00.wav']);
  await env2.to(at(7, 21)); await env2.to(at(7, 40));
  assert.deepEqual([env2.open(), env2.said(), env2.rack.brief()[0].state], [[], [], 'Saved: Class 2026-12-10 07-20-00.wav · Next 09:00–10:00']);
  // 09:00: it records; the power goes (nothing is closed)
  await env2.to(at(9, 0, 1)); env2.feed(4800);
  assert.ok(fs.existsSync(path.join(env.dir, 'data', 'recording-rack1.json')));
  env2.said();
  // the Pi starts again at 09:10: the cut-off file is kept, and the rest of the time is recorded
  const env3 = rackSetup({ dir: env.dir, cfg: env.cfg, clock: env.clock });
  env.clock.t = at(9, 10);
  await env3.rack.begin();
  await env3.to(at(9, 10, 1));
  const said = env3.said();
  assert.ok(said.includes('A recording was cut off (a power cut, or the player stopped) — what was recorded is kept: Class 2026-12-10 09-00-01.wav'), said.join(' | '));
  assert.ok(said.includes('Class: records until 10:00 (its time began at 09:00)'), said.join(' | '));
  assert.ok(!fs.existsSync(path.join(env.dir, 'data', 'recording.json')), 'the Recorder’s own note is not touched');
  assert.equal(env3.files().length, 4);
  await env3.rack.close(); await env3.rec.close();
});

test('a recorder’s meter: its own input, or the one chosen in its settings before they are saved; a meter lets an input go for a recorder that wants it', async () => {
  const env = rackSetup(), { RH, h } = env;
  RH.rackUse({ n: 1, use: true });
  await RH.rackSave({ n: 1, item: { input: LINE } });
  assert.equal(RH.rackLevels({ n: 0 }).error, 'No sound input chosen');
  let l = RH.rackLevels({ n: 1 });
  assert.deepEqual([l.ok, env.open()], [true, [LINE]]);
  env.feed(480, 16384);
  l = RH.rackLevels({ n: 1 });
  assert.ok(l.live && Math.abs(l.l - 0.5) < 0.01);
  // the editor: another input is chosen there, at half the volume
  RH.rackLevels({ n: 1, input: MIC, gain: 50 });
  await settle();
  assert.deepEqual(env.open(), [MIC]);
  env.clock.t += 500;                                    // (the meter shows the loudest of the last moment)
  env.feed(480, 16384);
  l = RH.rackLevels({ n: 1, input: MIC, gain: 50 });
  assert.ok(Math.abs(l.l - 0.25) < 0.01);
  assert.equal(RH.rackLevels({ n: 1, input: 'file:/etc/passwd' }).ok, true);
  await settle();
  assert.deepEqual(env.open(), [LINE], 'only a card’s own input is ever opened');
  // nobody looks for three seconds: it stops listening
  await env.step(4000);
  assert.deepEqual(env.open(), []);
  // the Recorder's meter listens to the line input; Recorder 2 wants it: the meter lets it go
  await h.recSettings({ input: LINE });
  h.recLevels();
  assert.deepEqual(env.open(), [LINE]);
  const r = await RH.rackStart({ n: 1 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(env.open(), [LINE]);
  assert.equal(env.rack.units[1].eng.cap.dev, LINE);
  assert.equal(env.rec.cap, null);
  assert.equal(h.recLevels().error, '“Recorder 2” is recording from this input');
  env.feed(480, 16384);
  assert.ok(RH.rackLevels({ n: 1 }).l > 0.4);
  assert.equal(RH.rackLevels({ n: 7 }).error, 'There is no such recorder');
  await env.rack.close(); await env.rec.close();
});

test('the three recorders in the app: their state is in the pages’ status, their settings are locked like the Recorder’s and are in the backup', async () => {
  const env = await makeApp({ listen: true }), key = env.app.ctx.getKey(), A = env.app.merged.audio;
  const st = JSON.parse((await get(env.app.port, `/api/status?k=${key}`)).text);
  assert.deepEqual(st.rack.map(u => [u.n, u.use, u.name, u.on, u.state]), [[0, true, 'Recorder 1', false, 'Ready'], [1, false, 'Recorder 2', false, 'Ready'], [2, false, 'Recorder 3', false, 'Ready']]);
  for (const name of ['rackInfo', 'rackSave', 'rackUse', 'rackStart', 'rackStop', 'rackLevels', 'rackFiles']) assert.equal(typeof env.H[name], 'function', name);
  assert.deepEqual(['rackSave', 'rackUse', 'rackStart', 'rackStop', 'rackInfo'].map(n => A.lock.locked.has(n)), [true, true, false, false, false]);
  assert.equal((await env.H.rackUse({ n: 2, use: true })).msg, 'Recorder 3: on');
  const r = await env.H.rackSave({ n: 2, item: { name: 'Stage', format: 'wav', times: [{ t: '18:00', until: '19:30' }] } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(env.app.cfg.get('recRack').map(c => [c.use, c.name, c.format]), [[true, '', 'mp3'], [false, '', 'mp3'], [true, 'Stage', 'wav']]);
  const snap = env.app.backup.snapshot();
  assert.deepEqual(snap.config.recRack[2].times, [{ t: '18:00', until: '19:30' }]);
  assert.equal((await env.H.rackStart({ n: 2 })).error, 'Stage can’t record: no sound input is chosen');
  assert.equal((await get(env.app.port, `/api/recording?k=${key}&rack=2&name=nothing.mp3`)).status, 404);
  assert.equal((await get(env.app.port, `/api/recording?k=${key}&rack=9&name=nothing.mp3`)).status, 404);
  await env.app.stop();
});

test('the player closes while recorders record: the three and the Recorder finish at the same time, and closing twice (a restart asks from two places) does nothing twice', async () => {
  const env = rackSetup({ endMs: 300 }), { RH, h } = env;               // (each file takes 0.3 s to finish)
  env.arecordL = ARECORD_L.trimEnd() + '\ncard 6: Desk [Desk Mixer], device 0: USB Audio [USB Audio]\n';
  RH.rackUse({ n: 1, use: true }); RH.rackUse({ n: 2, use: true });
  await h.recSettings({ input: MIC, format: 'flac' });
  for (const [n, input] of [[0, MIXER], [1, LINE], [2, DESK]]) await RH.rackSave({ n, item: { input, format: 'flac', silence: 0 } });
  assert.equal((await h.recStart({})).ok, true);
  for (const n of [0, 1, 2]) assert.equal((await RH.rackStart({ n })).ok, true);
  env.feed(4800);
  assert.deepEqual([env.open().length, env.rack.recording(), env.files().length], [4, true, 4]);
  env.hist.length = 0;
  // the app's restart closes them, the audio page's restart closes them again at the same moment
  const t0 = Date.now();
  await Promise.all([env.rack.close(), env.rec.close(), env.rack.close(), env.rec.close()]);
  const took = Date.now() - t0;
  assert.ok(took >= 250 && took < 800, `four files of 0.3 s each closed in ${took} ms — together, not one after another (1.2 s)`);
  assert.deepEqual([env.open(), env.rack.recording(), !!env.rec.job], [[], false, false]);
  for (const n of env.files()) assert.equal(env.soundIn(n), 4800 * 4, n);
  assert.deepEqual(env.hist.map(l => l.replace(/ \(.*$/, '')).sort(), ['●  Recorder 1: saved Recorder 1 2026-12-10 07-00-00.flac', '●  Recorder 2: saved Recorder 2 2026-12-10 07-00-00.flac',
    '●  Recorder 3: saved Recorder 3 2026-12-10 07-00-00.flac', '●  Recorder: saved Recording 2026-12-10 07-00-00.flac'], 'each one saved once');
  assert.deepEqual(fs.readdirSync(path.join(env.dir, 'data')).filter(n => /^recording/.test(n)), [], 'nothing is left to be taken for a power cut');
  // and once more, after it (stopping the service after a restart that did not end the player): nothing happens
  const t1 = Date.now();
  await env.rack.close(); await env.rec.close(); await env.rack.close();
  assert.ok(Date.now() - t1 < 200);
  assert.deepEqual([env.hist.length, env.files().length, env.toasts.filter(t => t.e).length], [4, 4, 0]);
  // a recorder whose ending fails does not keep the others from ending
  const env2 = rackSetup({ endMs: 50 });
  await env2.RH.rackSave({ n: 0, item: { input: MIXER, format: 'flac', silence: 0 } });
  env2.RH.rackUse({ n: 1, use: true });
  await env2.RH.rackSave({ n: 1, item: { input: LINE, format: 'flac', silence: 0 } });
  for (const n of [0, 1]) assert.equal((await env2.RH.rackStart({ n })).ok, true);
  env2.feed(4800);
  env2.rack.units[0].eng.close = async () => { throw new Error('its drive is gone'); };
  await env2.rack.close();
  assert.deepEqual([!!env2.rack.units[1].eng.job, env2.soundIn('Recorder 2 2026-12-10 07-00-00.flac')], [false, 4800 * 4]);
  await env2.rec.close();
});

// ---------------- item 6: the desktop player's bug fixes of 23 December, checked here (BUG-REPORT.md) ----------------
const { Playlists, parseM3U, m3uText } = require('../server/audio/playlists');
const { YouTube } = require('../server/audio/youtube');
const { Library } = require('../server/audio/library');
const { PlayLog } = require('../server/audio/play-log');
const FQ = require('../server/audio/folder-queue');

// 36 — a playlist's name with line breaks (not here: they were cut already), and its form on the Pi: a file's name with one
test('a playlist file keeps to one line for each thing: a name with line breaks, and a song whose file name holds a line break (Linux allows it)', async () => {
  const dir = tmp('bkdeskpl'), folder = path.join(dir, 'lists'); fs.mkdirSync(folder, { recursive: true });
  const cfg = fakeCfg({ playlistFolder: folder });
  const pl = new Playlists(path.join(dir, 'data'), cfg, async (e) => ({ tracks: e, missing: 0 }));
  const plain = path.join(dir, 'music', 'Plain song.mp3'), odd = path.join(dir, 'music', 'Odd\n#EXTINF:-1,Sneaked in\n' + path.join(dir, 'secret.mp3'));
  const name = 'Evening\r\n#EXTINF:-1,Sneaked in\n/etc/passwd';
  await pl.save(name, [plain, odd, { path: 'https://www.youtube.com/watch?v=abcdefghijk', name: 'A video\nwith a break' }]);
  const files = fs.readdirSync(folder);
  assert.equal(files.length, 1);
  assert.ok(!/[\r\n]/.test(files[0]) && files[0].endsWith('.m3u8'), 'the file’s own name has no line break');
  const text = fs.readFileSync(path.join(folder, files[0]), 'utf8'), lines = text.trimEnd().split('\n');
  assert.equal(lines.length, 8, 'the head, the name, and two lines for each of the three songs:\n' + text);
  assert.equal(lines[1], '#PLAYLIST:Evening #EXTINF:-1,Sneaked in /etc/passwd');
  assert.ok(!lines.includes('/etc/passwd') && !lines.includes(path.join(dir, 'secret.mp3')), 'no line of its own for what was inside a name');
  assert.match(lines[5], /^file:\/\/.*Odd%0A%23EXTINF/);
  assert.equal(lines[6], '#EXTINF:-1,A video with a break');
  // read back: the same three songs, the odd one by its real path
  const back = parseM3U(text, folder);
  assert.deepEqual(back.map(e => e.path), [plain, odd, 'https://www.youtube.com/watch?v=abcdefghijk']);
  // "Add to playlist": it is known to be there already, and another such song goes in on one line too
  const odd2 = path.join(dir, 'music', 'Two\rlines.mp3');
  const r = await pl.add(path.basename(files[0], '.m3u8'), [odd, odd2]);
  assert.deepEqual([r.added, r.already], [1, 1]);
  assert.deepEqual((await pl.entries(path.basename(files[0], '.m3u8'))).map(e => e.path), [plain, odd, 'https://www.youtube.com/watch?v=abcdefghijk', odd2]);
  // the queue as a file (queueExport) is made by the same lines; a link is cut at a break
  assert.equal(m3uText('Q', ['https://youtu.be/abcdefghijk\n/etc/passwd']).trimEnd().split('\n').pop(), 'https://youtu.be/abcdefghijk');
});

// 28 — Record pressed twice while the input opens (not here: one start at a time, one reader for each input)
test('Record pressed twice while the input is opening: one recording, and every block of sound is written once', async () => {
  const env = recSetup(), { h } = env;
  await h.recSettings({ input: MIC, format: 'flac', silence: 0 });
  h.recLevels();                                         // (the meter has the input open already)
  const [a, b] = await Promise.all([h.recStart({}), h.recStart({})]);
  assert.deepEqual([a.ok, b.ok, b.error], [true, false, 'A recording is already running']);
  assert.deepEqual([env.fx.procs.filter(p => p.cmd === 'arecord').length, env.fx.procs.filter(p => p.cmd === 'ffmpeg').length], [1, 1], 'one input, one file');
  env.fx.last('arecord').feed(pcm(480));
  env.fx.last('arecord').feed(pcm(480));
  const r = await h.recStop();
  assert.equal(r.ok, true);
  assert.equal(fs.statSync(path.join(env.recDir, r.file)).size - 4, 2 * 480 * 4, 'each block once');
  await env.rec.close();
});

// 33 — the NAS option turned off while songs are being moved there
function nasSetup(o = {}) {
  const dir = tmp('bkdesknas'), cfg = fakeCfg({}), save = path.join(dir, 'music', 'YouTube'), nas = path.join(dir, 'nas', 'YouTube');
  fs.mkdirSync(save, { recursive: true }); fs.mkdirSync(nas, { recursive: true });
  const y = new YouTube({ dataDir: path.join(dir, 'data'), cfg, defaultFolder: save, mountedCheck: o.mountedCheck });
  const songs = ['One [aaaaaaaaaaa] [192k].mp3', 'Two [bbbbbbbbbbb] [192k].mp3', 'Three [ccccccccccc] [192k].mp3'].map(n => path.join(save, n));
  songs.forEach((p, i) => fs.writeFileSync(p, 'x'.repeat(1000 + i)));
  cfg.set({ ytNasMode: 'move', ytNasFolder: nas });
  const here = (d) => fs.readdirSync(d).sort();
  // (what the request ytNas does when the option is changed: the new setting, and the waiting songs dropped)
  const change = (mode, folder = nas) => { const was = y.nasSetting(); cfg.set({ ytNasMode: mode, ytNasFolder: folder }); if (mode === 'off' || folder !== was.folder) y.dropNasTodo(); };
  return { dir, cfg, save, nas, y, songs, here, change };
}
test('“Also on the NAS” turned off, or another folder chosen, while songs are being moved: the songs still waiting do not go, and are not put back on the list', async () => {
  // turned off while the first song is being copied
  let e = nasSetup();
  let real = e.y.copyInto.bind(e.y), n = 0;
  e.y.copyInto = async (file, folder) => { const to = await real(file, folder); if (++n === 1) e.change('off'); return to; };
  let r = await e.y.nasQueue(e.songs, true);
  assert.deepEqual([n, r.moved], [1, 0], 'the run stopped after the song it was copying');
  assert.equal(e.here(e.save).length, 3, 'every song is still in the save folder — also the one that was being copied');
  assert.deepEqual(e.here(e.nas), ['One [aaaaaaaaaaa] [192k].mp3']);
  assert.deepEqual(e.cfg.get('ytNasTodo', []), []);
  clearTimeout(e.y.moveTimer);
  // another NAS folder chosen while it runs: nothing more goes to the old one
  e = nasSetup();
  const other = path.join(e.dir, 'nas', 'Other'); fs.mkdirSync(other);
  real = e.y.copyInto.bind(e.y); n = 0;
  e.y.copyInto = async (file, folder) => { const to = await real(file, folder); if (++n === 1) e.change('move', other); return to; };
  r = await e.y.nasQueue(e.songs, true);
  assert.deepEqual([n, e.here(e.save).length, e.here(e.nas).length, e.here(other), e.cfg.get('ytNasTodo', [])], [1, 3, 1, [], []]);
  clearTimeout(e.y.moveTimer);
  // "Move" changed to "Copy" while it runs: the rest is copied, the songs stay in the save folder
  e = nasSetup();
  real = e.y.copyInto.bind(e.y); n = 0;
  e.y.copyInto = async (file, folder) => { const to = await real(file, folder); if (++n === 2) e.change('copy'); return to; };
  r = await e.y.nasQueue(e.songs, true);
  assert.deepEqual([r.moved, r.copied, e.here(e.save).length, e.here(e.nas).length], [1, 2, 2, 3]);
  clearTimeout(e.y.moveTimer);
  // the NAS is off, the songs wait; the option is turned off while it is being looked for: they are not put back
  let asked = 0;
  e = nasSetup({ mountedCheck: async () => { if (++asked === 1) e.change('off'); return false; } });
  r = await e.y.nasQueue(e.songs, true);
  assert.deepEqual([e.cfg.get('ytNasTodo', []), e.here(e.save).length, e.here(e.nas)], [[], 3, []]);
  clearTimeout(e.y.moveTimer);
  // nothing changed meanwhile: as before — the NAS off, they wait; it is back, they are moved
  let on = false;
  e = nasSetup({ mountedCheck: async () => on });
  r = await e.y.nasQueue(e.songs, true);
  assert.deepEqual([r.waiting, e.cfg.get('ytNasTodo', []).length], [3, 3]);
  on = true;
  r = await e.y.nasQueue([], false);
  assert.deepEqual([r.moved, e.here(e.save), e.here(e.nas).length, e.cfg.get('ytNasTodo', [])], [3, [], 3, []]);
  clearTimeout(e.y.moveTimer);
});

// 15 — files added while a folder was being scanned stayed missing
test('a song put into a library folder while the folder is being read is found: the folder is read once more', async () => {
  const dir = tmp('bkdesklib'), music = path.join(dir, 'Music');
  fs.mkdirSync(path.join(music, 'Morning'), { recursive: true });
  fs.writeFileSync(path.join(music, 'Morning', 'a.mp3'), 'x');
  const L = new Library({ watchMs: 30 });
  const real = fs.promises.readdir;
  let hook = null;
  fs.promises.readdir = async (p, ...a) => { const list = await real(p, ...a); if (hook) await hook(String(p)); return list; };
  try {
    // the first reading of all (the player has just started): a song arrives when its folder has been read already
    hook = async (p) => {
      if (path.basename(p) !== 'Morning') return;
      hook = null;
      fs.writeFileSync(path.join(music, 'Morning', 'b.mp3'), 'x');
      await wait(150);                                   // (the reading goes on for a moment: the change is seen during it)
    };
    await L.load([{ path: music }]);
    const f = L.folders[0];
    await until(() => f.tracks.length === 2 && !f.scanning);
    assert.deepEqual(f.tracks.map(t => t.name).sort(), ['a', 'b']);
    // a later reading (Rescan, or the one a change starts): the same
    await wait(120);                                     // (the changes of the lines above are over)
    hook = async (p) => {
      if (path.basename(p) !== 'Morning') return;
      hook = null;
      fs.writeFileSync(path.join(music, 'Morning', 'c.mp3'), 'x'); fs.unlinkSync(path.join(music, 'Morning', 'a.mp3'));
      await wait(150);
    };
    await L.scan(f);
    await until(() => !f.scanning && f.tracks.map(t => t.name).sort().join() === 'b,c');
    assert.equal(L.track(path.join(music, 'Morning', 'c.mp3')).name, 'c');
    // nothing changes: it is not read again and again
    await wait(200);
    let reads = 0; hook = async () => { reads++; };
    await wait(300);
    assert.equal(reads, 0, 'the folder is left alone when nothing changes');
  } finally { fs.promises.readdir = real; L.close(); }
});

// 39 — quitting could lose the last few seconds of changes: here, the last lines of the two logs
test('the player closes: the last lines of the Play log and the Schedule log reach their files first', async () => {
  // a log by itself: what was written is in the file when done() answers — and a card that hangs is not waited for long
  const dir = tmp('bkdesklog');
  const log = new PlayLog(path.join(dir, 'Play log'), () => new Date(2026, 11, 10, 7, 0, 0));
  log.write(['▶  One']); log.write(['■  One — the player was closed']);
  await log.done();
  assert.match(fs.readFileSync(log.file(), 'utf8'), /▶ {2}One\n07:00:00 {2}■ {2}One — the player was closed\n$/);
  log.chain = new Promise(() => {});                     // (the card does not answer)
  const t0 = Date.now();
  await log.done(60);
  assert.ok(Date.now() - t0 < 1000);
  // the app: a song is playing, the card is slow — the service is stopped
  const env = await makeApp({}), A = env.app.merged.audio, logs = A.ctx.logs;
  await queueSongs(env, makeSongs(path.join(env.root, 'music', 'Morning'), ['Wake up__30s.mp3']));
  await playEntry(env, 0);
  await logs.play.done();
  for (const l of [logs.play, logs.sched]) l.chain = l.chain.then(() => wait(400));
  logs.sched.write(['●  Recorder 1: saved Recorder 1 2026-12-10 07-00-00.mp3 (0:10, 1 MB)']);
  await env.app.stop();
  assert.match(fs.readFileSync(logs.play.file(), 'utf8'), /Wake up.*the player was closed\)?\n$/);
  assert.match(fs.readFileSync(logs.sched.file(), 'utf8'), /Recorder 1: saved Recorder 1 2026-12-10 07-00-00\.mp3/);
  // "Restart player" (the player ends itself)
  let left = 0;
  const env2 = await makeApp({ system: { exit: () => { left++; } } }), logs2 = env2.app.merged.audio.ctx.logs;
  await queueSongs(env2, makeSongs(path.join(env2.root, 'music', 'Morning'), ['Sunrise__30s.mp3']));
  await playEntry(env2, 0);
  await logs2.play.done();
  logs2.play.chain = logs2.play.chain.then(() => wait(400));
  let text = '';
  env2.app.merged.system.exit = () => { left++; try { text = fs.readFileSync(logs2.play.file(), 'utf8'); } catch {} };       // (what is in the file at the moment the player ends)
  assert.equal(env2.H.restartPlayer({}).ok, true);
  await until(() => left === 1);
  assert.match(text, /Sunrise.*the player was closed\)?\n$/);
  await env2.app.stop();
});

// 14 — "Add to favourites" saved folders as entries that cannot play (not here: a favourite is found again by its line)
test('a folder entry made a favourite is kept as the folder it is, and plays as one', async () => {
  const env = await makeApp({});
  const dir = path.join(env.root, 'music', 'Morning');
  makeSongs(dir, ['a__30s.mp3', 'b__30s.mp3']);
  const line = FQ.line(dir);
  assert.equal((await env.H.fav({ path: line })).ok, true);
  const favs = (await env.H.coll({ which: 'fav' })).items;
  assert.deepEqual(favs.map(t => [t.path, t.name, t.ext]), [[line, 'Morning', 'FOLDER']]);
  assert.equal((await env.H.add({ paths: [favs[0].path], how: 'play' })).ok, true);
  assert.deepEqual(env.P.S.queue.map(t => t.kind || 'song').slice(0, 1), ['folder'], 'in the queue it is the folder entry again');
  await until(() => !!env.P.S.queue[env.P.S.current] && /^[ab]__30s$/.test(env.P.S.queue[env.P.S.current].name || ''));
  assert.ok(env.P.S.queue[env.P.S.current].ff, 'one of the folder’s songs plays');
  await env.app.stop();
});
