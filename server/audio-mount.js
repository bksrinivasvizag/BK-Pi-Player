// The audio player inside BK (Pi) Player. The audio player's own code (server/audio/*) and its own pages (audio/web,
// audio/phone) are used as they are; this file builds its parts around the SHARED things of the merged app:
// ONE Tv (the HDMI screen), ONE System (Wi-Fi, network, clock, updates), ONE Storage (pendrives, NAS), ONE remote key.
// Its settings are kept in the shared config.json as "audio.<key>" (audio-cfg.js), its own files in <data>/audio/.
//
// It is mounted under the address prefix /audio/ — page /audio/, requests /audio/api/..., phone remote /audio/phone/.
// The audio page uses absolute addresses (/api/…, /app.js, /app.css, /icon.png, /phone/); while it is served, its text
// files get those rewritten to the /audio/ prefix (rewrite() below) so their source stays as it is. The page also gets the
// shared mode bar: the audio page expects /chrome.js to add the class "has-chrome" to <html> and padding-top to the page (it
// is a fixed bar ≈56 px high). If /chrome.js does not load, /audio/bk-home.js adds a small fixed "⌂ BK (Pi) Player" link to /?k=KEY.
//
// The parts are built when the profile has the audio player on, and torn down (sound engines closed, scheduler, Bluetooth
// and backup timers stopped) when it is switched off — live, without restarting the Pi.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { AudioConfig } = require('./audio-cfg');
const { isInside } = require('./util');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const OFF = 'The audio player is switched off in Settings › What this Pi does';

