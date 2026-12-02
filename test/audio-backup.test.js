// Settings › Backup: the player's settings (and the Scheduled songs) on the NAS, every day / after a change,
// restore; and the full SD card image (made by the root helper).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeSongs, settle, wait, tmpDir } = require('./audio-helpers');
const { hostName } = require('../server/audio/backup');

async function setup(opts = {}) {
  const root = tmpDir();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(path.join(nas, 'music'), { recursive: true });
  const helper = [];
  let exited = 0;
  const env = await makeApp({
    root, storage: { nasRoot: nas, mediaRoot: path.join(root, 'media') },
    system: { run: async (args) => { helper.push(args); return opts.helperFails ? { code: 1, err: 'bk-helper: An image is already being made' } : { code: 0, err: '' }; }, exit: () => { exited++; } },
    config: { nas: [{ id: 'nabcd', name: 'music', type: 'smb', host: 'nas', share: 'music', path: path.join(nas, 'music') }] },
  });
  const B = env.app.backup;
  B.statusFile = path.join(root, 'image-status.json');
  Object.assign(env, { B, nas, helper, exited: () => exited, hostDir: path.join(nas, 'music', 'BK-Audio-Player-Backup', hostName()) });
  return env;
}

test('back up now: the settings as one file on the NAS, the Scheduled songs copied; the newest N kept', async () => {
  const env = await setup();
  const info = await env.H.backup();
  assert.equal(info.hostDir, env.hostDir);
  assert.equal(info.daily, true); assert.equal(info.time, '03:00');
  const sched = makeSongs(path.join(env.app.musicDir, 'Scheduled'), ['Murli__60s.mp3'])[0];
  await env.H.scheduleSave({ item: { name: 'Morning', songs: [{ path: sched }], times: ['07:00'] } });
  await env.H.playlistAdd({ name: 'Bhajans', paths: [sched] });
  const r = await env.H.backupNow();
  assert.equal(r.ok, true, r.error);
  assert.match(r.msg, /Backed up to the NAS .*1 new scheduled song/);
  const data = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  assert.equal(data.app, 'BK Audio Player for Raspberry Pi');
  assert.equal(data.config.schedules[0].name, 'Morning');
  assert.ok(Object.keys(data.playlists).length === 1, 'the playlist is in it');
  assert.ok(fs.existsSync(path.join(env.hostDir, 'Scheduled', 'Murli__60s.mp3')));
  assert.equal((await env.H.backup()).last.ok, true);
  // the newest N stay
  await env.H.backupSet({ keep: 2 });
  // (a date far ahead: the backup above was made with the real clock, and must be the oldest)
  for (let i = 0; i < 3; i++) { env.B.now = () => new Date(2099, 10, 27, 10, i); await env.B.backupNow(); }
  assert.deepEqual(fs.readdirSync(path.join(env.hostDir, 'settings')).sort(), ['bk-backup-2099-11-27_1001.json', 'bk-backup-2099-11-27_1002.json']);
  assert.equal((await env.H.backup()).backups.length, 2);
  await env.app.stop();
});

test('NAS off: the backup fails plainly and is tried again half an hour later; every day at its time', async () => {
  const env = await setup();
  let up = false; env.app.storage.mountedFor = async () => up;
  const r = await env.H.backupNow();
  assert.match(r.error, /NAS is not reachable/);
  assert.equal(env.app.cfg.get('backupLast').ok, false);
  let runs = 0; const real = env.B.backupNow.bind(env.B); env.B.backupNow = async (why) => { runs++; return real(why); };
  await env.B.tick(); assert.equal(runs, 0, 'not again at once');
  up = true; env.B.retryAt = 0;
  await env.B.tick(); assert.equal(runs, 1, 'tried again'); assert.equal(env.app.cfg.get('backupLast').ok, true);
  await env.B.tick(); assert.equal(runs, 1, 'done for today');
  // the next day after 03:00
  const t = Date.now(); env.B.now = () => new Date(t + 24 * 3600000);
  env.app.cfg.set({ backupLast: { ...env.app.cfg.get('backupLast'), at: t - 24 * 3600000 } });
  await env.B.tick(); assert.equal(runs, 2);
  await env.H.backupSet({ daily: false });
  env.app.cfg.set({ backupLast: null }); await env.B.tick(); assert.equal(runs, 2, 'every day: off');
  assert.equal((await env.H.backupSet({ time: '25:00' })).ok, false);
  await env.app.stop();
});

test('a schedule changed: a backup follows a few minutes later', async () => {
  const env = await setup();
  assert.equal(env.B.changeTimer, null);
  await env.H.scheduleSave({ item: { name: 'X', songs: [{ path: '/x.mp3' }], times: ['08:00'] } });
  assert.ok(env.B.changeTimer, 'a backup is on its way');
  await env.H.backupSet({ afterChange: false }); clearTimeout(env.B.changeTimer); env.B.changeTimer = null;
  await env.H.scheduleSave({ item: { name: 'Y', songs: [{ path: '/y.mp3' }], times: ['09:00'] } });
  assert.equal(env.B.changeTimer, null, 'switched off');
  await env.app.stop();
});

