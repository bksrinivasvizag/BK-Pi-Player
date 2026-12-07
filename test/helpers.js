// Shared set-up for the tests: a video player app in a temporary folder, with a pretend screen (no mpv, no HDMI).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/app');

function tmpDir(tag = 'bkv') { return fs.mkdtempSync(path.join(os.tmpdir(), tag + '-')); }
// make empty media files: "a.mp4", "pics/b.jpg" …
function makeFiles(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  return names.map(n => { const p = path.join(dir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); return p; });
}
const makeSongs = makeFiles;       // (the TV tests' old name)
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// everything a test opened is closed at the end of its file, also when an assertion failed half-way
const open = new Set();
function track(x) { open.add(x); return x; }
async function cleanup() { for (const x of [...open]) { open.delete(x); try { await (x.app ? x.app.stop() : x.quit ? x.quit() : x.destroy()); } catch {} } }
require('node:test').after(cleanup);

async function makeApp(opts = {}) {
  const root = opts.root || tmpDir();
  const app = await createApp({
    dataDir: path.join(root, 'data'), videoDir: path.join(root, 'videos'), audioDir: path.join(root, 'audio'), port: 0, host: '127.0.0.1',
    engine: 'mock', storagePoll: false, log: () => {},
    profile: opts.profile || 'video+display',      // (the video tests: no audio player; the audio tests are test/audio-*.test.js)
    uptime: opts.uptime || (() => 30),
    msPerSec: opts.msPerSec || 20,                // a picture's "second" is 20 ms
    resumeOnBoot: !!opts.resumeOnBoot, resumeTick: opts.resumeTick || 20,   // (the queue playing on after power-on: only where a test asks)
    probe: opts.probe || (async () => 60),
    tvNow: opts.tvNow, tvDrmDir: opts.tvDrmDir || path.join(root, 'no-drm'), tvScreen: opts.tvScreen, tvMusic: opts.tvMusic,
    tvUptime: opts.tvUptime, tvLinks: opts.tvLinks, tvClock: opts.tvClock, tvSyncTime: opts.tvSyncTime, tvRun: opts.tvRun,
    tvMakeStart: opts.tvMakeStart || (async () => { throw new Error('no ffmpeg in the tests'); }),
    youtube: opts.youtube, storage: { linux: false, ...(opts.storage || {}) }, system: { linux: false, ...(opts.system || {}) },
    sound: { run: async () => [], ...(opts.sound || {}) }, thumbs: { run: async () => false },
  });
  if (opts.config) app.cfg.set(opts.config);
  if (opts.start !== false) await app.start();
  const env = { app, V: app.player, H: app.handlers, tv: app.tv, screen: app.tv.screen, root };
  const stop = app.stop.bind(app);
  let stopped = false;
  app.stop = async () => { if (stopped) return; stopped = true; open.delete(env); await stop(); };
  return track(env);
}

module.exports = { tmpDir, makeFiles, makeSongs, settle, wait, makeApp, track, cleanup };
