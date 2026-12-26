// Fixes in the audio player's services (the Recorder and its schedules, playlists, YouTube saving, Bluetooth, the backup,
// the Play log table): one test for each, with pretend programs and folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Writable } = require('stream');
const { isUtf8 } = require('buffer');
const { makeApp, makeSongs, queueSongs, settle, wait, tmpDir } = require('./audio-helpers');
const { makeRecorder, recHandlers } = require('../server/audio/rec-handlers');
const R = require('../server/audio/recorder');
const { Playlists, parseM3U, m3uText } = require('../server/audio/playlists');
const { YouTube } = require('../server/audio/youtube');
const { Bluetooth } = require('../server/audio/bluetooth');
const { hostName } = require('../server/audio/backup');
const Report = require('../server/audio/play-report');

const tmp = (tag = 'bkfix') => fs.mkdtempSync(path.join(os.tmpdir(), tag + '-'));
function fakeCfg(data = {}) { return { data, get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }, set(p) { Object.assign(this.data, p); }, saveSoon() {}, saveNow() {} }; }

// ---------------- the Recorder ----------------
const ARECORD_L = 'card 2: Device [USB Audio Device], device 0: USB Audio [USB Audio]\ncard 3: Device_1 [USB PnP Sound Device], device 0: USB Audio [USB Audio]\n';
const MIC = 'plughw:CARD=Device_1,DEV=0';
// pretend arecord and ffmpeg: ffmpeg writes what it gets into its file and closes when its input ends
function fakeProcs() {
  const procs = [];
  const spawn = (cmd, args) => {
    const p = new EventEmitter();
    Object.assign(p, { cmd, args, stdout: new EventEmitter(), stderr: new EventEmitter(), done: false });
    p.kill = () => { if (p.done) return; p.done = true; setImmediate(() => p.emit('close', null)); };
    procs.push(p);
    if (cmd === 'arecord') { p.feed = (buf) => { if (!p.done) p.stdout.emit('data', buf); }; return p; }
    const file = args[args.length - 1];
    fs.writeFileSync(file, Buffer.from('fLaC', 'latin1'));
    p.stdin = new Writable({
      write(c, _e, cb) { if (!p.done) fs.appendFileSync(file, c); cb(); },
      final(cb) { cb(); setImmediate(() => { p.done = true; p.emit('close', 0); }); },
    });
    return p;
  };
  return { spawn, procs, last: (cmd) => procs.filter(p => p.cmd === cmd).pop() };
}
function recSetup(o = {}) {
  const dir = tmp('bkfixrec'), clock = { t: new Date(2026, 11, 10, 7, 0, 0).getTime() };
  const cfg = fakeCfg(o.cfgData || {}), fx = fakeProcs(), toasts = [], logs = [];
  const rec = makeRecorder({
    cfg, dataDir: path.join(dir, 'data'), musicDir: path.join(dir, 'music'), log: (m) => logs.push(m), toast: (m, e) => toasts.push({ m, e }),
    outCard: () => 'alsa/default:CARD=Device', clockOk: () => true, spawn: fx.spawn, run: async (cmd) => (cmd === 'arecord' ? ARECORD_L : ''), readFile: () => '',
    freeSpace: async () => 50e9, now: () => clock.t, idleMs: 3000,
  });
  return { dir, clock, cfg, fx, rec, h: recHandlers(rec, {}), toasts, logs };
}
const pcm = (frames, v = 1000) => { const b = Buffer.alloc(frames * 4); for (let i = 0; i < frames; i++) { b.writeInt16LE(v, i * 4); b.writeInt16LE(v, i * 4 + 2); } return b; };
const recEnded = async (rec) => { for (let i = 0; i < 300 && rec.state(); i++) await wait(10); };

test('the Recorder’s input is a sound card’s input and nothing else: Settings, saved settings and the meters refuse any other ALSA name', async () => {
  const { h, cfg, fx, rec } = recSetup();
  // ALSA's "file" device (it writes to any file, or runs a command) and other names: refused, nothing is saved
  for (const bad of ["file:FILE='|id>/tmp/x;#CARD=zz',FORMAT=raw", 'tee:CARD=zz,FILE=/etc/passwd', 'default', 'plughw:CARD=Device_1,DEV=0,X=1', 'hw:1,0']) {
    const r = await h.recSettings({ input: bad });
    assert.equal(r.ok, false, bad);
    assert.equal(r.error, 'Choose a sound input from the list');
  }
  assert.equal(cfg.data.rec, undefined);
  // one of the list, and a card's input that is not connected now (the saved one): kept
  assert.equal((await h.recSettings({ input: MIC })).settings.input, MIC);
  assert.equal((await h.recSettings({ input: 'plughw:CARD=Gone,DEV=0', inputName: 'Old mixer' })).settings.input, 'plughw:CARD=Gone,DEV=0');
  // a value that came in another way (a restored backup, an edited settings file): read as "no input", never given to arecord
  assert.equal(R.cleanSettings({ input: "file:FILE='|id',FORMAT=raw" }).input, '');
  assert.equal(R.cleanSettings({ source: 'tee:CARD=x' }).input, '');
  assert.equal(R.cleanSettings({ input: MIC }).input, MIC);
  cfg.set({ rec: { input: "file:FILE='|id>/tmp/x;#CARD=zz',FORMAT=raw" } });
  assert.equal(rec.settings().input, '');
  assert.equal(h.recLevels().error, 'No sound input chosen');
  assert.equal((await h.recStart({})).ok, false);
  assert.equal(fx.procs.length, 0, 'nothing was started');
  // the meters of a real input still open it
  cfg.set({ rec: { input: MIC } });
  h.recLevels();
  assert.deepEqual(fx.last('arecord').args.slice(0, 2), ['-D', MIC]);
  await rec.close();
});

