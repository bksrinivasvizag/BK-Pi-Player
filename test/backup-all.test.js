// The settings backup holds every setting of this Pi (server/audio/backup.js): the audio player's and the video player's,
// what this Pi does, the other small settings files of the data folder — on the NAS and in the file saved to a computer —
// and a restore puts all of it back. A backup made by an older version (the audio player's settings only) still restores
// as before. Neither PIN travels in the downloaded file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, settle, wait, tmpDir } = require('./audio-helpers');
const { hostName, SETTINGS_FILES } = require('../server/audio/backup');
const { AudioConfig } = require('../server/audio-cfg');

async function setup(opts = {}) {
  const root = tmpDir();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(path.join(nas, 'music'), { recursive: true });
  let exited = 0;
  const env = await makeApp({
    root, listen: !!opts.listen, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') }, system: { exit: () => { exited++; } },
    config: { nas: [{ id: 'nabcd', name: 'music', type: 'smb', host: 'nas', share: 'music', path: path.join(nas, 'music') }] },
  });
  const M = env.app.merged;
  Object.assign(env, { B: env.app.backup, M, main: M.cfg, nas, exited: () => exited, file: path.join(root, 'data', 'config.json'),
    onDisk: () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'config.json'), 'utf8')) });
  return env;
}
// the video player's side of the settings file, as its own code keeps it
const VIDEO = {
  vplaylists: [{ name: 'Films', items: [{ path: '/srv/pi-video/Film.mp4', name: 'Film' }] }],
  vschedules: [{ id: 'v1', name: 'Evening film', songs: [{ path: '/srv/pi-video/Film.mp4' }], times: ['19:00'], repeat: 'daily', enabled: true }],
  vschedOn: true, vh: [{ path: '/srv/pi-video/Film.mp4', at: 1 }], vplaces: { '/srv/pi-video/Film.mp4': 61 },
  library: [{ path: '/srv/pi-video', enabled: true }, { path: '/mnt/bk-nas/films', enabled: false }],
  displayModes: { 'video+display': ['pictures', 'slideshow'] }, updateAuto: true, pdAuto: true, profile: 'audio+video',
  ytDlQuality: '720', ytFolder: '/srv/pi-video/YouTube', videoFolder: '/srv/pi-video',
};

test('a backup holds every setting: the audio player’s as before, and the rest of the settings file; the hotspot’s password is not in it', async () => {
  const env = await setup();
  env.main.set({ ...VIDEO, hotspot: { ssid: 'BK hall', pass: 'wifi-secret-99', start: 'off', adapter: '' }, tvSchedules: [{ id: 't1', name: 'Morning picture' }], playerName: 'Hall' });
  await env.H.scheduleSave({ item: { name: 'Morning', songs: [{ path: '/a.mp3' }], times: ['07:00'] } });
  assert.equal((await env.H.backup()).holds, 'all');
  const r = await env.H.backupNow();
  assert.equal(r.ok, true, r.error);
  const text = fs.readFileSync(r.file, 'utf8'), data = JSON.parse(text);
  assert.equal(data.app, 'BK Audio Player for Raspberry Pi');
  assert.equal(data.format, 2);
  // the audio player's settings and the shared ones: where they were
  assert.equal(data.config.schedules[0].name, 'Morning');
  assert.deepEqual([data.config.playerName, data.config.tvSchedules[0].name, data.config.nas[0].id], ['Hall', 'Morning picture', 'nabcd']);
  // every other key of the settings file
  for (const [k, v] of Object.entries(VIDEO)) assert.deepEqual(data.main[k], v, k);
  assert.equal(data.main.profile, 'audio+video', 'what this Pi does');
  assert.deepEqual(Object.keys(data.main).filter(k => k.startsWith('audio.') || data.config[k] !== undefined), [], 'no key twice');
  const now = env.B.snapshot();                 // (taken now: the backup above wrote "the last backup" after its file)
  const all = new Set([...Object.keys(now.config).map(k => new AudioConfig(env.main).key(k)), ...Object.keys(now.main)]);
  assert.deepEqual(Object.keys(env.main.data).filter(k => !all.has(k)), [], 'every key of config.json is in the backup');
  assert.deepEqual(data.main.hotspot, { ssid: 'BK hall', start: 'off', adapter: '' });
  assert.ok(!text.includes('wifi-secret-99'));
  assert.equal(env.main.get('hotspot').pass, 'wifi-secret-99', 'the Pi itself keeps it');
  await env.app.stop();
});

