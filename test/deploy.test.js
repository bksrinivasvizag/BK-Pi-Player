// The code, the sudoers rule and the installer must agree on the names — a mismatch makes sudo ask for a password
// (seen on the first Pi: "sudo: a password is required" at Sync time now).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { System } = require('../server/system');
const { Storage } = require('../server/storage');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the helper path in the code is the one sudoers allows and the installer installs', () => {
  const sudoers = read('deploy/sudoers-bk-video-player');
  const allowed = /NOPASSWD:\s*(\S+)/.exec(sudoers)[1];
  assert.equal(allowed, '/usr/lib/bk-video-player/bk-helper');
  const sys = new System({ cfg: { get: () => undefined }, dataDir: require('os').tmpdir(), version: '1', port: 8081, linux: false });
  const st = new Storage({ cfg: { get: () => undefined, set() {} }, musicDir: require('os').tmpdir(), linux: false });
  assert.equal(sys.helper, allowed);
  assert.equal(st.helper, allowed);
  assert.match(read('deploy/install.sh'), /install -m 0755 "\$D\/bk-helper" \/usr\/lib\/bk-video-player\/bk-helper/);
});

test('no audio-player names are left in the code, the pages or the installer', () => {
  for (const dir of ['server', 'web', 'phone', 'deploy']) {
    for (const f of fs.readdirSync(path.join(__dirname, '..', dir))) {
      const p = path.join(dir, f);
      if (!fs.statSync(path.join(__dirname, '..', p)).isFile()) continue;
      assert.doesNotMatch(read(p), /bk-audio-player|BK-Audio-Player|pi-audio|audiopi/, p);
    }
  }
});

test('the update check looks for this player\'s release files', () => {
  const sys = new System({ cfg: { get: () => undefined }, dataDir: require('os').tmpdir(), version: '1', port: 8081, linux: false });
  assert.match(sys.repo(), /BK-Video-Player-Pi-Releases$/);
});
