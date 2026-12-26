#!/usr/bin/env node
// BK (Pi) Player for Raspberry Pi — start the player.
//   node server/index.js [--port 8081] [--data DIR] [--videos DIR] [--engine mpv|mock] [--print-link]
// On the Pi it runs as the systemd service "bk-video-player" (see deploy/). On a PC, `--engine mock` runs it
// without a real screen for trying the pages.
const { createApp } = require('./app');

function args(argv) {
  const o = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(a);
    if (!m) continue;
    const v = m[2] !== undefined ? m[2] : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    o[m[1]] = v;
  }
  return o;
}

(async () => {
  const a = args(process.argv);
  if (a['print-link']) {
    // the phone link (used by the installer and `bk-player link`)
    const { Config, defaultDataDir } = require('./config');
    const { lanNets } = require('./system');
    const c = new Config(a.data || defaultDataDir());
    // (the settings can be read by the player's own user only — bk-player asks for them as that user)
    try { require('fs').accessSync(c.file, require('fs').constants.R_OK); }
    catch (e) { if (e.code === 'EACCES') { console.error('Only the player’s own user can read its settings. Run:  bk-player link'); process.exitCode = 1; return; } }
    c.load();
    const r = c.get('remote', {}); const port = a.port || r.port || 8081;
    const ip = (lanNets()[0] || {}).ip;
    console.log(!r.key ? '(start the player once to make its key)' : ip ? `http://${ip}:${port}/?k=${r.key}` : '(the Pi has no network address yet — connect the cable or Wi-Fi, then run: bk-player link)');
    return;
  }
  if (a.unlock) {
    // a forgotten PIN (`bk-player unlock`, with the player stopped): the lock of Settings › What this Pi does and the
    // audio player's operator lock (Settings and the Scheduler; audio/lock.js) are removed
    const { Config, defaultDataDir } = require('./config');
    const { PREFIX } = require('./audio-cfg');
    const c = new Config(a.data || defaultDataDir()); c.load();
    const had = !!c.get('modeLock', null);
    const op = c.get(PREFIX + 'operatorLock', null), hadOp = !!(op && op.on);
    c.set({ modeLock: null, [PREFIX + 'operatorLock']: { on: false } }); c.saveNow();
    console.log(had ? 'The PIN lock of “What this Pi does” is removed.' : '“What this Pi does” was not locked.');
    console.log(hadOp ? 'The operator lock of the audio player (Settings and the Scheduler) is removed.' : 'The audio player’s Settings and Scheduler were not locked.');
    return;
  }
  const app = await createApp({ port: a.port, dataDir: a.data, videoDir: a.videos, engine: a.engine });
  let stopping = false;
  const bye = async (sig) => {
    if (stopping) return; stopping = true;
    app.ctx.player.log?.(`${sig}: saving and stopping`);
    try { await app.stop(); } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', () => bye('SIGTERM'));
  process.on('SIGINT', () => bye('SIGINT'));
  process.on('uncaughtException', (e) => { console.error('uncaught:', e); });
  process.on('unhandledRejection', (e) => { console.error('unhandled:', e); });
  try { await app.start(); }
  catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${app.port} is already in use — is the player already running?` : `Could not start: ${e.stack || e}`);
    process.exit(1);
  }
})();
