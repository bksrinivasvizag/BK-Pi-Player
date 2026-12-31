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
const { ProfileTimes } = require('./profile-times');

const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
const { FIRST_KEY: DEFAULT_KEY } = require('./first-key');
const { LOCKED_MSG } = require('./audio/lock');
// Settings of this API that the audio page does not have: locked with the operator lock too (audio/lock.js has the rest)
const MAIN_LOCKED = new Set(['ytAudioFolder', 'tvNasSet', 'saveLocalPaths', 'profileSet', 'profileModes', 'modeLockSet', 'modeLockOff', 'profileTimeSave', 'profileTimeDelete', 'profileTimeEnable', 'profileTimeBack', 'profileTimeDefault']);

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
  // (a timed change that is on may show a mode that is not ticked: it counts as ticked for that time — profile-times.js)
  let times = null;
  const pinfo = () => Profiles.describe(profile, times ? times.picksNow(picks()) : picks(), !!(times && times.songsNow()));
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
  youtube.on('moved', (m) => { player.pathMoved(m.from, m.to); scheduler.pathMoved(m.from, m.to); });      // a download that waited for its folder: the queue and the schedules follow it to its place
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
  // the operator lock (audio/lock.js): there while the audio player is part of what this Pi does — it is set on its page
  const opLock = () => (audio && audio.running && audio.lock) || null;
  const setKey = (k) => { cfg.set({ remote: { ...cfg.get('remote', {}), key: k } }); cfg.saveNow(); setTimeout(() => { if (server) server.dropClients(); if (audio) audio.dropClients(); }, 200); };
  // the audio player: built when the profile has it on (audio-mount.js)
  audio = new AudioMount({ cfg, paths, dataDir, musicDir: audioDir, tvDir: path.join(videoDir, 'TV'), toolDir: path.join(dataDir, 'tools'), storage, system, tv, version: VERSION, port, engineKind, log,
    quietNow: () => !!times && times.songsNow() === 'scheduled',
    saveAll: () => { if (videoOn) player.save(); },       // (a settings backup holds the video player's queue too: as it is now)
    getKey, setKey, opts: opts.audio || {}, webDir: path.join(ROOT, 'audio', 'web'), phoneDir: path.join(ROOT, 'audio', 'phone') });
  audio.on('change', () => player.emit('change'));
  let videoOn = false;
  const startVideo = () => { if (!videoOn) { videoOn = true; player.start(); if (opts.schedulerRun !== false) scheduler.start(); pendrive.look(); } };
  const stopVideo = async () => { if (videoOn) { videoOn = false; scheduler.stop(); await player.stop().catch(() => {}); player.close(); } };
  // an update restarts the player: the automatic one waits while a video or a song is playing (not while paused or dark)
  // and while a YouTube download is running or the Recorder records (the restart would drop the one and cut the other)
  system.busy = () => !!((videoOn && player.playing && !player.paused && !player.black) || audio.isPlaying()
    || youtube.busy() || (audio.running && audio.youtube && audio.youtube.busy()) || (audio.running && audio.recorder && audio.recorder.job)
    || (audio.running && audio.rack && audio.rack.recording()));
  // "Restart player": what stopping the service saves is saved first — the queue and its place, the audio player's
  // state, a recording that is running, the lengths, the settings
  system.beforeExit = async () => {
    try { if (videoOn) player.save(); } catch {}
    // (all of them together: a restart waits 8 seconds at most)
    if (audio.running) await Promise.all([audio.nowText, audio.rack, audio.recorder].filter(Boolean).map(async (x) => { try { await x.close(); } catch {} }));
    try { if (audio.running && audio.player) audio.player.saveNow(); } catch {}
    // (the last lines of the Play log and the Schedule log — what the recorders just saved — reach their files)
    try { if (audio.running) await Promise.all([audio.ctx.logs.play, audio.ctx.logs.sched].map((l) => l.done())); } catch {}
    try { durations.save(); } catch {}
    cfg.saveNow();
  };
  // the audio player could not start (its sound engine was slow to answer at power-on): it is put away and tried
  // again a few times, instead of staying half started until the next restart
  let audioTries = 0, audioRetry = null;
  async function startAudio() {
    try { await audio.start(); audioTries = 0; }
    catch (e) {
      const again = audioTries++ < 5;
      log(`audio player: could not start (${e.message || e})${again ? ' — trying again in a moment' : ''}`);
      await audio.stop().catch(() => {});
      clearTimeout(audioRetry);
      if (again) { audioRetry = setTimeout(() => { if (pinfo().features.audio) applyProfile(); }, opts.audioRetryMs || 10000); audioRetry.unref?.(); }
    }
  }
  // switch the parts to the profile, live (idempotent): the audio player, the video player's queue, the TV's state and mode
  let applying = Promise.resolve();
  function applyProfile() {
    applying = applying.then(async () => {
      const d = pinfo(), f = d.features;
      if (f.audio) await startAudio(); else { clearTimeout(audioRetry); await audio.stop(); }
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
  // Settings › What this Pi does › Timed changes (profile-times.js): "profile" is what runs now; what was chosen by hand is
  // in the settings (cfg profile), and a time that is on now goes before it
  let queueT = null;
  times = new ProfileTimes({ cfg, tv, log, now: opts.tvNow, bootWaitMs: opts.profileBootMs, current: () => profile,
    off: () => profile === Profiles.INTERNAL, toast: (m) => { player.toast(m); if (audio && audio.running) audio.player.toast(m); },
    clock12: () => (audio && audio.running ? !!audio.player.S.clock12 : !!cfg.get('audio.clock12')),
    // (tvTo: what the TV shows from now on — set before the parts change, so it does not show something else for a moment)
    // (a time in which only the scheduled songs play: the music fades out before, and goes on after it. quick: by hand)
    apply: async (p, tvTo, quick = false) => {
      profile = p; const quiet = times.songsNow() === 'scheduled', music = (on) => (audio && audio.running && audio.player ? audio.player.setQuiet(on, quick ? 0.4 : undefined) : null);
      if (quiet) await music(true);
      if (tvTo) tv.timedSet(tvTo);
      await applyProfile();
      if (!quiet) await music(false);
    },
    // the sound cards then: tv, the TV's while it shows that mode, with that choice of its card ('': as in the settings; null:
    // it has no sound — note: why, when it should have) · usual: the one of the settings · list: to choose from · of(card): a schedule's own card
    // ('main': the audio player's) → { card: its name, same: the TV's sound comes from it too }
    cards: (mode, pick = '', pickName = '') => {
      const on = audio && audio.running && audio.player, list = (on ? audio.player.devList : sound.list) || [], own = (on ? audio.player.outCard() : cfg.get('audio.outputDeviceId')) || 'default';
      const name = (id) => (list.find(d => d.id === id) || {}).label || (id === 'default' || id === 'auto' ? 'System default' : (id === own && cfg.get('audio.outputDeviceName')) || 'another sound card');
      const o = tv.opts(), ports = tv.ports() || [], port = tv.portFor(o, ports) || ports.find(p => p.id === o.port) || null, tvs = (x) => tv.soundDev({ ...o, mode: mode || o.mode, ...x }, port);
      const s = tvs(pick ? { sound: pick, soundName: pickName } : {}), d = s.d, u = tvs({}).d;
      return { tv: d ? d.label || name(d.id) : null, note: s.note || '', muted: o.mute || !o.volume, sound: o.sound, usual: o.sound === 'off' ? 'no sound' : u ? u.label || name(u.id) : o.sound === 'tv' ? tv.tvSoundLabel() : o.soundName || '', hdmi: tv.tvSoundLabel(), list: list.filter(x => x.id !== 'default' && x.id !== 'auto').map(x => ({ id: x.id, label: x.label })), of: (card) => { const id = !card || card === 'main' ? own : card; return { card: name(id), same: !!d && tv.cardKey(d.id) === tv.cardKey(id) }; } };
    },
    fade: async () => { if (audio && audio.running && audio.player) await audio.player.fadeAway(); },
    // the video player's queue starts once the TV is ready for it (after the start screen); a video that plays by then stays
    play: (still) => {
      let n = 0; clearInterval(queueT);
      const go = () => {
        if (++n > 900 || !videoOn || !still() || player.playing) return clearInterval(queueT);
        if (!started || tv.starting() || !player.active()) return;
        clearInterval(queueT);
        if (!player.S.queue.length) { log('timed changes: the video queue is empty — nothing to play'); return; }
        player.setPaused(false).catch((e) => log(`timed changes: ${e.message}`));
      };
      queueT = setInterval(go, opts.resumeTick || 1000); queueT.unref?.();
    } });
  tv.timedShow = () => times.showNow();
  tv.timedSound = () => times.soundNow();
  async function setProfile(p) {
    if (!Profiles.valid(p)) return { ok: false, error: 'Choose one of: ' + Profiles.PROFILES.join(', ') };
    if (profile === Profiles.INTERNAL) { profile = p; cfg.set({ profile: p }); cfg.saveNow(); await applyProfile(); return { ok: true, ...pinfo() }; }
    const r = await times.choose(p);
    return { ok: true, ...pinfo(), ...(r.aside ? { aside: r.aside } : {}) };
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
    profile: () => profile, profileInfo: pinfo, setProfile, setDisplayModes, profileList: () => Profiles.all(picks()), times,
    lock: opLock,
  };
  // the operator lock on this API too: the requests the audio page locks (the same names: the Scheduler, NAS, TV screen,
  // Wi-Fi, network, updates, the remote key, restart …) and the Settings only this API has
  const lockGate = (name, params, token) => {
    const l = opLock();
    if (!l || !l.active()) return null;
    if (!MAIN_LOCKED.has(name)) return l.gate(name, params, token);
    if (l.valid(token)) { l.touch(token); return null; }
    return { ok: false, locked: true, error: LOCKED_MSG };
  };
  const { handlers, runCommand } = makeHandlers(ctx);
  const allowed = (p) => typeof p === 'string' && path.isAbsolute(p) && storage.allowedRoots(library.folders.map(f => f.path)).some(r => isInside(p, r));
  server = createServer({
    player, library, storage, system, tv, thumbs, youtube, handlers, runCommand, getKey: ctx.getKey, allowed, log, version: VERSION, audio, profileInfo: pinfo, pendrive,
    lock: opLock, lockGate, timesSig: () => (times ? times.sig() : ''),
    playerName: () => cfg.get('playerName') || os.hostname(),          // this Pi's name (Settings › This Pi), in the pages' state
    clock12: () => (audio && audio.running ? !!audio.player.S.clock12 : !!cfg.get('audio.clock12')),   // the top bar's clock: 12-hour (one setting with the audio player)
    webDir: path.join(ROOT, 'web'), phoneDir: path.join(ROOT, 'phone'), iconFile: path.join(ROOT, 'web', 'icon.png'),
    uploadIdleMs: opts.uploadIdleMs, wrongKeyLimit: opts.wrongKeyLimit, wrongKeyMs: opts.wrongKeyMs,      // (tests: short times)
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
    get profile() { return profile; }, setProfile, applyProfile, times,
    async start() {
      // the audio player / video player / HDMI screen the profile asks for — or the timed change that is on now: also when
      // the Pi is switched on in the middle of it
      if (profile === Profiles.INTERNAL) await applyProfile();
      else { await times.boot(); await times.sync({ boot: true }); }
      started = true;
      // the library: the folders chosen before; the Pi's own video folder is always in it
      const saved = cfg.get('library', null);
      const list = Array.isArray(saved) ? saved : [{ path: videoDir, enabled: true }];
      library.load(list).catch(() => {});
      sound.start();
      if (opts.tvRun !== false) tv.start();                  // the TV: the queue, or the start screen at power-on
      times.start();
      if (opts.storagePoll !== false) storage.start();
      if (opts.tvNasBoot !== false) tvNas.boot().catch(() => {});      // new TV files from the NAS (it waits for the NAS)
      youtube.autoUpdate();
      youtube.scheduleMoves(20000);
      youtube.resume();                                      // the downloads that were waiting or running when the player was stopped start again
      this.ytTimer = setInterval(() => youtube.autoUpdate(), 6 * 3600000);
      this.ytTimer.unref?.();
      if (opts.autoUpdate !== false) system.autoStart(opts.autoUpdateOpts);      // Settings › This Pi › Update automatically (the Pi only)
      const p = await server.listen(port, opts.host || '0.0.0.0');
      this.port = p;
      log(`BK (Pi) Player ${VERSION} for Raspberry Pi — profile: ${profile} — screen engine: ${engineKind} — ${system.urls(ctx.getKey())[0] || `port ${p} (no network address yet)`}`);
      return p;
    },
    async stop() {
      times.stop(); clearInterval(queueT); await times.busy.catch(() => {});
      clearInterval(nasRescan); clearInterval(this.ytTimer); clearTimeout(youtube.moveTimer); clearTimeout(audioRetry); tvNas.stop(); system.autoStop();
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

