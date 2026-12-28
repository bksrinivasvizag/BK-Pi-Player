// The song playing now, as text — for OBS and other programs (Settings; off at first).
//   GET /audio/api/now.txt?k=KEY    the words, as plain text
//   GET /audio/api/now.html?k=KEY   the same words as a small page that keeps itself up to date (an OBS "Browser" source)
// and, with a folder chosen, the file "Now playing.txt" in it (an OBS "Text" source reads a file — from the NAS).
// "It says" may hold {song} (the song's name), {next} (the song after it), {folder} (its folder) and {start} (the time
// it started); "When nothing plays" is said while nothing plays. Saved as nowOut { on, text, idle, folder }.
// When the player closes (stopped, restarted, the Pi shuts down) the file gets the "nothing plays" words: an OBS text
// source must not go on showing the last song.
const fsp = require('fs').promises;
const path = require('path');
const { withTimeout } = require('./util');

const FILE_NAME = 'Now playing.txt';
const PLACES = ['{song}', '{next}', '{folder}', '{start}'];
const EXAMPLE = 'Now: {song} · Next: {next}';
const CLOSE_MS = 2000;            // the player closes: the file's last words are waited for this long at most
const pad = (n) => String(n).padStart(2, '0');
// one line of at most 200 characters (a line break would break an OBS text line)
const line = (v) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200);

function clean(x) {
  x = x && typeof x === 'object' ? x : {};
  return { on: x.on === true, text: line(x.text).trim() || '{song}', idle: line(x.idle), folder: typeof x.folder === 'string' ? x.folder : '' };
}

