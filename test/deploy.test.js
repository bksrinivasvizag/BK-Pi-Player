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

test('no stray audio-player names (service, repo, key) are left in the shared code, the pages or the installer (the audio player own folders are not looked at)', () => {
  for (const dir of ['server', 'web', 'phone', 'deploy']) {
    for (const f of fs.readdirSync(path.join(__dirname, '..', dir))) {
      const p = path.join(dir, f);
      if (!fs.statSync(path.join(__dirname, '..', p)).isFile()) continue;
      assert.doesNotMatch(read(p), /bk-audio-player|BK-Audio-Player|audiopi/, p);
    }
  }
});

test('the update check looks for this player\'s release files', () => {
  const sys = new System({ cfg: { get: () => undefined }, dataDir: require('os').tmpdir(), version: '1', port: 8081, linux: false });
  assert.match(sys.repo(), /BK-Pi-Player-Releases$/);
});

test('the installer, helper and unit cover the audio side: Bluetooth, /srv/pi-audio, groups, helper commands', () => {
  const install = read('deploy/install.sh');
  assert.match(install, /bluez bluez-alsa-utils libasound2-plugin-bluez bluez-tools/);
  assert.match(install, /alsa-utils/);
  assert.match(install, /AUDIO=\/srv\/pi-audio/);
  assert.match(install, /"\$DATA" "\$MUSIC" "\$AUDIO"/, '/srv/pi-audio is made');
  assert.match(install, /usermod -aG audio "\$PLAYER_USER"/);
  assert.match(install, /bk-bt-agent\.service/); assert.match(install, /bluealsa-codecs\.conf/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'deploy', 'bk-bt-agent.service')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'deploy', 'bluealsa-codecs.conf')));
  const unit = read('deploy/bk-video-player.service');
  assert.match(unit, /SupplementaryGroups=audio video/);
  assert.match(unit, /BKP_AUDIO_MUSIC=\/srv\/pi-audio/); assert.match(unit, /BKP_MUSIC=\/srv\/pi-video/);
  assert.match(unit, /Description=BK \(Pi\) Player/);
  // the audio player's helper commands (Bluetooth, backup, pendrives, NAS, image, clock) are in the one helper
  const helper = read('deploy/bk-helper');
  for (const c of ['usb-add', 'usb-remove', 'image-start', 'image-stop', 'bt-', 'nas-', 'update', 'time-']) assert.ok(helper.includes(c), c);
  assert.match(helper, /rtc_write/);
  assert.match(read('deploy/make-release.js'), /'audio'/);
  // the audio code reaches the helper through the shared System / Storage: the same path
  const sudoers = read('deploy/sudoers-bk-video-player');
  assert.match(sudoers, /\/usr\/lib\/bk-video-player\/bk-helper/);
  assert.doesNotMatch(helper, /bk-audio-player/);
});

test('user-visible names: BK (Pi) Player (internal ids stay)', () => {
  assert.match(read('package.json'), /"productName": "BK \(Pi\) Player"/);
  for (const f of ['deploy/install.sh', 'deploy/bk-video-player.service', 'deploy/bk-helper', 'server/app.js']) assert.doesNotMatch(read(f), /BK Video Player \(PI\)/, f);
});

// The release file is called bk-pi-player-<version>.tar.gz. The installer, the in-app update and the helper accept the old
// name too (bk-video-player-pi-…), so a release made before the rename still installs and updates.
test('release file name: bk-pi-player-<version>.tar.gz, and the old name is still accepted by the installer, the update check and the helper', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'bk-pi-player');
  assert.match(read('deploy/make-release.js'), /const TOP = 'bk-pi-player'/);
  assert.match(read('deploy/make-release.js'), /\$\{TOP\}-\$\{pkg\.version\}\.tar\.gz/);
  const newName = `bk-pi-player-${pkg.version}.tar.gz`, oldName = `bk-video-player-pi-${pkg.version}.tar.gz`;
  // the installer: the file picked from the release's SHA256SUMS
  const inst = read('deploy/install.sh').match(/grep -E '(\^\(bk-pi-player\|bk-video-player-pi\)[^']*\.tar\\\.gz\$)'/);
  assert.ok(inst, 'the installer picks the archive with a grep -E pattern');
  const instRe = new RegExp(inst[1]);
  assert.ok(instRe.test(newName) && instRe.test(oldName));
  assert.ok(!instRe.test('bk-audio-player-1.0.0.tar.gz') && !instRe.test('install.sh'));
  // the helper: the release file it picks from the release's checksum list (a strict name)
  const hel = read('deploy/bk-helper').match(/RE_PKG='\^\(([^)]+)\)-\[0-9A-Za-z\.-\]\+/);
  assert.ok(hel, 'the helper checks the release file name');
  assert.deepEqual(hel[1].split('|').sort(), ['bk-pi-player', 'bk-video-player-pi']);
  // the in-app update check: the release asset
  const sysSrc = read('server/system.js').match(/find\(a => \/(\^\(bk-pi-player\|bk-video-player-pi\)-\.\*\\\.tar\\\.gz\$)\/\.test/);
  assert.ok(sysSrc, 'the update check looks for the new and the old file name');
  const re = new RegExp(sysSrc[1].replace(/\\\./g, '\\.'));
  assert.ok(re.test(newName) && re.test(oldName) && !re.test('install.sh'));
});

