// Settings › TV screen: a picture by the date on the HDMI port — the picture of the day, the default picture,
// choices until midnight, HDMI ports plugged in and out, pictures from the page, the backup, and the screen's mpv.
// (The real picture on a real TV is on the PI-TESTING list.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { makeApp, tmpDir, track, wait } = require('./audio-helpers');
const { dateOf, dayOfMonth, isDefaultName, looksLikePicture, looksLikeVideo, readPorts, explain } = require('../server/audio/tv');
const { MpvScreen, MockScreen, isBad } = require('../server/engine/screen');
const { ffmpegArgs, wrapText, scriptOf } = require('../server/tvstart');
const { hostName } = require('../server/audio/backup');

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40, 2)]);
const FAKE_MPV = path.join(__dirname, 'fake-mpv.js');

function clock(start) { let t = start.getTime(); const f = () => new Date(t); f.set = (d) => { t = d.getTime(); }; return f; }
async function setup(opts = {}) {
  const now = clock(opts.at || new Date(2026, 10, 27, 12, 0));
  const screen = new MockScreen(), music = new MockScreen();
  const env = await makeApp({ tvNow: now, tvScreen: () => screen, tvMusic: () => music, tvDrmDir: opts.drmDir, listen: opts.listen, ...(opts.app || {}) });
  const T = env.app.tv;
  const put = (name, buf = JPG) => { fs.mkdirSync(T.folder, { recursive: true }); fs.writeFileSync(path.join(T.folder, name), buf); };
  return Object.assign(env, { T, screen, music, now, put, shown: () => (screen.shown ? path.basename(screen.shown) : null) });
}
// a kernel screen list like /sys/class/drm: { 'card1-HDMI-A-1': ['connected', '1920x1080'] }
function fakeDrm(root, ports) {
  const dir = path.join(root, 'drm');
  for (const [n, [status, mode]] of Object.entries(ports)) {
    fs.mkdirSync(path.join(dir, n), { recursive: true });
    fs.writeFileSync(path.join(dir, n, 'status'), status + '\n');
    fs.writeFileSync(path.join(dir, n, 'modes'), mode ? `${mode}\n1280x720\n` : '');
  }
  for (const other of ['card0', 'card1', 'card1-Composite-1', 'renderD128']) fs.mkdirSync(path.join(dir, other), { recursive: true });
  return dir;
}
function request(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: body ? { 'Content-Length': body.length } : {} }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('picture names: the date in them, the default picture, real pictures only', () => {
  assert.equal(dateOf('27-11-2026.jpg'), '2026-11-27');
  assert.equal(dateOf('27-11-26.jpg'), '2026-11-27', 'two-digit year');
  assert.equal(dateOf('7-1-2027.PNG'), '2027-01-07');
  assert.equal(dateOf('2026-11-27.jpeg'), '2026-11-27', 'year first');
  assert.equal(dateOf('27.11.2026 Murli.jpg'), '2026-11-27', 'words after the date');
  assert.equal(dateOf('27_11_2026 (2).jpg'), '2026-11-27');
  assert.equal(dateOf('31-02-2026.jpg'), null, 'no such day');
  assert.equal(dateOf('27-11-20261.jpg'), null);
  assert.equal(dateOf('holiday.jpg'), null);
  assert.equal(isDefaultName('image.jpg'), true);
  assert.equal(isDefaultName('Default.PNG'), true);
  assert.equal(isDefaultName('images.jpg'), false);
  assert.equal(looksLikePicture(JPG), true);
  assert.equal(looksLikePicture(PNG), true);
  assert.equal(looksLikePicture(Buffer.from('<html><body>not a picture</body></html>')), false);
  assert.match(explain('Failed to open DRM device: Permission denied'), /run the installer again/);
  assert.match(explain('No connected connectors found'), /No TV or monitor/);
  // mpv's notes about the text console (seen on a Pi 4 with mpv 0.40) are not a problem
  assert.equal(isBad("Can't open TTY for VT control: No such device or address"), false);
  assert.equal(isBad('Failed to set up VT switcher. Terminal switching will be unavailable.'), false);
  assert.equal(isBad('Failed to open DRM device: Permission denied'), true);
  assert.equal(isBad('No connected connectors found'), true);
  // a Pi 5 trying video decoders it doesn't have (seen with every video on gwk-murli): not the reason for anything
  assert.equal(isBad('[ffmpeg] AVHWDeviceContext: Could not dynamically load CUDA'), false);
  assert.equal(isBad('[ffmpeg] AVHWDeviceContext: Instance creation failure: VK_ERROR_INCOMPATIBLE_DRIVER'), false);
});

test('HDMI ports come from the kernel list (HDMI-A-1 is the Pi’s HDMI0)', () => {
  const dir = fakeDrm(tmpDir(), { 'card1-HDMI-A-1': ['disconnected', ''], 'card1-HDMI-A-2': ['connected', '1920x1080'] });
  assert.deepEqual(readPorts(dir).map(p => [p.id, p.label, p.device, p.connected, p.mode]),
    [['HDMI-A-1', 'HDMI0', '/dev/dri/card1', false, ''], ['HDMI-A-2', 'HDMI1', '/dev/dri/card1', true, '1920x1080']]);
  assert.equal(readPorts(path.join(dir, 'nothing')), null);
});

test('the picture of the day; the default picture on other days; black without one; it changes at midnight', async () => {
  const e = await setup();
  e.put('27-11-2026.jpg'); e.put('28-11-26.png', PNG); e.put('image.jpg'); e.put('holiday.jpg');
  assert.equal(e.T.brief().what, 'off');
  const r = await e.H.tvSet({ enabled: true });
  assert.equal(r.ok, true); assert.match(r.msg, /TV screen on/);
  assert.equal(e.shown(), '27-11-2026.jpg');
  assert.equal(e.screen.port.id, 'HDMI-A-1');
  assert.deepEqual(e.T.brief(), { on: true, what: 'today', name: '27-11-2026.jpg', held: false, shown: true, error: '', v: 1, mode: 'pictures', base: 'pictures', sv: 0, video: false, volume: 100 });
  e.now.set(new Date(2026, 10, 28, 0, 0, 1)); await e.T.apply();
  assert.equal(e.shown(), '28-11-26.png');
  e.now.set(new Date(2026, 10, 29, 9, 0)); await e.T.apply();
  assert.equal(e.shown(), 'image.jpg');
  assert.equal(e.T.brief().what, 'default');
  const info = await e.H.tv();
  assert.equal(info.days.length, 14);
  assert.equal(info.days[0].date, '2026-11-29');
  assert.equal(info.defaultFile, 'image.jpg');
  assert.ok(info.files.some(f => f.name === 'holiday.jpg' && !f.date), 'a name that is not a date is listed (not used)');
  // a picture chosen as the default
  assert.equal((await e.H.tvDefault({ name: 'holiday.jpg' })).ok, true);
  assert.equal(e.shown(), 'holiday.jpg');
  // no picture for the day and no default: black
  fs.unlinkSync(path.join(e.T.folder, 'holiday.jpg')); fs.unlinkSync(path.join(e.T.folder, 'image.jpg'));
  await e.T.apply();
  assert.equal(e.screen.shown, null);
  assert.equal(e.T.brief().what, 'none');
  // the look: fit / fill, turned
  await e.H.tvSet({ fit: 'fill', rotate: 90 });
  assert.deepEqual(e.screen.look, { fit: 'fill', rotate: 90 });
  assert.equal((await e.H.tvSet({ rotate: 45 })).ok, false);
  await e.app.stop();
});

test('a choice (black, the default, another picture) lasts until midnight; Stream Deck commands', async () => {
  const e = await setup();
  e.put('27-11-2026.jpg'); e.put('default.jpg'); e.put('other.png', PNG);
  await e.H.tvSet({ enabled: true });
  let r = await e.H.tvShow({ what: 'blank' });
  assert.match(r.msg, /black screen until midnight/);
  assert.equal(e.screen.shown, null);
  assert.deepEqual([e.T.brief().what, e.T.brief().held], ['blank', true]);
  await e.H.tvShow({ what: 'image', name: 'other.png' });
  assert.equal(e.shown(), 'other.png');
  await e.H.tvShow({ what: 'default' });
  assert.equal(e.shown(), 'default.jpg');
  assert.equal((await e.H.tvShow({ what: 'image', name: '../config.json' })).ok, false);
  // after midnight: the picture of the day again (none for the 28th: the default)
  e.now.set(new Date(2026, 10, 28, 0, 0, 5)); await e.T.apply();
  assert.equal(e.T.brief().held, false);
  assert.equal(e.T.brief().what, 'default');
  // the simple commands (GET /api/tvblank …)
  const cmd = async (c) => { e.app.runCommand(c); await wait(30); await e.T.applying; return e.T.brief(); };
  assert.equal((await cmd('tvblank')).what, 'blank');
  assert.equal((await cmd('tvtoggle')).what, 'default');
  assert.equal((await cmd('tvtoggle')).what, 'blank');
  assert.equal((await cmd('tvauto')).held, false);
  // off: the screen closes, and choices are refused
  await e.H.tvSet({ enabled: false });
  assert.equal(e.screen.running(), false);
  assert.equal((await e.H.tvShow({ what: 'blank' })).ok, false);
  await e.app.stop();
});

