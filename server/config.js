// Settings, queue, favourites… kept in <data>/config.json (written atomically, a moment after each change).
// Saved so that a power cut can't leave a half-written file: written to a .tmp file, flushed to the memory card, then
// put in place — and the last good file is kept as config.json.bak (renewed at most every 10 minutes, when a change is
// saved). A file that can't be read at start-up is never saved over: it is set aside (config.json.damaged-<time>) and
// the .bak copy is used instead (cfg.note says which, for the log). (As in the BK Audio Player.)
// Only the player's own user may read these files (PRIVATE): the remote key and the phone hotspot's password are in them.
const fs = require('fs');
const path = require('path');
const os = require('os');

function defaultDataDir() {
  if (process.env.BKP_DATA) return path.resolve(process.env.BKP_DATA);
  if (process.platform === 'linux' && fs.existsSync('/var/lib/bk-video-player')) return '/var/lib/bk-video-player';
  return path.join(os.homedir(), '.bk-video-player');
}
// the videos and pictures kept on the Pi ("Videos on the Pi"; the TV screen's own folders are inside it: <dir>/TV)
function defaultMusicDir(dataDir) {
  if (process.env.BKP_MUSIC) return path.resolve(process.env.BKP_MUSIC);
  if (process.platform === 'linux' && fs.existsSync('/srv/pi-video')) return '/srv/pi-video';
  return path.join(dataDir, 'videos');
}

const PRIVATE = 0o600;

class Config {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'config.json');
    this.data = {};
    this.timer = null;
  }
  // files an older version wrote could be read by every user of the Pi (also the copies set aside)
  // (`bk-player link` run by another user reads nothing here: not its file, nothing is changed)
  lockDown() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter(f => /^config\.json(\.bak|\.tmp|\.damaged-\d+)?$/.test(f)); } catch {}
    for (const f of names) { try { fs.chmodSync(path.join(this.dir, f), PRIVATE); } catch {} }
  }
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.lockDown();
    const read = (f) => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not settings'); return o; };
    const bak = this.file + '.bak';
    const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
    this.note = null;
    if (!fs.existsSync(this.file)) {               // the first start — or the file is gone: the last good copy, if there is one
      try { this.data = read(bak); this.note = { how: 'missing', from: mtime(bak), aside: '' }; } catch { this.data = {}; }
    } else {
      try { this.data = read(this.file); return this.data; }
      catch (e) {
        // there, but another user's (copied here from another Pi): not damaged — nothing is changed, and the player does
        // not start with empty settings
        if (e.code === 'EACCES') throw new Error(`the settings cannot be read: ${this.file} belongs to another user of the Pi. Run:  sudo chown bkplayer: ${this.file}*   and then:  bk-player restart`);
      }
      // a damaged file is kept aside, never silently overwritten
      let aside = this.file + '.damaged-' + Date.now();
      try { fs.renameSync(this.file, aside); } catch { aside = ''; }
      try { this.data = read(bak); this.note = { how: 'bak', from: mtime(bak), aside }; }
      catch { this.data = {}; this.note = { how: 'lost', aside }; }
    }
    if (this.note) {
      const n = this.note, when = n.from ? new Date(n.from).toISOString() : '';
      console.error(n.how === 'lost' ? `config.json was damaged and there was no good copy of it: the player starts with empty settings${n.aside ? ` (the damaged file: ${n.aside})` : ''}`
        : `config.json was ${n.how === 'missing' ? 'missing' : 'damaged'}: the last good copy (config.json.bak, ${when}) is in use${n.aside ? ` (the damaged file: ${n.aside})` : ''}`);
    }
    return this.data;
  }
  get(k, d) { return this.data[k] === undefined ? d : this.data[k]; }
  set(partial) { Object.assign(this.data, partial); this.saveSoon(); }
  saveSoon(ms = 400) { clearTimeout(this.timer); this.timer = setTimeout(() => this.saveNow(), ms); }
  // a restore from a backup: this becomes the settings file, and nothing is saved over it any more (the player
  // restarts at once and reads it)
  replaceAndFreeze(data) {
    clearTimeout(this.timer); this.timer = null;
    this.frozen = true;
    fs.mkdirSync(this.dir, { recursive: true });
    this.write(JSON.stringify(data, null, 1));
  }
  // the .tmp file, flushed to the card, then put in place (a power cut leaves the old file or the new one, never half
  // of one); the file in place before it — a good one: read at start-up or flushed when written — becomes the .bak
  write(json) {
    const tmp = this.file + '.tmp';
    const fd = fs.openSync(tmp, 'w', PRIVATE);
    try { fs.fchmodSync(fd, PRIVATE); fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (Date.now() - (this.bakAt || 0) > 600000) {
      this.bakAt = Date.now();
      try { if (fs.existsSync(this.file)) { fs.copyFileSync(this.file, this.file + '.bak'); fs.chmodSync(this.file + '.bak', PRIVATE); } } catch {}
    }
    fs.renameSync(tmp, this.file);
  }
  saveNow() {
    clearTimeout(this.timer); this.timer = null;
    if (this.frozen) return;
    try {
      const json = JSON.stringify(this.data, null, 1);
      if (json === this.written) return;          // nothing changed: the memory card is not written
      fs.mkdirSync(this.dir, { recursive: true });
      this.write(json);
      this.written = json;
    } catch (e) { console.error('config save failed:', e.message); }
  }
}

module.exports = { Config, defaultDataDir, defaultMusicDir };