// A typo in the installer's package list ("\n" written instead of a line break) made apt look for a package called "n"
// on the first real install. Every word of the apt-get line must look like an option or a Debian package name.
test('the installer\'s apt-get package list has only real-looking package names', () => {
  const lines = read('deploy/install.sh').replace(/\r/g, '').split('\n');
  const at = lines.findIndex(l => l.startsWith('apt-get install '));
  assert.ok(at >= 0, 'the apt-get install line');
  let cmd = '';                                                  // the command with its continued lines (a trailing backslash) joined
  for (let k = at; k < lines.length; k++) { const more = lines[k].endsWith('\\'); cmd += ' ' + (more ? lines[k].slice(0, -1) : lines[k]); if (!more) break; }
  const pkgs = cmd.split(/\s+/).filter(Boolean).slice(2).filter(w => !w.startsWith('-'));   // (after "apt-get install")
  assert.ok(pkgs.length > 15, 'many packages: ' + pkgs.length);
  for (const w of pkgs) assert.match(w, /^[a-z0-9][a-z0-9+.-]+$/, `"${w}" is not a package name`);
  for (const must of ['mpv', 'ffmpeg', 'alsa-utils', 'bluez', 'bluez-alsa-utils', 'cifs-utils', 'qrencode']) assert.ok(pkgs.includes(must), must);
});

test('the shell scripts at least parse (bash -n) where bash exists', () => {
  const { spawnSync } = require('child_process');
  const probe = spawnSync('bash', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return;               // no bash here (CI on Linux has it and also runs shellcheck)
  for (const f of ['install.sh', 'bk-helper', 'bk-player', 'soak-test.sh']) {
    const r = spawnSync('bash', ['-n', path.join(__dirname, '..', 'deploy', f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

// An update is fetched by the root helper itself, from the fixed downloads address: the player (its own user) only names
// the version. A package the player's user could write is never installed as root.
test('update: the helper fetches the release itself, checks it against the release\'s list, and only goes forward', () => {
  const helper = read('deploy/bk-helper');
  const fn = helper.slice(helper.indexOf('\nupdate() {'), helper.indexOf('\n# ---------------- network: the Pi\'s address'));
  assert.ok(fn.length > 500, 'the update function is found');
  // no file name from the caller: only the version (the old two-word form is still taken, its file is not used)
  assert.match(fn, /local ver="\$\{!#\}"/);
  assert.doesNotMatch(fn, /"\$[12]"|file="\$[12@*]/, 'nothing the caller says is used as a file');   // (awk's own $1 and $2 are the list's columns)
  assert.match(helper, /update\)\s+\{ \[ \$# -eq 1 \] \|\| \[ \$# -eq 2 \]; \} \|\| die "usage"; update "\$@" ;;/);
  // the fixed downloads address, over https only — another one only from the file root writes
  assert.match(helper, /UPD_REPO='bksrinivasvizag\/BK-Pi-Player-Releases'/);
  assert.match(helper, /sed -n 's\/\^BKP_UPDATE_REPO=\/\/p' \/etc\/default\/bk-video-player/);
  assert.equal((fn.match(/curl -fsL --proto '=https' --proto-redir '=https'/g) || []).length, 2, 'the list and the file, https only');
  assert.match(fn, /https:\/\/github\.com\/\$repo\/releases\/download\/\$tag\/SHA256SUMS/);
  // checked before it is unpacked
  const sum = fn.indexOf('sha256sum "$file"'), tar = fn.indexOf('tar -xzf "$file"');
  assert.ok(sum > 0 && tar > sum, 'the checksum is compared before the file is unpacked');
  assert.match(fn, /\|\| die "the download was damaged \(checksum mismatch\) — not installed"/);
  assert.match(fn, /die "the release does not list a checksum for the download — not installed"/);
  // only forward: an older release is not put back this way
  assert.match(fn, /die "version \$ver is not newer than the one installed \(\$cur\)"/);
  // the version that is in place already: nothing is fetched, the player is only started again
  const same = fn.indexOf('if [ "$cur" = "$ver" ]; then'), fetch = fn.indexOf('curl ');
  assert.ok(same > 0 && same < fetch && /systemctl restart bk-video-player\.service\n\s+return 0/.test(fn.slice(same, fetch)));
  // its own folder, removed again
  assert.match(fn, /mktemp -d \/var\/tmp\/bk-update\.XXXXXX/);
  assert.match(fn, /trap 'rm -rf "\$UPD_TMP"' EXIT/);
  // the player: only the version, and no repository name from its own settings
  const sys = read('server/system.js');
  assert.match(sys, /this\.runHelper\(\['update', u\.latest\]\)/);
  assert.doesNotMatch(sys, /cfg\.get\('updateRepo'\)/);
  assert.doesNotMatch(sys, /writeFile\(file, buf\)/);
});

test('the settings are private: bk-player asks for the link as the player\'s own user, and nothing else reads the file', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const sh = read('deploy/bk-player');
  assert.match(sh, /run_node\(\) \{ sudo -u bkplayer env BKP_DATA="\$DATA"/);
  assert.match(sh, /L=\$\(run_node "\$APP\/current\/server\/index\.js" --print-link/);
  assert.match(sh, /run_node "\$APP\/current\/server\/index\.js" --unlock/);
  assert.match(read('deploy/install.sh'), /LINK=\$\(sudo -u "\$PLAYER_USER" BKP_DATA=/);
  assert.match(read('deploy/soak-test.sh'), /sudo -n cat \/var\/lib\/bk-video-player\/config\.json/);
  // an update from the pages brings the new bk-player too
  assert.match(read('deploy/bk-helper'), /install -m 0755 "\$dir\/deploy\/bk-player" \/usr\/local\/bin\/bk-player/);
});