test('restore from the NAS: the backup\'s settings come back, this Pi\'s NAS stays, missing Scheduled songs return; the player restarts', async () => {
  const env = await setup();
  const sched = makeSongs(path.join(env.app.musicDir, 'Scheduled'), ['Murli__60s.mp3'])[0];
  await env.H.scheduleSave({ item: { name: 'Morning', songs: [{ path: sched }], times: ['07:00'] } });
  env.app.cfg.set({ remote: { ...env.app.cfg.get('remote'), key: 'oldkey12' } });
  const made = await env.H.backupNow();
  // later: things changed, the song was lost
  await env.H.scheduleSave({ item: { name: 'Evening', songs: [{ path: sched }], times: ['19:00'] } });
  env.app.cfg.set({ remote: { ...env.app.cfg.get('remote'), key: 'newkey34' } });
  fs.unlinkSync(sched);
  const list = (await env.H.backup()).backups;
  assert.equal(list[0].host, hostName());
  const r = await env.H.backupRestore({ file: list[0].file });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.key, 'oldkey12', 'the backup\'s remote key (Companion buttons keep working)');
  assert.ok(fs.existsSync(sched), 'the Scheduled song came back from the NAS');
  await wait(500); await settle();
  assert.equal(env.exited(), 1, 'the player restarted');
  const onDisk = JSON.parse(fs.readFileSync(path.join(env.root, 'data', 'config.json'), 'utf8'));
  assert.deepEqual(onDisk['audio.schedules'].map(s => s.name), ['Morning']);
  assert.equal(onDisk.nas[0].id, 'nabcd', 'this Pi\'s NAS connection stays');
  assert.equal(onDisk.remote.key, 'oldkey12');
  // nothing is saved over it afterwards
  env.app.cfg.set({ schedules: [] }); env.app.cfg.saveNow();
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.root, 'data', 'config.json'), 'utf8'))['audio.schedules'].length, 1);
  assert.ok(made.ok);
  await env.app.stop();
});

test('import from this computer, and files that are not backups', async () => {
  const env = await setup();
  assert.match((await env.H.backupImport({ data: { hello: 1 } })).error, /not a BK Audio Player/);
  assert.match((await env.H.backupRestore({ file: '/etc/passwd' })).error, /Choose a backup/);
  const snap = env.B.snapshot();
  snap.config.schedules = [{ id: 's1', name: 'Imported', songs: [{ path: '/a.mp3' }], times: ['06:00'], repeat: 'daily', enabled: true }];
  const r = await env.H.backupImport({ data: snap });
  assert.equal(r.ok, true);
  await wait(500);
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.root, 'data', 'config.json'), 'utf8'))['audio.schedules'][0].name, 'Imported');
  await env.app.stop();
});

test('full SD card image: the helper is asked; progress and the result are read; every week by itself', async () => {
  const env = await setup();
  const r = await env.H.imageStart();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(env.helper[0], ['image-start', path.join(env.hostDir, 'images'), '2']);
  fs.writeFileSync(env.B.statusFile, JSON.stringify({ state: 'running', step: 'Copying the system', pct: 40, started: 1, finished: 0 }));
  assert.match((await env.H.imageStart()).error, /already being made/);
  await env.B.imageStatus();
  assert.deepEqual(env.B.brief(), { busy: null, image: { pct: 40, step: 'Copying the system' } });
  const toasts = []; env.P.on('toast', (x) => toasts.push(x.msg));
  fs.writeFileSync(env.B.statusFile, JSON.stringify({ state: 'done', step: '', pct: 100, file: 'pi-2026-11-26_1630.img', size: 8e9, started: 1, finished: 1764155400 }));
  const info = await env.H.backup();
  assert.equal(info.lastImage.ok, true); assert.equal(info.lastImage.file, 'pi-2026-11-26_1630.img');
  assert.ok(toasts.some(t => /image ready on the NAS/.test(t)));
  assert.equal(env.B.brief(), null);
  await env.H.imageStop(); assert.deepEqual(env.helper.at(-1), ['image-stop']);
  // every week, Sunday 03:30
  await env.H.backupSet({ imageAuto: 'weekly', imageDay: 0, imageTime: '03:30', daily: false });
  env.helper.length = 0; env.app.cfg.set({ backupImageStarted: 0 });
  env.B.now = () => new Date(2026, 10, 28, 3, 31);          // a Saturday
  await env.B.tick(); assert.equal(env.helper.length, 0);
  env.B.now = () => new Date(2026, 10, 29, 3, 31);          // Sunday
  await env.B.tick(); assert.equal(env.helper[0][0], 'image-start');
  await env.B.tick(); assert.equal(env.helper.length, 1, 'once');
  await env.app.stop();
});

test('no NAS: backups and images say so', async () => {
  const env = await makeApp({ system: { exit: () => {} } });
  assert.match((await env.H.backupNow()).error, /Add a NAS first/);
  assert.match((await env.H.imageStart()).error, /Add a NAS first/);
  await env.app.stop();
});

test('export to this computer: a backup file to download', async () => {
  const env = await makeApp({ listen: true, system: { exit: () => {} } });
  const key = env.app.cfg.get('remote').key;
  const res = await fetch(`http://127.0.0.1:${env.app.port}/api/backup.json?k=${key}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="bk-backup-/);
  assert.equal((await res.json()).app, 'BK Audio Player for Raspberry Pi');
  await env.app.stop();
});