test('one recording schedule right after another: the second starts when the first is saved (it is not “already running”)', async () => {
  const { h, rec, fx, clock, logs } = recSetup();
  await h.recSettings({ input: MIC, format: 'flac' });
  const S = rec.scheds;
  const a = S.save({ name: 'Class 1', times: [{ t: '07:00', minutes: 60 }], repeat: 'daily' }).item;
  const b = S.save({ name: 'Class 2', times: [{ t: '08:00', minutes: 60 }], repeat: 'daily' }).item;
  await S.tick();
  assert.equal(rec.state().sched.name, 'Class 1');
  fx.last('arecord').feed(pcm(4800));
  // 08:00:00.2 — the schedules look first (the Recorder has not stopped the first one yet)
  clock.t = new Date(2026, 11, 10, 8, 0, 0, 200).getTime();
  await S.tick();
  assert.equal(rec.state().sched.name, 'Class 1', 'still the first');
  assert.equal(rec.state().marks, 0, 'no marker was put in it');
  assert.equal((S.runs()[`${b.id}|2026-12-10|08:00`] || {}).done, undefined, 'the second is not marked as done');
  assert.ok(!logs.some(l => /not started/.test(l)));
  rec.tick();                                    // the Recorder's own tick ends the first at its time
  await S.tick();                                // (while it is being saved: the second still waits)
  await recEnded(rec);
  assert.equal(S.runs()[`${a.id}|2026-12-10|07:00`].done, true);
  clock.t += 1000;
  await S.tick();
  assert.equal(rec.state().sched.name, 'Class 2', 'the second records');
  assert.equal(rec.job.sched.endAt, new Date(2026, 11, 10, 9, 0).getTime());
  // a recording started by hand that goes on: the schedule's time is a marker in it, as before
  await h.recStop();
  const c = S.save({ name: 'Class 3', times: [{ t: '08:30', minutes: 10 }], repeat: 'daily' }).item;
  clock.t = new Date(2026, 11, 10, 8, 29).getTime();
  assert.equal((await h.recStart({})).ok, true);
  fx.last('arecord').feed(pcm(48000));
  clock.t = new Date(2026, 11, 10, 8, 30, 1).getTime();
  await S.tick();
  assert.equal(rec.state().marks, 1);
  assert.equal(S.runs()[`${c.id}|2026-12-10|08:30`].done, true);
  // …but one that "Stop at…" ends at the schedule's very time makes room for it
  const d = S.save({ name: 'Class 4', times: [{ t: '08:45', minutes: 10 }], repeat: 'daily' }).item;
  assert.equal(h.recStopAt({ kind: 'at', time: '08:45' }).ok, true);
  clock.t = new Date(2026, 11, 10, 8, 45, 0, 300).getTime();
  await S.tick();
  assert.equal(rec.state().marks, 1, 'no second marker');
  assert.equal((S.runs()[`${d.id}|2026-12-10|08:45`] || {}).done, undefined);
  rec.tick();
  await recEnded(rec);
  clock.t += 1000;
  await S.tick();
  assert.equal(rec.state().sched.name, 'Class 4');
  await rec.close();
});

test('the Recorder: ffmpeg that stops taking the sound ends the recording, it does not fill the memory', async () => {
  const { h, rec, fx, toasts } = recSetup();
  await h.recSettings({ input: MIC, format: 'flac' });
  assert.equal((await h.recStart({})).ok, true);
  const ar = fx.last('arecord'), ff = fx.last('ffmpeg');
  ar.feed(pcm(4800));
  assert.equal(rec.job.bytes, 4800 * 4);
  // its folder does not answer: what waits for it has grown over the limit
  Object.defineProperty(ff.stdin, 'writableLength', { get: () => R.MAX_WAITING + 1, configurable: true });
  ar.feed(pcm(4800));
  assert.equal(rec.job.stopping, true, 'the recording is being ended');
  assert.equal(rec.job.bytes, 4800 * 4, 'nothing more was kept waiting');
  await recEnded(rec);
  assert.match(toasts.pop().m, /The recording stopped: the file could not be written \(the folder does not answer\)/);
  await rec.close();
});

