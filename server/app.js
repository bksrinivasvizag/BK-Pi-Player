// Puts the parts together. Used by index.js (the real player) and by the automated tests.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Config, defaultDataDir, defaultMusicDir } = require('./config');
const { Library } = require('./library');
const { Durations } = require('./media');
const { YouTube } = require('./youtube');
const { Storage } = require('./storage');
const { System } = require('./system');
const { Tv } = require('./tv');
const { MpvScreen, MockScreen } = require('./engine/screen');
const { SoundCards } = require('./sound');
const { Thumbs } = require('./thumbs');
const { VideoPlayer } = require('./vplayer');
const { makeHandlers } = require('./handlers');
const { createServer } = require('./http');
const { isInside } = require('./util');

const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
const DEFAULT_KEY = 'videopi';

// opts: dataDir, videoDir, port, host, engine ('mpv' | 'mock'), log, tvScreen / tvMusic / tvNow … (tests)
async function createApp(opts = {}) {
  const log = opts.log || ((...a) => console.log(new Date().toISOString(), ...a));
  const dataDir = path.resolve(opts.dataDir || defaultDataDir());
  const cfg = new Config(dataDir);
  cfg.load();
  const remote = cfg.get('remote', {});
  // the first time: the remote key is "videopi", easy to type on a phone (Settings › Phone and tablet changes it)
  if (!remote.key) { remote.key = DEFAULT_KEY; cfg.set({ remote }); }
  const wanted = Number(opts.port);
  const port = opts.port !== undefined && opts.port !== true && opts.port !== '' && Number.isInteger(wanted) && wanted >= 0 && wanted < 65536 ? wanted : (remote.port || 8081);
  const videoDir = path.resolve(opts.videoDir || cfg.get('videoFolder') || defaultMusicDir(dataDir));
  fs.mkdirSync(videoDir, { recursive: true });

  const engineKind = opts.engine || process.env.BKP_ENGINE || (process.platform === 'linux' ? 'mpv' : 'mock');
  let storage;
  const library = new Library({ remoteRoots: () => (storage ? storage.remoteRoots() : []) });
  const durations = new Durations(path.join(dataDir, 'durations.json'), opts.probe ? { probe: opts.probe } : {});
  const youtube = new YouTube({ dataDir, cfg, defaultFolder: path.join(videoDir, 'YouTube'), ...(opts.youtube || {}) });
  storage = new Storage({ cfg, musicDir: videoDir, youtube, ...(opts.storage || {}) });
  if (!(opts.youtube && opts.youtube.mountedCheck)) youtube.mountedCheck = (folder) => storage.mountedFor(folder);
  const system = new System({ cfg, dataDir, version: VERSION, port, log, ...(opts.system || {}) });
  const sound = new SoundCards({ enabled: engineKind === 'mpv', ...(opts.sound || {}) });
  const thumbs = new Thumbs({ dir: path.join(dataDir, 'thumbs'), ...(opts.thumbs || {}) });

  // the TV: the Pi's HDMI port, its own mpv (no desktop needed)
  const startLinks = () => {
    const key = cfg.get('remote', {}).key;
    const page = system.urls(key)[0];
    if (!page) return null;
    return { page, phone: page.replace('/?k=', '/phone/?k='), address: page.replace(/^https?:\/\//, '').replace(/\/\?k=.*$/, ''), key };
  };
  const tv = new Tv({ cfg, folder: path.join(videoDir, 'TV'), musicDir: videoDir, dataDir, log, now: opts.tvNow, drmDir: opts.tvDrmDir, pretend: engineKind !== 'mpv',
    makeScreen: opts.tvScreen || (engineKind === 'mpv' ? () => new MpvScreen({ log, ytdlPath: () => youtube.toolPath() }) : () => new MockScreen()),
    makeMusic: opts.tvMusic || (engineKind === 'mpv' ? () => new MpvScreen({ log, audioOnly: true }) : () => new MockScreen()),
    uptime: opts.tvUptime || opts.uptime, links: opts.tvLinks || startLinks, makeStart: opts.tvMakeStart,
    syncTime: opts.tvSyncTime || (() => system.syncTime()), clock: opts.tvClock || (() => system.clock()),
    devices: () => sound.list, soundInUse: () => [], cardsFile: opts.tvCardsFile,
    ytTool: opts.tvYtTool !== undefined ? opts.tvYtTool : engineKind === 'mpv' ? { ready: () => fs.existsSync(youtube.toolPath()), ensure: () => youtube.ensure() } : null });
  system.onAddress = () => tv.netChanged();          // the router gave a new address: the TV shows it
  sound.onChange = () => tv.apply();

  // the queue: what the TV plays
  const player = new VideoPlayer({ cfg, tv, library, durations, log, msPerSec: opts.msPerSec });
  player.appVersion = VERSION;
  youtube.on('job', (j) => player.jobUpdate(j));
  durations.onChange = () => player.changed(false);
  tv.on('saved', () => player.changed(false));

  const saveLibrary = () => cfg.set({ library: library.saved() });
  let server = null;
  const ctx = {
    player, library, youtube, storage, system, cfg, port, engine: engineKind, tv, sound, thumbs, durations, saveLibrary,
    getKey: () => cfg.get('remote', {}).key,
    setKey: (k) => { cfg.set({ remote: { ...cfg.get('remote', {}), key: k } }); cfg.saveNow(); setTimeout(() => server && server.dropClients(), 200); },
  };
  const { handlers, runCommand } = makeHandlers(ctx);
  const allowed = (p) => typeof p === 'string' && path.isAbsolute(p) && storage.allowedRoots(library.folders.map(f => f.path)).some(r => isInside(p, r));
  server = createServer({
    player, library, storage, system, tv, thumbs, youtube, handlers, runCommand, getKey: ctx.getKey, allowed, log, version: VERSION,
    webDir: path.join(ROOT, 'web'), phoneDir: path.join(ROOT, 'phone'), iconFile: path.join(ROOT, 'web', 'icon.png'),
  });

  storage.on('log', (msg) => log(msg));
  storage.on('connected', () => {
    for (const f of library.folders) if (!f.scanning && !f.missing && isInside(f.path, storage.mediaRoot) && !fs.existsSync(f.path)) library.scan(f);
    library.rescanMissing(); youtube.movePending().catch(() => {});
  });
  library.on('available', (f) => player.toast(`${path.basename(f.path)} is available again`));
  // NAS folders can't be watched for changes: look again every 15 minutes
  const nasRescan = setInterval(() => { for (const f of library.folders) if (storage.isRemote(f.path) && !f.missing && !f.scanning) library.scan(f); }, 15 * 60000);
  nasRescan.unref?.();

  return {
    ctx, player, library, youtube, storage, system, cfg, handlers, runCommand, server, port, dataDir, videoDir, tv, sound, thumbs,
    async start() {
      // the library: the folders chosen before; the Pi's own video folder is always in it
      const saved = cfg.get('library', null);
      const list = Array.isArray(saved) ? saved : [{ path: videoDir, enabled: true }];
      library.load(list).catch(() => {});
      sound.start();
      player.start();
      if (opts.tvRun !== false) tv.start();                  // the TV: the queue, or the start screen at power-on
      if (opts.storagePoll !== false) storage.start();
      youtube.autoUpdate();
      youtube.scheduleMoves(20000);
      this.ytTimer = setInterval(() => youtube.autoUpdate(), 6 * 3600000);
      this.ytTimer.unref?.();
      const p = await server.listen(port, opts.host || '0.0.0.0');
      this.port = p;
      log(`BK Video Player (PI) ${VERSION} for Raspberry Pi — screen engine: ${engineKind} — ${system.urls(ctx.getKey())[0] || `port ${p} (no network address yet)`}`);
      return p;
    },
    async stop() {
      clearInterval(nasRescan); clearInterval(this.ytTimer); clearTimeout(youtube.moveTimer);
      player.save(); cfg.saveNow(); player.close(); sound.stop();
      storage.stop(); library.close();
      await tv.stop();
      await server.close();
      durations.save();
    },
  };
}

module.exports = { createApp, VERSION, DEFAULT_KEY };