test('a restore puts all of it back; this Pi’s NAS, backup settings, hotspot and waiting downloads stay; the player restarts', async () => {
  const env = await setup();
  env.main.set({ ...VIDEO, hotspot: { ssid: 'Old', pass: 'old-pass', start: 'off', adapter: '' }, ytJobs: [{ id: 'old-job' }], updateAutoLast: { at: 1, ok: true } });
  await env.H.scheduleSave({ item: { name: 'Morning', songs: [{ path: '/a.mp3' }], times: ['07:00'] } });
  env.app.cfg.set({ remote: { ...env.app.cfg.get('remote'), key: 'oldkey12' } });
  const made = await env.H.backupNow();
  // later: everything changed
  env.main.set({ vplaylists: [], vschedules: [], vschedOn: false, vh: [], vplaces: {}, library: [{ path: '/elsewhere', enabled: true }], displayModes: {}, updateAuto: false, pdAuto: false,
    profile: 'video', ytDlQuality: '1080', ytFolder: '/x', videoFolder: '/y', somethingNew: 1,
    hotspot: { ssid: 'This Pi', pass: 'this-pass', start: 'on', adapter: 'AA' }, ytJobs: [{ id: 'job-now' }], ytPending: [{ file: '/p' }], ytNasTodo: [{ file: '/n' }], updateAutoLast: { at: 2, ok: false } });
  await env.H.scheduleSave({ item: { name: 'Evening', songs: [{ path: '/a.mp3' }], times: ['19:00'] } });
  env.app.cfg.set({ remote: { ...env.app.cfg.get('remote'), key: 'newkey34' } });
  await env.H.backupSet({ keep: 9 });
  const r = await env.H.backupRestore({ file: made.file });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.all, r.modeKept, r.key], [true, false, 'oldkey12']);
  assert.equal(r.msg, 'Backup restored — the player restarts with it; this page reconnects by itself');
  await wait(500); await settle();
  assert.equal(env.exited(), 1, 'the player restarted');
  const d = env.onDisk();
  for (const [k, v] of Object.entries(VIDEO)) assert.deepEqual(d[k], v, k);
  assert.equal(d.somethingNew, undefined, 'a setting the backup does not have is gone, as with the audio player’s');
  assert.deepEqual(d['audio.schedules'].map(s => s.name), ['Morning']);
  assert.equal(d.remote.key, 'oldkey12');
  // what stays as it is on this Pi
  assert.equal(d.nas[0].id, 'nabcd');
  assert.equal(d['audio.backup'].keep, 9);
  assert.deepEqual(d.hotspot, { ssid: 'This Pi', pass: 'this-pass', start: 'on', adapter: 'AA' });
  assert.deepEqual([d.ytJobs, d.ytPending, d.ytNasTodo, d.updateAutoLast], [[{ id: 'job-now' }], [{ file: '/p' }], [{ file: '/n' }], { at: 2, ok: false }]);
  // nothing is saved over it afterwards
  env.main.set({ vplaylists: [] }); env.main.saveNow();
  assert.equal(env.onDisk().vplaylists.length, 1);
  await env.app.stop();
});

test('a backup made by an older version (the audio player’s settings only) restores as before: the video player’s settings stay', async () => {
  const env = await setup();
  env.main.set({ ...VIDEO });
  const old = env.B.snapshot();
  delete old.main; delete old.files; delete old.format;                    // the file as version 1.4 wrote it
  old.config.schedules = [{ id: 's1', name: 'From the old backup', songs: [{ path: '/a.mp3' }], times: ['06:00'], repeat: 'daily', enabled: true }];
  env.main.set({ vplaylists: [{ name: 'Made since', items: [] }] });
  const r = await env.H.backupImport({ data: old });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.all, false);
  assert.equal(r.msg, 'Backup restored (the audio player’s settings — this backup was made by an older version, the video player’s settings stay as they are) — the player restarts with it; this page reconnects by itself');
  await wait(500); await settle();
  const d = env.onDisk();
  assert.equal(d['audio.schedules'][0].name, 'From the old backup');
  assert.deepEqual(d.vplaylists, [{ name: 'Made since', items: [] }], 'the video player’s playlists are this Pi’s own');
  assert.deepEqual(d.vschedules, VIDEO.vschedules);
  assert.equal(d.profile, 'audio+video');
  await env.app.stop();
});

