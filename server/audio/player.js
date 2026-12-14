// The player itself — the desktop app's playback rules (renderer/app.js), moved to the Pi.
// Two sound engines: `main` (the speakers) and `cue` (pre-listen on a second sound card). Pages only send
// requests and show what this player reports (state + toasts), so every open browser sees the same thing.
const { EventEmitter } = require('events');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const media = require('./media');
const { clamp, coll, fmtTime, folderName, relShow, isWin, isInside, YT_WATCH, ytWatch, parseYouTube, YT_LIVE_PAGE, liveLinkOf, channelLabel } = require('./util');
const timing = require('./timing');       // song timing, folders in the queue, set times (methods of Player, installed at the end)
const folderLine = require('./folder-queue');
const { StopAt } = require('./stop-at');   // Stop at a time
const { isFolderEntry } = timing;

const LONG_TRACK = 600;                 // seconds — tracks this long remember where you stopped
const TRANSITIONS = [['none', 'Play straight on'], ['gap2', '2 seconds of silence'], ['gap5', '5 seconds of silence'], ['gap10', '10 seconds of silence'],
  ['gap30', '30 seconds of silence'], ['fade3', 'Smooth fade (3 s)'], ['fade5', 'Smooth fade (5 s)'], ['fade8', 'Smooth fade (8 s)']];
const FADE_LENS = timing.FADE_TIMES;       // [1, 2, 3, 5, 8, 10, 15, 20, 30] seconds
const SLEEPS = [['0', 'Off'], ['5', '5 min'], ['10', '10 min'], ['15', '15 min'], ['30', '30 min'], ['45', '45 min'], ['60', '1 hour'], ['90', '1½ hours'], ['120', '2 hours'], ['end', 'After this song']];
const SPEEDS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const QUALITIES = ['128', '192', '256', '320', 'original'];
const PHONE_AFTER = ['resume', 'next', 'stop'];      // when the phone playing through the Pi is done (Bluetooth)
const ANN_LEVELS = [10, 20, 30, 40, 50];            // the announcement button: the music lowered to this %

const qKey = (t) => (t.yt ? 'yt:' + t.yt : isWin ? String(t.path).toLowerCase() : String(t.path));
const isVideo = (t) => !!t && !t.yt && (t.video === true || (t.video === undefined && media.VIDEO_EXT.has('.' + String(t.ext).toLowerCase())));
const slim = (t) => ({ path: t.path, name: t.name, ext: t.ext, root: t.root, rootName: t.rootName, rel: t.rel, ...(t.yt ? { yt: t.yt } : {}), ...(t.video !== undefined ? { video: t.video } : {}) });
const plainSub = (t) => (t.ext === 'LIVE' && !t.yt ? 'YouTube · live channel' : t.yt ? 'YouTube' + (t.rel ? ' · ' + t.rel : '') : (t.rootName || '') + (t.rel ? ' › ' + relShow(t) : ''));
const alreadyText = (already) => (already.length === 1 ? `“${already[0].name || 'YouTube video'}” is already in the queue` : `${already.length} songs are already in the queue`);
const songs = (n) => `${n} song${n === 1 ? '' : 's'}`;
const plural = (n, list) => (n === 1 ? `“${list[0].name || 'YouTube video'}”` : `${n} songs`);
const timeAgo = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); return `${d} day${d > 1 ? 's' : ''} ago`;
};

class Player extends EventEmitter {
  // opts: cfg, library, durations, youtube, makeEngine(name), log, version, hostname, timers (tests)
  constructor(opts) {
    super();
    this.cfg = opts.cfg; this.library = opts.library; this.durations = opts.durations; this.youtube = opts.youtube;
    this.log = opts.log || (() => {});
    this.version = opts.version || ''; this.hostname = opts.hostname || '';
    this.hwVolume = opts.hwVolume || null;      // (device id) → the card's own hardware volume to full (alsa.js)
    this.uptime = opts.uptime || (() => require('os').uptime());   // seconds since the Pi started
    this.liveRetryDelays = opts.liveRetryDelays || [2000, 5000, 10000, 30000, 60000];   // reconnecting a live stream
    this.liveRetry = 0; this.liveHardFails = 0; this.liveTimer = null; this.reconnecting = false;
    // a live stream that plays but gives no sound (its position stands still): reconnected after this long
    this.liveStallMs = opts.liveStallMs || 20000; this.liveLastPos = null; this.liveMovedAt = 0;
    this.saveEveryMs = opts.saveEveryMs || 60000;   // the playing position is written to the card once a minute
    // scheduler (scheduler.js decides when; the player plays): a run on the player's own card, songs alongside on another card
    this.makeEngine = opts.makeEngine;
    this.schedRun = null; this.schedN = 0; this.schedEngine = null; this.schedAlong = null;
    this.schedVol = null;          // a scheduled song plays on the player's card: its schedule's own volume (else null: S.volume)
    this.hwBusy = new Set();       // sound cards whose own volume is being checked now (hwCheck)
    this.schedReport = null;      // (ev) => …: what really played, for the Schedule log (audio-mount.js: the Scheduler's report)
    this.schedWhyNext = '';        // why the scheduled song being left is left (Next, an error …), for the Schedule log
    this.schedSoon = [];        // schedules due within the next hour (scheduler.js keeps it up to date)
    this.schedFade = opts.schedFade;                // seconds of fade-out before a scheduled song (default: the fade-out length)
    this.folders = opts.folderQueue || null;        // folder-queue.js: picks the songs of a folder entry (folders in the queue)
    this.playLog = opts.playLog || null;            // play-log.js: the Play log (everything played) — write(lines)
    this.schedItem = opts.schedItem || null;        // (schedule id) → its settings (the Timeline's lengths); app wiring
    this.schedUpcoming = opts.schedUpcoming || null; // (ms ahead) → the schedules due in that time (the Timeline); app wiring
    // the Recorder (wired by audio-mount.js): cardBusy (device id) → a message when that card is the Recorder's (the player
    // then refuses to play on it) | null; recState () → the Recorder's state for the pages (status.rec)
    this.cardBusy = null; this.recState = null;
    // the announcement button: the music lowered to annLevel % while someone speaks (annMul: its share of the volume)
    this.ann = { on: false, level: 20 }; this.annActive = false; this.annMul = 1; this.annTimer = null;
    this.annMs = opts.annMs || [500, 1500];        // (down, back up: ms)
    // skip the silence at the start and the end of songs (silence.js measures each file once; off until turned on)
    this.silence = opts.silence || null; this.trimOn = false; this.trims = new Map(); this.trimAsked = new Map(); this.trimSkip = -1; this.trimFired = -1;
    this.stopAt = new StopAt(this);       // Stop at a time (stop-at.js)
    this.main = opts.makeEngine('main');
    this.cue = opts.makeEngine('cue');
    this.S = {
      queue: [], current: -1, loopMode: 'off', shuffle: false, volume: 80, muted: false, fadeLen: 3,
      favs: [], recent: [], counts: {}, resume: {}, resumeLong: true, speed: 1, timeMode: 'left', stopEach: false,
      transition: 'none', leveling: false, cueOn: true, cueVolume: 80, cueSpeed: 1,
      outputDeviceId: 'default', outputDeviceName: '', cueDeviceId: 'default', cueDeviceName: '',
      ytInfo: {}, ytAddLib: true, ytMode: 'stream', ytWhere: 'end', ytQuality: '192', clearEnd: false, removePlayed: false,
      resumeOnBoot: false, shuffleHistory: [], sleep: null,
      longCut: { on: false, over: 10, play: 3 },       // Settings › Long songs: songs longer than `over` min play only `play` min
      clock12: false, fadeChoice: 0, folderDefaults: null,
    };
    timing.initState(this);
    this.favSet = new Set();
    this.ids = new WeakMap(); this.idN = 0;
    this.ver = { queue: 0, favs: 0, settings: 0, devices: 0, playlists: 0, sched: 0 };
    this.lastToast = '';
    // playback bookkeeping (as in the desktop app)
    this.attempt = 0; this.stopped = false; this.skipTimer = null;
    this.needsLoad = null;          // { startAt } — the current song is chosen but not opened yet (start-up, after Stop)
    this.loading = false; this.wantPlay = false; this.lastError = null;
    this.shuffleDone = new Set();
    this.tGain = 1; this.fadeMul = 1; this.fading = false; this.fadeTimer = null; this.autoStarted = false;
    this.gapTimer = null; this.gapUntil = 0;
    this.sleepTimer = null; this.sleepStopping = false;
    this.errorRun = 0; this.counted = false; this.listened = 0; this.lastTick = -1; this.lastSave = 0;
    this.undoInfo = null;
    // pre-listen
    this.cueTrack = null; this.cueWarned = false;
    // sound cards (extraDevices: the Bluetooth speakers the Pi is connected to — set by app.js)
    this.devList = []; this.devSig = ''; this.sinkNow = { out: null, cue: null }; this.devMissing = { out: false, cue: false };
    this.extraDevices = null;
    // a phone playing through the Pi over Bluetooth: { mac, name, wasPlaying, position } (onPhoneDrop: app.js)
    this.phone = null; this.onPhoneDrop = null;
    this.ytAsked = new Set(); this.ytWaiting = []; this.ytRunning = 0; this.ytState = new Map();
    this.saveSoon = debounceSave(() => this.saveNow(), 300);
    this.timersOn = opts.timers !== false;
    this.wireEngines();
    // a length measured: the queue's pages read the queue again — but a song measured for a page's Songs list (and not in the
    // queue) only goes to the pages as it is ('dur'), so scrolling the list does not make every page read the queue again
    this.durations.onChange = (p, s, list) => {
      if (list) this.emit('dur', { p, s });
      if (!list || this.S.queue.some(t => t.path === p)) { this.ver.queue++; this.changed(); }
    };
    // songs restored at start-up (before the library was scanned) get their library folder names once it is
    this.library.on('change', () => { if (!this.library.folders.some(f => f.scanning)) this.relinkQueue(); });
    if (this.youtube) {
      this.youtube.on('job', (j) => { this.emit('yt', { ...j }); if (j.state === 'saving' && !this.S.queue.some(t => t.yt === j.id)) this.changed(); });
      this.youtube.on('tool', (t) => {
        this.emit('yt', { kind: 'tool', pct: t ? t.pct : 100, done: !t });
        if (t && t.pct === 0) this.toast('Getting the YouTube tool (first time only)…');
        if (!t) { this.toast('YouTube tool ready'); this.changed(); }
      });
      this.youtube.on('moved', (m) => this.fileMoved(m.from, m.to, m.folder, m.quiet));
      this.youtube.on('nas', (r) => this.nasDone(r));
    }
  }

  // ======================= small things =======================
  toast(msg, error = false) { this.lastToast = String(msg || ''); this.emit('toast', { msg: this.lastToast, error: !!error }); }
  said(fallback = '') { return { ok: true, msg: this.lastToast || fallback }; }
  changed() { this.emit('change'); }
  entryId(t) { if (!this.ids.has(t)) this.ids.set(t, ++this.idN); return this.ids.get(t); }
  entryIndex(id) { return this.S.queue.findIndex(t => this.ids.get(t) === +id); }
  isFav(t) { return !!t && this.favSet.has(t.path); }
  dur(t) { if (t.live) return 0; return this.durations.get(t.path) || (t.yt && this.S.ytInfo[t.yt] && this.S.ytInfo[t.yt].d) || 0; }
  // times: queueList's Map(entry → planned start / end) — only the queue's own list has them
  rTrack(t, extra, times) {
    const folder = isFolderEntry(t);
    return { path: t.path, name: t.name || (t.yt ? 'YouTube video' : folderName(t.path)), sub: folder ? 'Folder' : plainSub(t), ext: t.ext || '', dur: folder ? 0 : this.dur(t),
      yt: !!t.yt, video: isVideo(t), fav: this.isFav(t), ...(t.live ? { live: true } : {}),
      ...(t.sched ? { sched: { name: t.sched.name || '', time: t.sched.time || '', ...(t.sched.pre ? { pre: t.sched.pre } : {}) } } : {}), ...(t.yt && this.ytState.get(t.yt) ? { ytState: this.ytState.get(t.yt) } : {}),
      ...(extra && extra.id !== undefined ? this.timingJson(t, times) : {}), ...extra };
  }
  queueChanged() { this.ver.queue++; this.durations.want(this.S.queue.filter(t => !isFolderEntry(t)).map(t => t.path)); this.ytFetchMissing(); this.saveSoon(); this.changed(); }
  get pos() { return this.needsLoad ? this.needsLoad.startAt || 0 : this.main.state.position || 0; }
  get playing() { return this.main.state.loaded && !this.main.state.paused && !this.loading; }

  // ======================= start-up / saving =======================
  async init() {
    const c = this.cfg.data, S = this.S;
    S.volume = c.volume ?? 80; S.muted = !!c.muted;
    S.fadeLen = FADE_LENS.includes(+c.fadeLen) ? +c.fadeLen : 3;
    S.favs = Array.isArray(c.favs) ? c.favs : []; this.favSet = new Set(S.favs.map(t => t.path));
    S.recent = Array.isArray(c.recent) ? c.recent : [];
    S.counts = c.counts && typeof c.counts === 'object' ? c.counts : {};
    S.resume = c.resume && typeof c.resume === 'object' ? c.resume : {};
    S.resumeLong = c.resumeLong !== false;
    S.timeMode = ['left', 'both', 'total'].includes(c.timeMode) ? c.timeMode : 'left';
    S.stopEach = !!c.stopEach; S.transition = this.validTransition(c.transition);
    S.ytInfo = c.ytInfo && typeof c.ytInfo === 'object' ? c.ytInfo : {};
    S.ytAddLib = c.ytAddLib !== false;
    S.ytMode = ['stream', 'download', 'save'].includes(c.ytMode) ? c.ytMode : 'stream';
    S.ytWhere = c.ytWhere === 'next' ? 'next' : 'end';
    S.ytQuality = QUALITIES.includes(String(c.ytQuality)) ? String(c.ytQuality) : '192';
    S.clearEnd = !!c.clearEnd; S.removePlayed = !!c.removePlayed; S.resumeOnBoot = !!c.resumeOnBoot;
    S.clock12 = !!c.clock12; S.fadeChoice = FADE_LENS.includes(+c.fadeChoice) && +c.fadeChoice !== S.fadeLen ? +c.fadeChoice : 0;
    { const r = c.longCut && typeof c.longCut === 'object' ? c.longCut : {}; S.longCut = { on: !!r.on, over: Math.min(600, Math.max(1, Math.round(+r.over) || 10)), play: Math.min(600, Math.max(1, Math.round(+r.play) || 3)) }; }
    S.folderDefaults = c.folderDefaults && typeof c.folderDefaults === 'object' ? folderLine.cleanOpts(c.folderDefaults) : null;
    S.speed = SPEEDS.includes(+c.speed) ? +c.speed : 1;
    S.cueOn = c.cueOn !== false;          // pre-listen turned off: its sound engine doesn't run at all
    S.cueVolume = c.cueVolume ?? 80; S.cueSpeed = SPEEDS.includes(+c.cueSpeed) ? +c.cueSpeed : 1;
    S.outputDeviceId = c.outputDeviceId || 'default'; S.outputDeviceName = c.outputDeviceName || '';
    S.cueDeviceId = c.cueDeviceId || 'default'; S.cueDeviceName = c.cueDeviceName || '';
    S.loopMode = ['off', 'all', 'one'].includes(c.loopMode) ? c.loopMode : 'off';
    S.shuffle = !!c.shuffle;
    { const a = c.announce && typeof c.announce === 'object' ? c.announce : {}; this.ann = { on: !!a.on, level: ANN_LEVELS.includes(+a.level) ? +a.level : 20 }; }
    this.trimOn = !!c.trimSilence;
    this.stopAt.load(c.stopAt);
    await Promise.all([this.main.start(), S.cueOn ? this.cue.start() : null]);
    await this.refreshDevices(true);
    this.main.setSpeed(S.speed); this.main.setLeveling(!!c.leveling); S.leveling = !!c.leveling;
    this.cue.setSpeed(S.cueSpeed); this.applyVolume(); this.applyCueVolume();
    this.library.load(c.folders || []);
    if (Array.isArray(c.queue) && c.queue.length) {
      S.queue = c.queue.map(p => this.restoreTrack(p)).filter(Boolean);
      // each song's own timing (play only part of it, wait after it, a set time), by its place in the saved queue
      const late = [];
      for (const x of Array.isArray(c.queueTiming) ? c.queueTiming : []) {
        const t = S.queue[x.k] && S.queue[x.k].path === x.p ? S.queue[x.k] : S.queue.find(y => y.path === x.p && !y.cut && !timing.hasWait(y) && !y.stopAfter);
        if (t) this.takeTiming(t, x);
        // a set time: kept while it is still to come (a time that passed while the player was off is dropped)
        if (t && +x.at > Date.now() - 60000) t.playAt = +x.at;
        else if (t && x.at) late.push(`“${t.name}” was set to play at ${this.clockFmt(+x.at)} — that time passed while the player was off`);
      }
      if (late.length) setTimeout(() => late.forEach(m => this.toast(m)), 1500).unref?.();
      const cur = c.current >= 0 ? S.queue.findIndex(t => t.path === c.queue[c.current]) : -1;
      if (cur >= 0) {
        S.current = cur;
        // the player was restarted (update, Restart player) while the Pi kept running: carry on playing;
        // after a power-on only when "carry on playing" is chosen
        const restartedOnly = this.uptime() > 180;
        if (c.wasPlaying && (S.resumeOnBoot || restartedOnly)) this.playIndex(cur, { startAt: c.position || 0 });
        else this.needsLoad = { startAt: c.position || 0 };      // never starts by itself (unless "resume after power-on")
      }
      this.queueChanged();
    }
    this.initDone = true;
    if (this.timersOn) {
      this.fadeTick = setInterval(() => this.transitionTick(), 100);
      this.atTimer = setInterval(() => this.atTick(), 1000);        // entries with a set time (their time, their place in the queue)
      this.devTick = setInterval(() => this.refreshDevices().catch(() => {}), 5000);
      this.liveTick = setInterval(() => this.liveWatch(this.main.state.position), 5000);
      this.hwTick = setInterval(() => this.hwCheckAll(), 60000);     // the cards' own volume: still at full?
      this.stopAtTimer = setInterval(() => this.stopAt.tick(), 500);  // Stop at a time
    }
    this.youtube?.scheduleMoves(10000);
    this.changed();
  }
  restoreTrack(p) {
    if (folderLine.isFolderLine(String(p))) return folderLine.folderTrack(String(p));       // a folder in the queue
    const yt = YT_WATCH.exec(String(p));
    if (yt) return this.ytFill(media.ytTrack(yt[1]));
    const lt = this.library.track(p);
    return lt ? { ...lt } : media.makeTrack(String(p));   // not checked on disk here: a NAS may still be waking up
  }
  relinkQueue() {
    let n = 0;
    for (const t of this.S.queue) {
      if (t.yt) continue;
      const lt = this.library.track(t.path);
      if (lt && (t.root !== lt.root || t.rel !== lt.rel)) { Object.assign(t, { root: lt.root, rootName: lt.rootName, rel: lt.rel, ...(lt.video ? { video: true } : {}) }); n++; }
    }
    if (n) { this.ver.queue++; this.changed(); }
  }
  saveNow() {
    if (!this.initDone) return;
    const S = this.S;
    // scheduled songs are not saved in the queue (they only play at their time); while they play, the song
    // they interrupted is saved as the current one
    // (a folder's songs are not saved either: the folder entry is; with one of them playing, the folder is the current)
    const keep = S.queue.filter(t => !t.sched && !t.ff), curT0 = S.queue[S.current];
    const curT = curT0 && curT0.ff ? curT0.ff.entry : curT0;
    const run = this.schedRun;
    const savedCur = curT && curT.sched ? (run && run.interrupted ? keep.indexOf(run.interrupted) : -1) : keep.indexOf(curT);
    const savedPos = curT && curT.sched ? (run ? run.position : 0) : curT0 && curT0.ff ? 0 : this.pos;
    const savedPlaying = this.phone ? this.phone.wasPlaying          // (a phone plays through the Pi: what it interrupted)
      : curT && curT.sched ? !!(run && run.wasPlaying) : this.playing || (this.loading && this.wantPlay) || this.reconnecting;
    this.cfg.set({
      folders: this.library.saved(),
      queue: keep.map(t => t.path), queueTiming: this.timingSave(keep), current: savedCur, position: savedPos, wasPlaying: savedPlaying,
      longCut: S.longCut, clock12: S.clock12, fadeChoice: S.fadeChoice,
      ...(this.folders && this.folders.defaults ? {} : { folderDefaults: S.folderDefaults }),     // (with folder-queue.js its defaults are kept by it, in the same place)
      loopMode: S.loopMode, shuffle: S.shuffle, volume: S.volume, muted: S.muted, fadeLen: S.fadeLen,
      outputDeviceId: S.outputDeviceId, outputDeviceName: S.outputDeviceName, cueDeviceId: S.cueDeviceId, cueDeviceName: S.cueDeviceName,
      favs: S.favs, recent: S.recent, counts: S.counts, resume: S.resume, resumeLong: S.resumeLong, speed: S.speed, timeMode: S.timeMode,
      stopEach: S.stopEach, transition: S.transition, leveling: S.leveling, cueOn: S.cueOn, cueVolume: S.cueVolume, cueSpeed: S.cueSpeed,
      ytInfo: S.ytInfo, ytAddLib: S.ytAddLib, ytMode: S.ytMode, ytWhere: S.ytWhere, ytQuality: S.ytQuality,
      clearEnd: S.clearEnd, removePlayed: S.removePlayed, resumeOnBoot: S.resumeOnBoot,
      announce: { ...this.ann }, trimSilence: this.trimOn, stopAt: this.stopAt.saved(),
    });
  }
  async close() {
    this.saveSoon.cancel(); this.rememberPosition(); this.saveNow(); this.cfg.saveNow();
    if (this.plogCur) this.plogClose('the player was closed');
    for (const t of [this.fadeTick, this.atTimer, this.devTick, this.liveTick, this.hwTick, this.stopAtTimer, this.annTimer, this.sleepTimer, this.fadeTimer, this.gapTimer, this.skipTimer]) { clearInterval(t); clearTimeout(t); }
    for (const t of Object.values(this.schedPreT || {})) clearTimeout(t);
    if (this.schedRun) clearTimeout(this.schedRun.preT);
    await Promise.all([this.main.quit(), this.cue.quit(), this.schedEngine ? this.schedEngine.quit() : null]);
  }

