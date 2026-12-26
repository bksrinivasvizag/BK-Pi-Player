// Settings › This Pi › Update automatically (server/system.js auto*): a few minutes after the player starts and then every
// day the newest release is looked for and installed. No Pi and no internet here: a pretend GitHub (fetch) and a pretend helper.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { System } = require('../server/system');
const helpers = require('./helpers');
const audioHelpers = require('./audio-helpers');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NAME = 'bk-pi-player-1.2.0.tar.gz', BYTES = Buffer.from('pretend release');
const SUM = crypto.createHash('sha256').update(BYTES).digest('hex');
// the times, short: a test runs the look by hand (autoTick); these only show when the next one is planned
const T = { firstMs: 3600000, dayMs: 86400000, busyMs: 1800000, bootMs: 1200000, nowMs: 5000, retryMs: [300000, 900000, 3600000] };

// → { sys, calls (what the helper was asked), data (the settings), fetched (the addresses) }
// uptime: seconds since the Pi was switched on (60: it has just booted)
function rig({ latest = 'v1.2.0', version = '1.1.2', cfgData = {}, down = false, helperCode = 0, sums = `${SUM}  ${NAME}\n`, busy = false, uptime = 60, noSums = false } = {}) {
  const calls = [], fetched = [], dir = helpers.tmpDir(), data = { ...cfgData };
  const cfg = { get: (k, d) => (data[k] === undefined ? d : data[k]), set: (p) => Object.assign(data, p), saveNow: () => { data.__saved = (data.__saved || 0) + 1; } };
  const fetch = async (url) => {
    fetched.push(String(url));
    if (down) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => String(body), arrayBuffer: async () => BYTES });
    if (/releases\/latest$/.test(url)) return ok({ tag_name: latest, body: 'notes', assets: [
      { name: NAME, browser_download_url: 'https://dl/asset' }, ...(noSums ? [] : [{ name: 'SHA256SUMS', browser_download_url: 'https://dl/sums' }])] });
    if (url === 'https://dl/sums') return ok(sums);
    if (url === 'https://dl/asset') return { ok: true, status: 200, arrayBuffer: async () => BYTES };
    return { ok: false, status: 404 };
  };
  const sys = new System({ cfg, dataDir: dir, version, port: 8080, linux: true, fetch, log: () => {}, timedatectl: async () => '', uptime: () => uptime,
    run: async (args) => { calls.push(args); return { code: helperCode, err: helperCode ? 'bk-helper: no space left' : '', out: '' }; } });
  sys.busy = () => busy;
  return { sys, calls, data, fetched, dir };
}

test('automatic update: the helper is told the version of a newer release (it fetches and checks the release itself); the result is kept for Settings', async () => {
  const { sys, calls, data, fetched, dir } = rig();
  assert.equal(sys.autoStart(T), true);
  await sys.autoTick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['update', '1.2.0'], 'only the version: no file made by the player is handed to root');
  assert.ok(!fetched.some(u => /dl\/asset/.test(u)), 'the player does not download the release itself');
  assert.equal(fs.existsSync(path.join(dir, 'updates')), false, 'and keeps no download folder');
  assert.deepEqual([data.updateAutoLast.ok, data.updateAutoLast.from, data.updateAutoLast.to], [true, '1.1.2', '1.2.0']);
  assert.ok(data.__saved >= 1, 'written to the card before the player restarts');
  assert.ok(fetched[0].endsWith('/BK-Pi-Player-Releases/releases/latest'), 'the public releases, as the button does');
  const u = (await sys.info()).update;
  assert.deepEqual([u.auto, u.autoLast.to, u.autoError], [true, '1.2.0', '']);
  sys.autoStop();
});

test('automatic update: nothing newer → no install, the next look in a day; the same release as the one running is not "newer"', async () => {
  const { sys, calls } = rig({ latest: 'v1.1.2' });
  sys.autoStart(T);
  const before = Date.now();
  await sys.autoTick();
  assert.equal(calls.length, 0);
  assert.ok(Math.abs(sys.autoAt - (before + T.dayMs)) < 5000, 'planned for tomorrow');
  assert.equal((await sys.info()).update.available, false);
  sys.autoStop();
});

