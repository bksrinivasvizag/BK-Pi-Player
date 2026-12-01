// Settings, queue, favourites… kept in <data>/config.json (written atomically, a moment after each change).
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

class Config {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'config.json');
    this.data = {};
    this.timer = null;
  }
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; }
    catch (e) {
      this.data = {};
      // a damaged file is kept aside, never silently overwritten
      if (e.code !== 'ENOENT') { try { fs.copyFileSync(this.file, this.file + '.damaged-' + Date.now()); } catch {} }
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
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(data, null, 1));
    fs.renameSync(this.file + '.tmp', this.file);
  }
  saveNow() {
    clearTimeout(this.timer); this.timer = null;
    if (this.frozen) return;
    try {
      const json = JSON.stringify(this.data, null, 1);
      if (json === this.written) return;          // nothing changed: the memory card is not written
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file + '.tmp', json);
      fs.renameSync(this.file + '.tmp', this.file);
      this.written = json;
    } catch (e) { console.error('config save failed:', e.message); }
  }
}

module.exports = { Config, defaultDataDir, defaultMusicDir };
