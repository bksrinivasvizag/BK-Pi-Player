// The Recorder on the Pi (server/audio/recorder.js, rec-inputs.js, rec-handlers.js), with pretend arecord and ffmpeg:
// the inputs (never the card the player plays on), starting and its refusals, the recording volume, pause, markers,
// "Stop at…", the level meters, a power cut, the files and their download, a scheduled recording from start to end.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Writable, PassThrough } = require('stream');
const { makeRecorder, recHandlers, REC_LOCKED, cardOf } = require('../server/audio/rec-handlers');
const R = require('../server/audio/recorder');
const I = require('../server/audio/rec-inputs');

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
// until a recording is over (saving the file takes a moment on a busy machine): at most 3 s
const ended = async (rec) => { for (let i = 0; i < 300 && (rec.state ? rec.state() : rec.recState()); i++) await new Promise(r => setTimeout(r, 10)); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bkrec-'));
const ARECORD_L = `**** List of CAPTURE Hardware Devices ****
card 2: Device [USB Audio Device], device 0: USB Audio [USB Audio]
  Subdevices: 1/1
  Subdevice #0: subdevice #0
card 3: Device_1 [USB PnP Sound Device], device 0: USB Audio [USB Audio]
  Subdevices: 1/1
  Subdevice #0: subdevice #0
`;
const MIC = 'plughw:CARD=Device_1,DEV=0';

// the settings as the audio config keeps them
function fakeCfg(data = {}) { return { data, get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }, set(p) { Object.assign(this.data, p); } }; }
// pretend programs: arecord sends what a test feeds it; ffmpeg writes what it gets into its file (a WAV with ffmpeg's head,
// an MP3 with an ID3 tag and room, a FLAC), and closes when its input ends
function fakeProcs(o = {}) {
  const procs = [];
  const spawn = (cmd, args) => {
    const p = new EventEmitter();
    Object.assign(p, { cmd, args, stdout: new EventEmitter(), stderr: new EventEmitter(), done: false });
    p.kill = () => { if (p.done) return; p.done = true; setImmediate(() => p.emit('close', null)); };
    procs.push(p);
    if (cmd === 'arecord') {
      p.feed = (buf) => { if (!p.done) p.stdout.emit('data', buf); };
      p.die = (msg) => { p.stderr.emit('data', msg + '\n'); p.done = true; p.emit('close', 1); };
      if (o.arecordFails) setImmediate(() => p.die('arecord: main:850: audio open error: No such file or directory'));
      return p;
    }
    const file = args[args.length - 1], fmt = args.includes('pcm_s16le') ? 'wav' : args.includes('libmp3lame') ? 'mp3' : 'flac';
    let head = Buffer.alloc(0);
    if (fmt === 'wav') {
      head = Buffer.alloc(80);
      head.write('RIFF', 0, 'latin1'); head.write('WAVE', 8, 'latin1'); head.write('JUNK', 12, 'latin1'); head.writeUInt32LE(28, 16);
      head.write('fmt ', 48, 'latin1'); head.writeUInt32LE(16, 52); head.writeUInt16LE(1, 56); head.writeUInt16LE(2, 58);
      head.writeUInt32LE(48000, 60); head.writeUInt32LE(192000, 64); head.writeUInt16LE(4, 68); head.writeUInt16LE(16, 70);
      head.write('data', 72, 'latin1');
    } else if (fmt === 'mp3') {
      const tagLen = 4096; head = Buffer.alloc(10 + tagLen);
      head.write('ID3', 0, 'latin1'); head[3] = 4; head[7] = (tagLen >> 14) & 127; head[8] = (tagLen >> 7) & 127; head[9] = tagLen & 127;
    } else head = Buffer.from('fLaC', 'latin1');
    fs.writeFileSync(file, head);
    p.file = file; p.written = 0;
    p.stdin = new Writable({
      write(c, _e, cb) { if (!p.done) { fs.appendFileSync(file, c); p.written += c.length; } cb(); },
      final(cb) {
        if (p.done) return cb();               // (it had stopped by itself: the file stays as it was left)
        if (fmt === 'wav') { const size = fs.statSync(file).size, fd = fs.openSync(file, 'r+'), b = Buffer.alloc(4); b.writeUInt32LE(size - 8); fs.writeSync(fd, b, 0, 4, 4); b.writeUInt32LE(size - 80); fs.writeSync(fd, b, 0, 4, 76); fs.closeSync(fd); }
        cb(); setImmediate(() => { p.done = true; p.emit('close', 0); });
      },
    });
    if (o.ffmpegFails) setImmediate(() => { p.stderr.emit('data', 'Unknown encoder\n'); p.done = true; p.emit('close', 1); });
    return p;
  };
  return { spawn, procs, last: (cmd) => procs.filter(p => p.cmd === cmd).pop() };
}
// a Recorder with everything pretend: the player plays on card "Device" (o.out), the clock is o.clock.t
function setup(o = {}) {
  const dir = tmp(), clock = o.clock || { t: new Date(2026, 11, 10, 7, 0, 0).getTime() };
  const cfg = fakeCfg(o.cfgData || {}), fx = fakeProcs(o), toasts = [], logs = [];
  const rec = makeRecorder({
    cfg, dataDir: path.join(dir, 'data'), musicDir: path.join(dir, 'music'), log: (m) => logs.push(m), toast: (m, e) => toasts.push({ m, e }),
    outCard: () => (o.out !== undefined ? o.out : 'alsa/default:CARD=Device'), clockOk: o.clockOk || (() => true),
    spawn: fx.spawn, run: async (cmd) => (cmd === 'arecord' ? (o.arecordL !== undefined ? o.arecordL : ARECORD_L) : ''), readFile: o.readFile || (() => ''),
    freeSpace: async () => (o.free !== undefined ? o.free : 50e9), now: () => clock.t, idleMs: 3000,
  });
  const h = recHandlers(rec, {});
  return { dir, clock, cfg, fx, rec, h, toasts, logs };
}
// PCM: n frames, every sample the value v (left and right)
const pcm = (frames, v = 1000, r = v) => { const b = Buffer.alloc(frames * 4); for (let i = 0; i < frames; i++) { b.writeInt16LE(v, i * 4); b.writeInt16LE(r, i * 4 + 2); } return b; };

