// NAS form checks (nothing unsafe reaches the helper), the password never stored, pendrive list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Storage } = require('../server/storage');
const { Config } = require('../server/config');
const { tmpDir, makeApp } = require('./helpers');

function store(opts = {}) {
  const dir = tmpDir('st');
  const cfg = new Config(path.join(dir, 'data')); cfg.load();
  return { dir, cfg, st: new Storage({ cfg, musicDir: path.join(dir, 'music'), linux: false, ...opts }) };
}

test('NAS form: good entries pass, anything that could break out of the command is refused', () => {
  const { st } = store();
  assert.deepEqual(st.check({ type: 'smb', host: '\\\\DS220\\Music', share: 'Music', user: 'bkplayer', password: 'p@ss w0rd;$x' }),
    { type: 'smb', host: 'DS220', share: 'Music', guest: false, user: 'bkplayer', password: 'p@ss w0rd;$x' });
  assert.equal(st.check({ type: 'smb', host: '192.168.1.20', share: 'Music/YouTube', guest: true }).share, 'Music/YouTube');
  assert.equal(st.check({ type: 'nfs', host: 'nas.local', share: '/volume1/Music' }).guest, true);
  for (const bad of [
    { host: 'nas; rm -rf /', share: 'Music', user: 'u' },
    { host: 'nas', share: 'Music`reboot`', user: 'u' },
    { host: 'nas', share: 'Music$(id)', user: 'u' },
    { host: 'nas', share: 'Music', user: 'bad user' },
    { host: 'nas', share: 'Music', user: 'u', password: 'two\nlines' },
    { host: '-oProxyCommand=x', share: 'Music', user: 'u' },
    { type: 'nfs', host: 'nas', share: 'volume1/Music' },
  ]) assert.ok(st.check({ type: 'smb', ...bad }).error, JSON.stringify(bad));
});

test('adding a NAS: the password goes to the helper on stdin and is never saved in the settings', async () => {
  const calls = [];
  const { st, cfg } = store({ linux: true, run: async (args, input) => { calls.push({ args, input }); return { code: 0, out: '', err: '' }; } });
  st.nasStatus = async () => ({ connected: true, error: '' });
  st.drives = async () => [];
  const r = await st.nasAdd({ type: 'smb', host: 'DS220', share: 'Music', user: 'bkplayer', password: 'secret!' });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0].args, ['nas-add', r.nas.id, 'smb', 'DS220', 'Music', path.join(st.nasRoot, 'music'), 'bkplayer']);
  assert.equal(calls[0].input, 'secret!\n');
  const saved = JSON.stringify(cfg.data);
  assert.ok(!saved.includes('secret!'), 'password not in config');
  assert.equal(cfg.get('nas')[0].name, 'music');
  const dup = await st.nasAdd({ type: 'smb', host: 'DS220', share: 'Music', user: 'bkplayer', password: 'x' });
  assert.equal(dup.ok, false);
  const second = await st.nasAdd({ type: 'smb', host: 'OFFICE-PC', share: 'Music', guest: true });
  assert.equal(second.nas.name, 'music-2');
  assert.deepEqual(calls[1].args.slice(-1), ['guest']);
});

test('a helper failure is reported in plain words', async () => {
  const { st } = store({ linux: true, run: async () => ({ code: 1, out: '', err: 'bk-helper: The user name or password is not right\n' }) });
  const r = await st.nasAdd({ type: 'smb', host: 'DS220', share: 'Music', user: 'bkplayer', password: 'wrong' });
  assert.deepEqual(r, { ok: false, error: 'The user name or password is not right' });
});

test('pendrives: folders under the media folder are listed with size; places include the Pi music folder', async () => {
  const { dir, st } = store({ mediaRoot: path.join(tmpDir('media')) });
  fs.mkdirSync(path.join(st.mediaRoot, 'MUSIC'), { recursive: true });
  const d = await st.drives();
  assert.equal(d[0].label, 'MUSIC');
  const p = await st.places();
  assert.deepEqual(p.map(x => x.kind), ['music', 'usb']);
  assert.ok(st.allowedRoots().includes(path.resolve(st.mediaRoot)));
  assert.ok(dir);
});

test('names found on the network are decoded (as avahi printed them on the real Pi)', () => {
  const { avahiText } = require('../server/storage');
  assert.equal(avahiText('Srinivas\\226\\128\\153s\\032Mac\\032mini'), 'Srinivas’s Mac mini');
  assert.equal(avahiText('SynologyNAS'), 'SynologyNAS');
});

test('a pendrive pulled out: its library folder shows as missing, and comes back when plugged in again', async () => {
  const media = tmpDir('media');
  const env = await makeApp({ storage: { mediaRoot: media } });
  const stick = path.join(media, 'HP');
  fs.mkdirSync(path.join(stick, '11'), { recursive: true });
  for (const n of ['a.mp4', '11/b.mp4']) fs.writeFileSync(path.join(stick, n), 'x');
  await env.H.folderAdd({ path: stick });
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.app.library.find(stick).tracks.length, 2);
  fs.rmSync(stick, { recursive: true, force: true });            // Safely remove / pulled out
  env.app.storage.emit('connected');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.app.library.find(stick).missing, true);
  assert.equal(env.app.library.find(stick).tracks.length, 0);
  fs.mkdirSync(stick); fs.writeFileSync(path.join(stick, 'a.mp4'), 'x');   // plugged in again
  env.app.storage.emit('connected');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.app.library.find(stick).missing, false);
  assert.equal(env.app.library.find(stick).tracks.length, 1);
  await env.app.stop();
});

test('NAS commands answer politely on a PC', async () => {
  const env = await makeApp();
  assert.equal((await env.H.nasShares({ host: 'DS220' })).ok, false);
  assert.deepEqual(await env.H.nasDiscover(), { ok: true, items: [] });
  assert.equal((await env.H.reboot()).ok, false);
  await env.app.stop();
});