// ---------------- playlists ----------------
test('a playlist folder that is not connected: an error — nothing goes into the in-app store, nothing looks deleted', async () => {
  const dir = tmp('bkfixpl'), nas = path.join(dir, 'nas', 'Playlists'), data = path.join(dir, 'data');
  const cfg = fakeCfg();
  const pl = new Playlists(data, cfg, async (e) => ({ tracks: e, missing: 0 }));
  await pl.save('Old in-app list', ['/m/old.mp3']);            // (saved before a folder was chosen)
  fs.mkdirSync(nas, { recursive: true });
  await pl.useFolder(nas);
  await pl.save('Morning', ['/m/a.mp3']);
  assert.deepEqual((await pl.list()).map(x => x.name).sort(), ['Morning', 'Old in-app list']);
  assert.equal(await pl.userFolder(), nas);
  fs.renameSync(path.join(dir, 'nas'), path.join(dir, 'nas-off'));      // the NAS is switched off
  for (const act of [() => pl.list(), () => pl.save('Evening', ['/m/b.mp3']), () => pl.add('Evening', ['/m/b.mp3']), () => pl.remove('Morning'), () => pl.load('Morning'), () => pl.exportText('Morning')]) {
    await assert.rejects(act(), (e) => e.offline === true && /The playlist folder is not connected/.test(e.message));
  }
  assert.deepEqual(fs.readdirSync(path.join(data, 'playlists')), ['Old in-app list.json'], 'nothing new inside the app');
  fs.renameSync(path.join(dir, 'nas-off'), path.join(dir, 'nas'));      // the NAS is back
  assert.deepEqual((await pl.list()).map(x => x.name).sort(), ['Morning', 'Old in-app list']);
  // a share that is not mounted (its folder on the Pi is there, empty): storage says so, and nothing is written into it
  const pl2 = new Playlists(data, cfg, async (e) => ({ tracks: e, missing: 0 }), { mountedFor: async () => false });
  await assert.rejects(pl2.save('X', ['/m/x.mp3']), /not connected/);
  assert.ok(!fs.existsSync(path.join(nas, 'X.m3u8')));
  // no folder chosen: inside the app, as ever
  await pl.useFolder(null);
  assert.equal(await pl.userFolder(), null);
  await pl.save('In the app', ['/m/c.mp3']);
  assert.ok(fs.existsSync(path.join(data, 'playlists', 'In the app.json')));
});

test('the playlist folder is looked for without holding the player up (no waiting file calls), and the pages are told when it is not connected', async () => {
  const env = await makeApp();
  const songs = makeSongs(env.app.musicDir, ['a__60s.mp3']);
  await queueSongs(env, songs);
  const folder = path.join(env.app.musicDir, 'Playlists');
  fs.mkdirSync(folder);
  assert.equal((await env.H.playlistFolder({ path: folder })).ok, true);
  // the calls that wait (and hold everything else up while a NAS does not answer) are not used on the folder
  const real = { existsSync: fs.existsSync, statSync: fs.statSync, readdirSync: fs.readdirSync }, waited = [];
  for (const k of Object.keys(real)) fs[k] = (p, ...a) => { if (String(p).startsWith(folder)) waited.push(k); return real[k](p, ...a); };
  try {
    await env.H.playlistSave({ name: 'Morning' });
    const r = await env.H.playlists();
    assert.deepEqual(r.items.map(x => x.name), ['Morning']);
    assert.equal(r.folder, folder);
    await env.H.playlistAdd({ name: 'Morning', paths: songs });
    assert.equal((await env.H.playlistLoad({ name: 'Morning', replace: true })).ok, true);
  } finally { Object.assign(fs, real); }
  assert.deepEqual(waited, []);
  // the folder is gone (the pendrive was pulled out): the list says so once, the folder is still named, saving is an error
  fs.renameSync(folder, folder + '-off');
  const toasts = []; env.P.on('toast', (x) => toasts.push(x));
  const off = await env.H.playlists();
  assert.deepEqual([off.ok, off.items, off.folder, off.offline], [true, [], folder, true]);
  assert.match(off.note, /The playlist folder is not connected/);
  await env.H.playlists();
  assert.equal(toasts.filter(t => /playlist folder is not connected/.test(t.msg) && t.error).length, 1, 'said once');
  await assert.rejects(Promise.resolve().then(() => env.H.playlistSave({ name: 'Evening' })), /not connected/);
  await assert.rejects(Promise.resolve().then(() => env.H.playlistDelete({ name: 'Morning' })), /not connected/);
  assert.ok(!fs.existsSync(path.join(env.app.dataDir, 'playlists', 'Evening.json')));
  fs.renameSync(folder + '-off', folder);
  assert.deepEqual((await env.H.playlists()).items.map(x => x.name), ['Morning']);
  await env.app.stop();
});