test('the inputs: the cards that can record, never the one the player plays on', async () => {
  assert.deepEqual(I.parseArecord(ARECORD_L).map(c => [c.index, c.card, c.name, c.dev]), [[2, 'Device', 'USB Audio Device', 0], [3, 'Device_1', 'USB PnP Sound Device', 0]]);
  const { h } = setup();
  const r = await h.recInputs();
  assert.equal(r.ok, true);
  assert.deepEqual(r.inputs, [{ id: MIC, label: 'USB PnP Sound Device' }]);
  assert.equal(r.outLabel, 'USB Audio Device');
  // the player on "System default": the card ALSA plays that on is left out (asound.conf names it, else card 0)
  const files = { '/proc/asound/cards': ' 0 [Headphones     ]: bcm2835_headpho - bcm2835 Headphones\n 2 [Device         ]: USB-Audio - USB Audio Device\n 3 [Device_1       ]: USB-Audio - USB PnP Sound Device\n',
    '/etc/asound.conf': 'defaults.pcm.card 3\ndefaults.ctl.card 3\n' };
  const d = setup({ out: 'auto', readFile: (f) => files[f] || '' });
  const r2 = await d.h.recInputs();
  assert.deepEqual(r2.inputs.map(x => x.id), ['plughw:CARD=Device,DEV=0']);
  // …and its meters don't open that card either
  d.cfg.set({ rec: { input: MIC } });
  assert.match(d.h.recLevels().error, /The player plays on that sound card/);
  assert.equal(d.fx.procs.length, 0);
  assert.equal(I.defaultCard(files['/proc/asound/cards'], ''), 'Headphones');
  assert.equal(I.defaultCard(files['/proc/asound/cards'], 'defaults.pcm.card Device\n'), 'Device');
  // the player on a Bluetooth speaker: every card can record
  const b = setup({ out: 'bt:AA:BB' });
  assert.equal((await b.h.recInputs()).inputs.length, 2);
  // nothing that records: the page says what is needed
  const n = setup({ arecordL: '' });
  const r3 = await n.h.recInputs();
  assert.deepEqual(r3.inputs, []);
  assert.match(r3.note, /USB sound card with a microphone or line input/);
  // two cards of the same name: "(2)"
  const two = I.parseArecord('card 1: A [USB Audio Device], device 0: x [x]\ncard 2: B [USB Audio Device], device 0: x [x]\n');
  assert.equal(two.length, 2);
  const l = await I.listInputs({ run: async () => 'card 1: A [USB Audio Device], device 0: x [x]\ncard 2: B [USB Audio Device], device 0: x [x]\n', readFile: () => '', outCard: () => 'Z' });
  assert.deepEqual(l.inputs.map(x => x.label), ['USB Audio Device', 'USB Audio Device (2)']);
  assert.equal(cardOf('alsa/default:CARD=Device'), 'Device');
  assert.equal(cardOf('plughw:CARD=Device_1,DEV=0'), 'Device_1');
  assert.equal(cardOf('auto'), '');
  assert.ok(REC_LOCKED.includes('recSettings') && REC_LOCKED.includes('recSchedSave') && REC_LOCKED.includes('recSchedDelete'));
});