test('HDMI ports: automatic finds the TV; unplugged → closed; plugged in again → open again; a failing screen is tried again later', async () => {
  const root = tmpDir();
  const drm = fakeDrm(root, { 'card1-HDMI-A-1': ['disconnected', ''], 'card1-HDMI-A-2': ['connected', '1920x1080'] });
  const plug = (n, status, mode = '') => { fs.writeFileSync(path.join(drm, n, 'status'), status); fs.writeFileSync(path.join(drm, n, 'modes'), mode); };
  const e = await setup({ drmDir: drm });
  e.put('image.jpg');
  await e.H.tvSet({ enabled: true });
  assert.deepEqual([e.screen.port.id, e.screen.port.device], ['HDMI-A-2', '/dev/dri/card1']);
  plug('card1-HDMI-A-2', 'disconnected');
  e.T.check(); await e.T.applying;
  assert.equal(e.screen.running(), false);
  assert.match(e.T.brief().error, /No TV or monitor is connected/);
  plug('card1-HDMI-A-2', 'connected', '1280x720');
  e.T.check(); await e.T.applying;
  assert.equal(e.screen.running(), true);
  assert.equal(e.shown(), 'image.jpg');
  assert.equal(e.T.brief().error, '');
  // a chosen port with nothing on it
  await e.H.tvSet({ port: 'HDMI-A-1' });
  assert.equal(e.screen.running(), false);
  assert.match(e.T.brief().error, /Nothing is connected to HDMI0/);
  await e.H.tvSet({ port: 'HDMI-A-2' });
  assert.equal(e.screen.running(), true);
  // mpv stopped by itself: opened again after a short wait
  const starts = e.screen.starts;
  e.screen.crash('mpv stopped (code 1)');
  assert.equal(e.T.brief().shown, false);
  e.T.retryAt = 0; await e.T.apply();
  assert.equal(e.screen.starts, starts + 1);
  assert.equal(e.shown(), 'image.jpg');
  // a port the player may not use: the reason, and tried again later — not every few seconds
  e.screen.fail = 'Failed to open DRM device: Permission denied';
  e.screen.crash('mpv stopped');
  e.T.retryAt = 0; await e.T.apply();
  assert.match(e.T.brief().error, /run the installer again/);
  const fails = e.T.fails;
  await e.T.apply();
  assert.equal(e.T.fails, fails, 'not tried again at once');
  e.screen.fail = ''; e.T.retryAt = 0; await e.T.apply();
  assert.equal(e.shown(), 'image.jpg');
  assert.equal(e.T.brief().error, '');
  await e.app.stop();
});

test('pictures from the page: for a day, the default, named by date; only real pictures; shown to the page', async () => {
  const e = await setup({ listen: true });
  await e.H.tvSet({ enabled: true });
  const key = e.app.ctx.getKey(), port = e.app.port;
  const send = async (q, body) => JSON.parse((await request(port, 'POST', `/api/tvupload?k=${key}&${q}`, body)).body.toString());
  let r = await send('name=photo.jpg&date=2026-11-30', JPG);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.name, '30-11-2026.jpg');
  assert.match(r.msg, /picture for 30-11-2026/);
  // a new picture for that day replaces the day's old one
  r = await send('name=new.png&date=2026-11-30', PNG);
  assert.equal(r.name, '30-11-2026.png');
  assert.deepEqual(fs.readdirSync(e.T.folder).filter(n => !n.startsWith('.') && n !== 'Videos' && n !== 'Slideshow').sort(), ['30-11-2026.png']);
  r = await send('name=27-11-2026.jpg', JPG);                       // already named after its date
  assert.equal(r.ok, true);
  assert.equal(e.shown(), '27-11-2026.jpg');
  r = await send('name=holiday.jpg', JPG);
  assert.match(r.error, /not named after a date/);
  r = await send('name=x.jpg&date=default', JPG);
  assert.equal(r.name, 'image.jpg');
  assert.equal(e.app.cfg.get('tv').defaultName, 'image.jpg');
  // a custom picture (Now on the TV › Custom picture…, also from the phone remote): its own name, on the TV at
  // once until midnight; the lists of pictures (phone, Companion) know to read again
  const v0 = e.T.brief().v;
  r = await send('name=Class%20photo.jpg&date=custom&show=1', JPG);
  assert.ok(e.T.brief().v > v0, 'the pictures changed');
  assert.equal(r.name, 'Class photo.jpg');
  assert.match(r.msg, /“Class photo\.jpg” until midnight/);
  assert.deepEqual([e.T.brief().what, e.T.brief().held, e.shown()], ['image', true, 'Class photo.jpg']);
  assert.equal((await send('name=image.png&date=custom', PNG)).name, 'custom-image.png', 'never taken for the default');
  assert.equal(e.app.cfg.get('tv').defaultName, 'image.jpg');
  await e.H.tvShow({ what: 'auto' });
  r = await send('name=fake.jpg&date=2026-12-01', Buffer.from('<script>alert(1)</script> this is not a picture'));
  assert.match(r.error, /not a picture/);
  assert.ok(!fs.readdirSync(e.T.folder).some(n => n.startsWith('01-12') || n.endsWith('.uploading')), 'nothing kept');
  assert.equal((await send('name=song.mp3&date=2026-12-01', JPG)).ok, false);
  // the pictures, to the page (with the key only)
  const img = await request(port, 'GET', `/api/tvimg?k=${key}&name=27-11-2026.jpg&prev=1`);
  assert.equal(img.status, 200);
  assert.equal(img.type, 'image/jpeg');
  assert.ok(img.body.equals(JPG));
  assert.equal((await request(port, 'GET', `/api/tvimg?k=${key}&name=../../data/config.json`)).status, 404);
  assert.equal((await request(port, 'GET', '/api/tvimg?k=wrong&name=27-11-2026.jpg')).status, 403);
  // the pages' live state
  const st = JSON.parse((await request(port, 'GET', `/api/status?k=${key}`)).body.toString());
  assert.deepEqual([st.tv.on, st.tv.what, st.tv.name], [true, 'today', '27-11-2026.jpg']);
  // delete
  assert.equal((await e.H.tvDelete({ name: '27-11-2026.jpg' })).ok, true);
  assert.equal(e.shown(), 'image.jpg');
  assert.equal((await e.H.tvDelete({ name: '../x.jpg' })).ok, false);
  await e.app.stop();
});

test('pictures of past days are removed after the days chosen (never the default or other names)', async () => {
  const e = await setup();
  for (const n of ['01-10-2026.jpg', '20-11-2026.jpg', '27-11-2026.jpg', 'image.jpg', 'holiday.jpg']) e.put(n);
  await e.H.tvSet({ keepDays: 30 });
  assert.deepEqual(fs.readdirSync(e.T.folder).sort(), ['20-11-2026.jpg', '27-11-2026.jpg', 'holiday.jpg', 'image.jpg']);
  // any number of days of one's own (1 to 3650)
  assert.equal((await e.H.tvSet({ keepDays: 5000 })).ok, false);
  assert.equal((await e.H.tvSet({ keepDays: 2.5 })).ok, false);
  assert.equal((await e.H.tvSet({ keepDays: -1 })).ok, false);
  const r = await e.H.tvSet({ keepDays: 5 });
  assert.match(r.msg, /removed after 5 days/);
  assert.deepEqual(fs.readdirSync(e.T.folder).sort(), ['27-11-2026.jpg', 'holiday.jpg', 'image.jpg'], 'the 20th is more than 5 days ago');
  assert.equal((await e.H.tv()).keepDays, 5);
  await e.app.stop();
});