test('automatic update: the first look after boot installs even while something plays; later looks wait for a quiet moment', async () => {
  const first = rig({ busy: true });
  first.sys.autoStart(T);
  await first.sys.autoTick();
  assert.equal(first.calls.length, 1, 'just booted: the player only just started');
  first.sys.autoStop();

  // a look after that first one (a Pi that stays on): something plays → wait half an hour and look again
  const later = rig({ busy: true });
  later.sys.autoStart(T);
  later.sys.autoFirst = false;
  const t0 = Date.now();
  await later.sys.autoTick();
  assert.equal(later.calls.length, 0, 'something is playing');
  assert.ok(Math.abs(later.sys.autoAt - (t0 + T.busyMs)) < 5000, 'again in half an hour');
  assert.equal((await later.sys.info()).update.available, true, 'the page says it is waiting');
  later.sys.busy = () => false;
  await later.sys.autoTick();
  assert.equal(later.calls.length, 1, 'quiet: installed');
  later.sys.autoStop();

  // the first look did not come until long after boot (the network was late): it counts as a later one
  const slow = rig({ busy: true });
  slow.sys.autoStart({ ...T, bootMs: 1 });
  slow.sys.autoStarted -= 5000;
  await slow.sys.autoTick();
  assert.equal(slow.calls.length, 0);
  slow.sys.autoStop();
});

test('automatic update: a player that was only restarted (the Pi has been on for days) waits for a quiet moment at its first look too', async () => {
  const r = rig({ busy: true, uptime: 5 * 86400 });
  r.sys.autoStart(T);
  const t0 = Date.now();
  await r.sys.autoTick();
  assert.equal(r.calls.length, 0, 'something is playing: "Restart player" is not the Pi being switched on');
  assert.ok(Math.abs(r.sys.autoAt - (t0 + T.busyMs)) < 5000, 'again in half an hour');
  r.sys.busy = () => false;
  await r.sys.autoTick();
  assert.equal(r.calls.length, 1, 'quiet: installed');
  r.sys.autoStop();
});

test('automatic update: no internet → a plain reason and tries again after 5, 15 and 60 minutes, then tomorrow; it recovers by itself', async () => {
  const r = rig({ down: true });
  r.sys.autoStart(T);
  const gaps = [];
  for (let i = 0; i < 5; i++) { const t = Date.now(); await r.sys.autoTick(); gaps.push(Math.round((r.sys.autoAt - t) / 60000)); }
  assert.deepEqual(gaps, [5, 15, 60, 1440, 1440]);
  assert.equal((await r.sys.info()).update.autoError, 'The Pi could not reach GitHub (is it online?)');
  assert.equal(r.calls.length, 0);
  // back online: the next look finds the release and the error is gone
  const ok = rig();
  r.sys.fetch = ok.sys.fetch; r.sys.runHelper = ok.sys.runHelper;
  await r.sys.autoTick();
  assert.equal((await r.sys.info()).update.autoError, '');
  assert.equal(r.sys.autoTries, 0);
  r.sys.autoStop();
});

test('automatic update: a failed install is kept, shown and tried again; a release without checksums is never installed', async () => {
  const bad = rig({ helperCode: 1 });
  bad.sys.autoStart(T);
  await bad.sys.autoTick();
  assert.deepEqual([bad.data.updateAutoLast.ok, bad.data.updateAutoLast.to, bad.data.updateAutoLast.error], [false, '1.2.0', 'no space left']);
  assert.equal((await bad.sys.info()).update.autoError, 'no space left');
  assert.equal(bad.sys.autoTries, 1);
  bad.sys.autoStop();

  // (the checksum itself is compared by the helper, which fetches the release: deploy.test.js)
  const wrong = rig({ noSums: true });
  wrong.sys.autoStart(T);
  await wrong.sys.autoTick();
  assert.equal(wrong.calls.length, 0, 'a release without a checksum list never reaches the helper');
  assert.match(wrong.sys.autoError, /SHA256SUMS/);
  wrong.sys.autoStop();

  // what the helper says is shown without its name in front, also after a line of another program
  const said = rig();
  said.sys.runHelper = async () => ({ code: 1, err: 'curl: (6) could not resolve host\nbk-helper: the download was damaged (checksum mismatch) — not installed\n', out: '' });
  await assert.rejects(said.sys.installUpdate(), (e) => e.message === 'the download was damaged (checksum mismatch) — not installed');
});