test('a start is refused: no input, the player’s own card, too little room, a folder that can’t be used', async () => {
  const { h, cfg } = setup();
  assert.match((await h.recStart({})).error, /Choose the sound input first/);
  // Settings refuses the player's card…
  const s = await h.recSettings({ input: 'plughw:CARD=Device,DEV=0' });
  assert.equal(s.ok, false);
  assert.match(s.error, /plays on “USB Audio Device”/);
  // …and a start on it (chosen before the player moved to that card) is refused too
  cfg.set({ rec: { input: 'plughw:CARD=Device,DEV=0' } });
  const r = await h.recStart({});
  assert.equal(r.ok, false);
  assert.match(r.error, /records from another sound card/);
  // an input that is not connected
  cfg.set({ rec: { input: 'plughw:CARD=Gone,DEV=0', inputName: 'Old mixer' } });
  assert.match((await h.recStart({})).error, /“Old mixer” is not connected/);
  // too little room
  const small = setup({ free: 100 * 1048576 });
  await small.h.recSettings({ input: MIC });
  assert.match((await small.h.recStart({})).error, /Not enough room on the disk for a recording \(100 MB free\)/);
  // a folder outside the library: refused in Settings
  const f = await h.recSettings({ folder: path.join(os.tmpdir(), 'elsewhere') });
  assert.equal(f.ok, false);
  // ffmpeg that can't start: nothing is left running
  const bad = setup({ ffmpegFails: true });
  await bad.h.recSettings({ input: MIC });
  assert.equal((await bad.h.recStart({})).ok, true);
  await ended(bad.rec);
  assert.equal(bad.rec.state(), null);
  assert.match(bad.toasts.pop().m, /The recording stopped: Unknown encoder/);
});

