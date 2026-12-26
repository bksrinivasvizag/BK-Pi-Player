// The web server: the pages (web/ = the desktop-style player, phone/ = the phone remote), live updates (SSE),
// requests (/api/q/<name>), Stream Deck / Companion commands (/api/<cmd>), library download, song upload.
// Same addresses and key rules as the desktop app's remote.js.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const media = require('./media');
const { isInside } = require('./util');
const playReport = require('./play-report');
const { FIRST_KEY } = require('../first-key');

const COMMANDS = ['playpause', 'play', 'pause', 'next', 'prev', 'stop', 'fade', 'volup', 'voldown', 'mute', 'shuffle', 'loop', 'stopeach', 'volume', 'seek', 'jump',
  // TV screen: the picture of the day · the default picture · black · black ⇄ picture · the start screen
  'tvauto', 'tvdefault', 'tvblank', 'tvtoggle', 'tvstart',
  'btback',                 // Bluetooth: back to the player (the phone playing through the Pi is disconnected)
  'announce'];              // the announcement button (when it is turned on): the music lowered ⇄ back
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const UPLOAD_LIMIT = 4 * 1024 ** 3;

// ctx: { player, library, storage, handlers, runCommand, getKey, webDir, phoneDir, iconFile, log, lock (lock.js), logs (play-log.js), recorder (recorder.js) }
// requests that only read (the Recorder's meters ask 8 times a second): no state is pushed to the pages after them
const READ_ONLY = new Set(['recLevels', 'recInfo', 'recInputs', 'recFiles', 'recSchedList', 'lockState', 'lockKeep', 'stopAtList', 'playLogMonths', 'durWant', 'wave', 'levels', 'nowOut', 'printLog', 'printHead', 'rackInfo', 'rackLevels', 'rackFiles']);
function createServer(ctx) {
  const clients = new Set();
  let lastJSON = '', pushTimer = null, pushAt = 0;
  // netPending: a change of the Pi's address that still goes back by itself (Settings › Network)
  const state = () => ({ ...ctx.player.state(), sv: ctx.storage ? ctx.storage.version : 0, pd: ctx.pendrive ? ctx.pendrive.list() : [], pdAuto: ctx.pendrive ? ctx.pendrive.auto() : false, netPending: ctx.system ? ctx.system.pending() : null,
    backup: ctx.backup ? ctx.backup.brief() : null,        // a backup / SD card image running: { busy, image:{ pct, step } }
    lock: ctx.lock ? { on: ctx.lock.active() } : null,       // the operator lock is on (the pages' padlock follows it)
    rack: ctx.rack ? ctx.rack.brief() : null,                // Recorders 1, 2 and 3 (rec-rack.js): [{ n, use, name, on, secs, file, until, state, bad … }]
    keyFirst: ctx.getKey() === FIRST_KEY,                    // the remote key is still the one every new install has: the pages say so
    tv: ctx.tv ? ctx.tv.brief() : null,                     // TV screen: { on, what, name, held, shown, error, v }
    // no internet time (and no clock chip): the pages ask to set the Pi's clock from the phone / computer
    clockWait: ctx.tv ? ctx.tv.clockWaiting() : false,
    bt: ctx.bt ? ctx.bt.brief() : null });                   // Bluetooth: { on, phone:{ name }|null, visible (s left), v }

  function broadcast(event, data) {
    if (!clients.size) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) { try { c.write(msg); } catch {} }
  }
  function pushState(now) {
    const due = Date.now() + (now ? 60 : 900);
    if (pushTimer && pushAt <= due) return;
    clearTimeout(pushTimer);
    pushAt = due;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      let s; try { s = state(); } catch (e) { ctx.log?.(`state failed: ${e.message}`); return; }
      const json = JSON.stringify(s);
      if (json === lastJSON) return;
      lastJSON = json;
      if (clients.size) broadcast('state', s);
    }, Math.max(0, due - Date.now()));
  }
  ctx.player.on('change', () => pushState(true));
  ctx.player.on('toast', (t) => broadcast('toast', t));
  ctx.player.on('yt', (j) => broadcast('yt', j));
  ctx.player.on('dur', (d) => broadcast('dur', d));            // a length for the Songs list (durWant)
  ctx.library.on('change', () => pushState(true));
  ctx.storage?.on('change', () => pushState(true));
  ctx.tv?.on('change', () => pushState(true));
  ctx.bt?.on('change', () => pushState(true));
  const tick = setInterval(() => pushState(false), 1000);   // position, timers

  function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...extra });      // (Referrer-Policy: a page's address carries the remote key — it is told to the Pi only, never to another site)
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
  function readBody(req, limit = 6e6) {
    return new Promise((resolve) => {
      let size = 0; const parts = [];
      req.on('data', (d) => { size += d.length; if (size > limit) { req.destroy(); resolve(null); } else parts.push(d); });
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      req.on('error', () => resolve(null));
    });
  }
  // the pages' own files: kept in memory (read again when changed). They are read on the main thread from the
  // Pi's own card, never queued behind file reads on a NAS that hangs — so the page always opens.
  const staticCache = new Map();     // file → { mtime, body }
  function serveStatic(res, dir, rel) {
    const file = path.resolve(dir, '.' + path.posix.normalize('/' + rel));
    if (!isInside(file, dir)) return send(res, 404, 'not found', 'text/plain');
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return serveStatic(res, dir, path.posix.join(rel, 'index.html'));
      let c = staticCache.get(file);
      if (!c || c.mtime !== st.mtimeMs) { c = { mtime: st.mtimeMs, body: fs.readFileSync(file) }; if (c.body.length < 4e6) staticCache.set(file, c); }
      return send(res, 200, c.body, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
    } catch { return send(res, 404, 'not found', 'text/plain'); }
  }
  async function upload(req, res, url) {
    const dir = url.searchParams.get('dir') || '', name = path.basename(String(url.searchParams.get('name') || ''));
    if (!ctx.allowed(dir)) return send(res, 403, { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' });
    if (!name || name.startsWith('.') || !media.isMedia(name)) return send(res, 400, { ok: false, error: 'Only songs and video files can be uploaded' });
    if (+req.headers['content-length'] > UPLOAD_LIMIT) return send(res, 413, { ok: false, error: 'That file is too big' });
    try { if (!(await fsp.stat(dir)).isDirectory()) throw new Error(); } catch { return send(res, 404, { ok: false, error: 'That folder was not found' }); }
    let target = path.join(dir, name);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, path.basename(name, path.extname(name)) + ` (${n})` + path.extname(name));
    const tmp = path.join(dir, `.${path.basename(target)}.uploading`);
    let size = 0, failed = false;
    const out = fs.createWriteStream(tmp);
    req.on('data', (d) => { size += d.length; if (size > UPLOAD_LIMIT && !failed) { failed = true; req.destroy(); } });
    req.pipe(out);
    out.on('error', () => { failed = true; });
    await new Promise((r) => { out.on('close', r); req.on('aborted', () => { failed = true; out.destroy(); }); });
    if (failed || req.aborted) { await fsp.unlink(tmp).catch(() => {}); return send(res, 500, { ok: false, error: 'The upload did not finish' }); }
    await fsp.rename(tmp, target);
    const lib = ctx.library.folders.find(f => isInside(target, f.path));
    if (lib && !lib.scanning) ctx.library.scan(lib);
    return send(res, 200, { ok: true, path: target, name: path.basename(target) });
  }
  // Settings › TV screen: a picture for a date (?date=YYYY-MM-DD), the default picture (?date=default), or one
  // already named after its date. It replaces that day's picture.
  // A video (?kind=video): for a day of every month (?date=day:27), a date, the default (?date=default) or its own
  // name (?date=custom); it replaces that day's video. Kept in the videos folder.
  // The slideshow (?kind=slide: a picture; ?kind=music: its background music): kept with its own name in its folder.
  async function tvUpload(req, res, url) {
    const tv = ctx.tv, T = require('./tv');
    const k = url.searchParams.get('kind') || '';
    const video = k === 'video', slide = k === 'slide', music = k === 'music';
    const LIMIT = video ? T.VIDEO_LIMIT : music ? T.MUSIC_LIMIT : T.UPLOAD_LIMIT;
    const looks = video ? T.looksLikeVideo : music ? T.looksLikeMusic : T.looksLikePicture;
    const kind = video ? 'video' : music ? 'music file' : 'picture';
    const name = url.searchParams.get('name'), date = url.searchParams.get('date') || '';
    const t = video ? tv.targetVideo(name, date) : slide ? tv.targetSlide(name) : music ? tv.targetMusic(name) : tv.target(name, date);
    if (t.error) return send(res, 400, { ok: false, error: t.error });
    if (+req.headers['content-length'] > LIMIT) return send(res, 413, { ok: false, error: video ? 'That video is too big (2 GB at most)' : music ? 'That music file is too big (300 MB at most)' : 'That picture is too big (60 MB at most)' });
    const dir = video ? tv.videoFolder : slide ? tv.slideFolder : music ? tv.musicFolder : tv.folder;
    await fsp.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${t.name}.uploading`);
    let size = 0, failed = false;
    const out = fs.createWriteStream(tmp);
    req.on('data', (d) => { size += d.length; if (size > LIMIT && !failed) { failed = true; req.destroy(); } });
    req.pipe(out);
    out.on('error', () => { failed = true; });
    await new Promise((r) => { out.on('close', r); req.on('aborted', () => { failed = true; out.destroy(); }); });
    if (failed || req.aborted) { await fsp.unlink(tmp).catch(() => {}); return send(res, 500, { ok: false, error: 'The upload did not finish' }); }
    let head = Buffer.alloc(0);
    try { const fh = await fsp.open(tmp, 'r'); const b = Buffer.alloc(16); const { bytesRead } = await fh.read(b, 0, 16, 0); await fh.close(); head = b.slice(0, bytesRead); } catch {}
    if (!looks(head)) { await fsp.unlink(tmp).catch(() => {}); return send(res, 400, { ok: false, error: `That file is not a ${kind}` }); }
    await fsp.rename(tmp, path.join(dir, t.name));
    if (slide || music) {
      if (slide) await tv.placedSlide(t); else await tv.placedMusic(t);
      return send(res, 200, { ok: true, name: t.name, msg: slide ? `Added “${t.name}” to the slideshow` : `Added the music “${t.name}”` });
    }
    if (video) await tv.placedVideo(t); else await tv.placed(t);
    // a custom picture / video: on the TV at once (until midnight)
    if (t.custom && url.searchParams.get('show')) {
      const r = await tv.show(video ? 'video' : 'image', t.name);
      return send(res, 200, { ok: true, name: t.name, msg: r.ok ? r.msg : `Added “${t.name}” — ${r.error}` });
    }
    const when = t.isDefault ? `the default ${kind}` : t.custom ? `“${t.name}”` : t.day ? `the video for day ${t.day} of every month` : `the ${kind} for ${t.date.split('-').reverse().join('-')}`;
    return send(res, 200, { ok: true, name: t.name, msg: `Added ${when}` + (t.custom ? '' : ` (${t.name})`) });
  }
  // a TV picture for the pages (?prev=1: a small copy; ?video=1: a picture of that video; ?slide=1: a slideshow picture)
  async function tvImage(res, url) {
    const video = !!url.searchParams.get('video');
    const f = url.searchParams.get('start') ? await ctx.tv.startImage()      // the start screen
      : video ? await ctx.tv.preview(url.searchParams.get('name'), true)
      : url.searchParams.get('slide') ? await ctx.tv.preview(url.searchParams.get('name'), 'slide')
      : url.searchParams.get('prev') ? await ctx.tv.preview(url.searchParams.get('name')) : ctx.tv.file(url.searchParams.get('name'));
    if (!f) return send(res, 404, 'not found', 'text/plain');
    try {
      const body = await fsp.readFile(f.file);
      return send(res, 200, body, f.type || 'application/octet-stream', { 'Cache-Control': 'private, max-age=86400' });
    } catch { return send(res, 404, 'not found', 'text/plain'); }
  }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { ok: false }); }
    const p = decodeURIComponent(url.pathname);
    // the pages' own files: no secrets in them, served without the key
    if (p === '/favicon.ico' || p === '/icon.png') return serveStatic(res, path.dirname(ctx.iconFile), path.basename(ctx.iconFile));
    if (p === '/phone' || p === '/remote') return send(res, 302, '', 'text/plain', { Location: '/phone/' + (url.search || '') });
    if (p.startsWith('/phone/')) return serveStatic(res, ctx.phoneDir, p.slice(7) || 'index.html');
    if (!p.startsWith('/api/')) return serveStatic(res, ctx.webDir, p === '/' ? 'index.html' : p.slice(1));
    const key = url.searchParams.get('k') || req.headers['x-key'];
    if (String(key) !== String(ctx.getKey())) return send(res, 403, { ok: false, error: 'wrong key' });
    if (p === '/api/status') return send(res, 200, { ok: true, ...state() });
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 2000\n\nevent: state\ndata: ${JSON.stringify(state())}\n\n`);
      clients.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (p === '/api/library') return send(res, 200, { ok: true, ...ctx.library.payload() });
    if (p === '/api/queue.m3u8') {
      const r = await ctx.handlers.queueExport({});
      return send(res, 200, r.text, 'audio/x-mpegurl; charset=utf-8', { 'Content-Disposition': 'attachment; filename="Queue.m3u8"' });
    }
    if (p === '/api/playlist.m3u8') {
      const r = await ctx.handlers.playlistExport({ name: url.searchParams.get('name') || '' });
      if (!r.ok) return send(res, 404, r);
      return send(res, 200, r.text, 'audio/x-mpegurl; charset=utf-8', { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.file)}` });
    }
    // a recording to download (the Recorder's last one: a plain link, the key in the address only — not locked)
    // (&rack=0|1|2: a recording of Recorder 1, 2 or 3, from its own folder — rec-rack.js)
    if (p === '/api/recording' && ctx.rack && url.searchParams.get('rack')) return ctx.rack.download(+url.searchParams.get('rack'), req, res, url.searchParams.get('name') || '');
    if (p === '/api/recording' && ctx.recorder) return ctx.recorder.recDownload(req, res, url.searchParams.get('name') || '');
    // the song playing now as text, for OBS and other programs (now-text.js): the words, or a page that keeps itself up to
    // date. Turned off: nothing is there
    if ((p === '/api/now.txt' || p === '/api/now.html') && ctx.nowText) {
      if (!ctx.nowText.settings().on) return send(res, 404, '', 'text/plain; charset=utf-8');
      return p === '/api/now.txt' ? send(res, 200, ctx.nowText.words(), 'text/plain; charset=utf-8') : send(res, 200, ctx.nowText.page(), 'text/html; charset=utf-8');
    }
    // the operator lock (lock.js): the page's unlock token
    const unlock = String(req.headers['x-bk-unlock'] || '');
    if (p === '/api/upload' && req.method === 'POST') return upload(req, res, url);
    if (p === '/api/tvupload' && req.method === 'POST' && ctx.tv) {
      const g = ctx.lock && ctx.lock.gate('tvSet', {}, unlock);       // (a picture for the TV screen: Settings)
      if (g) return send(res, 403, g);
      return tvUpload(req, res, url);
    }
    if (p === '/api/tvimg' && ctx.tv) return tvImage(res, url);
    // Settings › Backup › Export to this computer
    if (p === '/api/backup.json' && ctx.backup) {
      const snap = ctx.backup.snapshot({ download: true });       // (without the operator lock's PIN: backup.js)
      return send(res, 200, JSON.stringify(snap, null, 1), 'application/json; charset=utf-8', { 'Content-Disposition': `attachment; filename="bk-backup-${snap.host}-${snap.made.slice(0, 10)}.json"` });
    }
    // the Play log of a month as a table for Excel (play-report.js): ?month=YYYY-MM&kind=log (every line) | songs (each song's total)
    if (p === '/api/playreport.csv') {
      const r = await playReport.report(ctx.logs && ctx.logs.play, url.searchParams.get('month'), url.searchParams.get('kind'));
      if (!r.ok) return send(res, 404, r);
      return send(res, 200, r.csv, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.file)}` });
    }
    // a log made ready for paper (log-print.js): the browser prints the page or saves it as a PDF.
    // ?kind=play|sched &days=today|yesterday|week|month|last|own &from= &to= &songs=1 &totals=1 &print=1
    if (p === '/api/logprint.html' && ctx.logPrint) {
      const q = Object.fromEntries(url.searchParams);
      const r = await ctx.logPrint.make(q, { auto: q.print === '1' });
      if (!r.ok) return send(res, 400, r);
      return send(res, 200, r.html, 'text/html; charset=utf-8');
    }
    if (p.startsWith('/api/q/')) {
      const name = p.slice(7);
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,29}$/.test(name)) return send(res, 400, { ok: false, error: 'bad request' });
      let params = {};
      try {
        const body = req.method === 'POST' ? await readBody(req) : '';
        if (body === null) return send(res, 413, { ok: false, error: 'too big' });
        params = body ? JSON.parse(body) : JSON.parse(url.searchParams.get('p') || '{}');
      } catch { return send(res, 400, { ok: false, error: 'bad request' }); }
      const h = Object.prototype.hasOwnProperty.call(ctx.handlers, name) ? ctx.handlers[name] : null;
      if (!params || typeof params !== 'object') params = {};
      // the operator lock: a request that changes Settings or the Scheduler needs a valid unlock token while it is on
      const g = h && ctx.lock ? ctx.lock.gate(name, params, unlock) : null;
      if (g) return send(res, 403, g);
      let r;
      try { r = h ? await h(params, { token: unlock }) : { ok: false, error: 'unknown request' }; }
      catch (e) { ctx.log?.(`request ${name} failed: ${e.stack || e}`); r = { ok: false, error: String(e.message || e) }; }
      if (!READ_ONLY.has(name)) pushState(true);             // (a request that only reads changes nothing to send)
      // the page's unlock token: how long it is still good (the padlock follows it)
      const left = unlock && ctx.lock ? { 'x-bk-unlock-left': String(ctx.lock.left(unlock)) } : {};
      return send(res, 200, r || { ok: false }, undefined, left);
    }
    const m = p.match(/^\/api\/([a-z]+)$/);
    if (m && COMMANDS.includes(m[1])) {
      const arg = m[1] === 'volume' ? Number(url.searchParams.get('v')) : (m[1] === 'seek' || m[1] === 'jump') ? Number(url.searchParams.get('s')) : undefined;
      ctx.runCommand(m[1], arg);
      return send(res, 200, { ok: true, command: m[1] });
    }
    return send(res, 404, { ok: false, error: 'unknown command', commands: COMMANDS });
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { ctx.log?.(`http: ${e.stack || e}`); try { send(res, 500, { ok: false, error: 'server error' }); } catch {} }); });
  server.keepAliveTimeout = 65000;
  return {
    server,
    listen(port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server.address().port)); });
    },
    dropClients() { for (const c of clients) { try { c.end(); } catch {} } clients.clear(); },
    clientCount: () => clients.size,
    close() { clearInterval(tick); clearTimeout(pushTimer); this.dropClients(); return new Promise((r) => { server.close(() => r()); try { server.closeAllConnections(); } catch {} setTimeout(r, 500); }); },
  };
}

module.exports = { createServer, COMMANDS };