test('automatic update: a version it installed that is still not the one running is not installed again (no restart every few minutes)', async () => {
  const { sys, calls } = rig({ cfgData: { updateAutoLast: { at: 1, ok: true, from: '1.1.2', to: '1.2.0' } } });
  sys.autoStart(T);
  await sys.autoTick();
  assert.equal(calls.length, 0);
  assert.match(sys.autoError, /1\.2\.0 was installed, but the player still reports 1\.1\.2/);
  // … while the button still works
  assert.equal((await sys.installUpdate()).ok, true);
  assert.equal(calls.length, 1);
  sys.autoStop();
});

test('automatic update: the switch — off stops everything; on looks again at once (and waits for a quiet moment)', async () => {
  const r = rig({ cfgData: { updateAuto: false }, busy: true });
  assert.equal(r.sys.autoOn(), false);
  r.sys.autoStart(T);
  assert.equal(r.sys.autoTimer, null, 'switched off: no look is planned');
  await r.sys.autoTick();
  assert.equal(r.fetched.length, 0, 'and a look that comes anyway does nothing');
  assert.equal((await r.sys.info()).update.auto, false);

  r.sys.autoSet(true);
  assert.equal(r.data.updateAuto, true);
  assert.ok(r.sys.autoAt - Date.now() <= T.nowMs, 'planned at once');
  await r.sys.autoTick();
  assert.equal(r.calls.length, 0, 'switched on while something plays: it waits');
  assert.ok(r.fetched.length >= 1);
  r.sys.autoSet(false);
  assert.equal(r.sys.autoTimer, null);
  assert.equal(r.data.updateAuto, false);
  r.sys.autoStop();
  assert.equal(rig().sys.autoOn(), true, 'on unless it was switched off');
});

test('automatic update: only where it can install — not on a PC, not without the helper; started once', () => {
  const dir = helpers.tmpDir();
  const base = { cfg: { get: (k, d) => d, set() {} }, dataDir: dir, version: '1', port: 8080, log: () => {} };
  assert.equal(new System({ ...base, linux: false, run: async () => ({ code: 0 }) }).autoStart(T), false, 'a PC');
  assert.equal(new System({ ...base, linux: true, helper: path.join(dir, 'no-helper') }).autoStart(T), false, 'no helper on this machine');
  const withHelper = new System({ ...base, linux: true, helper: path.join(dir, 'helper') });
  fs.writeFileSync(path.join(dir, 'helper'), '#!/bin/sh\n');
  assert.equal(withHelper.autoStart(T), true);
  assert.equal(withHelper.autoStart(T), false, 'once');
  withHelper.autoStop();
  assert.equal(withHelper.autoTimer, null);
});

test('automatic update: the handlers (video and audio page), what "busy" means, the Settings switch and the docs', async () => {
  const v = await helpers.makeApp();
  const off = await v.H.updateAuto({ on: false });
  assert.deepEqual([off.ok, off.auto], [true, false]);
  assert.equal(v.app.cfg.get('updateAuto'), false);
  assert.equal((await v.H.system()).update.auto, false);
  const on = await v.H.updateAuto({ on: true });
  assert.deepEqual([on.ok, on.auto], [true, true]);
  // busy: a song or a video playing; not paused, not idle
  assert.equal(v.app.system.busy(), false);
  v.app.audio.isPlaying = () => true;
  assert.equal(v.app.system.busy(), true);
  v.app.audio.isPlaying = () => false;
  await v.app.stop();

  const a = await audioHelpers.makeApp();
  assert.equal((await a.H.updateAuto({ on: false })).auto, false);
  assert.equal((await a.H.system()).update.auto, false);
  assert.equal(a.app.system.busy(), false, 'nothing plays');
  await a.app.stop();

  for (const [html, js] of [['web/index.html', 'web/settings.js'], ['audio/web/index.html', 'audio/web/app.js']]) {
    assert.match(read(html), /id="piAutoChk"[^>]*>[\s\S]*Update automatically[\s\S]*id="piAutoNote"/);
    assert.match(read(js), /q\('updateAuto', \{ on: e\.target\.checked \}/);
    assert.match(read(js), /function autoUpdateText\(u\)/);
  }
  assert.match(read('server/app.js'), /system\.autoStart\(opts\.autoUpdateOpts\)/);
  assert.match(read('server/app.js'), /system\.autoStop\(\)/);
  assert.match(read('API.md'), /`updateAuto \{on\}`/);
});