test('a WAV recording: the volume, pause, markers, Stop and save', async () => {
  const { h, rec, fx, clock, cfg, dir } = setup();
  const changes = []; rec.on('change', () => changes.push(1));
  const st = await h.recSettings({ input: MIC, format: 'wav', gain: 200, name: 'Murli class' });
  assert.equal(st.ok, true);
  assert.equal(st.settings.inputName, 'USB PnP Sound Device');
  assert.deepEqual(cfg.data.rec, st.settings);
  const r = await h.recStart({});
  assert.equal(r.ok, true);
  assert.equal(r.file, 'Murli class 2026-12-10 07-00-00.wav');
  const ar = fx.last('arecord'), ff = fx.last('ffmpeg');
  assert.deepEqual(ar.args, ['-D', MIC, '-f', 'S16_LE', '-r', '48000', '-c', '2', '-t', 'raw', '-q']);
  assert.deepEqual(ff.args.slice(0, 11), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 's16le', '-ar', '48000', '-ac', '2', '-i']);
  assert.ok(ff.args.join(' ').includes('pipe:0 -c:a pcm_s16le -rf64 auto -flush_packets 1 -y'));
  assert.equal(ff.file, path.join(dir, 'music', 'Recordings', r.file));
  assert.equal((await h.recStart({})).error, 'A recording is already running');

  ar.feed(pcm(24000, 1000, -1000));                   // 0.5 s (at 200 %: 2000 / -2000)
  const m1 = h.recMark({});
  assert.deepEqual([m1.ok, m1.n, m1.secs, m1.name], [true, 1, 0.5, 'Marker 01']);
  assert.equal(h.recMark({}).same, true);             // (a double click is one marker)
  ar.feed(pcm(24000));
  assert.equal(h.recPause().ok, true);
  ar.feed(pcm(48000));                                 // (left out: paused)
  let s = rec.recState();
  assert.equal(s.paused, true);
  assert.equal(s.secs, 1);
  h.recResume();
  ar.feed(Buffer.concat([pcm(12000), Buffer.alloc(3)]));          // (half a frame waits for the rest)
  ar.feed(Buffer.alloc(1));
  const m2 = h.recMark({ name: 'Question' });
  assert.equal(m2.name, 'Question');
  assert.equal(m2.secs, 1.25 + 1 / 48000);
  clock.t += 5000;
  s = rec.recState();
  assert.deepEqual({ on: s.on, paused: s.paused, file: s.file, name: s.name, format: s.format, marks: s.marks, input: s.input, stopAt: s.stopAt },
    { on: true, paused: false, file: r.file, name: 'Murli class 2026-12-10 07-00-00', format: 'wav', marks: 2, input: 'USB PnP Sound Device', stopAt: null });
  assert.equal(s.startedAt, clock.t - 5000);
  // (noted at once, while it still records — written to the disk, which may take a moment on a busy machine: 3 s at most)
  const list = path.join(dir, 'music', 'Recordings', 'Murli class 2026-12-10 07-00-00 markers.csv');
  const marks = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'data', 'recording.json'), 'utf8')).marks.length; } catch { return -1; } };
  for (let i = 0; i < 300 && !(fs.existsSync(list) && marks() === 2); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(fs.existsSync(list)); assert.equal(marks(), 2); assert.ok(rec.recState(), 'it still records');

  const done = await h.recStop();
  assert.equal(done.ok, true);
  assert.equal(done.file, r.file);
  assert.equal(done.markersIn, 'file');
  assert.match(done.msg, /^Saved: Murli class 2026-12-10 07-00-00\.wav \(0:01, 1 MB\) — 2 markers in the file$/);
  assert.equal(rec.recState(), null);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'recording.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'music', 'Recordings', 'Murli class 2026-12-10 07-00-00 markers.csv')), false);   // (in the file: the list goes)
  const b = fs.readFileSync(ff.file);
  assert.equal(b.readInt16LE(80), 2000);
  assert.equal(b.readInt16LE(82), -2000);
  assert.equal(b.readUInt32LE(76), (24000 + 24000 + 12000 + 1) * 4);
  assert.ok(b.includes(Buffer.from('cue ', 'latin1')) && b.includes(Buffer.from('Question\0')));
  assert.equal(ar.done, true);                         // (nobody looks at the meters: the input is closed)
  assert.ok(changes.length >= 5);
  assert.equal((await h.recStop()).ok, false);
  // the next one gets its own name
  const again = await h.recStart({});
  assert.equal(again.file, 'Murli class 2026-12-10 07-00-05.wav');
  await h.recStop();
  clock.t -= 5000;
  const third = await h.recStart({ name: '' });
  assert.equal(third.file, 'Murli class 2026-12-10 07-00-00 (2).wav');
  await h.recStop();
  const n = await h.recStart({ name: 'Evening: class?' });
  assert.equal(n.file, 'Evening class 2026-12-10 07-00-00.wav');
  await h.recStop();
});

test('MP3 keeps its markers in its tag; FLAC in the list beside it; mono and the bit rate go to ffmpeg', async () => {
  const { h, fx, dir } = setup();
  await h.recSettings({ input: MIC, format: 'mp3', kbps: 128, mono: true });
  await h.recStart({});
  const ff = fx.last('ffmpeg');
  assert.ok(ff.args.join(' ').includes('pipe:0 -ac 1 -c:a libmp3lame -b:a 128k -metadata_header_padding 65536 -flush_packets 1'));
  fx.last('arecord').feed(pcm(4800));
  h.recMark({});
  const r = await h.recStop();
  assert.equal(r.markersIn, 'file');
  assert.ok(fs.readFileSync(ff.file).includes(Buffer.from('XMP\0', 'latin1')));

  await h.recSettings({ format: 'flac', markList: false, kbps: 999 });
  assert.equal((await h.recInfo()).settings.kbps, 192);
  await h.recStart({});
  fx.last('arecord').feed(pcm(4800));
  h.recMark({ name: 'One' });
  const f = await h.recStop();
  assert.equal(f.markersIn, 'list');
  assert.equal(f.markerList, f.name + ' markers.csv');
  assert.match(f.msg, /1 marker in “.* markers\.csv”/);
  assert.match(fs.readFileSync(path.join(dir, 'music', 'Recordings', f.markerList), 'utf8'), /^Name\tStart.*\r\nOne\t0:00\.100\t/s);
  // markList: the list stays beside a WAV too
  await h.recSettings({ format: 'wav', markList: true });
  await h.recStart({});
  fx.last('arecord').feed(pcm(4800));
  h.recMark({});
  const w = await h.recStop();
  assert.equal(w.markersIn, 'file');
  assert.equal(w.markerList, w.name + ' markers.csv');
  assert.ok(fs.existsSync(path.join(dir, 'music', 'Recordings', w.markerList)));
});