test('a folder that plays until 00:00 keeps its time in an .m3u8 playlist (pu=0000), and so does a wait until a time', async () => {
  const fq = require('../server/audio/folder-queue');
  const line = fq.line('/srv/pi-audio/Bhajans', null);
  const text = m3uText('Night', [{ path: line, name: 'Bhajans', pu: '00:00' }, { path: line, name: 'Bhajans', pu: '07:30' }, { path: '/m/a.mp3', wu: '00:00' }, { path: '/m/b.mp3', wu: '06:05' }]);
  assert.match(text, /pu=0000\n/); assert.match(text, /wu=0605\n/);
  const e = parseM3U(text, null);
  assert.deepEqual(e.map(x => x.timing.pu || x.timing.wu), ['00:00', '07:30', '00:00', '06:05']);
  assert.deepEqual([e[0].timing.cut, e[0].timing.pf, e[0].timing.stop], [0, 0, 0], 'the other values stay numbers');
  // (a file another program wrote without the leading zeros)
  assert.equal(parseM3U('#BKTIMING:cut=0,wait=0,stop=0,pf=0,pu=730\n' + line + '\n', null)[0].timing.pu, '07:30');
  // as the player takes them from a playlist
  const env = await makeApp();
  const t = e.map(x => env.P.takeTiming(fq.isFolderLine(x.path) ? fq.folderTrack(x.path) : { path: x.path }, x.timing));
  assert.deepEqual([t[0].playUntil, t[1].playUntil, t[2].waitUntil, t[3].waitUntil], ['00:00', '07:30', '00:00', '06:05']);
  // a playlist kept as a file in a folder: downloaded again, its times are still in it
  const folder = path.join(env.app.musicDir, 'Playlists');
  fs.mkdirSync(folder);
  await env.H.playlistFolder({ path: folder });
  await env.app.playlists.save('Night', [{ path: line, name: 'Bhajans', pu: '00:00' }, { path: '/m/b.mp3', wu: '06:05' }]);
  const out = (await env.H.playlistExport({ name: 'Night' })).text;
  assert.match(out, /pu=0000\n/); assert.match(out, /wu=0605\n/);
  await env.app.stop();
});

test('songs added to a playlist file in the Windows code page: the file becomes UTF-8 whole, every name reads right', async () => {
  const dir = tmp('bkfixcp'), cfg = fakeCfg({ playlistFolder: dir });
  const pl = new Playlists(path.join(dir, 'data'), cfg, async (e) => ({ tracks: e, missing: 0 }));
  const f = path.join(dir, 'Old.m3u');
  fs.writeFileSync(f, Buffer.from('#EXTM3U\r\n#EXTINF:-1,Caf\xe9\r\n/m/Caf\xe9.mp3\r\n', 'latin1'));      // (é as one byte: not UTF-8)
  assert.equal(isUtf8(fs.readFileSync(f)), false);
  const r = await pl.add('Old', [{ path: '/m/ఓం శాంతి.mp3' }, { path: '/m/Café.mp3' }]);
  assert.deepEqual([r.added, r.already], [1, 1]);
  assert.equal(isUtf8(fs.readFileSync(f)), true);
  assert.deepEqual((await pl.entries('Old')).map(e => e.path), ['/m/Café.mp3', '/m/ఓం శాంతి.mp3']);
  // a UTF-8 file is added to as before (what is in it is not written again)
  const g = path.join(dir, 'New.m3u8');
  fs.writeFileSync(g, '#EXTM3U\n/m/a.mp3\n');
  const before = fs.readFileSync(g, 'utf8');
  await pl.add('New', ['/m/ఓం.mp3']);
  assert.ok(fs.readFileSync(g, 'utf8').startsWith(before));
  assert.deepEqual((await pl.entries('New')).map(e => e.path), ['/m/a.mp3', '/m/ఓం.mp3']);
});

// ---------------- YouTube ----------------
const ASSET = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
function ytSetup(o = {}) {
  const dir = tmp('bkfixyt'), cfg = fakeCfg(o.cfgData || {});
  const save = path.join(dir, 'music', 'YouTube');
  fs.mkdirSync(save, { recursive: true });
  const y = new YouTube({ dataDir: path.join(dir, 'data'), cfg, defaultFolder: save, fetch: o.fetch, runTool: o.runTool, ensure: o.ensure });
  return { dir, cfg, save, y };
}

