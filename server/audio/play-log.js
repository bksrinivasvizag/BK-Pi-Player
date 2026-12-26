// The Play log and the Schedule log: plain text files (one per month, in "Play log" / "Schedule log" in the player's
// data folder) for people to read. The Play log says what played and why it ended (the player writes it); the
// Schedule log says what each schedule did — when it started and ended, each song played (from–to) or skipped (and
// why), songs skipped beforehand in "Coming up", times skipped. The same files as the BK Audio Player (Windows).
const fs = require('fs'), fsp = fs.promises, path = require('path');

const pad = (n) => String(n).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const KEEP_MONTHS = 24;

function clock(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function dayKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function dayTitle(d) { return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; }
// 3:48, 1:02:05
function len(secs) {
  secs = Math.max(0, Math.round(+secs || 0));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

class PlayLog {
  constructor(dir, now = () => new Date()) {
    this.dir = dir; this.now = now;
    this.lastDay = null;             // the day of the last line written (a header when it changes)
    this.chain = Promise.resolve();
  }
  fileFor(d) { return path.join(this.dir, `${d.getFullYear()}-${pad(d.getMonth() + 1)}.txt`); }
  file() { return this.fileFor(this.now()); }
  // lines: strings; each gets the time in front (an indented line is a detail of the line above it)
  write(lines) {
    const at = this.now();
    lines = (Array.isArray(lines) ? lines : [lines]).filter(Boolean).map(l => String(l).replace(/[\r\n]+/g, ' '));
    if (!lines.length) return this.chain;
    this.chain = this.chain.then(async () => {
      await fsp.mkdir(this.dir, { recursive: true });
      const f = this.fileFor(at);
      if (this.lastDay === null || this.lastFile !== f) { this.lastDay = await this.lastDayIn(f); this.lastFile = f; }   // (a new month: its own file, no blank line first)
      let text = '';
      if (this.lastDay !== dayKey(at)) { text += `${this.lastDay ? '\n' : ''}──────── ${dayTitle(at)} ────────\n`; this.lastDay = dayKey(at); }
      text += lines.map(l => `${clock(at)}  ${l}\n`).join('');
      await fsp.appendFile(f, text, 'utf8');
    }).catch(() => {});
    return this.chain;
  }
  // the lines written so far have reached the file (the player closes: its last lines — the song that was playing, what
  // the recorders saved — are not lost with it). Waited for `ms` at most: a card that does not answer holds nothing up.
  done(ms = 2000) {
    let t;
    return Promise.race([this.chain, new Promise((res) => { t = setTimeout(res, ms); })]).finally(() => clearTimeout(t));
  }
  // the last day header in a file (read from its end)
  async lastDayIn(f) {
    try {
      const st = await fsp.stat(f), size = Math.min(st.size, 64 * 1024);
      const fh = await fsp.open(f, 'r');
      try {
        const buf = Buffer.alloc(size);
        await fh.read(buf, 0, size, st.size - size);
        const heads = [...buf.toString('utf8').matchAll(/──── \w+ (\d+) (\w+) (\d{4}) ────/g)];
        const h = heads[heads.length - 1];
        if (!h) return '';
        return `${h[3]}-${pad(MONTHS.indexOf(h[2]) + 1)}-${pad(+h[1])}`;
      } finally { await fh.close(); }
    } catch { return ''; }
  }
  // the last lines (this month's file and the one before), oldest first
  async recent(maxLines = 1500) {
    await this.chain;
    const n = this.now(), prev = new Date(n.getFullYear(), n.getMonth() - 1, 1);
    let lines = [];
    for (const f of [this.fileFor(prev), this.fileFor(n)]) {
      try { lines = lines.concat((await fsp.readFile(f, 'utf8')).split(/\r?\n/)); } catch {}
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.slice(-maxLines);
  }
  // files older than two years are removed
  async prune() {
    try {
      const n = this.now(), o = new Date(n.getFullYear(), n.getMonth() - KEEP_MONTHS, 1), oldest = `${o.getFullYear()}-${pad(o.getMonth() + 1)}`;
      for (const f of await fsp.readdir(this.dir)) if (/^\d{4}-\d{2}\.txt$/.test(f) && f.slice(0, 7) < oldest) await fsp.unlink(path.join(this.dir, f)).catch(() => {});
    } catch {}
  }
}

// The two logs of the audio player, in its data folder: { play, sched } (old files pruned now)
function makeLogs(dataDir, now) {
  const play = new PlayLog(path.join(dataDir, 'Play log'), now), sched = new PlayLog(path.join(dataDir, 'Schedule log'), now);
  play.prune(); sched.prune();
  return { play, sched };
}

module.exports = { PlayLog, ScheduleLog: PlayLog, makeLogs, len, KEEP_MONTHS };