  // ======================= the engines =======================
  wireEngines() {
    const m = this.main;
    m.on('loaded', (d) => {
      const t = this.S.queue[this.S.current];
      if (t && d > 0) { if (t.yt) this.rememberDur(t.yt, d); else this.durations.set(t.path, d); }
      if (t) t._retried = false;
      this.errorRun = 0;
      this.changed();
    });
    m.on('play', () => { this.lastTick = -1; this.plogPlaying(); this.schedPlaying(); this.changed(); this.saveSoon(); });
    m.on('pause', () => { this.onMainPaused(); this.rememberPosition(); this.saveSoon(); this.changed(); });
    m.on('time', (c) => this.onTime(c));
    m.on('ended', () => this.onEnded());
    m.on('error', (msg) => this.onMainError(msg));
    m.on('restarted', () => { this.applyVolume(); this.main.setSpeed(this.S.speed); this.main.setLeveling(this.S.leveling); this.followSavedDevice('out'); });
    const c = this.cue;
    c.on('ended', () => this.cueStopToStart());
    c.on('play', () => this.changed()); c.on('pause', () => this.changed());
    c.on('loaded', (d) => { if (this.cueTrack && d > 0 && !this.cueTrack.yt) this.durations.set(this.cueTrack.path, d); this.changed(); });
    c.on('error', (msg) => { if (this.cueTrack) this.toast(`Can't pre-listen “${this.cueTrack.name || 'YouTube video'}”: ${msg}`, true); this.changed(); });
    c.on('restarted', () => { this.applyCueVolume(); this.cue.setSpeed(this.S.cueSpeed); this.followSavedDevice('cue'); });
  }
  async sourceFor(t) {
    if (t.yt) {
      let s;
      // a live stream from a channel's live page whose broadcast is over (YouTube makes it private, or it is a
      // recording now): what the channel streams live now
      try { s = await this.youtube.stream(t.yt); }
      catch (e) { if (!(await this.followChannel(t))) throw e; s = await this.youtube.stream(t.yt); }
      if (t.live && t.ch && !s.live && await this.followChannel(t)) s = await this.youtube.stream(t.yt);
      if (s.live && !t.live) { t.live = true; const i = this.S.ytInfo[t.yt]; if (i) { i.l = 1; i.d = 0; } this.ver.queue++; }   // went on air after it was added
      if (s.duration) this.rememberDur(t.yt, s.duration);
      return { url: s.url, headers: s.headers, duration: s.duration, live: !!s.live };
    }
    return { file: t.path };
  }