test('videos: by day of the month (1–31), a full date first, else the default; played in a loop; uploads and choices', async () => {
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(40, 3)]);
  assert.equal(dayOfMonth('27.mp4'), 27); assert.equal(dayOfMonth('07 Murli.mp4'), 7); assert.equal(dayOfMonth('Day 31.mkv'), 31);
  assert.equal(dayOfMonth('27-11-2026.mp4'), null, 'a full date is not a day of the month');
  assert.equal(dayOfMonth('32.mp4'), null); assert.equal(dayOfMonth('Murli.mp4'), null);
  assert.equal(looksLikeVideo(MP4), true); assert.equal(looksLikeVideo(JPG), false);
  const e = await setup({ listen: true });
  const vput = (n) => { fs.mkdirSync(e.T.videoFolder, { recursive: true }); fs.writeFileSync(path.join(e.T.videoFolder, n), MP4); };
  for (const n of ['01.mp4', '27 Murli.mp4', '27-11-2026 Special.mp4', 'video.mp4']) vput(n);
  e.put('image.jpg');
  const r = await e.H.tvSet({ enabled: true, mode: 'videos' });
  assert.match(r.msg, /videos \(in a loop\)/);
  // the 27th of November: that date's own video (before the one for every 27th), in a loop
  assert.equal(e.shown(), '27-11-2026 Special.mp4');
  assert.equal(e.screen.loop, true, 'played again and again');
  assert.deepEqual([e.T.brief().mode, e.T.brief().video, e.T.brief().what], ['videos', true, 'today']);
  // the 27th of December: the video for every 27th
  e.now.set(new Date(2026, 11, 27, 9, 0)); await e.T.apply();
  assert.equal(e.shown(), '27 Murli.mp4');
  // the 28th: none → the default video, and why
  e.now.set(new Date(2026, 11, 28, 9, 0)); await e.T.apply();
  assert.deepEqual([e.shown(), e.T.brief().what, e.T.brief().note], ['video.mp4', 'default', 'Today’s video not found (28-12-2026)']);
  e.now.set(new Date(2027, 0, 1, 9, 0)); await e.T.apply();
  assert.equal(e.shown(), '01.mp4');
  // the Settings page: day 1 … 31, today's, the default
  const info = await e.H.tv();
  assert.equal(info.videoDays.length, 31);
  assert.deepEqual([info.videoDays[0].name, info.videoDays[26].name, info.videoDays[27].name], ['01.mp4', '27 Murli.mp4', '']);
  assert.deepEqual([info.videoToday, info.defaultVideoFile, info.mode], ['01.mp4', 'video.mp4', 'videos']);
  // choices until midnight: the default video, another video, black
  await e.H.tvShow({ what: 'default' });
  assert.deepEqual([e.shown(), e.T.brief().held], ['video.mp4', true]);
  await e.H.tvShow({ what: 'video', name: '27 Murli.mp4' });
  assert.equal(e.shown(), '27 Murli.mp4');
  assert.equal((await e.H.tvShow({ what: 'video', name: 'nope.mp4' })).ok, false);
  await e.H.tvShow({ what: 'blank' });
  assert.equal(e.screen.shown, null);
  await e.H.tvShow({ what: 'auto' });
  // uploads: for a day of every month (it replaces that day's), the default, its own name (on the TV at once)
  const key = e.app.ctx.getKey(), port = e.app.port;
  const send = async (q, body) => JSON.parse((await request(port, 'POST', `/api/tvupload?k=${key}&kind=video&${q}`, body)).body.toString());
  let u = await send('name=clip.mov&date=day:1', MP4);
  assert.equal(u.ok, true, u.error);
  assert.deepEqual([u.name, u.msg], ['01.mov', 'Added the video for day 1 of every month (01.mov)']);
  assert.ok(!fs.existsSync(path.join(e.T.videoFolder, '01.mp4')), 'the older video for day 1 is gone');
  u = await send('name=loop.mp4&date=default', MP4);
  assert.equal(u.name, 'video.mp4');
  u = await send('name=5%20Promo.mp4&date=custom&show=1', MP4);
  assert.equal(u.name, 'custom-5 Promo.mp4', 'its own name — never taken for day 5');
  assert.deepEqual([e.shown(), e.T.brief().held], ['custom-5 Promo.mp4', true]);
  assert.match((await send('name=x.mp4&date=day:32', MP4)).error, /1 to 31/);
  assert.match((await send('name=x.mp4&date=day:3', JPG)).error, /not a video/);
  assert.match((await send('name=holiday.mp4', MP4)).error, /not named after a day/);
  const prev = await request(port, 'GET', `/api/tvimg?k=${key}&name=video.mp4&video=1`);
  assert.equal(prev.status, 404, 'no picture of a video without ffmpeg (tests)');
  // the default and deleting; no default video left: the default screen says why
  assert.equal((await e.H.tvVideoDefault({ name: '27 Murli.mp4' })).ok, true);
  assert.equal((await e.H.tv()).defaultVideoFile, '27 Murli.mp4');
  for (const n of fs.readdirSync(e.T.videoFolder)) await e.H.tvVideoDelete({ name: n });
  await e.H.tvShow({ what: 'auto' });
  assert.deepEqual([e.shown(), e.T.brief().note], ['image.jpg', 'Today’s video not found (01-01-2027)'], 'the default picture with the message');
  // the start screen can show the default video
  vput('video.mp4');
  await e.H.tvSet({ startShow: 'video' });
  await e.H.tvStart();
  assert.deepEqual([e.T.brief().what, e.shown(), e.screen.loop], ['start', 'video.mp4', true]);
  // back to pictures: a video choice ends; the picture of the day again
  await e.H.tvShow({ what: 'video', name: 'video.mp4' });
  await e.H.tvSet({ mode: 'pictures', startShow: 'screen' });
  assert.equal(e.app.cfg.get('tvHold'), null);
  assert.equal(e.T.brief().mode, 'pictures');
  await e.app.stop();
});

test('the NAS backup keeps a copy of the TV pictures; a restore brings them back', async () => {
  const root = tmpDir(), nas = path.join(root, 'nas');
  fs.mkdirSync(path.join(nas, 'music'), { recursive: true });
  const e = await setup({ app: { root, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') },
    config: { nas: [{ id: 'nabcd', name: 'music', type: 'smb', host: 'nas', share: 'music', path: path.join(nas, 'music') }] } } });
  e.put('27-11-2026.jpg');
  const r = await e.H.backupNow();
  assert.equal(r.ok, true, r.error);
  assert.match(r.msg, /1 new TV picture/);
  const copy = path.join(nas, 'music', 'BK-Audio-Player-Backup', hostName(), 'TV', '27-11-2026.jpg');
  assert.ok(fs.existsSync(copy));
  fs.unlinkSync(path.join(e.T.folder, '27-11-2026.jpg'));
  const back = await e.app.backup.restore(JSON.parse(fs.readFileSync(r.file, 'utf8')), { host: hostName() });
  assert.equal(back.pictures, 1);
  assert.ok(fs.existsSync(path.join(e.T.folder, '27-11-2026.jpg')));
  await e.app.stop();
});

test('power-on with a DS3231: the clock chip first (today at once when it kept the time), then the internet', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'videos', 'TV'), { recursive: true });
  for (const n of ['27-11-2026.jpg', 'image.jpg']) fs.writeFileSync(path.join(root, 'videos', 'TV', n), JPG);
  const fakeMake = async (o) => { fs.mkdirSync(o.dir, { recursive: true }); const f = path.join(o.dir, `${o.name}.jpg`); fs.writeFileSync(f, JPG); return { file: f, made: true }; };
  for (const [rtcOk, wantShown] of [[true, '27-11-2026.jpg'], [false, 'default.jpg']]) {
    const order = [];
    const clock = { available: true, synced: false, rtc: true, battery: null, rtcName: 'rtc-ds1307 1-0068', rtcOk };
    const e = await setup({ app: { root, tvUptime: () => 30, tvMakeStart: fakeMake, tvClock: async () => { order.push('chip'); return clock; },
      tvSyncTime: async () => { order.push('internet'); return { ok: true, synced: false, msg: 'not synchronized' }; },
      config: { tv: { enabled: true, startOn: false } }, listen: true } });
    for (let i = 0; i < 40 && (e.shown() !== wantShown || !order.includes('internet')); i++) await wait(25);
    await e.T.applying;
    assert.equal(e.shown(), wantShown, rtcOk ? 'today (the chip’s date)' : 'the date is not known: no internet, no chip time');
    assert.deepEqual(order.slice(0, 2), ['chip', 'internet'], 'the clock chip first, then the internet');
    assert.equal(e.T.clockOk, rtcOk);
    await e.app.stop();
  }
});

test('power-on, no internet, the clock chip kept the time: the start screen says so for a few seconds, then today', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'videos', 'TV'), { recursive: true });
  for (const n of ['27-11-2026.jpg', 'image.jpg']) fs.writeFileSync(path.join(root, 'videos', 'TV', n), JPG);
  const made = [];
  const fakeMake = async (o) => { made.push(o.note); fs.mkdirSync(o.dir, { recursive: true }); const f = path.join(o.dir, `${o.name}.jpg`); fs.writeFileSync(f, JPG + o.note); return { file: f, made: true }; };
  let open; const gate = new Promise(r => { open = r; });
  const clock = { available: true, synced: false, rtc: true, battery: null, rtcName: 'rtc-ds1307 1-0068', rtcOk: true };
  const e = await setup({ app: { root, tvUptime: () => 30, tvMakeStart: fakeMake, tvClock: async () => clock,
    tvSyncTime: () => gate.then(() => ({ ok: true, synced: false, msg: 'Asked for internet time, but it is not synchronized yet' })),
    config: { tv: { enabled: true, startOn: true, startSecs: 60 } }, listen: true } });
  e.T.noNetSecs = 0.3;
  for (let i = 0; i < 40 && e.shown() !== 'start.jpg'; i++) await wait(25);
  assert.equal(e.T.brief().what, 'start', 'the start screen first');
  // the clock chip's date and time at once, while the internet is checked
  for (let i = 0; i < 40 && !made.some(n => /checking the internet/.test(n)); i++) await wait(25);
  assert.ok(made.some(n => /^Clock chip: Friday,? 27 November 2026, 12:00 — checking the internet…$/.test(n)), made.join(' | '));
  open();                                                     // the internet check answers: no internet
  for (let i = 0; i < 40 && !made.some(n => /No internet/.test(n)); i++) await wait(25);
  assert.ok(made.some(n => /^Clock chip: Friday,? 27 November 2026, 12:00 — No internet$/.test(n)), made.join(' | '));
  assert.equal(e.T.brief().what, 'start');
  for (let i = 0; i < 60 && e.shown() !== '27-11-2026.jpg'; i++) await wait(25);
  assert.equal(e.shown(), '27-11-2026.jpg', 'then today’s picture by the chip’s date — not after the whole minute');
  await e.app.stop();
});

