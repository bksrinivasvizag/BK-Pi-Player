// YouTube links (sound only) with the free yt-dlp tool — the desktop app's youtube.js without Electron.
// yt-dlp is fetched from its official GitHub releases the first time (checked against the release's SHA-256
// list) and updated once a day, because YouTube changes often. YouTube needs a JavaScript engine to unlock
// videos: the Node.js that runs this server is lent to yt-dlp for that.
//
// Saving (Download / Save only): one download at a time, into the YouTube save folder. When that folder is
// not reachable (NAS switched off, pendrive pulled out) the file is kept on the Pi (<data>/pending) — it can
// play at once — and is moved to the save folder by itself as soon as the folder is reachable again.
//
// Also on the NAS (Settings › YouTube): each finished download is copied (or moved) from the save folder to a
// NAS folder. A NAS that is off: the file waits in the save folder and goes over by itself when the NAS is back.
const { EventEmitter } = require('events');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { spawn } = require('child_process');
const { ytWatch, withTimeout, isInside } = require('./util');
const media = require('./media');

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const ASSET = process.platform === 'win32' ? 'yt-dlp.exe'
  : process.platform === 'darwin' ? 'yt-dlp_macos'
  : process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
const playlistUrl = (id) => `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`;
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };      // (files on the Pi's own card: the tool, the waiting downloads)
// is the file there? — for a file in the save folder or on the NAS: asked off the main thread and with a time limit, so a
// NAS that is off or hangs holds nothing else up (true | false | null: no answer in time)
const fileThere = (p) => withTimeout(fsp.stat(p).then((st) => st.isFile(), () => false), 8000, null);

function explain(err) {
  const line = String(err || '').split(/\r?\n/).map(l => l.trim()).find(l => /^ERROR:/i.test(l)) || String(err || '').trim().split(/\r?\n/).pop() || '';
  const msg = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/i, '');
  if (/private video/i.test(msg)) return 'This video is private';
  if (/(video unavailable|not available|has been removed)/i.test(msg)) return 'This video is not available';
  if (/sign in to confirm your age|age-restricted/i.test(msg)) return 'This video is age-restricted (needs sign-in)';
  if (/sign in to confirm you.re not a bot/i.test(msg)) return 'YouTube is asking for a sign-in check — try again later';
  if (/unable to download|getaddrinfo|network|timed out|connection/i.test(msg)) return 'No connection to YouTube — check the internet';
  if (/ffmpeg|ffprobe|postprocess/i.test(msg)) return 'Converting the sound failed — try “Original sound” in Download quality';
  return msg.slice(0, 200) || 'YouTube did not answer';
}
const SAVE_LIMIT_MS = 3 * 3600000;        // one download (and its conversion to MP3) at the very most
const FIELDS = '%(.{id,title,duration,channel,uploader,live_status,_type,url,playlist_title})j';