// "/api/q/x" → "/audio/api/q/x" inside quotes of the audio page's own source
const REWRITE = /(['"`])\/(api(?![A-Za-z0-9_-])|phone(?![A-Za-z0-9_-])|app\.js|app\.css|icon\.png)/g;
const rewrite = (text) => text.replace(REWRITE, '$1/audio/$2');

const FALLBACK_JS = `// BK (Pi) Player: if the shared mode bar (/chrome.js) did not load, a small link back to the Home screen.
(function () {
  if (window.__bkChrome || document.documentElement.classList.contains('has-chrome')) return;   // (the bar's script ran)
  var k = ''; try { k = new URLSearchParams(location.search).get('k') || localStorage.getItem('bkap-pi-key') || ''; } catch (e) {}
  var a = document.createElement('a');
  a.href = '/' + (k ? '?k=' + encodeURIComponent(k) : ''); a.textContent = '\\u2302 BK (Pi) Player'; a.id = 'bkpi-home';
  a.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483000;font:12px/1 system-ui,sans-serif;padding:6px 9px;border-radius:14px;background:rgba(0,0,0,.55);color:#fff;text-decoration:none;opacity:.7';
  document.body.appendChild(a);
})();
`;

// an object whose .on() listeners are remembered, so they can be taken off again when the audio player is switched off
function tracked(target, regs) {
  return new Proxy(target, {
    get(t, p) {
      if (p === 'on' || p === 'addListener') return (e, f) => { t.on(e, f); regs.push([t, e, f]); return t; };
      const v = t[p];
      return typeof v === 'function' ? v.bind(t) : v;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

// the shared Storage as the audio player sees it: the same pendrives and NAS, but "the music on the Pi" is the audio library
// folder (and the YouTube downloads waiting for a NAS are the audio player's). Methods run on the view itself, so they read
// musicDir from it; everything they change lands on the real Storage.
function storageView(storage, over, regs) {
  const view = new Proxy(storage, {
    get(t, p) {
      if (p in over) return over[p];
      if (p === 'on' || p === 'addListener') return (e, f) => { t.on(e, f); regs.push([t, e, f]); return view; };
      const v = t[p];
      return typeof v === 'function' ? (...a) => v.apply(view, a) : v;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
  return view;
}

class AudioMount extends EventEmitter {
  // o: cfg (the shared Config), dataDir, musicDir (the audio library), tvDir, toolDir, storage, system, tv, version, port, engineKind,
  //    log, getKey, setKey, opts (the audio-side test hooks: engine, timers, hwVolume, probe, youtube, bt, btLinux …), webDir, phoneDir
  constructor(o) {
    super();
    this.o = o;
    this.dataDir = path.join(o.dataDir, 'audio');
    this.musicDir = o.musicDir;
    this.acfg = new AudioConfig(o.cfg);
    this.on_ = false;
    this.staticCache = new Map();
  }
  get running() { return this.on_; }

  // builds the parts (nothing runs yet); start() builds them if needed, then starts them
  build() {
    if (this.built) return;
    const o = this.o, ao = o.opts || {}, cfg = this.acfg, log = o.log, dataDir = this.dataDir, musicDir = this.musicDir;
    const { system, tv } = o;
    fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(musicDir, { recursive: true });
    const { Library } = require('./audio/library');
    const { Durations } = require('./audio/media');
    const { YouTube } = require('./audio/youtube');
    const { Player } = require('./audio/player');
    const { Playlists } = require('./audio/playlists');
    const { Scheduler } = require('./audio/scheduler');
    const { Backup } = require('./audio/backup');
    const { Bluetooth } = require('./audio/bluetooth');
    const { makeHandlers } = require('./audio/handlers');
    const { createServer } = require('./audio/http');
    const alsa = require('./audio/alsa');
    const engineKind = o.engineKind;
    const makeEngine = typeof ao.engine === 'function' ? ao.engine
      : engineKind === 'mock' ? (name) => new (require('./audio/engine/mock').MockEngine)(name, { realtime: true })
      : (name) => new (require('./audio/engine/mpv').MpvEngine)(name, { log });
    const regs = this.regs = [];            // listeners put on the shared parts
    this.timers = [];
    const storageOver = {};
    const storage = storageView(o.storage, storageOver, regs);      // (the music folder and YouTube of the view are set below)

    let server = null;
    const library = new Library({ remoteRoots: () => storage.remoteRoots(), cacheDir: path.join(dataDir, 'library-cache') });
    const durations = new Durations(path.join(dataDir, 'durations.json'), ao.probe ? { probe: ao.probe } : {});
    const youtube = new YouTube({ dataDir, toolDir: o.toolDir, cfg, defaultFolder: path.join(musicDir, 'YouTube'), ...(ao.youtube || {}) });
    storageOver.musicDir = musicDir; storageOver.youtube = youtube;
    storageOver.allowedRoots = (extra = []) => o.storage.allowedRoots.call(storage, o.paths ? [...extra, o.paths.scheduled] : extra);
    if (!(ao.youtube && ao.youtube.mountedCheck)) youtube.mountedCheck = (folder) => storage.mountedFor(folder);
    // a sound card's own volume to full (alsa.js). When it had to be turned up, that is saved as well (the helper:
    // alsactl store), so the card comes back at full after a power-on or when it is plugged in again
    const hwVolume = ao.hwVolume || (engineKind === 'mpv' ? async (id) => {
      const turned = await alsa.fullVolume(alsa.cardName(id));
      if (turned.length) Promise.resolve(system.runHelper(['alsa-store'])).catch(() => {});
      return turned;
    } : null);
    // folders in the queue (their songs are picked each turn) and the Play log / Schedule log (text files in the data folder)
    const { makeFolderQueue } = require('./audio/folder-queue');
    const { makeLogs } = require('./audio/play-log');
    const folderQueue = ao.folderQueue || makeFolderQueue({ cfg, durations, ...(ao.folderQueueOpts || {}) });
    const logs = ao.logs || makeLogs(dataDir, ao.logNow);
    // skip the silence at the start and the end of songs (silence.js: measured once per file, kept in silence.json)
    const { Silence } = require('./audio/silence');
    const silence = ao.silence || new Silence({ dataDir, ...(ao.silenceRun ? { run: ao.silenceRun } : {}), ...(ao.silenceSaveMs ? { saveMs: ao.silenceSaveMs } : {}) });
    const player = new Player({ cfg, library, durations, youtube, makeEngine, log, version: o.version, hostname: os.hostname(), timers: ao.timers, hwVolume,
      uptime: ao.uptime, liveRetryDelays: ao.liveRetryDelays, schedFade: ao.schedFade, folderQueue, playLog: logs.play, silence, annMs: ao.annMs });
    player.quietNow = o.quietNow || null;            // (a timed change in which only the scheduled songs play)
    // the operator lock: a PIN for Settings and the Scheduler (lock.js; http.js asks it before each request)
    const { OperatorLock } = require('./audio/lock');
    const lock = new OperatorLock({ cfg, ...(ao.lockNow ? { now: ao.lockNow } : {}) });
    const playlists = new Playlists(dataDir, cfg, (entries) => player.resolveEntries(entries), storage);
    const backup = new Backup({ cfg, paths: o.paths, dataDir, mainDir: o.dataDir, saveAll: o.saveAll, musicDir, tvDir: o.tvDir, storage, system, player, log, now: ao.backupNow, statusFile: ao.imageStatusFile });
    const { PendriveOffer } = require('./pendrive');
    const pendrive = new PendriveOffer({ cfg, library, storage, isMedia: require('./audio/media').isMedia, words: ['song', 'songs'], save: () => player.saveSoon(),
      toast: (m) => player.toast(m), changed: () => player.changed() });
    const scheduler = new Scheduler({ cfg, player, log, now: ao.schedNow, tickMs: ao.schedTickMs, schedLog: logs.sched, folder: o.paths?.scheduled || path.join(musicDir, 'Scheduled'), storage, onSaved: () => backup.changed(),
      // the TV's clock check (tv.js checkClock: internet time, a clock chip, or set by hand); null = still being checked after power-on
      clockOk: ao.schedClockOk || (() => tv.clockOk === true) });
    player.schedUpcoming = (within) => scheduler.upcoming(within);       // the Timeline: the schedules in the next hours
    player.schedReport = (ev) => scheduler.report(ev);                   // the Schedule log: what really played (songs, ends of runs)
    player.on('settings', () => backup.changed());
    const bt = new Bluetooth({ cfg, log, player, hostname: os.hostname(), linux: ao.btLinux !== undefined ? ao.btLinux : engineKind === 'mpv',
      helper: (args) => system.runHelper(args), ...(ao.bt || {}) });
    player.extraDevices = () => bt.speakers;
    player.onPhoneDrop = () => bt.back(true);
    bt.on('speakers', () => player.refreshDevices().catch(() => {}));
    // the TV and the music share the Pi's sound cards
    player.beforeSound = (id) => tv.letGo(id);
    player.on('change', () => tv.soundCheck());
    const onTvSaved = () => backup.changed();
    tv.on('saved', onTvSaved); regs.push([tv, 'saved', onTvSaved]);

    const ctx = {
      player, library, playlists, youtube, storage, system, cfg, port: o.port, engine: engineKind, scheduler, backup, tv, bt, pendrive,
      folderQueue, logs, getKey: o.getKey, setKey: o.setKey, lock, silence, dataDir,
    };
    const { handlers, runCommand } = makeHandlers(ctx);
    const allowed = (p) => typeof p === 'string' && path.isAbsolute(p) && storage.allowedRoots(library.folders.map(f => f.path)).some(r => isInside(p, r));
    // the Recorder (recorder.js): records a sound input of ANOTHER sound card than the one the player plays on, to a file
    // (Settings › Recording; recording schedules). It refuses the player's card, and the player refuses to move onto the card
    // it records from (cardBusy). Its state is the pages' status.rec.
    const { makeRecorder, recHandlers, REC_LOCKED } = require('./audio/rec-handlers');
    const outCard = () => player.sinkNow.out || player.findDevice(player.S.outputDeviceId, player.S.outputDeviceName) || 'default';
    const recClockOk = ao.schedClockOk || (() => tv.clockOk === true);
    const recorder = ao.recorder || makeRecorder({ cfg, dataDir, musicDir, log, toast: (m, e) => player.toast(m, e),
      outCard, clockOk: recClockOk, folderOk: allowed, hist: (l) => logs.sched.write(l), ...(ao.recOpts || {}) });
    // Recorders 1, 2 and 3 (rec-rack.js): three more, each with its own input, folder and times; they record beside the
    // Recorder, each from its own sound input. Their state is the pages' status.rack.
    const { RecRack, rackHandlers, RACK_LOCKED } = require('./audio/rec-rack');
    const rack = ao.rack || new RecRack({ cfg, main: recorder, dataDir, musicDir, log, toast: (m, e) => player.toast(m, e), hist: (l) => logs.sched.write(l),
      outCard, clockOk: recClockOk, folderOk: allowed, engine: ao.recOpts });
    rack.on('change', () => player.changed());
    Object.assign(handlers, rackHandlers(rack));
    lock.addLocked(RACK_LOCKED);                      // (their settings: locked like the Recorder's)
    ctx.rack = rack;
    player.cardBusy = (id) => recorder.cardBusy(id) || rack.cardBusy(id);
    player.recState = () => recorder.recState();
    recorder.on('change', () => player.changed());
    Object.assign(handlers, recHandlers(recorder, ctx));
    lock.addLocked(REC_LOCKED);                       // its settings and recording schedules: locked like Settings / the Scheduler
    ctx.recorder = recorder;
    // the song playing now as text, for OBS and other programs (now-text.js): /api/now.txt, and a file when a folder is chosen
    const { NowText, nowHandlers, NOW_LOCKED } = require('./audio/now-text');
    const nowText = new NowText({ cfg, player, allowed, log, toast: (m, e) => player.toast(m, e) });
    Object.assign(handlers, nowHandlers(nowText));
    lock.addLocked(NOW_LOCKED);                       // (its settings: locked like Settings)
    ctx.nowText = nowText;
    // a log made ready for paper (log-print.js): /api/logprint.html; the name and the logo at its top
    const { LogPrint, printHandlers, PRINT_LOCKED } = require('./audio/log-print');
    const logPrint = new LogPrint({ cfg, logs, dataDir, version: o.version, now: ao.logNow });
    Object.assign(handlers, printHandlers(logPrint));
    lock.addLocked(PRINT_LOCKED);                     // (the name and the logo: locked like Settings)
    server = createServer({
      player, library, storage, system, backup, tv: tracked(tv, regs), bt, handlers, runCommand, getKey: o.getKey, allowed, log, pendrive, lock, logs, recorder, rack, nowText, logPrint,
      webDir: o.webDir, phoneDir: o.phoneDir, iconFile: path.join(o.webDir, 'icon.png'),
    });
    this.parts = { pendrive, ctx, player, library, playlists, youtube, durations, scheduler, backup, bt, handlers, runCommand, server, alsa, cfg, lock, silence, recorder, rack, nowText, logPrint };
    Object.assign(this, { player, library, playlists, youtube, durations, scheduler, backup, bt, handlers, runCommand, ctx, lock, silence, recorder, rack, nowText });
    this.requestHandler = server.server.listeners('request')[0];

    // pendrive plugged in / NAS back: folders that were missing come back, waiting YouTube files move
    const onLog = (msg) => log(msg);
    const onConnected = () => {
      for (const f of library.folders) if (!f.scanning && !f.missing && isInside(f.path, storage.mediaRoot) && !fs.existsSync(f.path)) library.scan(f);
      library.rescanMissing(); youtube.movePending().catch(() => {});
    };
    storage.on('log', onLog); regs.push([storage, 'log', onLog]);
    storage.on('connected', onConnected); regs.push([storage, 'connected', onConnected]);
    // a new pendrive: the Library asks whether to add it (a drive in / out, a Library folder added or removed)
    let libSig = '';
    storage.on('change', () => { if (this.on_) pendrive.look(); });
    library.on('change', () => { const s = library.folders.map(f => f.path).join('|'); if (s !== libSig) { libSig = s; if (this.on_) pendrive.look(); } });
    library.on('available', (f) => player.toast(`${path.basename(f.path)} is available again`));
    // NAS folders can't be watched for changes: look again every 15 minutes
    const nasRescan = setInterval(() => { for (const f of library.folders) if (storage.isRemote(f.path) && !f.missing && !f.scanning) library.scan(f); }, 15 * 60000);
    nasRescan.unref?.(); this.timers.push(nasRescan);
    this.built = true;
  }
  async start() {
    if (this.on_) return;
    this.build();
    const o = this.o, ao = o.opts || {}, log = o.log, tv = o.tv;
    const { player, scheduler, backup, bt, youtube } = this;
    this.on_ = true;
    await player.init();
    // the Recorder: a recording a power cut left is finished; its timers (and recording schedules) start
    if (ao.recorderRun !== false) await this.recorder.begin().catch((e) => log(`recorder: ${e.message}`));
    if (ao.recorderRun !== false) await this.parts.rack.begin().catch((e) => log(`recorders: ${e.message}`));
    if (ao.schedulerRun !== false) scheduler.start();
    if (ao.backupRun !== false) backup.start();
    if (ao.btRun !== false) bt.start().catch((e) => log(`bluetooth: ${e.message}`));
    youtube.autoUpdate();
    this.parts.pendrive.look();
    youtube.scheduleMoves(20000);
    const ytTimer = setInterval(() => youtube.autoUpdate(), 6 * 3600000);
    ytTimer.unref?.(); this.timers.push(ytTimer);
    this.emit('change');
  }

  async stop() {
    if (!this.built) return;
    this.on_ = false; this.built = false;
    const p = this.parts;
    // the now-playing text file gets its "nothing plays" words (an OBS text source must not go on showing the last
    // song): begun at once, beside all the rest, and waited for at the end — 2 seconds at most (now-text.js close())
    const nowDone = p.nowText ? p.nowText.close() : null;
    for (const t of this.timers) clearInterval(t);
    clearTimeout(p.youtube.moveTimer);
    p.scheduler.stop(); p.backup.stop();
    for (const [t, e, f] of this.regs) { try { t.removeListener(e, f); } catch {} }
    p.library.close();
    if (p.ctx.waves) p.ctx.waves.close();          // (a song's shape being read: ffmpeg ends with the player)
    await p.bt.stop().catch(() => {});
    await p.server.close();
    // (Recorders 1–3 and the Recorder: what they record is stopped and saved — at the same time, so that slow endings
    // do not add up: stopping the service has 15 seconds for everything)
    await Promise.all([p.rack ? p.rack.close().catch(() => {}) : null, p.recorder ? p.recorder.close().catch(() => {}) : null]);
    await p.player.close();
    // (the last lines of the Play log and the Schedule log are on their way to their files: they are waited for — 2
    // seconds at most — or the player would end before them)
    if (p.ctx.logs) await Promise.all([p.ctx.logs.play, p.ctx.logs.sched].map(l => (l && l.done ? l.done() : null)));
    if (nowDone) await nowDone.catch(() => {});
    p.durations.save();
    if (p.silence && p.silence.close) await p.silence.close();
    this.parts = null; this.requestHandler = null;
    for (const k of ['player', 'library', 'playlists', 'youtube', 'durations', 'scheduler', 'backup', 'bt', 'handlers', 'runCommand', 'ctx', 'lock', 'silence', 'recorder', 'rack', 'nowText']) this[k] = null;
    this.emit('change');
  }

  // the remote key was changed: the audio pages' open event streams end too (a page with the old key gets no more news)
  dropClients() { if (this.parts && this.parts.server) this.parts.server.dropClients(); }

  // sound cards for the TV's sound choice: the audio player's list while it runs
  devices() { return this.on_ ? this.player.devList : null; }
  soundInUse() { return this.on_ ? this.player.cardsInUse() : []; }
  isPlaying() { return !!(this.on_ && this.player && (this.player.playing || this.player.gapMus.playing)); }      // (also music in a silence)

  // ---- HTTP: /audio/… ----
  offPage(res) {
    const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BK (Pi) Player</title>
<body style="font:16px system-ui,sans-serif;background:#0b0d12;color:#e8eaf0;padding:32px"><h2>The audio player is switched off</h2>
<p>${OFF}.</p><p><a style="color:#8cb4ff" href="/">⌂ BK (Pi) Player</a></p></body>`;
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }
  // the audio page's own files, rewritten to the /audio/ prefix (and the mode bar added to the main page)
  serveStatic(res, kind, rel) {
    const dir = kind === 'phone' ? this.o.phoneDir : this.o.webDir;
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(dir, '.' + path.posix.normalize('/' + rel));
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); res.end(body); };
    if (!isInside(file, dir)) return send(404, 'not found', 'text/plain');
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return this.serveStatic(res, kind, path.posix.join(rel, 'index.html'));
      const ext = path.extname(file).toLowerCase();
      let c = this.staticCache.get(file);
      if (!c || c.mtime !== st.mtimeMs) {
        let body = fs.readFileSync(file);
        if (['.html', '.js', '.css'].includes(ext)) {
          let t = rewrite(body.toString('utf8'));
          if (kind === 'web' && path.basename(file) === 'index.html') {
            t = t.replace('</head>', '<link rel="stylesheet" href="/chrome.css">\n</head>')
              .replace('</body>', '<script src="/chrome.js" data-page="audio"></script>\n<script src="/audio/bk-home.js"></script>\n</body>');
            // Settings › the order of the sections (handles to drag them): the module the video page uses too, before the page's own script
            t = t.replace('<script src="/audio/app.js"></script>', '<script src="/set-order.js"></script>\n$&');
          }
          // the phone remote: the mode bar of BK (Pi) Player's phone remote (Home, Pictures …), before its own script runs
          if (kind === 'phone' && path.basename(file) === 'index.html') {
            t = t.replace('<script src="/audio/phone/app.js"></script>', '<script src="/phone/audio-bar.js"></script>\n$&');
          }
          body = Buffer.from(t, 'utf8');
        }
        c = { mtime: st.mtimeMs, body }; this.staticCache.set(file, c);
      }
      return send(200, c.body, TYPES[ext] || 'application/octet-stream');
    } catch { return send(404, 'not found', 'text/plain'); }
  }
  // req.url is "/audio/…". Returns true when it was answered here.
  handle(req, res) {
    const u = new URL(req.url, 'http://x');
    let p = decodeURIComponent(u.pathname).slice('/audio'.length) || '/';
    if (p === '/' && u.pathname === '/audio') { res.writeHead(302, { Location: '/audio/' + u.search }); res.end(); return true; }
    if (p === '/bk-home.js') { res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache' }); res.end(FALLBACK_JS); return true; }
    if (!this.on_) {
      if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ ok: false, error: OFF })); }
      else this.offPage(res);
      return true;
    }
    if (p === '/phone' || p === '/remote') { res.writeHead(302, { Location: '/audio/phone/' + u.search }); res.end(); return true; }
    if (p.startsWith('/phone/')) { this.serveStatic(res, 'phone', p.slice(7)); return true; }
    if (p === '/favicon.ico' || p === '/icon.png') { this.serveStatic(res, 'web', 'icon.png'); return true; }
    if (!p.startsWith('/api/')) { this.serveStatic(res, 'web', p === '/' ? 'index.html' : p.slice(1)); return true; }
    req.url = p + u.search;                  // the audio server's own addresses (key check, SSE, uploads, thumbnails …)
    this.requestHandler(req, res);
    return true;
  }
}

module.exports = { AudioMount, rewrite, OFF };