test('the YouTube tool is not installed without its checksum: no list, no line for it, or a wrong sum', async () => {
  const was = process.env.BKP_YTDLP; delete process.env.BKP_YTDLP;
  try {
    const tool = Buffer.from('#!/bin/sh\necho yt-dlp\n'), sum = crypto.createHash('sha256').update(tool).digest('hex');
    const answers = {};
    const fetchFake = async (url) => {
      const a = answers[url.split('/').pop()] || { status: 404 };
      return { ok: a.status === 200, status: a.status, text: async () => a.text || '', headers: { get: () => null }, body: (async function* () { yield a.body || Buffer.alloc(0); })() };
    };
    const { y } = ytSetup({ fetch: fetchFake });
    answers[ASSET] = { status: 200, body: tool };
    await assert.rejects(y.download(), /checksum list could not be fetched \(404\)/);
    answers['SHA2-256SUMS'] = { status: 200, text: `${sum}  some-other-file\n` };
    await assert.rejects(y.download(), /lists no checksum for the tool/);
    answers['SHA2-256SUMS'] = { status: 200, text: `${'0'.repeat(64)}  ${ASSET}\n` };
    await assert.rejects(y.download(), /checksum mismatch/);
    assert.ok(!fs.existsSync(y.toolPath()), 'nothing was installed');
    answers['SHA2-256SUMS'] = { status: 200, text: `abc  other\n${sum}  ${ASSET}\n` };
    await y.download();
    assert.deepEqual(fs.readFileSync(y.toolPath()), tool);
  } finally { if (was !== undefined) process.env.BKP_YTDLP = was; }
});

test('a song that waited on the Pi goes to its save folder under another name until it is whole, and one mover at a time', async () => {
  const { dir, cfg, save, y } = ytSetup();
  const pending = path.join(dir, 'data', 'pending');
  fs.mkdirSync(pending, { recursive: true });
  const song = path.join(pending, 'Song [abcdefghijk] [192k].mp3');
  fs.writeFileSync(song, 'x'.repeat(5000));
  cfg.set({ ytPending: [{ file: song, folder: save, key: 'k1' }] });
  const real = { copyFile: fsp.copyFile, rename: fsp.rename }, copies = [];
  fsp.copyFile = async (a, b, ...r) => { copies.push(path.basename(b)); await wait(30); return real.copyFile(a, b, ...r); };
  try {
    // the timer and "the NAS is back" at the same moment: one copy
    const [m1, m2] = await Promise.all([y.movePending(), y.movePending()]);
    assert.deepEqual([m1, m2], [1, 1]);
    assert.deepEqual(copies, ['Song [abcdefghijk] [192k].mp3.part']);
    assert.deepEqual(fs.readdirSync(save), ['Song [abcdefghijk] [192k].mp3']);
    assert.equal(fs.statSync(path.join(save, 'Song [abcdefghijk] [192k].mp3')).size, 5000);
    assert.ok(!fs.existsSync(song));
    assert.deepEqual(cfg.data.ytPending, []);
    assert.equal(cfg.data.ytSaved.k1, path.join(save, 'Song [abcdefghijk] [192k].mp3'));
    // a copy that is cut off: no half song under the song's name, nothing left behind, it waits for the next try
    const two = path.join(pending, 'Two [bbbbbbbbbbb] [192k].mp3');
    fs.writeFileSync(two, 'y'.repeat(100));
    cfg.set({ ytPending: [{ file: two, folder: save, key: 'k2' }] });
    fsp.rename = async (a, b) => { if (String(a).endsWith('.part')) throw new Error('the NAS went away'); return real.rename(a, b); };
    assert.equal(await y.movePending(), 0);
    assert.deepEqual(fs.readdirSync(save), ['Song [abcdefghijk] [192k].mp3']);
    assert.equal(cfg.data.ytPending.length, 1);
    assert.ok(fs.existsSync(two));
    fsp.rename = real.rename;
    assert.equal(await y.movePending(), 1);
    assert.deepEqual(fs.readdirSync(save).sort(), ['Song [abcdefghijk] [192k].mp3', 'Two [bbbbbbbbbbb] [192k].mp3']);
  } finally { Object.assign(fsp, real); clearTimeout(y.moveTimer); }
});