test('start screen after power-on: shown first, internet time asked for, the default screen until the clock is right, then today', async () => {
  const made = [], synced = [];
  let clock = { available: true, synced: false, rtc: false, battery: null };
  const fakeMake = async (o) => { made.push(o); fs.mkdirSync(o.dir, { recursive: true }); const f = path.join(o.dir, `${o.name}.jpg`); fs.writeFileSync(f, JPG + o.note); return { file: f, made: true }; };
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'videos', 'TV'), { recursive: true });
  for (const n of ['27-11-2026.jpg', 'image.jpg']) fs.writeFileSync(path.join(root, 'videos', 'TV', n), JPG);
  const e = await setup({ app: { root, tvUptime: () => 40, tvMakeStart: fakeMake, tvClock: async () => clock,
    tvSyncTime: async () => { synced.push(Date.now()); return { ok: true, msg: 'set' }; },
    tvLinks: () => ({ page: 'http://192.168.20.126:8080/?k=audiopi', phone: 'http://192.168.20.126:8080/phone/?k=audiopi', address: '192.168.20.126:8080', key: 'audiopi' }),
    config: { tv: { enabled: true, startText: 'Om Shanti' } }, listen: true } });
  for (let i = 0; i < 40 && e.shown() !== 'start.jpg'; i++) await wait(25);     // the picture is made a moment after the start
  await e.T.applying;
  assert.equal(e.T.brief().what, 'start');
  assert.equal(e.shown(), 'start.jpg');
  assert.ok(e.T.brief().left > 50, 'a minute');
  assert.equal(synced.length, 1, 'internet time asked for at once');
  const m = made.at(-1);
  assert.deepEqual([m.name, m.note, m.text, m.vertical], ['start', '', 'Om Shanti', false]);
  assert.equal(m.folder, `Music: ${e.app.musicDir}   ·   Videos: ${e.app.merged.videoDir}   ·   Pictures: ${e.T.folder}`, 'where the music and the pictures are kept: on the screen');
  assert.match(m.bg, /image\.jpg$/);
  assert.equal(m.links.key, 'audiopi');
  // the minute counts from when it is on the TV
  assert.ok(e.T.startShownAt > 0);
  // the minute is over, but the clock is not right yet: the default screen says why (not a wrong "today")
  const shown = async (name) => { for (let i = 0; i < 40 && e.shown() !== name; i++) await wait(25); await e.T.applying; return e.shown(); };
  e.T.startUntil = 0; await e.T.checkClock(); await e.T.apply();
  assert.equal(await shown('default.jpg'), 'default.jpg', 'the default screen: the same as the start screen, with a message');
  assert.deepEqual([made.at(-1).name, made.at(-1).note], ['default', 'Today’s date is not known (no internet) — set the Pi’s clock from a phone']);
  assert.match(e.T.brief().note, /no internet/);
  // the pages ask for the time — not in the first two minutes after power-on (internet time usually comes)
  assert.equal(e.T.clockWaiting(), false, 'the Pi started 40 s ago');
  e.T.uptime = () => 200;
  e.T.minute(); await e.T.applying;
  const live = JSON.parse((await request(e.app.port, 'GET', `/api/status?k=${e.app.ctx.getKey()}`)).body.toString());
  assert.equal(live.clockWait, true, 'the pages show "set the Pi’s clock"');
  // the clock set by hand from a phone (no internet): today's picture at once, and no more asking
  clock = { ...clock, manual: true };
  await e.T.clockChanged();
  assert.equal(e.shown(), '27-11-2026.jpg');
  assert.equal(e.T.clockWaiting(), false);
  // (internet time later: the same)
  clock = { ...clock, manual: false, synced: true };
  await e.T.checkClock(); await e.T.apply();
  assert.equal(e.shown(), '27-11-2026.jpg');
  assert.equal(e.T.brief().note, undefined);
  // the next day has no picture: the default screen says so
  e.now.set(new Date(2026, 10, 28, 9, 0)); await e.T.apply();
  assert.equal(await shown('default.jpg'), 'default.jpg');
  assert.equal(made.at(-1).note, 'Today’s picture not found (28-11-2026)');
  assert.equal(e.T.brief().note, 'Today’s picture not found (28-11-2026)');
  e.now.set(new Date(2026, 10, 27, 12, 0)); await e.T.apply();
  // the QR codes on a TV the public sees: without the remote key (the phone asks for it), or none
  let r = await e.H.tvSet({ startQr: 'nokey' });
  assert.match(r.msg, /without the remote key/);
  await e.H.tvStart();
  assert.deepEqual(made.at(-1).links, { page: 'http://192.168.20.126:8080/', phone: 'http://192.168.20.126:8080/phone/', address: '192.168.20.126:8080', key: '' });
  assert.equal((await e.H.tv()).startQr, 'nokey');
  assert.equal((await e.H.tvSet({ startQr: 'maybe' })).ok, false);
  // from the page: show it now (vertical TV: made tall), a choice ends it ("false": no QR codes, as before)
  await e.H.tvSet({ rotate: 90, startQr: false, startPath: false });
  assert.equal((await e.H.tv()).startQr, 'off');
  assert.equal((await e.H.tvStart()).ok, true);
  assert.equal(e.T.brief().what, 'start');
  assert.equal(made.at(-1).vertical, true);
  assert.equal(made.at(-1).links, null, 'no QR codes');
  assert.equal(made.at(-1).folder, '', 'no folder line');
  await e.H.tvShow({ what: 'auto' });
  assert.equal(e.T.brief().what, 'today');
  // the start screen from the phone remote / Companion / a Stream Deck command
  assert.equal((await e.H.tvShow({ what: 'start' })).ok, true);
  assert.equal(e.T.brief().what, 'start');
  await e.H.tvShow({ what: 'auto' });
  e.app.runCommand('tvstart'); await wait(30); await e.T.applying;
  assert.equal(e.T.brief().what, 'start');
  await e.H.tvShow({ what: 'auto' });
  // the router gave the Pi a new address (Settings › Network › automatic): the start screen shows it — with QR codes
  await e.T.netChanged();
  assert.equal(e.T.brief().what, 'today', 'no QR codes on this TV: nothing to show');
  await e.H.tvSet({ startQr: 'key' });
  await e.T.netChanged();
  assert.equal(e.T.brief().what, 'start');
  await e.H.tvShow({ what: 'auto' });
  // its settings
  // any number of seconds from 5 to 900; what the start screen shows
  assert.equal((await e.H.tvSet({ startSecs: 3 })).ok, false);
  assert.equal((await e.H.tvSet({ startSecs: 2.5 })).ok, false);
  assert.match((await e.H.tvSet({ startSecs: 45 })).msg, /shows for 45 seconds/);
  assert.match((await e.H.tvSet({ startSecs: 150 })).msg, /2 min 30 s/);
  assert.equal((await e.H.tvSet({ startShow: 'movie' })).ok, false);
  assert.match((await e.H.tvSet({ startShow: 'black' })).msg, /a black screen/);
  await e.H.tvStart();
  assert.deepEqual([e.T.brief().what, e.screen.shown], ['start', null], 'a black start screen');
  await e.H.tvShow({ what: 'auto' });
  await e.H.tvSet({ startShow: 'screen' });
  assert.equal((await e.H.tvSet({ startText: 'a\nb\nc\nd\ne\nf\ng' })).ok, false);
  assert.equal((await e.H.tvSet({ startOn: false })).ok, true);
  assert.equal((await e.H.tv()).startOn, false);
  await e.app.stop();
});

test('start screen picture: lines that fit, a font for each script, QR codes beside the text (wide) or under it (tall)', () => {
  assert.deepEqual(wrapText('Om Shanti\n\nWelcome to the morning class of the Brahma Kumaris centre', 20),
    ['Om Shanti', 'Welcome to the', 'morning class of the', 'Brahma Kumaris…'], 'own line breaks, long lines broken at spaces, four lines at most');
  assert.equal(scriptOf('ॐ शान्ति'), 'deva');
  assert.equal(scriptOf('ఓం శాంతి'), 'telu');
  assert.equal(scriptOf('Om Shanti'), 'latin');
  const links = { phone: 'p', page: 'q', address: '192.168.20.126:8080', key: 'audiopi' };
  const wide = ffmpegArgs({ bg: '/srv/pi-audio/TV/image.jpg', vertical: false, qr: links, lines: ['Om Shanti {x}', 'ॐ शान्ति', 'ఓం శాంతి'], out: 'o.jpg' });
  const fw = wide.args[wide.args.indexOf('-filter_complex') + 1];
  assert.deepEqual(wide.args.slice(0, 9), ['-v', 'error', '-y', '-i', '/srv/pi-audio/TV/image.jpg', '-i', 'qr-phone.png', '-i', 'qr-page.png']);
  assert.match(fw, /overlay=1340:772\[o1\];\[o1\]\[q2\]overlay=1630:772/);
  assert.match(fw, /pad=1920:1080/, 'fit: the whole picture above the text band');
  assert.match(fw, /\[o2\]ass=start-text\.ass\[out\]$/, 'the text is drawn by libass (it joins Hindi / Telugu letters properly); not named like the picture');
  // the text: the first line bold, Hindi / Telugu lines a quarter bigger, the QR labels centred under them
  const ev = wide.ass.split('\n').filter(l => l.startsWith('Dialogue:'));
  assert.equal(ev[0], 'Dialogue: 0,0:00:00.00,9:00:00.00,B,,0,0,0,,{\\an7\\pos(60,780)}Om Shanti (x)', 'braces can\'t become ASS codes');
  assert.equal(ev[1], 'Dialogue: 0,0:00:00.00,9:00:00.00,T,,0,0,0,,{\\an7\\pos(60,841)\\fs59}ॐ शान्ति', 'a bit smaller, to fit above the address');
  assert.match(ev[2], /\\pos\(60,926\)\\fs59\}ఓం శాంతి$/, 'spaced by its own (taller) height');
  // no line runs into the next, and the text ends above the address line (seen overlapping on the test TV)
  const ys = (ass) => ass.split('\n').filter(l => l.startsWith('Dialogue:')).map(l => +/\\pos\(\d+,(\d+)\)/.exec(l)[1]);
  const tallMixed = ffmpegArgs({ bg: '', vertical: true, qr: links, lines: ['Omshanti ॐ शान्ति ఓం శాంతి', 'Welcome'], out: 'o.jpg' });
  const [y1, y2] = ys(tallMixed.ass);
  assert.ok(y2 - y1 >= Math.round(tallMixed.layout.fs * 1.25 * 1.4), `vertical: the mixed line is ${y2 - y1} px tall, not cut by the next`);
  const wideIndic = ffmpegArgs({ bg: '', vertical: false, qr: links, lines: ['ॐ शान्ति', 'ఓం శాంతి', 'ॐ शान्ति', 'ఓం శాంతి'], out: 'o.jpg' });
  const wy = ys(wideIndic.ass), L = wideIndic.layout;
  assert.ok(wy[3] + Math.round(L.fs * 1.25 * 1.45) <= L.address.y, 'four Hindi / Telugu lines still end above the address');
  assert.match(ev[3], /\{\\an8\\pos\(1465,1028\)\}Phone remote$/);
  assert.match(ev[5], /192\.168\.20\.126:8080 {3}· {3}key: audiopi$/);
  assert.match(wide.ass, /PlayResX: 1920\nPlayResY: 1080/);
  // a long message (no internet: set the clock) on more lines, all amber, above the person's own text
  const note = wrapText('Today’s date is not known (no internet) — set the Pi’s clock from a phone', 35);
  assert.equal(note.at(-1).endsWith('phone'), true, 'nothing of it is cut off');
  const noted = ffmpegArgs({ bg: '', vertical: false, qr: links, lines: ['Om Shanti'], note, out: 'o.jpg' });
  assert.deepEqual(noted.ass.split('\n').filter(l => l.startsWith('Dialogue:')).slice(0, note.length + 1).map(l => l.split(',')[3]), [...note.map(() => 'N'), 'B']);
  const nys = ys(noted.ass);
  assert.ok(nys[note.length] + Math.round(noted.layout.fs * 1.3) <= noted.layout.address.y, 'all of it above the address line');
  assert.ok(!/Pictures:/.test(wide.ass));
  // where the pictures are kept: one more line at the bottom (the band grows; everything else moves up)
  const paths = 'Music: /srv/pi-audio   ·   Pictures: /srv/pi-audio/TV';
  const withFolder = ffmpegArgs({ bg: 'x.jpg', vertical: false, qr: links, lines: ['Om Shanti'], folder: paths, out: 'o.jpg' });
  const fe = withFolder.ass.split('\n').filter(l => l.startsWith('Dialogue:'));
  assert.equal(fe.at(-1), `Dialogue: 0,0:00:00.00,9:00:00.00,P,,0,0,0,,{\\an7\\pos(60,1030)}${paths}`);
  assert.equal(withFolder.layout.band, 374);
  assert.match(fe.find(l => l.includes('key: audiopi')), /\\pos\(60,984\)/, 'the address just above it');
  const tallFolder = ffmpegArgs({ bg: '', vertical: true, qr: null, lines: [], folder: paths, out: 'o.jpg' });
  assert.match(tallFolder.ass, /\\pos\(50,1868\)\}Music: \/srv\/pi-audio {3}· {3}Pictures: \/srv\/pi-audio\/TV/, 'alone: a small band of its own');
  const tall = ffmpegArgs({ bg: '', vertical: true, qr: null, lines: ['Om Shanti'], out: 'o.jpg' });
  assert.ok(tall.args.includes('color=c=0x16213e:s=1080x1920'), 'no default picture: a dark background');
  assert.ok(!tall.args.includes('qr-phone.png'));
  assert.equal(tall.layout.H, 1920);
  const fill = ffmpegArgs({ bg: 'x.jpg', vertical: false, qr: null, lines: [], out: 'o.jpg', fit: 'fill' });
  assert.match(fill.args[fill.args.indexOf('-filter_complex') + 1], /force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,format=rgb24\[bg\];\[bg\]null\[out\]$/);
  assert.equal(fill.ass, '', 'no text: no subtitle file');
});