  // ======================= playback =======================
  cancelPending() { this.attempt++; clearTimeout(this.skipTimer); clearTimeout(this.liveTimer); this.reconnecting = false; }
  // lazy: only get ready (start-up); nothing is opened until Play
  async playIndex(i, { autoplay = true, startAt = 0, auto = false, sched = false } = {}) {
    const S = this.S;
    if (!Number.isInteger(i) || i < 0 || i >= S.queue.length || !S.queue[i]) return;
    // a phone plays through the Pi: playing a song here (or a scheduled one) ends that — the phone is disconnected
    if (this.phone) { const t0 = S.queue[i]; await this.dropPhone('player'); i = S.queue.indexOf(t0); if (i < 0) return; }
    if (this.schedRun || (S.queue[S.current] && S.queue[S.current].sched)) { i = this.schedBeforePlay(i, sched); if (i < 0) return; }
    // a folder: some of its songs go in under it and play; leaving a folder's songs: they leave the queue
    if (isFolderEntry(S.queue[i])) {
      const e = S.queue[i];
      this.clearGap();
      if (!autoplay) { S.current = i; this.needsLoad = { startAt: 0 }; this.ver.queue++; this.changed(); return; }      // (chosen: it waits for Play)
      if (this.plogCur && !(this.plogCur.t.ff && this.plogCur.t.ff.entry === e && auto)) this.plogClose('');
      this.atStarted(e);
      if (!auto) { e.pfOn = false; e.pfUsed = 0; }                 // (started by hand: its time starts again)
      i = this.folderLeave(i); if (i < 0) return;
      if (S.queue[S.current] && S.queue[S.current].ff && S.queue[S.current].ff.entry === e) { this.stop(); S.current = -1; }
      return this.playFolderEntry(S.queue.indexOf(e), { autoplay, auto });
    }
    const schedIn = !!(sched && S.queue[i] && S.queue[i].sched);   // (a schedule cutting in: the folder's songs stay — it may come back to them)
    if (!schedIn) { i = this.folderLeave(i); if (i < 0) return; }
    if (this.plogCur && this.plogCur.t !== S.queue[i]) this.plogClose(sched && S.queue[i].sched ? `scheduled “${S.queue[i].sched.name}” (${S.queue[i].sched.time}) cut in` : '');
    this.cancelPending();
    const attempt = this.attempt;
    this.stopped = false; this.needsLoad = null; this.lastError = null;
    this.cancelFade(); this.sleepStopping = false; this.clearGap(); this.cutFor = null; this.cutting = null; this.queueEnded = false;
    this.autoStarted = auto; this.tGain = auto && S.transition.startsWith('fade') ? 0.05 : 1; this.applyVolume();
    S.current = i;
    this.atStarted(S.queue[i]); this.atKeepAhead(); i = S.current;          // (an entry with a set time waits right after this song)
    if (!schedIn) for (const x of S.queue) if (x.pfOn && S.queue[i] !== x && !(S.queue[i].ff && S.queue[i].ff.entry === x)) { x.pfOn = false; x.pfUsed = 0; }   // (another song: a folder's timed turn is over)
    this.pfEnding = false;
    const t = S.queue[i];
    this.resetPlayCount();
    this.main.setSpeed(S.speed);
    this.main.setLoop(this.wantLoop());                          // (a scheduled song plays once)
    const resumeAt = !startAt && S.resumeLong && !t.sched ? (S.resume[t.path] || 0) : 0;
    this.loading = true; this.wantPlay = autoplay;
    this.ver.queue++; this.changed(); this.saveSoon();
    if (t.yt) this.ytHint = setTimeout(() => { if (this.loading && S.queue[S.current] === t && this.attempt === attempt) this.toast('Getting the sound from YouTube…'); }, 1500);
    try {
      const hw = this.hwVolume ? this.hwCheckSoon() : null;      // the card's own volume: still at full? (meanwhile the song is found)
      const src = await this.sourceFor(t);
      if (attempt !== this.attempt) return;
      await this.letGoSound('out');          // the TV screen's videos let go of this card first (if they play there)
      if (attempt !== this.attempt) return;
      if (hw) { await hw; if (attempt !== this.attempt) return; }
      this.volumeFor(t);                     // a scheduled song: its schedule's own volume; any other: the player's
      await this.main.load(src, { paused: !this.wantPlay, startAt });
      if (attempt !== this.attempt) return;
      this.loading = false; clearTimeout(this.ytHint);
      const d = this.main.state.duration;
      if (resumeAt && d >= LONG_TRACK && resumeAt < d - 15) { this.main.seek(resumeAt); this.toast(`Resuming “${t.name}” at ${fmtTime(resumeAt)}`); }
      else if (this.trimOn && startAt < 4) this.trimStart(t, attempt);        // (skip silence: from its first sound)
      if (this.wantPlay && this.main.state.paused) this.main.play();
      this.changed();
    } catch (e) {
      if (attempt !== this.attempt) return;
      this.loading = false; clearTimeout(this.ytHint);
      if (/replaced|stopped/.test(e.message)) return;
      this.onMainError(e.message, { wanted: this.wantPlay });
    }
  }
  togglePlay() {
    const S = this.S;
    // the queue has played to its end: Play starts it again from the top
    if (this.queueEnded && S.queue.length && !this.playing && !this.loading) { this.queueEnded = false; return this.playIndex(0); }
    if (S.current < 0) { if (S.queue.length) this.playIndex(0); return; }
    if (this.reconnecting) { this.pause(); return; }            // Pause while a live stream reconnects: stop trying
    if (this.loading) { this.wantPlay = !this.wantPlay; this.wantPlay ? this.main.play() : this.main.pause(); this.changed(); return; }
    // nothing loaded, or the last try failed: Play tries the song again
    if (!this.main.state.loaded || this.lastError) return this.playIndex(S.current, { startAt: this.needsLoad ? this.needsLoad.startAt : 0 });
    this.stopped = false;
    if (this.main.state.paused) { this.cancelFade(); this.clearGap(); this.main.play(); } else this.main.pause();
    this.changed();
  }
  play() { if (!this.playing && !(this.loading && this.wantPlay)) this.togglePlay(); }
  pause() {
    if (this.phone && this.phone.wasPlaying) { this.phone.wasPlaying = false; this.toast('The music stays paused when the phone is done'); this.changed(); return; }
    if (this.reconnecting) { this.cancelPending(); this.liveRetry = 0; this.needsLoad = { startAt: 0 }; this.changed(); return; }
    if (this.loading) { this.wantPlay = false; this.main.pause(); this.changed(); return; } if (this.playing) { this.main.pause(); this.changed(); } }
  stop() {
    if (this.phone) this.phone.wasPlaying = false;       // (a phone plays through the Pi: the music doesn't come back by itself)
    if (this.plogCur) this.plogClose(this.plogWhy || `stopped at ${fmtTime(this.pos)}`);
    this.cancelPending();
    this.stopped = true; this.loading = false; this.lastError = null;
    this.cancelFade(); this.clearGap(); this.cutting = null; this.pfEnding = false;
    this.rememberPosition();
    this.main.stop(); this.volumeFor(null);
    this.needsLoad = this.S.current >= 0 ? { startAt: 0 } : null;
    if (this.schedRun && !this.schedInternal) this.cancelRun();   // Stop during scheduled songs: they leave the queue
    this.changed(); this.saveSoon();
  }
  seek(s) {
    if (this.needsLoad) { this.needsLoad.startAt = Math.max(0, +s || 0); this.changed(); return; }
    const d = this.main.state.duration;
    if (!this.main.state.loaded || !d) return;
    const to = clamp(+s, 0, d - 0.5);
    this.cutSeek(to);                                  // (past the end of its part: this time it plays on)
    { const v = this.trimOf(this.S.queue[this.S.current]); if (v && v.b && to >= d - v.b + 0.2) this.trimSkip = this.attempt; }   // (into the silence at its end: this time it plays to the file's end)
    this.main.seek(to); this.lastTick = -1; this.changed();
  }
  jump(sec) { if (this.main.state.loaded) this.seek(this.main.state.position + (+sec || 0)); else if (this.needsLoad) this.seek(this.needsLoad.startAt + (+sec || 0)); }
  // Shuffle plays every song once per round; with Loop off the queue ends after the last one, with Loop all
  // a new round starts.
  // A folder's songs: the next of them; after the last, what the folder says (again: the folder once more). Entries
  // waiting for their set time (playAt) and the songs of another folder turn are passed over; shuffle skips them too.
  nextIndex(auto, peek = false) {
    const S = this.S, n = S.queue.length; if (!n) return -1;
    const curE = S.queue[S.current];
    if (curE && curE.ff) {
      for (let k = S.current + 1; k < n; k++) if (S.queue[k].ff && S.queue[k].ff.g === curE.ff.g) return k;
      const fe = curE.ff.entry;
      if (auto && ((this.foOf(fe).then === 'again' && !this.pfTimed(fe)) || this.pfLeft(fe)) && S.queue.includes(fe)) return S.queue.indexOf(fe);   // (again, or more songs while its time is not up)
    }
    if (S.shuffle && n > 1) {
      const cur = S.queue[S.current];
      const done = peek ? new Set(this.shuffleDone) : this.shuffleDone;
      if (cur) done.add(cur);
      let left = [];
      for (let i = 0; i < n; i++) if (i !== S.current && !done.has(S.queue[i]) && !S.queue[i].ff && !S.queue[i].playAt) left.push(i);
      if (!left.length) {
        // every song had its turn: Loop all starts a new round; with Loop off the queue ends here, and the next song
        // started by hand (Play, or Next) begins a new round too — never stuck at "End of queue"
        if (S.loopMode !== 'all' && auto) { if (!peek) this.shuffleDone = new Set(); return -1; }
        if (!peek) this.shuffleDone = new Set(cur ? [cur] : []);
        for (let i = 0; i < n; i++) if (i !== S.current && !S.queue[i].ff && !S.queue[i].playAt) left.push(i);
        if (!left.length) return -1;
      }
      return left[Math.floor(Math.random() * left.length)];
    }
    let k = S.current + 1;
    while (k < n && ((S.queue[k].ff && !(curE && curE.ff && curE.ff.g === S.queue[k].ff.g)) || S.queue[k].playAt)) k++;
    if (k < n) return k;
    if (S.loopMode === 'all' || !auto) return S.loopMode === 'all' ? 0 : -1;
    return -1;
  }
  hasNext() { return this.nextIndex(true, true) !== -1; }      // like nextIndex(true), without changing anything
  // Prev in shuffle goes back through the songs played before (kept as the entries: a folder's songs come and go)
  pushHistory(t) { if (!t) return; const h = this.S.shuffleHistory; h.push(t); if (h.length > 500) h.shift(); }
  next(auto = false) {
    const S = this.S, was = S.current;
    if (S.queue[was] && S.queue[was].sched && this.schedRun) {        // Next during a scheduled song (auto: an error or a live stream's end)
      this.schedWhyNext = auto ? 'it could not be played' : 'Next';
      try { this.schedAdvance(); } finally { this.schedWhyNext = ''; }
      return;
    }
    if (auto && this.folderThenStop(was)) return;
    if (was >= 0) this.pushHistory(S.queue[was]);
    let j = this.nextIndex(auto);
    if (S.removePlayed && !auto && was >= 0) {          // "Remove played": the song skipped with Next leaves the queue too
      this.dropEntry(was);
      if (j > was) j--; else if (j === was) j = -1;
      if (j === -1) { this.stop(); this.needsLoad = null; this.queueChanged(); this.toast('End of queue'); this.queueFinished(); return; }
    }
    if (j === -1) { if (auto) { this.stop(); this.toast('End of queue'); this.queueFinished(); } return; }
    this.playIndex(j);
  }
  prev() {
    const S = this.S;
    if (this.main.state.loaded && this.main.state.position > 3 && this.main.state.duration > 0) { this.seek(0); return; }   // (a live stream can't go back)
    let j = -1;
    if (S.shuffle) while (S.shuffleHistory.length && j < 0) j = S.queue.indexOf(S.shuffleHistory.pop());
    if (j < 0) j = S.current - 1;
    const cf = S.queue[S.current];
    if (cf && cf.ff && j >= 0 && S.queue[j] === cf.ff.entry) j--;      // (not the same folder again)
    if (j < 0) j = S.loopMode === 'all' ? S.queue.length - 1 : 0;
    this.playIndex(j);
  }
  dropEntry(i) {
    const S = this.S, e = S.queue[i]; if (!e) return;
    S.queue.splice(i, 1);
    if (S.current > i) S.current--; else if (S.current === i) S.current = -1;
    S.shuffleHistory = [];
  }
  removeFinished() {
    if (!this.S.removePlayed || this.S.current < 0) return;
    this.dropEntry(this.S.current); this.needsLoad = null; this.queueChanged();
  }
  // byCut: the song was faded out at the end of its part (or its folder's time) — it did not end by itself
  onEnded(byCut = false) {
    const S = this.S, t = S.queue[S.current];
    // the song ended while a fade was on its way to something (a scheduled song, a set time, a folder's time, the end of
    // a part): that happens now — only "Fade out and stop" (nothing after it), below, stays stopped
    if (this.fading && this.fadeThen) {
      if (this.schedRun && !(t && t.sched) && this.schedRun.after === 'resume') this.schedRun.after = 'next';     // (the interrupted song has finished)
      const f = this.fadeThen; this.cancelFade(); f(); return;
    }
    if (this.plogCur) this.plogClose(byCut ? this.plogCutWhy(t) : 'played to the end');
    // the music ended by itself while it was fading out for scheduled songs: they start now (and afterwards the
    // queue goes on with the next song — the interrupted one has finished)
    if (this.schedRun && !(t && t.sched)) {
      // (still before the schedule's own time — it came early to fade the music out: its songs start at the time)
      if (this.schedRun.begin && !this.schedRun.begun && this.schedRun.startAt > Date.now()) { if (this.schedRun.after === 'resume') this.schedRun.after = 'next'; this.cancelFade(); this.schedRun.begin(); return; }
      const first = S.queue.find(x => x.sched && x.sched.run === this.schedRun.id);
      if (first) { if (this.schedRun.after === 'resume') this.schedRun.after = 'next'; this.cancelFade(); this.playIndex(S.queue.indexOf(first), { sched: true }); return; }
    }
    if (t && S.resume[t.path] !== undefined) { delete S.resume[t.path]; this.saveSoon(); }
    if (S.sleep && S.sleep.mode === 'end') { this.stop(); this.setSleep('0'); this.toast('Sleep timer: stopped at the end of the song'); this.removeFinished(); return; }
    if (this.sleepStopping) { this.sleepStopping = false; this.stop(); this.removeFinished(); return; }
    // "Fade out and stop" was still fading when the song ended: stay stopped (the next song is not started)
    if (this.fading) { this.cancelFade(); this.stop(); this.removeFinished(); return; }
    // a scheduled song finished: it leaves the queue; the next scheduled song, or what the schedule says — not a
    // scheduled live stream before its end time: it reconnects (below)
    if (t && t.sched && this.schedRun && !this.schedLiveOn(t)) { t.sched.ended = true; this.schedAdvance(); return; }
    // a live stream never ends by itself: its feed stopped (YouTube's address expired, a network blip) — reconnect
    if (t && t.live) { this.liveReconnect(t, 'the live feed stopped', true); return; }
    const was = S.current;
    if (this.folderThenStop(was)) return;
    if (was >= 0) this.pushHistory(S.queue[was]);
    let j = this.nextIndex(true);
    if (S.removePlayed && was >= 0) {
      this.dropEntry(was);
      if (j > was) j--; else if (j === was) j = -1;
      if (j === -1) { this.stop(); this.needsLoad = null; this.queueChanged(); this.toast('End of queue'); this.queueFinished(); return; }
      this.queueChanged();
    }
    if (j === -1) { this.stop(); this.toast('End of queue'); this.queueFinished(); return; }
    // "wait after this song" (that song only) instead of the usual pause between songs; "stop after it" (that song / folder only)
    // (the last song of a folder's turn: the folder's own "wait after" / "stop after")
    // The wait: for a length of time, until a time of day (passed by now: no wait), or until the next song's set time
    // (that song plays then, the queue goes on after it; no set time to come: no wait)
    const nxt = S.queue[j], leavingE = t && t.ff && !(nxt && ((nxt.ff && nxt.ff.g === t.ff.g) || nxt === t.ff.entry)) ? t.ff.entry : null;
    const waitOf = this.hasWait(t) ? t : this.hasWait(leavingE) ? leavingE : null;
    const waitS = this.waitLen(waitOf), waitBy = waitS ? waitOf : null;
    if (waitOf && !waitS) this.plog(`⌛ No wait after “${waitOf.name}”: ${waitOf.waitNext ? 'no song of the queue has a set time to come' : `${this.hmShow(waitOf.waitUntil)} has passed`}`);
    const toNext = !!(waitBy && waitBy.waitNext);
    const stopBy = t && t.stopAfter ? t : leavingE && leavingE.stopAfter ? leavingE : null;
    const gapF = waitS || (S.transition.startsWith('gap') ? +S.transition.slice(3) : 0);
    if (stopBy) this.plog(`■ Stopped after “${stopBy.name}” (its setting)`);
    else if (S.stopEach) this.plog('■ Stopped after the song (Stop after each song is on)');
    const stopWords = stopBy ? `“${stopBy.name}” (its setting)` : 'the song';
    // a folder next, with "stop" or a wait: its songs are picked when it starts — it waits as the current entry
    if (isFolderEntry(S.queue[j]) && (S.stopEach || stopBy || gapF)) {
      const e = S.queue[j];
      this.folderLeave(j); this.stop(); S.current = S.queue.indexOf(e); this.needsLoad = { startAt: 0 }; this.ver.queue++; this.saveSoon(); this.changed();
      if (S.stopEach || stopBy) { this.toast(`Stopped after ${stopWords} — press Play for “${e.name}”`); return; }
      const goE = () => { if (S.queue[S.current] === e && this.needsLoad) this.playIndex(S.queue.indexOf(e), { auto: true }); };
      this.startGap(gapF, waitBy, toNext ? () => this.waitNextGo(e, goE) : goE);
      return;
    }
    if (S.stopEach || stopBy) { this.playIndex(j, { autoplay: false }); this.toast(`Stopped after ${stopWords} — press Play for the next one`); return; }
    if (gapF) { const ready = S.queue[j]; this.playIndex(j, { autoplay: false }); this.startGap(gapF, waitBy, toNext ? () => this.waitNextGo(ready) : null); return; }
    this.playIndex(j, { auto: true });
  }
  // the queue has played to its end: Play starts it again from the top, and the Timeline shows it that way
  queueFinished() {
    this.queueEnded = true; this.ver.queue++; this.changed();
    this.plog('■ End of the queue');
    if (!this.S.clearEnd || !this.S.queue.length) return;
    setTimeout(() => {
      if (this.playing || this.loading) return;           // something was started in the meantime
      this.stop();
      const S = this.S; S.queue = []; S.current = -1; S.shuffleHistory = []; this.needsLoad = null;
      this.queueChanged();
      this.toast('Queue finished — the list was cleared');
    }, 400);
  }
  onMainError(msg, { wanted } = {}) {
    const S = this.S;
    if (this.stopped || S.current < 0) return;
    const t = S.queue[S.current];
    if (wanted === undefined) wanted = !this.main.state.paused || this.wantPlay;
    this.lastError = msg || 'error'; this.loading = false;
    this.changed();
    if (t && t.live) { this.liveReconnect(t, msg || 'the live feed failed', wanted); return; }
    if (t && t.yt) { this.ytPlayError(t, this.attempt, wanted, msg); return; }
    if (!wanted) { this.toast(`Couldn't open “${t ? t.name : 'the song'}”`, true); return; }
    this.errorRun++;
    if (this.errorRun >= S.queue.length) { this.toast("Couldn't play any song in the queue", true); this.errorRun = 0; return; }
    this.toast(`Couldn't play “${t ? t.name : 'the song'}” — skipping`, true);
    this.scheduleErrorSkip(this.attempt, 600);
  }
  // A live stream that stopped or failed is fetched again and reconnected — every few seconds at first, then
  // once a minute, for as long as it stays chosen and wanted (for 24/7 listening). It moves on only when the
  // broadcast has really ended, or the video keeps answering "not available".
  liveReconnect(t, why, wanted = true) {
    const S = this.S;
    clearTimeout(this.liveTimer);
    const delays = this.liveRetryDelays;
    const wait = delays[Math.min(this.liveRetry, delays.length - 1)];
    this.liveRetry++;
    if (this.liveRetry === 1) this.toast(`The live stream “${t.name || 'YouTube live'}” was interrupted — reconnecting…`);
    this.log(`live: ${String(why).split('\n')[0].slice(0, 160)} — reconnecting in ${wait / 1000} s (try ${this.liveRetry})`);
    this.reconnecting = true; this.lastError = null; this.changed();
    const attempt = this.attempt;
    this.liveTimer = setTimeout(async () => {
      if (attempt !== this.attempt || S.queue[S.current] !== t || this.stopped) { this.reconnecting = false; return; }
      // from a channel's live page: what it streams now (a new broadcast has a new video)
      if (t.ch) {
        await this.followChannel(t);
        if (attempt !== this.attempt || S.queue[S.current] !== t) return;
      }
      this.youtube.invalidate(t.yt);
      let s;
      try { s = await this.youtube.stream(t.yt); }
      catch (e) {
        if (attempt !== this.attempt || S.queue[S.current] !== t) return;
        const passing = /connection|did not answer|timed? ?out|server problem|403|not started yet|sign-in check/i.test(e.message);
        this.liveHardFails = passing ? 0 : (this.liveHardFails || 0) + 1;
        if (this.liveHardFails >= 3) { this.liveEnded(t, e.message); return; }
        this.liveReconnect(t, e.message, wanted);
        return;
      }
      if (attempt !== this.attempt || S.queue[S.current] !== t) return;
      this.reconnecting = false; this.liveHardFails = 0;
      if (!s.live) { this.liveEnded(t, 'the broadcast is over'); return; }
      this.log('live: reconnected');
      this.playIndex(S.current, { autoplay: wanted });
    }, wait);
  }
  // a live item from a channel's live page: the channel's broadcast now, when it is another one than the item's
  // (the item then becomes that one, still with its channel — so after a restart it is followed again)
  async followChannel(t) {
    if (!t || !t.ch || !this.youtube || !this.youtube.liveNow) return false;
    let v;
    try { v = await this.youtube.liveNow(t.ch); } catch { return false; }
    if (!v || !v.id || !v.live || v.id === t.yt) return false;
    this.rememberYt({ id: v.id, title: v.title, channel: v.channel, live: true, ch: t.ch });
    t.yt = v.id; t.path = ytWatch(v.id); t.name = v.title || t.name; t.live = true;
    this.log(`live: the channel streams ${v.id} now`);
    this.ver.queue++; this.saveSoon(); this.changed();
    return true;
  }
  liveEnded(t, why) {
    // a scheduled live stream before its end time: it may come back (a break, a new broadcast on the channel) —
    // tried once a minute until the end time ends it
    if (this.schedLiveOn(t)) {
      this.liveHardFails = 0; this.liveRetry = this.liveRetryDelays.length;
      this.log(`live: ${why} — scheduled until ${new Date(this.schedRun.endAt).toTimeString().slice(0, 5)}: trying again`);
      this.liveReconnect(t, why, true);
      return;
    }
    this.reconnecting = false; this.liveRetry = 0; this.liveHardFails = 0;
    this.log(`live: ended (${why})`);
    this.toast(`The live stream “${t.name || 'YouTube live'}” has ended`);
    this.next(true);
  }
  scheduleErrorSkip(attempt, delay) {
    clearTimeout(this.skipTimer);
    this.skipTimer = setTimeout(() => { if (attempt === this.attempt) this.next(true); }, delay);
  }
  async ytPlayError(t, attempt, wanted, msg) {
    this.errorRun++;
    let why = this.youtube.streamFailed(t.yt, msg), ok = false;
    try { await this.youtube.stream(t.yt); ok = true; } catch (e) { why = e.message || why; }
    if (attempt !== this.attempt || this.S.queue[this.S.current] !== t) return;
    if (ok && !t._retried) { t._retried = true; this.playIndex(this.S.current, { autoplay: wanted }); return; }
    this.setYtState(t.yt, { error: why });
    const name = t.name || 'YouTube video';
    if (!wanted) { this.toast(`Couldn't open “${name}”: ${why} — press Play to try again`, true); this.errorRun = 0; return; }
    if (this.errorRun >= this.S.queue.length) { this.toast(`Couldn't play “${name}”: ${why}`, true); this.errorRun = 0; return; }
    this.toast(`Couldn't play “${name}”: ${why} — skipping`, true);
    this.scheduleErrorSkip(attempt, 1500);
  }
  // ---- play counts (10 s or half a short song really listened) and long-track positions ----
  resetPlayCount() { this.counted = false; this.listened = 0; this.lastTick = -1; }
  onTime(c) {
    this.plogTick(c); this.schedTick(c); this.cutTick(c); this.pfTick(c);        // the Play log, the Schedule log, the end of a part, a folder's time (timing.js)
    if (this.trimOn && this.trimTick(c)) return;                                 // (only silence left: it has ended)
    if (!this.counted) {
      if (this.playing && this.lastTick >= 0) { const d = c - this.lastTick; if (d > 0 && d < 2) this.listened += d; }
      this.lastTick = c;
      if (this.listened >= Math.min(10, (this.main.state.duration || 20) / 2)) { this.counted = true; this.recordPlay(this.S.queue[this.S.current]); }
    }
    if (this.liveRetry && c > 30) this.liveRetry = 0;          // a reconnected live stream has played half a minute: fine again
    if (Date.now() - this.lastSave > this.saveEveryMs) { this.lastSave = Date.now(); this.rememberPosition(); this.saveSoon(); }
  }
  // a live stream "playing" while its position stands still gives no sound — seen with a broadcast that had ended:
  // mpv waits for pieces that never come, with no error. Reconnected like a dropped stream (its channel's
  // broadcast now, when it came from a channel's live page). Looked at every 5 s (a stalled mpv may stop
  // reporting a position at all).
  liveWatch(c) {
    const t = this.S.queue[this.S.current];
    if (!t || !t.live || !this.playing || this.reconnecting) { this.liveLastPos = null; return; }
    const now = Date.now();
    if (c !== this.liveLastPos) { this.liveLastPos = c; this.liveMovedAt = now; return; }
    if (now - this.liveMovedAt < this.liveStallMs) return;
    this.liveLastPos = null;
    this.onMainError(`no sound came for ${Math.round(this.liveStallMs / 1000)} s`, { wanted: true });
  }
  rememberPosition() {
    const S = this.S, t = S.queue[S.current];
    if (!t || !S.resumeLong || !this.main.state.loaded || !(this.main.state.duration >= LONG_TRACK)) return;
    const c = this.main.state.position;
    if (c > 5 && c < this.main.state.duration - 15) {
      delete S.resume[t.path]; S.resume[t.path] = Math.floor(c);
      const keys = Object.keys(S.resume);
      if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete S.resume[k];
    } else delete S.resume[t.path];
  }

