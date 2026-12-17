// BK (Pi) Player: puts the parts together — the video player and TV screen, and the audio player (audio-mount.js, mounted under
// /audio/), with ONE Tv, System, Storage and remote key. The profile (Settings › What this Pi does) decides what runs.
// Puts the parts together. Used by index.js (the real player) and by the automated tests.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Config, defaultDataDir, defaultMusicDir } = require('./config');
const { localPaths, saveLocalPaths } = require('./local-paths');
const { Library } = require('./library');
const { Durations, isMedia: isVideoMedia } = require('./media');
const { PendriveOffer } = require('./pendrive');
const { TvNas } = require('./tvnas');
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
const Profiles = require('./profiles');
const { AudioMount } = require('./audio-mount');
const { Scheduler } = require('./audio/scheduler');

const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
const DEFAULT_KEY = 'bkpi';

// opts: dataDir, videoDir, audioDir (the audio library), port, host, engine ('mpv' | 'mock'), log, tvScreen / tvMusic / tvNow … (tests);
// opts.audio: the audio side's own test hooks (engine factory, timers, hwVolume, probe, youtube, bt, btLinux, schedNow, backupNow …)
async function createApp(opts = {}) {
  const log = opts.log || ((...a) => console.log(new Date().toISOString(), ...a));
  const dataDir = path.resolve(opts.dataDir || defaultDataDir());
  const cfg = new Config(dataDir);
  cfg.load();
  if (cfg.get('ytChannels') === undefined && Array.isArray(cfg.get('audio.ytChannels'))) cfg.set({ ytChannels: cfg.get('audio.ytChannels') });   // (the live channels saved in the audio player before they were shared)
  if (!cfg.get('playerName') && cfg.get('audio.playerName')) cfg.set({ playerName: cfg.get('audio.playerName') });   // (the name chosen in the audio player before it was shared)
  const remote = cfg.get('remote', {});
  // the first time: the remote key is "bkpi", easy to type on a phone (Settings › Phone and tablet changes it)
  if (!remote.key) { remote.key = DEFAULT_KEY; cfg.set({ remote }); }
  const wanted = Number(opts.port);
  const port = opts.port !== undefined && opts.port !== true && opts.port !== '' && Number.isInteger(wanted) && wanted >= 0 && wanted < 65536 ? wanted : (remote.port || 8081);
  const defaults = { video: path.resolve(opts.videoDir || defaultMusicDir(dataDir)), audio: path.resolve(opts.audioDir || defaultAudioDir(dataDir)) };
  const paths = localPaths(cfg.data, defaults);
  const { audio: audioDir, video: videoDir } = paths;
  fs.mkdirSync(videoDir, { recursive: true });

  const engineKind = opts.engine || process.env.BKP_ENGINE || (process.platform === 'linux' ? 'mpv' : 'mock');
  // the profile: which parts run (profiles.js)
  // the profile: the stored one (default video+display; an unknown / removed value such as an old "all" also gives the default);
  // opts.profile / BKP_PROFILE may name the hidden internal profile (tests only: audio + video + every TV mode)
  const forced = opts.profile || process.env.BKP_PROFILE;
  let profile = Profiles.known(forced) ? forced : Profiles.clean(cfg.get('profile'));
  if (Profiles.valid(forced)) cfg.set({ profile });
  let started = false;
  const picks = () => cfg.get('displayModes', {}) || {};             // the ticked display modes of the "+ Display" profiles
  const pinfo = () => Profiles.describe(profile, picks());
  let storage;
  let audio = null;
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
  const tv = new Tv({ cfg, paths, folder: path.join(videoDir, 'TV'), musicDir: videoDir, dataDir, log, now: opts.tvNow, drmDir: opts.tvDrmDir, pretend: engineKind !== 'mpv',
    makeScreen: opts.tvScreen || (engineKind === 'mpv' ? () => new MpvScreen({ log, ytdlPath: () => youtube.toolPath() }) : () => new MockScreen()),
    makeMusic: opts.tvMusic || (engineKind === 'mpv' ? () => new MpvScreen({ log, audioOnly: true }) : () => new MockScreen()),
    uptime: opts.tvUptime || opts.uptime, links: opts.tvLinks || startLinks, makeStart: opts.tvMakeStart,
    syncTime: opts.tvSyncTime || (() => system.syncTime()), clock: opts.tvClock || (() => system.clock()),
    // the sound of videos and YouTube: the audio player's sound cards while it runs (never one the music / pre-listen / a phone uses now)
    devices: () => (audio && audio.devices()) || sound.list, soundInUse: () => (audio ? audio.soundInUse() : []), cardsFile: opts.tvCardsFile,
    pathsOf: () => [...(pinfo().features.audio ? [['Music', audioDir]] : []), ...(pinfo().features.video || !pinfo().features.audio ? [['Videos', videoDir]] : [])],
    modeOk: (m) => pinfo().tvModes.includes(m), screenOk: () => profile !== 'audio',
    ytTool: opts.tvYtTool !== undefined ? opts.tvYtTool : engineKind === 'mpv' ? { ready: () => fs.existsSync(youtube.toolPath()), ensure: () => youtube.ensure() } : null });
  system.onAddress = () => tv.netChanged();          // the router gave a new address: the TV shows it
  // new files from the NAS for Pictures, Videos (loop), Slideshow (each tab's "From the NAS"; in the background)
  const tvNas = new TvNas({ cfg, tv, storage, log, now: opts.tvNow, ...(opts.tvNas || {}) });
  tv.nasInfo = () => tvNas.info();
  sound.onChange = () => tv.apply();

  // the queue: what the TV plays
  const player = new VideoPlayer({ cfg, tv, library, durations, log, msPerSec: opts.msPerSec });
  // switched on with "Last played mode": the queue plays on (the tests switch it on where they need it)
  player.resumeOnBoot = opts.resumeOnBoot !== false; player.resumeTick = opts.resumeTick;
  player.appVersion = VERSION;
  youtube.on('job', (j) => player.jobUpdate(j));
  durations.onChange = () => player.changed(false);
  tv.on('saved', () => player.changed(false));
  // the video Scheduler: videos at set times — the audio player's scheduler.js with its own keys (vschedules …)
  const VKEYS = { schedules: 'vschedules', schedulerOn: 'vschedOn', schedCopies: 'vschedCopies' };
  const vcfg = { get: (k, d) => cfg.get(VKEYS[k] || k, d), set: (o) => cfg.set(Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [VKEYS[k] || k, v]))), saveNow: () => cfg.saveNow() };
  const scheduler = new Scheduler({ cfg: vcfg, player, log, now: opts.schedNow, tickMs: opts.schedTickMs, clockOk: opts.schedClockOk || (() => tv.clockOk === true) });
  scheduler.check = ((check) => (x) => { const c = check.call(scheduler, x); if (c.error) c.error = c.error.replace('at least one song', 'at least one video'); return c; })(scheduler.check);

  const saveLibrary = () => cfg.set({ library: library.saved() });
  // a new pendrive: the Library asks whether to add it (pendrive.js)
  const pendrive = new PendriveOffer({ cfg, library, storage, isMedia: isVideoMedia, words: ['video or picture', 'videos and pictures'], save: saveLibrary,
    toast: (m) => player.toast(m), changed: () => player.emit('change') });
  tvNas.on('done', (kind, r) => player.toast(r.ok ? r.msg : r.error, !r.ok));
  let server = null;
  const getKey = () => cfg.get('remote', {}).key;
  const setKey = (k) => { cfg.set({ remote: { ...cfg.get('remote', {}), key: k } }); cfg.saveNow(); setTimeout(() => server && server.dropClients(), 200); };
  // the audio player: built when the profile has it on (audio-mount.js)
  audio = new AudioMount({ cfg, paths, dataDir, musicDir: audioDir, tvDir: path.join(videoDir, 'TV'), toolDir: path.join(dataDir, 'tools'), storage, system, tv, version: VERSION, port, engineKind, log,
    getKey, setKey, opts: opts.audio || {}, webDir: path.join(ROOT, 'audio', 'web'), phoneDir: path.join(ROOT, 'audio', 'phone') });
  audio.on('change', () => player.emit('change'));
  let videoOn = false;
  const startVideo = () => { if (!videoOn) { videoOn = true; player.start(); if (opts.schedulerRun !== false) scheduler.start(); pendrive.look(); } };
  const stopVideo = async () => { if (videoOn) { videoOn = false; scheduler.stop(); await player.stop().catch(() => {}); player.close(); } };
  // an update restarts the player: the automatic one waits while a video or a song is playing (not while paused or dark)
  system.busy = () => !!((videoOn && player.playing && !player.paused && !player.black) || audio.isPlaying());
  // switch the parts to the profile, live (idempotent): the audio player, the video player's queue, the TV's state and mode
  let applying = Promise.resolve();
  function applyProfile() {
    applying = applying.then(async () => {
      const d = pinfo(), f = d.features;
      if (f.audio) await audio.start(); else await audio.stop();
      if (f.video) startVideo(); else await stopVideo();
      const o = tv.opts();
      if (profile === 'audio') { if (o.enabled) { cfg.set({ tvBeforeAudio: true }); await tv.set({ enabled: false }); } }     // nothing on the HDMI port (remembered: it comes back with the next profile that has a screen)
      else {
        if (!d.tvModes.includes(o.mode)) await tv.set({ mode: d.tvModes[0] });            // the mode this profile does not have: the first it has
        if (cfg.get('tvBeforeAudio')) { cfg.set({ tvBeforeAudio: false }); if (!tv.opts().enabled) await tv.set({ enabled: true }); }
      }
      if (started) tv.apply().catch(() => {});                // the TV's sound looks at the sound cards that are there now
      player.emit('change'); tv.emit('change');
    }).catch((e) => log(`profile: ${e.stack || e}`));
    return applying;
  }
  async function setProfile(p) {
    if (!Profiles.valid(p)) return { ok: false, error: 'Choose one of: ' + Profiles.PROFILES.join(', ') };
    profile = p; cfg.set({ profile: p }); cfg.saveNow();
    await applyProfile();
    return { ok: true, ...pinfo() };
  }
  // the display modes a "+ Display" profile uses (at least one); the profile in use follows at once (a TV mode that is
  // switched off here gives way to the first one still on, as with a profile change)
  async function setDisplayModes(p, list) {
    const allowed = Profiles.DISPLAY[p];
    if (!allowed) return { ok: false, error: 'Only Audio Player + Display and Video player + Display have display modes' };
    const want = allowed.filter(t => Array.isArray(list) && list.includes(t));
    if (!want.length) return { ok: false, error: 'Keep at least one mode for the TV' };
    cfg.set({ displayModes: { ...picks(), [p]: want } }); cfg.saveNow();
    if (p === profile) await applyProfile();
    return { ok: true, ...Profiles.describe(p, picks()) };
  }
  const ctx = {
    player, scheduler, library, youtube, storage, system, cfg, port, engine: engineKind, tv, sound, thumbs, durations, saveLibrary, audio, pendrive, tvNas,
    localPaths: () => localPaths(cfg.data, defaults),
    saveLocalPaths: edits => saveLocalPaths(cfg, defaults, edits, [
      defaults.audio, defaults.video, audioDir, videoDir,
      ...library.folders.map(f => f.path).filter(p => !storage.isRemote(p)),
      ...(audio.library?.folders || []).map(f => f.path).filter(p => !storage.isRemote(p)),
    ]),
    audioYtFolder: () => cfg.get('audio.ytFolder') || path.join(audioDir, 'YouTube'),   // Settings › YouTube › Audio player (also while the audio player is off)
    getKey, setKey,
    profile: () => profile, profileInfo: pinfo, setProfile, setDisplayModes, profileList: () => Profiles.all(picks()),
  };
  const { handlers, runCommand } = makeHandlers(ctx);
  const allowed = (p) => typeof p === 'string' && path.isAbsolute(p) && storage.allowedRoots(library.folders.map(f => f.path)).some(r => isInside(p, r));
  server = createServer({
    player, library, storage, system, tv, thumbs, youtube, handlers, runCommand, getKey: ctx.getKey, allowed, log, version: VERSION, audio, profileInfo: pinfo, pendrive,
    playerName: () => cfg.get('playerName') || os.hostname(),          // this Pi's name (Settings › This Pi), in the pages' state
    clock12: () => (audio && audio.running ? !!audio.player.S.clock12 : !!cfg.get('audio.clock12')),   // the top bar's clock: 12-hour (one setting with the audio player)
    webDir: path.join(ROOT, 'web'), phoneDir: path.join(ROOT, 'phone'), iconFile: path.join(ROOT, 'web', 'icon.png'),
  });

  storage.on('log', (msg) => log(msg));
  storage.on('connected', () => {
    if (!pinfo().features.video) return;
    for (const f of library.folders) if (!f.scanning && !f.missing && isInside(f.path, storage.mediaRoot) && !fs.existsSync(f.path)) library.scan(f);
    library.rescanMissing(); youtube.movePending().catch(() => {});
  });
  library.on('available', (f) => player.toast(`${path.basename(f.path)} is available again`));
  // a pendrive in / out, a Library folder added or removed: the offer of a new pendrive is looked at again
  let libSig = '';
  storage.on('change', () => { if (videoOn) pendrive.look(); });
  library.on('change', () => { const s = library.folders.map(f => f.path).join('|'); if (s !== libSig) { libSig = s; if (videoOn) pendrive.look(); } });
  // NAS folders can't be watched for changes: look again every 15 minutes
  const nasRescan = setInterval(() => { for (const f of library.folders) if (storage.isRemote(f.path) && !f.missing && !f.scanning) library.scan(f); }, 15 * 60000);
  nasRescan.unref?.();

  return {
    ctx, player, library, youtube, storage, system, cfg, handlers, runCommand, server, port, dataDir, videoDir, audioDir, tv, sound, thumbs, audio, tvNas,
    get profile() { return profile; }, setProfile, applyProfile,
    async start() {
      await applyProfile();                                  // the audio player / video player / HDMI screen the profile asks for
      started = true;
      // the library: the folders chosen before; the Pi's own video folder is always in it
      const saved = cfg.get('library', null);
      const list = Array.isArray(saved) ? saved : [{ path: videoDir, enabled: true }];
      library.load(list).catch(() => {});
      sound.start();
      if (opts.tvRun !== false) tv.start();                  // the TV: the queue, or the start screen at power-on
      if (opts.storagePoll !== false) storage.start();
      if (opts.tvNasBoot !== false) tvNas.boot().catch(() => {});      // new TV files from the NAS (it waits for the NAS)
      youtube.autoUpdate();
      youtube.scheduleMoves(20000);
      this.ytTimer = setInterval(() => youtube.autoUpdate(), 6 * 3600000);
      this.ytTimer.unref?.();
      if (opts.autoUpdate !== false) system.autoStart(opts.autoUpdateOpts);      // Settings › This Pi › Update automatically (the Pi only)
      const p = await server.listen(port, opts.host || '0.0.0.0');
      this.port = p;
      log(`BK (Pi) Player ${VERSION} for Raspberry Pi — profile: ${profile} — screen engine: ${engineKind} — ${system.urls(ctx.getKey())[0] || `port ${p} (no network address yet)`}`);
      return p;
    },
    async stop() {
      clearInterval(nasRescan); clearInterval(this.ytTimer); clearTimeout(youtube.moveTimer); tvNas.stop(); system.autoStop();
      scheduler.stop(); player.save(); cfg.saveNow(); player.close(); sound.stop(); await applying.catch(() => {}); await audio.stop().catch(() => {});
      storage.stop(); library.close();
      await tv.stop();
      await server.close();
      durations.save();
    },
  };
}

// where the audio library lives (the audio player's own music; /srv/pi-audio on the Pi)
function defaultAudioDir(dataDir) {
  if (process.env.BKP_AUDIO_MUSIC) return path.resolve(process.env.BKP_AUDIO_MUSIC);
  if (process.platform === 'linux' && fs.existsSync('/srv/pi-audio')) return '/srv/pi-audio';
  return path.join(dataDir, 'music');
}

module.exports = { createApp, VERSION, DEFAULT_KEY };