test('YouTube saving looks into the save folder without holding the player up; a download that hangs is stopped', async () => {
  let toolArgs = null;
  const { dir, cfg, save, y } = ytSetup({ ensure: async () => 'yt-dlp', runTool: async (args, o) => { toolArgs = { args, o }; return { code: null, out: '', err: '', timedOut: true }; } });
  const nas = path.join(dir, 'nas');
  fs.mkdirSync(nas);
  const known = path.join(save, 'Known [abcdefghijk] [192k].mp3');
  fs.writeFileSync(known, 'k');
  cfg.set({ ytSaved: { [JSON.stringify(['abcdefghijk', '192k', path.resolve(save)])]: known }, ytNasMode: 'copy', ytNasFolder: nas });
  const real = { existsSync: fs.existsSync, statSync: fs.statSync, readdirSync: fs.readdirSync }, waited = [];
  for (const k of Object.keys(real)) fs[k] = (p, ...a) => { if (String(p).startsWith(save) || String(p).startsWith(nas)) waited.push(`${k} ${path.basename(String(p))}`); return real[k](p, ...a); };
  try {
    assert.deepEqual(await y.save('abcdefghijk', '192', 'Known'), { file: known });          // saved before: found again
    assert.equal(toolArgs, null);
    const r = await y.nasExisting();
    assert.equal(r.count, 1);
    await y.nasChain;
    await y.toNas([known]);
    await y.nasChain;
  } finally { Object.assign(fs, real); }
  assert.deepEqual(waited, []);
  assert.deepEqual(fs.readdirSync(nas), ['Known [abcdefghijk] [192k].mp3']);
  // a download: it has a time limit, and one that was stopped for it says so (the next one is not kept waiting)
  const res = await y.save('ccccccccccc', '192', 'Hangs');
  assert.ok(toolArgs.o.timeout > 0 && toolArgs.o.timeout <= 6 * 3600000, 'a limit');
  assert.match(res.error, /took too long and was stopped/);
  assert.equal(y.busy(), 0);
  clearTimeout(y.moveTimer);
});

// ---------------- Bluetooth ----------------
function btSetup(o = {}) {
  const st = { ready: o.ready !== false, pcmFail: false, calls: [] };
  const objects = () => JSON.stringify({ type: 'a{oa{sa{sv}}}', data: [st.ready ? { '/org/bluez/hci0': { 'org.bluez.Adapter1': { Address: { type: 's', data: 'AA:BB:CC:DD:EE:FF' }, Alias: { type: 's', data: 'x' }, Powered: { type: 'b', data: true } } } } : {}] });
  const run = async (cmd, args) => {
    st.calls.push(`${cmd} ${args[0]}`);
    if (cmd === 'busctl' && args.includes('GetManagedObjects')) return { code: 0, out: objects(), err: '' };
    if (cmd === 'bluealsa-cli' && args[0] === 'list-pcms') return st.pcmFail ? { code: -1, out: '', err: 'timed out' } : { code: 0, out: '/org/bluealsa/hci0/dev_11_22_33_44_55_66/a2dpsrc/sink\n', err: '' };
    return { code: 0, out: '', err: '' };
  };
  const cfg = fakeCfg({ bt: { on: o.on !== false } });
  const bt = new Bluetooth({ cfg, linux: true, run, pollMs: 3600000, lookMs: o.lookMs || 30000, sysDir: path.join(os.tmpdir(), 'no-such-bluetooth') });
  return { bt, st, cfg };
}

test('Bluetooth that was not ready when the player started is looked for again by itself (not only when Settings is opened)', async () => {
  const { bt, st } = btSetup({ ready: false, lookMs: 40 });
  await bt.start();
  assert.equal(bt.state.available, false);
  st.ready = true;                               // the Pi's Bluetooth comes up a moment later
  st.calls.length = 0;
  await bt.poll();
  assert.equal(st.calls.length, 0, 'not on every look: every half minute (40 ms here)');
  await wait(60);
  await bt.poll();
  assert.equal(bt.state.available, true);
  assert.deepEqual(bt.speakers.map(s => s.mac), ['11:22:33:44:55:66'], 'the speaker that is connected is seen');
  await bt.stop();
  // Bluetooth switched off in Settings: nothing is looked for
  const off = btSetup({ ready: false, on: false, lookMs: 1 });
  await off.bt.start();
  off.st.ready = true; off.st.calls.length = 0;
  await wait(10);
  await off.bt.poll();
  assert.equal(off.st.calls.length, 0);
  await off.bt.stop();
});

test('Bluetooth: one look that fails is not “every speaker went away”; the second in a row is', async () => {
  const { bt, st } = btSetup();
  await bt.start();
  await wait(30);
  await bt.poll();
  assert.equal(bt.speakers.length, 1);
  const gone = []; bt.on('speakers', () => gone.push(bt.speakers.length));
  st.pcmFail = true;
  await bt.poll();
  assert.equal(bt.speakers.length, 1, 'kept through one failed look');
  await bt.poll();
  assert.equal(bt.speakers.length, 0, 'gone after the second');
  st.pcmFail = false;
  await bt.poll();
  assert.equal(bt.speakers.length, 1);
  assert.deepEqual(gone, [0, 1]);
  await bt.stop();
});