test('the screen’s mpv: on the chosen HDMI port, no sound; pictures, black, the look; a port it can’t use', async () => {
  const s = track(new MpvScreen({ mpvPath: process.execPath, argsPrefix: [FAKE_MPV] }));
  const args = s.args({ id: 'HDMI-A-2', device: '/dev/dri/card1' }, { fit: 'fill', rotate: 90 });
  for (const a of ['--vo=drm', '--aid=no', '--ytdl=no', '--force-window=yes', '--image-display-duration=inf', '--drm-device=/dev/dri/card1',
    '--drm-connector=HDMI-A-2', '--panscan=1.0', '--video-rotate=90']) assert.ok(args.includes(a), a);
  // the sound of videos / YouTube (kept for the next start), and mpv's YouTube helper with the player's yt-dlp
  const s2 = new MpvScreen({ ytdlPath: () => '/var/lib/bk/tools/yt-dlp' });
  await s2.setSound({ device: 'alsa/default:CARD=vc4hdmi0', volume: 70, mute: true });
  const a2 = s2.args({ id: 'HDMI-A-1' }, {});
  for (const a of ['--aid=auto', '--audio-device=alsa/default:CARD=vc4hdmi0', '--volume=70', '--mute=yes', '--ytdl=yes',
    '--script-opts-append=ytdl_hook-ytdl_path=/var/lib/bk/tools/yt-dlp', `--ytdl-raw-options-append=js-runtimes=node:${process.execPath}`]) assert.ok(a2.includes(a), a);
  assert.ok(!args.includes('--no-terminal'), 'mpv’s messages are kept: they say why a screen can’t be used');
  // no subtitles: a text file named like the picture was shown over it (the start screen's words twice, on the test TV)
  for (const a of ['--sub-auto=no', '--sid=no']) assert.ok(args.includes(a), a);
  // (the pretend mpv first prints the text-console notes, then opens the screen 0.4 s later — like the real one)
  await s.start({ id: 'HDMI-A-1', device: '/dev/dri/card1' }, { fit: 'fit', rotate: 0 });
  assert.equal(s.running(), true);
  await s.show('/srv/pi-audio/TV/27-11-2026.jpg');
  // a picture after a picture: a moment of black first (without it a big picture after one of the same kind sometimes
  // never reached the TV — the start screen stayed instead of the murli page)
  await s.show('/srv/pi-audio/TV/28-11-2026.jpg');
  await s.setLook({ fit: 'stretch', rotate: 180 });
  await s.blank();
  const log = await s.send(['debug-log']);
  assert.deepEqual(log.find(c => c[0] === 'loadfile'), ['loadfile', '/srv/pi-audio/TV/27-11-2026.jpg', 'replace']);
  const steps = log.filter(c => c[0] === 'loadfile' || c[0] === 'stop').map(c => c[0] === 'stop' ? 'stop' : c[1].split('/').pop());
  assert.deepEqual(steps, ['27-11-2026.jpg', 'stop', '28-11-2026.jpg', 'stop']);
  assert.ok(log.some(c => c[0] === 'set_property' && c[1] === 'keepaspect' && c[2] === false));
  assert.ok(log.some(c => c[0] === 'set_property' && c[1] === 'video-rotate' && c[2] === 180));
  assert.ok(log.some(c => c[0] === 'stop'));
  // a YouTube playlist: again and again, the quality asked for; the sound turned on and muted live
  await s.show('https://www.youtube.com/playlist?list=PLx', { loop: 'playlist', format: 'bestvideo[height<=?720]' });
  await s.setSound({ device: 'alsa/default:CARD=Device', volume: 40, mute: true });
  const log2 = await s.send(['debug-log']);
  for (const [k, v] of [['loop-playlist', 'inf'], ['loop-file', 'no'], ['ytdl-format', 'bestvideo[height<=?720]'], ['audio-device', 'alsa/default:CARD=Device'], ['aid', 'auto'], ['volume', 40], ['mute', true]]) {
    assert.ok(log2.some(c => c[0] === 'set_property' && c[1] === k && c[2] === v), `${k} = ${v}`);
  }
  // the memory cache: only a video that plays in a loop is kept whole (400 MB each way); anything else 75 MB ahead and 75 MB behind
  const caches = log2.filter(c => c[0] === 'set_property' && c[1] === 'demuxer-max-bytes').map(c => c[2]);
  assert.deepEqual(caches, ['75MiB', '75MiB', '75MiB']);                // (two pictures, then the YouTube link — none of them loops)
  assert.ok(log2.some(c => c[0] === 'set_property' && c[1] === 'demuxer-max-back-bytes' && c[2] === '75MiB'));
  // its numbers for the page (the pretend mpv has none of them: zeros, not an error)
  const st = await s.stats();
  assert.equal(typeof st, 'object');
  assert.deepEqual([st.width, st.dropped, st.codec], [0, 0, '']);
  // a stream that stops by itself (eof-reached) is heard; a link that does not open says yt-dlp's words
  const ended = new Promise((resolve) => s.once('ended', resolve));
  await s.send(['set_property', 'eof-reached', true]);
  assert.ok(await ended);
  await assert.rejects(s.show('https://www.youtube.com/watch?v=__err'), /^Error: YouTube: unrecognized file format/);
  // mpv stops by itself: the owner hears it
  const stopped = new Promise((resolve) => s.once('exit', resolve));
  s.proc.kill();
  assert.ok(await stopped);
  assert.equal(s.running(), false);
  // a port it can't use: mpv's own words come back
  const bad = track(new MpvScreen({ mpvPath: process.execPath, argsPrefix: [FAKE_MPV], vo: 'fail' }));
  await assert.rejects(bad.start({ id: 'HDMI-A-1', device: '/dev/dri/card1' }, {}), /Permission denied/);
  assert.equal(bad.running(), false);
});