test('the two PINs: not in the file saved to a computer, kept in the NAS copy; a restore without them keeps this Pi’s own', async () => {
  const env = await setup({ listen: true });
  assert.equal(env.H.lockSet({ newPin: '4321' }).ok, true);
  assert.equal(env.M.handlers.modeLockSet({ pin: '2468' }).ok, true);
  env.main.set({ profile: 'audio+video' });
  const op = env.app.cfg.get('operatorLock'), mode = env.main.get('modeLock');
  assert.ok(op.hash && mode.hash && mode.salt);
  const res = await fetch(`http://127.0.0.1:${env.app.port}/api/backup.json?k=${env.app.cfg.get('remote').key}`);
  const text = await res.text(), file = JSON.parse(text);
  assert.equal(file.config.operatorLock, undefined);
  assert.equal(file.main.modeLock, undefined);
  for (const secret of [op.hash, op.salt, mode.hash, mode.salt]) assert.ok(!text.includes(secret));
  assert.ok(file.main.profile && file.config.remote, 'the rest is there');
  // the copy on the NAS is whole
  const made = await env.H.backupNow();
  const onNas = JSON.parse(fs.readFileSync(made.file, 'utf8'));
  assert.deepEqual([onNas.config.operatorLock, onNas.main.modeLock], [op, mode]);
  // the downloaded file put back: both PINs of this Pi stay
  let r = await env.B.restore(file);
  assert.deepEqual([r.next.operatorLock, r.main.modeLock], [op, mode]);
  // …and so they do with a backup made while nothing was locked
  r = await env.B.restore({ ...onNas, config: { ...onNas.config, operatorLock: { on: false } }, main: { ...onNas.main, modeLock: null } });
  assert.deepEqual([r.next.operatorLock, r.main.modeLock], [op, mode]);
  await env.app.stop();
});

test('“What this Pi does” locked with a PIN on this Pi: a restore leaves it as it is; not locked here: the backup’s comes back, with its PIN', async () => {
  const env = await setup();
  env.main.set({ displayModes: { 'video+display': ['pictures'] }, profile: 'audio+video' });
  const mine = 'audio+video';
  const other = { ...env.B.snapshot() };
  other.main = { ...other.main, profile: 'video', displayModes: { 'video+display': ['slideshow'] }, modeLock: { salt: 'aa', hash: 'bb', at: 5 }, vschedOn: true,
    profileTimes: [{ id: 'theirs', from: '16:30', until: '21:30', profile: 'video', show: '', repeat: 'daily', enabled: true }], profileDefault: { profile: 'audio', show: '' }, profileTimeNow: { id: 'theirs' } };
  // not locked here: all of it comes back
  let r = await env.B.restore(other);
  assert.deepEqual([r.main.profile, r.main.displayModes, r.main.modeLock, r.modeKept], ['video', { 'video+display': ['slideshow'] }, { salt: 'aa', hash: 'bb', at: 5 }, false]);
  // the timed changes and their default too — not which of them is on now (that is this Pi's own)
  assert.deepEqual([r.main.profileTimes[0].id, r.main.profileDefault.profile, r.main.profileTimeNow], ['theirs', 'audio', undefined]);
  env.main.set({ profileTimes: [], profileTimeNow: null });
  // locked here: the profile, its modes, its timed changes and the PIN stay; the rest is put back
  assert.equal(env.M.handlers.modeLockSet({ pin: '2468' }).ok, true);
  const lock = env.main.get('modeLock');
  r = await env.B.restore(other);
  assert.deepEqual([r.main.profile, r.main.displayModes, r.main.modeLock, r.modeKept], [mine, { 'video+display': ['pictures'] }, lock, true]);
  assert.deepEqual([r.main.profileTimes, r.main.profileDefault], [[], undefined]);
  assert.equal(r.main.vschedOn, true);
  const said = await env.H.backupImport({ data: other });
  assert.equal(said.modeKept, true);
  assert.match(said.msg, /^Backup restored \(“What this Pi does” is locked with a PIN: it stays as it is\) — the player restarts/);
  await wait(500); await settle();
  assert.equal(env.onDisk().profile, mine);
  await env.app.stop();
});

test('the other small settings files of the data folder go into the backup and come back; nothing else is ever written from a backup', async () => {
  const env = await setup();
  assert.deepEqual(SETTINGS_FILES, ['audio/print-logo']);
  const data = path.join(env.root, 'data'), logo = path.join(data, 'audio', 'print-logo');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pretend picture')]);
  assert.deepEqual(env.B.snapshot().files, {}, 'none yet');
  fs.writeFileSync(logo, png);
  const made = await env.H.backupNow();
  const snap = JSON.parse(fs.readFileSync(made.file, 'utf8'));
  assert.deepEqual(Object.keys(snap.files), ['audio/print-logo']);
  assert.deepEqual(Buffer.from(snap.files['audio/print-logo'], 'base64'), png);
  fs.unlinkSync(logo);
  // a file that names other places: only the known name is written
  snap.files['../outside.txt'] = Buffer.from('x').toString('base64');
  snap.files['config.json'] = Buffer.from('{}').toString('base64');
  snap.files['audio/playlists/../../evil'] = Buffer.from('x').toString('base64');
  env.main.saveNow();
  const before = fs.readFileSync(env.file, 'utf8');
  const r = await env.B.restore(snap);
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readFileSync(logo), png);
  assert.ok(!fs.existsSync(path.join(env.root, 'outside.txt')) && !fs.existsSync(path.join(data, 'evil')));
  assert.equal(fs.readFileSync(env.file, 'utf8'), before);
  // a backup without the file: this Pi's own stays
  delete snap.files['audio/print-logo'];
  await env.B.restore(snap);
  assert.deepEqual(fs.readFileSync(logo), png);
  await env.app.stop();
});

