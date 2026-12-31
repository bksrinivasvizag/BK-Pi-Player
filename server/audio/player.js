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
const { GapFill } = require('./gap-fill'); // music in the silences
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
    this.softList = [];         // schedules waiting for the playing song to end (Scheduler › “When its time comes”): see softWait
    this.schedFade = opts.schedFade;                // seconds of fade-out before a scheduled song (default: the fade-out length)
    this.folders = opts.folderQueue || null;        // folder-queue.js: picks the songs of a folder entry (folders in the queue)
    this.playLog = opts.playLog || null;            // play-log.js: the Play log (everything played) — write(lines)
    this.schedItem = opts.schedItem || null;        // (schedule id) → its settings (the Timeline's lengths); app wiring
    this.schedUpcoming = opts.schedUpcoming || null; // (ms ahead) → the schedules due in that time (the Timeline); app wiring
    // the Recorder (wired by audio-mount.js): cardBusy (device id) → a message when that card is the Recorder's (the player
    // then refuses to play on it) | null; recState () → the Recorder's state for the pages (status.rec)
    this.cardBusy = null; this.recState = null;
    // a timed change in which only the scheduled songs play (setQuiet): quietNow () → is one on (app wiring)
    this.quietNow = null; this.quiet = false; this.quietSet = false; this.leaving = false; this.leftFill = false;
    // the announcement button: the music lowered to annLevel % while someone speaks (annMul: its share of the volume)
    this.ann = { on: false, level: 20 }; this.annActive = false; this.annMul = 1; this.annTimer = null;
    this.annMs = opts.annMs || [500, 1500];        // (down, back up: ms)
    // skip the silence at the start and the end of songs (silence.js measures each file once; off until turned on)
    this.silence = opts.silence || null; this.trimOn = false; this.trims = new Map(); this.trimAsked = new Map(); this.trimSkip = -1; this.trimFired = -1;
    this.stopAt = new StopAt(this);       // Stop at a time (stop-at.js)
    // the Pi's clock can be trusted (scheduler.js sets it: internet time, a clock chip that kept the time, or set by hand) —
    // until then no set time and no “Stop at…” is due (clockRight)
    this.clockOk = opts.clockOk || null;
    this.retrySecs = 60; this.retryN = 0;          // nothing could be played: tried again after so many seconds (retryLater)
    // the default folder (fillStart): fillWait — its turn has come but nothing plays yet (the folder is being asked, or
    // can't be read now): { over: the entries whose turn is over, first: it takes over from the queue, clear: “Clear at
    // end” takes them out } · fillTry: a song of the queue is tried again from it (Loop all)
    // fillOn: its songs are what plays since the queue ended (until a song of the queue is started)
    this.fillWait = null; this.fillT = null; this.fillNo = 0; this.fillSaid = false; this.fillTry = false; this.fillOn = false;
    this.fillRetryMs = 20000; this.fillSkipMs = 5000;      // the folder is asked again · after a song of it that can't be played
    this.runId = Date.now();              // the same for as long as this player runs: the pages see by it that it was started again (state: run)
    this.main = opts.makeEngine('main');
    this.cue = opts.makeEngine('cue');
    this.gapMus = new GapFill(this);      // music in the silences (its own sound engine, once it is needed)
    this.S = {
      queue: [], current: -1, loopMode: 'off', shuffle: false, volume: 80, muted: false, fadeLen: 3,
      favs: [], recent: [], counts: {}, resume: {}, resumeLong: true, speed: 1, timeMode: 'left', stopEach: false,
      transition: 'none', leveling: false, cueOn: true, cueVolume: 80, cueSpeed: 1,
      outputDeviceId: 'default', outputDeviceName: '', cueDeviceId: 'default', cueDeviceName: '',
      ytInfo: {}, ytAddLib: true, ytMode: 'stream', ytWhere: 'end', ytQuality: '192', clearEnd: false, removePlayed: false,
      resumeOnBoot: false, shuffleHistory: [], sleep: null,
      longCut: { on: false, over: 10, play: 3 },       // Settings › Long songs: songs longer than `over` min play only `play` min
      clock12: false, fadeChoice: 0, folderDefaults: null,
      // Settings › When the queue ends, play on from a default folder · gaps: its music fills every silence before a set time
      // too (null: not chosen yet — as `on`) · soft: how long that music takes to start and to end (seconds)
      fill: { on: false, folder: '', order: 'random', gaps: null, soft: 5 },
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
      yt: !!t.yt, video: isVideo(t), fav: this.isFav(t), ...(t.live ? { live: true } : {}), ...(t.fill ? { fill: true } : {}),      // (fill: a song of the default folder)
      ...(t.sched ? { sched: { name: t.sched.name || '', time: t.sched.time || '', ...(t.sched.pre ? { pre: t.sched.pre } : {}), ...(t.sched.finish ? { finish: true } : {}) } } : {}), ...(t.yt && this.ytState.get(t.yt) ? { ytState: this.ytState.get(t.yt) } : {}),
      ...(extra && extra.id !== undefined ? this.timingJson(t, times) : {}), ...extra };
  }
  queueChanged() { this.ver.queue++; this.durations.want(this.S.queue.filter(t => !isFolderEntry(t)).map(t => t.path)); this.ytFetchMissing(); this.saveSoon(); this.changed(); }
  get pos() { return this.needsLoad ? this.needsLoad.startAt || 0 : this.main.state.position || 0; }
  get playing() { return this.main.state.loaded && !this.main.state.paused && !this.loading; }
  clockRight() { try { return !this.clockOk || !!this.clockOk(); } catch { return true; } }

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
    { const f = c.fillFolder && typeof c.fillFolder === 'object' ? c.fillFolder : {}; const folder = typeof f.folder === 'string' ? f.folder : ''; S.fill = { on: !!(f.on && folder), folder, order: f.order === 'name' ? 'name' : 'random', gaps: typeof f.gaps === 'boolean' ? f.gaps && !!folder : null, soft: clamp(Math.round(+f.soft) || 5, 1, 30) }; }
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
    this.quiet = this.quietSet = !!(this.quietNow && this.quietNow());
    if (Array.isArray(c.queue) && c.queue.length) {
      S.queue = c.queue.map(p => this.restoreTrack(p)).filter(Boolean);
      // each song's own timing (play only part of it, wait after it, a set time), by its place in the saved queue
      const late = [];
      // (the Pi's clock is not right yet: the set times are all kept — which of them have passed is seen once it is, atTick)
      const sure = this.clockRight(); this.atUnsure = !sure;
      for (const x of Array.isArray(c.queueTiming) ? c.queueTiming : []) {
        const t = S.queue[x.k] && S.queue[x.k].path === x.p ? S.queue[x.k] : S.queue.find(y => y.path === x.p && !y.cut && !timing.hasWait(y) && !y.stopAfter);
        if (t) this.takeTiming(t, x);
        // a set time: kept while it is still to come. One that passed while the player was off is dropped — with “When the Pi
        // starts, carry on playing” it plays now
        // (ea: it is set to END then · ah: the songs below it wait for it — without it, the queue passes it over: so it was
        // for a set time before version 1.6, and so it stays for one saved then · gf: what fills the silence before it)
        if (t && +x.at > 0 && (!sure || S.resumeOnBoot || +x.at > Date.now() - 60000)) { t.playAt = +x.at; if (+x.ea > +x.at) t.endAt = +x.ea; if (!+x.ah) t.atPass = true; if (typeof x.gf === 'string') t.gapFill = x.gf; }
        else if (t && x.at) late.push(`“${t.name}” was set to play at ${this.clockFmt(+x.at)} — that time passed while the player was off`);
      }
      if (late.length) setTimeout(() => late.forEach(m => this.toast(m)), 1500).unref?.();
      const cur = c.current >= 0 ? S.queue.findIndex(t => t.path === c.queue[c.current]) : -1;
      if (cur >= 0) {
        S.current = cur;
        // the player was restarted (update, Restart player) while the Pi kept running: carry on playing;
        // after a power-on only when "carry on playing" is chosen
        const restartedOnly = this.uptime() > 180;
        // (a wait between songs was on: it goes on until its time — the song that waited plays then; its time passed
        // meanwhile: it plays now)
        const g = c.gap && +c.gap.until > Date.now() ? c.gap : null;
        // (it was silent until this entry's set time: it goes on being silent — atWaitOver looks at the clock again)
        // (…or music was playing in it, paused by hand: it stays paused)
        this.gapMus.holdNext = !!(g && g.held);
        // (set times that passed while the Pi was off: they play now, one after another — not a moment of the old song first)
        const missed = !this.quiet && sure && S.resumeOnBoot && S.queue.some(t => t.playAt && t.playAt <= Date.now());
        if (missed) this.needsLoad = { startAt: c.position || 0 };
        if (missed && this.atCheck()) { /* they play */ }
        else if (this.quiet) { this.leaving = !!c.wasPlaying && (S.resumeOnBoot || restartedOnly); this.needsLoad = { startAt: c.position || 0 }; }      // (it goes on when that time is over)
        else if (c.wasPlaying && (S.resumeOnBoot || restartedOnly)) { if (S.queue[cur].playAt) this.atWaitSet(S.queue[cur]); else if (g) this.keepGap(cur, g); else this.playIndex(cur, { startAt: c.position || 0 }); }
        else this.needsLoad = { startAt: c.position || 0 };      // never starts by itself (unless "resume after power-on")
      }
      this.queueChanged();
    }
    // the default folder was playing (or its turn had come and it could not be read): it goes on, as the music does above
    // (the queue's own songs stay as they are — its turn was over before)
    if (c.wasFill && this.quiet) this.leftFill = S.resumeOnBoot || this.uptime() > 180;
    else if (c.wasFill && this.fillReady() && (S.resumeOnBoot || this.uptime() > 180) && !this.loading && !this.playing) { this.fillOn = true; this.fillStart(true); }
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
    // (nor the default folder's song: after a restart the folder goes on, see wasFill)
    const keep = S.queue.filter(t => !t.sched && !t.ff && !t.fill), curT0 = S.queue[S.current];
    const curT = curT0 && curT0.ff ? curT0.ff.entry : curT0;
    const run = this.schedRun;
    const savedCur = curT && curT.sched ? (run && run.interrupted ? keep.indexOf(run.interrupted) : -1) : keep.indexOf(curT);
    const savedPos = curT && curT.sched ? (run ? run.position : 0) : curT0 && curT0.ff ? 0 : this.pos;
    // (in a wait between songs the music is on its way: after a restart it goes on — the wait first, see keepGap)
    const waitOn = this.gapUntil > Date.now();
    const savedPlaying = this.phone ? this.phone.wasPlaying          // (a phone plays through the Pi: what it interrupted)
      : curT && curT.sched ? !!(run && run.wasPlaying && !this.schedHeld(run)) || (this.quiet && this.leaving) : this.playing || (this.loading && this.wantPlay) || this.reconnecting || waitOn || !!this.leaving;
    this.cfg.set({
      folders: this.library.saved(),
      queue: keep.map(t => t.path), queueTiming: this.timingSave(keep), current: savedCur, position: savedPos, wasPlaying: savedPlaying,
      // gap: the wait that is on (until: its end, k: the entry it is the "wait after" of) · schedOn: the schedules playing now
      // that have an end time — after a restart before that time the scheduler starts them again (scheduler.js)
      gap: waitOn ? { until: this.gapUntil, k: keep.indexOf(this.gapAfter), ...(this.gapMus.who && this.gapMus.held ? { held: true } : {}) } : null,      // (held: the music in it is paused by hand)
      schedOn: run && run.endAt > Date.now() ? { until: run.endAt, items: run.tallies.map(x => ({ id: x.id, time: x.time })) } : null,
      // wasFill: the default folder was playing (also behind a schedule that cut in), or was waiting for its folder
      fillFolder: { ...S.fill }, wasFill: !!(this.fillWait || this.leftFill || (savedPlaying && ((curT0 && curT0.fill) || (curT && curT.sched && run && run.interrupted && run.interrupted.fill)))),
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
    for (const t of [this.fadeTick, this.atTimer, this.devTick, this.liveTick, this.hwTick, this.stopAtTimer, this.annTimer, this.sleepTimer, this.fadeTimer, this.gapTimer, this.skipTimer, this.fillT]) { clearInterval(t); clearTimeout(t); }
    for (const t of Object.values(this.schedPreT || {})) clearTimeout(t);
    if (this.schedRun) clearTimeout(this.schedRun.preT);
    await Promise.all([this.main.quit(), this.cue.quit(), this.schedEngine ? this.schedEngine.quit() : null, this.gapMus.close()]);
  }

  // ======================= the engines =======================
  wireEngines() {
    const m = this.main;
    m.on('loaded', (d) => {
      const t = this.S.queue[this.S.current];
      if (t && d > 0) { if (t.yt) this.rememberDur(t.yt, d); else this.durations.set(t.path, d); }
      if (t) { t._retried = false; delete t.failAt; }
      this.errorRun = 0; this.retryN = 0;
      if (this.fillTry) { this.fillTry = false; this.fillOn = false; }      // (a song of the queue plays again: the default folder's turn is over)
      this.changed();
    });
    m.on('play', () => {
      // (Play was pressed while the default folder could not be read: it does not start by itself later)
      { const c = this.S.queue[this.S.current]; if (this.fillWait && !(c && c.sched)) this.fillStop(); }
      this.readyT = null;
      this.lastTick = -1; this.plogPlaying(); this.schedPlaying(); this.changed(); this.saveSoon();
    });
    m.on('pause', () => { this.onMainPaused(); this.rememberPosition(); this.saveSoon(); this.changed(); });
    m.on('time', (c) => this.onTime(c));
    // (while another song is opening this is the end of the old one — the song chosen still plays: not its end)
    m.on('ended', () => { if (this.loading) { this.endedEarly = this.attempt; return; } this.onEnded(); });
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
    // a schedule waits for the playing song to end (Scheduler › “When its time comes”): that song is over — it ended, Next,
    // another song was chosen — so its songs play now, and what would have played plays after them
    if (autoplay && !sched && this.softList.length && this.softTake(i, auto)) return;
    // a phone plays through the Pi: playing a song here (or a scheduled one) ends that — the phone is disconnected
    if (this.phone) { const t0 = S.queue[i]; await this.dropPhone('player'); i = S.queue.indexOf(t0); if (i < 0) return; }
    if (this.schedRun || (S.queue[S.current] && S.queue[S.current].sched)) { i = this.schedBeforePlay(i, sched); if (i < 0) return; }
    // the turn of an entry that the queue waits for (after a schedule, for one): silence until its time
    if (autoplay && (auto || sched) && !this.schedRun && S.queue[i].playAt > Date.now() + 1500 && S.queue[i] !== this.atFiring && this.atTurn(i)) return this.atWaitFor(S.queue[i]);
    if (!S.queue[i].sched) { this.stood = null; this.trailE = null; }
    // (the music was fading out for an entry with a set time, and another one is started by hand: that time is not lost)
    if (!sched && !this.atFiring && this.fading && this.fadeThen && this.fadeThen.back) this.fadeThen.back(S.queue[i]);
    // (a schedule and a set time cut into it one after the other: it goes on from where it was — schedAdvance)
    if (S.queue[i].goFrom) { if (auto && !startAt) startAt = S.queue[i].goFrom; delete S.queue[i].goFrom; }
    // the default folder: something is started — it does not start by itself later · fillTry: from one of its songs back
    // to the queue (Loop all, see nextIndex): this entry is only tried · a song chosen by hand with every song of the
    // queue played (Shuffle): a new round begins
    if (autoplay && !sched) this.fillStop();
    if (autoplay && !auto && !sched && !S.queue[i].sched) this.quietByHand();
    // (readyT: a song that is only made ready — after “stop after …”, in a wait, chosen without Play — has not played: a
    // set time that comes now plays before it, see atCheck. The “play” event ends it)
    this.readyT = !autoplay && !startAt ? S.queue[i] : null;
    { const c = S.queue[S.current], fromFill = !!(c && c.fill && !S.queue[i].fill);
      this.fillTry = !!(fromFill && auto && !sched && i < S.current);
      if (fromFill && !auto && !sched && S.shuffle && !S.queue.some(t => !this.shuffleDone.has(t) && !t.ff && !t.fill && !t.playAt)) this.shuffleDone = new Set(); }
    // a folder: some of its songs go in under it and play; leaving a folder's songs: they leave the queue
    if (isFolderEntry(S.queue[i])) {
      const e = S.queue[i];
      this.clearGap();
      if (!autoplay) { S.current = i; this.needsLoad = { startAt: 0 }; this.ver.queue++; this.changed(); return; }      // (chosen: it waits for Play)
      if (this.plogCur && !(this.plogCur.t.ff && this.plogCur.t.ff.entry === e && auto)) this.plogClose('');
      this.atStarted(e);
      if (!auto) { e.pfOn = false; e.pfUsed = 0; }                 // (started by hand: its time starts again)
      i = this.folderLeave(i); if (i < 0) return;
      i = this.fillLeave(i); if (i < 0) return;
      if (S.queue[S.current] && S.queue[S.current].ff && S.queue[S.current].ff.entry === e) { this.stop(); S.current = -1; }
      return this.playFolderEntry(S.queue.indexOf(e), { autoplay, auto });
    }
    const schedIn = !!(sched && S.queue[i] && S.queue[i].sched);   // (a schedule cutting in: the folder's songs stay — it may come back to them)
    if (!schedIn) { i = this.folderLeave(i); if (i < 0) return; i = this.fillLeave(i); if (i < 0) return; }
    if (!sched && !S.queue[i].fill && !this.fillTry) this.fillOn = false;      // (a song of the queue: the default folder's turn is over)
    if (this.plogCur && this.plogCur.t !== S.queue[i]) this.plogClose(sched && S.queue[i].sched ? `scheduled “${S.queue[i].sched.name}” (${S.queue[i].sched.time}) cut in` : '');
    this.cancelPending();
    const attempt = this.attempt;
    this.stopped = false; this.needsLoad = null; this.lastError = null;
    this.fadeGiveWay(); this.sleepStopping = false; this.clearGap(); this.cutFor = null; this.cutting = null; this.queueEnded = false;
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
    this.loading = true; this.wantPlay = autoplay; this.fresh = !startAt && !resumeAt ? t : null;
    this.ver.queue++; this.changed(); this.saveSoon();
    if (t.yt) this.ytHint = setTimeout(() => { if (this.loading && S.queue[S.current] === t && this.attempt === attempt) this.toast('Getting the sound from YouTube…'); }, 1500);
    try {
      const hw = this.hwVolume ? this.hwCheckSoon() : null;      // the card's own volume: still at full? (meanwhile the song is found)
      const src = await this.sourceFor(t);
      if (attempt !== this.attempt) return;
      if (this.gapMus.engReady || this.gapMus.who) { await this.gapMus.letGo('the next song began'); if (attempt !== this.attempt) return; }      // (music filled the silence: it lets go of the card)
      await this.letGoSound('out');          // the TV screen's videos let go of this card first (if they play there)
      if (attempt !== this.attempt) return;
      if (hw) { await hw; if (attempt !== this.attempt) return; }
      this.volumeFor(t);                     // a scheduled song: its schedule's own volume; any other: the player's
      await this.main.load(src, { paused: !this.wantPlay, startAt });
      if (attempt !== this.attempt) return;
      this.loading = false; clearTimeout(this.ytHint);
      if (this.endedEarly === attempt && !this.main.state.loaded) { this.onEnded(); return; }     // (so short that it ended while it opened)
      const d = this.main.state.duration;
      if (resumeAt && d >= LONG_TRACK && resumeAt < d - 15) { this.main.seek(resumeAt); this.toast(`Resuming “${t.name}” at ${fmtTime(resumeAt)}`); }
      else if (this.trimOn && startAt < 4) this.trimStart(t, attempt);        // (skip silence: from its first sound)
      if (this.wantPlay && this.main.state.paused) this.main.play();
      this.changed();
    } catch (e) {
      if (attempt !== this.attempt) return;
      this.loading = false; clearTimeout(this.ytHint);
      if (e.message === 'replaced' || e.message === 'stopped') return;       // (another song, or Stop, meanwhile)
      // the sound engine itself stopped while the song was opening (it starts again by itself): the song is opened once more
      if (/engine stopped|mpv stopped/.test(e.message) && this.wantPlay && !t._retried) {
        t._retried = true;
        clearTimeout(this.skipTimer);
        this.skipTimer = setTimeout(() => { if (attempt === this.attempt && S.queue[S.current] === t) this.playIndex(S.current, { startAt, auto, sched }); }, 1200);
        return;
      }
      this.onMainError(e.message, { wanted: this.wantPlay });
    }
  }
  // the current song, while it is still opening (a YouTube song takes seconds) — from its start: nothing of it was heard yet.
  // So is a folder whose songs are being picked (that one becomes the current entry only then)
  opening() {
    const t = this.S.queue[this.S.current], f = this.folderOpen;
    if (f && f.attempt === this.folderAttempt && f.pa === this.attempt && this.S.queue.includes(f.e)) return f.e;
    return t && this.loading && this.wantPlay && this.fresh === t && !t.live ? t : null;
  }
  // where Play starts the queue: its first song (one with a set time keeps it: the songs below it wait for it — playFirst)
  firstToPlay() { return Math.max(0, this.S.queue.findIndex((t, i) => !t.playAt || this.atHeld(i))); }
  // Play, from the top of the queue: before a set time it is silent, or music plays until then
  playFirst() {
    const S = this.S, i = this.firstToPlay(), e = S.queue[i]; if (!e) return;
    if (!this.gapMus.fills(e) && !(this.atHeld(i) && e.playAt > Date.now() + 1500)) return this.playIndex(i);
    this.toast(this.atUntil(e));
    this.atWaitFor(e);
  }
  togglePlay() {
    const S = this.S;
    if (!this.schedRun) this.quietByHand();      // (Pause / Play of a scheduled song: it stays as it is)
    if (this.gapMus.on() || this.gapMus.busy()) return this.gapMus.toggle();        // (music fills the silence: that is what plays)
    // the queue has played to its end: Play starts it again from the top
    if (this.queueEnded && S.queue.length && !this.playing && !this.loading) { this.queueEnded = false; return this.playFirst(); }
    if (S.current < 0) { if (S.queue.length) this.playFirst(); return; }
    // (stopped in the silence before its set time, which music fills: the music plays again until then)
    { const e = S.queue[S.current]; if (e.playAt && !this.main.state.loaded && !this.loading && !this.reconnecting && !(this.gapUntil > Date.now()) && !this.schedRun && this.atTurn(S.current) && this.gapMus.fills(e)) return this.atWaitFor(e); }
    if (this.reconnecting) { this.pause(); return; }            // Pause while a live stream reconnects: stop trying
    if (this.loading) { this.wantPlay = !this.wantPlay; this.wantPlay ? this.main.play() : this.main.pause(); this.changed(); return; }
    // nothing loaded, or the last try failed: Play tries the song again
    if (!this.main.state.loaded || this.lastError) return this.playIndex(S.current, { startAt: this.needsLoad ? this.needsLoad.startAt : 0 });
    this.stopped = false;
    if (this.main.state.paused) {
      if (this.gapUntil || this.readyT === S.queue[S.current]) this.atStarted(S.queue[S.current]);      // (only made ready, and given a set time: it starts now)
      this.cancelFade(); this.clearGap(); this.main.play();
    } else this.main.pause();
    this.changed();
  }
  play() { if (this.gapMus.on() || this.gapMus.busy()) { if (this.gapMus.held) this.gapMus.toggle(); return; } if (!this.playing && !(this.loading && this.wantPlay)) this.togglePlay(); }
  pause() {
    if (this.gapMus.on() || this.gapMus.busy()) { if (!this.gapMus.held) this.gapMus.toggle(); return; }
    if (this.phone && this.phone.wasPlaying) { this.phone.wasPlaying = false; this.toast('The music stays paused when the phone is done'); this.changed(); return; }
    if (this.reconnecting) { this.cancelPending(); this.liveRetry = 0; this.needsLoad = { startAt: 0 }; this.changed(); return; }
    if (this.loading) { this.wantPlay = false; this.main.pause(); this.changed(); return; } if (this.playing) { this.main.pause(); this.changed(); } }
  stop() {
    if (this.quiet && !this.schedInternal) { this.leaving = false; this.leftFill = false; }
    if (this.phone) { this.phone.wasPlaying = false; this.phone.base = null; }       // (a phone plays through the Pi: the music doesn't come back by itself)
    if (this.plogCur) this.plogClose(this.plogWhy || `stopped at ${fmtTime(this.pos)}`);
    this.cancelPending();
    this.stopped = true; this.loading = false; this.lastError = null;
    this.cancelFade(); this.clearGap(); this.cutting = null; this.pfEnding = false;
    this.fillStop(); this.gapMus.cut(); // (Stop: the default folder does not start by itself later; music that fades out in a silence goes quickly)
    this.rememberPosition();
    this.main.stop(); this.volumeFor(null);
    this.needsLoad = this.S.current >= 0 ? { startAt: 0 } : null;
    if (this.schedRun && !this.schedInternal) this.cancelRun();   // Stop during scheduled songs: they leave the queue
    this.changed(); this.saveSoon();
  }
  seek(s) {
    if (this.gapMus.on()) return this.gapMus.seek(s);              // (music fills the silence: that song)
    if (this.needsLoad) { this.needsLoad.startAt = Math.max(0, +s || 0); this.changed(); return; }
    const d = this.main.state.duration;
    if (!this.main.state.loaded || !d) return;
    const to = clamp(+s, 0, d - 0.5);
    this.cutSeek(to);                                  // (past the end of its part: this time it plays on)
    { const v = this.trimOf(this.S.queue[this.S.current]); if (v && v.b && to >= d - v.b + 0.2) this.trimSkip = this.attempt; }   // (into the silence at its end: this time it plays to the file's end)
    this.main.seek(to); this.lastTick = -1; this.changed();
  }
  jump(sec) { if (this.gapMus.on()) this.gapMus.seek(this.gapMus.pos + (+sec || 0)); else if (this.main.state.loaded) this.seek(this.main.state.position + (+sec || 0)); else if (this.needsLoad) this.seek(this.needsLoad.startAt + (+sec || 0)); }
  // Shuffle plays every song once per round; with Loop off the queue ends after the last one, with Loop all
  // a new round starts.
  // A folder's songs: the next of them; after the last, what the folder says (again: the folder once more). Entries
  // waiting for their set time (playAt) and the songs of another folder turn are passed over; shuffle skips them too.
  // With songs below such an entry the queue does not go past it: -1, and atWaited() says what it waits for (timing.js).
  nextIndex(auto, peek = false) {
    const S = this.S, n = S.queue.length; if (!n) return -1;
    const curE = S.queue[S.current];
    // a song of the default folder: only what was put in the queue after it — the queue before it has had its turn.
    // Loop all (the queue could not be played): the queue is tried again, one entry — not one that could not be played
    // in the last 10 minutes
    if (curE && curE.fill) {
      const w = this.atWall(), k = S.queue.findIndex((t, i) => i > S.current && (w < 0 || i < w) && !t.playAt && !t.ff && !t.fill && !t.sched);
      if (k >= 0 || w >= 0 || S.loopMode !== 'all') return k;
      return S.queue.findIndex((t) => !t.fill && !t.ff && !t.sched && !t.playAt && !(Date.now() - t.failAt < 600000));
    }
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
      for (let i = 0; i < n; i++) if (i !== S.current && !done.has(S.queue[i]) && !S.queue[i].ff && !S.queue[i].playAt && !S.queue[i].fill) left.push(i);
      if (!left.length) {
        // every song had its turn: Loop all starts a new round; with Loop off the queue ends here, and the next song
        // started by hand (Play, or Next) begins a new round too — never stuck at "End of queue"
        if (S.loopMode !== 'all' && auto) { if (!peek) this.shuffleDone = new Set(); return -1; }
        if (!peek) this.shuffleDone = new Set(cur ? [cur] : []);
        for (let i = 0; i < n; i++) if (i !== S.current && !S.queue[i].ff && !S.queue[i].playAt && !S.queue[i].fill) left.push(i);
        if (!left.length) return -1;
      }
      return left[Math.floor(Math.random() * left.length)];
    }
    let k = S.current + 1;
    const wall = this.atWall();
    while (k < n && k !== wall && ((S.queue[k].ff && !(curE && curE.ff && curE.ff.g === S.queue[k].ff.g)) || S.queue[k].playAt || S.queue[k].fill)) k++;
    if (k === wall) return -1;
    if (k < n) return k;
    // (Loop all: again from the top — an entry with a set time is passed over: it cuts in at its time, the music goes on till then)
    return S.loopMode === 'all' ? S.queue.findIndex(t => !t.playAt && !t.ff && !t.fill && !t.sched) : -1;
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
    // (music fills the silence: another song of it — also while one is being chosen: pressed quickly, it does not start the
    // song that the queue waits for)
    if (!auto && this.gapMus.busy()) return;
    if (!auto && this.gapMus.on()) return this.gapMus.next();
    if (!auto && this.gapWall && this.waitNow()) return;             // (Next in the silence before a set time: that entry starts now)
    if (auto && this.folderThenStop(was)) return;
    if (was >= 0) this.pushHistory(S.queue[was]);
    let j = this.nextIndex(auto);
    const waitE = j < 0 ? this.atWaited() : null;                    // (songs stand below an entry with a set time: silence until then)
    if (S.removePlayed && !auto && was >= 0 && !S.queue[was].playAt) {          // "Remove played": the song skipped with Next leaves the queue too (not one with a set time to come)
      this.dropEntry(was);
      if (j > was) j--; else if (j === was) j = -1;
      if (j === -1 && !waitE) { this.stop(); this.needsLoad = null; this.queueChanged(); this.queueFinished(); return; }
    }
    if (waitE) {
      if (!auto) this.toast(this.atUntil(waitE));
      return this.atWaitFor(waitE);
    }
    // (Next on the last song with a default folder: its next song)
    if (j === -1) { if (auto || this.fillReady() || this.gapMus.trail()) { this.stop(); this.queueFinished(); } return; }
    this.playIndex(j);
  }
  // what the player does until e's set time
  atUntil(e) { const f = this.gapMus.fills(e) ? this.gapMus.nameOf(this.gapMus.before(e)) : ''; return f ? `Music from “${f}” until ${this.atLabel(e.playAt)}, then “${e.name}”` : `Silence until ${this.atLabel(e.playAt)}, then “${e.name}” — press Play to start it now`; }
  prev() {
    const S = this.S;
    if (this.gapMus.on() && this.gapMus.pos > 3) { this.gapMus.seek(0); return; }      // (music fills the silence: this song from its start)
    if (this.main.state.loaded && this.main.state.position > 3 && this.main.state.duration > 0) { this.seek(0); return; }   // (a live stream can't go back)
    const ok = (t) => !!t && !t.playAt;                                // (one with a set time to come keeps it: it is passed over)
    let j = -1;
    if (S.shuffle) while (S.shuffleHistory.length && j < 0) { j = S.queue.indexOf(S.shuffleHistory.pop()); if (!ok(S.queue[j])) j = -1; }
    if (j < 0) {
      j = S.current - 1;
      const cf = S.queue[S.current];
      if (cf && cf.ff && j >= 0 && S.queue[j] === cf.ff.entry) j--;      // (not the same folder again)
      while (j >= 0 && !ok(S.queue[j])) j--;
    }
    if (j < 0) {
      if (S.loopMode === 'all') { j = S.queue.length - 1; while (j >= 0 && !ok(S.queue[j])) j--; }
      else j = S.queue.findIndex((t, i) => i <= Math.max(0, S.current) && ok(t));
      if (j < 0) { if (S.queue.some(t => t.playAt)) return; j = 0; }
    }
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
    // (a schedule waited for this song to end and the music stops here — the end of the queue, “stop after it”, the sleep
    // timer: its songs start right away, see softCheck)
    if (this.softList.length) setImmediate(() => this.softCheck());
    // the song ended while a fade was on its way to something (a scheduled song, a set time, a folder's time, the end of
    // a part): that happens now — only "Fade out and stop" (nothing after it), below, stays stopped
    if (this.fading && this.fadeThen) {
      if (this.schedRun && !(t && t.sched)) this.schedSongOver(t);          // (the interrupted song has finished)
      const f = this.fadeThen; this.cancelFade(); f(true); return;          // (true: the song is over, not only faded out)
    }
    if (this.plogCur) this.plogClose(byCut ? this.plogCutWhy(t) : 'played to the end');
    // the music ended by itself while it was fading out for scheduled songs: they start now (and afterwards the
    // queue goes on with the next song — the interrupted one has finished)
    if (this.schedRun && !(t && t.sched)) {
      // (still before the schedule's own time — it came early to fade the music out: its songs start at the time)
      if (this.schedRun.begin && !this.schedRun.begun && this.schedRun.startAt > Date.now()) { this.schedSongOver(t); this.cancelFade(); this.schedRun.begin(); return; }
      const first = S.queue.find(x => x.sched && x.sched.run === this.schedRun.id);
      if (first) { this.schedSongOver(t); this.cancelFade(); this.playIndex(S.queue.indexOf(first), { sched: true }); return; }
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
    // Loop one, and a schedule waited for this song to end (it was not looped meanwhile): its songs play now, then this
    // song again
    if (this.softList.length && S.loopMode === 'one' && t && !this.schedRun) { this.softStart(t); return; }
    const was = S.current;
    // (told to stop after it — “Stop after each song”, its own “stop after it”: the default folder does not go on)
    const noFill = S.stopEach || !!(t && (t.stopAfter || (t.ff && t.ff.entry.stopAfter)));
    if (this.folderThenStop(was)) return;
    if (was >= 0) this.pushHistory(S.queue[was]);
    let j = this.nextIndex(true);
    const waitE = j < 0 ? this.atWaited() : null;                    // (songs stand below an entry with a set time: silence until then)
    if (j < 0 && !noFill) this.gapMus.lend(t, waitE || (this.fillReady() ? null : this.gapMus.first()));      // (the default folder plays on by itself)
    if (S.removePlayed && was >= 0) {
      this.dropEntry(was);
      if (j > was) j--; else if (j === was) j = -1;
      if (j === -1 && !waitE) { this.stop(); this.needsLoad = null; this.queueChanged(); this.queueFinished(noFill); return; }
      this.queueChanged();
    }
    if (waitE) j = S.queue.indexOf(waitE);
    if (j === -1) { this.stop(); this.queueFinished(noFill); return; }
    // "wait after this song" (that song only) instead of the usual pause between songs; "stop after it" (that song / folder only)
    // (the last song of a folder's turn: the folder's own "wait after" / "stop after")
    // The wait: for a length of time, until a time of day (passed by now: no wait), or until the next song's set time
    // (that song plays then, the queue goes on after it; no set time to come: no wait)
    const nxt = S.queue[j], leavingE = t && t.ff && !(nxt && ((nxt.ff && nxt.ff.g === t.ff.g) || nxt === t.ff.entry)) ? t.ff.entry : null;
    const waitOf = waitE ? null : this.hasWait(t) ? t : this.hasWait(leavingE) ? leavingE : null;      // (silent until a set time anyway)
    const waitS = this.waitLen(waitOf), waitBy = waitS ? waitOf : null;
    if (waitOf && !waitS) this.plog(`⌛ No wait after “${waitOf.name}”: ${waitOf.waitNext ? 'no song of the queue has a set time to come' : `${this.hmShow(waitOf.waitUntil)} has passed`}`);
    const stopBy = t && t.stopAfter ? t : leavingE && leavingE.stopAfter ? leavingE : null;
    const gapF = waitS || (S.transition.startsWith('gap') ? +S.transition.slice(3) : 0);
    if (stopBy) this.plog(`■ Stopped after “${stopBy.name}” (its setting)`);
    else if (S.stopEach) this.plog('■ Stopped after the song (Stop after each song is on)');
    const stopWords = stopBy ? `“${stopBy.name}” (its setting)` : 'the song';
    if (waitE && !S.stopEach && !stopBy) return this.atWaitFor(waitE);
    // a folder next, with "stop": its songs are picked when it starts — it waits as the current entry (so does an entry
    // with a set time: it plays at its time, or with Play)
    if ((S.stopEach || stopBy) && (isFolderEntry(S.queue[j]) || waitE)) {
      const e = S.queue[j];
      this.folderLeave(j); this.stop(); this.standBy(e);
      this.toast(`Stopped after ${stopWords} — press Play for “${e.name}”${waitE ? ` (it plays by itself at ${this.atLabel(e.playAt)})` : ''}`); return;
    }
    if (S.stopEach || stopBy) { this.playIndex(j, { autoplay: false }); this.toast(`Stopped after ${stopWords} — press Play for the next one`); return; }
    if (gapF) return this.gapReady(S.queue[j], gapF, waitBy, t);
    this.playIndex(j, { auto: true });
  }
  // the queue has played to its end: Play starts it again from the top, and the Timeline shows it that way
  // (with a default folder — Settings — its songs play on instead; noFill: the music was told to stop here)
  queueFinished(noFill = false) {
    { const e = noFill ? null : this.gapMus.trail(); if (e) return this.gapMus.trailGo(e); }      // (a song with a set time is still to come: music until then)
    if (!noFill && this.fillReady()) { this.fillStart(); return; }
    this.toast('End of queue');
    this.queueEnded = true; this.ver.queue++; this.changed();
    this.plog('■ End of the queue');
    if (!this.S.clearEnd || !this.S.queue.length) return;
    setTimeout(() => {
      if (this.playing || this.loading || this.gapUntil > Date.now()) return;           // something was started in the meantime
      // (a song still waiting for its set time has not had its turn: it stays)
      const S = this.S, held = S.queue.filter(t => t.playAt && !t.ff);
      if (held.length === S.queue.length) return;
      this.stop();
      S.queue = held; S.current = -1; S.shuffleHistory = []; this.needsLoad = null;
      this.queueChanged();
      this.toast(held.length ? 'Queue finished — the list was cleared (songs still waiting for their set time stay)' : 'Queue finished — the list was cleared');
    }, 400);
  }
  // ---- the default folder (Settings › When the queue ends, play on from a default folder): when the queue has played
  // to its end, songs of this folder play on, one after another, so there is no silence. A song of it (t.fill) is in the
  // queue only while it plays: a song put in the queue meanwhile comes right after it. The folder is asked for one song at
  // a time (folder-queue.js: none plays again until all have played); when it can't be read (a drive that is away), it is
  // asked again every 20 seconds. Stop, “Stop at…”, the sleep timer and “Stop after each song” still stop the music.
  fillReady() { const f = this.S.fill; return !!(f && f.on && f.folder && this.folders); }
  fillName() { const f = this.S.fill.folder; return f ? path.basename(f) || f : ''; }
  // something else plays now, or the music was told to stop: it does not start by itself later
  fillStop() {
    clearTimeout(this.fillT); this.fillT = null; this.fillNo++; this.fillSaid = false;
    if (this.fillWait) { this.fillWait = null; this.changed(); }
  }
  // Settings: on / folder / order ('random' | 'name') / gaps (its music fills every silence before a set time by itself) /
  // soft (how long that music takes to start and to end, seconds) — what is left out stays as it is. (That the folder is one the
  // player may read is checked where the request comes in: handlers.js, fillFolder.)
  setFill({ on, folder, order, gaps, soft } = {}) {
    const f = { ...this.S.fill };
    if (folder !== undefined && folder !== null) { f.folder = String(folder || ''); if (!f.folder) { f.on = false; if (f.gaps) f.gaps = null; } }
    if (order !== undefined && order !== null) f.order = order === 'name' ? 'name' : 'random';
    if (on !== undefined && on !== null) { if (on && !f.folder) return { ok: false, error: 'Choose the folder first' }; f.on = !!on; }
    if (gaps !== undefined && gaps !== null) { if (gaps && !f.folder) return { ok: false, error: 'Choose the folder first' }; f.gaps = !!gaps; }
    if (soft !== undefined && soft !== null) f.soft = clamp(Math.round(+soft) || 5, 1, 30);
    this.S.fill = f;
    if (!this.fillReady()) this.fillStop(); else this.fillSaid = false;      // (turned off while it waited for its folder: nothing starts later)
    this.settingsChanged(); this.gapMus.changed();
    const name = this.fillName(), only = (v) => v !== undefined && v !== null && [on, folder, order, gaps, soft].filter(x => x !== undefined && x !== null).length === 1;
    return { ok: true, on: f.on, folder: f.folder, name, order: f.order, gaps: this.gapMus.gaps(), soft: f.soft,
      msg: only(gaps) ? (f.gaps ? `Music from “${name}” fills every silence before a set time` : 'The silence before a set time stays silent (one filled by hand keeps its music)')
        : only(soft) ? `Music in the silences starts and ends softly, in ${f.soft} s`
          : f.on ? `When the queue ends, “${name}” plays on (${f.order === 'name' ? 'by name' : 'at random'})` : 'Default folder: off' };
  }
  // its turn: the queue has ended (stuck: the queue has not ended, its songs just can't be played now — they stay in it,
  // also with “Clear at end”). → a promise (over when its song starts, or when it waits to try again)
  fillStart(stuck = false) { if (stuck !== true && this.gapMus.trailNow()) return Promise.resolve(); return this.fillPick(stuck).catch((e) => this.log(`default folder: ${(e && e.message) || e}`)); }
  async fillPick(stuck) {
    const S = this.S;
    clearTimeout(this.fillT); this.fillT = null;
    if (!this.fillReady()) { this.fillStop(); return; }
    // (first: it takes over from the queue — not when one of its songs has just played)
    const no = ++this.fillNo, first = !this.fillOn;
    if (!this.fillWait) { this.fillWait = { over: new Set(S.queue), first, clear: first && stuck !== true, stuck: stuck === true }; this.changed(); }
    const w = this.fillWait, name = this.fillName();
    const later = () => { this.fillT = setTimeout(() => this.fillStart(), this.fillRetryMs); this.fillT.unref?.(); this.changed(); };
    // a song put in the queue meanwhile has its turn first (at random: the songs before it have had theirs)
    const added = () => {
      const wl = this.atWall(), k = S.queue.findIndex((t, i) => !w.over.has(t) && (wl < 0 || i < wl) && !t.playAt && !t.ff && !t.fill && !t.sched);      // (not one that waits for an entry with a set time)
      if (k < 0) return false;
      this.fillWait = null; if (S.shuffle) this.shuffleDone = new Set(w.over);
      this.playIndex(k, { auto: true }); return true;
    };
    if (this.schedRun || this.phone) return later();      // (scheduled songs play, or a phone through the Pi: after them)
    if (added()) return;
    let r;
    try { r = await this.folders.pickTracks(S.fill.folder, { how: 'count', n: 1, order: S.fill.order, rep: 'round', done: 'again', cut: 'whole', sub: true, newSongs: 'join', then: 'next' }); }
    catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (no !== this.fillNo) return;                        // (something else plays by now, or Stop was pressed)
    // (a schedule that came while the folder was read does not cancel it: the folder starts after the schedule — schedAdvance)
    if (!this.fillReady() || ((this.playing || (this.loading && this.wantPlay)) && !this.schedRun)) { this.fillStop(); return; }
    if (this.schedRun || this.phone) return later();
    if (added()) return;
    if (!r || !r.ok || !r.tracks || !r.tracks.length) {
      if (!this.fillSaid) {
        this.fillSaid = true;
        const why = `The default folder “${name}” can’t be played: ${(r && r.error) || 'it has no songs'}`;
        this.toast(`${why} — it is tried again every 20 seconds`, true); this.plog('⚠ ' + why);
      }
      return later();
    }
    this.fillSaid = false; this.fillWait = null;
    // (“Clear at end”: the list that has ended goes; what still waits for its set time stays — and what was put in since)
    if (S.clearEnd && w.clear) { S.queue = S.queue.filter(t => !w.over.has(t) || t.playAt); S.current = -1; S.shuffleHistory = []; this.needsLoad = null; }
    if (w.first) {
      this.plog(w.stuck ? `📁 The queue can’t be played now — the default folder “${name}” plays on` : `📁 End of the queue — the default folder “${name}” plays on`);
      this.toast(w.stuck ? `The queue can’t be played now — “${name}” plays on` : `End of the queue — “${name}” plays on`);
    }
    if (S.shuffle) this.shuffleDone = new Set(S.queue);    // (at random: the songs before it have had their turn)
    this.fillOn = true;
    // (at the end of the queue — but before an entry with a set time that songs wait for: those play after it)
    const wl = this.atWall(), at = wl < 0 ? S.queue.length : wl;
    S.queue.splice(at, 0, { ...r.tracks[0], fill: true });
    if (S.current >= at) S.current++;
    this.queueChanged();
    return this.playIndex(at, { auto: true });
  }
  // nothing of the queue can be played now (its drive is away, no internet): the default folder plays on, if there is
  // one — the queue's songs stay in it. → false: there is none (the caller's own way goes on)
  queueStuck() {
    if (!this.fillReady() || this.S.stopEach) return false;
    this.stop();
    this.fillStart(true);
    return true;
  }
  // a song could not be played and the default folder goes on from here, a moment later (a folder of broken songs is not
  // run through at once). → false: there is no default folder
  errorStuck(text, ms = this.fillSkipMs) {
    if (!this.fillReady() || this.S.stopEach) return false;
    this.errorRun = 0; this.toast(text, true);
    const attempt = this.attempt;
    clearTimeout(this.skipTimer);
    this.skipTimer = setTimeout(() => { if (attempt === this.attempt) this.queueStuck(); }, ms);
    this.skipTimer.unref?.();
    return true;
  }
  // another entry plays now: the default folder's song leaves the queue (→ i's new place)
  fillLeave(i) {
    const S = this.S, target = S.queue[i], cur = S.queue[S.current];
    if (!S.queue.some(t => t.fill && t !== target)) return i;
    S.queue = S.queue.filter(t => !t.fill || t === target);
    S.current = cur ? S.queue.indexOf(cur) : -1;
    return S.queue.indexOf(target);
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
    this.errorRun++; if (t) t.failAt = Date.now();
    // a song of the default folder: its next song is tried a moment later — the music does not end here · a song of
    // the queue tried again from the default folder (Loop all): the folder goes on
    if (t && t.fill && this.errorStuck(`Couldn't play “${t.name}” — skipping`)) return;
    if (t && !t.sched && this.fillTry && this.errorStuck(`Couldn't play “${t.name}”`, 300)) return;
    // (a scheduled song that can't be played always leaves: the schedule goes on to its next song, or ends — never stuck)
    if (this.errorRun >= S.queue.length && !(t && t.sched && this.schedRun)) {
      if (this.errorStuck("Couldn't play any song in the queue")) return;      // (the default folder takes over)
      if (!this.retryN) this.toast("Couldn't play any song in the queue — it is tried again every minute", true);
      this.errorRun = 0; this.retryLater(); return;
    }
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
      this.log(`live: ${why} — scheduled until ${new Date(t.sched.end).toTimeString().slice(0, 5)}: trying again`);
      this.liveReconnect(t, why, true);
      return;
    }
    this.reconnecting = false; this.liveRetry = 0; this.liveHardFails = 0;
    this.log(`live: ended (${why})`);
    this.toast(`The live stream “${t.name || 'YouTube live'}” has ended`);
    this.next(true);
  }
  // nothing could be played (a NAS or a pendrive away for a moment, no internet): the current entry is tried again every
  // minute for as long as the music is wanted — the wait shows in the queue (Play now tries at once); Stop, or another song,
  // ends it. One try each time: still not there, it waits again (no round through the whole queue)
  retryLater() {
    const S = this.S, t = S.queue[S.current]; if (!t) return;
    this.retryN++;
    this.startGap(this.retrySecs, null, () => {
      if (!S.queue.includes(t)) return;
      this.errorRun = Math.max(0, S.queue.length - 1);
      this.playIndex(S.queue.indexOf(t), { auto: true });
    });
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
    t.failAt = Date.now();
    if (!t.sched && this.fillTry && this.errorStuck(`Couldn't play “${name}”: ${why}`, 300)) return;      // (tried again from the default folder)
    if (this.errorRun >= this.S.queue.length && !(t.sched && this.schedRun)) {
      if (this.errorStuck(`Couldn't play “${name}”: ${why}`)) return;       // (the default folder takes over)
      if (!this.retryN) this.toast(`Couldn't play “${name}”: ${why} — it is tried again every minute`, true);
      this.errorRun = 0; this.retryLater(); return;
    }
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
    this.main.setSpeed(this.S.speed); this.gapMus.setSpeed(this.S.speed);
    if (notify) this.toast(`Speed: ${this.S.speed}×`);
    this.settingsChanged();
  }
  setLeveling(on, notify) {
    this.S.leveling = !!on; this.main.setLeveling(this.S.leveling); this.gapMus.setLeveling(this.S.leveling);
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
    if (this.gapMus) this.gapMus.level();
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
  // another song takes over while a fade is on its way: the fading song is paused first — it does not come back at full
  // volume for the moment the other one takes to open
  fadeGiveWay() {
    if (this.fadeTimer && this.main.state.loaded && !this.main.state.paused) { this.ownPause = true; try { this.main.pause(); } finally { this.ownPause = false; } }
    this.cancelFade();
  }
  // then: instead of pausing at the end, call it (a scheduled song follows the fade)
  fadeOut(seconds = this.fadeNow(), then = null) {
    if (!this.playing || this.fading) { if (then) { this.cancelFade(); then(); } return; }
    this.fading = true; this.fadeThen = then;
    const steps = Math.max(1, Math.round(seconds * 20)), t0 = Date.now(); let k = 0;
    // (its own pauses at the end of a fade are not "the user paused" — see onMainPaused)
    const ownPause = () => { this.ownPause = true; try { this.main.pause(); } finally { this.ownPause = false; } };
    this.fadeTimer = setInterval(() => {
      // (by the clock too, not only by counting: on a busy Pi the ticks come late, and a long fade ended after its time)
      k = Math.max(k + 1, Math.floor((Date.now() - t0) / 50)); this.fadeMul = Math.max(0, 1 - k / steps); this.applyVolume();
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
  // a timed change switches the audio player off (../profile-times.js): the music fades out first — and it counts as playing,
  // so it goes on from its place when the audio player is back (see saveNow). Paused or stopped by hand meanwhile: not
  async fadeAway(seconds = Math.min(this.fadeNow(), 5)) {
    if (!this.playing || this.phone) return;
    if (this.fading) this.cancelFade();
    const S = this.S, t = S.queue[S.current];
    await new Promise((r) => {
      const end = setTimeout(r, seconds * 1000 + 1500);
      this.fadeOut(seconds, (over) => {
        clearTimeout(end);
        // (the song ended just now: the next one is what goes on)
        const j = over === true && !(t && (t.sched || t.stopAfter)) && !S.stopEach ? this.nextIndex(true) : -1;
        if (j >= 0) this.standBy(S.queue[j]);
        if (!(t && t.sched)) this.leaving = over !== true || j >= 0;      // (a scheduled song: what it interrupted is known — its run)
        r();
      });
    });
  }
  // a timed change in which the video player is on the TV and only the scheduled songs play here (../profile-times.js): the
  // music fades out and lets go of its sound card (the TV may use the same one), and goes on from its place when that time is
  // over — also when the Pi was restarted in between (see saveNow, init). Nothing else starts by itself meanwhile: not a song
  // of the queue with a set time, not the default folder. Play by hand: the music is as always again
  async setQuiet(on, seconds = undefined) {
    on = !!on;
    if (on === this.quietSet) return;
    this.quietSet = on;
    const S = this.S, run = this.schedRun;
    if (on) {
      this.quiet = true;
      if (this.phone) { this.leaving = !!this.phone.wasPlaying; this.phone.wasPlaying = false; }
      else if (run) { this.leaving = !!run.wasPlaying && !this.schedHeld(run); run.wasPlaying = false; if (this.fillWait) { this.leftFill = true; this.fillStop(); } }      // (its songs play on; then it is quiet)
      else {
        this.leaving = false;
        const comes = !this.playing && ((this.loading && this.wantPlay) || this.reconnecting || this.gapUntil > Date.now() || this.gapMus.on() || this.gapMus.busy()), fill = !!this.fillWait;
        if (this.playing) await this.fadeAway(seconds);
        if (!this.quiet) return this.changed();                    // (Play by hand in the fade)
        if (this.schedRun) { this.leaving = this.leaving || !!this.schedRun.wasPlaying; this.schedRun.wasPlaying = false; return this.changed(); }      // (a schedule came in it)
        const leaving = this.leaving || comes, at = this.needsLoad ? this.needsLoad.startAt : comes ? 0 : this.pos;
        this.schedInternal = true; try { this.stop(); } finally { this.schedInternal = false; }
        if (S.current >= 0) this.needsLoad = { startAt: at };
        this.leaving = leaving; this.leftFill = fill;
      }
      this.changed(); this.saveSoon(); return;
    }
    if (!this.quiet) return;                                          // (Play by hand meanwhile)
    const back = this.leaving, fill = this.leftFill;
    this.quiet = this.leaving = this.leftFill = false;
    // (songs of the queue whose set time passed meanwhile: as after a time in which the player was off)
    if (!S.resumeOnBoot) for (const t of S.queue.filter(x => x.playAt && !x.ff && x.playAt <= Date.now() - 60000)) this.atCancel(t, 'that time passed while only the scheduled songs played');
    if (this.phone) this.phone.wasPlaying = back;
    else if (this.schedRun) this.schedRun.wasPlaying = back || fill;
    else if (fill && this.fillReady()) { this.fillOn = true; this.fillStart(true); }
    else if (back && !this.playing) { const e = S.queue[S.current]; if (e && e.playAt) this.atWaitSet(e); else this.play(); }
    this.changed(); this.saveSoon();
  }
  quietByHand() { if (this.quiet) { this.quiet = this.leaving = this.leftFill = false; } }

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
  clearGap() { clearTimeout(this.gapTimer); this.gapTimer = null; this.gapAfter = null; this.gapWall = null; this.gapThen = null; this.gapKept = false; this.gapBase = null; if (this.gapUntil) { this.gapUntil = 0; this.ver.queue++; this.saveSoon(); this.changed(); } }
  // silence before the next song: sec seconds. after: the song / folder whose "wait after" it is (the queue strip and the
  // Play log show it); then: what starts when the time is up (a folder starts by itself), else the waiting song plays;
  // wall: the entry with a set time that this silence is for (timing.js, atWaitFor). Music may fill it: gap-fill.js
  startGap(sec, after = null, then = null, wall = null, again = false) {      // (again: it is on already, for another song now)
    this.clearGap();
    this.gapUntil = Date.now() + sec * 1000; this.gapAfter = after; this.gapLen = sec; this.gapThen = then; this.gapWall = wall;
    if (wall && sec >= 1) this.plog(`⌛ Silence for ${fmtTime(Math.round(sec))} — until “${wall.name}” at its set time, ${this.atLabel(wall.playAt)}`);
    this.gapTimer = setTimeout(() => this.endGap(), Math.min(sec * 1000, 2e9));
    if (after && !again) this.plog(`⌛ Wait ${fmtTime(Math.round(sec))} after “${after.name}”${after.waitNext ? ' (until the next song’s set time)' : after.waitUntil ? ` (until ${this.hmShow(after.waitUntil)})` : ''}, then the next`);
    this.ver.queue++; this.saveSoon(); this.changed();        // (saved: after a restart the wait goes on — keepGap)
    this.gapMus.sync();
  }
  // a wait between songs that was on when the player stopped (a restart, a power cut) goes on: the entry that waited is the
  // current one (not opened yet) and plays when the time is up. g: { until, k } as saved. Its end is a time of the clock:
  // atTick looks at it too (the Pi's clock may be set after the start)
  keepGap(i, g) {
    const S = this.S, base = this.gapMake(S.queue[i], S.queue[g.k] || null), after = timing.hasWait(S.queue[g.k]) ? S.queue[g.k] : null;
    this.needsLoad = { startAt: 0 }; this.readyT = base.e;
    const go = (hand) => (S.queue[S.current] === base.e ? this.gapOpen(base.e, hand) : this.gapPlay());
    this.startGap(Math.max(0.05, (+g.until - Date.now()) / 1000), after, after && after.waitNext ? (hand) => this.waitNextGo(base.e, go, after, hand) : go);
    this.gapBase = base; this.gapKept = true;
  }
  // entry e is the current one, not opened: it has not played yet (readyT — see playIndex)
  standBy(e) {
    this.S.current = this.S.queue.indexOf(e); this.needsLoad = { startAt: 0 }; this.readyT = e;
    this.ver.queue++; this.saveSoon(); this.changed();
  }
  // the wait between two songs, sec seconds: e, the next one, is made ready. after: the song that ended · by: the entry whose
  // "wait after" it is · was: that wait is on already, and e is what stands next now (gapRedo)
  // (a folder's songs are picked when it starts, and with music in the wait the song is opened after it — a sound card may
  // play one sound at a time: those only stand by)
  gapReady(e, sec, by = null, after = null, was = null) {
    const S = this.S, base = this.gapMake(e, after), closed = isFolderEntry(e) || !!(by && this.gapMus.after(by));
    if (closed) { this.folderLeave(S.queue.indexOf(e)); this.stop(); this.standBy(e); }
    else this.playIndex(S.queue.indexOf(e), { autoplay: false });
    const open = closed ? (hand) => this.gapOpen(base.e, hand) : null;
    this.startGap(sec, by, by && by.waitNext ? (hand) => this.waitNextGo(base.e, open, by, hand) : open, null, !!was);
    this.gapBase = base;
    if (was) { this.gapLen = was.len; this.gapKept = was.kept; }
  }
  // The queue can be changed during that wait: what stands next when it is over is what plays — an entry put before the one
  // that is ready, or that one moved down or removed: nothing is passed over, and the wait goes on.
  // gapBase: e — the one that is ready (the current entry) · after — the song that ended · above — what stood above e then
  gapMake(e, after = null) { return { e, after, above: new Set(this.S.queue.slice(0, this.S.queue.indexOf(e))) }; }
  // …the one that is on now (also while a phone plays through the Pi, which came in a wait), or null
  gapNow() {
    const S = this.S, b = this.schedRun || this.gapWall ? null : this.gapUntil ? this.gapBase : this.phone ? this.phone.base : null;
    return b && S.queue[S.current] === b.e ? b : null;
  }
  // the place that the queue goes on from: the song that ended — or the last that stood above the one that is ready
  gapFrom(b) {
    const q = this.S.queue, i = q.indexOf(b.e), a = q.indexOf(b.after);
    if (a >= 0 && (i < 0 || a < i)) return a;
    let k = -1; q.forEach((t, n) => { if (b.above.has(t) && (i < 0 || n < i)) k = n; });
    return k;
  }
  // what stands next, as at the end of that song → { e, wait: it has a set time, silence until then }
  gapNext(b) {
    const S = this.S, q = S.queue, c = S.current;
    if ((S.shuffle || S.loopMode === 'one') && q[c] === b.e) return { e: b.e, wait: this.atTurn(c) };      // (no order that could have changed: it stays the next one)
    const k = this.gapFrom(b), out = b.after && !q.includes(b.after) ? b.after : null;
    if (out) S.queue = [...q.slice(0, k + 1), out, ...q.slice(k + 1)];           // (it has left the queue — a folder's song, “Remove played”: asked from its place)
    S.current = out ? k + 1 : k;
    try {
      const j = this.nextIndex(true), w = j < 0 ? this.atWaited() : null, e = j >= 0 ? S.queue[j] : w;
      return { e: e && e !== out ? e : null, wait: !!w };
    } finally { S.queue = q; S.current = c; }
  }
  // the queue was changed (moved: what was moved by hand — one from above is to play again) → true: another one is next now
  gapSync(moved = []) {
    const S = this.S, b = this.gapNow(); if (!b) return false;
    for (const t of moved) { b.above.delete(t); if (t === b.after) b.after = null; }
    if (S.shuffle || S.loopMode === 'one') return false;
    const g = b.e.ff ? b.e.ff.g : 0;
    if (!S.queue.slice(this.gapFrom(b) + 1, S.current).some(t => !t.sched && !t.fill && (!t.ff || t.ff.g === g))) return false;
    return this.gapRedo(b);
  }
  gapWas() { return { until: this.gapUntil, by: this.gapAfter, len: this.gapLen, kept: this.gapKept }; }
  gapRedo(b, was = this.gapWas()) {
    const S = this.S, x = this.gapNext(b);
    if (x.e && x.e === b.e && S.queue[S.current] === x.e) return false;
    if (this.phone) {                                                // (it plays when the phone is done)
      this.phone.base = x.e ? this.gapMake(x.e, b.after) : null;
      if (x.e) this.standBy(x.e); else { S.current = -1; this.needsLoad = null; this.ver.queue++; this.changed(); }
      return true;
    }
    if (x.wait) this.atWaitFor(x.e);
    else if (x.e) this.gapReady(x.e, Math.max(0.05, (was.until - Date.now()) / 1000), was.by, b.after, was);
    else { S.current = S.queue.indexOf(b.after); this.stop(); if (S.queue.length || this.fillReady()) this.queueFinished(); }
    return true;
  }
  // the wait is over, and e stood by: it starts
  gapOpen(e, hand = false) {
    const S = this.S, i = S.queue.indexOf(e); if (i < 0 || i !== S.current) return;
    if (e.playAt && !this.schedRun) { if (hand) this.atStarted(e); else if (this.gapTimed(e)) return; }
    if (this.needsLoad) this.playIndex(i, { auto: true }); else this.gapPlay();
  }
  // (what waited got a set time meanwhile: that counts) → true: it does not start now, or as any set time that has come
  gapTimed(e) {
    if (!this.clockRight()) return false;
    const i = this.S.queue.indexOf(e), ms = e.playAt - Date.now();
    if (ms > 1500 && !this.atTurn(i)) { this.atGoOn(i); return true; }
    if (ms > 0) { this.atWaitFor(e); return true; }
    return this.atCheck(e);
  }
  // the silence is over (its time is up — hand: Play now)
  endGap(hand = false) {
    if (!hand && this.gapSync()) return;                             // (the queue was changed just now)
    const f = this.gapThen;
    this.clearGap();
    if (f) f(hand); else this.gapGo(hand);
  }
  // the song made ready plays — or it got a set time meanwhile
  gapGo(hand = false) {
    const r = this.schedRun ? null : this.S.queue[this.S.current];
    if (r && r.playAt) { if (hand) this.atStarted(r); else if (this.gapTimed(r)) return; }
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
    this.setSleep('0'); this.fillStop();        // (the default folder does not start by itself later)
    // (a schedule on now: its songs still play, the music does not come back after them · in a wait between songs, or
    // with the next song still opening: it does not start)
    if (this.schedStopMusic()) { /* the scheduled songs play on */ }
    else if (this.playing) { this.sleepStopping = true; this.fadeOut(Math.max(this.fadeNow(), 5)); }
    else if (this.gapUntil > Date.now()) {
      const w = this.gapWall; this.gapMus.end(Math.max(this.fadeNow(), 5), 'the sleep timer'); this.clearGap();      // (music fills it: it fades out)
      if (w && w.playAt) { this.toast(`Sleep timer: playback stopped — “${w.name}” still plays at ${this.atLabel(w.playAt)} (its set time)`); return; }
    }
    else if ((this.loading && this.wantPlay) || this.reconnecting) this.pause();
    this.toast('Sleep timer: playback stopped');
  }
  sleepLeft() { const s = this.S.sleep; return !s ? null : s.mode === 'end' ? 'end' : Math.max(0, Math.round((s.until - Date.now()) / 1000)); }

  // ======================= queue =======================
  splitNew(tracks) {
    const have = new Set(this.S.queue.filter(t => !t.fill).map(qKey)), fresh = [], already = [];      // (a song of the default folder is not “in the queue”)
    for (const t of tracks) { const k = qKey(t); if (have.has(k)) already.push(t); else { have.add(k); fresh.push(t); } }
    return { fresh, already };
  }
  queueIndexOf(t) { const i = this.S.queue.indexOf(t); if (i >= 0) return i; const k = qKey(t); return this.S.queue.findIndex(e => qKey(e) === k); }
  // onRow: they were dropped beside a row of the queue (not on the empty place below it): right under an entry with a set
  // time, they play after it
  addToQueue(tracks, at, onRow = false) {
    const S = this.S, was = S.queue.slice();
    if (!tracks.length) return { added: [], already: [] };
    const { fresh, already } = this.splitNew(tracks);
    if (!fresh.length) { this.toast(tracks.length > 1 && already.length > 1 ? `All ${already.length} songs are already in the queue` : alreadyText(already)); return { added: [], already }; }
    const added = fresh.map(t => ({ ...t }));
    const pos = at === undefined || at === null ? S.queue.length : this.pastFolder(clamp(+at || 0, 0, S.queue.length));
    S.queue.splice(pos, 0, ...added);
    if (S.current >= pos && S.current !== -1 && at !== undefined && at !== null) S.current += added.length;
    const given = at !== undefined && at !== null, wall = this.gapUntil > Date.now() ? this.gapWall : null;
    const then = given && (onRow || (wall && pos < S.queue.indexOf(wall))) ? this.atMoved(was, added, true) : null;
    this.queueChanged();
    this.toast((added.length === 1 ? `Added “${added[0].name || 'YouTube video'}”` : `Added ${added.length} songs to the queue`) +
      (already.length ? ` (${already.length === 1 ? '1 was' : already.length + ' were'} already in it)` : '') + this.atLater(added));
    this.gapSync(added);
    if (then) then();
    return { added, already };
  }
  queueAndPlay(list, at) {
    const S = this.S;
    if (!list.length) return;
    const { fresh } = this.splitNew(list);
    if (fresh.length) {
      const added = fresh.map(t => ({ ...t }));
      // (in the silence before a set time: before that entry — the songs below it still wait for it · in a wait between two
      // songs: before the one that is ready — it follows)
      const b = this.gapNow(), w = this.gapUntil > Date.now() && this.gapWall ? this.gapWall : b ? b.e : null;
      const pos = w && at === S.current + 1 && S.queue[S.current] === w ? S.current : Math.min(at, S.queue.length);
      S.queue.splice(pos, 0, ...added);
      if (S.current >= pos && S.current !== -1) S.current += added.length;
      this.queueChanged();
    }
    this.playIndex(this.queueIndexOf(list[0]));
  }
  // where “play next” goes: right after the song playing — while a folder's songs play, after all of them (in the
  // middle of them it would be passed over). Scheduled songs play: after them
  nextSlot() {
    const S = this.S, q = this.queueAt();
    if (this.gapWall && this.gapUntil > Date.now() && S.queue.includes(this.gapWall)) return S.queue.indexOf(this.gapWall);      // (it is silent until a set time: before that one)
    if (q.ready && !q.g) return S.current;                           // (a wait between two songs: before the one that is ready)
    if (q.open >= 0) return q.open + 1;
    let at = S.current >= 0 ? S.current + 1 : 0;
    while (at < S.queue.length && this.withPlaying(S.queue[at], q)) at++;
    return at;
  }
  // where the queue stands → at: what comes after this place is still to play · g: the folder whose songs are on (0: none) ·
  // ready: the current entry has not played, it waits (between two songs, or for scheduled songs that are about to start).
  // While scheduled songs play: where it stood when they came · open: the place of the folder whose songs are being picked
  // (it is as good as playing, but not the current entry yet), or -1
  queueAt() {
    const S = this.S, cur = S.queue[S.current], b = this.gapNow(), run = this.schedRun, g = (t) => (t && t.ff ? t.ff.g : 0);
    if (b) return { at: this.gapFrom(b), g: g(b.e), ready: true };
    const f = run && run.interrupted, i = f ? S.queue.indexOf(f) : -1;
    if (i < 0) { const o = this.opening(); return { at: S.current, g: g(cur), ready: false, open: o && o !== cur ? S.queue.indexOf(o) : -1 }; }
    const p = run.waited ? S.queue.findIndex(t => t.sched && t.sched.run === run.id) : -1;
    return { at: p >= 0 && p < i ? p - 1 : i, g: g(f), ready: run.waited && cur === f };
  }
  // (one of the scheduled songs that play now, or of the songs of the folder that is on)
  withPlaying(t, q = this.queueAt()) { return !!((t.sched && this.schedRun && t.sched.run === this.schedRun.id) || (t.ff && q.g && t.ff.g === q.g)); }
  // one of the songs of the folder turn that is playing (moved among them: right after the one playing)
  ofPlayingFolder(t, q = this.queueAt()) { return !!(t && t.ff && q.g && t.ff.g === q.g); }
  // a place among the playing folder's songs (below the one playing) is the place after them all — unless only its own
  // songs move. So it is among the scheduled songs that play, and right above them
  pastFolder(to, items) {
    const S = this.S, q = this.queueAt();
    if (to <= q.at || (items && items.length && items.every(t => this.withPlaying(t, q)))) return to;
    if (to <= q.open && !(items && items.includes(S.queue[q.open]))) return q.open + 1;
    while (to < S.queue.length && this.withPlaying(S.queue[to], q)) to++;
    return to;
  }
  // "Play next": new songs go right after the playing one; songs already in the queue move up there
  queueNext(list) {
    // (wE: the entry it is silent for, or the one that is ready in a wait between two songs — that one is next anyway)
    const S = this.S, curT = S.queue[S.current], q = this.queueAt(), wall = this.gapUntil > Date.now() ? this.gapWall : null, wE = wall || (q.ready ? curT : null);
    const items = [], seen = new Set();
    for (const t of list) {
      const k = qKey(t);
      if (seen.has(k) || (curT && qKey(curT) === k) || (wE && qKey(wE) === k)) continue;
      seen.add(k);
      const i = this.queueIndexOf(t);
      items.push(i >= 0 ? S.queue[i] : { ...t });
    }
    if (!items.length) { this.toast(wE ? `“${wE.name}” is next${wE.playAt ? ` — it plays at ${this.atLabel(wE.playAt)}` : ''}` : `“${curT ? curT.name : 'That song'}” is playing now`); return; }
    const moved = items.filter(e => S.queue.includes(e)).length;
    const set = new Set(items);
    const own = items.filter(e => this.ofPlayingFolder(e, q));     // (songs of the folder that is playing: right after the one playing)
    S.queue = S.queue.filter(e => !set.has(e));
    S.current = curT ? S.queue.indexOf(curT) : -1;
    S.queue.splice(this.nextSlot(), 0, ...items.filter(e => !own.includes(e)));
    if (curT) S.current = S.queue.indexOf(curT);                   // (in a silence they are put before the entry it is silent for: that one is still the current one)
    S.queue.splice(q.ready ? S.current : S.current + 1, 0, ...own);
    if (curT) S.current = S.queue.indexOf(curT);
    S.shuffleHistory = [];
    this.queueChanged();
    this.gapSync(items);
    this.toast(`${plural(items.length, items)} will play next` + (moved ? ` (${moved === 1 && items.length === 1 ? 'moved up — it was' : moved + ' moved up — already'} in the queue)` : '') + this.atSaid(items));
    // (in the silence before a set time: it plays now)
    const x = wall && this.gapWall === wall ? items.find(t => this.atBehind(t)) : null;
    if (x) { this.clearGap(); this.playIndex(S.queue.indexOf(x), { auto: true }); }
  }
  removeFromQueue(i) {
    const S = this.S;
    if (i < 0 || i >= S.queue.length) return;
    const e = S.queue[i], curT = S.queue[S.current], goOn = this.atWaitGone([e]);
    if (e.sched) this.schedSongLeft(e, 'removed from the queue', 'takenOut');
    if (e === curT) this.rememberPosition();                         // (a long song: where it was)
    const remaining = S.queue.filter(t => t !== e);
    this.rememberRemoval(remaining);          // (Undo puts it back — only the last removal)
    S.queue = remaining;
    // (the song playing: nothing is the current one any more, then Stop — for a scheduled song Stop ends its run, and the
    // song it interrupted is the current one again)
    // (stood: the entry before it — a set time that comes now plays there, not at the top: timing.js, atCheck)
    if (this.stood === e) this.stood = remaining[i - 1] || null;
    if (e === curT) { S.current = -1; this.needsLoad = null; this.stop(); this.stood = remaining[i - 1] || null; }
    else S.current = curT ? S.queue.indexOf(curT) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    if (goOn) goOn();                                                // (it was silent until its set time: the queue goes on)
  }
  rememberRemoval(remaining) { this.undoInfo = { before: this.S.queue.slice(), remaining: remaining.slice() }; }
  removeEntries(list) {
    const S = this.S;
    const inQ = new Set(S.queue);
    list = list.filter(t => inQ.has(t));
    if (!list.length) return;
    if (list.length === 1) { const n = list[0].name; this.removeFromQueue(S.queue.indexOf(list[0])); this.toast(`Removed “${n || 'YouTube video'}”`); return; }
    const curT = S.queue[S.current], gone = new Set(list), goOn = this.atWaitGone(list);
    for (const t of list) if (t.sched) this.schedSongLeft(t, 'removed from the queue', 'takenOut');
    if (curT && gone.has(curT)) this.rememberPosition();
    const was = S.queue, remaining = S.queue.filter(t => !gone.has(t));
    this.rememberRemoval(remaining);
    S.queue = remaining;
    // (as removeFromQueue: a scheduled song playing — Stop ends its run, the interrupted song is the current one again)
    const before = (t) => { let k = was.indexOf(t); while (k >= 0 && gone.has(was[k])) k--; return was[k] || null; };
    if (this.stood && gone.has(this.stood)) this.stood = before(this.stood);
    if (curT && gone.has(curT)) { S.current = -1; this.needsLoad = null; this.stop(); this.stood = before(curT); }
    else S.current = curT ? S.queue.indexOf(curT) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    this.toast(`Removed ${list.length} songs from the queue`);
    if (goOn) goOn();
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
    this.gapSync();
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
    const at = S.queue.slice(0, this.pastFolder(clamp(to, 0, S.queue.length), list)).filter(t => !set.has(t)).length;
    const rest = S.queue.filter(t => !set.has(t));
    rest.splice(at, 0, ...list);
    if (rest.every((t, k) => t === S.queue[k])) return;
    const was = S.queue;
    S.queue = rest;
    S.current = curT ? S.queue.indexOf(curT) : -1;
    S.shuffleHistory = [];
    const then = this.atMoved(was, list);          // (songs put behind an entry with a set time play after it)
    this.queueChanged();
    this.gapSync(list);
    if (then) then();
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
    this.atPlaceWas = [];
    S.queue = next;
    S.current = cur ? S.queue.indexOf(cur) : -1;
    S.shuffleHistory = [];
    this.queueChanged();
    this.gapSync();
    this.toast((typeof msg === 'function' ? msg(before - S.queue.length) : msg) + (S.queue.length === before ? this.atOrder() : ''));      // (put in another order: which songs wait for a set time now)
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
        return this.reorderQueue(q => q.filter((t, i) => i >= S.current || (t.playAt && !t.ff)), n => `Removed ${n} played song${n === 1 ? '' : 's'}`);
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
      const to = await this.movedTo(p);       // a YouTube song moved to the NAS since
      if (to) { out.push(this.knownTrack(to) || media.makeTrack(to)); continue; }
      const t = this.knownTrack(p);
      if (t) { out.push(t); continue; }
      try { if (path.isAbsolute(p) && media.isMedia(p) && (await fsp.stat(p)).isFile()) out.push(media.makeTrack(p)); } catch {}
    }
    return media.markVideos(out);
  }
  // where a YouTube song went when it was moved to the NAS (Settings › YouTube) — only once it has left
  // (asked without holding the player up: a NAS that does not answer must not stop everything else meanwhile)
  async movedTo(p) {
    const to = this.youtube && this.youtube.movedTo ? await this.youtube.movedTo(p) : null;
    return to && !(await fsp.stat(p).then(() => true, () => false)) ? to : null;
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
      const to = await this.movedTo(e.path);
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
    if (i < 0) {
      const S = this.S, e = { ...t };
      i = S.current >= 0 ? this.nextSlot() : S.queue.length; S.queue.splice(i, 0, e); if (S.current >= i) S.current++;
      this.queueChanged(); i = S.queue.indexOf(e);
    }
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
    if (eng.state.loaded || (which === 'out' && this.gapMus.sounds())) await this.letGoSound(which, id);      // the TV screen's videos let go of the new card first
    await eng.setDevice(id === 'default' ? 'auto' : id);
    this.sinkNow[which] = id;
    if (which === 'out') await this.gapMus.setDevice(id);          // (music in the silences plays on the same card)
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
    const next = where === 'next' && S.current >= 0, put = [], wall = this.gapUntil > Date.now() ? this.gapWall : null;
    let at = next ? this.nextSlot() : S.queue.length;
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
      S.queue.splice(at, 0, ...fresh); put.push(...fresh);
      if (S.current >= at && S.current !== -1) S.current += fresh.length;
      at += fresh.length;
      if (r.mode === 'download') {
        const liveIds = new Set(live.map(v => v.id));
        toSave.push(...tracks.filter(t => !liveIds.has(t.yt)));
        nDl += fresh.filter(t => !liveIds.has(t.yt)).length; nStream += fresh.filter(t => liveIds.has(t.yt)).length;
      } else nStream += fresh.length;
    }
    this.queueChanged();
    this.gapSync(put);
    if (next && wall && put.length && this.gapWall === wall) { this.clearGap(); this.playIndex(S.queue.indexOf(put[0]), { auto: true }); }      // (in the silence before a set time: it plays now — as queueNext)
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
  // finish: the time (label) is when its songs END (Scheduler › “Ends at”): they start at startAt, worked out from their lengths
  async schedulePlay(item, label = '', { endIn = 0, endAt: at = 0, startAt = 0, pre = 0, finish = false } = {}) {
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
    return this.schedStart(item, label, list, endAt, { ...(startAt > Date.now() ? { startAt, pre: Math.max(0, Math.min(300, Math.round(+pre || 0))) } : {}), ...(finish ? { finish: true } : {}) });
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
  // meta: { startAt, pre } — the schedule came early to fade the music out before its time (see schedulePlay) ·
  // { finish } — label is when its songs end
  async schedStart(item, label, tracks, endAt, meta = {}) {
    const S = this.S;
    const title = item.name || (tracks[0] && tracks[0].name) || 'Scheduled songs';
    const fin = !!meta.finish, sayAt = fin ? `to end at ${label}` : label;          // (“Scheduled 07:00” / “Scheduled to end at 07:00”)
    if (!tracks.length) { this.toast(`Schedule “${title}”: none of its songs were found`, true); this.log(`schedule: “${title}” ${label} — no songs found`); return { ok: false, error: 'None of its songs were found' }; }
    if (this.schedWaitUntil) delete this.schedWaitUntil[item.id];
    // “fade the playing song out … s before the time”: until the fade is due — or while there is nothing to fade out
    // (nothing plays, another sound card) — it waits here; its songs start at the time itself
    const startAt = +meta.startAt || 0, preS = +meta.pre || 0;
    const lead = startAt ? startAt - Date.now() : 0;
    if (lead > 250) {
      // (other scheduled songs playing are not faded out for it: it follows them — at its time, not before)
      const on = this.isMainCard(item.card) && this.playing && !this.schedRun;
      const wait = on ? lead - preS * 1000 : lead;
      if (wait > 60) {
        this.schedPreT = this.schedPreT || {};
        clearTimeout(this.schedPreT[item.id]);
        this.schedPreT[item.id] = setTimeout(() => { delete this.schedPreT[item.id]; this.schedStart(item, label, tracks, endAt, meta); }, Math.min(wait, 500));
        this.schedPreT[item.id].unref?.();
        if (!on && preS && this.isMainCard(item.card) && !this.schedRun) this.gapMus.cap(startAt, preS);      // (music fills a silence now: it fades out by then)
        return { ok: true, waiting: true, msg: `Scheduled ${sayAt}: “${title}” — it starts at its time` };
      }
    }
    if (!this.isMainCard(item.card)) return this.schedAlongside(item, tracks, label, title, endAt, fin);
    // “When its time comes: after the playing song” (Scheduler › soft; not for a time that is an end): a song of the music
    // is playing — its songs wait for that song to end (softWait). Nothing to wait for: they start now, as always
    if (item.soft && !fin && !meta.softOver && !meta.softNext && this.softWait(item, label, tracks, endAt, title)) return { ok: true, waiting: true, msg: `Scheduled ${label}: “${title}” plays after this song` };
    let run = this.schedRun;
    // scheduled songs that are not on any more — paused, faded out and stopped — are not waited for: they leave the queue,
    // and this schedule starts as any other (the music does not come back by itself after it)
    if (run && !this.schedRunOn(run)) { this.cancelRun('they were stopped, and another schedule’s time came', 'ended — stopped, and another schedule’s time came'); run = null; }
    if (!run && this.fading && this.fadeThen && this.fadeThen.back) this.fadeThen.back();      // (a set time came just now: that entry plays right after the scheduled songs)
    const runId = run ? run.id : ++this.schedN;
    const vol = schedVolume(item);          // its own volume (the player's volume slider shows it while its songs play)
    const entries = tracks.map(t => ({ ...t, sched: { run: runId, id: item.id, name: title, time: label, vol, ...(preS ? { pre: preS } : {}), ...(fin ? { finish: true } : {}), ...(endAt ? { end: endAt } : {}) } }));      // (end: its schedule's own end time)
    const tally = { id: item.id, name: title, time: label, played: 0, notPlayed: 0, from: Date.now() };   // (the Schedule log: one per schedule in the run)
    this.log(`schedule: “${title}” ${label} — ${entries.length} song(s) on the player's card, volume ${vol} %`);
    if (run) {      // another schedule while scheduled songs play: its songs follow them (and its end time counts)
      const last = Math.max(...S.queue.map((t, k) => (t.sched && t.sched.run === run.id ? k : -1)));
      S.queue.splice(last + 1, 0, ...entries);
      run.tallies.push(tally);
      if (endAt && (!run.endAt || endAt > run.endAt)) run.endAt = endAt;
      this.schedEndAt(run);
      this.queueChanged(); this.toast(`Scheduled ${sayAt}: “${title}” plays after the scheduled songs${endAt ? ` (until ${new Date(endAt).toTimeString().slice(0, 5)})` : ''}`);
      return { ok: true };
    }
    const cur = S.queue[S.current], playing = this.playing;
    // in a wait between songs the music is on its way: it goes on after the schedule. What waits — the next song (got
    // ready, not started) or the folder — hasn't played yet: the scheduled songs go in before it, and it follows them
    const waiting = this.gapUntil > Date.now();
    // (softNext: it waited for the playing song to end, and that song is over — what would have played now waits the same
    // way: it plays after the scheduled songs)
    const softE = meta.softNext && S.queue.includes(meta.softNext) ? meta.softNext : null;
    // (…so does a song that is still opening)
    const waitE = softE || (waiting && cur ? cur : this.opening());
    // (the music is being faded out and stopped — the Fade button, the sleep timer, “Stop at…”: it does not come back by
    // itself after the scheduled songs)
    const stopping = this.fading && !this.fadeThen;
    run = this.schedRun = {
      id: entries[0].sched.run, after: ['resume', 'next', 'stop'].includes(item.after) ? item.after : 'resume',
      interrupted: waitE || cur || null, position: waitE ? 0 : this.pos, wasPlaying: !stopping && (playing || (this.loading && this.wantPlay) || waiting || !!waitE),
      at: waitE ? S.queue.indexOf(waitE) : S.current >= 0 ? S.current + 1 : 0, waited: !!waitE,
      endAt: endAt || 0, tallies: [tally],
      // (the interrupted song plays only part: where that part counts from — it goes on from there, see schedAdvance)
      cut: !waitE && cur && this.cutFor === cur ? { base: this.cutBase, skip: this.cutSkip } : null,
    };
    S.queue.splice(run.at, 0, ...entries);
    if (S.current >= run.at) S.current += entries.length;
    this.queueChanged();
    const fadeMs = playing && startAt ? startAt - Date.now() : 0;      // (> 0: the music fades out until its time)
    this.toast(fadeMs > 250 ? `Scheduled ${sayAt}: “${title}” — the music fades out for ${Math.round(fadeMs / 1000)} s${endAt ? `, it plays until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`
      : `Scheduled ${sayAt}: “${title}”${endAt ? ` until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`);
    // the end time: the scheduled songs stop (a live stream would play on), then what the schedule says
    this.schedEndAt(run);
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
      // (music that is being faded out and stopped is not "on": nothing to fade — its songs start at the time)
      const ms = startAt - Date.now(), on = this.playing && !(this.fading && !this.fadeThen);
      if (ms > 250) {
        if (on) { this.fadeOut(ms / 1000, begin); if (!run.begun) { run.preT = setTimeout(begin, startAt - Date.now() + 400); run.preT.unref?.(); } }
        else { run.preT = setTimeout(begin, Math.min(ms, 500)); run.preT.unref?.(); }
        return;
      }
      // (a fade still on its way at the time — it ran late, or it is a fade-out-and-stop: the song is paused, not brought
      // back to full volume, see fadeGiveWay)
      if (on && !this.fading) this.fadeOut(F, go); else { this.fadeGiveWay(); go(); }
    };
    run.startAt = startAt; run.begin = begin;
    if (fadeMs > 250) begin();
    else if (playing && !this.fading && !softE) this.fadeOut(F, go); else { this.fadeGiveWay(); go(); }      // (softE: the song is over — no fade)
    return { ok: true };
  }
  // ---- “When its time comes: after the playing song” (Scheduler › soft: -1 however long the song is, or the minutes to
  // wait at most) ----
  // the song of the music that is playing — what such a schedule waits for. None (nothing plays, a wait between songs,
  // the music being faded out and stopped), scheduled songs, or a live stream (it never ends): it does not wait
  softSong() {
    const t = this.S.queue[this.S.current];
    return this.playing && t && !t.sched && !t.live && !this.schedRun && !(this.gapUntil > Date.now()) && !(this.fading && !this.fadeThen) ? t : null;
  }
  // → true: it waits (softCheck looks every half second; the song's end, Next or another song: softTake)
  softWait(item, label, tracks, endAt, title) {
    const t = this.softSong();
    if (!t) return false;
    const soft = +item.soft, now = Date.now();
    this.softList = this.softList.filter(h => !(h.item.id === item.id && h.label === label));
    this.softList.push({ item, label, tracks, endAt, title, since: now, until: soft > 0 ? now + soft * 60000 : 0, t });
    this.main.setLoop(false);          // (Loop one: the song ends this time — it plays again after the scheduled songs)
    this.toast(`Scheduled ${label}: “${title}” plays after this song`);
    this.log(`schedule: “${title}” ${label} — waits for “${t.name}” to end${soft > 0 ? ` (${soft} min at most)` : ''}`);
    this.schedRep({ kind: 'note', id: item.id, name: title, time: label, text: `waits for the playing song to end: “${t.name}”${soft > 0 ? ` — ${soft} minutes at most` : ''}` });
    this.softArm(); this.changed();
    return true;
  }
  softArm() {
    clearTimeout(this.softT); this.softT = null;
    if (this.softList.length) { this.softT = setTimeout(() => this.softCheck(), 500); this.softT.unref?.(); }
  }
  softCheck() {
    clearTimeout(this.softT); this.softT = null;
    if (!this.softList.length) return;
    const now = Date.now();
    // its end time came while it waited: it is not played
    for (const h of this.softList.filter(x => x.endAt && now >= x.endAt)) {
      this.softList = this.softList.filter(x => x !== h);
      this.toast(`Schedule “${h.title}”: its end time came before the song was over`);
      this.log(`schedule: “${h.title}” ${h.label} — its end time came while it waited`);
      this.schedRep({ kind: 'note', id: h.item.id, name: h.title, time: h.label, text: 'not played: its end time came while it waited for the song to end' });
    }
    if (!this.softList.length) { this.main.setLoop(this.wantLoop()); this.changed(); return; }
    const t = this.softSong(), over = this.softList.find(h => h.until && now >= h.until);
    if (t && over) this.schedRep({ kind: 'note', id: over.item.id, name: over.title, time: over.label, text: `has waited ${over.item.soft} minutes: it cuts in now` });
    // nothing to wait for any more, or long enough (or the music moved to another sound card meanwhile): as at its time
    if (!t || over || this.softList.some(h => !this.isMainCard(h.item.card))) { this.softStart(); return; }
    for (const h of this.softList) h.t = t;
    this.softArm();
  }
  // playIndex: another song is about to start by itself or by hand → true: the waiting schedules play instead, that song after them
  softTake(i, auto) {
    const h = this.softList[0], target = this.S.queue[i];
    if (this.schedRun || (!auto && target === h.t)) return false;        // (the same song started again by hand: they still wait for it)
    if (this.softList.some(x => !this.isMainCard(x.item.card))) return false;      // (see softCheck)
    this.softStart(target);
    return true;
  }
  // the wait is over: the waiting schedules start. nextE: the song that waited for is over — nextE plays after them;
  // none: they start as at their time (the music fades out, and comes back as the schedule says)
  softStart(nextE = null) {
    const list = this.softList;
    this.softList = []; clearTimeout(this.softT); this.softT = null;
    list.forEach((h, k) => Promise.resolve(this.schedStart(h.item, h.label, h.tracks, h.endAt, k === 0 && nextE ? { softNext: nextE } : { softOver: true })).catch(e => this.log(`schedule: ${e.message}`)));
  }
  // a schedule was turned off or deleted, or the Scheduler switched off (id: that schedule; none: all): a start of it that
  // still waits — for its time (it came early), for a YouTube live to begin, for the playing song to end — is called off
  schedForget(id = '') {
    let did = false;
    for (const k of Object.keys(this.schedPreT || {})) if (!id || k === id) { clearTimeout(this.schedPreT[k]); delete this.schedPreT[k]; did = true; }
    for (const k of Object.keys(this.schedWaits || {})) if (!id || k === id) { clearTimeout(this.schedWaits[k]); delete this.schedWaits[k]; if (this.schedWaitUntil) delete this.schedWaitUntil[k]; did = true; }
    for (const h of this.softList.filter(x => !id || x.item.id === id)) {
      this.softList = this.softList.filter(x => x !== h); did = true;
      this.schedRep({ kind: 'note', id: h.item.id, name: h.title, time: h.label, text: 'called off while it waited' });
    }
    if (!this.softList.length) { clearTimeout(this.softT); this.softT = null; this.main.setLoop(this.wantLoop()); }
    // (its songs are in the queue already, the music fading out for them: they leave it again, and the music plays on)
    const S = this.S, run = this.schedRun;
    if (run && run.begin && !run.begun && (run.tallies || []).every(x => !id || x.id === id)) {
      clearTimeout(run.preT); clearTimeout(this.schedEndTimer);
      for (const x of this.runSongs(run)) this.schedSongLeft(x, 'the schedule was turned off');
      this.schedRunEnded(run, 'called off before it started', 'the music plays on');
      const cur = S.queue[S.current];
      S.queue = S.queue.filter(t => !(t.sched && t.sched.run === run.id));
      S.current = cur ? S.queue.indexOf(cur) : -1;
      this.schedRun = null; this.cancelFade();
      this.queueChanged(); did = true;
    }
    if (did) { this.log(`schedule: ${id || 'all'} — a waiting start was called off`); this.changed(); }
    return did;
  }
  // the end times: each schedule's songs stop at its own (sched.end) — a schedule queued behind another keeps its songs
  // when the other's end time comes, and stops at its own. The timer waits for the next of them
  // (endAt given: every song of the run stops then)
  schedEndAt(run, endAt = 0) {
    clearTimeout(this.schedEndTimer);
    if (this.schedRun !== run) return;
    if (endAt) for (const t of this.runSongs(run)) t.sched.end = endAt;
    const ends = this.runSongs(run).map(t => t.sched.end).filter(Boolean);
    if (!ends.length) return;
    this.schedEndTimer = setTimeout(() => this.schedEndDue(run), Math.max(0, Math.min(...ends) - Date.now()));
    this.schedEndTimer.unref?.();
  }
  schedEndDue(run) {
    if (this.schedRun !== run) return;
    const S = this.S, songs = this.runSongs(run), out = songs.filter(t => t.sched.end && t.sched.end <= Date.now());
    if (!out.length) return this.schedEndAt(run);
    const endAt = out[0].sched.end, title = out[0].sched.name, at = new Date(endAt).toTimeString().slice(0, 5);
    const how = `stopped at its end time ${this.clockFmt(endAt)}`;
    this.log(`schedule: “${title}” — its end time (${at})`);
    this.toast(`Schedule “${title}” ended at ${at}`);
    if (out.length === songs.length && this.schedHeld(run)) { run.wasPlaying = false; this.fadeGiveWay(); }
    if (out.length === songs.length) return this.schedAdvance({ all: true, how, why: 'its end time came' });
    // another schedule's songs are still to come: only these leave
    const cur = S.queue[S.current], gone = new Set(out), left = songs.filter(t => !gone.has(t));
    for (const t of out) this.schedSongLeft(t, 'its end time came');
    const ofTally = (t, x) => t.sched.id === x.id && t.sched.time === x.time;
    const over = run.tallies.filter(x => out.some(t => ofTally(t, x)) && !left.some(t => ofTally(t, x)));
    for (const x of over) this.schedRep({ kind: 'end', id: x.id, name: x.name, time: x.time, how, then: 'the next scheduled songs', played: x.played, skipped: x.notPlayed, from: x.from, to: Date.now() });
    run.tallies = run.tallies.filter(x => !over.includes(x));
    S.queue = S.queue.filter(t => t === cur || !gone.has(t));
    S.current = cur ? S.queue.indexOf(cur) : -1;
    if (gone.has(cur)) this.playIndex(S.queue.indexOf(left[0]), { sched: true });
    else this.queueChanged();
    this.schedEndAt(run);
  }
  // the scheduled songs are really on: one plays (or is opening, reconnecting, about to be skipped after an error), or they
  // wait for their time (the music fading out before it). Not on: paused, faded out and stopped
  schedRunOn(run) {
    return !!(this.playing || (this.loading && this.wantPlay) || this.reconnecting || this.lastError || (!run.begun && run.startAt > Date.now()));
  }
  // …stopped by hand: paused, faded out, or fading out with the Fade button. The music they interrupted then does not start
  // by itself either — at the schedule's end time, or after a restart (Play: they go on, and the music comes back after them)
  // (not while a phone plays through the Pi: it paused them, and says itself what plays after it)
  schedHeld(run) { return !this.phone && (!this.schedRunOn(run) || (this.fading && !this.fadeThen)); }
  // “Stop at…” / the sleep timer while a schedule is on: scheduled songs still play — the one playing plays on, the ones the
  // music is fading out for start; only the music they interrupted does not come back after them. true: a schedule is on
  // (nothing else is to be stopped now)
  schedStopMusic() {
    const run = this.schedRun, cur = this.S.queue[this.S.current];
    if (!run) return false;
    run.wasPlaying = false;
    return !!((cur && cur.sched) || (this.fading && this.fadeThen));
  }
  // a scheduled live stream that stopped before its end time: it is still wanted — tried again (not "done")
  schedLiveOn(t) { const end = t && t.sched && t.sched.end; return !!(t && t.live && end && this.schedRun && Date.now() < end - 5000); }      // (its own schedule's end time)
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
  // the music's song ended while it faded out for the scheduled songs: it has finished — the next one plays after them (Loop
  // one: the same again, from its start). Told to stop after it, the music does not come back by itself
  schedSongOver(t) {
    const S = this.S, r = this.schedRun, n = t ? S.queue[this.nextIndex(true, true)] : null;
    if (S.loopMode === 'one') { r.position = 0; r.cut = null; } else if (r.after === 'resume') r.after = 'next';
    if (t && S.resume[t.path] !== undefined) delete S.resume[t.path];
    const f = t && t.ff && !(n && ((n.ff && n.ff.g === t.ff.g) || n === t.ff.entry)) ? t.ff.entry : null;      // (the last song of a folder's turn: the folder's own setting)
    if (S.stopEach || (t && t.stopAfter) || (f && f.stopAfter)) r.wasPlaying = false;
    if (S.sleep && S.sleep.mode === 'end') { r.wasPlaying = false; this.setSleep('0'); this.toast('Sleep timer: the music stops at the end of the song'); }
  }
  // were songs put between the scheduled ones and the song that the schedule goes back to? (“Play next” while they play, or
  // that song was moved down: the queue goes on right after the scheduled songs then, and that song follows in its place)
  schedBetween(run) {
    const S = this.S, back = run.interrupted, i = back ? S.queue.indexOf(back) : -1;
    if (i < 0 || S.shuffle || S.loopMode === 'one') return false;
    const p = S.queue.findIndex(t => t.sched && t.sched.run === run.id);
    return p >= 0 && p < i && S.queue.slice(p, i).some(t => (back.ff ? !!t.ff && t.ff.g === back.ff.g : this.atBehind(t)));
  }
  // a scheduled song finished (or Next): the next one, or what the schedule says
  // how / why: for the Schedule log (how the run ended, why its songs were left)
  schedAdvance({ all = false, how = '', why = '' } = {}) {
    const S = this.S, run = this.schedRun, cur = S.queue[S.current];
    const rest = run ? S.queue.filter(t => t.sched && t.sched.run === run.id && t !== cur) : [];
    let lost = false, moved = false;
    if (rest.length && !all) { this.playIndex(S.queue.indexOf(rest[0]), { sched: true }); return; }
    // (the log: the song playing, the songs that didn't get their turn, and how it ended)
    if (cur && cur.sched) this.schedSongLeft(cur, why || this.schedWhyNext || 'ended by hand');
    for (const x of rest) this.schedSongLeft(x, why || 'the schedule was ended');
    if (run) {
      // (what follows, as below: worked out on the queue without the scheduled songs)
      const left = S.queue.filter(t => !(t.sched && t.sched.run === run.id) && t !== cur);
      const back = run.interrupted && left.includes(run.interrupted) ? run.interrupted : null;
      // the next song: in a wait, the one that was waiting; else what follows the interrupted song — worked out as at
      // the end of any song (shuffle, loop, a folder's next song, silence until a set time); none: the end of the queue
      const after = (k) => {
        const q0 = S.queue, c0 = S.current; S.queue = left; S.current = k;
        try { const j = this.nextIndex(true, true); return j >= 0 ? left[j] : this.atWaited(); } catch { return null; } finally { S.queue = q0; S.current = c0; }
      };
      // (it waited for a set time, and that song was moved meanwhile: it keeps its time, and the queue goes on)
      if (run.waited && back && back.playAt > Date.now() + 1500) { const q0 = S.queue; S.queue = left; try { moved = !this.atTurn(left.indexOf(back)); } finally { S.queue = q0; } }
      if (back && !moved && this.schedBetween(run)) { moved = true; if (!run.waited && !back.playAt && run.position > 1) back.goFrom = run.position; }      // (…it goes on from where it was at its turn)
      lost = !!run.interrupted && (!back || moved);
      // (where the scheduled songs stand now: run.at is where they went in — entries above may be gone since)
      const p = S.queue.findIndex(t => t.sched && t.sched.run === run.id), at = p < 0 ? Math.min(run.at, left.length) : p;
      if (run.waited && back && !moved) run.nextE = back;
      else if (lost) run.nextE = after(at - 1);                    // (the interrupted song was removed meanwhile: what follows that place)
      else if (back) run.nextE = after(left.indexOf(back));
      else if (run.wasPlaying) run.nextE = after(at - 1);
      else { const q = left.slice(Math.max(0, Math.min(at, left.length - 1))); run.nextE = q.find(t => !t.playAt) || left.find(t => !t.playAt) || null; }      // (nothing was playing: that song only stands ready for Play)
      const nx = run.nextE;
      const still = run.wasPlaying ? '' : ' (not started: the music wasn’t playing)';
      this.schedRunEnded(run, how || (all ? 'ended by hand' : 'finished'),
        run.after === 'resume' && back && !moved ? `back to “${back.name}”${still}` : (run.after === 'next' || (run.after === 'resume' && lost)) && nx ? `the next song “${nx.name}”${still}` : back && !moved ? `stopped at “${back.name}”` : 'stopped');
    }
    // the run is over: its songs leave the queue
    S.queue = S.queue.filter(t => !(t.sched && run && t.sched.run === run.id));
    if (cur && cur.sched && S.queue.includes(cur)) S.queue.splice(S.queue.indexOf(cur), 1);
    this.schedRun = null;
    S.current = -1; S.shuffleHistory = [];
    this.schedInternal = true;
    try {
      // (the player's own volume again; a scheduled song that was still opening is not "opening" any more)
      this.main.stop(); this.volumeFor(null); this.cancelPending(); this.loading = false; this.needsLoad = null;
      const back = run && !moved && run.interrupted && S.queue.includes(run.interrupted) ? S.queue.indexOf(run.interrupted) : -1;
      const nextAt = run && run.nextE ? S.queue.indexOf(run.nextE) : -1;
      const after = run ? run.after : 'stop', goesBack = after === 'resume' && back >= 0;
      // (the interrupted song was removed, or the entry it waited for was moved: the queue goes on after them)
      const goesOn = nextAt >= 0 && (after === 'next' || (after === 'resume' && lost));
      this.log(`schedule: done — ${after}`);
      // (set times that came while the scheduled songs played: those start now, one after another — not a moment of another
      // song first. What would play now follows them; the interrupted song goes on from where it was)
      const target = run && run.wasPlaying ? S.queue[goesBack ? back : goesOn ? nextAt : -1] : null;
      let fired = false;
      if (run && !this.quiet && this.clockRight() && S.queue.some(t => t.playAt && !t.ff && t.playAt <= Date.now())) {
        if (target) { if (goesBack && !target.playAt && run.position > 1) target.goFrom = run.position; }
        else if (back >= 0) { S.current = back; this.needsLoad = { startAt: run.position }; }
        fired = this.atCheck(target);
        if (!fired && target) delete target.goFrom;
      }
      if (fired) { /* what is due plays */ }
      else if (goesBack) {
        if (run.wasPlaying) {
          this.playIndex(back, { startAt: run.position, sched: true });
          // (“play only part”: its part counts on from where it began — not anew from here)
          if (run.cut && S.queue[S.current] === run.interrupted) { this.cutFor = run.interrupted; this.cutBase = run.cut.base; this.cutSkip = run.cut.skip; }
        } else { S.current = back; this.needsLoad = { startAt: run.position }; }
      } else if (goesOn) {
        if (run.wasPlaying) this.playIndex(nextAt, { sched: true });
        else this.standBy(run.nextE);
      } else {
        if (back >= 0) { S.current = back; this.needsLoad = { startAt: run.position }; if (run.waited) this.readyT = run.interrupted; }
        else if (moved && nextAt >= 0) this.standBy(run.nextE);      // (Play goes on with it)
        this.stopped = true;
      }
      // the default folder: the queue had ended (nothing follows) — or the folder was about to play when the schedule
      // came: it plays on now. Not when the schedule says “stop” after it
      if (run && after === 'stop') { this.fillStop(); if (this.quiet) this.leaving = this.leftFill = false; }
      else if (run && !fired && (this.fillReady() || this.gapMus.trail()) && (this.fillWait || (run.wasPlaying && !goesBack && !goesOn))) {
        const no = this.fillNo;
        setImmediate(() => { if (no === this.fillNo && !this.schedRun) this.fillStart(); });
      }
    } finally { this.schedInternal = false; }
    this.queueChanged();
  }
  // Stop during scheduled songs: they leave the queue; the interrupted song is the current one again (stopped)
  // (why / how: for the Schedule log — also used when scheduled songs that were stopped make way for another schedule)
  cancelRun(why = 'Stop', how = 'stopped (Stop)') {
    const S = this.S, run = this.schedRun;
    if (!run) return;
    for (const x of this.runSongs(run)) this.schedSongLeft(x, why);
    this.schedRunEnded(run, how, 'stopped');
    const p = this.schedBetween(run) ? S.queue.findIndex(t => t.sched && t.sched.run === run.id) : -1;
    S.queue = S.queue.filter(t => !(t.sched && t.sched.run === run.id));
    this.schedRun = null;
    let back = run.interrupted ? S.queue.indexOf(run.interrupted) : -1, pos = run.position, ready = run.waited;
    // (songs were put before the one it goes back to: they come first)
    if (p >= 0) {
      S.current = p - 1; let j = this.nextIndex(true, true); if (j < 0) j = S.queue.indexOf(this.atWaited());
      if (j >= 0 && j < back) { if (!run.waited && pos > 1) run.interrupted.goFrom = pos; back = j; pos = 0; ready = true; }
    }
    S.current = back; this.needsLoad = back >= 0 ? { startAt: pos } : null;
    if (back >= 0 && ready) this.readyT = S.queue[back];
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
  async schedAlongside(item, tracks, label, title, endAt = 0, fin = false) {
    const card = item.card;
    const dev = this.devList.find(d => d.id === card) || this.devList.find(d => cardOfId(d.id) === cardOfId(card));
    if (!dev) { this.toast(`Schedule “${title}”: its sound card is not connected`, true); this.log(`schedule: “${title}” ${label} — card ${card} not connected`); return { ok: false, error: 'Its sound card is not connected' }; }
    // (the Schedule log: each song knows its schedule, each schedule has its tally)
    const tally = { id: item.id, name: title, time: label, played: 0, notPlayed: 0, from: Date.now() };
    // (end: its own end time — alongEndArm · finish: its time is the time its songs end)
    tracks = tracks.map(t => ({ ...t, asched: { id: item.id, name: title, time: label, tally, ...(endAt ? { end: endAt } : {}), ...(fin ? { finish: true } : {}) } }));
    if (this.schedAlong) {      // already playing there: these follow (and stop at their own end time)
      this.schedAlong.list.push(...tracks); this.schedAlong.tallies.push(tally); this.alongEndArm(this.schedAlong); this.changed();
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
    // (finish: its time is the time its songs end — “Ends at”)
    const a = this.schedAlong = { name: title, time: label, cardLabel: dev.label, devId: dev.id, list: tracks.slice(), i: -1, tallies: [tally], ...(fin ? { finish: true } : {}) };
    this.log(`schedule: “${title}” ${label} — ${tracks.length} song(s) on ${dev.label}, alongside the music`);
    this.toast(`Scheduled ${fin ? 'to end at ' : ''}${label}: “${title}” on ${dev.label}${endAt ? ` until ${new Date(endAt).toTimeString().slice(0, 5)}` : ''}`);
    this.alongEndArm(a);      // the end time: it stops there too
    this.alongNext();
    return { ok: true };
  }
  // each schedule's songs on the other card stop at its own end time (asched.end): one that follows another there keeps
  // its songs when the other's end time comes, and stops at its own. The timer waits for the next of them
  alongEndArm(a) {
    clearTimeout(this.alongEndTimer);
    if (this.schedAlong !== a) return;
    const ends = a.list.slice(Math.max(0, a.i)).map(t => t.asched.end).filter(Boolean);
    if (!ends.length) return;
    this.alongEndTimer = setTimeout(() => this.alongEndDue(a), Math.max(0, Math.min(...ends) - Date.now()));
    this.alongEndTimer.unref?.();
  }
  alongEndDue(a) {
    if (this.schedAlong !== a) return;
    const from = Math.max(0, a.i), rest = a.list.slice(from), over = (t) => !!t.asched.end && t.asched.end <= Date.now();
    const out = rest.filter(over), stay = rest.filter(t => !over(t));
    if (!out.length) return this.alongEndArm(a);
    const how = `stopped at its end time ${this.clockFmt(out[0].asched.end)}`;
    this.log(`schedule: “${out[0].asched.name}” on ${a.cardLabel} — its end time`);
    if (!stay.length) {
      this.alongEnded(a, how, 'its end time came');
      this.schedAlong = null; this.schedEngine && this.schedEngine.stop(); this.changed();
      return;
    }
    // another schedule's songs follow: only these leave
    const playing = a.list[a.i];
    for (const t of out) this.alongSongLeft(t, 'its end time came');
    const done = a.tallies.filter(x => out.some(t => t.asched.tally === x) && !stay.some(t => t.asched.tally === x));
    for (const x of done) this.schedRep({ kind: 'end', id: x.id, name: x.name, time: x.time, how: `${how} (on ${a.cardLabel})`, then: '', played: x.played, skipped: x.notPlayed, from: x.from, to: Date.now() });
    a.tallies = a.tallies.filter(x => !done.includes(x));
    a.list = [...a.list.slice(0, from), ...stay];
    if (playing && over(playing)) { a.i--; this.alongNext('its end time came'); } else this.changed();
    this.alongEndArm(a);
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
  // whose song plays on the other card now: { name, time, finish? } (before its first song: the schedule that started there)
  alongNow() {
    const a = this.schedAlong, m = (a.list[a.i] && a.list[a.i].asched) || a;
    return { name: m.name, time: m.time, ...(m.finish ? { finish: true } : {}) };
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
    // (…and the ones waiting for the playing song to end)
    for (const h of this.softList) { this.schedRep({ kind: 'note', id: h.item.id, name: h.title, time: h.label, text: 'called off while it waited (Scheduler › Stop)' }); did = true; }
    this.softList = []; clearTimeout(this.softT); this.softT = null; this.main.setLoop(this.wantLoop());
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
    const S = this.S;
    // (in a wait between songs the music is on its way: the song that waits — ready — plays when the phone is done)
    const waiting = this.gapUntil > Date.now(), ready = waiting && !this.gapWall;
    const open = waiting ? null : this.opening();                    // (…so does the song, or the folder, that is just being opened)
    const wasPlaying = !!(this.playing || (this.loading && this.wantPlay) || this.reconnecting || ready || open);
    // (wall: it was silent until this entry's set time — so it is again when the phone is done before that · held: the music
    // in that silence was paused by hand)
    // (base: what waited, and what stood before it — the queue may be changed until the phone is done, see gapNow)
    const base = waiting ? (this.gapWall ? this.gapMake(this.gapWall) : this.gapNow()) : open ? this.gapMake(open) : null;
    if (this.fading && this.fadeThen && this.fadeThen.back) this.fadeThen.back();      // (a set time came just now: it is not lost)
    this.phone = { mac, name, wasPlaying, base, position: this.pos, at: Date.now(), after: PHONE_AFTER.includes(after) ? after : 'resume', ready, wall: waiting ? this.gapWall : null, held: !!(this.gapMus.who && this.gapMus.held) };
    this.log(`bluetooth: “${name}” plays through the Pi — the player ${wasPlaying ? 'pauses' : 'waits'}`);
    // (the fade can be ended by something else — a folder's song that was being chosen starts, a button: the phone gets the sound all the same)
    if (this.playing) await new Promise((r) => { const t = setTimeout(r, 1500); this.fadeOut(1, () => { clearTimeout(t); r(); }); });
    if (!this.phone || this.phone.mac !== mac) return;
    if (open && base === this.phone.base && S.queue.includes(open)) S.current = S.queue.indexOf(open);
    const cur = S.queue[S.current];
    const position = cur && !cur.live && cur !== open ? (this.main.state.loaded ? this.main.state.position || 0 : this.pos) : 0;
    this.phone.position = position;
    this.cancelPending(); this.loading = false; this.cancelFade(); this.clearGap();
    this.rememberPosition();
    this.stopped = true;
    this.main.stop(); this.volumeFor(null);               // the sound card is free for the phone
    this.needsLoad = cur ? { startAt: position } : null;
    await this.gapMus.letGo('a phone plays through the Pi');
    await this.letGoSound('out');                         // (and the TV screen's videos let go of it too)
    this.toast(`Bluetooth: “${name}” is playing through the Pi — the player is paused`);
    this.changed(); this.saveSoon();
  }
  // the sound cards the player holds now — the TV screen's videos keep off them (a card plays one sound at a time):
  // the music (also paused, between songs, or a phone playing through the Pi) and pre-listen
  outCard() { return this.sinkNow.out || this.findDevice(this.S.outputDeviceId, this.S.outputDeviceName) || 'default'; }
  cardsInUse() {
    const S = this.S, out = [];
    const outId = this.sinkNow.out || this.findDevice(S.outputDeviceId, S.outputDeviceName) || 'default';
    if (this.main.state.loaded || this.loading || this.gapUntil || this.reconnecting || this.phone || this.gapMus.sounds()) out.push({ id: outId, what: this.phone ? 'phone' : 'music' });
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
    const x = p.base && p.after !== 'stop' && (p.wall || p.wasPlaying) ? this.gapNext(p.base) : null;      // (it came in a silence: what stands next now)
    if (x && x.e) {
      this.toast(`${said}${x.wait ? '' : ' — the music goes on'}`);
      if (x.wait) { this.gapMus.holdNext = p.held; this.atWaitFor(x.e); } else { this.standBy(x.e); this.gapOpen(x.e); }
    }
    else if (p.wall && p.wall.playAt && p.after !== 'stop' && S.queue[S.current] === p.wall) { this.toast(said); this.gapMus.holdNext = p.held; this.atWaitFor(p.wall); }
    else if (p.after === 'stop' || S.current < 0) {
      this.toast(`${said}${p.after === 'stop' && S.current >= 0 ? ' — the player stays stopped' : ''}`);
    } else if (p.after === 'next' && !p.ready) {
      const j = this.nextIndex(true), w = j < 0 && p.wasPlaying ? this.atWaited() : null;
      if (w) { this.toast(said); this.atWaitFor(w); }
      else if (j < 0 && p.wasPlaying && (this.fillReady() || this.gapMus.trail())) { this.toast(said); this.queueFinished(); }      // (the default folder plays on)
      else if (j < 0) { this.toast(`${said} — that was the last song in the queue`); this.needsLoad = { startAt: 0 }; }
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
    // (music fills the silence: its song is what plays — gapMus; the entry that waits stays the current one of the queue)
    const S = this.S, gm = this.gapMus.on() ? this.gapMus : null, t0 = S.queue[S.current], t = gm ? gm.t : t0, st = this.main.state;
    const j = S.current >= 0 && !S.shuffle ? S.current + (gm ? 0 : 1) : -1;
    const cue = this.cueTrack;
    return {
      title: t ? (t.name || (t.yt ? 'YouTube video' : '')) : '', folder: t ? plainSub(t) : '', ext: t ? t.ext || '' : '', path: t ? t.path : '',
      live: !!(t && t.live),                       // a YouTube live stream: no length, no seeking
      // a scheduled song is playing (finish: its time is the time its songs END — Scheduler › “Ends at”)
      sched: t && t.sched ? { name: t.sched.name || '', time: t.sched.time || '', ...(t.sched.finish ? { finish: true } : {}) } : null,
      // (name / time / finish: of the schedule whose song plays there now)
      schedAlong: this.schedAlong ? { ...this.alongNow(), card: this.schedAlong.cardLabel,
        title: (this.schedAlong.list[this.schedAlong.i] || {}).name || '', playing: !!(this.schedEngine && this.schedEngine.state.loaded) } : null,
      schv: this.ver.sched,
      // a phone plays through the Pi (Bluetooth); after: what happens when it is done; resume: the music was playing
      phone: this.phone ? { name: this.phone.name, since: this.phone.at, resume: !!this.phone.wasPlaying, after: this.phone.after } : null,
      // schedules waiting for the playing song to end: until (ms) — when they cut in at the latest, 0: however long it is
      softWait: this.softList.map(h => ({ id: h.item.id, name: h.title, time: h.label, since: h.since, until: h.until, song: (h.t && h.t.name) || '' })),
      // Settings › the default folder (playing: one of its songs is on · waiting: it can't be played now — tried again every 20 s)
      fill: { on: !!S.fill.on, folder: S.fill.folder, name: this.fillName(), order: S.fill.order, gaps: this.gapMus.gaps(), soft: S.fill.soft, playing: !!(t && t.fill), waiting: !!(this.fillWait && this.fillSaid) },
      soon: this.schedSoon,                        // coming up within the hour: [{ id, name, time, mins, songs, count, main, card, after }]
      // music in the silence: { name, path, folder, held (paused by hand), until (ms), who (the entry it plays before, or
      // after — wait), busy (a song is being chosen) } | null
      gapMus: this.gapMus.json(),
      playing: gm ? !gm.held : this.playing || (this.loading && this.wantPlay) || this.reconnecting, loading: this.loading || this.reconnecting, reconnecting: this.reconnecting,
      position: gm ? gm.pos : this.pos, duration: gm ? gm.dur : st.duration || (t ? this.dur(t) : 0),
      // (scheduled songs play on the player's card: `volume` is theirs — volSched — and volOwn the player's own, back after them)
      volume: this.volNow(), ...(this.schedVol !== null ? { volSched: true, volOwn: S.volume } : {}), muted: S.muted, loop: S.loopMode, shuffle: S.shuffle, stopEach: S.stopEach,
      removePlayed: !!S.removePlayed, clearEnd: !!S.clearEnd, speed: S.speed, leveling: !!S.leveling, transition: S.transition, fadeLen: S.fadeLen,
      timeMode: S.timeMode, resumeLong: S.resumeLong,
      sleep: this.sleepLeft(), gap: this.gapUntil ? Math.max(1, Math.ceil((this.gapUntil - Date.now()) / 1000)) : 0,
      fav: this.isFav(t),
      queue: S.queue.length, index: S.current, currentId: t0 ? this.entryId(t0) : 0, next: j >= 0 && S.queue[j] ? (S.queue[j].name || 'YouTube video') : '',
      out: this.deviceLabel(this.sinkNow.out || this.findDevice(S.outputDeviceId, S.outputDeviceName) || 'default') || S.outputDeviceName || 'System default', outMissing: this.devMissing.out,
      cueOn: S.cueOn,                              // pre-listen turned on (Settings › Sound output)
      cueCard: S.cueDeviceName || this.deviceLabel(S.cueDeviceId || 'default') || 'System default', cueMissing: this.devMissing.cue,
      cue: cue ? { name: cue.name || 'YouTube video', path: cue.path, playing: this.cue.state.loaded && !this.cue.state.paused, position: this.cue.state.loaded ? this.cue.state.position : (this.cueAt || 0),
        duration: this.cue.state.duration || this.dur(cue), volume: S.cueVolume, speed: S.cueSpeed } : null,
      ytBusy: this.youtube ? this.youtube.busy() : 0,
      canUndo: this.canUndo(),
      qv: this.ver.queue, lv: this.library.version, pv: this.ver.playlists, dv: this.ver.devices, cv: this.ver.settings, fv: this.ver.favs,
      version: this.version, hostname: this.hostname, name: this.playerName(),
      run: this.runId,             // the same until the player is started again (the pages read their lists anew then)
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
