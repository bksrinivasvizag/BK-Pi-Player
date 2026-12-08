// Makes the release files in dist/:  bk-pi-player-<version>.tar.gz, install.sh, SHA256SUMS
//   node deploy/make-release.js
// The .tar.gz holds everything the Pi needs (the server, the pages, the Companion module package, the
// install files and the server's own node_modules) under a top folder "bk-pi-player/".
// Uses the tar program (built into Windows 10/11, macOS and Linux).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const DIST = path.join(ROOT, 'dist');
const TOP = 'bk-pi-player';                       // (the top folder of the archive; the installer unpacks with --strip-components=1, so its name does not matter there)
const STAGE = path.join(DIST, 'stage', TOP);
const NAME = `${TOP}-${pkg.version}.tar.gz`;

fs.rmSync(path.join(DIST, 'stage'), { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
const skip = /(^|[\\/])(\.git|node_modules|\.dev-data)([\\/]|$)/;
const copy = (rel) => { const from = path.join(ROOT, rel); if (fs.existsSync(from)) fs.cpSync(from, path.join(STAGE, rel), { recursive: true, filter: (f) => !skip.test(path.relative(ROOT, f)) }); };
for (const rel of ['package.json', 'package-lock.json', 'README.md', 'INSTALL.md', 'API.md', 'PI-TESTING.md', 'server', 'web', 'phone', 'audio', 'deploy']) copy(rel);
// the server's own dependencies (production only)
execSync('npm ci --omit=dev --no-audit --no-fund', { cwd: STAGE, stdio: 'inherit' });
// the Companion module package, if it has been built (companion: npm install && npm run package)
const comp = fs.existsSync(path.join(ROOT, 'companion')) ? fs.readdirSync(path.join(ROOT, 'companion')).filter(f => /\.tgz$/.test(f)) : [];
if (comp.length) { fs.mkdirSync(path.join(STAGE, 'companion'), { recursive: true }); for (const f of comp) fs.copyFileSync(path.join(ROOT, 'companion', f), path.join(STAGE, 'companion', f)); }
else console.warn('Note: no Companion module package found (run "npm run package" in companion/) — the release will not include it.');
// every file in deploy/ with Unix line endings (scripts, services, the sudoers rule, the udev rule, the codecs
// drop-in): a copy made on Windows may have CRLF, and on the Pi a "\r" breaks them (visudo refuses the rule)
for (const f of fs.readdirSync(path.join(STAGE, 'deploy'))) {
  const p = path.join(STAGE, 'deploy', f);
  if (fs.statSync(p).isFile()) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
}
// relative paths and a working folder: GNU tar (Git for Windows) would read "D:" in a full path as a remote host
execFileSync('tar', ['-czf', '../' + NAME, TOP], { cwd: path.join(DIST, 'stage'), stdio: 'inherit' });
fs.writeFileSync(path.join(DIST, 'install.sh'), fs.readFileSync(path.join(STAGE, 'deploy', 'install.sh'), 'utf8'));
const sum = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST, f))).digest('hex') + '  ' + f;
fs.writeFileSync(path.join(DIST, 'SHA256SUMS'), [NAME, 'install.sh'].map(sum).join('\n') + '\n');
fs.rmSync(path.join(DIST, 'stage'), { recursive: true, force: true });
console.log(`Made dist/${NAME}, dist/install.sh and dist/SHA256SUMS`);
