// The web server: the pages (web/ = the full player page, phone/ = the phone remote), live updates (SSE),
// requests (/api/q/<name>), Stream Deck / Companion commands (/api/<cmd>), thumbnails, library upload.
// Same addresses and key rules as the audio player's.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const media = require('./media');
const { isInside } = require('./util');

const COMMANDS = ['playpause', 'play', 'pause', 'next', 'prev', 'stop', 'black', 'volup', 'voldown', 'mute', 'shuffle', 'loop', 'stopafter', 'volume', 'seek', 'jump',
  // TV screen modes (Settings › TV screen): the picture of the day · the default picture · black · black ⇄ picture · the start screen ·
  // mute · the slideshow's next picture · back to the queue
  'tvauto', 'tvdefault', 'tvblank', 'tvtoggle', 'tvstart', 'tvmute', 'tvnext', 'queue'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const UPLOAD_LIMIT = 4 * 1024 ** 3;

// BK (Pi) Player: everything under /audio/ (the audio player's page, phone remote and requests) is handed to ctx.audio
// (audio-mount.js), which strips the prefix and uses the audio server's own code — same remote key.
// ctx: { player, library, storage, handlers, runCommand, getKey, webDir, phoneDir, iconFile, log, audio, profileInfo }
function createServer(ctx) {
  const clients = new Set();
  let lastJSON = '', pushTimer = null, pushAt = 0;
  // netPending: a change of the Pi's address that still goes back by itself (Settings › Network)
  // q: the queue player { active, playing, paused, black, index, curId, pos, dur, speed, loop, shuffle, … qv (the queue changed) }
  // tv: the TV screen { on, what, name, held, shown, error, mode, v, mute, … }
  // profile / features / tiles / direct: Settings › What this Pi does (profiles.js) — the pages show only what is on
  const prof = () => { if (!ctx.profileInfo) return {}; const d = ctx.profileInfo(); return { profile: d.profile, features: d.features, tiles: d.tiles, direct: d.direct, tvModes: d.tvModes }; };
  const state = () => ({ ...prof(), audioOn: ctx.audio ? ctx.audio.running : false, name: ctx.playerName ? ctx.playerName() : '', q: ctx.player.state(), sv: ctx.storage ? ctx.storage.version : 0, lv: ctx.library.version, pd: ctx.pendrive ? ctx.pendrive.list() : [], pdAuto: ctx.pendrive ? ctx.pendrive.auto() : false, netPending: ctx.system ? ctx.system.pending() : null,
    tv: ctx.tv ? ctx.tv.brief() : null,
    clock12: ctx.clock12 ? ctx.clock12() : false,       // the clock in the top bar: 12-hour (AM / PM) or 24-hour
    // no internet time (and no clock chip): the pages ask to set the Pi's clock from the phone / computer
    clockWait: ctx.tv ? ctx.tv.clockWaiting() : false });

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
  ctx.youtube?.on('job', (j) => broadcast('yt', j));        // a YouTube download's progress
  ctx.library.on('change', () => pushState(true));
  ctx.storage?.on('change', () => pushState(true));
  ctx.tv?.on('change', () => pushState(true));
  const tick = setInterval(() => pushState(false), 1000);   // position, timers

  function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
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
    if (!name || name.startsWith('.') || !media.isMedia(name)) return send(res, 400, { ok: false, error: 'Only video and picture files can be uploaded' });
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

  // A request from one of this app's own pages: the browser says so (Sec-Fetch-Site), an older one by its Referer.
  // Companion, a Stream Deck button, curl… send neither.
  function ownPage(req) {
    const site = req.headers['sec-fetch-site'];
    if (site) return site === 'same-origin';
    try { return !!req.headers.referer && new URL(req.headers.referer).host === req.headers.host; } catch { return false; }
  }
  // The addresses of the separate BK Audio Player (its "BK: Audio Player" Companion module, Stream Deck / HTTP buttons):
  // while the video player is off and the audio player runs, an outside client's /api/… goes to the audio player
  // (/audio/api/…) — except a request only this server knows (profileSet …). This app's own pages keep the main /api/
  // (they ask /audio/api/ themselves).
  function forAudio(req, p) {
    if (!ctx.audio || !ctx.audio.running || !ctx.profileInfo || ctx.profileInfo().features.video || ownPage(req)) return false;
    if (!p.startsWith('/api/q/')) return true;
    const h = ctx.audio.handlers;
    return !!h && Object.prototype.hasOwnProperty.call(h, p.slice(7));
  }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { ok: false }); }
    const p = decodeURIComponent(url.pathname);
    // the audio player (switched on / off by the profile)
    if (ctx.audio && (p === '/audio' || p.startsWith('/audio/'))) return ctx.audio.handle(req, res);
    if (p.startsWith('/api/') && forAudio(req, p)) { req.url = '/audio' + url.pathname + url.search; return ctx.audio.handle(req, res); }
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
    // a small picture of a video / picture in the library (?path=…): made by ffmpeg the first time
    if (p === '/api/thumb') {
      const f = String(url.searchParams.get('path') || '');
      if (!ctx.allowed(f) || !ctx.thumbs) return send(res, 404, 'not found', 'text/plain');
      const out = await ctx.thumbs.get(f);
      if (!out) return send(res, 404, 'not found', 'text/plain');
      try { return send(res, 200, await fsp.readFile(out), 'image/jpeg', { 'Cache-Control': 'private, max-age=604800' }); } catch { return send(res, 404, 'not found', 'text/plain'); }
    }
    const videoOff = ctx.profileInfo && !ctx.profileInfo().features.video;
    if (videoOff && (p === '/api/upload' || p === '/api/thumb' || p === '/api/queue.m3u8' || p === '/api/library')) return send(res, 200, { ok: false, error: 'The video player is switched off in Settings › What this Pi does' });
    if (p === '/api/upload' && req.method === 'POST') return upload(req, res, url);
    if (p === '/api/tvupload' && req.method === 'POST' && ctx.tv) return tvUpload(req, res, url);
    if (p === '/api/tvimg' && ctx.tv) return tvImage(res, url);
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
      let r;
      try { r = h ? await h(params && typeof params === 'object' ? params : {}) : { ok: false, error: 'unknown request' }; }
      catch (e) { ctx.log?.(`request ${name} failed: ${e.stack || e}`); r = { ok: false, error: String(e.message || e) }; }
      pushState(true);
      return send(res, 200, r || { ok: false });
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