class NowText {
  // o: { cfg, player, allowed(p) → may a file go there, log(msg), toast(msg, error), now() (ms), writeFile, closeMs (tests) }
  constructor(o) {
    this.o = o; this.cfg = o.cfg; this.player = o.player;
    this.now = o.now || (() => Date.now());
    this.writeFile = o.writeFile || ((f, text) => fsp.writeFile(f, text, 'utf8'));
    this.timer = null; this.last = null; this.busy = false; this.again = false; this.bad = ''; this.said = false;
    this.closing = null; this.idleDone = null;      // the player closes: the promise of the file's last words, and its end
    this.onChange = () => this.soon();
    if (this.player && this.player.on) this.player.on('change', this.onChange);
  }
  settings() { return clean(this.cfg.get('nowOut', null)); }
  file(s = this.settings()) { return s.folder ? path.join(s.folder, FILE_NAME) : ''; }
  // the words at this moment
  words(s = this.settings()) {
    const P = this.player, S = P.S, gm = P.gapMus && P.gapMus.playing ? P.gapMus : null, t = gm ? gm.t : S.queue[S.current];      // (gm: music fills the silence — its song is what plays, the entry that waits comes next)
    const on = !!t && !P.phone && !!(gm || P.playing || (P.loading && P.wantPlay) || P.reconnecting);
    if (!on) return s.idle;
    let n = null;
    if (gm) n = S.queue[S.current];
    else if (!(S.shuffle && !t.ff)) { try { const j = P.nextIndex(true, true); n = j >= 0 ? S.queue[j] : P.atWaited ? P.atWaited() : null; } catch {} }      // (at random: the next one is not known yet)
    const at = new Date(gm ? gm.at || this.now() : P.plogCur && P.plogCur.t === t ? P.plogCur.at : this.now()), hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    const name = (e) => (e ? e.name || (e.yt ? 'YouTube video' : '') : '');
    const v = { song: name(t), next: name(n), folder: t.yt ? 'YouTube' : t.rel ? String(t.rel).split(/[\\/]/).filter(Boolean).pop() || '' : t.rootName || '',
      start: P.hmShow ? P.hmShow(hm) : hm };
    return s.text.replace(/\{(song|next|folder|start)\}/gi, (_m, k) => v[k.toLowerCase()]).slice(0, 2000);
  }
  // what the pages are told (nowOut, nowOutSet)
  info() {
    const s = this.settings();
    return { ok: true, settings: s, words: this.words(s), path: '/audio/api/now.txt', page: '/audio/api/now.html', file: this.file(s), fileName: FILE_NAME,
      bad: this.bad, example: EXAMPLE, places: PLACES };
  }
  // p: any of { on, text, idle, folder ('' = no file) }
  async set(p) {
    p = p && typeof p === 'object' ? p : {};
    const cur = this.settings(), next = clean({ ...cur, ...p });
    if (p.on !== undefined) next.on = p.on === true || p.on === 1 || p.on === 'true';
    if (p.folder !== undefined && p.folder !== null && String(p.folder) !== '') {
      const f = String(p.folder);
      if (!path.isAbsolute(f) || !this.o.allowed || !this.o.allowed(path.resolve(f))) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const there = await withTimeout(fsp.stat(f).then((st) => st.isDirectory(), () => false), 8000, false);
      if (!there) return { ok: false, error: 'That folder was not found' };
      next.folder = path.resolve(f);
    } else if (p.folder !== undefined) next.folder = '';
    // turned off, or another place for the file: the old file is left empty (OBS shows nothing old)
    const old = cur.on ? this.file(cur) : '';
    if (old && old !== (next.on ? this.file(next) : '')) this.put(old, '');
    this.cfg.set({ nowOut: next }); this.cfg.saveSoon();
    if (!next.on || !next.folder) { this.bad = ''; this.said = false; }
    this.last = null;
    this.write();
    const msg = next.on && !cur.on ? 'The song playing now is given as text' : !next.on && cur.on ? 'Now-playing text: off' : '';
    return { ...this.info(), ...(msg ? { msg } : {}) };
  }
  // (a moment later: between two songs the player stops for an instant, and the file should not go empty then)
  soon() {
    if (this.timer || this.closing) return;
    const s = this.settings(); if (!s.on || !s.folder) return;
    this.timer = setTimeout(() => { this.timer = null; this.write(); }, 400);
    this.timer.unref?.();
  }
  write() {
    if (this.closing) return;
    const s = this.settings(); if (!s.on || !s.folder) return;
    let w; try { w = this.words(s); } catch { return; }
    if (w === this.last) return;
    this.last = w; this.put(this.file(s), w);
  }
  // one write at a time (a NAS that hangs never piles them up): the newest words win
  put(file, text) {
    if (this.busy) { this.again = { file, text }; return; }
    this.busy = true;
    withTimeout(Promise.resolve().then(() => this.writeFile(file, text)).then(() => '', (err) => String((err && err.message) || err)), 15000, 'the folder does not answer').then((bad) => {
      this.busy = false;
      const cur = this.settings();
      if (file === this.file(cur) && cur.on) {
        this.bad = bad ? `The file could not be written: ${bad}` : '';
        // (while the player closes it is only noted: no page is left to be told)
        if (bad && !this.said) { this.said = true; this.last = null; if (!this.closing) { try { this.o.toast?.(`Now-playing text: the file could not be written (${bad})`, true); } catch {} } this.o.log?.(`now-playing text: ${file}: ${bad}`); }
        if (!bad) this.said = false;
      }
      const a = this.again; this.again = false;
      if (a) this.put(a.file, a.text);
      else if (this.idleDone) { const done = this.idleDone; this.idleDone = null; done(!bad); }
    });
  }
  // the page for an OBS "Browser" source: it asks for the words every second (the text is never read as HTML)
  page() {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Now playing</title>
<style>html,body{margin:0;background:transparent;overflow:hidden}#now{font:600 48px sans-serif;color:#fff;white-space:pre-wrap;padding:.1em .2em}</style></head>
<body><div id="now"></div><script>
var el=document.getElementById('now'),u='now.txt'+location.search;
function ask(){fetch(u,{cache:'no-store'}).then(function(r){return r.ok?r.text():''}).then(function(t){if(el.textContent!==t)el.textContent=t}).catch(function(){})}
ask();setInterval(ask,1000);
</script></body></html>`;
  }
  // The player closes (the app is stopped or restarted, the Pi restarts or shuts down): nothing more is written for the
  // songs, and the file gets the "nothing plays" words — after a write that is still on its way, so that the last song
  // does not land on top of them. → a promise: true — written · false — not on, no file, it could not be written, or
  // the folder did not answer in 2 seconds (a NAS that hangs does not hold up the exit; its write is left behind).
  close() {
    clearTimeout(this.timer); this.timer = null;
    if (this.player && this.player.removeListener) this.player.removeListener('change', this.onChange);
    if (this.closing) return this.closing;
    let s = null; try { s = this.settings(); } catch {}
    if (!s || !s.on || !s.folder) return (this.closing = Promise.resolve(false));
    this.last = s.idle;
    this.closing = withTimeout(new Promise((done) => { this.idleDone = done; this.put(this.file(s), s.idle); }), this.o.closeMs || CLOSE_MS, false);
    return this.closing;
  }
}

// the requests: nowOut (read), nowOutSet (change — locked like Settings)
function nowHandlers(now) {
  return {
    nowOut() { return now.info(); },
    async nowOutSet(p) { return now.set(p); },
  };
}
const NOW_LOCKED = ['nowOutSet'];

module.exports = { NowText, nowHandlers, NOW_LOCKED, FILE_NAME, PLACES, EXAMPLE, CLOSE_MS, clean };