class YouTube extends EventEmitter {
  // opts: dataDir, cfg (Config), defaultFolder, runTool (tests), fetch (tests)
  constructor(opts) {
    super();
    this.cfg = opts.cfg;
    this.toolDir = opts.toolDir || path.join(opts.dataDir, 'tools');      // (BK (Pi) Player: shared with the video player's YouTube tool)
    this.pendingDir = path.join(opts.dataDir, 'pending');
    this.defaultFolder = opts.defaultFolder;
    this.fetch = opts.fetch || ((...a) => fetch(...a));
    if (opts.runTool) this.runTool = opts.runTool;
    if (opts.ensure) this.ensure = opts.ensure;
    this.fetching = null;
    this.streams = new Map();
    this.failures = new Map();
    this.saveChain = Promise.resolve();
    this.jobs = [];            // { id, title, mode, state: waiting|saving|done|error|moving, pct, error, file }
    this.tool = null;          // { pct } while yt-dlp itself is being fetched
    this.moveTimer = null;
    this.nasChain = Promise.resolve();
    // is the NAS share of this folder really connected? (app.js asks storage.js; a share that is not mounted
    // must not be filled on the Pi's own card by mistake)
    this.mountedCheck = opts.mountedCheck || (async () => true);
  }
  toolPath() { return process.env.BKP_YTDLP || path.join(this.toolDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'); }
  saveFolder() { return this.cfg.get('ytFolder') || this.defaultFolder; }

  // ---------- the tool ----------
  async download() {
    await fsp.mkdir(this.toolDir, { recursive: true });
    this.tool = { pct: 0 }; this.emit('tool', this.tool);
    const list = await this.fetch(RELEASES + 'SHA2-256SUMS');
    if (!list.ok) throw new Error(`the release's checksum list could not be fetched (${list.status})`);
    const sums = await list.text();
    const line = sums.split(/\r?\n/).find(l => l.trim().split(/\s+/).pop() === ASSET);
    const want = line && line.trim().split(/\s+/)[0].toLowerCase();
    // (as the player's own updates: a download that can't be checked is not installed)
    if (!/^[0-9a-f]{64}$/.test(want || '')) throw new Error('the release lists no checksum for the tool — not installed');
    const res = await this.fetch(RELEASES + ASSET);
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    const total = +res.headers.get('content-length') || 0;
    const chunks = []; let got = 0, lastPct = -1;
    for await (const value of res.body) {
      chunks.push(Buffer.from(value)); got += value.length;
      const pct = total ? Math.floor(got / total * 100) : 0;
      if (pct !== lastPct) { lastPct = pct; this.tool = { pct }; this.emit('tool', this.tool); }
    }
    const buf = Buffer.concat(chunks);
    const have = crypto.createHash('sha256').update(buf).digest('hex');
    if (have !== want) throw new Error('the download was damaged (checksum mismatch)');
    const tmp = this.toolPath() + '.part';
    await fsp.writeFile(tmp, buf, { mode: 0o755 });
    await fsp.rename(tmp, this.toolPath());
    this.cfg.set({ ytChecked: Date.now() });
    this.tool = null; this.emit('tool', null);
  }
  async ensure() {
    if (exists(this.toolPath())) return this.toolPath();
    if (!this.fetching) this.fetching = this.download().catch((e) => { this.tool = null; this.emit('tool', null); throw e; }).finally(() => { this.fetching = null; });
    await this.fetching;
    return this.toolPath();
  }
  commonArgs() {
    const a = ['--no-warnings', '--ignore-config', '--no-colors', '--js-runtimes', `node:${process.execPath}`, '--remote-components', 'ejs:github'];
    if (process.env.BKP_FFMPEG) a.push('--ffmpeg-location', process.env.BKP_FFMPEG);
    return a;
  }
  runTool(args, { onLine, timeout = 120000 } = {}) {
    return new Promise((resolve) => {
      let p;
      try { p = spawn(this.toolPath(), [...this.commonArgs(), ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } }); }
      catch (e) { return resolve({ code: -1, out: '', err: String(e.message || e) }); }
      let out = '', err = '', partial = '';
      let timedOut = false;
      const t = timeout ? setTimeout(() => { timedOut = true; try { p.kill(); } catch {} }, timeout) : null;
      p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
      p.stdout.on('data', d => {
        out += d;
        if (!onLine) return;
        partial += d;
        const lines = partial.split(/\r?\n|\r/); partial = lines.pop();
        for (const l of lines) if (l.trim()) onLine(l.trim());
      });
      p.stderr.on('data', d => { if (err.length < 20000) err += d; });
      const done = (code) => { if (t) clearTimeout(t); if (onLine && partial.trim()) onLine(partial.trim()); resolve({ code, out, err, timedOut }); };
      p.on('close', done);
      p.on('error', (e) => { err += String(e.message || e); done(-1); });
    });
  }

  // ---------- links → videos ----------
  async resolve(links) {
    await this.ensure();
    const r = await this.runTool(['--flat-playlist', '--ignore-errors', '--ignore-no-formats-error', '--skip-download', '-O', FIELDS, ...links], { timeout: 300000 });
    const items = []; let playlist = '';
    for (const l of r.out.split(/\r?\n/)) {
      if (!l.trim().startsWith('{')) continue;
      try {
        const j = JSON.parse(l);
        if (!j.id || !/^[\w-]{11}$/.test(j.id)) continue;
        if (j.playlist_title && !playlist) playlist = j.playlist_title;
        items.push({
          id: j.id, title: j.title || '', duration: +j.duration || 0, channel: j.channel || j.uploader || '',
          live: j.live_status === 'is_live',             // on air now: plays (Stream only) — the Pi's mpv handles live streams
          upcoming: j.live_status === 'is_upcoming',     // a live stream that has not started yet
          unavailable: /^\[(private|deleted) video\]$/i.test(j.title || ''),
        });
      } catch {}
    }
    return { items, playlist, error: items.length ? '' : explain(r.err) };
  }
  resolveVideo(id) { return this.resolve([ytWatch(id)]); }
  // a channel's live page (…/live): what it streams live now → { id, title, channel, live, upcoming } or
  // { error } (not live now: "The channel is not live now")
  async liveNow(url) {
    const r = await this.resolve([url]);
    const v = r.items[0];
    if (!v) return { error: /not (currently )?live|is not live|no live|offline/i.test(r.error || '') ? 'The channel is not live now' : r.error || 'YouTube did not answer' };
    return { id: v.id, title: v.title, channel: v.channel, live: !!v.live, upcoming: !!v.upcoming };
  }
  resolvePlaylist(id) { return this.resolve([playlistUrl(id)]); }

  // ---------- playing: where the sound is ----------
  async stream(id) {
    const c = this.streams.get(id);
    if (c && c.then) return c;
    if (c && c.expires > Date.now()) return c;
    const job = (async () => {
      await this.ensure();
      // a live stream has no file, only an HLS feed: its audio-only feed when YouTube offers one, otherwise a
      // small video feed (mpv plays only the sound)
      const r = await this.runTool(['--no-playlist', '-f', 'bestaudio[protocol=https]/bestaudio[protocol=http]/bestaudio/best[height<=360]/best', '-O', '%(.{url,duration,http_headers,live_status,protocol})j', ytWatch(id)]);
      const line = r.out.split(/\r?\n/).find(l => l.trim().startsWith('{'));
      if (!line) throw new Error(/not (yet )?started|will begin|premieres? in|upcoming/i.test(r.err) ? 'This live stream has not started yet' : explain(r.err));
      const j = JSON.parse(line);
      if (j.live_status === 'is_upcoming') throw new Error('This live stream has not started yet');
      if (!j.url) throw new Error('No sound found for this video');
      const live = j.live_status === 'is_live';
      const exp = +(/[?&]expire=(\d+)/.exec(j.url) || [])[1] || +(/\/expire\/(\d+)/.exec(j.url) || [])[1];
      return {
        url: j.url, headers: j.http_headers || {}, duration: live ? 0 : +j.duration || 0, live,
        // a live stream's address only for a short while: its broadcast may end (YouTube then makes it private and
        // the old address gives no sound, with no error) — a later Play asks YouTube again
        expires: live ? Date.now() + 2 * 60000
          : exp ? Math.min(exp * 1000 - 10 * 60000, Date.now() + 5 * 3600000) : Date.now() + 3 * 3600000,
      };
    })();
    this.streams.set(id, job);
    try { const s = await job; this.streams.set(id, s); return s; }
    catch (e) { this.streams.delete(id); throw e; }
  }
  invalidate(id) { this.streams.delete(id); }
  streamFailed(id, errText) {
    this.invalidate(id);
    const t = String(errText || '');
    const why = /\b403\b|forbidden/i.test(t) ? 'YouTube refused the sound stream (HTTP 403) — try again in a moment'
      : /\b404\b|\b410\b/.test(t) ? 'the sound address had expired'
      : /timed? ?out|connection|network|resolve|getaddrinfo|unreachable/i.test(t) ? 'No connection to YouTube — check the internet'
      : /\b5\d\d\b/.test(t) ? 'YouTube had a server problem — try again in a moment'
      : 'the sound stream stopped';
    this.failures.set(id, { why, at: Date.now() });
    return why;
  }
  lastFailure(id) { const f = this.failures.get(id); return f && Date.now() - f.at < 60000 ? f.why : ''; }

  // ---------- saving the sound ----------
  job(id) { return this.jobs.find(j => j.id === id && j.state !== 'done' && j.state !== 'error'); }
  addJob(id, title, mode) {
    let j = this.job(id);
    if (!j) { j = { id, title: title || 'YouTube video', mode, state: 'waiting', pct: 0 }; this.jobs.push(j); this.emit('job', j); }
    return j;
  }
  clearDone() { this.jobs = this.jobs.filter(j => j.state !== 'done' && j.state !== 'error'); }
  busy() { return this.jobs.filter(j => j.state === 'waiting' || j.state === 'saving').length; }
  save(id, quality, title, mode = 'download', live = false) {
    if (live) {   // a live stream never ends: it can only be streamed
      const j = this.addJob(id, title, mode);
      Object.assign(j, { state: 'error', error: 'A live stream can only be streamed, not saved' }); this.emit('job', j);
      return Promise.resolve({ error: j.error });
    }
    const folder = path.resolve(this.saveFolder());
    const j = this.addJob(id, title, mode);
    const job = this.saveChain.then(() => this.doSave(id, quality, folder, j));
    this.saveChain = job.catch(() => {});
    return job;
  }
  async folderReachable(folder) {
    return withTimeout((async () => {
      if (!(await this.mountedCheck(folder))) return false;
      await fsp.mkdir(folder, { recursive: true });
      await fsp.access(folder, fs.constants.W_OK);
      return true;
    })().catch(() => false), 8000, false);
  }
  async doSave(id, quality, folder, j) {
    const requested = String(quality);
    const original = requested === 'original';
    const kbps = ['128', '192', '256', '320'].includes(requested) ? requested : '192';
    const variant = original ? 'original' : kbps + 'k';
    const key = JSON.stringify([id, variant, folder]);
    const saved = this.cfg.get('ytSaved', {});
    const known = saved[key];
    const finish = (r) => { Object.assign(j, r.error ? { state: 'error', error: r.error } : { state: r.pending ? 'moving' : 'done', pct: 100, file: r.file }); this.emit('job', j); return r; };
    if (known && await fileThere(known)) return finish({ file: known });
    const pend = (this.cfg.get('ytPending', [])).find(p => p.key === key && exists(p.file));
    if (pend) return finish({ file: pend.file, pending: true });
    try { await this.ensure(); } catch (e) { return finish({ error: 'Could not get the YouTube tool: ' + e.message }); }
    const reachable = await this.folderReachable(folder);
    const target = reachable ? folder : this.pendingDir;
    await fsp.mkdir(target, { recursive: true }).catch(() => {});
    j.state = 'saving'; j.pct = 0; this.emit('job', j);
    let file = '';
    const fmt = original ? ['-f', 'bestaudio[ext=m4a]/bestaudio/best', '-x'] : ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', kbps + 'K'];
    const r = await this.runTool(['--no-playlist', ...fmt, '--embed-metadata', '--no-mtime', '--no-overwrites', '--newline', '--progress',
      '--progress-template', 'download:BKP %(progress._percent_str)s',
      '-P', target, '-o', `%(title).150B [%(id)s] [${variant}].%(ext)s`, '--print', 'after_move:BKF %(filepath)j', ytWatch(id)], {
      timeout: SAVE_LIMIT_MS,          // (a download that hangs must not keep the ones after it waiting for ever)
      onLine: (l) => {
        if (l.startsWith('BKP ')) { const pct = parseFloat(l.slice(4)); if (isFinite(pct)) { j.pct = Math.min(99, Math.floor(pct)); this.emit('job', j); } }
        else if (l.startsWith('BKF ')) { try { const f = JSON.parse(l.slice(4)); if (typeof f === 'string') file = f; } catch {} }
      },
    });
    if (r.timedOut) return finish({ error: 'The download took too long and was stopped — try it again' });
    if (r.code !== 0 || !file || !(await fileThere(file))) return finish({ error: r.code !== 0 ? explain(r.err || r.out) : 'Could not identify the saved audio file' });
    if (!reachable) {
      this.cfg.set({ ytPending: [...this.cfg.get('ytPending', []).filter(p => p.file !== file), { file, folder, key }] });
      this.scheduleMoves();
      return finish({ file, pending: true });
    }
    this.cfg.set({ ytSaved: { ...this.cfg.get('ytSaved', {}), [key]: file } });
    return finish({ file });
  }
  // ---- files waiting on the Pi for their save folder ----
  pendingInfo() {
    let bytes = 0; const list = this.cfg.get('ytPending', []);
    for (const p of list) { try { bytes += fs.statSync(p.file).size; } catch {} }
    return { count: list.length, bytes };
  }
  scheduleMoves(ms = 60000) {
    clearTimeout(this.moveTimer);
    if (!this.cfg.get('ytPending', []).length && !this.cfg.get('ytNasTodo', []).length) return;
    this.moveTimer = setTimeout(() => this.movePending().finally(() => this.scheduleMoves()), ms);
    this.moveTimer.unref?.();
  }
  // one at a time: the timer and a NAS that has just come back both ask, and two at once would copy the same songs twice
  movePending() {
    if (!this.moving) this.moving = this.moveNow().finally(() => { this.moving = null; });
    return this.moving;
  }
  async moveNow() {
    const list = this.cfg.get('ytPending', []);
    let moved = 0; const left = [], arrived = [];
    for (const p of list) {
      if (!exists(p.file)) continue;
      if (!(await this.folderReachable(p.folder))) { left.push(p); continue; }
      try {
        let to = path.join(p.folder, path.basename(p.file));
        for (let n = 2; await fileThere(to); n++) to = path.join(p.folder, path.basename(p.file, path.extname(p.file)) + ` (${n})` + path.extname(p.file));
        // (under another name until it is whole: a copy cut off — the NAS went off, a power cut — leaves no half song behind)
        try { await fsp.copyFile(p.file, to + '.part'); await fsp.rename(to + '.part', to); }
        catch (e) { await fsp.unlink(to + '.part').catch(() => {}); throw e; }
        await fsp.unlink(p.file).catch(() => {});
        this.cfg.set({ ytSaved: { ...this.cfg.get('ytSaved', {}), [p.key]: to } });
        for (const jb of this.jobs) if (jb.file === p.file) { jb.file = to; jb.state = 'done'; this.emit('job', jb); }
        this.remember(p.file, to);
        this.emit('moved', { from: p.file, to, folder: p.folder });
        arrived.push(to);
        moved++;
      } catch { left.push(p); }
    }
    if (list.length) this.cfg.set({ ytPending: left });
    // they reached the save folder: now the NAS copy (Settings), and the files that were waiting for the NAS
    await this.toNas(arrived);
    return moved;
  }

  // ---------- also on the NAS: copy or move each download to a NAS folder (Settings › YouTube) ----------
  nasSetting() {
    const folder = this.cfg.get('ytNasFolder') || '';
    const m = this.cfg.get('ytNasMode');
    return { mode: folder && (m === 'copy' || m === 'move') ? m : 'off', folder };
  }
  nasWaiting() { return this.cfg.get('ytNasTodo', []).length; }
  dropNasTodo() { this.cfg.set({ ytNasTodo: [] }); }
  // where a song moved to (playlists and schedules made before the move still find it)
  remember(from, to) {
    const m = { ...this.cfg.get('ytMovedTo', {}) };
    delete m[from]; m[from] = to;
    for (const k of Object.keys(m)) if (m[k] === from) m[k] = to;
    const keys = Object.keys(m);
    for (const k of keys.slice(0, Math.max(0, keys.length - 3000))) delete m[k];
    this.cfg.set({ ytMovedTo: m });
  }
  // (asked without holding the player up: the place may be on a NAS that does not answer)
  async movedTo(p) { const to = this.cfg.get('ytMovedTo', {})[p]; return to && await fileThere(to) ? to : null; }
  // files that have just reached the save folder go to the NAS folder too (and those still waiting for it)
  // announce: say so on the pages even when nothing could go yet (the NAS is off)
  async toNas(files = [], announce = !!files.length) {
    if (this.nasSetting().mode === 'off') return null;
    const save = path.resolve(this.saveFolder());
    const inSave = files.filter(f => f && path.resolve(path.dirname(f)) === save);
    const there = await Promise.all(inSave.map(fileThere));
    return this.nasQueue(inSave.filter((f, i) => there[i] !== false), announce);      // (no answer in time: doNas looks again)
  }
  // files that are in the save folder: on the list for the NAS, and the copying is asked for
  nasQueue(files, announce) {
    const { mode, folder } = this.nasSetting();
    if (mode === 'off') return Promise.resolve(null);
    const todo = this.cfg.get('ytNasTodo', []);
    const add = files.filter(f => !todo.some(t => t.file === f))
      .map(f => ({ file: f, folder, mode }));
    if (add.length) this.cfg.set({ ytNasTodo: [...todo, ...add] });
    if (!add.length && !todo.length) return Promise.resolve(null);
    const job = this.nasChain.then(() => this.doNas(announce));
    this.nasChain = job.catch(() => {});
    return job;
  }
  // the songs already in the save folder (Settings › "Copy / Move the songs already saved")
  async nasExisting() {
    const { mode, folder } = this.nasSetting();
    if (mode === 'off') return { error: 'Choose Copy or Move and the NAS folder first' };
    if (this.busy()) return { error: 'Wait until the YouTube downloads have finished' };
    const save = path.resolve(this.saveFolder());
    let names = [];
    try { names = (await withTimeout(fsp.readdir(save, { withFileTypes: true }), 8000, [])).filter(d => d.isFile() && media.isMedia(d.name)).map(d => path.join(save, d.name)); } catch {}
    if (!names.length) return { count: 0, mode, folder };
    this.nasQueue(names, true);
    return { count: names.length, mode, folder };
  }
  async copyInto(file, folder) {
    const base = path.basename(file), ext = path.extname(base), stem = path.basename(base, ext);
    const size = (await fsp.stat(file)).size;
    let to = path.join(folder, base);
    for (let n = 2; ; n++) {
      let st = null; try { st = await fsp.stat(to); } catch {}
      if (!st) break;
      if (st.isFile() && st.size === size) return to;      // already there (copied before)
      to = path.join(folder, `${stem} (${n})${ext}`);
    }
    const part = to + '.part';
    try { await fsp.copyFile(file, part); await fsp.rename(part, to); }
    catch (e) { await fsp.unlink(part).catch(() => {}); throw e; }
    return to;
  }
  async doNas(announce) {
    const list = this.cfg.get('ytNasTodo', []);
    const r = { copied: 0, moved: 0, waiting: 0, failed: 0, folder: '', last: '', announce };
    const left = [], reach = new Map();
    // is a waiting song still wanted? (switched off, or another NAS folder chosen, while this runs: no — the run that
    // has begun does not go on moving songs the setting no longer asks for)
    const wanted = (t) => { const s = this.nasSetting(); return s.mode !== 'off' && s.folder === t.folder; };
    for (const t of list) {
      if (!wanted(t)) continue;
      const there = await fileThere(t.file);
      if (there === false || isInside(t.file, t.folder)) continue;     // gone, or already in that folder
      if (there === null) { left.push(t); r.waiting++; continue; }     // (the save folder does not answer now: later)
      if (!reach.has(t.folder)) reach.set(t.folder, await this.folderReachable(t.folder));
      if (!reach.get(t.folder)) { left.push(t); r.waiting++; continue; }
      try {
        const to = await this.copyInto(t.file, t.folder);
        // (asked again after the copy: switched to Copy or Off meanwhile — the song stays in the save folder too)
        if (t.mode === 'move' && wanted(t) && this.nasSetting().mode === 'move') {
          await fsp.unlink(t.file);
          const saved = { ...this.cfg.get('ytSaved', {}) };
          for (const k of Object.keys(saved)) if (saved[k] === t.file) saved[k] = to;
          this.cfg.set({ ytSaved: saved });
          for (const jb of this.jobs) if (jb.file === t.file) { jb.file = to; this.emit('job', jb); }
          this.remember(t.file, to);
          this.emit('moved', { from: t.file, to, folder: t.folder, quiet: true });
          r.moved++;
        } else r.copied++;
        r.folder = t.folder; r.last = to;
      } catch {
        r.failed++;
        if ((t.tries || 0) < 5) left.push({ ...t, tries: (t.tries || 0) + 1 });
      }
    }
    // files added while this ran wait for the next run (it is already queued)
    const now = this.cfg.get('ytNasTodo', []), still = left.filter(wanted);      // (the ones no longer wanted are not put back)
    this.cfg.set({ ytNasTodo: [...still, ...now.filter(t => !list.some(o => o.file === t.file && o.folder === t.folder))] });
    if (!r.folder) r.folder = (list[0] || {}).folder || '';
    if (still.length) this.scheduleMoves();
    if (r.copied || r.moved || r.failed || (announce && r.waiting)) this.emit('nas', r);
    return r;
  }

  // ---------- the tool's version and updates ----------
  async version() {
    if (!exists(this.toolPath())) return '';
    const r = await this.runTool(['--version'], { timeout: 30000 });
    return (r.out.trim().split(/\r?\n/).pop() || '').trim();
  }
  async update() {
    if (!exists(this.toolPath())) { await this.ensure(); return this.version(); }
    await this.runTool(['-U'], { timeout: 180000 });
    this.cfg.set({ ytChecked: Date.now() });
    return this.version();
  }
  autoUpdate() {
    if (process.env.BKP_YTDLP || !exists(this.toolPath())) return;
    if (this.cfg.get('ytAuto') === false) return;           // Settings › YouTube › "Update automatically" is off
    if (Date.now() - (this.cfg.get('ytChecked') || 0) < 20 * 3600000) return;
    setTimeout(() => { this.update().catch(() => {}); }, 30000).unref?.();
  }
}

module.exports = { YouTube, explain };
