// Answers to POST /api/q/<name> — the desktop app's remoteHandlers, plus everything the Settings window,
// the Playlists / YouTube windows and the Pi's own settings need. See API.md.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { clamp, coll, folderName, isInside, safeName, YT_WATCH } = require('./util');
const { parseM3U, m3uText } = require('./playlists');
const { TRANSITIONS, SPEEDS, QUALITIES } = require('./player');
const SETORDER = require('../settings-order');
const playReport = require('./play-report');

function makeHandlers(ctx) {
  const { player: P, library: L, playlists: PL, youtube: Y, storage: ST, system: SYS, cfg } = ctx;
  const gone = () => ({ ok: false, error: 'That song is no longer in the queue' });
  const fresh = () => { P.lastToast = ''; };
  // the answer's message; a message only given here is also shown on every open page
  const said = (fallback) => { if (!P.lastToast && fallback) P.toast(fallback); return P.said(fallback); };
  // (a live stream from a YouTube live channel: kept as the channel's live page — the broadcast's own link stops
  // working when it ends)
  // (a song's own timing — play only part, wait after and the music in it, stop after, a folder's time — goes along: a playlist keeps it)
  const plItems = (list) => list.map(t => {
    const base = t.yt && t.live && t.ch ? { path: t.ch, name: P.channelName(t.ch) }
      : t.yt || (t.live && t.ext === 'LIVE') || t.kind === 'folder' ? { path: t.path, name: t.name } : null;
    const tm = P.plTiming(t);
    return tm ? { ...(base || { path: t.path }), ...tm } : base || t.path;
  });
  // the queue as a playlist: scheduled songs and the default folder's song only visit the queue, and a folder's songs
  // come from the folder entry
  const plQueue = () => P.S.queue.filter(t => !t.sched && !t.ff && !t.fill);
  const entries = (ids) => [...new Set((Array.isArray(ids) ? ids : []).map(id => P.S.queue[P.entryIndex(id)]).filter(Boolean))];      // (each once: moved twice, an entry would stand in the queue twice)
  // folders a page may look into, save into or upload into
  const allowed = (p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
    const roots = ST.allowedRoots(L.folders.map(f => f.path));
    return roots.some(r => isInside(p, r));
  };

  let plOffSaid = 0;          // when "the playlist folder is not connected" was last said

  // the player restarts by itself (Restart player, a backup put back): as when the service is stopped (audio-mount.js
  // stop()), the Recorder and Recorders 1–3 save what they record, and the now-playing text file gets its "nothing plays"
  // words — an OBS text source must not go on showing the last song. All at the same time and for 8 seconds at most, so
  // that slow endings do not add up; the app does the same before a restart (server/app.js) — closing twice is harmless
  const closeAll = async () => {
    const part = (f) => Promise.resolve().then(f).catch(() => {});
    await require('./util').withTimeout(Promise.all([part(() => ctx.recorder && ctx.recorder.close()), part(() => ctx.rack && ctx.rack.close()),
      part(() => ctx.nowText && ctx.nowText.close())]), 8000, null);
    await P.close();
    // (the logs' last lines — the song that was playing, what the recorders saved — reach their files before the exit)
    if (ctx.logs) await Promise.all([ctx.logs.play, ctx.logs.sched].map(l => (l && l.done ? l.done() : null)));
  };
  // a backup put back: its settings become the settings file, and the player restarts with them
  async function restoreAndRestart(data, host) {
    const r = await ctx.backup.restore(data, { host });
    if (!r.ok) return r;
    // (all: the backup held every setting; an older version's holds the audio player's only — the video player's stay)
    const what = `Backup restored${r.all ? '' : ' (the audio player’s settings — this backup was made by an older version, the video player’s settings stay as they are)'}`
      + (r.modeKept ? ' (“What this Pi does” is locked with a PIN: it stays as it is)' : '');
    P.toast(`${what} — the player restarts with it in a moment`);
    SYS.restartPlayer(async () => { await closeAll(); cfg.replaceAndFreeze(r.next, r.main); });
    return { ok: true, key: r.key, songs: r.songs, all: r.all, modeKept: r.modeKept, msg: `${what} — the player restarts with it; this page reconnects by itself` };
  }

  // TV screen choices from a simple command: the message goes to every open page
  const tvSay = (what) => { if (ctx.tv) ctx.tv.show(what).then((r) => P.toast(r.ok ? r.msg : r.error, !r.ok)).catch(() => {}); };
  function runCommand(cmd, arg) {
    const f = {
      toggle: () => P.togglePlay(), playpause: () => P.togglePlay(), play: () => P.play(), pause: () => P.pause(),
      next: () => P.next(false), prev: () => P.prev(), stop: () => P.stop(), fade: () => P.fadeButton(),      // (fadeButton: during a part's own fade it stops there — timing.js)
      volUp: () => P.changeVolume(5), volDown: () => P.changeVolume(-5), volup: () => P.changeVolume(5), voldown: () => P.changeVolume(-5),
      mute: () => P.setMuted(!P.S.muted), shuffle: () => P.setShuffle(!P.S.shuffle), loop: () => P.cycleLoop(), stopeach: () => P.setStopEach(!P.S.stopEach, true),
      volume: () => { if (isFinite(arg)) P.setVolume(arg); },
      seek: () => { if (isFinite(arg)) P.seek(+arg); },
      jump: () => { if (isFinite(arg)) P.jump(+arg); },
      // TV screen (Stream Deck / Companion): the picture of the day · the default picture · black · black ⇄ picture
      tvauto: () => tvSay('auto'), tvdefault: () => tvSay('default'), tvblank: () => tvSay('blank'), tvtoggle: () => tvSay('blanktoggle'), tvstart: () => tvSay('start'),
      tvmute: () => tvSay('mute'),          // the sound of the TV's videos / YouTube / slideshow music on ⇄ muted
      tvnext: () => tvSay('next'),          // the slideshow: the next picture now
      // Bluetooth: back to the player (the phone playing through the Pi is disconnected)
      btback: () => { if (ctx.bt) ctx.bt.back().then((r) => P.toast(r.ok ? r.msg : r.error, !r.ok)).catch(() => {}); },
      // the announcement button (when it is turned on in Settings): the music lowered ⇄ back
      announce: () => { if (P.ann.on) P.announce(!P.annActive); else P.toast('The announcement button is turned off (Settings)', true); },
    }[cmd];
    if (!f) return false;
    f(); P.changed(); return true;
  }

  const H = {
    // ---------------- playback ----------------
    cmd: ({ name, arg }) => (runCommand(String(name), arg === undefined ? undefined : +arg) ? { ok: true } : { ok: false, error: 'unknown command' }),
    set: ({ what, value }) => {
      fresh();
      const S = P.S;
      switch (what) {
        case 'loop': P.setLoop(value); break;
        case 'shuffle': P.setShuffle(!!value); break;
        case 'stopEach': P.setStopEach(!!value, true); break;
        case 'removePlayed': P.setRemovePlayed(!!value, true); break;
        case 'clearEnd': P.setClearEnd(!!value, true); break;
        case 'speed': if (!SPEEDS.includes(+value)) return { ok: false, error: 'unknown speed' }; P.setSpeed(value); break;
        case 'leveling': P.setLeveling(!!value, true); break;
        case 'transition': if (!TRANSITIONS.some(t => t[0] === value)) return { ok: false, error: 'unknown setting' }; P.setTransition(value, true); break;
        case 'fadeLen': if (!P.setFadeLen(value)) return { ok: false, error: 'unknown setting' }; break;
        case 'sleep': P.setSleep(String(value)); if (String(value) === '0') P.toast('Sleep timer: off'); break;
        case 'muted': P.setMuted(!!value); break;
        case 'volume': P.setVolume(value); break;
        case 'timeMode': if (!['left', 'both', 'total'].includes(value)) return { ok: false, error: 'unknown setting' }; S.timeMode = value; P.settingsChanged(); break;
        case 'resumeLong': S.resumeLong = !!value; P.settingsChanged(); P.toast(value ? 'Long tracks remember where you stopped' : 'Long tracks start from the beginning'); break;
        case 'resumeOnBoot': S.resumeOnBoot = !!value; P.settingsChanged(); P.toast(value ? 'After power-on, the player goes on playing where it was' : 'After power-on, the player waits for Play'); break;
        case 'ytQuality': if (!QUALITIES.includes(String(value))) return { ok: false, error: 'unknown setting' }; S.ytQuality = String(value); P.settingsChanged(); break;
        case 'ytAddLib': S.ytAddLib = !!value; P.settingsChanged(); break;
        case 'ytMode': if (!['stream', 'download', 'save'].includes(value)) return { ok: false, error: 'unknown setting' }; S.ytMode = value; P.settingsChanged(); break;
        case 'ytWhere': S.ytWhere = value === 'next' ? 'next' : 'end'; P.settingsChanged(); break;
        case 'cueOn':       // pre-listen on / off (off: its sound engine stops; pages, the phone and Companion hide it)
          P.setCueOn(!!value).catch(() => {});
          P.toast(value ? 'Pre-listen on' : 'Pre-listen off — its buttons are hidden and its sound card is free');
          break;
        case 'cueVolume': P.setCueVolume(value); break;
        case 'cueSpeed': P.setCueSpeed(value); break;
        // skip the silence at the start and the end of songs (files in folders only; each measured once)
        case 'trimSilence': P.setTrimSilence(!!value); break;
        // warn when a schedule saved overlaps another on the same sound card (scheduleSave then asks: confirm)
        case 'schedOverlapWarn':
          cfg.set({ schedOverlapWarn: !!value }); cfg.saveSoon(); P.settingsChanged();
          P.toast(value ? 'Schedules: a warning when one overlaps another' : 'Schedules: no overlap warning');
          break;
        default: return { ok: false, error: 'unknown setting' };
      }
      return said();
    },
    options: () => ({ ok: true, ...P.options() }),
    settings: () => {
      const S = P.S, key = ctx.getKey();
      return { ok: true, loop: S.loopMode, shuffle: S.shuffle, stopEach: S.stopEach, removePlayed: S.removePlayed, clearEnd: S.clearEnd, speed: S.speed,
        leveling: S.leveling, transition: S.transition, fadeLen: S.fadeLen, timeMode: S.timeMode, resumeLong: S.resumeLong, resumeOnBoot: S.resumeOnBoot,
        longCut: { ...S.longCut }, clock12: !!S.clock12, fadeNow: P.fadeNow(), fadeLens: P.timingState().fadeLens,
        trimSilence: !!P.trimOn, schedOverlapWarn: !!cfg.get('schedOverlapWarn', false), announce: { ...P.ann }, annLevels: [10, 20, 30, 40, 50],
        volume: S.volume, muted: S.muted, cueOn: S.cueOn, cueVolume: S.cueVolume, cueSpeed: S.cueSpeed, ytQuality: S.ytQuality, ytAddLib: S.ytAddLib, ytMode: S.ytMode, ytWhere: S.ytWhere,
        ytFolder: path.resolve(Y.saveFolder()), playlistFolder: cfg.get('playlistFolder') || null, musicFolder: ST.musicDir,
        ytNasMode: ['copy', 'move'].includes(cfg.get('ytNasMode')) ? cfg.get('ytNasMode') : 'off', ytNasFolder: cfg.get('ytNasFolder') || '', ytNasWaiting: Y.nasWaiting(),
        nasShares: ST.nas().map(n => ({ name: n.name, path: n.path })),
        remote: { key, port: ctx.port, urls: SYS.urls(key) }, version: P.version, hostname: P.hostname, name: P.playerName() };
    },

    // ---------------- queue ----------------
    queue: () => P.queueList(),
    // { id }: play that entry now · { ids, time }: it plays at a set time ('HH:MM'; '' cancels) — songs and folders (also as setAt)
    playAt: (b = {}) => {
      if (b.ids !== undefined || b.time !== undefined) return H.setAt(b);
      const i = P.entryIndex(b.id); if (i < 0) return gone(); P.playIndex(i); return { ok: true };
    },
    setAt: ({ ids, time } = {}) => {
      const list = entries(ids);
      if (!list.length) return gone();
      fresh();
      const r = P.setPlayAt(list, time === undefined || time === null ? '' : String(time));
      if (r.ok) P.toast(r.msg);
      return r;
    },
    // “End at a specific time…” (one song): time 'HH:MM' ('' cancels) · preview: only when it would start — nothing is saved
    setEndAt: async ({ id, time, preview } = {}) => {
      const t = entries([id])[0];
      if (!t) return gone();
      if (!preview) fresh();
      const r = await P.setEndAt(t, time === undefined || time === null ? '' : String(time), !!preview);
      if (r.ok && r.msg && !preview) P.toast(r.msg);
      return r;
    },
    // the entries' own timing (the dialogs Play only part… / Wait after this song…): cut (seconds ≥ 5 · -1 the whole song ·
    // 0 clears), stop (bool), the wait — one kind: wait (seconds · 0 clears every kind), waitUntil ('HH:MM' · '' clears),
    // waitNext (true: until the next song's set time · false clears); what is left out stays as it is
    timing: ({ ids, cut, wait, stop, waitUntil, waitNext } = {}) => {
      const list = entries(ids);
      if (!list.length) return gone();
      fresh();
      const r = P.setTiming(list, { cut, wait, stop, waitUntil, waitNext });
      if (r.ok) P.toast(r.msg);
      return r;
    },
    // a folder entry plays for a time (forSecs) or until a time of day (until 'HH:MM'); clear: its usual songs again
    playFor: ({ ids, forSecs, until, clear } = {}) => {
      const list = entries(ids);
      if (!list.length) return gone();
      fresh();
      const r = P.setPlayFor(list, { forSecs, until, clear: !!clear });
      if (r.ok) P.toast(r.msg);
      return r;
    },
    // "Play now" in a wait (the same as the Play button during it)
    waitNow: () => (P.waitNow() ? { ok: true } : { ok: false, error: 'Nothing is waiting' }),
    // “Fill with the songs below it”: no silence before an entry with a set time — they play until its time, then it cuts in
    // (on: false — it keeps its place again: they play after it)
    atFill: ({ id, on } = {}) => { const i = P.entryIndex(id); return i < 0 ? gone() : P.atFill(P.S.queue[i], on === undefined || on === null || !!on); },
    // music in a silence (gap-fill.js): of the entry id — kind 'wall': the silence before its set time, 'wait': the wait after
    // it — or every silence of the queue (all). with: '' silent | '*' the default folder | a folder the player may read
    gapFill: ({ id, kind, all, with: c } = {}) => {
      c = c === undefined || c === null ? '' : String(c);
      if (c && c !== '*' && !allowed(c)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      fresh();
      let r;
      if (all) r = P.gapMus.setAll(c);
      else {
        const t = P.S.queue[P.entryIndex(id)]; if (!t) return gone();
        const wait = kind === 'wait';
        if (wait ? !P.hasWait(t) : !t.playAt || t.ff) return { ok: false, error: wait ? 'There is no wait after it' : 'It has no set time' };
        r = P.gapMus.set([[t, wait ? 'wait' : 'wall']], c);
      }
      if (r.ok) P.toast(r.msg);
      return r;
    },
    // a folder (inside the library or another place the pages may use) as ONE folder entry in the queue (as: 'folder', its songs
    // are picked each time it plays) or all its songs at once (as: 'songs')
    queueFolder: async ({ path: p, at, as, onRow } = {}) => {
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      let st = null; try { st = await fsp.stat(p); } catch {}
      if (!st || !st.isDirectory()) return { ok: false, error: 'That folder was not found' };
      fresh();
      if (as === 'songs') {
        const f = L.folders.find(x => x.path === p || isInside(p, x.path));
        if (!f) return { ok: false, error: 'That folder is not in the library' };
        const key = path.relative(f.path, p).split(path.sep).join('/');
        const paths = L.folderSongs(f, key, true).map(t => t.path);
        if (!paths.length) return { ok: false, error: 'No songs in that folder' };
        return H.add({ paths, how: 'end', at, onRow });
      }
      const r = P.addFolderEntry(p, at === undefined || at === null ? undefined : +at, !!onRow);
      return r.ok ? said(r.msg) : r;
    },
    // the Timeline: what plays when, for the next hours (rows: kind song | folder | wait | sched | at | skip | stop | back | end …)
    timeline: ({ hours } = {}) => require('./timeline').timelineJson(P, P.buildTimeline({ hours: clamp(+hours || 6, 1, 24) })),
    // Settings › Playback › Long songs: songs longer than over minutes play only play minutes
    longCut: ({ on, over, play } = {}) => {
      fresh();
      const r = P.setLongCut({ on: on === undefined ? undefined : !!on, over, play });
      const msg = r.on ? `Long songs: songs longer than ${r.over} min play only ${r.play} min` : 'Long songs: every song plays to its end';
      P.toast(msg);
      return { ok: true, longCut: r, msg };
    },
    // the top bar's 12 / 24 hour clock: every time the pages show
    clock12: ({ on } = {}) => { fresh(); P.setClock12(!!on); const msg = P.S.clock12 ? 'Times are shown in 12 hours (AM / PM)' : 'Times are shown in 24 hours'; P.toast(msg); return { ok: true, clock12: P.S.clock12, msg }; },
    // the top bar's fade-out box: the length of every automatic fade (the part's end, a set time, a schedule cutting in…)
    fadeNow: ({ secs } = {}) => {
      fresh();
      if (!P.setFadeNow(secs)) return { ok: false, error: 'unknown fade length' };
      return { ok: true, fadeNow: P.fadeNow(), msg: P.lastToast };
    },
    nextAt: ({ id }) => { const i = P.entryIndex(id); if (i < 0) return gone(); fresh(); P.queueNext([P.S.queue[i]]); return said(); },
    removeAt: ({ id }) => { const i = P.entryIndex(id); if (i < 0) return gone(); const n = P.S.queue[i].name || 'YouTube video'; P.removeFromQueue(i); P.toast(`Removed “${n}”`); return { ok: true, msg: `Removed “${n}”` }; },
    moveAt: ({ id, to }) => {
      const i = P.entryIndex(id); if (i < 0) return gone();
      const at = { up: i - 1, down: i + 2, top: 0, bottom: P.S.queue.length }[to];
      if (at === undefined || (to === 'up' && i === 0) || (to === 'down' && i === P.S.queue.length - 1)) return { ok: true };
      P.moveEntries([P.S.queue[i]], at); return { ok: true };
    },
    queueMany: ({ ids, act }) => {
      const list = entries(ids);
      if (!list.length) return gone();
      fresh();
      if (act === 'remove') P.removeEntries(list);
      else if (act === 'top') P.moveEntries(list, 0);
      else if (act === 'bottom') P.moveEntries(list, P.S.queue.length);
      else if (act === 'next') P.queueNext(list);
      else return { ok: false, error: 'unknown' };
      return said();
    },
    queueMove: ({ ids, to }) => { const list = entries(ids); if (!list.length) return gone(); P.moveEntries(list, clamp(+to || 0, 0, P.S.queue.length)); return { ok: true }; },
    clearQueue: () => { fresh(); P.clearQueue(); return said('Queue cleared'); },
    undo: () => (P.undo() ? { ok: true, msg: 'Queue restored' } : { ok: false, error: 'Nothing to undo' }),
    queueTool: ({ tool }) => { fresh(); if (P.queueTool(String(tool)) === false) return { ok: false, error: 'unknown tool' }; return said(); },
    // (at: the place in the queue · onRow: dropped beside a row, not on the empty place below the queue — see addToQueue)
    add: async ({ paths, how, at, onRow }) => {
      const list = await P.tracksFor(paths);
      if (!list.length) return { ok: false, error: 'Song not found' };
      fresh();
      if (how === 'replace') { P.replaceAndPlay(list); P.ytFetchMissing(); return said(); }
      if (how === 'play') P.queueAndPlay(list, P.S.current >= 0 ? P.S.current + 1 : P.S.queue.length);
      else if (how === 'next') P.queueNext(list);
      else P.addToQueue(list, at === undefined || at === null ? undefined : +at, !!onRow);
      P.ytFetchMissing();
      return said(how === 'play' ? `Playing “${list[0].name || 'YouTube video'}”` : '');
    },
    addFolder: async ({ root, key = '', how }) => {
      const f = L.find(root); if (!f) return { ok: false, error: 'Folder not found' };
      return H.add({ paths: L.folderSongs(f, String(key || ''), true).map(t => t.path), how });
    },
    queueExport: () => ({ ok: true, text: m3uText('Queue', plItems(plQueue())) }),

    // ---------------- library ----------------
    folders: () => ({ ok: true, items: L.list() }),
    // the Songs list's lengths (Settings › Show / hide, off unless switched on): the songs on screen → the lengths known
    // now; the others are read one at a time after the queue's songs and come as 'dur' events (songs of the library only)
    durWant: ({ paths } = {}) => {
      const list = (Array.isArray(paths) ? paths : []).slice(0, 300).filter(p => typeof p === 'string' && allowed(p));
      const known = {};
      for (const p of list) { const s = P.durations.get(p); if (s > 0) known[p] = s; }
      P.durations.wantLater(list.filter(p => !(p in known)));
      return { ok: true, known };
    },
    // the shape of the song that is on, for the time bar (waves.js). Nothing of it is there until a page that shows the
    // waveform asks (Settings › Show / hide › Player — off at first)
    wave: (p) => (ctx.waves || (ctx.waves = require('./waves').makeWaves(ctx))).ask(p),
    // the level meters: how loud the music is, left and right (levels.js). The same: nothing of them is there, and mpv's
    // chain is as it always was, until a page that shows them asks (Show / hide › Player — off at first)
    levels: (p) => (ctx.levels || (ctx.levels = require('./levels').makeLevels(ctx))).ask(p),
    browse: ({ root, key = '' }) => { const b = L.browse(root, key); if (!b) return { ok: false, error: 'Folder not found' }; return { ok: true, ...b, songs: b.songs.map(t => P.rTrack(t)) }; },
    search: ({ q, limit }) => { const r = L.search(q, Math.min(+limit || 200, 500)); return { ok: true, total: r.total, items: r.items.map(t => P.rTrack(t)) }; },
    coll: ({ which }) => ({ ok: true, items: P.collTracks(which).slice(0, 500).map(t => P.rTrack(t, { extra: P.collExtra(which, t) })) }),
    collClear: ({ which }) => (P.clearColl(which) ? said() : { ok: false, error: 'unknown' }),
    collRemove: ({ which, path: p }) => { fresh(); return P.removeFromColl(which, String(p || '')) ? said() : { ok: false, error: 'That song is not in the list' }; },
    fav: async ({ path: p }) => { const [t] = await P.tracksFor([p]); if (!t) return { ok: false, error: 'Song not found' }; fresh(); P.toggleFav(t); return said(); },
    favMany: async ({ paths }) => { const list = await P.tracksFor(paths); if (!list.length) return { ok: false, error: 'Song not found' }; fresh(); P.addFavs(list); return said(); },
    // { path }: a folder into the library · { path, as: 'folder' | 'songs', at? }: a folder into the queue (also as queueFolder)
    folderAdd: async (b = {}) => {
      const p = b.path;
      if (b.as === 'folder' || b.as === 'songs') return H.queueFolder(b);
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const r = await L.add(p);
      if (r.already) return { ok: true, msg: `“${folderName(p)}” is already in the library` };
      if (!r.ok) return r;
      P.saveSoon(); P.toast(`Added “${folderName(p)}” to the library`);
      return { ok: true, msg: P.lastToast };
    },
    // a new pendrive (the bar above the Library): add | always | skip; Settings › Library folders › add new pendrives by themselves
    pdAnswer: async ({ path: p, how }) => { if (!ctx.pendrive) return { ok: false, error: 'not ready' }; fresh(); const r = await ctx.pendrive.answer(String(p || ''), String(how || '')); return r.ok ? said(r.msg) : r; },
    pdAuto: ({ on }) => { if (!ctx.pendrive) return { ok: false, error: 'not ready' }; fresh(); const r = ctx.pendrive.setAuto(!!on); return said(r.msg); },
    folderRemove: ({ root }) => { if (!L.remove(root)) return { ok: false, error: 'Folder not found' }; P.saveSoon(); P.toast(`Removed “${folderName(root)}” from the library (the songs are not deleted)`); return said(); },
    folderEnable: ({ root, enabled }) => (L.setEnabled(root, enabled) ? (P.saveSoon(), { ok: true }) : { ok: false, error: 'Folder not found' }),
    rescan: ({ root }) => {
      if (root) { const f = L.find(root); if (!f) return { ok: false, error: 'Folder not found' }; L.scan(f); return { ok: true, msg: `Rescanning “${folderName(root)}”…` }; }
      L.rescanAll(); return { ok: true, msg: 'Rescanning all library folders…' };
    },
    // files: also list the songs in it (to choose a file, e.g. for a schedule)
    fsList: async ({ path: p, files }) => {
      const places = await ST.places();
      if (!p) return { ok: true, path: null, parent: null, dirs: [], places };
      p = path.resolve(String(p));
      if (!allowed(p)) return { ok: false, error: 'That folder can’t be opened here', places };
      let ents;
      try { ents = await Promise.race([fsp.readdir(p, { withFileTypes: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]); }
      catch (e) { return { ok: false, error: e.message === 'timeout' ? 'The folder did not answer — is the NAS switched on?' : 'That folder can’t be opened', places }; }
      const dirs = ents.filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'lost+found' && e.name !== 'System Volume Information')
        .map(e => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => coll.compare(a.name, b.name));
      const songFiles = ents.filter(e => e.isFile() && !e.name.startsWith('.') && require('./media').isMedia(e.name));
      const parent = path.dirname(p);
      return { ok: true, path: p, parent: parent !== p && allowed(parent) ? parent : null, dirs, songs: songFiles.length, places,
        ...(files ? { files: songFiles.map(e => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => coll.compare(a.name, b.name)).slice(0, 2000) } : {}) };
    },
    mkdir: async ({ path: p, name }) => {
      name = String(name || '').trim();
      if (!allowed(p)) return { ok: false, error: 'That folder can’t be changed here' };
      if (!name || /[\\/\x00-\x1f]/.test(name) || name === '.' || name === '..' || name.length > 120) return { ok: false, error: 'Type a folder name' };
      const full = path.join(p, name);
      try { await fsp.mkdir(full); } catch (e) { return { ok: false, error: e.code === 'EEXIST' ? 'A folder with that name is already there' : 'Could not make the folder' }; }
      return { ok: true, path: full };
    },

    // ---------------- playlists ----------------
    playlists: async () => {
      try { return { ok: true, folder: await PL.userFolder(), items: await PL.list(), appFolder: PL.appDir }; }
      catch (e) {
        // the playlist folder (a NAS, a pendrive) is not connected: its playlists can't be listed — said on the pages (once a
        // minute at most), and the folder is still named so that another can be chosen
        if (!e || !e.offline) throw e;
        if (Date.now() - plOffSaid > 60000) { plOffSaid = Date.now(); P.toast(e.message, true); }
        return { ok: true, items: [], folder: cfg.get('playlistFolder') || null, appFolder: PL.appDir, offline: true, note: e.message };
      }
    },
    playlistLoad: async ({ name, replace }) => {
      const r = await PL.load(String(name));
      if (r.notFound) return { ok: false, error: 'That playlist was not found' };
      fresh(); P.loadTracks(r.tracks, !!replace, r.missing, String(name)); return said();
    },
    playlistSave: async ({ name }) => {
      name = String(name || '').trim();
      if (!name) return { ok: false, error: 'Type a name for the playlist' };
      if (!plQueue().length) return { ok: false, error: 'The queue is empty' };
      await PL.save(name, plItems(plQueue())); P.ver.playlists++; P.toast(`Saved playlist “${name}”`); P.changed();
      return said();
    },
    // paths: songs · ids: queue entries (their own timing goes along) · neither: the song playing
    playlistAdd: async ({ name, paths, ids }) => {
      const fromQueue = Array.isArray(ids) && ids.length ? entries(ids).filter(t => !t.sched && !t.ff) : [];
      const items = fromQueue.length ? plItems(fromQueue)
        : Array.isArray(paths) && paths.length ? plItems(await P.tracksFor(paths)) : (P.S.queue[P.S.current] ? plItems([P.S.queue[P.S.current]]) : []);
      if (!items.length) return { ok: false, error: 'Nothing is playing' };
      const r = await PL.add(String(name), items); P.ver.playlists++; P.changed();
      const msg = r.created ? `Made the playlist “${r.name}” with ${r.added} song${r.added === 1 ? '' : 's'}` :
        r.added ? `Added ${r.added} song${r.added === 1 ? '' : 's'} to “${r.name}”` + (r.already ? ` (${r.already} already in it)` : '') : `Already in “${r.name}”`;
      P.toast(msg);
      return { ok: true, msg };
    },
    playlistDelete: async ({ name }) => { await PL.remove(String(name)); P.ver.playlists++; P.toast(`Deleted “${name}”`); P.changed(); return said(); },
    playlistExport: async ({ name }) => { const text = await PL.exportText(String(name)); return text === null ? { ok: false, error: 'That playlist was not found' } : { ok: true, text, file: safeName(name) + '.m3u8' }; },
    playlistImport: async ({ name, text }) => {
      const e = parseM3U(String(text || '').slice(0, 5e6), null);
      if (!e.length) return { ok: false, error: 'That file has no songs in it' };
      const r = await P.resolveEntries(e);
      if (!r.tracks.length) return { ok: false, error: `None of the ${e.length} songs were found on the Pi` };
      fresh(); P.loadTracks(r.tracks, false, r.missing, String(name || 'Playlist')); return said();
    },
    playlistFolder: async ({ path: p }) => {
      if (p && !allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      try {
        const r = await PL.useFolder(p || null); P.ver.playlists++; P.settingsChanged();
        P.toast(p ? `Playlists will be saved in ${folderName(p)}` + (r.copied ? ` — copied ${r.copied} existing playlist${r.copied > 1 ? 's' : ''} there` : '') : 'Playlists are kept inside the app again');
        return said();
      } catch (e) { return { ok: false, error: e.message }; }
    },

    // ---------------- YouTube ----------------
    youtube: async ({ text, mode, where }) => P.addYouTube(text, ['stream', 'download', 'save'].includes(mode) ? mode : 'stream', where === 'next' ? 'next' : 'end'),
    // the Scheduler: a channel's live page (…/live) — is it live now, and whose channel (it plays what is live at
    // the scheduled time; not live now is fine)
    ytLiveCheck: async ({ url }) => {
      const link = require('./util').liveLinkOf(url);
      if (!link) return { ok: false, error: 'That is not a YouTube channel’s live page (…/channel/…/live or …/@name/live)' };
      let v;
      try { v = await Y.liveNow(link); } catch (e) { v = { error: e.message }; }
      return { ok: true, link, live: !!(v && v.live), upcoming: !!(v && v.upcoming), title: (v && v.title) || '', channel: (v && v.channel) || '', note: (v && v.error) || '' };
    },
    // YouTube live channels (Settings › YouTube; the Library's "YouTube live"; the Scheduler): kept by the channel's
    // live page, so each plays what the channel streams live then
    ytChannels: () => ({ ok: true, items: P.ytChannels() }),
    ytChannelSave: async ({ url, name, old }) => {
      const link = require('./util').liveLinkOf(url);
      if (!link) return { ok: false, error: 'Paste a channel’s live page: youtube.com/channel/UC…/live or youtube.com/@name/live' };
      const list = P.ytChannels().filter(c => c.url !== old);
      if (list.some(c => c.url === link)) return { ok: false, error: 'That channel is already in the list' };
      name = String(name || '').trim().slice(0, 80);
      let live = null;
      if (!name || !old) { try { live = await Y.liveNow(link); } catch (e) { live = { error: e.message }; } }
      if (!name) name = (live && live.channel) || require('./util').channelLabel(link);
      const at = old ? P.ytChannels().findIndex(c => c.url === old) : -1;
      list.splice(at >= 0 ? at : list.length, 0, { url: link, name });
      cfg.set({ ytChannels: list }); P.collChanged();
      const msg = old ? `Saved “${name}”` : `Added the live channel “${name}”` + (live && live.live ? ' — live now' : live && live.upcoming ? ' — a live stream is coming' : ' — not live now; it plays when the channel is live');
      P.toast(msg);
      return { ok: true, msg, item: { url: link, name }, live: !!(live && live.live) };
    },
    ytChannelDelete: ({ url }) => (P.removeFromColl('live', String(url || '')) ? said() : { ok: false, error: 'That channel is not in the list' }),
    ytChannelMove: ({ url, to }) => {
      const list = P.ytChannels(), i = list.findIndex(c => c.url === url);
      if (i < 0) return { ok: false, error: 'That channel is not in the list' };
      const j = clamp(i + (to === 'up' ? -1 : 1), 0, list.length - 1);
      [list[i], list[j]] = [list[j], list[i]];
      cfg.set({ ytChannels: list }); P.collChanged();
      return { ok: true };
    },
    ytResolve: async ({ text }) => {
      const links = require('./util').parseYouTube(text);
      // a channel's live page (…/channel/UC…/live, …/@name/live): the video it streams live now — remembered with
      // the channel, so a new broadcast is followed when this one ends
      const chLive = !links.length && require('./util').liveLinkOf(text);
      if (chLive) {
        let v;
        try { v = await Y.liveNow(chLive); } catch (e) { v = { error: e.message }; }
        if (!v || !v.id) return { ok: true, items: [{ link: chLive, kind: 'video', id: '', items: [], error: (v && v.error) || 'The channel is not live now' }] };
        const item = { id: v.id, title: v.title, channel: v.channel, live: !!v.live, upcoming: !!v.upcoming, duration: 0 };
        P.rememberYt({ ...item, ch: chLive });
        P.saveSoon();
        return { ok: true, items: [{ link: chLive, kind: 'video', id: v.id, title: v.title || '', items: [item], playlist: '', error: v.live || v.upcoming ? '' : 'The channel is not live now' }] };
      }
      if (!links.length) return { ok: false, error: 'That doesn’t look like a YouTube link' };
      const items = await Promise.all(links.slice(0, 50).map(async (l) => {
        try {
          const r = l.kind === 'video' ? await Y.resolveVideo(l.id) : await Y.resolvePlaylist(l.id);
          for (const v of r.items || []) P.rememberYt(v);
          return { link: l.link, kind: l.kind, id: l.id, title: l.kind === 'video' ? ((r.items || [])[0] || {}).title || '' : r.playlist || 'Playlist', items: r.items || [], playlist: r.playlist || '', error: r.error || '' };
        } catch (e) { return { link: l.link, kind: l.kind, id: l.id, items: [], error: e.message }; }
      }));
      P.saveSoon();
      return { ok: true, items };
    },
    ytAdd: ({ rows, where }) => {
      const list = (Array.isArray(rows) ? rows : []).map(r => ({
        mode: ['stream', 'download', 'save'].includes(r.mode) ? r.mode : 'stream',
        items: (Array.isArray(r.ids) ? r.ids : []).filter(id => /^[\w-]{11}$/.test(id)).map(id => { const i = P.S.ytInfo[id] || {}; return { id, title: i.t || '', channel: i.c || '', duration: i.d || 0, live: !!i.l }; }),
      })).filter(r => r.items.length);
      if (!list.length) return { ok: false, error: 'Add a YouTube link first' };
      return P.ytAddRows(list, where === 'next' ? 'next' : 'end');
    },
    ytJobs: () => ({ ok: true, items: Y.jobs.map(j => ({ ...j })), tool: Y.tool }),
    ytClearDone: () => { Y.clearDone(); return { ok: true }; },
    ytSave: async ({ paths }) => { const list = (await P.tracksFor(paths)).filter(t => t.yt); if (!list.length) return { ok: false, error: 'Choose YouTube songs' }; P.saveYouTube(list); return { ok: true, msg: `Saving ${list.length === 1 ? 'the sound' : list.length + ' songs'}…` }; },
    ytTool: async () => ({ ok: true, installed: fs.existsSync(Y.toolPath()), version: await Y.version().catch(() => ''), checked: cfg.get('ytChecked') || 0, auto: cfg.get('ytAuto') !== false }),
    ytAuto: ({ on }) => { cfg.set({ ytAuto: !!on }); if (on) Y.autoUpdate(); return { ok: true, msg: on ? 'The YouTube tool will update itself every day' : 'Automatic updates of the YouTube tool are off' }; },
    ytUpdate: async () => { try { const v = await Y.update(); return { ok: true, version: v, msg: v ? `YouTube tool: version ${v}` : 'YouTube tool updated' }; } catch (e) { return { ok: false, error: e.message }; } },
    ytFolder: async ({ path: p }) => {
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const nas = cfg.get('ytNasFolder');
      if (nas && isInside(nas, p) && ['copy', 'move'].includes(cfg.get('ytNasMode'))) return { ok: false, error: 'The NAS folder (Copy / Move to) is inside this folder — choose another one' };
      cfg.set({ ytFolder: path.resolve(p) }); P.settingsChanged(); P.toast(`YouTube sound will be saved in ${folderName(p)}`);
      return said();
    },
    // also on the NAS: each download is copied / moved from the save folder to this folder (mode off|copy|move)
    ytNas: ({ mode, path: p }) => {
      fresh();
      if (!['off', 'copy', 'move'].includes(mode)) return { ok: false, error: 'unknown setting' };
      const folder = p !== undefined && p !== null && p !== '' ? path.resolve(String(p)) : cfg.get('ytNasFolder') || '';
      if (folder !== (cfg.get('ytNasFolder') || '') || mode !== 'off') {
        if (!folder) return { ok: false, error: 'Choose the NAS folder first' };
        if (!allowed(folder)) return { ok: false, error: 'Choose a folder on the NAS, a pendrive or the Pi' };
        if (isInside(folder, path.resolve(Y.saveFolder()))) return { ok: false, error: 'Choose a folder outside the YouTube save folder' };
      }
      const was = Y.nasSetting();
      cfg.set({ ytNasMode: mode, ytNasFolder: folder });
      if (mode === 'off' || folder !== was.folder) Y.dropNasTodo();   // songs waiting for the old setting don't go anymore
      P.settingsChanged();
      P.toast(mode === 'off' ? 'YouTube downloads stay in the save folder only'
        : `Each new YouTube download will be ${mode === 'copy' ? 'copied' : 'moved'} to ${folderName(folder)}`);
      return said();
    },
    ytNasNow: async () => {
      fresh();
      const r = await Y.nasExisting();
      if (r.error) return { ok: false, error: r.error };
      if (!r.count) return { ok: true, msg: 'There are no songs in the YouTube save folder' };
      const msg = `${r.mode === 'copy' ? 'Copying' : 'Moving'} ${r.count === 1 ? '1 song' : r.count + ' songs'} to ${folderName(r.folder)}…`;
      P.toast(msg);
      return { ok: true, msg, count: r.count };
    },

    // ---------------- scheduler (songs at set times) ----------------
    schedules: () => ctx.scheduler.list(),
    // “Ends at” in the editor: how long these songs play, and when they would start → { ok, secs, unknown, starts, songs }
    schedulePreview: ({ item } = {}) => ctx.scheduler.preview(item || {}),
    // item; force: save it even when it overlaps another (with the overlap warning on: { ok:false, confirm:true, overlap })
    scheduleSave: ({ item, force } = {}) => {
      if (!force && cfg.get('schedOverlapWarn', false)) {
        const c = ctx.scheduler.check(item || {});
        const ov = !c.error && c.item.enabled ? ctx.scheduler.overlaps({ ...c.item, id: (item && item.id) || '' }) : [];
        if (ov.length) return { ok: false, confirm: true, overlap: ov, error: ov.length === 1 ? 'This schedule overlaps another one' : `This schedule overlaps ${ov.length} times` };
      }
      const r = ctx.scheduler.upsert(item || {}); if (r.ok) P.toast(r.msg); return r;
    },
    scheduleDelete: ({ id }) => { const r = ctx.scheduler.remove(String(id || '')); if (r.ok) P.toast(r.msg); return r; },
    scheduleEnable: ({ id, enabled }) => ctx.scheduler.setEnabled(String(id || ''), !!enabled),
    schedulerOn: ({ on }) => { const r = ctx.scheduler.setOn(!!on); P.toast(r.msg); return r; },
    scheduleRunNow: async ({ id }) => { fresh(); const r = await ctx.scheduler.runNow(String(id || '')); return r.ok ? said() : r; },
    schedStop: () => (P.schedStop() ? { ok: true, msg: 'Scheduled songs stopped' } : { ok: true, msg: 'No scheduled song is playing' }),
    // the songs of a saved playlist (to add them to a schedule)
    playlistSongs: async ({ name }) => {
      const r = await PL.load(String(name || ''));
      if (r.notFound) return { ok: false, error: 'That playlist was not found' };
      // (a YouTube live channel stays its live page: the schedule plays what it streams live at that time)
      return { ok: true, items: r.tracks.map(t => (t.live && t.ch ? { ...P.rTrack(t), path: t.ch, name: `${P.channelName(t.ch)} — live`, sub: 'YouTube live' } : P.rTrack(P.ytFill(t)))), missing: r.missing };
    },

    // ---------------- pre-listen ----------------
    cue: async ({ act, id, path: p, v }) => {
      fresh();
      if (!P.S.cueOn) return { ok: false, error: 'Pre-listen is turned off — turn it on in Settings › Sound output' };
      if (act === 'start') {
        let t = null;
        if (id) { const i = P.entryIndex(id); if (i >= 0) t = P.S.queue[i]; }
        if (!t && p) [t] = await P.tracksFor([p]);
        if (!t) return { ok: false, error: 'Song not found' };
        await P.prelisten(t);
        return P.devMissing.cue ? { ok: false, error: `Pre-listen sound card “${P.S.cueDeviceName || 'saved card'}” is not connected — choose another one under Sound` } : { ok: true };
      }
      if (act === 'next') { P.prelistenNext(); return P.devMissing.cue ? { ok: false, error: 'Pre-listen sound card is not connected — choose another one under Sound' } : said(); }
      if (!P.cueTrack) return { ok: false, error: 'Nothing is in pre-listen' };
      switch (act) {
        case 'play': await P.cueStart(); if (P.devMissing.cue) return { ok: false, error: 'Pre-listen sound card is not connected — choose another one under Sound' }; break;
        case 'pause': P.cuePause(); break;
        case 'stop': P.cueStopToStart(); break;
        case 'back': P.cueJump(-10); break;
        case 'fwd': P.cueJump(10); break;
        case 'close': P.stopCue(); break;
        case 'toMain': P.cueToMain(); return said();
        case 'seek': P.cueSeek(v); break;
        case 'volume': P.setCueVolume(v); break;
        case 'speed': P.setCueSpeed(v); break;
        case 'add': P.addToQueue([P.cueTrack]); return said();
        default: return { ok: false, error: 'unknown' };
      }
      return { ok: true };
    },

    // ---------------- sound cards ----------------
    devices: async () => {
      await P.refreshDevices();
      const S = P.S;
      return { ok: true, list: [{ id: 'default', label: 'System default' }, ...P.devList.map(d => ({ id: d.id, label: d.label }))],
        out: P.findDevice(S.outputDeviceId, S.outputDeviceName) || S.outputDeviceId || 'default', outMissing: P.devMissing.out, outName: S.outputDeviceName || '',
        cue: P.findDevice(S.cueDeviceId, S.cueDeviceName) || S.cueDeviceId || 'default', cueMissing: P.devMissing.cue, cueName: S.cueDeviceName || '' };
    },
    setDevice: async ({ which, id }) => {
      if (which !== 'out' && which !== 'cue') return { ok: false, error: 'unknown' };
      fresh();
      const r = await P.chooseDevice(which, String(id));
      if (r && r.ok === false) return r;          // (the Recorder's card: refused)
      return said();
    },
    testSound: async ({ which }) => {
      const S = P.S;
      if (which === 'cue' && !S.cueOn) return { ok: false, error: 'Pre-listen is turned off — turn it on first' };
      const id = which === 'cue' ? (P.findDevice(S.cueDeviceId, S.cueDeviceName) || 'default') : (P.sinkNow.out || 'default');
      const label = (P.devList.find(d => d.id === id) || {}).label || 'System default';
      if (ctx.engine === 'mock') return { ok: true, msg: `Test sound on “${label}” (pretend player — no sound)` };
      const r = await beep(id);
      if (r) return { ok: true, msg: `Played a short beep on “${label}”` };
      const inUse = (id === (P.sinkNow.out || 'default') && P.main.state.loaded) || (id === (P.sinkNow.cue || 'default') && P.cue.state.loaded);
      return { ok: false, error: inUse ? `“${label}” is in use by the player and can play only one sound at a time — stop the song first, then test` : `“${label}” did not play the beep — check that it is connected` };
    },

    // ---------------- pendrives and NAS ----------------
    storage: async () => ({ ok: true, ...(await ST.info()) }),
    driveEject: async ({ path: p }) => { const r = await ST.eject(p); if (r.ok) P.toast(r.msg); return r; },
    nasDiscover: () => ST.discover(),
    nasShares: (o) => ST.shares(o || {}),
    nasAdd: async (o) => {
      const r = await ST.nasAdd(o || {});
      if (!r.ok) return r;
      P.toast(r.msg);
      if (o.addToLibrary !== false) { const a = await L.add(r.nas.path); if (a.ok) { P.saveSoon(); P.toast(`${r.msg} — added to the library`); } }
      return { ok: true, msg: P.lastToast, nas: r.nas };
    },
    nasRemove: async ({ id }) => {
      const n = ST.nas().find(x => x.id === id);
      if (n) for (const f of L.folders.filter(f => isInside(f.path, n.path))) L.remove(f.path);
      const r = await ST.nasRemove(id); if (r.ok) { P.saveSoon(); P.toast(r.msg); } return r;
    },
    nasRetry: async ({ id }) => { const r = await ST.nasRetry(id); if (r.ok) { L.rescanMissing(); P.toast(r.msg); } return r; },

    // ---------------- this Pi ----------------
    system: async () => ({ ok: true, ...(await SYS.info()), playerName: cfg.get('playerName') || '', name: P.playerName() }),
    // the player's own name (Settings › This Pi) — '' : the Pi's network name again
    playerName: ({ name }) => { fresh(); const r = P.setPlayerName(name); P.toast(r.msg); return r; },
    // Settings: the order of its sections, dragged by the user — one list for both pages, kept on the Pi (server/settings-order.js)
    settingsOrder: () => SETORDER.get(cfg),
    settingsOrderSet: ({ order }) => SETORDER.set(cfg, order),
    // the Pi's date and time (Settings › This Pi): check, and sync with internet time now
    clock: () => SYS.clock(),
    timeSync: async () => { fresh(); const r = await SYS.syncTime(); if (r.ok) { P.toast(r.msg); ctx.tv?.clockChanged(); } return r; },
    // no internet: the clock from this phone / computer ({ now: its time in ms }); the TV's picture of the day and
    // the schedules follow at once
    timeSet: async ({ now }) => {
      fresh();
      const r = await SYS.setTime(now);
      if (r.ok) { P.toast(r.msg); ctx.tv?.clockChanged(); ctx.scheduler?.refreshSoon(); P.changed(); }
      return r;
    },
    // ---------------- Settings › Backup (to the NAS) ----------------
    backup: () => ctx.backup.info(),
    backupSet: (x) => {
      // (a folder given here is checked like backupFolder's: on the NAS only; '' = the usual folder on the first NAS)
      if (x && x.folder !== undefined && x.folder !== '' && (!allowed(x.folder) || !ST.isRemote(x.folder))) return { ok: false, error: 'Choose a folder on the NAS' };
      const r = ctx.backup.set(x && x.folder ? { ...x, folder: path.resolve(x.folder) } : x || {}); if (r.ok) P.changed(); return r;
    },
    backupFolder: ({ path: p }) => {
      if (!allowed(p) || !ST.isRemote(p)) return { ok: false, error: 'Choose a folder on the NAS' };
      ctx.backup.set({ folder: path.resolve(p) }); P.toast(`Backups go to ${folderName(p)} on the NAS`);
      return said();
    },
    backupNow: async () => { fresh(); const r = await ctx.backup.backupNow(); if (r.ok) P.toast(r.msg); return r; },
    backupRestore: async ({ file }) => { const b = await ctx.backup.readBackup(file); if (b.error) return { ok: false, error: b.error }; return restoreAndRestart(b.data, b.host); },
    backupImport: async ({ data }) => restoreAndRestart(data, null),
    imageStart: async () => { fresh(); const r = await ctx.backup.startImage(); if (r.ok) { P.toast(r.msg); P.changed(); } return r; },
    imageStop: () => ctx.backup.stopImage(),

    // ---------------- Settings › TV screen (a picture by the date on the HDMI port) ----------------
    tv: () => ctx.tv.info(),
    tvStats: () => ctx.tv.stats(),
    tvSlideDelete: async ({ name }) => { fresh(); const r = await ctx.tv.removeSlide(name); if (r.ok) P.toast(r.msg); return r; },
    tvSlideHide: async ({ name, hidden }) => { fresh(); const r = await ctx.tv.setSlideHidden(name, hidden !== false); if (r.ok) P.toast(r.msg); return r; },
    tvMusicDelete: async ({ name }) => { fresh(); const r = await ctx.tv.removeMusic(name); if (r.ok) P.toast(r.msg); return r; },
    tvSet: async (x) => { fresh(); const r = await ctx.tv.set(x || {}); if (r.ok && r.msg) P.toast(r.msg); return r; },
    // what: auto · default · blank · blanktoggle · image (name) — a choice lasts until midnight (or the next TV
    // Scheduler change before it); skip — the tab chosen instead of the TV Scheduler time on now; sched — back to it
    tvShow: async ({ what, name }) => { fresh(); const r = await ctx.tv.show(String(what || ''), name); if (r.ok) P.toast(r.msg); return r; },
    tvDefault: async ({ name }) => { fresh(); const r = await ctx.tv.setDefault(name); if (r.ok) P.toast(r.msg); return r; },
    tvDelete: async ({ name }) => { fresh(); const r = await ctx.tv.remove(name); if (r.ok) P.toast(r.msg); return r; },
    // the videos (Play videos): the default one, deleting one
    tvVideoDefault: async ({ name }) => { fresh(); const r = await ctx.tv.setDefaultVideo(name); if (r.ok) P.toast(r.msg); return r; },
    tvVideoDelete: async ({ name }) => { fresh(); const r = await ctx.tv.removeVideo(name); if (r.ok) P.toast(r.msg); return r; },
    // the start screen on the TV now (as when the Pi is switched on, without setting the clock)
    tvStart: async () => { fresh(); const r = await ctx.tv.showStart(); if (r.ok) P.toast(r.msg); return r; },
    // the TV Scheduler: the TV's own times (then back to the tab chosen in Settings › TV screen)
    tvSchedules: () => ctx.tv.schedList(),
    tvSchedSave: async (x) => { fresh(); const r = await ctx.tv.schedSave(x || {}); if (r.ok) P.toast(r.msg); return r; },
    tvSchedDelete: async ({ id }) => { fresh(); const r = await ctx.tv.schedDelete(String(id || '')); if (r.ok) P.toast(r.msg); return r; },
    tvSchedEnable: async ({ id, enabled }) => { fresh(); const r = await ctx.tv.schedEnable(String(id || ''), !!enabled); if (r.ok) P.toast(r.msg); return r; },
    tvSchedSkip: async ({ id, on }) => { fresh(); const r = await ctx.tv.schedSkipNext(String(id || ''), on !== false); if (r.ok) P.toast(r.msg); return r; },
    tvSchedOn: async ({ on }) => { fresh(); const r = await ctx.tv.schedSetOn(!!on); if (r.ok) P.toast(r.msg); return r; },

    // ---------------- Settings › Bluetooth: speakers / headphones, phones playing through the Pi ----------------
    bt: () => ctx.bt.info(),
    btSet: async (x) => { fresh(); const r = await ctx.bt.set(x || {}); if (r.ok && r.msg) P.toast(r.msg); return r; },
    btScan: () => ctx.bt.scan(),
    btPair: async ({ mac }) => { fresh(); const r = await ctx.bt.pair({ mac }); if (r.ok) P.toast(r.msg); return r; },
    btConnect: async ({ mac }) => { fresh(); const r = await ctx.bt.connect({ mac }); if (r.ok) P.toast(r.msg); return r; },
    btDisconnect: async ({ mac }) => { fresh(); const r = await ctx.bt.disconnect({ mac }); if (r.ok) P.toast(r.msg); return r; },
    btForget: async ({ mac }) => { fresh(); const r = await ctx.bt.forget({ mac }); if (r.ok) P.toast(r.msg); return r; },
    btVisible: async () => { fresh(); const r = await ctx.bt.visible(); if (r.ok) P.toast(r.msg); return r; },
    btBack: async () => { fresh(); const r = await ctx.bt.back(); if (r.ok) P.toast(r.msg); return r; },

    // ---------------- Settings › Network › Wi-Fi ----------------
    wifi: () => SYS.wifiInfo(),
    wifiScan: () => SYS.wifiScan(),
    // { ssid, security: open|wpa|sae, password, hidden } — the password goes to the helper on stdin only
    wifiConnect: async (x) => { fresh(); const r = await SYS.wifiConnect(x || {}); if (r.ok) { P.toast(r.msg); P.changed(); } return r; },
    wifiForget: async ({ uuid }) => { fresh(); const r = await SYS.wifiForget({ uuid }); if (r.ok) P.toast(r.msg); return r; },
    wifiUp: async ({ uuid, ssid }) => {
      fresh();
      const r = await SYS.wifiUp({ uuid });
      if (r.ok) { r.msg = ssid ? `Connected to “${String(ssid).slice(0, 64)}”` : r.msg; P.toast(r.msg); P.changed(); }
      return r;
    },
    wifiRadio: async ({ on, country }) => { fresh(); const r = await SYS.wifiRadio({ on: !!on, country }); if (r.ok) P.toast(r.msg); return r; },
    // Settings › Network › Phone hotspot: the Pi's own Wi-Fi network (the password goes to the helper on stdin only)
    hotspot: () => SYS.hotspotInfo(),
    hotspotSet: async (x) => { fresh(); const r = await SYS.hotspotSet(x || {}); if (r.ok) P.toast(r.msg); return r; },
    hotspotStart: async ({ start }) => { fresh(); const r = await SYS.hotspotStart({ start }); if (r.ok) P.toast(r.msg); return r; },
    hotspotOn: async () => { fresh(); const r = await SYS.hotspotOn(); if (r.ok) { P.toast(r.msg); P.changed(); } return r; },
    hotspotOff: async () => { fresh(); const r = await SYS.hotspotOff(); if (r.ok) { P.toast(r.msg); P.changed(); } return r; },
    // ---------------- Settings › This Pi › Region: the time zone and the country ----------------
    region: async () => ({ ...(await SYS.region()), zones: await SYS.zones() }),
    regionSet: async ({ timezone, country }) => {
      fresh();
      const msgs = [];
      if (timezone) {
        const r = await SYS.setTimezone(timezone);
        if (!r.ok) return r;
        msgs.push(r.msg);
        // the day and the times follow at once: the TV's picture of the day, the schedules
        ctx.tv?.armMidnight(); ctx.tv?.apply(); ctx.scheduler?.refreshSoon(); P.changed();
      }
      if (country) { const r = await SYS.setCountry(country); if (!r.ok) return r; msgs.push(r.msg); }
      if (!msgs.length) return { ok: false, error: 'Choose the time zone or the country' };
      P.toast(msgs.join(' · '));
      return { ok: true, msg: msgs.join(' · ') };
    },

    // Settings › Network: the Pi's address — automatic (DHCP) or fixed (static)
    net: () => SYS.netInfo(),
    netSet: async (x) => { fresh(); const r = await SYS.netSet(x || {}); if (r.ok) { P.toast(r.msg); P.changed(); } return r; },
    netKeep: async ({ host }) => { const r = await SYS.netKeep({ host: String(host || '') }); if (r.ok && r.kept) { P.toast(r.msg); P.changed(); } return r; },
    updateCheck: async () => {
      try { const u = await SYS.checkUpdate(); return { ok: true, latest: u.latest, available: u.available, notes: u.notes, msg: u.available ? `Version ${u.latest} is ready to install` : `Version ${P.version} is the newest` }; }
      catch (e) { return { ok: false, error: e.message }; }
    },
    updateInstall: async () => { try { return await SYS.installUpdate(); } catch (e) { return { ok: false, error: e.message }; } },
    updateAuto: ({ on } = {}) => { SYS.autoSet(!!on); return { ok: true, auto: SYS.autoOn(), msg: on ? 'The Pi updates itself: after it starts, then every day' : 'Automatic updates are off' }; },
    remoteKey: ({ key, newKey }) => {
      let k;
      if (newKey) k = randomKey();
      else { k = String(key || '').trim(); if (!/^[A-Za-z0-9]{4,20}$/.test(k)) return { ok: false, error: 'Use 4 to 20 letters or numbers (no spaces or other signs).' }; }
      ctx.setKey(k);
      return { ok: true, key: k, urls: SYS.urls(k), msg: 'New remote key saved — old links and QR codes no longer work' };
    },
    qr: async ({ text }) => ({ ok: true, svg: await require('qrcode').toString(String(text || '').slice(0, 400), { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) }),
    restartPlayer: () => SYS.restartPlayer(closeAll),
    reboot: () => SYS.power('reboot', () => { P.saveNow(); cfg.saveNow(); }),
    shutdown: () => SYS.power('poweroff', () => { P.rememberPosition(); P.saveNow(); cfg.saveNow(); }),

    // ---- S2: folder / logs / coming up ----
    // Coming up (next hour): Skip / Undo a scheduled time or one of its songs. key: the item's `key` ('<id> YYYY-MM-DD HH:MM');
    // skip: true (default) skips, false undoes; day: skip all its times that day; song: the song's path (only that song)
    soonSkip: ({ key, skip, day, song } = {}) => {
      const m = /^(\S+) (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(String(key || ''));
      if (!m) return { ok: false, error: 'That time was not found' };
      const SC = ctx.scheduler;
      if (!SC) return { ok: false, error: 'The scheduler is not available' };
      const r = song ? SC.skipSong(m[1], m[2], m[3], String(song), skip !== false) : skip === false ? SC.unskip(m[1], m[2], m[3]) : SC.skip(m[1], m[2], m[3], !!day);
      if (r.ok && r.msg) P.toast(r.msg);
      return r;
    },
    // the Play log / the Schedule log (kind 'play' | 'sched'): the last lines, oldest first
    playLog: async ({ kind } = {}) => {
      const log = ctx.logs && (kind === 'sched' ? ctx.logs.sched : ctx.logs.play);
      if (!log) return { ok: false, error: 'The log is not available' };
      return { ok: true, kind: kind === 'sched' ? 'sched' : 'play', lines: await log.recent(kind === 'sched' ? 1500 : 3000), file: log.file(), folder: log.dir };
    },
    // a folder in the queue: how far its round is; its options; a new round; the defaults (Settings › Folders in the queue)
    folderInfo: async ({ id } = {}) => {
      const FQ = ctx.folderQueue, e = P.S.queue[P.entryIndex(id)];
      if (!FQ) return { ok: false, error: 'Folders in the queue are not available' };
      if (!e || e.kind !== 'folder') return gone();
      const r = await FQ.info(e.folder, e.fo);
      if (P.S.queue.includes(e)) { e.finfo = r.ok ? { played: r.played, total: r.total, round: r.round } : { error: r.error || 'can’t be read now' }; P.ver.queue++; P.changed(); }
      return r;
    },
    folderOptions: ({ id, opts } = {}) => {
      const FQ = ctx.folderQueue, e = P.S.queue[P.entryIndex(id)];
      if (!FQ) return { ok: false, error: 'Folders in the queue are not available' };
      if (!e || e.kind !== 'folder') return gone();
      const o = opts ? require('./folder-queue').cleanOpts(opts) : null;
      e.fo = o; e.path = require('./folder-queue').line(e.folder, o); e.finfo = null;
      P.queueChanged();
      return { ok: true, fo: o, foEff: FQ.optsFor(o), msg: `“${e.name}”: ${o ? 'its own options' : 'the default options'}` };
    },
    folderNewRound: async ({ id } = {}) => {
      const FQ = ctx.folderQueue, e = P.S.queue[P.entryIndex(id)];
      if (!FQ) return { ok: false, error: 'Folders in the queue are not available' };
      if (!e || e.kind !== 'folder') return gone();
      await FQ.reset(e.folder, e.fo);
      for (const x of P.S.queue) if (x.kind === 'folder' && x.folder === e.folder) x.finfo = null;
      P.ver.queue++; P.changed();
      const msg = `“${e.name}”: a new round — every song can play again`;
      P.toast(msg);
      return { ok: true, msg };
    },
    // opts: the new defaults (none: just read them) → { ok, defaults }
    folderDefaults: ({ opts } = {}) => {
      const FQ = ctx.folderQueue;
      if (!FQ) return { ok: false, error: 'Folders in the queue are not available' };
      if (opts && typeof opts === 'object') {
        FQ.setDefaults(opts);
        for (const x of P.S.queue) if (x.kind === 'folder' && !x.fo) x.finfo = null;         // (their round is shown under the new rules)
        P.ver.queue++; P.ver.settings++; P.changed();
      }
      return { ok: true, defaults: FQ.defaults() };
    },
    // Settings › When the queue ends, play on from a default folder (player.js: setFill) — on / folder / order, and its music
    // in the silences: gaps (every silence before a set time by itself) / soft (seconds to start and to end); what is left
    // out stays as it is. The folder must be one the player may read
    fillFolder: ({ on, folder, order, gaps, soft } = {}) => {
      if (folder && !allowed(folder)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const r = P.setFill({ on, folder, order, gaps, soft });
      if (r.ok) P.toast(r.msg);
      return r;
    },

    // ---------------- 1.3.0: stop at a time, the announcement button, the Play log as a table, the operator lock ----------------
    // Stop at a time: the times that are set (each with `when`: the next time it stops the music) and the next one
    stopAtList: () => ({ ok: true, list: P.stopAt.json(), next: P.stopAt.status() }),
    // item { id? (to change one), time 'HH:MM', kind 'end' (silent at the time) | 'start' (the fade starts then), fade 1–300 s,
    // daily (every day; else once: at — the day it comes next, or the one given) }
    stopAtSave: ({ item } = {}) => { fresh(); return P.stopAt.put(item && typeof item === 'object' ? item : {}); },
    stopAtDelete: ({ id } = {}) => { fresh(); return P.stopAt.remove(id); },
    stopAtClear: () => { fresh(); return P.stopAt.clear(); },
    // the announcement button: its settings ({ on: shown, level: 10–50 %}) …
    announceSet: ({ on, level } = {}) => { fresh(); const r = P.setAnnounceCfg({ on, level }); return r.ok ? { ...r, msg: P.lastToast } : r; },
    // … and the button itself: on (lowered) / off (back); without `on` it changes over
    announce: ({ on } = {}) => {
      if (!P.ann.on) return { ok: false, error: 'The announcement button is turned off (Settings)' };
      fresh(); P.announce(on === undefined || on === null ? !P.annActive : !!on);
      return { ok: true, active: P.annActive, msg: P.lastToast };
    },
    // the months of the Play log (newest first) — each can be saved as a table (GET /api/playreport.csv)
    playLogMonths: async () => ({ ok: true, months: ctx.logs && ctx.logs.play ? await playReport.months(ctx.logs.play) : [] }),
    // the operator lock (lock.js): Settings and the Scheduler ask for a PIN
    lockState: (_b, meta = {}) => (ctx.lock ? ctx.lock.state(meta.token) : { ok: true, on: false, open: true }),
    lockSet: (b = {}, meta = {}) => { if (!ctx.lock) return { ok: false, error: 'The lock is not available' }; fresh(); const r = ctx.lock.set(b, meta.token); if (r.ok) P.toast(r.msg); return r; },
    lockUnlock: ({ pin } = {}) => { if (!ctx.lock) return { ok: false, error: 'The lock is not available' }; return ctx.lock.unlock(pin); },
    lockNow: (_b, meta = {}) => { if (!ctx.lock) return { ok: true }; return ctx.lock.lockNow(meta.token); },      // (only the page that pressed the padlock is locked: it says so itself)
    lockKeep: (_b, meta = {}) => (ctx.lock ? ctx.lock.keep(meta.token) : { ok: true, open: true }),
  };
  return { handlers: H, runCommand };
}

function randomKey() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const b = require('crypto').randomBytes(8);
  return [...b].map(x => abc[x % abc.length]).join('');
}
// a short beep on one card (its own little mpv; fails when the card is busy — ALSA cards play one thing at a time)
function beep(device) {
  return new Promise((resolve) => {
    const args = ['--no-config', '--no-video', '--no-terminal', '--volume=60', 'av://lavfi:sine=frequency=660:duration=0.8'];
    if (process.platform === 'linux') args.unshift('--ao=alsa');
    if (device && device !== 'default') args.unshift(`--audio-device=${device}`);
    let p; try { p = spawn(process.env.BKP_MPV || 'mpv', args, { stdio: 'ignore' }); } catch { return resolve(false); }
    const t = setTimeout(() => { try { p.kill(); } catch {} }, 8000);
    p.on('error', () => { clearTimeout(t); resolve(false); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0); });
  });
}

module.exports = { makeHandlers, randomKey };