  // ======================= modes =======================
  setLoop(mode) {
    this.S.loopMode = ['off', 'all', 'one'].includes(mode) ? mode : 'off';
    this.main.setLoop(this.S.loopMode === 'one' && (!this.S.sleep || this.S.sleep.mode !== 'end'));
    this.settingsChanged();
  }
  cycleLoop() { const m = { off: 'all', all: 'one', one: 'off' }[this.S.loopMode]; this.setLoop(m); this.toast(m === 'off' ? 'Loop: off' : `Loop ${m}: on`); }
  setShuffle(on) { this.S.shuffle = !!on; this.S.shuffleHistory = []; this.shuffleDone = new Set(); this.settingsChanged(); this.toast(this.S.shuffle ? 'Shuffle: on' : 'Shuffle: off'); }
  setStopEach(on, notify) { this.S.stopEach = !!on; if (notify) this.toast(on ? 'Stop after each song: on' : 'Stop after each song: off'); this.settingsChanged(); }
  setRemovePlayed(on, notify) { this.S.removePlayed = !!on; if (notify) this.toast(on ? 'Remove played: on — each song leaves the queue after it has played (or when Next skips it)' : 'Remove played: off — songs stay in the queue'); this.settingsChanged(); }
  setClearEnd(on, notify) { this.S.clearEnd = !!on; if (notify) this.toast(on ? 'Clear at end: on — the queue list is cleared after the last song' : 'Clear at end: off — the queue list stays'); this.settingsChanged(); }
  validTransition(v) { return /^(none|gap(2|5|10|30)|fade(3|5|8))$/.test(v) ? v : 'none'; }
  setTransition(v, notify) {
    this.S.transition = this.validTransition(v);
    if (!this.S.transition.startsWith('fade')) { this.tGain = 1; this.applyVolume(); }
    if (notify) this.toast('Between songs: ' + TRANSITIONS.find(x => x[0] === this.S.transition)[1]);
    this.settingsChanged();
  }
  setSpeed(v, notify = true) {
    this.S.speed = clamp(+v || 1, 0.5, 2);
    this.main.setSpeed(this.S.speed);
    if (notify) this.toast(`Speed: ${this.S.speed}×`);
    this.settingsChanged();
  }
  setLeveling(on, notify) {
    this.S.leveling = !!on; this.main.setLeveling(this.S.leveling);
    if (notify) this.toast(on ? 'Even out loudness: on' : 'Even out loudness: off');
    this.settingsChanged();
  }
  setFadeLen(v) { if (!FADE_LENS.includes(+v)) return false; this.S.fadeLen = +v; this.toast(`Fade-out length: ${this.S.fadeLen} s`); this.settingsChanged(); return true; }
  settingsChanged() { this.ver.settings++; this.saveSoon(); this.changed(); this.emit('settings'); }
  // ---- volume: perceptual curve, × the smooth fade between songs, × the fade-out button / sleep timer ----
  // A scheduled song on the player's card plays at its schedule's own volume (Scheduler › its Volume): schedVol, set
  // when the song is opened. The player's own volume (S.volume — what is saved) stays as it is and is back with the
  // next song that isn't a scheduled one, or when the scheduled songs stop.
  volNow() { return this.schedVol === null ? this.S.volume : this.schedVol; }
  applyVolume() {
    const S = this.S;
    this.main.setVolume(S.muted ? 0 : Math.pow(this.volNow() / 100, 2) * this.tGain * this.fadeMul * this.annMul);
  }
  // the volume for the song about to be opened (t: null — nothing plays: the player's own again)
  volumeFor(t) {
    const v = t && t.sched && Number.isFinite(t.sched.vol) ? t.sched.vol : null;
    if (v === this.schedVol) return;
    this.schedVol = v; this.applyVolume(); this.changed();
  }
  // the volume slider. While scheduled songs play it is theirs: it changes the rest of this schedule's songs now
  // (not the schedule's saved volume, not the player's own)
  setVolume(v) {
    const S = this.S;
    v = clamp(Math.round(+v || 0), 0, 100);
    if (this.schedVol !== null) {
      const m = (S.queue[S.current] || {}).sched, run = this.schedRun;
      this.schedVol = v;
      if (m) for (const x of S.queue) if (x.sched && x.sched.run === m.run && x.sched.id === m.id) x.sched.vol = v;
      if (run && !run.volTold) { run.volTold = true; this.toast(`The volume of the scheduled songs only — yours (${S.volume}%) is back after them`); }
    } else S.volume = v;
    S.muted = false; this.applyVolume(); this.saveSoon(); this.changed();
  }
  changeVolume(d) { this.setVolume(this.volNow() + d); }
  // ---- the sound card's own (hardware) volume: kept at full ----
  // Something else on the Pi may turn it down after the player set it (a login starts PipeWire / WirePlumber, which
  // puts a USB card at 40 %; ALSA's saved state when a card is plugged in): checked when a card is chosen, before
  // every song (so before every scheduled one too) and once a minute. alsa.js: one amixer call when nothing is wrong.
  async hwCheck(id = this.sinkNow.out) {
    if (!this.hwVolume || !id || id === 'default' || this.hwBusy.has(id)) return;
    this.hwBusy.add(id);
    try {
      const turned = await this.hwVolume(id);
      if (Array.isArray(turned) && turned.length) this.log(`sound card “${this.deviceLabel(id) || id}”: its own volume (${turned.join(', ')}) was not at full — set to full`);
    } catch {} finally { this.hwBusy.delete(id); }
  }
  // (waited for before a song is opened, but not for long: a song never starts late because of it)
  hwCheckSoon(id) {
    let tm;
    return Promise.race([this.hwCheck(id), new Promise((r) => { tm = setTimeout(r, 500); tm.unref?.(); })]).finally(() => clearTimeout(tm));
  }
  hwCheckAll() {
    const S = this.S, a = this.schedAlong;
    for (const id of new Set([this.sinkNow.out, S.cueOn ? this.sinkNow.cue : null, a ? a.devId : null])) this.hwCheck(id);
  }
  setMuted(on) { this.S.muted = !!on; this.applyVolume(); this.saveSoon(); this.changed(); }
  // ---- the announcement button (Settings — off until it is turned on): the music is lowered to ann.level % while
  // someone speaks, and comes back up. Nothing else changes (the queue, schedules and timers go on); a scheduled song
  // that starts meanwhile on the player's card is lowered too (annMul is part of every volume of the main engine) ----
  setAnnounceCfg({ on, level } = {}) {
    if (level !== undefined && level !== null) {
      if (!ANN_LEVELS.includes(+level)) return { ok: false, error: 'The music is lowered to 10, 20, 30, 40 or 50 %' };
      this.ann.level = +level;
    }
    if (on !== undefined && on !== null) this.ann.on = !!on;
    if (!this.ann.on && this.annActive) this.announce(false, true);          // (turned off: an announcement on now ends quietly)
    else if (this.annActive) this.announce(true, true);                      // (another level: the music goes there)
    this.settingsChanged();
    if (on !== undefined && on !== null) this.toast(this.ann.on ? 'Announcement button: shown beside the volume' : 'Announcement button: off');
    else this.toast(`Announcement: the music is lowered to ${this.ann.level}%`);
    return { ok: true, announce: { ...this.ann } };
  }
  // on: lowered (down in half a second) · off: back (gently, in 1½ s). quiet: no message, no Play log line
  announce(on, quiet = false) {
    on = !!on && this.ann.on;
    if (on === this.annActive && !quiet) return false;
    this.annActive = on;
    clearInterval(this.annTimer); this.annTimer = null;
    const from = this.annMul, to = on ? Math.pow(this.ann.level / 100, 2) : 1;
    const ms = on ? this.annMs[0] : this.annMs[1], t0 = Date.now();
    const step = () => {
      const k = ms > 0 ? Math.min(1, (Date.now() - t0) / ms) : 1;
      this.annMul = from + (to - from) * k; this.applyVolume();
      if (k >= 1) { clearInterval(this.annTimer); this.annTimer = null; }
    };
    if (ms > 0) this.annTimer = setInterval(step, 40); else step();
    if (!quiet) {
      this.toast(on ? `Announcement: the music is lowered to ${this.ann.level}% — press the button again to bring it back` : 'Announcement over: the music is back');
      this.plog(on ? '📢 Announcement: the music was lowered' : '📢 Announcement over: the music came back');
    }
    this.changed();
    return true;
  }
  // ---- skip the silence at the start and the end of songs (Settings — off until it is turned on) ----
  // Each file is measured once (silence.js: its first and last 40 s): { a: silence at the start, b: at the end }, seconds.
  // A song that starts from its beginning starts at its first sound; when only silence is left, it has ended. Songs from
  // files only (not YouTube, live streams or videos); the song after the one playing is measured ahead of its turn.
  setTrimSilence(on) {
    this.trimOn = !!on; this.settingsChanged();
    this.toast(on ? 'Skip silence at the start and end of songs: on' : 'Skip silence: off');
    const t = this.S.queue[this.S.current];
    if (on && t) this.trimAsk(t);
  }
  trimFor(t) {
    return !!(this.trimOn && this.silence && t && !isFolderEntry(t) && !t.yt && !t.live && !isVideo(t) && !/^[a-z][a-z0-9+.-]+:\/\//i.test(t.path || ''));
  }
  // → Promise({ a, b } | null); small amounts are not worth skipping (0)
  trimAsk(t) {
    if (!this.trimFor(t)) return Promise.resolve(null);
    if (this.trims.has(t.path)) return Promise.resolve(this.trims.get(t.path));
    if (!this.trimAsked.has(t.path)) {
      this.trimAsked.set(t.path, Promise.resolve().then(() => this.silence.get(t.path)).catch(() => null).then((r) => {
        this.trimAsked.delete(t.path);
        const v = r && (r.a >= 0.4 || r.b >= 0.8) ? { a: r.a >= 0.4 ? r.a : 0, b: r.b >= 0.8 ? r.b : 0 } : { a: 0, b: 0 };
        if (this.trims.size > 2000) this.trims.delete(this.trims.keys().next().value);
        this.trims.set(t.path, v); return v;
      }));
    }
    return this.trimAsked.get(t.path);
  }
  trimOf(t) { return this.trimFor(t) ? this.trims.get(t.path) || null : null; }
  // the silence at the end of the song playing now that is skipped (0: none, or not this time)
  trimTail() {
    const v = this.trimOf(this.S.queue[this.S.current]);
    return v && v.b && this.trimSkip !== this.attempt ? Math.max(0, v.b - 0.3) : 0;
  }
  // the song just opened: from its first sound, if it starts at its beginning (measured now if it was not yet)
  trimStart(t, attempt) {
    if (!this.trimFor(t)) return;
    this.trimAsk(t).then((v) => {
      if (!v || !v.a || attempt !== this.attempt || this.S.queue[this.S.current] !== t || !this.main.state.loaded) return;
      const c = this.main.state.position || 0;
      if (c < v.a - 0.3 && c < 4) this.main.seek(Math.max(0, v.a - 0.12));
    });
    // (the song after this one is measured ahead of its turn)
    try { const j = this.nextIndex(true, true); if (j >= 0) this.trimAsk(this.S.queue[j]); } catch {}
  }
  // every position report: only silence is left — the song has ended (Loop one: from its first sound again)
  trimTick(c) {
    if (!this.trimOn || !this.playing || this.fading || this.cutting) return false;
    const v = this.trimOf(this.S.queue[this.S.current]);
    if (!v || !v.b || this.trimSkip === this.attempt) return false;
    const d = this.main.state.duration;
    if (!(d >= 8) || c < d - v.b + 0.3 || c < 2) return false;
    if (this.wantLoop()) { this.main.seek(Math.max(0, v.a - 0.12)); return true; }
    if (this.trimFired === this.attempt) return false;
    this.trimFired = this.attempt;
    this.ownPause = true; try { this.main.pause(); } finally { this.ownPause = false; }
    this.onEnded();
    return true;
  }
  // ---- fade out and stop (button, sleep timer) ----
  cancelFade() { this.fadeThen = null; if (!this.fadeTimer) return; clearInterval(this.fadeTimer); this.fadeTimer = null; this.fading = false; this.fadeMul = 1; this.applyVolume(); }
  // then: instead of pausing at the end, call it (a scheduled song follows the fade)
  fadeOut(seconds = this.fadeNow(), then = null) {
    if (!this.playing || this.fading) { if (then) { this.cancelFade(); then(); } return; }
    this.fading = true; this.fadeThen = then;
    const steps = Math.max(1, Math.round(seconds * 20)); let k = 0;
    // (its own pauses at the end of a fade are not "the user paused" — see onMainPaused)
    const ownPause = () => { this.ownPause = true; try { this.main.pause(); } finally { this.ownPause = false; } };
    this.fadeTimer = setInterval(() => {
      k++; this.fadeMul = Math.max(0, 1 - k / steps); this.applyVolume();
      if (k >= steps && then) {
        clearInterval(this.fadeTimer); this.fadeTimer = null; this.fading = false; this.fadeThen = null;
        ownPause(); this.fadeMul = 1;
        then();
        return;
      }
      if (k >= steps) {
        clearInterval(this.fadeTimer); this.fadeTimer = null; this.fading = false;
        const sleeping = this.sleepStopping; this.sleepStopping = false;
        ownPause(); this.fadeMul = 1; this.applyVolume();
        if (this.plogCur) this.plogClose('faded out and stopped');
        if (sleeping) this.removeFinished();
        this.changed();
      }
    }, 50);
  }
  // ---- between songs: a smooth fade (lower the last seconds, raise the first) or seconds of silence ----
  transitionTick() {
    const S = this.S;
    if (!S.transition.startsWith('fade') || !this.playing || this.fading) return;
    // (skip silence: the song ends at its last sound — the fade is aimed there, not at the end of the file)
    const F = +S.transition.slice(4), d = this.main.state.duration - this.trimTail(), c = this.main.state.position;
    let g = 1;
    const hasNext = S.loopMode !== 'one' && !S.stopEach && this.hasNext();
    if (hasNext && isFinite(d) && d > F * 3 && d - c < F) g = Math.max(0.02, (d - c) / F);
    if (this.autoStarted && c < F && (!isFinite(d) || d > F * 3)) g = Math.min(g, Math.max(0.05, c / F));
    if (this.autoStarted && c >= F) this.autoStarted = false;
    if (Math.abs(g - this.tGain) > 0.01) { this.tGain = g; this.applyVolume(); }
  }
  clearGap() { clearTimeout(this.gapTimer); this.gapTimer = null; this.gapAfter = null; this.gapThen = null; if (this.gapUntil) { this.gapUntil = 0; this.ver.queue++; this.changed(); } }
  // silence before the next song: sec seconds. after: the song / folder whose "wait after" it is (the queue strip and the
  // Play log show it); then: what starts when the time is up (a folder starts by itself), else the waiting song plays
  startGap(sec, after = null, then = null) {
    this.clearGap();
    this.gapUntil = Date.now() + sec * 1000; this.gapAfter = after; this.gapLen = sec; this.gapThen = then;
    this.gapTimer = setTimeout(() => this.endGap(), sec * 1000);
    if (after) this.plog(`⌛ Wait ${fmtTime(Math.round(sec))} after “${after.name}”${after.waitNext ? ' (until the next song’s set time)' : after.waitUntil ? ` (until ${this.hmShow(after.waitUntil)})` : ''}, then the next`);
    this.ver.queue++; this.changed();
  }
  // the silence is over (its time is up, or Play now)
  endGap() {
    const f = this.gapThen;
    this.clearGap();
    if (f) { f(); return; }
    this.gapPlay();
  }
  // the song made ready during the silence plays
  gapPlay() {
    this.wantPlay = true;
    if (this.loading) this.main.play(); else if (this.main.state.loaded) this.main.play(); else this.togglePlay();
    this.changed();
  }
  // ---- sleep timer ----
  setSleep(v) {
    v = String(v);
    clearInterval(this.sleepTimer); this.sleepTimer = null;
    const S = this.S;
    S.sleep = v === 'end' ? { mode: 'end' } : (+v > 0 ? { mode: 'time', until: Date.now() + v * 60000 } : null);
    this.main.setLoop(S.loopMode === 'one' && (!S.sleep || S.sleep.mode !== 'end'));
    if (S.sleep && S.sleep.mode === 'time') this.sleepTimer = setInterval(() => this.sleepCheck(), 1000);
    if (S.sleep) this.toast(S.sleep.mode === 'end' ? 'Sleep timer: stop after this song' : `Sleep timer: ${v} min`);
    this.changed();
  }
  sleepCheck() {
    const S = this.S;
    if (!S.sleep || S.sleep.mode !== 'time') return;
    if (S.sleep.until - Date.now() > 0) return;
    this.setSleep('0');
    if (this.playing) { this.sleepStopping = true; this.fadeOut(Math.max(this.fadeNow(), 5)); }
    this.toast('Sleep timer: playback stopped');
  }
  sleepLeft() { const s = this.S.sleep; return !s ? null : s.mode === 'end' ? 'end' : Math.max(0, Math.round((s.until - Date.now()) / 1000)); }

  // ======================= queue =======================
  splitNew(tracks) {
    const have = new Set(this.S.queue.map(qKey)), fresh = [], already = [];
    for (const t of tracks) { const k = qKey(t); if (have.has(k)) already.push(t); else { have.add(k); fresh.push(t); } }
    return { fresh, already };
  }
  queueIndexOf(t) { const i = this.S.queue.indexOf(t); if (i >= 0) return i; const k = qKey(t); return this.S.queue.findIndex(e => qKey(e) === k); }
  addToQueue(tracks, at) {
    const S = this.S;
    if (!tracks.length) return { added: [], already: [] };
    const { fresh, already } = this.splitNew(tracks);
    if (!fresh.length) { this.toast(tracks.length > 1 && already.length > 1 ? `All ${already.length} songs are already in the queue` : alreadyText(already)); return { added: [], already }; }
    const added = fresh.map(t => ({ ...t }));
    const pos = at === undefined || at === null ? S.queue.length : clamp(+at || 0, 0, S.queue.length);
    S.queue.splice(pos, 0, ...added);
    if (S.current >= pos && S.current !== -1 && at !== undefined && at !== null) S.current += added.length;
    this.queueChanged();
    this.toast((added.length === 1 ? `Added “${added[0].name || 'YouTube video'}”` : `Added ${added.length} songs to the queue`) +
      (already.length ? ` (${already.length === 1 ? '1 was' : already.length + ' were'} already in it)` : ''));
    return { added, already };
  }
  queueAndPlay(list, at) {
    const S = this.S;
    if (!list.length) return;
    const { fresh } = this.splitNew(list);
    if (fresh.length) {
      const added = fresh.map(t => ({ ...t }));
      const pos = Math.min(at, S.queue.length);
      S.queue.splice(pos, 0, ...added);
      if (S.current >= pos && S.current !== -1) S.current += added.length;
      this.queueChanged();
    }
    this.playIndex(this.queueIndexOf(list[0]));
  }
  nextSlot() { return this.S.current >= 0 ? this.S.current + 1 : 0; }
  // "Play next": new songs go right after the playing one; songs already in the queue move up there
  queueNext(list) {
    const S = this.S, curT = S.queue[S.current];
    const items = [], seen = new Set();
    for (const t of list) {
      const k = qKey(t);
      if (seen.has(k) || (curT && qKey(curT) === k)) continue;
      seen.add(k);
      const i = this.queueIndexOf(t);
      items.push(i >= 0 ? S.queue[i] : { ...t });
    }
    if (!items.length) { this.toast(`“${curT ? curT.name : 'That song'}” is playing now`); return; }
    const moved = items.filter(e => S.queue.includes(e)).length;
    const set = new Set(items);
    S.queue = S.queue.filter(e => !set.has(e));
    S.current = curT ? S.queue.indexOf(curT) : -1;
    S.queue.splice(this.nextSlot(), 0, ...items);
    S.shuffleHistory = [];
    this.queueChanged();
    this.toast(`${plural(items.length, items)} will play next` + (moved ? ` (${moved === 1 && items.length === 1 ? 'moved up — it was' : moved + ' moved up — already'} in the queue)` : ''));
  }
  removeFromQueue(i) {
    const S = this.S;
    if (i < 0 || i >= S.queue.length) return;
    this.rememberRemoval(S.queue.filter((_, k) => k !== i));          // (Undo puts it back — only the last removal)
    S.queue.splice(i, 1);
    if (i === S.current) { this.stop(); S.current = -1; this.needsLoad = null; }
    else if (i < S.current) S.current--;
    S.shuffleHistory = [];
    this.queueChanged();
  }
  rememberRemoval(remaining) { this.undoInfo = { before: this.S.queue.slice(), remaining: remaining.slice() }; }
  removeEntries(list) {
    const S = this.S;
    const inQ = new Set(S.queue);
    list = list.filter(t => inQ.has(t));
    if (!list.length) return;
    if (list.length === 1) { const n = list[0].name; this.removeFromQueue(S.queue.indexOf(list[0])); this.toast(`Removed “${n || 'YouTube video'}”`); return; }
    const curT = S.queue[S.current], gone = new Set(list);
    const remaining = S.queue.filter(t => !gone.has(t));
    this.rememberRemoval(remaining);
    S.queue = remaining;
    if (curT && gone.has(curT)) { this.stop(); S.current = -1; this.needsLoad = null; }
    else S.current = curT ? S.queue.indexOf(curT) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    this.toast(`Removed ${list.length} songs from the queue`);
  }
  undo() {
    const S = this.S, u = this.undoInfo;
    if (!u || S.queue.length !== u.remaining.length || S.queue.some((t, i) => t !== u.remaining[i])) { this.undoInfo = null; return false; }
    const playing = S.queue[S.current];
    this.undoInfo = null;
    S.queue = u.before;
    S.current = playing ? u.before.indexOf(playing) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    this.toast('Queue restored');
    return true;
  }
  canUndo() { const S = this.S, u = this.undoInfo; return !!u && S.queue.length === u.remaining.length && S.queue.every((t, i) => t === u.remaining[i]); }
  moveEntries(list, to) {
    const S = this.S;
    list = list.filter(t => S.queue.includes(t));
    if (!list.length) return;
    const curT = S.queue[S.current];
    const set = new Set(list);
    const at = S.queue.slice(0, clamp(to, 0, S.queue.length)).filter(t => !set.has(t)).length;
    const rest = S.queue.filter(t => !set.has(t));
    rest.splice(at, 0, ...list);
    if (rest.every((t, k) => t === S.queue[k])) return;
    S.queue = rest;
    S.current = curT ? S.queue.indexOf(curT) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
  }
  clearQueue() {
    const S = this.S;
    if (!S.queue.length) { this.toast('The queue is already empty'); return; }
    const keep = S.current >= 0 && (this.playing || this.loading) ? S.queue[S.current] : null;
    const remaining = keep ? [keep] : [];
    if (remaining.length === S.queue.length) { this.toast('Only the playing song is in the queue'); return; }
    this.rememberRemoval(remaining);
    S.queue = remaining; S.current = keep ? 0 : -1; S.shuffleHistory = [];
    if (!keep) { this.stop(); this.needsLoad = null; }
    this.queueChanged();
    this.toast(keep ? 'Queue cleared (kept the playing song)' : 'Queue cleared');
  }
  reorderQueue(fn, msg) {
    const S = this.S;
    if (!S.queue.length) { this.toast('The queue is empty'); return; }
    const cur = S.queue[S.current], before = S.queue.length;
    const next = fn(S.queue.slice());
    if (next.length < before) this.rememberRemoval(next);
    S.queue = next;
    S.current = cur ? S.queue.indexOf(cur) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    this.toast(typeof msg === 'function' ? msg(before - S.queue.length) : msg);
  }
  queueTool(tool) {
    const S = this.S;
    const bare = (n) => String(n || '').replace(/^[\s\d._\-–—()\[\]#]+/, '');
    switch (tool) {
      case 'dedupe': return this.reorderQueue(q => {
        const ci = S.current, seen = new Set(ci >= 0 ? [qKey(q[ci])] : []);
        return q.filter((t, i) => { if (i === ci) return true; const k = qKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
      }, n => (n ? `Removed ${n} duplicate${n > 1 ? 's' : ''}` : 'No duplicates found'));
      case 'removePlayed':
        if (S.current <= 0) { this.toast('No played songs above the playing one'); return; }
        return this.reorderQueue(q => q.slice(S.current), n => `Removed ${n} played song${n === 1 ? '' : 's'}`);
      case 'shuffleOnce': return this.reorderQueue(q => {
        const cur = S.queue[S.current]; const rest = q.filter(t => t !== cur);
        for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
        return cur ? [cur, ...rest] : rest;
      }, 'Queue shuffled — the playing song stays first');
      case 'sortName': return this.reorderQueue(q => q.sort((a, b) => coll.compare(bare(a.name), bare(b.name))), 'Queue sorted by name');
      case 'sortFolder': return this.reorderQueue(q => q.sort((a, b) => coll.compare(a.rootName + '/' + a.rel, b.rootName + '/' + b.rel) || coll.compare(a.name, b.name)), 'Queue sorted by folder');
      case 'reverse': return this.reorderQueue(q => q.reverse(), 'Queue order reversed');
      case 'saveYouTube': { const yts = S.queue.filter(t => t.yt); if (!yts.length) { this.toast('There are no YouTube songs in the queue'); return; } this.saveYouTube(yts); return; }
      default: return false;
    }
  }
  // "Play all (replace queue)": these songs become the queue and the first one plays (can be undone)
  replaceAndPlay(tracks) {
    const S = this.S;
    if (!tracks.length) return;
    const fresh = [], seen = new Set();
    for (const t of tracks.map(x => this.ytFill(x))) { const k = qKey(t); if (!seen.has(k)) { seen.add(k); fresh.push({ ...t }); } }
    this.undoInfo = { before: S.queue.slice(), remaining: fresh.slice() };
    this.stop(); this.needsLoad = null;
    S.queue = fresh; S.current = -1; S.shuffleHistory = []; this.shuffleDone = new Set();
    this.queueChanged();
    this.playIndex(S.shuffle && fresh.length > 1 ? Math.floor(Math.random() * fresh.length) : 0);
    this.toast(fresh.length === 1 ? `Playing “${fresh[0].name || 'YouTube video'}”` : `Playing ${fresh.length} songs — the queue was replaced`);
  }
  loadTracks(tracks, replace, missing, label) {
    const S = this.S;
    tracks = tracks.map(t => this.ytFill(t));
    if (replace) { this.stop(); S.queue = []; S.current = -1; this.needsLoad = null; }
    const { fresh, already } = replace ? { fresh: tracks, already: [] } : this.splitNew(tracks);
    S.queue.push(...fresh.map(t => ({ ...t })));
    this.queueChanged();
    this.toast(`${replace ? 'Loaded' : 'Appended'} “${label}” — ${songs(fresh.length)}${missing ? ` (${missing} missing)` : ''}` +
      (already.length ? ` · ${already.length} already in the queue` : ''));
  }

  // ======================= tracks by path =======================
  knownTrack(p) {
    const k = (x) => x && x.path === p;
    return this.library.track(p) || this.S.favs.find(k) || this.S.recent.map(r => r.track).find(k) || Object.values(this.S.counts).map(c => c.track).find(k) || null;
  }
  async tracksFor(paths) {
    const list = (Array.isArray(paths) ? paths : []).slice(0, 5000).map(String);
    const out = [];
    for (const p of list) {
      if (folderLine.isFolderLine(p)) { const ft = folderLine.folderTrack(p); if (ft) out.push(ft); continue; }       // a folder in the queue
      const yt = YT_WATCH.exec(p);
      if (yt) { out.push(this.ytTrackOf(yt[1])); continue; }
      if (YT_LIVE_PAGE.test(p)) { const t = await this.channelNow(p); if (t) out.push(t); continue; }
      const to = this.movedTo(p);             // a YouTube song moved to the NAS since
      if (to) { out.push(this.knownTrack(to) || media.makeTrack(to)); continue; }
      const t = this.knownTrack(p);
      if (t) { out.push(t); continue; }
      try { if (path.isAbsolute(p) && media.isMedia(p) && (await fsp.stat(p)).isFile()) out.push(media.makeTrack(p)); } catch {}
    }
    return media.markVideos(out);
  }
  // where a YouTube song went when it was moved to the NAS (Settings › YouTube) — only once it has left
  movedTo(p) {
    const to = this.youtube && this.youtube.movedTo ? this.youtube.movedTo(p) : null;
    return to && !fs.existsSync(p) ? to : null;
  }
  // playlist entries → tracks (library first; songs of playlists made on a PC are found by folder + file name)
  // (a song's own timing in the playlist — play only part, wait after, a folder's time — goes on its queue entry)
  async resolveEntries(entries) {
    const out = []; let missing = 0;
    const add = (t, e) => { out.push(e && e.timing ? this.takeTiming({ ...t }, e.timing) : t); };
    for (const e of entries) {
      if (folderLine.isFolderLine(e.path)) { const ft = folderLine.folderTrack(e.path, e.title || undefined); if (ft) add(ft, e); else missing++; continue; }
      const yt = YT_WATCH.exec(e.path);
      if (yt) { const t = this.ytTrackOf(yt[1]); if (!t.name && e.title) t.name = e.title; add(t, e); continue; }
      // a YouTube live channel: what it streams live now (not live now: counted as missing)
      if (YT_LIVE_PAGE.test(e.path)) { const t = await this.channelNow(e.path); if (t) add(t, e); else missing++; continue; }
      const to = this.movedTo(e.path);
      let t = to ? this.library.track(to) || media.makeTrack(to) : this.library.track(e.path);
      if (!t) { try { if (path.isAbsolute(e.path) && media.isMedia(e.path) && (await fsp.stat(e.path)).isFile()) t = media.makeTrack(e.path); } catch {} }
      if (!t) t = this.library.byTail(e.path);
      if (t) add(t, e); else missing++;
    }
    await media.markVideos(out);
    return { tracks: out, missing };
  }

  // ======================= favourites & history =======================
  toggleFav(t) {
    if (!t) return;
    const S = this.S;
    if (this.favSet.has(t.path)) { S.favs = S.favs.filter(x => x.path !== t.path); this.favSet.delete(t.path); this.toast(`Removed “${t.name}” from favourites`); }
    else { S.favs.unshift(slim(t)); this.favSet.add(t.path); this.toast(`Added “${t.name}” to favourites`); }
    this.collChanged();
  }
  addFavs(list) {
    let n = 0;
    for (const t of list) if (!this.favSet.has(t.path)) { this.S.favs.unshift(slim(t)); this.favSet.add(t.path); n++; }
    this.collChanged();
    this.toast(n ? `Added ${n} song${n === 1 ? '' : 's'} to favourites` : 'They are already favourites');
  }
  recordPlay(t) {
    if (!t) return;
    const S = this.S, now = Date.now();
    S.recent = [{ track: slim(t), ts: now }, ...S.recent.filter(r => r.track.path !== t.path)].slice(0, 100);
    const c = S.counts[t.path] || { n: 0 };
    c.n++; c.last = now; c.track = slim(t);
    S.counts[t.path] = c;
    const keys = Object.keys(S.counts);
    if (keys.length > 1000) keys.sort((a, b) => S.counts[a].last - S.counts[b].last).slice(0, keys.length - 1000).forEach(k => delete S.counts[k]);
    this.collChanged();
  }
  collTracks(c) {
    const S = this.S;
    if (c === 'fav') return S.favs;
    if (c === 'recent') return S.recent.map(r => r.track);
    if (c === 'most') return Object.values(S.counts).sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 300).map(x => x.track);
    if (c === 'live') return this.ytChannels().map(ch => this.channelTrack(ch));
    return [];
  }
  // ---- YouTube live channels (Settings › YouTube): kept by the channel's live page (…/channel/UC…/live), so they
  // play what the channel streams live at that moment — a broadcast's own link stops working when it ends ----
  ytChannels() { const l = this.cfg.get('ytChannels'); return Array.isArray(l) ? l.filter(c => c && liveLinkOf(c.url)) : []; }
  channelTrack(ch) { return { path: ch.url, name: ch.name || channelLabel(ch.url), ext: 'LIVE', root: 'YouTube', rootName: 'YouTube', live: true }; }
  channelName(url) { const c = this.ytChannels().find(x => x.url === url); return (c && c.name) || channelLabel(url); }
  // a channel's live page → a queue item of what it streams live now (with its channel, followed to its next
  // broadcast), or null when it is not live now
  async channelNow(url) {
    const link = liveLinkOf(url);
    if (!link || !this.youtube || !this.youtube.liveNow) return null;
    let v;
    try { v = await this.youtube.liveNow(link); } catch (e) { v = { error: e.message }; }
    if (!v || !v.id || !(v.live || v.upcoming)) {
      this.toast(`“${this.channelName(link)}” is not live now${v && v.error && !/not live/i.test(v.error) ? ` (${v.error})` : ''}`, true);
      return null;
    }
    this.rememberYt({ id: v.id, title: v.title, channel: v.channel, live: true, ch: link });
    return { ...this.ytTrackOf(v.id), live: true, ch: link };
  }
  collExtra(which, t) {
    if (which === 'most') { const n = (this.S.counts[t.path] || {}).n || 0; return `${n} play${n === 1 ? '' : 's'}`; }
    if (which === 'recent') { const r = this.S.recent.find(x => x.track.path === t.path); return r ? timeAgo(r.ts) : ''; }
    return '';
  }
  removeFromColl(c, p) {
    const S = this.S;
    if (c === 'fav') { if (!this.favSet.delete(p)) return false; S.favs = S.favs.filter(x => x.path !== p); this.toast('Removed from favourites'); }
    else if (c === 'recent') { const n = S.recent.length; S.recent = S.recent.filter(r => r.track.path !== p); if (S.recent.length === n) return false; this.toast('Removed from history'); }
    else if (c === 'most') { if (!S.counts[p]) return false; delete S.counts[p]; this.toast('Play count reset'); }
    else if (c === 'live') { const l = this.ytChannels(), n = l.filter(x => x.url !== p); if (n.length === l.length) return false; this.cfg.set({ ytChannels: n }); this.toast(`Removed the live channel “${channelLabel(p)}”`); }
    else return false;
    this.collChanged(); return true;
  }
  clearColl(c) {
    if (c === 'fav') { this.S.favs = []; this.favSet.clear(); this.toast('Favourites cleared'); }
    else if (c === 'recent') { this.S.recent = []; this.toast('History cleared'); }
    else if (c === 'most') { this.S.counts = {}; this.toast('Play counts reset'); }
    else return false;
    this.collChanged(); return true;
  }
  collChanged() { this.ver.favs++; this.ver.queue++; this.saveSoon(); this.changed(); }

  // ======================= pre-listen =======================
  applyCueVolume() { this.cue.setVolume(Math.pow(this.S.cueVolume / 100, 2)); }
  cueSameCard() { return (this.sinkNow.cue || 'default') === (this.sinkNow.out || 'default'); }
  // Settings › Sound output › Pre-listen on / off. Off: what is in pre-listen closes, its sound engine stops
  // (no second sound card needed, less memory), and pages, the phone and Companion hide it
  async setCueOn(on) {
    const S = this.S;
    on = !!on;
    if (on === S.cueOn) return;
    S.cueOn = on;
    if (!on) {
      if (this.cueTrack) this.stopCue();
      this.devMissing.cue = false; this.sinkNow.cue = null;
      await this.cue.quit();
    } else {
      await this.cue.start();
      this.sinkNow.cue = null;
      this.cue.setSpeed(S.cueSpeed); this.applyCueVolume();
      await this.followSavedDevice('cue');
    }
    this.settingsChanged();
  }
  cueOff() { if (this.S.cueOn) return false; this.toast('Pre-listen is turned off — turn it on in Settings › Sound output', true); return true; }
  async prelisten(t) {
    if (!t || this.cueOff()) return;
    this.cueTrack = t;
    this.cue.stop();
    if (this.devMissing.cue) { this.toast(`Pre-listen sound card “${this.S.cueDeviceName || 'saved card'}” is not connected — choose another one under Sound`, true); this.changed(); return; }
    if (this.cueSameCard() && !this.cueWarned) { this.cueWarned = true; this.toast('Pre-listen is using the same speakers — pick your headphones card for pre-listen'); }
    await this.cueStart();
  }
  async cueStart() {
    const t = this.cueTrack;
    if (!t || this.cueOff()) return;
    if (this.devMissing.cue) { this.toast('Pre-listen sound card is not connected — choose another one under Sound', true); return; }
    this.cue.setSpeed(this.S.cueSpeed); this.applyCueVolume();
    if (this.cue.state.loaded) { this.cue.play(); this.changed(); return; }
    try {
      const src = await this.sourceFor(t);
      if (this.cueTrack !== t) return;
      await this.letGoSound('cue');
      if (this.cueTrack !== t) return;
      await this.cue.load(src, { paused: false, startAt: this.cueAt || 0 });
      this.cueAt = 0;
    } catch (e) { if (!/replaced|stopped/.test(e.message)) this.toast(`Can't pre-listen “${t.name || 'YouTube video'}”`, true); }
    this.changed();
  }
  cuePause() { this.cue.pause(); this.changed(); }
  cueStopToStart() { this.cue.stop(); this.cueAt = 0; this.changed(); }
  stopCue() { this.cue.stop(); this.cueTrack = null; this.cueAt = 0; this.changed(); }
  cueJump(sec) {
    if (!this.cueTrack || !this.cue.state.loaded) return;
    const d = this.cue.state.duration || Infinity;
    this.cue.seek(clamp(this.cue.state.position + sec, 0, Math.max(0, d - 0.5))); this.changed();
  }
  cueSeek(v) { if (this.cue.state.loaded && isFinite(+v)) { this.cue.seek(clamp(+v, 0, this.cue.state.duration - 0.3)); this.changed(); } else if (this.cueTrack) this.cueAt = Math.max(0, +v || 0); }
  cueNextTrack() {
    const qi = this.cueTrack ? this.S.queue.indexOf(this.cueTrack) : -1;
    const from = qi >= 0 ? qi : this.S.current;
    return this.S.queue[from + 1] || null;
  }
  prelistenNext() {
    if (this.cueOff()) return;
    const t = this.cueNextTrack();
    if (!t) { this.toast(this.S.queue.length ? 'No next song in the queue to pre-listen' : 'The queue is empty'); return; }
    this.prelisten(t);
  }
  cueToMain() {
    if (!this.cueTrack) return;
    const t = this.cueTrack, at = this.cue.state.loaded ? this.cue.state.position : 0;
    this.stopCue();
    let i = this.queueIndexOf(t);
    if (i < 0) { i = this.S.current >= 0 ? this.S.current + 1 : this.S.queue.length; this.S.queue.splice(i, 0, { ...t }); this.queueChanged(); }
    this.playIndex(i, { startAt: at });
    this.toast(`Playing “${t.name || 'YouTube video'}” in the main player` + (at >= 1 ? ` from ${fmtTime(at)}` : ''));
  }
  setCueSpeed(v) { this.S.cueSpeed = SPEEDS.includes(+v) ? +v : 1; this.cue.setSpeed(this.S.cueSpeed); this.settingsChanged(); }
  setCueVolume(v) { this.S.cueVolume = clamp(Math.round(+v || 0), 0, 100); this.applyCueVolume(); this.saveSoon(); this.changed(); }

  // ======================= sound cards =======================
  // The cards chosen stay chosen (also after a restart), saved with their name. While the main card is not
  // connected, the sound goes to the system default and moves back by itself when the card is there again.
  // Pre-listen never moves to another card by itself (that could be the speakers everybody hears).
  async refreshDevices(first) {
    const raw = await this.main.listDevices();
    // + the Bluetooth speakers / headphones the Pi is connected to (bluetooth.js)
    let extra = [];
    try { extra = this.extraDevices ? this.extraDevices().map(d => ({ id: d.id, label: d.label })) : []; } catch {}
    const list = [...pickDevices(raw), ...extra];
    const sig = JSON.stringify(list);
    if (sig === this.devSig && !first) return;
    // a card plugged in: say so (it is in every sound card list at once)
    if (!first && this.devSig) {
      const before = new Set(this.devList.map(d => cardOf(d.id) || d.id));
      const added = list.filter(d => d.id !== 'default' && !before.has(cardOf(d.id) || d.id));
      if (added.length) { this.toast(`Sound card connected: ${added.map(d => `“${d.label}”`).join(', ')} — choose it in Settings › Sound output`); this.log(`sound cards: + ${added.map(d => d.label).join(', ')}`); }
    }
    this.devSig = sig; this.devList = list;
    this.ver.devices++;
    await this.followSavedDevice('out');
    await this.followSavedDevice('cue');
    this.changed();
  }
  findDevice(id, name) {
    if (!id || id === 'default') return 'default';
    if (this.devList.some(d => d.id === id)) return id;
    // the same ALSA card under another device type (e.g. saved as plughw:CARD=Audio, now default:CARD=Audio)
    const c = cardOf(id);
    const byCard = c && this.devList.find(d => cardOf(d.id) === c);
    if (byCard) return byCard.id;
    const byName = name && this.devList.find(d => d.label === name);
    return byName ? byName.id : null;
  }
  async route(which, id) {
    const eng = which === 'out' ? this.main : this.cue;
    if (this.sinkNow[which] === id) return;
    // the Recorder records from that card: the player does not play on it (the Recorder never takes the player's card)
    const busy = which === 'out' && this.cardBusy ? this.cardBusy(id) : null;
    if (busy) {
      if (this.busyTold !== id) { this.busyTold = id; this.toast(busy, true); this.log(`sound card ${id}: not played on — ${busy}`); }
      return;
    }
    if (which === 'out') this.busyTold = null;
    if (eng.state.loaded) await this.letGoSound(which, id);      // the TV screen's videos let go of the new card first
    await eng.setDevice(id === 'default' ? 'auto' : id);
    this.sinkNow[which] = id;
    await this.hwCheck(id);                  // the card's own volume to full (and again later: hwCheck)
  }
  async followSavedDevice(which) {
    const S = this.S;
    const [kId, kName] = which === 'out' ? ['outputDeviceId', 'outputDeviceName'] : ['cueDeviceId', 'cueDeviceName'];
    const found = this.findDevice(S[kId], S[kName]);
    if (found && found !== 'default') {
      const d = this.devList.find(x => x.id === found);
      if (found !== S[kId] || (d && d.label !== S[kName])) { S[kId] = found; if (d) S[kName] = d.label; this.saveSoon(); }   // same card, new id or name
    }
    const label = S[kName] || 'the saved sound card';
    if (which === 'cue') {
      if (!S.cueOn) { this.devMissing.cue = false; return; }     // pre-listen off: its card is not looked for
      if (!found) {
        if (!this.devMissing.cue) {
          this.devMissing.cue = true;
          if (this.cueTrack && !this.cue.state.paused) { this.cue.pause(); this.toast(`Pre-listen stopped: “${label}” is not connected — choose another card for pre-listen`, true); }
          this.changed();
        }
        return;
      }
      if (this.devMissing.cue) { this.devMissing.cue = false; this.toast(`Pre-listen sound card “${label}” is connected again`); this.changed(); }
      await this.route('cue', found);
      return;
    }
    if (!found) {
      if (!this.devMissing.out) { this.devMissing.out = true; this.toast(`“${label}” is not connected — playing on the default sound card for now`, true); this.changed(); }
      await this.route('out', 'default');
      return;
    }
    if (this.devMissing.out) { this.devMissing.out = false; this.toast(`Back on “${label}”`); this.changed(); }
    await this.route('out', found);
  }
  async chooseDevice(which, id) {
    const S = this.S;
    const d = this.devList.find(x => x.id === id);
    // a card the Recorder records from: refused (the music would go into the recording)
    const busy = which === 'out' && this.cardBusy ? this.cardBusy(d ? d.id : 'default') : null;
    if (busy) { this.toast(busy, true); return { ok: false, error: busy }; }
    if (which === 'out') { S.outputDeviceId = d ? d.id : 'default'; S.outputDeviceName = d ? d.label : ''; }
    else { S.cueDeviceId = d ? d.id : 'default'; S.cueDeviceName = d ? d.label : ''; }
    this.sinkNow[which] = null;
    await this.followSavedDevice(which);
    this.ver.devices++; this.saveSoon(); this.changed();
    this.toast(`${which === 'out' ? 'Playing on' : 'Pre-listen on'} “${d ? d.label : 'System default'}”`);
    if (which === 'cue' && this.cueSameCard()) this.toast('Pre-listen is using the same sound card as the speakers');
    return { ok: true };
  }
  deviceLabel(id) { return (this.devList.find(d => d.id === id) || {}).label || ''; }

  // ======================= YouTube =======================
  // (h: the channel's live page it came from — a live stream that ends is followed to the channel's next one)
  ytTrackOf(id) { const i = this.S.ytInfo[id] || {}; const t = media.ytTrack(id, i.t || '', i.c || ''); if (i.l) t.live = true; if (i.h) t.ch = i.h; return t; }
  ytFill(t) {
    if (!t || !t.yt) return t;
    const i = this.S.ytInfo[t.yt];
    if (i) { if (!t.name) t.name = i.t || ''; if (!t.rel) t.rel = i.c || ''; if (i.l) t.live = true; if (i.h && !t.ch) t.ch = i.h; }
    return t;
  }
  rememberYt(v) {
    if (!v || !v.id) return;
    const had = this.S.ytInfo[v.id] || {};
    delete this.S.ytInfo[v.id];
    const ch = v.ch || had.h;
    this.S.ytInfo[v.id] = { t: v.title || '', c: v.channel || '', d: v.live ? 0 : v.duration || 0, ...(v.live ? { l: 1 } : {}), ...(ch ? { h: ch } : {}) };
    const keys = Object.keys(this.S.ytInfo);
    for (let k = 0; k < keys.length - 1000; k++) delete this.S.ytInfo[keys[k]];
  }
  rememberDur(id, d) { const i = this.S.ytInfo[id]; if (i && !i.d && !i.l) { i.d = d; this.ver.queue++; } }
  setYtState(id, st) { if (st) this.ytState.set(id, st); else this.ytState.delete(id); this.ver.queue++; this.changed(); }
  ytFetchMissing() {
    if (!this.youtube) return;
    for (const t of this.S.queue) {
      if (!t.yt || this.S.ytInfo[t.yt] || this.ytAsked.has(t.yt) || (this.ytState.get(t.yt) || {}).error) continue;
      this.ytAsked.add(t.yt); this.ytWaiting.push(t.yt);
    }
    while (this.ytRunning < 2 && this.ytWaiting.length) {
      const id = this.ytWaiting.shift();
      this.ytRunning++;
      this.youtube.resolveVideo(id).then((r) => {
        const v = r && r.items && r.items[0];
        if (v) {
          this.rememberYt(v);
          for (const t of this.S.queue) if (t.yt === id) this.ytFill(Object.assign(t, { name: '', rel: '' }));
          this.ver.queue++; this.saveSoon(); this.changed();
          if (v.upcoming) this.setYtState(id, { error: 'this live stream has not started yet' });
        } else this.setYtState(id, { error: (r && r.error) || 'not available' });
      }, () => this.setYtState(id, { error: 'not available' })).finally(() => { this.ytAsked.delete(id); this.ytRunning--; this.ytFetchMissing(); });
    }
  }
  // links pasted on a page → queue (stream), and/or saved as MP3 (download / save only)
  async addYouTube(text, mode, where) {
    const links = parseYouTube(text);
    // a channel's live page (the phone remote): the video it streams live now, remembered with the channel
    const chLive = !links.length && liveLinkOf(text);
    if (chLive) {
      let v;
      try { v = await this.youtube.liveNow(chLive); } catch (e) { v = { error: e.message }; }
      if (!v || !v.id || !v.live) return { ok: false, error: v && v.upcoming ? 'This live stream has not started yet' : (v && v.error) || 'The channel is not live now' };
      return this.ytAddRows([{ mode: 'stream', items: [{ id: v.id, title: v.title, channel: v.channel, live: true, duration: 0, ch: chLive }] }], where);
    }
    if (!links.length) return { ok: false, error: 'That doesn’t look like a YouTube link' };
    const rows = [];
    for (const l of links) {
      try {
        const r = l.kind === 'video' ? await this.youtube.resolveVideo(l.id) : await this.youtube.resolvePlaylist(l.id);
        const items = ((r && r.items) || []).filter(v => !v.unavailable && !v.upcoming);
        if (items.length) rows.push({ mode, items });
        else if (((r && r.items) || []).some(v => v.upcoming)) return { ok: false, error: 'This live stream has not started yet' };
      } catch {}
    }
    if (!rows.length) return { ok: false, error: 'Could not read that link' };
    return this.ytAddRows(rows, where);
  }
  ytAddRows(rows, where) {
    const S = this.S;
    let at = where === 'next' && S.current >= 0 ? S.current + 1 : S.queue.length;
    const toSave = []; let nStream = 0, nDl = 0, nSave = 0, nAlready = 0, nLive = 0;
    for (const r of rows) {
      r.items.forEach(v => this.rememberYt(v));
      // a live stream can only be streamed: "Download" streams it, "Save only" leaves it out
      const live = r.items.filter(v => v.live), notLive = r.items.filter(v => !v.live);
      if (r.mode !== 'stream') nLive += live.length;
      const tracks = (r.mode === 'save' ? notLive : r.items).map(v => this.ytTrackOf(v.id));
      if (r.mode === 'save') { toSave.push(...tracks); nSave += tracks.length; continue; }
      const { fresh, already } = this.splitNew(tracks);
      nAlready += already.length;
      S.queue.splice(at, 0, ...fresh);
      if (S.current >= at && S.current !== -1) S.current += fresh.length;
      at += fresh.length;
      if (r.mode === 'download') {
        const liveIds = new Set(live.map(v => v.id));
        toSave.push(...tracks.filter(t => !liveIds.has(t.yt)));
        nDl += fresh.filter(t => !liveIds.has(t.yt)).length; nStream += fresh.filter(t => liveIds.has(t.yt)).length;
      } else nStream += fresh.length;
    }
    this.queueChanged();
    const fmtName = S.ytQuality === 'original' ? 'M4A' : 'MP3';
    const msg = [nStream && `${nStream} streaming`, nDl && `${nDl} downloading as ${fmtName}`].filter(Boolean).join(' · ') + ((nStream || nDl) ? ' — added to the queue' : '') +
      (nSave ? `${(nStream || nDl) ? ' · ' : ''}saving ${nSave} as ${fmtName} to your folder` : '') +
      (nAlready ? `${(nStream || nDl || nSave) ? ' · ' : ''}${nAlready === 1 ? '1 video was' : nAlready + ' videos were'} already in the queue` : '') +
      (nLive ? ` · live stream${nLive === 1 ? '' : 's'} can only be streamed, not saved` : '');
    this.toast(msg || 'Nothing new added');
    if (toSave.length) {
      const inQ = new Set(S.queue.filter(t => t.yt).map(t => t.yt));
      this.saveYouTube(toSave, (id) => (inQ.has(id) ? 'download' : 'save'));
    }
    return { ok: true, msg: this.lastToast };
  }
  async saveYouTube(tracks, modeOf = () => 'download') {
    const liveSkipped = tracks.filter(t => t.yt && t.live).length;
    const ids = [...new Set(tracks.filter(t => t.yt && !t.live).map(t => t.yt))];
    if (!ids.length) { if (liveSkipped) this.toast('A live stream can only be streamed, not saved'); return; }
    let ok = 0, lastName = '', firstErr = '', pending = 0;
    const saved = [];
    await Promise.all(ids.map(async (id) => {
      this.setYtState(id, { saving: 0 });
      const r = await this.youtube.save(id, this.S.ytQuality, (this.S.ytInfo[id] || {}).t, modeOf(id));
      if (r && r.file) {
        ok++; if (r.pending) pending++; else saved.push(r.file);
        lastName = path.basename(r.file);
        this.setYtState(id, null);
        this.replaceYt(id, media.makeTrack(r.file, r.pending ? undefined : path.resolve(this.youtube.saveFolder())));
      } else { const why = (r && r.error) || 'failed'; firstErr = firstErr || why; this.setYtState(id, { error: 'not saved: ' + why }); }
    }));
    if (ok) {
      const folder = path.resolve(this.youtube.saveFolder());
      let added = false;
      if (ok > pending) {
        if (this.S.ytAddLib && !this.library.find(folder)) { await this.library.add(folder); added = true; this.saveSoon(); }
        else { const lib = this.library.find(folder); if (lib && !lib.scanning) this.library.scan(lib); }
      }
      this.toast((ok === 1 ? `Saved “${lastName}”` : `Saved ${ok} files`) + ` in ${folderName(folder)}` + (added ? ' (folder added to the library)' : '') +
        (pending ? ` — ${pending === 1 ? 'it is' : pending + ' are'} kept on the Pi until the folder is reachable again` : '') + (firstErr ? ` — ${ids.length - ok} failed` : ''));
      // Settings › YouTube › also on the NAS: copy / move them there now (or when the NAS is back)
      if (saved.length) this.youtube.toNas(saved).catch(() => {});
    } else if (firstErr) this.toast(`Couldn't save: ${firstErr}`, true);
  }
  // files copied / moved to the NAS folder (Settings › YouTube), or waiting for the NAS
  nasDone(r) {
    const folder = r.folder ? path.resolve(r.folder) : '';
    if (folder && (r.copied || r.moved)) {
      const lib = this.library.folders.find(f => isInside(folder, f.path));
      if (lib) { if (!lib.scanning) this.library.scan(lib); }
      else if (r.moved && this.S.ytAddLib) { this.library.add(folder); this.saveSoon(); }    // the songs left the Pi: keep them in the library
    }
    const n = r.copied + r.moved, where = folder ? folderName(folder) : 'the NAS';
    const verb = r.moved && !r.copied ? 'Moved' : !r.moved ? 'Copied' : 'Copied / moved';
    const parts = [];
    if (n) parts.push(n === 1 ? `${verb} “${path.basename(r.last)}” to ${where}` : `${verb} ${n} songs to ${where}`);
    if (r.waiting && (r.announce || n)) parts.push(`${r.waiting === 1 ? '1 song waits' : r.waiting + ' songs wait'} for the NAS and ${r.waiting === 1 ? 'goes' : 'go'} there by itself when it is back`);
    if (r.failed) parts.push(`${r.failed === 1 ? '1 song' : r.failed + ' songs'} couldn't be copied to ${where}`);
    if (parts.length) this.toast(parts.join(' · '), !n && !!r.failed);
    this.settingsChanged();
  }
  replaceYt(id, track) {
    const S = this.S, old = ytWatch(id);
    if (S.resume[old]) { S.resume[track.path] = S.resume[old]; delete S.resume[old]; }
    const d = (S.ytInfo[id] || {}).d;
    if (d) this.durations.set(track.path, d);
    S.queue.forEach((t, i) => { if (t.yt === id) S.queue[i] = this.swapEntry(t, { ...track }); });
    this.queueChanged();
  }
  keepId(oldT, newT) { if (this.ids.has(oldT)) this.ids.set(newT, this.ids.get(oldT)); return newT; }
  // a file waiting on the Pi reached its save folder: the queue / favourites / history follow it
  // quiet: one of many (the NAS copy of Settings › YouTube): nasDone() then rescans and tells it once
  fileMoved(from, to, folder, quiet = false) {
    const S = this.S;
    const libOf = () => this.library.folders.find(f => isInside(to, f.path));
    const nt = media.makeTrack(to, (libOf() || {}).path || folder);
    let n = 0;
    S.queue.forEach((t, i) => { if (t.path === from) { S.queue[i] = this.swapEntry(t, { ...nt }); n++; } });
    for (const list of [S.favs, S.recent.map(r => r.track), Object.values(S.counts).map(c => c.track)]) for (const t of list) if (t.path === from) Object.assign(t, slim(nt));
    if (S.counts[from]) { S.counts[to] = S.counts[from]; delete S.counts[from]; }
    if (S.resume[from]) { S.resume[to] = S.resume[from]; delete S.resume[from]; }
    if (this.favSet.delete(from)) this.favSet.add(to);
    const d = this.durations.get(from); if (d) this.durations.set(to, d);
    if (this.cueTrack && this.cueTrack.path === from) this.cueTrack = { ...nt };
    // the song playing from the Pi's copy keeps playing; the next time it is opened from the save folder
    if (n) this.queueChanged();
    this.collChanged();                    // favourites / recent / most played are kept with the new place
    if (quiet) return;
    const lib = libOf();
    if (lib) { if (!lib.scanning) this.library.scan(lib); } else if (this.S.ytAddLib) { this.library.add(path.resolve(folder)); this.saveSoon(); }
    this.toast(`Moved “${path.basename(to)}” to ${folderName(folder)}`);
  }

  // ======================= scheduler: songs at set times =======================
  // scheduler.js says when; this plays them. On the player's own card: the music fades out (fade-out length),
  // the scheduled songs are put in the queue right after the playing song (amber in the pages) and play; each
  // leaves the queue when it has played (or is skipped); then what the schedule says: back to the interrupted
  // song (from where it was), the next song in the queue, or stop. Music that wasn't playing isn't started.
  // On another card: the songs play there with their own engine, alongside the music.
  isMainCard(card) {
    if (!card || card === 'main') return true;
    const now = this.sinkNow.out || this.findDevice(this.S.outputDeviceId, this.S.outputDeviceName) || 'default';
    return card === now || (cardOfId(card) && cardOfId(card) === cardOfId(now));
  }
  // endIn (ms from now, optional): the scheduled songs stop then — a YouTube live 07:00 – 08:30 (Scheduler › until)
  // startAt / pre: “fade the playing song out pre seconds before the time” (Scheduler › its fade before): the scheduler
  // calls early; the songs start at startAt (epoch ms) itself
  async schedulePlay(item, label = '', { endIn = 0, endAt: at = 0, startAt = 0, pre = 0 } = {}) {
    const S = this.S;
    const endAt = at || (endIn > 0 ? Date.now() + endIn : 0);
    // NAS / pendrive songs play from their copy on the Pi; a copy that is gone: from where it came from
    const paths = (item.songs || []).map(s => (s.from && !fs.existsSync(s.path) ? s.from : s.path));
    // a channel's live page (…/live): what it streams live now. Not live yet: tried again every 30 s until the end
    // time (or for half an hour), the music meanwhile goes on
    const lives = paths.filter(p => YT_LIVE_PAGE.test(p));
    const found = {};
    for (const url of lives) {
      let v = null;
      try { v = this.youtube ? await this.youtube.liveNow(url) : { error: 'no YouTube here' }; } catch (e) { v = { error: e.message }; }
      if (v && v.id && v.live) { found[url] = v; continue; }
      return this.schedLiveWait(item, label, endAt, url, (v && (v.upcoming ? 'the live stream has not started yet' : v.error)) || 'not live');
    }
    const tracks = [];
    for (const t of await this.tracksFor(paths.filter(p => !found[p]))) tracks.push(this.ytFill(t));
    // (in their places among the songs)
    const ordered = [];
    for (const p of paths) {
      const v = found[p];
      if (v) {
        this.rememberYt({ id: v.id, title: v.title, channel: v.channel, live: true, ch: p });
        ordered.push({ ...this.ytTrackOf(v.id), live: true, ch: p });
      } else { const t = tracks.find(x => x.path === p || (x.yt && YT_WATCH.exec(p) && YT_WATCH.exec(p)[1] === x.yt)); if (t) ordered.push(t); }
    }
    const list = ordered.length ? ordered : tracks;
    clearTimeout((this.schedWaits || {})[item.id]); if (this.schedWaits) delete this.schedWaits[item.id];
    return this.schedStart(item, label, list, endAt, startAt > Date.now() ? { startAt, pre: Math.max(0, Math.min(300, Math.round(+pre || 0))) } : {});
  }
  // a channel not live yet at the start time: again in 30 s, until the end time (or half an hour)
  schedLiveWait(item, label, endAt, url, why) {
    this.schedWaits = this.schedWaits || {};
    const until = endAt || (this.schedWaitUntil && this.schedWaitUntil[item.id]) || Date.now() + 30 * 60000;
    this.schedWaitUntil = { ...(this.schedWaitUntil || {}), [item.id]: until };
    const title = item.name || 'YouTube live';
    if (Date.now() + 30000 >= until) {
      delete this.schedWaitUntil[item.id];
      this.toast(`Schedule “${title}”: the YouTube live did not start before its end time`, true);
      this.log(`schedule: “${title}” ${label} — ${url} not live (${why}); given up`);
      return { ok: false, error: `Not live: ${why}` };
    }
    if (!this.schedWaits[item.id]) {
      this.toast(`Schedule “${title}”: ${why} — trying again every 30 seconds until ${new Date(until).toTimeString().slice(0, 5)}`);
      this.log(`schedule: “${title}” ${label} — ${url}: ${why}; waiting`);
    }
    clearTimeout(this.schedWaits[item.id]);
    this.schedWaits[item.id] = setTimeout(() => {
      delete this.schedWaits[item.id];
      this.schedulePlay(item, label, { endAt }).catch((e) => this.log(`schedule: ${e.message}`));
    }, this.liveWaitMs || 30000);
    this.schedWaits[item.id].unref?.();
    return { ok: true, waiting: true, msg: `Waiting for the YouTube live (${why})` };
  }
  // meta: { startAt, pre } — the schedule came early to fade the music out before its time (see schedulePlay)
  async schedStart(item, label, tracks, endAt, meta = {}) {
    const S = this.S;
    const title = item.name || (tracks[0] && tracks[0].name) || 'Scheduled songs';
    if (!tracks.length) { this.toast(`Schedule “${title}”: none of its songs were found`, true); this.log(`schedule: “${title}” ${label} — no songs found`); return { ok: false, error: 'None of its songs were found' }; }
    if (this.schedWaitUntil) delete this.schedWaitUntil[item.id];
    // “fade the playing song out … s before the time”: until the fade is due — or while there is nothing to fade out
    // (nothing plays, another sound card) — it waits here; its songs start at the time itself
    const startAt = +meta.startAt || 0, preS = +meta.pre || 0;
    const lead = startAt ? startAt - Date.now() : 0;
    if (lead > 250 && !this.schedRun) {
      const on = this.isMainCard(item.card) && this.playing;
      const wait = on ? lead - preS * 1000 : lead;
      if (wait > 60) {
        this.schedPreT = this.schedPreT || {};
        clearTimeout(this.schedPreT[item.id]);
        this.schedPreT[item.id] = setTimeout(() => { delete this.schedPreT[item.id]; this.schedStart(item, label, tracks, endAt, meta); }, Math.min(wait, 500));
        this.schedPreT[item.id].unref?.();
        return { ok: true, waiting: true, msg: `Scheduled ${label}: “${title}” — it starts at its time` };
      }
    }
    if (!this.isMainCard(item.card)) return this.schedAlongside(item, tracks, label, title, endAt);
    let run = this.schedRun;
    const runId = run ? run.id : ++this.schedN;
    const vol = schedVolume(item);          // its own volume (the player's volume slider shows it while its songs play)
    const entries = tracks.map(t => ({ ...t, sched: { run: runId, id: item.id, name: title, time: label, vol, ...(preS ? { pre: preS } : {}) } }));
    const tally = { id: item.id, name: title, time: label, played: 0, notPlayed: 0, from: Date.now() };   // (the Schedule log: one per schedule in the run)
    this.log(`schedule: “${title}” ${label} — ${entries.length} song(s) on the player's card, volume ${vol} %`);
    if (run) {      // another schedule while scheduled songs play: its songs follow them (and its end time counts)
      const last = Math.max(...S.queue.map((t, k) => (t.sched && t.sched.run === run.id ? k : -1)));
      S.queue.splice(last + 1, 0, ...entries);
      run.tallies.push(tally);
      if (endAt && (!run.endAt || endAt > run.endAt)) { run.endAt = endAt; this.schedEndAt(run, endAt, title); }
      this.queueChanged(); this.toast(`Scheduled ${label}: “${title}” plays after the scheduled songs${endAt ? ` (until ${new Date(endAt).toTimeString().slice(0, 5)})` : ''}`);
      return { ok: true };
    }
    const cur = S.queue[S.current], playing = this.playing;
    // in a wait between songs the music is on its way: it goes on after the schedule. What waits — the next song (got
    // ready, not started) or the folder — hasn't played yet: the scheduled songs go in before it, and it follows them
    const waiting = this.gapUntil > Date.now();
    const waitE = waiting && cur ? cur : null;
    run = this.schedRun = {
      id: entries[0].sched.run, after: ['resume', 'next', 'stop'].includes(item.after) ? item.after : 'resume',
      interrupted: waitE || cur || null, position: waitE ? 0 : this.pos, wasPlaying: playing || (this.loading && this.wantPlay) || waiting,
      at: waitE ? S.queue.indexOf(waitE) : S.current >= 0 ? S.current + 1 : 0, waited: !!waitE,
      endAt: endAt || 0, tallies: [tally],
    };
    S.queue.splice(run.at, 0, ...entries);
    if (S.current >= run.at) S.current += entries.length;
    this.queueChanged();
    const fadeMs = playing && startAt ? startAt - Date.now() : 0;      // (> 0: the music fades out until its time)
    this.toast(fadeMs > 250 ? `Scheduled ${label}: “${title}” — the music fades out for ${Math.round(fadeMs / 1000)} s${endAt ? `, it plays until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`
      : `Scheduled ${label}: “${title}”${endAt ? ` until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`);
    // the end time: the scheduled songs stop (a live stream would play on), then what the schedule says
    this.schedEndAt(run, endAt, title);
    const F = Math.max(0.05, this.schedFade !== undefined ? this.schedFade : this.fadeNow());
    const go = () => {
      if (this.schedRun !== run || run.begun) return;
      run.begun = true; clearTimeout(run.preT);
      const first = S.queue.find(t => t.sched && t.sched.run === run.id);
      if (first) this.playIndex(S.queue.indexOf(first), { sched: true });
      else this.schedAdvance({ all: true, how: 'ended: its songs were taken out of the queue', why: 'taken out of the queue' });
    };
    // fading out before its time: the fade ends at the time. The song ends in its fade, or is paused: its songs still
    // start at the time. The fade was stopped: the usual short fade at the time
    const begin = () => {
      if (this.schedRun !== run || run.begun) return;
      clearTimeout(run.preT);
      const ms = startAt - Date.now(), on = this.playing;
      if (ms > 250) {
        if (on) { this.fadeOut(ms / 1000, begin); if (!run.begun) { run.preT = setTimeout(begin, startAt - Date.now() + 400); run.preT.unref?.(); } }
        else { run.preT = setTimeout(begin, Math.min(ms, 500)); run.preT.unref?.(); }
        return;
      }
      if (on && !this.fading) this.fadeOut(F, go); else { this.cancelFade(); go(); }
    };
    run.startAt = startAt; run.begin = begin;
    if (fadeMs > 250) begin();
    else if (playing) this.fadeOut(F, go); else go();
    return { ok: true };
  }
  schedEndAt(run, endAt, title) {
    clearTimeout(this.schedEndTimer);
    if (!endAt) return;
    this.schedEndTimer = setTimeout(() => {
      if (this.schedRun !== run) return;
      this.log(`schedule: “${title}” — its end time (${new Date(endAt).toTimeString().slice(0, 5)})`);
      this.toast(`Schedule “${title}” ended at ${new Date(endAt).toTimeString().slice(0, 5)}`);
      this.schedAdvance({ all: true, how: `stopped at its end time ${this.clockFmt(endAt)}`, why: 'its end time came' });
    }, Math.max(0, endAt - Date.now()));
    this.schedEndTimer.unref?.();
  }
  // a scheduled live stream that stopped before its end time: it is still wanted — tried again (not "done")
  schedLiveOn(t) { const run = this.schedRun; return !!(t && t.live && t.sched && run && run.endAt && Date.now() < run.endAt - 5000); }
  // before any song starts: a scheduled song that was playing leaves the queue; picking a song that isn't
  // part of the scheduled run ends the run (its waiting songs leave the queue too)
  schedBeforePlay(i, fromSched) {
    const S = this.S, run = this.schedRun, target = S.queue[i], prev = S.queue[S.current];
    const other = !!(run && !fromSched && !(target && target.sched && target.sched.run === run.id));
    if (prev && prev.sched && prev !== target) {
      this.schedSongLeft(prev, other ? 'another song was chosen' : this.schedWhyNext || 'another scheduled song was chosen');
      this.dropEntry(S.queue.indexOf(prev));
    }
    if (other) {
      for (const x of this.runSongs(run)) this.schedSongLeft(x, 'another song was chosen');
      this.schedRunEnded(run, 'ended — another song was chosen', `“${target ? target.name : ''}”`);
      S.queue = S.queue.filter(t => !(t.sched && t.sched.run === run.id));
      const c = S.queue[S.current]; this.schedRun = null;
      S.current = c ? S.queue.indexOf(c) : -1;
      this.log('schedule: run ended — another song was chosen');
    }
    this.ver.queue++;
    return S.queue.indexOf(target);
  }
  // a scheduled song finished (or Next): the next one, or what the schedule says
  // how / why: for the Schedule log (how the run ended, why its songs were left)
  schedAdvance({ all = false, how = '', why = '' } = {}) {
    const S = this.S, run = this.schedRun, cur = S.queue[S.current];
    const rest = run ? S.queue.filter(t => t.sched && t.sched.run === run.id && t !== cur) : [];
    if (rest.length && !all) { this.playIndex(S.queue.indexOf(rest[0]), { sched: true }); return; }
    // (the log: the song playing, the songs that didn't get their turn, and how it ended)
    if (cur && cur.sched) this.schedSongLeft(cur, why || this.schedWhyNext || 'ended by hand');
    for (const x of rest) this.schedSongLeft(x, why || 'the schedule was ended');
    if (run) {
      // (what follows, as below: worked out on the queue without the scheduled songs)
      const left = S.queue.filter(t => !(t.sched && t.sched.run === run.id) && t !== cur);
      const back = run.interrupted && left.includes(run.interrupted) ? run.interrupted : null;
      // the next song: in a wait, the one that was waiting; else what follows the interrupted song — worked out as at
      // the end of any song (shuffle, loop, a folder's next song); none: the end of the queue
      if (run.waited) run.nextE = back;
      else if (back) {
        const q0 = S.queue, c0 = S.current;
        S.queue = left; S.current = left.indexOf(back);
        try { const j = this.nextIndex(true, true); run.nextE = j >= 0 ? left[j] : null; } catch { run.nextE = null; } finally { S.queue = q0; S.current = c0; }
      } else run.nextE = left[Math.min(run.at, left.length - 1)] || null;
      const nx = run.nextE;
      const still = run.wasPlaying ? '' : ' (not started: the music wasn’t playing)';
      this.schedRunEnded(run, how || (all ? 'ended by hand' : 'finished'),
        run.after === 'resume' && back ? `back to “${back.name}”${still}` : run.after === 'next' && nx ? `the next song “${nx.name}”${still}` : back ? `stopped at “${back.name}”` : 'stopped');
    }
    // the run is over: its songs leave the queue
    S.queue = S.queue.filter(t => !(t.sched && run && t.sched.run === run.id));
    if (cur && cur.sched && S.queue.includes(cur)) S.queue.splice(S.queue.indexOf(cur), 1);
    this.schedRun = null;
    S.current = -1; S.shuffleHistory = [];
    this.schedInternal = true;
    try {
      this.main.stop(); this.volumeFor(null); this.cancelPending(); this.needsLoad = null;      // (the player's own volume again)
      const back = run && run.interrupted && S.queue.includes(run.interrupted) ? S.queue.indexOf(run.interrupted) : -1;
      const nextAt = run && run.nextE ? S.queue.indexOf(run.nextE) : -1;
      const after = run ? run.after : 'stop';
      this.log(`schedule: done — ${after}`);
      if (after === 'resume' && back >= 0) {
        if (run.wasPlaying) this.playIndex(back, { startAt: run.position, sched: true });
        else { S.current = back; this.needsLoad = { startAt: run.position }; }
      } else if (after === 'next' && nextAt >= 0 && S.queue[nextAt]) {
        if (run.wasPlaying) this.playIndex(nextAt, { sched: true });
        else { S.current = nextAt; this.needsLoad = { startAt: 0 }; }
      } else {
        if (back >= 0) { S.current = back; this.needsLoad = { startAt: run.position }; }
        this.stopped = true;
      }
    } finally { this.schedInternal = false; }
    this.queueChanged();
  }
  // Stop during scheduled songs: they leave the queue; the interrupted song is the current one again (stopped)
  cancelRun() {
    const S = this.S, run = this.schedRun;
    if (!run) return;
    for (const x of this.runSongs(run)) this.schedSongLeft(x, 'Stop');
    this.schedRunEnded(run, 'stopped (Stop)', 'stopped');
    S.queue = S.queue.filter(t => !(t.sched && t.sched.run === run.id));
    this.schedRun = null;
    const back = run.interrupted ? S.queue.indexOf(run.interrupted) : -1;
    S.current = back; this.needsLoad = back >= 0 ? { startAt: run.position } : null;
    this.log('schedule: stopped');
    this.queueChanged();
  }
  // ---- the Schedule log: what really played (the Scheduler writes it; Scheduler › History shows it) ----
  // A scheduled song counts as played when it played to its end or more than half of it (a live stream: always);
  // otherwise it was skipped (with why), or not reached (the schedule ended before its turn).
  runSongs(run) { return run ? this.S.queue.filter(x => x.sched && x.sched.run === run.id) : []; }
  schedRep(ev) { try { if (this.schedReport) this.schedReport(ev); } catch (e) { this.log(`schedule log: ${e.message}`); } }
  // the engine started playing a scheduled song: when its time on air began
  schedPlaying() { const c = this.S.queue[this.S.current]; if (c && c.sched && !c.sched.from) c.sched.from = Date.now(); }
  schedTick(c) {
    const t = this.S.queue[this.S.current], m = t && t.sched; if (!m) return;
    m.pos = c || 0;
    const d = this.main.state.duration; if (d > 0 && !t.live) m.dur = d;
  }
  // how far a song got: { outcome, secs, dur, ended, from, to } (m: its sched / asched marks)
  schedJudge(t, m, outcome = '') {
    const now = Date.now(), live = !!t.live;
    const dur = live ? 0 : m.dur || this.dur(t) || 0;
    let secs = m.from ? (live ? (now - m.from) / 1000 : m.pos || 0) : 0;
    if (m.ended && dur) secs = Math.max(secs, dur);            // (it ran to its end: the last position may not have been reported)
    const ended = !!(dur && secs >= dur - 1.5);
    if (!outcome) outcome = !m.from ? 'notReached' : live || ended || (dur && secs >= dur / 2) ? 'played' : 'skipped';
    return { outcome, secs, dur, ended: ended || live, from: m.from || 0, to: m.from ? now : 0 };
  }
  schedSongLeft(t, why = '', outcome = '') {
    const m = t && t.sched; if (!m || m.reported) return;
    m.reported = true;
    const j = this.schedJudge(t, m, outcome);
    const run = this.schedRun && this.schedRun.id === m.run ? this.schedRun : null;
    const tally = run && (run.tallies || []).find(x => x.id === m.id && x.time === m.time);
    if (tally) { if (j.outcome === 'played') tally.played++; else tally.notPlayed++; }
    this.schedRep({ kind: 'song', id: m.id, name: m.name, time: m.time, title: t.name || '', outcome: j.outcome,
      why: j.outcome === 'played' ? (j.ended ? '' : `more than half played — ${why}`) : why, from: j.from, to: j.to, secs: j.secs, dur: j.dur });
  }
  schedRunEnded(run, how, then) {
    if (!run || run.logged) return;
    run.logged = true;
    for (const x of run.tallies || []) this.schedRep({ kind: 'end', id: x.id, name: x.name, time: x.time, how, then, played: x.played, skipped: x.notPlayed, from: x.from, to: Date.now() });
  }
  // ---- on another sound card: its own engine, alongside the music ----
  async schedAlongside(item, tracks, label, title, endAt = 0) {
    const card = item.card;
    const dev = this.devList.find(d => d.id === card) || this.devList.find(d => cardOfId(d.id) === cardOfId(card));
    if (!dev) { this.toast(`Schedule “${title}”: its sound card is not connected`, true); this.log(`schedule: “${title}” ${label} — card ${card} not connected`); return { ok: false, error: 'Its sound card is not connected' }; }
    // (the Schedule log: each song knows its schedule, each schedule has its tally)
    const tally = { id: item.id, name: title, time: label, played: 0, notPlayed: 0, from: Date.now() };
    tracks = tracks.map(t => ({ ...t, asched: { id: item.id, name: title, time: label, tally } }));
    if (this.schedAlong) {      // already playing there: these follow
      this.schedAlong.list.push(...tracks); this.schedAlong.tallies.push(tally); this.changed();
      return { ok: true };
    }
    if (!this.schedEngine) {
      this.schedEngine = this.makeEngine('sched');
      await this.schedEngine.start();
      this.schedEngine.on('ended', () => { const a = this.schedAlong, t = a && a.list[a.i]; if (t && t.asched) t.asched.ended = true; this.alongNext(); });
      this.schedEngine.on('error', (msg) => { this.log(`schedule: alongside: ${msg}`); this.alongNext('it could not be played'); });
      this.schedEngine.on('play', () => { const a = this.schedAlong, t = a && a.list[a.i]; if (t && t.asched && !t.asched.from) t.asched.from = Date.now(); this.changed(); });
      this.schedEngine.on('time', (c) => {
        const a = this.schedAlong, t = a && a.list[a.i], m = t && t.asched; if (!m) return;
        m.pos = c || 0; const d = this.schedEngine.state.duration; if (d > 0 && !t.live) m.dur = d;
      });
      this.schedEngine.on('pause', () => this.changed());
    }
    const eng = this.schedEngine;
    await eng.setDevice(dev.id);
    eng.setVolume(Math.pow(schedVolume(item) / 100, 2));
    eng.setSpeed(1); eng.setLoop(false); eng.setLeveling(this.S.leveling);
    // (devId: that card's own volume is put to full before each of its songs — alongNext — and checked once a minute)
    const a = this.schedAlong = { name: title, time: label, cardLabel: dev.label, devId: dev.id, list: tracks.slice(), i: -1, tallies: [tally] };
    this.log(`schedule: “${title}” ${label} — ${tracks.length} song(s) on ${dev.label}, alongside the music`);
    this.toast(`Scheduled ${label}: “${title}” on ${dev.label}${endAt ? ` until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`);
    // the end time: it stops there too
    clearTimeout(this.alongEndTimer);
    if (endAt) {
      this.alongEndTimer = setTimeout(() => {
        if (this.schedAlong !== a) return;
        this.alongEnded(a, `stopped at its end time ${this.clockFmt(endAt)}`, 'its end time came');
        this.schedAlong = null; this.schedEngine && this.schedEngine.stop();
        this.log(`schedule: “${title}” on ${dev.label} — its end time`); this.changed();
      }, Math.max(0, endAt - Date.now()));
      this.alongEndTimer.unref?.();
    }
    this.alongNext();
    return { ok: true };
  }
  // why: for the Schedule log — what the song being left says about how it was left
  async alongNext(why = 'the next song was started') {
    const a = this.schedAlong;
    if (!a) return;
    if (a.list[a.i]) this.alongSongLeft(a.list[a.i], why);
    a.i++;
    const t = a.list[a.i];
    if (!t) { this.alongEnded(a, 'finished', ''); this.schedEngine.stop(); this.schedAlong = null; this.log('schedule: alongside done'); this.changed(); return; }
    this.changed();
    try {
      const hw = this.hwVolume ? this.hwCheckSoon(a.devId) : null, src = await this.sourceFor(t);
      if (hw) await hw;
      if (this.schedAlong !== a || a.list[a.i] !== t) return;      // (stopped, or another song, meanwhile)
      await this.schedEngine.load(src, { paused: false });
    }
    catch (e) { if (!/replaced|stopped/.test(e.message)) { this.log(`schedule: alongside: ${e.message}`); if (this.schedAlong === a) this.alongNext('it could not be played'); } }
  }
  // (the Schedule log, as for the player's card; the tallies count per schedule)
  alongSongLeft(t, why = '') {
    const m = t && t.asched; if (!m || m.reported) return;
    m.reported = true;
    const j = this.schedJudge(t, m);
    if (j.outcome === 'played') m.tally.played++; else m.tally.notPlayed++;
    this.schedRep({ kind: 'song', id: m.id, name: m.name, time: m.time, title: t.name || '', outcome: j.outcome,
      why: j.outcome === 'played' ? (j.ended ? '' : `more than half played — ${why}`) : why, from: j.from, to: j.to, secs: j.secs, dur: j.dur });
  }
  alongEnded(a, how, why) {
    if (!a || a.logged) return;
    a.logged = true;
    for (const t of a.list) this.alongSongLeft(t, why || 'the schedule ended');
    for (const x of a.tallies || []) this.schedRep({ kind: 'end', id: x.id, name: x.name, time: x.time, how: `${how} (on ${a.cardLabel})`, then: '', played: x.played, skipped: x.notPlayed, from: x.from, to: Date.now() });
  }
  // "Stop" in the Scheduler window: the scheduled songs stop now (on the player's card: what the schedule says next)
  schedStop() {
    let did = false;
    // (and schedules still waiting for a YouTube live to start)
    for (const k of Object.keys(this.schedWaits || {})) { clearTimeout(this.schedWaits[k]); delete this.schedWaits[k]; did = true; }
    this.schedWaitUntil = {};
    if (this.schedAlong) { this.alongEnded(this.schedAlong, 'stopped (Scheduler › Stop)', 'Scheduler › Stop'); this.schedAlong = null; this.schedEngine && this.schedEngine.stop(); did = true; }
    if (this.schedRun) { this.schedAdvance({ all: true, how: 'stopped (Scheduler › Stop)', why: 'Scheduler › Stop' }); did = true; }
    this.changed();
    return did;
  }

  // ======================= Bluetooth: a phone plays through the Pi =======================
  // bluetooth.js says when a phone starts playing to the Pi. The music fades and pauses, and the player lets go
  // of its sound card (the phone plays on it); the song stays the current one, from where it was. The pages show
  // the phone like a scheduled song. When the phone goes away (or "Back to the player"), the music carries on
  // if it was playing. Playing a song meanwhile (or a scheduled one) disconnects the phone.
  // after: what happens when the phone is done (Settings › Bluetooth) — resume (the interrupted song, from where
  // it was) · next (the next song in the queue) · stop — as after scheduled songs; music that wasn't playing
  // isn't started
  async phoneStart({ mac, name, after = 'resume' }) {
    if (this.phone) { if (this.phone.name !== name) { this.phone.name = name; this.changed(); } return; }
    const S = this.S, cur = S.queue[S.current];
    const wasPlaying = !!(this.playing || (this.loading && this.wantPlay) || this.reconnecting);
    this.phone = { mac, name, wasPlaying, position: this.pos, at: Date.now(), after: PHONE_AFTER.includes(after) ? after : 'resume' };
    this.log(`bluetooth: “${name}” plays through the Pi — the player ${wasPlaying ? 'pauses' : 'waits'}`);
    if (this.playing) await new Promise((r) => this.fadeOut(1, r));
    if (!this.phone || this.phone.mac !== mac) return;
    const position = cur && !cur.live ? (this.main.state.loaded ? this.main.state.position || 0 : this.pos) : 0;
    this.phone.position = position;
    this.cancelPending(); this.loading = false; this.cancelFade(); this.clearGap();
    this.rememberPosition();
    this.stopped = true;
    this.main.stop(); this.volumeFor(null);               // the sound card is free for the phone
    this.needsLoad = cur ? { startAt: position } : null;
    await this.letGoSound('out');                         // (and the TV screen's videos let go of it too)
    this.toast(`Bluetooth: “${name}” is playing through the Pi — the player is paused`);
    this.changed(); this.saveSoon();
  }
  // the sound cards the player holds now — the TV screen's videos keep off them (a card plays one sound at a time):
  // the music (also paused, between songs, or a phone playing through the Pi) and pre-listen
  cardsInUse() {
    const S = this.S, out = [];
    const outId = this.sinkNow.out || this.findDevice(S.outputDeviceId, S.outputDeviceName) || 'default';
    if (this.main.state.loaded || this.loading || this.gapUntil || this.reconnecting || this.phone) out.push({ id: outId, what: this.phone ? 'phone' : 'music' });
    if (S.cueOn && this.cue.state.loaded) out.push({ id: this.sinkNow.cue || this.findDevice(S.cueDeviceId, S.cueDeviceName) || 'default', what: 'pre-listen' });
    return out;
  }
  // before a sound card opens (a song, pre-listen, a phone): whoever else uses it lets go first (beforeSound: the TV)
  async letGoSound(which, card = null) {
    if (!this.beforeSound) return;
    const S = this.S;
    const id = card || (which === 'cue' ? (this.sinkNow.cue || this.findDevice(S.cueDeviceId, S.cueDeviceName) || 'default')
      : (this.sinkNow.out || this.findDevice(S.outputDeviceId, S.outputDeviceName) || 'default'));
    await Promise.race([Promise.resolve().then(() => this.beforeSound(id, which)).catch(() => {}), new Promise((r) => { const t = setTimeout(r, 3000); t.unref?.(); })]);
  }
  // the phone went away (why 'gone') or "Back to the player" (why 'back'): what Settings › Bluetooth says
  phoneEnd(why) {
    const p = this.phone; if (!p) return;
    this.phone = null;
    const S = this.S;
    const said = why === 'back' ? `Back to the player — “${p.name}” was disconnected` : `“${p.name}” stopped playing through the Pi`;
    if (p.after === 'stop' || S.current < 0) {
      this.toast(`${said}${p.after === 'stop' && S.current >= 0 ? ' — the player stays stopped' : ''}`);
    } else if (p.after === 'next') {
      const j = this.nextIndex(true);
      if (j < 0) { this.toast(`${said} — that was the last song in the queue`); this.needsLoad = { startAt: 0 }; }
      else if (p.wasPlaying) { this.toast(`${said} — the next song`); this.playIndex(j); }
      else { this.toast(said); S.current = j; this.needsLoad = { startAt: 0 }; this.ver.queue++; }
    } else {
      this.toast(`${said}${p.wasPlaying ? ' — the music goes on' : ''}`);
      if (p.wasPlaying) this.playIndex(S.current, { startAt: this.needsLoad ? this.needsLoad.startAt : p.position });
    }
    this.changed(); this.saveSoon();
  }
  setPhoneAfter(after) { if (this.phone && PHONE_AFTER.includes(after)) { this.phone.after = after; this.changed(); } }
  // a song is played here meanwhile: the phone stops (bluetooth.js lets go of the card and disconnects it)
  async dropPhone(why) {
    const p = this.phone; if (!p) return;
    this.phone = null;
    this.log(`bluetooth: back to the player (${why}) — “${p.name}” is disconnected`);
    if (this.onPhoneDrop) { try { await this.onPhoneDrop(p, why); } catch {} }
    this.toast(`Back to the player — “${p.name}” was disconnected`);
    this.changed();
  }
  // the ALSA device the phone plays on: the player's own card
  phonePcm() { const id = this.sinkNow.out || 'default'; return id === 'default' ? 'default' : id.replace(/^alsa\//, ''); }

  // ======================= what the pages see =======================
  state() {
    const S = this.S, t = S.queue[S.current], st = this.main.state;
    const j = S.current >= 0 && !S.shuffle ? S.current + 1 : -1;
    const cue = this.cueTrack;
    return {
      title: t ? (t.name || (t.yt ? 'YouTube video' : '')) : '', folder: t ? plainSub(t) : '', ext: t ? t.ext || '' : '', path: t ? t.path : '',
      live: !!(t && t.live),                       // a YouTube live stream: no length, no seeking
      sched: t && t.sched ? { name: t.sched.name || '', time: t.sched.time || '' } : null,   // a scheduled song is playing
      schedAlong: this.schedAlong ? { name: this.schedAlong.name, time: this.schedAlong.time, card: this.schedAlong.cardLabel,
        title: (this.schedAlong.list[this.schedAlong.i] || {}).name || '', playing: !!(this.schedEngine && this.schedEngine.state.loaded) } : null,
      schv: this.ver.sched,
      // a phone plays through the Pi (Bluetooth); after: what happens when it is done; resume: the music was playing
      phone: this.phone ? { name: this.phone.name, since: this.phone.at, resume: !!this.phone.wasPlaying, after: this.phone.after } : null,
      soon: this.schedSoon,                        // coming up within the hour: [{ id, name, time, mins, songs, count, main, card, after }]
      playing: this.playing || (this.loading && this.wantPlay) || this.reconnecting, loading: this.loading || this.reconnecting, reconnecting: this.reconnecting,
      position: this.pos, duration: st.duration || (t ? this.dur(t) : 0),
      // (scheduled songs play on the player's card: `volume` is theirs — volSched — and volOwn the player's own, back after them)
      volume: this.volNow(), ...(this.schedVol !== null ? { volSched: true, volOwn: S.volume } : {}), muted: S.muted, loop: S.loopMode, shuffle: S.shuffle, stopEach: S.stopEach,
      removePlayed: !!S.removePlayed, clearEnd: !!S.clearEnd, speed: S.speed, leveling: !!S.leveling, transition: S.transition, fadeLen: S.fadeLen,
      timeMode: S.timeMode, resumeLong: S.resumeLong,
      sleep: this.sleepLeft(), gap: this.gapUntil ? Math.max(1, Math.ceil((this.gapUntil - Date.now()) / 1000)) : 0,
      fav: this.isFav(t),
      queue: S.queue.length, index: S.current, currentId: t ? this.entryId(t) : 0, next: j >= 0 && S.queue[j] ? (S.queue[j].name || 'YouTube video') : '',
      out: this.deviceLabel(this.sinkNow.out || this.findDevice(S.outputDeviceId, S.outputDeviceName) || 'default') || S.outputDeviceName || 'System default', outMissing: this.devMissing.out,
      cueOn: S.cueOn,                              // pre-listen turned on (Settings › Sound output)
      cueCard: S.cueDeviceName || this.deviceLabel(S.cueDeviceId || 'default') || 'System default', cueMissing: this.devMissing.cue,
      cue: cue ? { name: cue.name || 'YouTube video', path: cue.path, playing: this.cue.state.loaded && !this.cue.state.paused, position: this.cue.state.loaded ? this.cue.state.position : (this.cueAt || 0),
        duration: this.cue.state.duration || this.dur(cue), volume: S.cueVolume, speed: S.cueSpeed } : null,
      ytBusy: this.youtube ? this.youtube.busy() : 0,
      canUndo: this.canUndo(),
      qv: this.ver.queue, lv: this.library.version, pv: this.ver.playlists, dv: this.ver.devices, cv: this.ver.settings, fv: this.ver.favs,
      version: this.version, hostname: this.hostname, name: this.playerName(),
      ...this.timingState(),       // now, clock12, longCut, fadeNow, fadeLens, wait, queueEnded, hasAt (timing.js)
      ann: { on: !!this.ann.on, active: !!this.annActive, level: this.ann.level },     // the announcement button
      stopAt: this.stopAt.status(),                // the next Stop at a time | null
      trimSilence: !!this.trimOn,
      ...(this.recState ? { rec: this.recState() } : {}),        // the Recorder (recorder.js)
    };
  }
  // the player's own name (Settings › This Pi): shown on the pages to tell players on one network apart; none chosen:
  // the Pi's network name
  playerName() { return this.cfg.get('playerName') || this.hostname || ''; }
  setPlayerName(name) {
    const n = String(name || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    this.cfg.set({ playerName: n });
    this.ver.settings++; this.changed(); this.emit('settings');
    return { ok: true, name: this.playerName(), msg: n ? `This player is “${n}”` : `This player is called by the Pi’s name again (“${this.hostname}”)` };
  }
  // items carry each entry's timing, and when it is planned to start / end (from the Timeline's calculation)
  queueList() {
    const times = this.queueTimes();
    // hasAt: an entry has a set time within 12 hours (the wait dialog offers “until the next song's set time” then)
    return { ok: true, version: this.ver.queue, current: this.S.current, now: Date.now(), hasAt: this.hasAt(), items: this.S.queue.map(t => this.rTrack(t, { id: this.entryId(t) }, times)) };
  }
  options() {
    return {
      transitions: TRANSITIONS.map(([value, label]) => ({ value, label })),
      fadeLens: FADE_LENS.map(v => ({ value: String(v), label: `${v} s` })),
      sleeps: SLEEPS.map(([value, label]) => ({ value, label })),
      speeds: SPEEDS.map(v => ({ value: String(v), label: `${v}×` })),
    };
  }
}

// mpv's device list → the cards a person would pick: one entry per ALSA card. The card's "default" device is
// preferred: it converts the format and, where the card allows it (USB cards), lets two sounds share the card
// (pre-listen and the main music on one card, the Test beep while a song is open). Tested on a Pi 5: USB
// "default" mixes, HDMI "default" plays one sound at a time. hdmi: / plughw: are used when there is no default.
// On other systems everything except "auto".
const RANK = { default: 3, hdmi: 2, plughw: 1 };
const cardOfId = (id) => cardOf(id);
// a schedule's own volume, 0 – 100 (none saved: 80)
const schedVolume = (item) => (item && item.volume !== undefined && item.volume !== null && Number.isFinite(+item.volume) ? clamp(Math.round(+item.volume), 0, 100) : 80);
// "alsa/plughw:CARD=Audio,DEV=0" and "alsa/default:CARD=Audio" are the same card: "Audio,0"
function cardOf(id) { const m = /^alsa\/[a-z]+:CARD=([^,]+)(?:,DEV=(\d+))?$/.exec(String(id || '')); return m ? m[1] + ',' + (m[2] || '0') : ''; }
function pickDevices(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const alsa = list.filter(d => /^alsa\//.test(d.name));
  let out;
  if (alsa.length) {
    const byCard = new Map();
    for (const d of alsa) {
      const m = /^alsa\/(default|plughw|hdmi):CARD=([^,]+)(?:,DEV=(\d+))?$/.exec(d.name);
      if (!m) continue;
      const key = m[2] + ',' + (m[3] || '0');
      const have = byCard.get(key);
      if (!have || RANK[m[1]] > have.rank) byCard.set(key, { id: d.name, label: cardLabel(m[2], d.description), rank: RANK[m[1]] });
    }
    out = [...byCard.values()].map(({ id, label }) => ({ id, label }));
  } else out = list.filter(d => d.name && d.name !== 'auto').map(d => ({ id: d.name, label: String(d.description || d.name).trim() }));
  const seen = new Map();
  for (const d of out) { const n = (seen.get(d.label) || 0) + 1; seen.set(d.label, n); if (n > 1) d.label += ` (${n})`; }
  return out;
}
// "KT USB Audio, USB Audio/Default Audio Device" → "KT USB Audio"; the Pi's vc4hdmi0 / vc4hdmi1 → "HDMI 0" / "HDMI 1"
function cardLabel(card, desc) {
  const hdmi = /^vc4hdmi(\d)$/.exec(card);
  if (hdmi) return `HDMI ${hdmi[1]}`;
  if (/^Headphones$/i.test(card)) return 'Headphone jack';
  const first = String(desc || card).split(/[\n/]/)[0].split(/,\s*/).map(x => x.trim()).filter(Boolean);
  return first[0] || card;
}
function debounceSave(fn, ms) {
  let t = null;
  const d = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  d.cancel = () => { clearTimeout(t); t = null; };
  return d;
}

timing.install(Player);       // song timing, folders in the queue, set times, the Play log (timing.js)

module.exports = { Player, pickDevices, TRANSITIONS, SPEEDS, QUALITIES, LONG_TRACK, qKey, slim };