// ---------------- the backup ----------------
async function backupSetup() {
  const root = tmpDir();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(path.join(nas, 'music'), { recursive: true });
  const helper = { calls: [], fails: false };
  const env = await makeApp({
    root, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') },
    system: { run: async (args) => { helper.calls.push(args); return helper.fails ? { code: 1, err: 'bk-helper: The image folder must be on a connected NAS' } : { code: 0, err: '' }; }, exit: () => {} },
    config: { nas: [{ id: 'nabcd', name: 'music', type: 'smb', host: 'nas', share: 'music', path: path.join(nas, 'music') }] },
  });
  const B = env.app.backup;
  B.statusFile = path.join(root, 'image-status.json');
  Object.assign(env, { B, nas, helper, settings: path.join(nas, 'music', 'BK-Audio-Player-Backup', hostName(), 'settings') });
  return env;
}

test('the backup file downloaded to a computer has no operator lock PIN in it; the NAS copy keeps it; a restore never switches the lock off', async () => {
  const root = tmpDir(), nas = path.join(root, 'nas');
  fs.mkdirSync(path.join(nas, 'music'), { recursive: true });
  const env = await makeApp({ root, listen: true, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') }, system: { exit: () => {} },
    config: { nas: [{ id: 'nabcd', name: 'music', type: 'smb', host: 'nas', share: 'music', path: path.join(nas, 'music') }] } });
  assert.equal(env.H.lockSet({ newPin: '4321' }).ok, true);
  const lock = env.app.cfg.get('operatorLock');
  assert.ok(lock.on && lock.salt && lock.hash);
  const key = env.app.cfg.get('remote').key;
  const res = await fetch(`http://127.0.0.1:${env.app.port}/api/backup.json?k=${key}`);
  const text = await res.text(), file = JSON.parse(text);
  assert.equal(file.app, 'BK Audio Player for Raspberry Pi');
  assert.equal(file.config.operatorLock, undefined);
  assert.ok(!text.includes(lock.hash) && !text.includes(lock.salt), 'neither the hash nor the salt is in the file');
  assert.ok(file.config.remote && Array.isArray(file.config.queue) && file.config.volume !== undefined, 'the rest is there');
  // the copy on the NAS is the whole backup (a Pi set up from it has the lock too)
  const made = await env.H.backupNow();
  assert.equal(made.ok, true, made.error);
  assert.deepEqual(JSON.parse(fs.readFileSync(made.file, 'utf8')).config.operatorLock, lock);
  // the downloaded file put back: this Pi's lock stays; so it does with a backup made while the lock was off
  assert.deepEqual((await env.app.backup.restore(file)).next.operatorLock, lock);
  assert.deepEqual((await env.app.backup.restore({ ...file, config: { ...file.config, operatorLock: { on: false } } })).next.operatorLock, lock);
  // a backup that has a PIN of its own (from the NAS): that one comes back, as before
  const other = { on: true, salt: 'aa', hash: 'bb' };
  assert.deepEqual((await env.app.backup.restore({ ...file, config: { ...file.config, operatorLock: other } })).next.operatorLock, other);
  await env.app.stop();
});

test('backups after a change: one a day, so the days before stay among the newest N; the backup folder is on the NAS only', async () => {
  const env = await backupSetup();
  await env.H.backupSet({ keep: 3 });
  const at = (d, h, m) => { env.B.now = () => new Date(2099, 10, d, h, m); };
  at(25, 3, 0); assert.equal((await env.B.backupNow('every day')).ok, true);
  at(26, 3, 0); await env.B.backupNow('every day');
  for (const m of [0, 10, 20, 30]) { at(27, 10, m); assert.equal((await env.B.backupNow('after a change')).ok, true); }
  assert.deepEqual(fs.readdirSync(env.settings).sort(), ['bk-backup-2099-11-25_0300.json', 'bk-backup-2099-11-26_0300.json', 'bk-backup-2099-11-27_1030.json']);
  // the next day's own first one does not take yesterday's away; backups made by hand are all kept (up to N)
  at(28, 9, 0); await env.B.backupNow('after a change');
  assert.ok(fs.existsSync(path.join(env.settings, 'bk-backup-2099-11-27_1030.json')));
  at(28, 9, 5); await env.B.backupNow();
  at(28, 9, 6); await env.B.backupNow();
  assert.deepEqual(fs.readdirSync(env.settings).sort(), ['bk-backup-2099-11-28_0900.json', 'bk-backup-2099-11-28_0905.json', 'bk-backup-2099-11-28_0906.json']);
  // Settings › Backup: a folder is taken only on the NAS (as "Choose folder" does), '' is the usual one
  const before = env.app.cfg.get('backup');
  for (const bad of [env.app.dataDir, env.app.musicDir, '/etc', 'relative', 42]) {
    assert.deepEqual(await env.H.backupSet({ folder: bad, keep: 5 }), { ok: false, error: 'Choose a folder on the NAS' });
  }
  assert.deepEqual(env.app.cfg.get('backup'), before, 'nothing was saved');
  const mine = path.join(env.nas, 'music', 'Mine');
  assert.equal((await env.H.backupSet({ folder: mine })).ok, true);
  assert.equal((await env.H.backup()).folder, path.resolve(mine));
  assert.equal((await env.H.backupSet({ folder: '' })).ok, true);
  assert.equal((await env.H.backup()).folder, path.join(env.nas, 'music', 'BK-Audio-Player-Backup'));
  await env.app.stop();
});