test('the level meters: a look opens the input, it closes 3 s after the last look; clipping is shown', async () => {
  const { h, rec, fx, clock } = setup();
  assert.match(h.recLevels().error, /No sound input chosen/);
  await h.recSettings({ input: MIC, gain: 100 });
  let l = h.recLevels();
  const ar = fx.last('arecord');
  assert.ok(ar && !ar.done);
  ar.feed(pcm(4800, 16384, 8192));
  l = h.recLevels();
  assert.equal(l.ok, true);
  assert.ok(Math.abs(l.l - 0.5) < 0.001 && Math.abs(l.r - 0.25) < 0.001);
  assert.equal(l.clip, false);
  await h.recSettings({ gain: 200 });
  ar.feed(pcm(4800, 20000, 100));
  clock.t += 200;
  ar.feed(pcm(4800, 20000, 100));
  l = h.recLevels();
  assert.equal(l.l, 1);
  assert.equal(l.clip, true);
  clock.t += 2000; rec.tick();
  assert.equal(ar.done, false);
  clock.t += 1500; rec.tick();
  assert.equal(ar.done, true);
  // a recording uses the input the meters have open; after it, the meters keep it while someone looks
  h.recLevels();
  const ar2 = fx.last('arecord');
  await h.recStart({});
  assert.equal(fx.last('arecord'), ar2);
  h.recLevels();
  await h.recStop();
  assert.equal(ar2.done, false);
  clock.t += 4000; rec.tick();
  assert.equal(ar2.done, true);
  // an input that can't be opened: not tried again on every look
  const bad = setup({ arecordFails: true });
  await bad.h.recSettings({ input: MIC });
  bad.h.recLevels();
  await settle();
  assert.match(bad.h.recLevels().error, /not connected/);
  assert.equal(bad.fx.procs.filter(p => p.cmd === 'arecord').length, 1);
  bad.clock.t += 2500;
  bad.h.recLevels();
  assert.equal(bad.fx.procs.filter(p => p.cmd === 'arecord').length, 2);
  // the player's own card: no meter
  await settle();
  bad.cfg.set({ rec: { input: 'plughw:CARD=Device,DEV=0' } });
  bad.clock.t += 2500;
  assert.match(bad.h.recLevels().error, /The player plays on that sound card/);
});

test('Stop at…: after a time, at a time of day (tomorrow when it has passed), off', async () => {
  const { h, rec, clock, toasts } = setup();
  await h.recSettings({ input: MIC, format: 'wav' });
  assert.equal(h.recStopAt({ kind: 'in', mins: 30 }).ok, false);         // (nothing is recording)
  await h.recStart({});
  let r = h.recStopAt({ kind: 'in', mins: 90 });
  assert.equal(r.ok, true);
  assert.equal(r.at, clock.t + 90 * 60000);
  assert.equal(r.msg, 'The recording stops by itself at 08:30');
  assert.deepEqual(rec.recState().stopAt, { at: clock.t + 90 * 60000, kind: 'in' });
  r = h.recStopAt({ kind: 'at', time: '06:15' });
  assert.equal(r.msg, 'The recording stops by itself at 06:15 tomorrow');
  r = h.recStopAt({ kind: 'in', h: 0, m: 2 });
  assert.equal(r.at, clock.t + 120000);
  assert.equal(h.recStopAt({ kind: 'in', mins: 0 }).ok, false);
  assert.equal(h.recStopAt({ kind: 'at', time: '25:00' }).ok, false);
  r = h.recStopAt({ kind: 'off' });
  assert.equal(r.msg, 'The recording no longer stops by itself — end it with “Stop and save”');
  assert.equal(rec.recState().stopAt, null);
  h.recStopAt({ kind: 'in', mins: 1 });
  fx_feed(rec);
  clock.t += 59000; rec.tick(); await settle();
  assert.ok(rec.recState());
  clock.t += 1000; rec.tick();
  for (let i = 0; i < 200 && rec.recState(); i++) await new Promise(r => setTimeout(r, 10));     // (saving the file takes a moment)
  assert.equal(rec.recState(), null);
  assert.match(toasts.pop().m, /^The recording stopped at its set time — saved: Recording 2026-12-10 07-00-00\.wav \(0:00\)$/);
});
function fx_feed(rec) { if (rec.cap) rec.onSound(rec.cap, pcm(480)); }

