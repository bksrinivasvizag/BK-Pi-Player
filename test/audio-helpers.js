// Set-up for the audio player's tests (test/audio-*.test.js, ported from the BK Audio Player): the MERGED app in a temporary
// folder, the hidden internal profile (audio + video + every TV mode), with the pretend sound engines. `env.app` looks like the old audio app (player, library, handlers,
// scheduler, backup, bt, tv … and `port` / `server`), so the ported tests stay as they were.
// env.app.port is a small relay that puts "/audio" in front of every address, so the old tests' /api/... requests go
// through the real /audio/ mount of the merged server.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/app');
const { MockEngine } = require('../server/audio/engine/mock');

function tmpDir(tag = 'bkp') { return fs.mkdtempSync(path.join(os.tmpdir(), tag + '-')); }
// make empty song files: names like "a__60s.mp3" last 60 s in the pretend engine
function makeSongs(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  return names.map(n => { const p = path.join(dir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); return p; });
}
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const open = new Set();
function track(x) { open.add(x); return x; }
async function cleanup() { for (const x of [...open]) { open.delete(x); try { await (x.app ? x.app.stop() : x.quit ? x.quit() : x.destroy()); } catch {} } }
require('node:test').after(cleanup);

// a relay: every request goes on to the merged server with "/audio" in front (Location headers come back without it)
function relay(target) {
  const srv = http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port: target(), method: req.method, path: '/audio' + req.url, headers: req.headers }, (r) => {
      const h = { ...r.headers };
      if (h.location) h.location = h.location.replace(/^\/audio/, '');
      res.writeHead(r.statusCode, h); r.pipe(res);
      res.on('close', () => r.destroy());
    });
    up.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
    req.pipe(up);
    res.on('close', () => up.destroy());
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

async function makeApp(opts = {}) {
  const root = opts.root || tmpDir();
  const engines = {};
  const tvCfg = { tv: { enabled: false, mode: 'pictures', ...((opts.config && opts.config.tv) || {}) } };       // (the audio player's TV starts off, on pictures)
  const merged = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'music'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {}, profile: require('../server/profiles').INTERNAL,
    uptime: opts.uptime || (() => 30),
    probe: async () => 0,
    tvNow: opts.tvNow, tvDrmDir: opts.tvDrmDir || path.join(root, 'no-drm'), tvScreen: opts.tvScreen, tvMusic: opts.tvMusic,
    tvUptime: opts.tvUptime, tvLinks: opts.tvLinks, tvClock: opts.tvClock, tvSyncTime: opts.tvSyncTime, tvRun: opts.tvRun,
    tvMakeStart: opts.tvMakeStart || (async () => { throw new Error('no ffmpeg in the tests'); }),
    storage: { linux: false, ...(opts.storage || {}) }, system: { linux: false, ...(opts.system || {}) },
    sound: { run: async () => [] }, thumbs: { run: async () => false },
    audio: {
      engine: (name) => (engines[name] = new MockEngine(name, opts.mock || {})),
      timers: false, hwVolume: opts.hwVolume, uptime: opts.uptime || (() => 30), probe: async () => 0,
      liveRetryDelays: opts.liveRetryDelays || [20, 20, 20],
      schedFade: opts.schedFade !== undefined ? opts.schedFade : 0.1, schedNow: opts.schedNow,
      // (the clock is right unless a test says otherwise; null: the real one, the TV's clock check)
      schedClockOk: opts.schedClockOk === null ? undefined : opts.schedClockOk || (() => true),
      schedulerRun: false, backupRun: false, btRun: false,       // (the old test set-up started only the player; the tests start what they need)
      youtube: opts.youtube, btLinux: !!opts.btLinux, bt: { pollMs: 3600000, ...(opts.bt || {}) },
    },
  });
  merged.cfg.set({ ...tvCfg });
  let relayServer = null;
  const A = merged.audio;
  const app = {
    merged,
    get ctx() { return merged.ctx; }, get player() { return A.player; }, get library() { return A.library; }, get playlists() { return A.playlists; },
    get youtube() { return A.youtube; }, get storage() { return merged.storage; }, get system() { return merged.system; }, cfg: A.acfg,
    get handlers() { return A.handlers; }, get runCommand() { return A.runCommand; }, get server() { return merged.server; },
    get port() { return relayServer ? relayServer.address().port : merged.port; }, get dataDir() { return A.dataDir; }, get musicDir() { return A.musicDir; },
    get scheduler() { return A.scheduler; }, get backup() { return A.backup; }, get tv() { return merged.tv; }, get bt() { return A.bt; },
    async start() { await merged.start(); relayServer = await relay(() => merged.port); return merged.port; },
    async stop() { if (relayServer) { try { relayServer.closeAllConnections(); } catch {} await new Promise(r => relayServer.close(r)); relayServer = null; } await merged.stop(); },
  };
  if (opts.config) app.cfg.set({ ...opts.config, tv: tvCfg.tv });
  if (opts.start === false) A.build();
  if (opts.start !== false) {
    if (opts.listen) await app.start(); else await merged.applyProfile();
  }
  const env = { app, P: app.player, H: app.handlers, main: engines.main, cue: engines.cue, root, engines };
  const stop = app.stop.bind(app);
  let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; open.delete(env); await stop(); };
  return track(env);
}
// add songs straight into the queue (library-style tracks)
async function queueSongs(env, paths) { await env.H.add({ paths }); await settle(); }

module.exports = { tmpDir, makeSongs, settle, wait, makeApp, queueSongs, track, cleanup };