test('the SD card image by itself: a start that fails is tried again half an hour later (said once), not given up for the week', async () => {
  const env = await backupSetup();
  await env.H.backupSet({ imageAuto: 'weekly', imageDay: 0, imageTime: '03:30', daily: false });
  env.app.cfg.set({ backupImageStarted: 0 });
  const toasts = []; env.P.on('toast', (x) => toasts.push(x));
  env.B.now = () => new Date(2026, 10, 29, 3, 31);           // Sunday
  env.helper.fails = true;                                   // (the NAS is not there yet)
  await env.B.tick();
  assert.equal(env.helper.calls.length, 1);
  assert.equal(env.app.cfg.get('backupImageStarted'), 0, 'not counted as started');
  assert.deepEqual(toasts.map(t => [/SD card image could not be started: The image folder must be on a connected NAS — it is tried again/.test(t.msg), t.error]), [[true, true]]);
  await env.B.tick();
  assert.equal(env.helper.calls.length, 1, 'not on every tick');
  env.B.imageRetryAt = 0;                                    // half an hour later
  env.B.now = () => new Date(2026, 10, 29, 4, 1);
  await env.B.tick();
  assert.equal(env.helper.calls.length, 2);
  assert.equal(toasts.length, 1, 'said once');
  env.helper.fails = false; env.B.imageRetryAt = 0;          // the NAS is back
  env.B.now = () => new Date(2026, 10, 29, 4, 31);
  await env.B.tick();
  assert.deepEqual(env.helper.calls[2].slice(0, 1), ['image-start']);
  assert.ok(env.app.cfg.get('backupImageStarted') > 0);
  await env.B.tick();
  assert.equal(env.helper.calls.length, 3, 'once it has started: not again');
  // after its six hours: no more tries that day
  env.app.cfg.set({ backupImageStarted: 0 }); env.helper.fails = true;
  env.B.now = () => new Date(2026, 10, 29, 9, 31);
  await env.B.tick();
  assert.equal(env.helper.calls.length, 3);
  await env.app.stop();
});

// ---------------- the remote key, the Play log table ----------------
test('the audio pages’ event streams can be ended (the remote key was changed)', async () => {
  const env = await makeApp({ listen: true });
  const A = env.app.merged.audio, key = env.app.cfg.get('remote').key;
  assert.equal(typeof A.dropClients, 'function');
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${env.app.port}/api/events?k=${key}`, { signal: ac.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  await reader.read();                           // (the first state)
  assert.equal(A.parts.server.clientCount(), 1);
  A.dropClients();
  assert.equal(A.parts.server.clientCount(), 0);
  let done = false;
  for (let i = 0; i < 20 && !done; i++) done = (await reader.read()).done;
  assert.equal(done, true, 'the page’s stream ended');
  ac.abort();
  await env.app.stop();
});

test('the Play log as a table: lengths of time are h:mm:ss (Excel reads “3:48” as 3 hours 48 minutes)', () => {
  const rows = Report.parseLog(['──────── Thursday 3 December 2026 ────────',
    '07:13:00  ♪ “Song” · 07:10:12–07:13:00 · played 2:48 of 3:48 — another song was started',
    '09:10:00  ♪ “Long talk” · 08:00:00–09:10:00 · played 1:10:00 — played to the end',
    '09:10:01  ⤼ “Short” · from folder “Bhajans” — not played (Next)'].join('\n'));
  assert.deepEqual(rows.map(r => r.played), ['2:48', '1:10:00', ''], 'the rows keep what the log says');
  const lines = Report.detailCsv(rows).split('\r\n');
  assert.equal(lines[1], '2026-12-03,Thursday,07:13:00,Played,Song,Queue,,07:10:12,07:13:00,0:02:48,168,0:03:48,another song was started');
  assert.equal(lines[2], '2026-12-03,Thursday,09:10:00,Played,Long talk,Queue,,08:00:00,09:10:00,1:10:00,4200,,played to the end');
  assert.equal(lines[3], '2026-12-03,Thursday,09:10:01,Not played,Short,Folder,Bhajans,,,,,,Next');
});