test('ffmpeg stops in the middle of a WAV recording: what was written is saved, with the lengths in its head put right', async () => {
  const { h, rec, fx, toasts } = setup();
  await h.recSettings({ input: MIC, format: 'wav' });
  await h.recStart({});
  fx.last('arecord').feed(pcm(4800)); await settle();
  const ff = fx.last('ffmpeg');
  ff.stderr.emit('data', 'Conversion failed!\n'); ff.done = true; ff.emit('close', 1);
  await ended(rec);
  const b = fs.readFileSync(ff.file);
  assert.ok(b.length > 80);
  assert.equal(b.readUInt32LE(4), b.length - 8, 'RIFF length');
  assert.equal(b.readUInt32LE(76), b.length - 80, 'data length');
  assert.match(toasts.pop().m, /^The recording stopped: Conversion failed! — saved: Recording .*\.wav$/);
});

test('the sound input unplugged while recording: what was recorded is saved; the player can’t take the card while it records', async () => {
  const { h, rec, fx, toasts } = setup();
  await h.recSettings({ input: MIC, format: 'wav' });
  await h.recStart({});
  assert.match(rec.cardBusy('alsa/default:CARD=Device_1'), /The Recorder is recording from “USB PnP Sound Device”/);
  assert.equal(rec.cardBusy('alsa/default:CARD=Device'), null);
  assert.equal(rec.cardBusy('auto'), null);
  rec.o.readFile = (x) => (x === '/proc/asound/cards' ? ' 0 [Headphones     ]: bcm2835\n 3 [Device_1       ]: USB-Audio - USB PnP Sound Device\n' : 'defaults.pcm.card 3\n');
  assert.match(rec.cardBusy('default'), /recording from/);          // (System default plays on that card)
  rec.o.readFile = () => '';
  fx.last('arecord').feed(pcm(48000));
  fx.last('arecord').die('arecord: pcm_read:2221: read error: No such device');
  await ended(rec);
  assert.equal(rec.recState(), null);
  assert.equal(rec.cardBusy('alsa/default:CARD=Device_1'), null);
  const t = toasts.pop();
  assert.equal(t.e, true);
  assert.match(t.m, /^The recording stopped: the sound input stopped — The sound input is not connected — saved: Recording 2026-12-10 07-00-00\.wav$/);
  assert.equal(rec.lastSaved.secs, 1);
});

test('a power cut: at the next start the recording is finished as it is, with its markers', async () => {
  const a = setup();
  await a.h.recSettings({ input: MIC, format: 'wav' });
  await a.h.recStart({});
  a.fx.last('arecord').feed(pcm(48000));
  a.h.recMark({});
  const file = a.fx.last('ffmpeg').file;
  // (the Pi loses power: ffmpeg never finishes its head)
  const b = makeRecorder({ cfg: a.cfg, dataDir: path.join(a.dir, 'data'), musicDir: path.join(a.dir, 'music'), log: (m) => a.logs.push(m), toast: (m) => a.toasts.push({ m }),
    outCard: () => 'Device', spawn: fakeProcs().spawn, run: async () => ARECORD_L, readFile: () => '', now: () => a.clock.t });
  const r = await b.begin();
  await b.close();
  assert.equal(r.recovered, true);
  assert.equal(r.markers, 1);
  assert.equal(r.markersIn, 'file');
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt32LE(4), buf.length - 8);
  assert.equal(buf.readUInt32LE(76), 48000 * 4);
  assert.ok(buf.includes(Buffer.from('Marker 01\0')));
  assert.match(a.logs.pop(), /was cut off .* what was recorded is kept, with its 1 marker$/);
  assert.equal(fs.existsSync(path.join(a.dir, 'data', 'recording.json')), false);
  assert.equal(await b.recover(), null);
});