test('YouTube link: a video in a loop, a playlist again and again, a channel’s live page; no internet → the default screen, tried again', async () => {
  const { ytLinkOf, ytFormat, ytWhy } = require('../server/audio/tv');
  assert.deepEqual(ytLinkOf('https://youtu.be/dQw4w9WgXcQ?t=5'), { kind: 'video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.deepEqual(ytLinkOf('youtube.com/playlist?list=PL123'), { kind: 'list', url: 'https://www.youtube.com/playlist?list=PL123' });
  assert.deepEqual(ytLinkOf('https://www.youtube.com/@bkchannel/live'), { kind: 'channel', url: 'https://www.youtube.com/@bkchannel/live' });
  assert.equal(ytLinkOf('https://example.com/video.mp4'), null);
  assert.match(ytFormat(720, true), /^bestvideo\[height<=\?720\]\[vcodec\^=avc1\]\+bestaudio/);
  assert.ok(!/bestaudio/.test(ytFormat(1080, false)), 'no sound: the picture only (less internet)');
  assert.equal(ytWhy('YouTube: ERROR: [youtube] abc: This channel is not currently live'), 'The channel is not live now');
  const e = await setup();
  e.put('image.jpg');
  // no link yet: the default screen says so
  await e.H.tvSet({ enabled: true, mode: 'youtube' });
  assert.deepEqual([e.shown(), e.T.brief().note], ['image.jpg', 'No YouTube link yet — paste one in Settings › TV screen']);
  assert.equal((await e.H.tvSet({ ytLink: 'not a link' })).ok, false);
  // a video: in a loop, the quality chosen, kept in the list with its title
  let r = await e.H.tvSet({ ytLink: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.match(r.msg, /opens on the TV/);
  assert.deepEqual([e.screen.shown, e.screen.loop, e.T.brief().what, e.T.brief().youtube], ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', true, 'youtube', true]);
  assert.match(e.screen.format, /height<=\?1080/);
  let info = await e.H.tv();
  assert.deepEqual(info.ytLinks[0], { link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'A YouTube video' });
  await e.H.tvSet({ ytQuality: 480 });
  assert.match(e.screen.format, /height<=\?480/, 'opened again in the new quality');
  // a playlist: all its videos, again and again
  await e.H.tvSet({ ytLink: 'https://www.youtube.com/playlist?list=PL123' });
  assert.deepEqual([e.screen.shown, e.screen.loop], ['https://www.youtube.com/playlist?list=PL123', 'playlist']);
  // choices until midnight: black, the default picture; then the link again
  await e.H.tvShow({ what: 'blank' }); assert.equal(e.screen.shown, null);
  await e.H.tvShow({ what: 'default' }); assert.equal(e.shown(), 'image.jpg');
  await e.H.tvShow({ what: 'auto' }); assert.equal(e.screen.shown, 'https://www.youtube.com/playlist?list=PL123');
  // a link played before, chosen again (the phone remote / Companion)
  await e.H.tvShow({ what: 'link', name: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.equal(e.screen.shown, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  // no internet: the default screen says why; tried again (here at once, as "Try again now")
  e.screen.ytFail = 'ERROR: [youtube] dQw4w9WgXcQ: Unable to download webpage: getaddrinfo failed';
  await e.H.tvSet({ ytLink: 'https://www.youtube.com/@bkchannel/live' });
  await e.T.apply();
  assert.deepEqual([e.shown(), e.T.brief().note], ['image.jpg', 'No connection to YouTube — check the internet — trying again in a minute']);
  assert.equal((await e.H.tv()).ytFail, 'No connection to YouTube — check the internet');
  e.screen.ytFail = '';
  await e.H.tvShow({ what: 'auto' });
  assert.deepEqual([e.screen.shown, e.screen.loop], ['https://www.youtube.com/@bkchannel/live', false], 'a live page: as it comes');
  // the live stream stops by itself: the default screen a moment, then again
  e.screen.end('the end');
  await e.T.apply();
  assert.match(e.T.brief().note, /The YouTube video stopped/);
  e.T.ytFail.until = 0; await e.T.apply();
  assert.equal(e.screen.shown, 'https://www.youtube.com/@bkchannel/live');
  // forgotten from the list
  await e.H.tvSet({ ytForget: 'https://www.youtube.com/playlist?list=PL123' });
  assert.ok(!(await e.H.tv()).ytLinks.some(l => /PL123/.test(l.link)));
  clearTimeout(e.T.ytRetry);
});

test('TV sound (videos, YouTube): the TV’s HDMI card, another card, mute; muted by itself while the music uses that card', async () => {
  const e = await setup();
  const root = tmpDir();
  fs.writeFileSync(path.join(root, 'cards'), ' 0 [vc4hdmi0       ]: vc4-hdmi - vc4-hdmi-0\n 1 [Device         ]: USB-Audio - USB Audio Device\n');
  e.T.cardsFile = path.join(root, 'cards');
  e.T.devices = () => [{ id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' }, { id: 'alsa/default:CARD=Device', label: 'USB Audio Device' }];
  let inUse = [];
  e.T.soundInUse = () => inUse;
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(40, 3)]);
  fs.mkdirSync(e.T.videoFolder, { recursive: true }); fs.writeFileSync(path.join(e.T.videoFolder, 'video.mp4'), MP4);
  // pictures: never sound
  await e.H.tvSet({ enabled: true });
  assert.equal(e.screen.sound.device, null);
  // videos: the TV itself (the HDMI port it is on), at the volume chosen
  await e.H.tvSet({ mode: 'videos', volume: 60 });
  assert.deepEqual(e.screen.sound, { device: 'alsa/default:CARD=vc4hdmi0', volume: 60, mute: false });
  assert.match((await e.H.tv()).tvSound, /The TV \(HDMI 0/);
  // mute (the page, the phone, Companion's tvmute)
  e.app.runCommand('tvmute'); await wait(30);
  assert.equal(e.screen.sound.mute, true);
  assert.equal(e.T.brief().mute, true);
  await e.H.tvSet({ mute: false });
  // the music plays on the same card: muted by itself (the card closes for the music), back when it stops
  inUse = [{ id: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', what: 'music' }];
  await e.T.apply();
  assert.equal(e.screen.sound.device, null);
  assert.deepEqual([e.T.brief().autoMuted, e.T.brief().soundNote], [true, 'Muted while the music plays on “HDMI 0”']);
  inUse = [];
  await e.T.apply();
  assert.equal(e.screen.sound.device, 'alsa/default:CARD=vc4hdmi0');
  // the system default card is card 0 here (HDMI 0): the music on "System default" is the same card
  inUse = [{ id: 'default', what: 'music' }];
  await e.T.apply();
  assert.equal(e.screen.sound.device, null);
  // another card: the music on HDMI 0 does not matter
  await e.H.tvSet({ sound: 'alsa/default:CARD=Device' });
  assert.equal(e.screen.sound.device, 'alsa/default:CARD=Device');
  assert.equal((await e.H.tvSet({ sound: 'alsa/default:CARD=Nope' })).ok, false);
  // a song about to open that card: the TV lets go of it first, and does not take it back while it opens
  inUse = [];
  assert.equal(await e.T.letGo('alsa/plughw:CARD=Device,DEV=0'), true);
  assert.equal(e.screen.sound.device, null);
  await e.T.apply();
  assert.equal(e.screen.sound.device, null, 'not taken back at once');
  e.T.lent = {}; await e.T.apply();
  assert.equal(e.screen.sound.device, 'alsa/default:CARD=Device');
  // the card unplugged: no sound, and why; no sound chosen
  e.T.devices = () => [{ id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' }];
  await e.T.apply();
  assert.deepEqual([e.screen.sound.device, e.T.brief().soundNote], [null, '“USB Audio Device” is not connected — no sound']);
  await e.H.tvSet({ sound: 'off' });
  assert.deepEqual([e.screen.sound.device, e.T.brief().sound], [null, false]);
});

test('TV screen disabled (a Pi for audio only): its mpv stops, nothing starts it again, the pages hide it', async () => {
  const e = await setup();
  e.put('image.jpg');
  await e.H.tvSet({ enabled: true, mode: 'videos' });
  assert.equal(e.screen.running(), true);
  const r = await e.H.tvSet({ enabled: false });
  assert.match(r.msg, /TV screen off — nothing plays/);
  assert.equal(e.screen.running(), false, 'the TV’s mpv stopped');
  // the checks every 10 s / every minute, the music starting and stopping, a new address: still nothing
  e.T.check(); e.T.minute(); e.T.soundCheck(); await e.T.netChanged(); await e.T.apply();
  assert.equal(e.screen.running(), false);
  assert.equal(e.screen.starts, 1, 'never opened again');
  assert.deepEqual([e.T.brief().on, e.T.brief().what], [false, 'off']);
  assert.equal((await e.H.tvShow({ what: 'auto' })).ok, false, 'choices say the TV screen is off');
  assert.deepEqual(await e.H.tvStats(), { ok: true, running: false }, 'no numbers while disabled');
  // enabled again: the mode it had
  await e.H.tvSet({ enabled: true });
  assert.deepEqual([e.screen.running(), e.T.brief().mode], [true, 'videos']);
  // the TV player's numbers for the page
  const st = await e.H.tvStats();
  assert.deepEqual([st.running, st.mode, typeof st.memMB, typeof st.dropped], [true, 'videos', 'number', 'number']);
});

test('slideshow: its own folder, each picture N seconds, by name or shuffled, background music looped; it stops for a song on its card', async () => {
  const MP3 = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.alloc(40, 4)]);
  const e = await setup({ listen: true });
  e.T.devices = () => [{ id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' }];
  e.put('image.jpg');
  // no pictures yet: the default screen says so; its folders are there
  await e.H.tvSet({ enabled: true, mode: 'slideshow' });
  assert.match(e.T.brief().note, /No slideshow pictures yet/);
  assert.ok(fs.existsSync(e.T.slideFolder) && fs.existsSync(e.T.musicFolder));
  const key = e.app.ctx.getKey(), port = e.app.port;
  const send = async (q, body) => JSON.parse((await request(port, 'POST', `/api/tvupload?k=${key}&${q}`, body)).body.toString());
  for (const n of ['10.jpg', '2.jpg', '1.png']) assert.equal((await send(`kind=slide&name=${n}`, n.endsWith('png') ? PNG : JPG)).ok, true);
  assert.match((await send('kind=slide&name=x.jpg', MP3)).error, /not a picture/);
  // the list: by name (1, 2, 10), each picture 10 s, again and again
  assert.equal(e.screen.shown, e.T.slideList);
  assert.deepEqual([e.screen.loop, e.screen.imageSecs, e.T.brief().what], ['playlist', 10, 'slides']);
  const listed = () => fs.readFileSync(e.T.slideList, 'utf8').trim().split('\n').slice(1).map(l => path.basename(l));
  assert.deepEqual(listed(), ['1.png', '2.jpg', '10.jpg']);
  // no music yet: its player does not run; the first music added is chosen, again and again without a break
  assert.equal(e.music.running(), false);
  const u = await send('kind=music&name=Om%20Shanti.mp3', MP3);
  assert.equal(u.ok, true, u.error);
  assert.match((await send('kind=music&name=a.mp3', JPG)).error, /not a music file/);
  assert.equal((await e.H.tv()).slideMusic, 'Om Shanti.mp3');
  assert.deepEqual([e.music.running(), path.basename(e.music.shown), e.music.loop, e.music.sound.device], [true, 'Om Shanti.mp3', 'gapless', 'alsa/default:CARD=vc4hdmi0']);
  assert.equal(e.screen.sound.device, null, 'the pictures have no sound of their own');
  // the time and the order; the next picture now; the music once only
  await e.H.tvSet({ slideSecs: 4, slideOrder: 'shuffle' });
  assert.equal(e.screen.imageSecs, 4);
  assert.deepEqual(listed().sort(), ['1.png', '10.jpg', '2.jpg']);
  assert.equal((await e.H.tvSet({ slideSecs: 0 })).ok, false);
  assert.equal((await e.H.tvShow({ what: 'next' })).ok, true);
  assert.equal(e.screen.nexts, 1);
  await e.H.tvSet({ slideLoop: false });
  assert.equal(e.music.loop, false);
  // a song on the same card: the music stops before it opens, stays off while it plays, comes back afterwards
  let inUse = [];
  e.T.soundInUse = () => inUse;
  assert.equal(await e.T.letGo('alsa/plughw:CARD=vc4hdmi0,DEV=0'), true);
  assert.equal(e.music.running(), false);
  inUse = [{ id: 'alsa/default:CARD=vc4hdmi0', what: 'music' }]; await e.T.apply();
  assert.equal(e.music.running(), false, 'off while the song plays');
  inUse = []; e.T.lent = {}; await e.T.apply();
  assert.equal(e.music.running(), true, 'back when the player stops');
  // black screen: no music; the slideshow again: music; another mode: its player quits
  await e.H.tvShow({ what: 'blank' }); assert.equal(e.music.running(), false);
  await e.H.tvShow({ what: 'auto' }); assert.equal(e.music.running(), true);
  await e.H.tvSet({ mode: 'pictures' }); assert.equal(e.music.running(), false);
  await e.H.tvSet({ mode: 'slideshow' }); assert.equal(e.music.running(), true);
  // hide a picture: out of the list, the music plays on; "Show now" one picture: no music; the slideshow again: music
  assert.equal((await e.H.tvSlideHide({ name: '1.png' })).ok, true);
  assert.deepEqual(listed().sort(), ['10.jpg', '2.jpg']);
  assert.equal(e.music.running(), true);
  assert.equal((await e.H.tvShow({ what: 'slide', name: '1.png' })).ok, true);
  assert.deepEqual([e.shown(), e.music.running()], ['1.png', false]);
  await e.H.tvShow({ what: 'auto' }); assert.equal(e.music.running(), true);
  assert.equal((await e.H.tvSlideHide({ name: '1.png', hidden: false })).ok, true);
  assert.deepEqual(listed().sort(), ['1.png', '10.jpg', '2.jpg']);
  // a preview for the page; deleting a picture and the music
  assert.equal((await request(port, 'GET', `/api/tvimg?k=${key}&slide=1&name=1.png`)).status, 200);
  assert.equal((await e.H.tvSlideDelete({ name: '2.jpg' })).ok, true);
  assert.deepEqual(listed().sort(), ['1.png', '10.jpg']);
  assert.equal((await e.H.tvMusicDelete({ name: 'Om Shanti.mp3' })).ok, true);
  assert.deepEqual([(await e.H.tv()).slideMusic, e.music.running()], ['', false]);
  await e.app.stop();
});

test('slideshow after power-on: no start screen — the slideshow at once', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'videos', 'TV', 'Slideshow'), { recursive: true });
  fs.writeFileSync(path.join(root, 'videos', 'TV', 'Slideshow', '1.jpg'), JPG);
  const fakeMake = async (o) => { fs.mkdirSync(o.dir, { recursive: true }); const f = path.join(o.dir, `${o.name}.jpg`); fs.writeFileSync(f, JPG); return { file: f, made: true }; };
  const synced = [];
  const e = await setup({ app: { root, tvUptime: () => 40, tvMakeStart: fakeMake, tvSyncTime: async () => { synced.push(1); return { ok: true, msg: 'set' }; },
    config: { tv: { enabled: true, mode: 'slideshow', startOn: true } }, listen: true } });
  for (let i = 0; i < 40 && e.T.brief().what !== 'slides'; i++) await wait(25);
  await e.T.applying;
  assert.equal(e.T.brief().what, 'slides');
  assert.equal(e.screen.shown, e.T.slideList);
  assert.equal(e.T.starting(), false, 'no start screen');
  assert.equal(synced.length, 1, 'internet time asked for at once all the same (seen: 22 minutes without it on a Pi 4)');
  await e.app.stop();
});

test('the player lets the TV go of a sound card before a song opens it', async () => {
  const e = await setup();
  const asked = [];
  e.app.player.beforeSound = async (id, which) => { asked.push([id, which]); };
  e.app.player.addToQueue([{ path: path.join(tmpDir(), 'a.mp3'), name: 'a' }]);
  await e.app.player.playIndex(0);
  assert.equal(asked.length, 1);
  assert.equal(asked[0][1], 'out');
  assert.ok(e.app.player.cardsInUse().some(u => u.what === 'music'), 'the music holds its card while a song is loaded');
});

// ---- the TV Scheduler: the TV's own times; between them the tab chosen ----
const MP4V = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(40, 3)]);
async function schedSetup(at) {
  const e = await setup({ at });
  e.put('27-11-2026.jpg'); e.put('28-11-2026.jpg'); e.put('image.jpg'); e.put('holiday.jpg');
  for (const [dir, n, b] of [[e.T.slideFolder, '1.jpg', JPG], [e.T.slideFolder, '2.jpg', JPG], [e.T.videoFolder, '27.mp4', MP4V], [e.T.videoFolder, 'intro.mp4', MP4V]]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, n), b);
  }
  await e.H.tvSet({ enabled: true, mode: 'slideshow' });
  e.at = async (d) => { e.now.set(d); await e.T.apply(); };
  return e;
}
const day = (d, h, m = 0, s = 0) => new Date(2026, 10, d, h, m, s);     // November 2026 (the 27th is a Friday)

test('TV Scheduler: its times show by themselves, then the tab chosen again; overnight; overlaps refused', async () => {
  const e = await schedSetup(day(27, 6, 59));
  assert.equal(e.screen.shown, e.T.slideList, 'the tab chosen: the slideshow');
  const s1 = await e.H.tvSchedSave({ from: '07:00', until: '08:00', show: 'pictures', repeat: 'daily' });
  assert.equal(s1.ok, true, s1.error); assert.match(s1.msg, /07:00–08:00 Pictures \(by the date\), every day/);
  assert.equal((await e.H.tvSchedSave({ name: 'Evening', from: '19:00', until: '20:00', show: 'videos' })).ok, true);
  assert.equal((await e.H.tvSchedSave({ from: '22:00', until: '05:00', show: 'black' })).ok, true, 'the end on the next day');
  // never two at once — also with the part after midnight
  assert.match((await e.H.tvSchedSave({ from: '07:30', until: '09:00', show: 'default' })).error, /same time as “Pictures \(by the date\)” \(07:00–08:00, every day\)/);
  assert.match((await e.H.tvSchedSave({ from: '04:00', until: '06:00', show: 'default' })).error, /same time as “Black screen” \(22:00–05:00/);
  assert.match((await e.H.tvSchedSave({ from: '09:00', until: '09:00', show: 'default' })).error, /same as the start/);
  assert.match((await e.H.tvSchedSave({ from: '09:00', until: '10:00', show: 'nothing' })).error, /what the TV shows/);
  assert.equal(e.T.brief().next, '07:00');
  // 07:00 the picture of the day; 08:00 the slideshow again
  await e.at(day(27, 7, 0));
  assert.equal(e.shown(), '27-11-2026.jpg');
  assert.deepEqual([e.T.brief().mode, e.T.brief().base, e.T.brief().sched.until, e.T.brief().choiceUntil], ['pictures', 'slideshow', '08:00', '08:00']);
  await e.at(day(27, 8, 0));
  assert.equal(e.screen.shown, e.T.slideList);
  assert.equal(e.T.brief().sched, undefined);
  // 19:30 the video of the day (in a loop) — its name in the brief: Evening
  await e.at(day(27, 19, 30));
  assert.deepEqual([e.shown(), e.screen.loop, e.T.brief().sched.name], ['27.mp4', true, 'Evening']);
  // 23:00 black, still at 04:59 the next morning, the slideshow at 05:00
  await e.at(day(27, 23, 0));
  assert.deepEqual([e.screen.shown, e.T.brief().what], [null, 'blank']);
  await e.at(day(28, 4, 59));
  assert.equal(e.T.brief().what, 'blank');
  await e.at(day(28, 5, 0));
  assert.equal(e.screen.shown, e.T.slideList);
  // the window: every time, the one on now, the next start
  await e.at(day(28, 7, 15));
  const l = await e.H.tvSchedules();
  assert.deepEqual(l.items.map(i => [i.from, i.label, i.now]), [['07:00', 'Pictures (by the date)', true], ['19:00', 'Videos (by the date)', false], ['22:00', 'Black screen', false]]);
  assert.deepEqual([l.current.until, l.normal, l.items[1].next.time, l.items[1].next.today], ['08:00', 'slideshow', '19:00', true]);
  assert.equal(e.shown(), '28-11-2026.jpg');
  // one time off; the whole TV Scheduler off: the tab chosen
  const id = l.items[0].id;
  assert.equal((await e.H.tvSchedEnable({ id, enabled: false })).ok, true);
  assert.equal(e.screen.shown, e.T.slideList);
  assert.equal((await e.H.tvSchedEnable({ id, enabled: true })).ok, true);
  assert.equal(e.shown(), '28-11-2026.jpg');
  assert.equal((await e.H.tvSchedOn({ on: false })).ok, true);
  assert.equal(e.screen.shown, e.T.slideList);
  await e.H.tvSchedOn({ on: true });
  assert.equal((await e.H.tvSchedDelete({ id })).ok, true);
  assert.equal(e.screen.shown, e.T.slideList);
  assert.equal((await e.H.tvSchedules()).items.length, 2);
});

test('TV Scheduler: a choice by hand lasts until the next scheduled change', async () => {
  const e = await schedSetup(day(27, 6, 0));
  await e.H.tvSchedSave({ from: '07:00', until: '08:00', show: 'pictures' });
  // before a time: the default picture until 07:00 (not midnight); then the scheduled time shows
  assert.match((await e.H.tvShow({ what: 'default' })).msg, /default picture until 07:00/);
  assert.equal(e.T.brief().holdUntil, '07:00');
  await e.at(day(27, 7, 0));
  assert.equal(e.shown(), '27-11-2026.jpg');
  // during it: black until 08:00, then the slideshow (the tab chosen)
  assert.match((await e.H.tvShow({ what: 'blank' })).msg, /black screen until 08:00/);
  assert.equal(e.T.brief().what, 'blank');
  await e.at(day(27, 8, 0));
  assert.equal(e.screen.shown, e.T.slideList);
  // the next day during it: the tab already chosen, by hand — it shows instead until 08:00 ("set aside")
  await e.at(day(28, 7, 10));
  assert.equal(e.shown(), '28-11-2026.jpg');
  const r = await e.H.tvSet({ mode: 'slideshow' });
  assert.match(r.msg, /the slideshow now — the TV Scheduler’s Pictures \(by the date\) is set aside until 08:00/);
  assert.deepEqual([e.screen.shown, e.T.brief().skipped.until, e.T.brief().sched], [e.T.slideList, '08:00', undefined]);
  // back to it; set aside again ("Show … now"); at 08:00 over — and the day after it shows again
  assert.equal((await e.H.tvShow({ what: 'sched' })).ok, true);
  assert.equal(e.shown(), '28-11-2026.jpg');
  assert.match((await e.H.tvShow({ what: 'skip' })).msg, /until 08:00/);
  assert.equal(e.screen.shown, e.T.slideList);
  assert.equal((await e.H.tvShow({ what: 'skip' })).ok, false, 'nothing on now to set aside');
  await e.at(day(28, 8, 0));
  assert.equal(e.app.cfg.get('tvSchedSkip'), null);
  await e.at(day(29, 7, 0));
  assert.equal(e.shown(), 'image.jpg', 'no picture for the 29th: the default picture');
  // another tab during it: that tab is the normal one from now on
  await e.H.tvSet({ mode: 'videos' });
  assert.deepEqual([e.T.brief().base, e.T.brief().mode], ['videos', 'videos']);
  await e.at(day(29, 8, 0));
  assert.equal(e.T.brief().mode, 'videos');
});

test('TV Scheduler: one chosen picture or video, a YouTube link, a date, selected days; the files it uses stay', async () => {
  const e = await schedSetup(day(27, 9, 0));
  assert.match((await e.H.tvSchedSave({ from: '10:00', until: '11:00', show: 'picture', file: 'nothere.jpg' })).error, /Choose the picture/);
  assert.equal((await e.H.tvSchedSave({ from: '10:00', until: '11:00', show: 'picture', file: 'holiday.jpg', repeat: 'date', date: '2026-11-27' })).ok, true);
  assert.equal((await e.H.tvSchedSave({ from: '12:00', until: '12:30', show: 'video', file: 'intro.mp4', repeat: 'days', days: [5] })).ok, true);
  assert.match((await e.H.tvSchedSave({ from: '13:00', until: '14:00', show: 'youtube', link: 'not a link' })).error, /YouTube link/);
  assert.equal((await e.H.tvSchedSave({ from: '13:00', until: '14:00', show: 'youtube', link: 'https://youtu.be/abcdefghijk' })).ok, true);
  assert.match((await e.H.tvSchedSave({ from: '15:00', until: '16:00', show: 'black', repeat: 'days', days: [] })).error, /at least one day/);
  await e.at(day(27, 10, 30));
  assert.deepEqual([e.shown(), e.T.brief().what, e.T.brief().held], ['holiday.jpg', 'image', false]);
  await e.at(day(27, 12, 10));
  assert.deepEqual([e.shown(), e.screen.loop], ['intro.mp4', true]);
  await e.at(day(27, 13, 30));
  assert.equal(e.screen.shown, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(e.T.brief().mode, 'youtube');
  // its title, once the TV has played it, goes with the TV time
  assert.equal(e.T.schedItems().find(i => i.show === 'youtube').title, 'A YouTube video');
  // one of the slideshow's pictures (not the TV's pictures)
  assert.match((await e.H.tvSchedSave({ from: '16:00', until: '17:00', show: 'picture', src: 'slide', file: 'holiday.jpg' })).error, /Choose the picture/);
  const sl = await e.H.tvSchedSave({ from: '16:00', until: '17:00', show: 'picture', src: 'slide', file: '2.jpg', repeat: 'date', date: '2026-11-27' });
  assert.equal(sl.ok, true, sl.error); assert.match(sl.msg, /The slideshow picture “2\.jpg”/);
  await e.at(day(27, 16, 30));
  assert.deepEqual([e.screen.shown, e.T.brief().slide, e.T.brief().what], [path.join(e.T.slideFolder, '2.jpg'), true, 'image']);
  // the date is over; Friday only
  await e.at(day(28, 10, 30));
  assert.equal(e.screen.shown, e.T.slideList);
  await e.at(day(28, 12, 10));
  assert.equal(e.screen.shown, e.T.slideList, 'not on a Saturday');
  assert.equal((await e.H.tvSchedules()).items.find(i => i.show === 'picture' && !i.src).over, true);
  // "remove pictures of past days" never removes one a TV time shows
  fs.renameSync(path.join(e.T.folder, 'holiday.jpg'), path.join(e.T.folder, '01-11-2026.jpg'));
  e.app.cfg.set({ tvSchedules: e.T.schedItems().map(i => (i.show === 'picture' && !i.src ? { ...i, file: '01-11-2026.jpg' } : i)) });
  await e.H.tvSet({ keepDays: 7 });
  assert.ok(fs.existsSync(path.join(e.T.folder, '01-11-2026.jpg')), 'kept: a TV time shows it');
});

test('TV Scheduler: Skip leaves out only the coming showing (the card); Undo skip; the time stays on', async () => {
  const e = await schedSetup(day(27, 6, 0));
  await e.H.tvSchedSave({ from: '07:00', until: '08:00', show: 'pictures' });
  const id = e.T.schedItems()[0].id;
  const r = await e.H.tvSchedSkip({ id });
  assert.equal(r.ok, true, r.error); assert.match(r.msg, /today 07:00 is skipped/);
  let it = (await e.H.tvSchedules()).items[0];
  assert.deepEqual([it.skip.time, it.skip.today, it.next.date, it.next.time, it.enabled], ['07:00', true, '2026-11-28', '07:00', true]);
  assert.equal(e.T.brief().next, undefined, 'no change at 07:00 today');
  // 07:00 today: still the slideshow (no hand choice ends early either)
  await e.at(day(27, 7, 30));
  assert.equal(e.screen.shown, e.T.slideList);
  // undo, then skip again: the 28th shows as usual after the skipped 27th
  assert.match((await e.H.tvSchedSkip({ id, on: false })).msg, /skip is undone/);
  assert.equal(e.shown(), '27-11-2026.jpg', 'on now again');
  await e.at(day(27, 9, 0));
  await e.H.tvSchedSkip({ id });
  it = (await e.H.tvSchedules()).items[0];
  assert.deepEqual([it.skip.date, it.next.date], ['2026-11-28', '2026-11-29']);
  await e.at(day(28, 7, 10));
  assert.equal(e.screen.shown, e.T.slideList, 'the 28th skipped');
  await e.at(day(29, 7, 10));
  assert.equal(e.shown(), 'image.jpg', 'the 29th shows (no picture for the day: the default)');
  assert.equal((await e.H.tvSchedules()).items[0].skip, null, 'the skip is over');
  // a time that is off, or unknown: refused
  await e.H.tvSchedEnable({ id, enabled: false });
  assert.equal((await e.H.tvSchedSkip({ id })).ok, false);
  assert.equal((await e.H.tvSchedSkip({ id: 'nope' })).ok, false);
});
