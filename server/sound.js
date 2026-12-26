// The Pi's sound cards, for the TV's sound choice (Settings › TV screen › Sound): the TV itself through HDMI
// (vc4hdmi0 / vc4hdmi1), a USB card, the headphone jack. Asked from mpv (`--audio-device=help`) and kept for a
// while; `list` is what the TV screen reads (always at once), `refresh()` looks again when the cards change.
const { spawn } = require('child_process');
const fs = require('fs');

function parseDeviceHelp(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s+'([^']+)'\s+\((.*)\)\s*$/.exec(line);
    if (m) out.push({ id: m[1], label: m[2] });
  }
  return out;
}

class SoundCards {
  // opts: mpvPath, cardsFile (/proc/asound/cards), run (tests: () → Promise<[{ id, label }]>), enabled (false: no cards, e.g. on a PC)
  constructor(opts = {}) {
    this.mpvPath = opts.mpvPath || process.env.BKP_MPV || 'mpv';
    this.cardsFile = opts.cardsFile || '/proc/asound/cards';
    this.run = opts.run || null;
    this.enabled = opts.enabled !== undefined ? opts.enabled : process.platform === 'linux';
    this.list = [];
    this.sig = null; this.at = 0;
    this.onChange = () => {};
  }
  cardsSig() { try { return fs.readFileSync(this.cardsFile, 'utf8'); } catch { return ''; } }
  help() {
    if (this.run) return this.run();
    return new Promise((resolve) => {
      let out = '', p;
      try { p = spawn(this.mpvPath, ['--no-config', '--ao=alsa', '--audio-device=help'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { return resolve([]); }
      const t = setTimeout(() => { try { p.kill(); } catch {} }, 8000);
      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', () => { clearTimeout(t); resolve([]); });
      p.on('close', () => { clearTimeout(t); resolve(parseDeviceHelp(out)); });
    });
  }
  // looks again only when the list of cards changed (or `force`)
  async refresh(force = false) {
    if (!this.enabled && !this.run) return this.list;
    const sig = this.cardsSig();
    // (no card found: looked at again — mpv may not have been ready — but once a minute, not every 10 seconds)
    if (!force && sig === this.sig && (this.list.length || Date.now() - this.at < 60000)) return this.list;
    // one entry per card (the first device type mpv lists for it, e.g. "alsa/default:CARD=vc4hdmi0")
    const list = (await this.help()).filter(d => /CARD=/.test(d.id));
    const seen = new Set();
    const uniq = list.filter(d => { const m = /CARD=([^,]+)/.exec(d.id); const k = m ? m[1] : d.id; if (seen.has(k)) return false; seen.add(k); return true; });
    this.sig = sig; this.at = Date.now();
    const changed = JSON.stringify(uniq) !== JSON.stringify(this.list);
    this.list = uniq;
    if (changed) this.onChange();
    return this.list;
  }
  start() {
    this.refresh().catch(() => {});
    this.timer = setInterval(() => this.refresh().catch(() => {}), 10000);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); }
}

module.exports = { SoundCards, parseDeviceHelp };