test('the recordings: the newest first, a WAV’s length; a download only from the recordings folder', async () => {
  const { h, rec, fx, clock, dir } = setup();
  await h.recSettings({ input: MIC, format: 'wav' });
  await h.recStart({}); fx.last('arecord').feed(pcm(96000)); await h.recStop();
  clock.t += 60000;
  await h.recStart({});
  const list = await h.recFiles();
  assert.equal(list.ok, true);
  assert.equal(list.folder, path.join(dir, 'music', 'Recordings'));
  assert.equal(list.files.length, 2);
  const done = list.files.find(f => !f.recording), now = list.files.find(f => f.recording);
  assert.equal(done.name, 'Recording 2026-12-10 07-00-00.wav');
  assert.equal(done.secs, 2);
  assert.equal(now.name, 'Recording 2026-12-10 07-01-00.wav');
  // a download
  const get = (name) => new Promise((resolve) => {
    const res = new PassThrough(), chunks = [];
    res.writeHead = (code, hd) => { res.code = code; res.headers = hd; };
    const end = res.end.bind(res);
    res.end = (x) => { end(x); };
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ code: res.code, headers: res.headers, body: Buffer.concat(chunks) }));
    rec.recDownload({ method: 'GET' }, res, name);
  });
  const ok = await get(done.name);
  assert.equal(ok.code, 200);
  assert.equal(ok.headers['Content-Type'], 'audio/wav');
  assert.match(ok.headers['Content-Disposition'], /attachment; filename\*=UTF-8''Recording%202026-12-10%2007-00-00\.wav/);
  assert.equal(ok.body.length, fs.statSync(path.join(list.folder, done.name)).size);
  assert.equal((await get('../data/recording.json')).code, 400);
  assert.equal((await get('x.txt')).code, 400);
  assert.equal((await get('nothere.wav')).code, 404);
  assert.equal((await get(now.name)).code, 409);          // (still being recorded)
  await h.recStop();
  const info = await h.recInfo();
  assert.equal(info.ok, true);
  assert.equal(info.folder, list.folder);
  assert.equal(info.free, 50e9);
  assert.equal(info.state, null);
  assert.equal(info.last.file, now.name);
  assert.deepEqual(info.inputs, [{ id: MIC, label: 'USB PnP Sound Device' }]);
  assert.equal(info.chosenOk, true);
});

test('a recording schedule starts the Recorder and stops it at its end; a recording already running gets a marker', async () => {
  const { h, rec, clock, toasts, fx } = setup();
  await h.recSettings({ input: MIC, format: 'wav' });
  const sv = h.recSchedSave({ item: { name: 'Morning class', file: 'name', fileName: 'Murli', times: [{ t: '07:00', stop: 'minutes', minutes: 30 }], repeat: 'daily' } });
  assert.equal(sv.ok, true);
  assert.equal(sv.msg, 'Recording schedule “Morning class” saved');
  clock.t += 20000;
  await rec.scheds.tick();
  let s = rec.recState();
  assert.equal(s.file, 'Murli 2026-12-10 07-00-20.wav');
  assert.deepEqual(s.sched, { id: sv.item.id, name: 'Morning class' });
  assert.deepEqual(s.stopAt, { at: new Date(2026, 11, 10, 7, 30).getTime(), kind: 'sched' });
  assert.match(toasts.pop().m, /^Scheduled recording “Morning class” started — it stops by itself at 07:30$/);
  const l = h.recSchedList();
  assert.equal(l.items[0].recording, true);
  await rec.scheds.tick();
  assert.equal(fx.procs.filter(p => p.cmd === 'ffmpeg').length, 1);     // (not started twice)
  fx.last('arecord').feed(pcm(4800));
  clock.t = new Date(2026, 11, 10, 7, 30).getTime();
  rec.tick(); await ended(rec);
  assert.equal(rec.recState(), null);
  assert.equal(toasts.pop().m, 'Scheduled recording “Morning class” — stopped and saved');
  await rec.scheds.tick();
  assert.equal(rec.recState(), null);
  // a recording started by hand runs when a schedule's time comes: it goes on, with a marker
  h.recSchedSave({ item: { name: 'Evening', times: [{ t: '07:31', stop: 'manual' }], repeat: 'daily' } });
  await h.recStart({});
  clock.t += 60000;
  await rec.scheds.tick();
  assert.equal(rec.recState().marks, 1);
  assert.match(toasts.pop().m, /“Evening”: a recording is already running — it goes on, with a marker here/);
  await rec.scheds.tick();
  assert.equal(rec.recState().marks, 1);
  const r = await h.recStop();
  assert.equal(r.markers, 1);
  await rec.close();
});