test('a backup’s “main” part cannot bring in the audio player’s or the shared settings (they come in “config” only)', async () => {
  const env = await setup();
  const snap = env.B.snapshot();
  snap.main = { ...snap.main, 'audio.operatorLock': { on: false }, 'audio.schedules': [{ id: 'x' }], nas: [{ id: 'evil', path: '/' }], remote: { key: 'stolen00', port: 1 }, tv: { enabled: false } };
  const r = await env.B.restore(snap);
  assert.deepEqual(Object.keys(r.main).filter(k => k.startsWith('audio.') || ['nas', 'remote', 'tv'].includes(k)), []);
  assert.equal(r.next.nas[0].id, 'nabcd');
  assert.equal(r.key, env.app.cfg.get('remote').key);
  // the audio view put back with a rest: the keys land where they belong
  const real = { data: { 'audio.a': 1, remote: { key: 'k' }, vq: 1, profile: 'audio' }, replaceAndFreeze(d) { this.written = d; } };
  const view = new AudioConfig(real);
  assert.deepEqual(view.rest, { vq: 1, profile: 'audio' });
  view.replaceAndFreeze({ a: 2, remote: { key: 'k2' } }, { vq: 2, 'audio.a': 9, remote: { key: 'no' } });
  assert.deepEqual(real.written, { vq: 2, 'audio.a': 2, remote: { key: 'k2' } });
  view.replaceAndFreeze({ a: 3 });                                          // (without a rest: the other keys stay, as before)
  assert.deepEqual(real.written, { vq: 1, profile: 'audio', 'audio.a': 3 });
  await env.app.stop();
});

// The desktop player's bug fixes of 23 December, checked here (its BUG-REPORT.md, 31 and 32): neither fault is on the Pi
test('a backup that can’t be written leaves the good one of the same name in place; the folders’ “already played” rounds come back with a backup as they were', async () => {
  const env = await setup();
  env.B.now = () => new Date(2026, 11, 10, 7, 0, 0);
  const rounds = { '/home/pi/Music/Bhajans|top': { played: ['a.mp3', 'b.mp3'], last: ['b.mp3'], seen: ['a.mp3', 'b.mp3', 'c.mp3'], round: 3, len: {}, at: 1 },
    '/media/pi/STICK/Kirtan|sub': { played: ['x/1.mp3'], last: [], seen: ['x/1.mp3'], round: 1, len: {}, at: 2 } };
  env.app.cfg.set({ folderRot: rounds, playerName: 'Hall' });
  const made = await env.H.backupNow();
  assert.equal(made.ok, true, made.error);
  assert.equal(path.basename(made.file), 'bk-backup-2026-12-10_0700.json');
  const good = fs.readFileSync(made.file, 'utf8');
  // 31 — the next backup of the same minute can't be written (its unfinished file can't be made): the good one stays
  fs.mkdirSync(made.file + '.part');
  env.app.cfg.set({ playerName: 'Changed' });
  const bad = await env.H.backupNow();
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^The backup failed: /);
  assert.equal(fs.readFileSync(made.file, 'utf8'), good, 'the earlier backup is whole and untouched');
  assert.equal(JSON.parse(good).config.playerName, 'Hall');
  fs.rmdirSync(made.file + '.part');
  // …and one that works takes its place in one step (never a moment without a backup of that name)
  const again = await env.H.backupNow();
  assert.equal(again.ok, true, again.error);
  assert.deepEqual([again.file, JSON.parse(fs.readFileSync(made.file, 'utf8')).config.playerName, fs.existsSync(made.file + '.part')], [made.file, 'Changed', false]);
  // 32 — the rounds of the folders (which songs have played) are kept by the folder's place; a restore changes no place
  // on the Pi, so they come back under the same keys
  env.app.cfg.set({ folderRot: {} });
  const r = await env.B.restore(JSON.parse(good));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.next.folderRot, rounds);
  await env.app.stop();
});
