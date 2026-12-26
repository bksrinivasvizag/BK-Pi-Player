// The video player: a queue of videos, pictures and YouTube links shown on the TV (the HDMI port) by the TV screen's
// own mpv (tv.js, mode 'queue'; engine/screen.js). This module only decides WHAT is on the screen: the queue, the
// play modes, the start points, the picture timer, black. The picture itself is drawn by Tv / MpvScreen.
//
//   playing: the queue is on the TV (stopped: the default screen shows)   paused   black (the TV is dark, the
//   video's place is kept)   index / curId: the item playing (or the one that plays next)
//   Play modes (same names as the desktop Video Player): loop off | all | one, shuffle, stopAfter (play one, stop),
//   removePlayed (a finished item leaves the queue), clearAtEnd (the queue is emptied after the last one).
//   Start point: a video starts from `start` seconds when its turn comes (the queue shows "from 1:24").
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const media = require('./media');
const { parseYouTube, liveLinkOf } = require('./util');

const LOOPS = ['off', 'all', 'one'];
const PIC_MIN = 1, PIC_MAX = 3600;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const GAPS = [0, 2, 5, 10, 30];          // Settings › Playback › Between videos: seconds of black
const LONG = 600;                        // a video of 10 minutes or more remembers where it was stopped
let counter = 0;
const newId = () => `q${Date.now().toString(36)}${(counter++).toString(36)}`;
const isUrl = (p) => /^https?:\/\//i.test(String(p));

class VideoPlayer extends EventEmitter {
  // opts: cfg, tv, library, durations, log, picTimer (tests: ms per second)
  constructor(opts) {
    super();
    this.cfg = opts.cfg; this.tv = opts.tv; this.library = opts.library; this.durations = opts.durations;
    this.log = opts.log || (() => {});
    this.msPerSec = opts.msPerSec || 1000;
    const s = this.cfg.get('vq', {}) || {};
    this.S = {
      queue: (Array.isArray(s.queue) ? s.queue : []).filter(e => e && e.path).map(e => this.entry(e)),
      loop: LOOPS.includes(s.loop) ? s.loop : 'off', shuffle: !!s.shuffle, stopAfter: !!s.stopAfter, removePlayed: !!s.removePlayed, clearAtEnd: !!s.clearAtEnd,
      picSecs: Math.min(PIC_MAX, Math.max(PIC_MIN, Math.round(+s.picSecs) || 10)), speed: SPEEDS.includes(+s.speed) ? +s.speed : 1,
      gap: GAPS.includes(+s.gap) ? +s.gap : 0, placeLong: s.placeLong !== false,
    };
    this.places = this.cfg.get('vplaces', {}) || {};      // long videos: where they were stopped { path: seconds }
    this.sleepAt = 0; this.sleepMinutes = 0; this.sleepEnd = false; this.sleepTimer = null;
    this.gapUntil = 0; this.gapTimer = null;
    this.undoSnap = null;
    this.schedRun = null; this.schedN = 0; this.ver = { sched: 0 }; this.schedSoon = [];
    this.index = Number.isInteger(s.index) && s.index >= 0 && s.index < this.S.queue.length ? s.index : (this.S.queue.length ? 0 : -1);
    this.playing = false; this.paused = false; this.black = false; this.blackPos = 0;
    this.seq = 0; this.startAt = 0; this.pos = 0; this.dur = 0;
    this.playedIds = new Set();
    this.failN = 0; this.failSaid = {};     // items that did not play, one after the other (an item that opens starts the count again) · what was said about each
    this.picTimer = null; this.posTimer = null; this.qv = 1;
    // the Library's lists (like the audio player): Favourites, Recently played, Most played — cfg "vh"
    const h = this.cfg.get('vh', {}) || {};
    this.H = { favs: Array.isArray(h.favs) ? h.favs.filter(x => x && x.path) : [], recent: Array.isArray(h.recent) ? h.recent.filter(x => x && x.path) : [],
      counts: h.counts && typeof h.counts === 'object' ? h.counts : {} };
    this.hv = 1;
    this.tv.queue = this;
    this.tv.on('finished', () => this.ended(this.seq));
    this.tv.on('opened', (seq) => this.opened(seq));
    this.tv.on('failed', (seq, why) => this.failed(seq, why));
  }
  // a queue entry: { id, kind: video | picture | url, path (a file, or the link), name, ext, start }
  entry(e) {
    const p = String(e.path);
    const url = isUrl(p);
    const kind = url ? 'url' : e.kind === 'picture' || media.isImage(p) ? 'picture' : 'video';
    // yt: the YouTube video's id · d: its length · live: a live stream (YouTube links) · wait: a YouTube download that is not saved yet (a place in the queue)
    const wait = !!e.wait && !url;
    return { id: e.id || newId(), kind, path: p, name: String(e.name || (url ? p : path.basename(p, path.extname(p)))), ext: url || e.yt ? 'YT' : path.extname(p).slice(1).toUpperCase(),
      start: kind === 'video' && e.start > 0 ? Math.round(e.start * 10) / 10 : 0, ...(e.yt ? { yt: String(e.yt) } : {}), ...(e.d > 0 ? { d: +e.d } : {}), ...(url && e.live ? { live: true } : {}),
      ...(wait ? { wait: true, pct: 0 } : {}), ...(e.sched ? { sched: e.sched } : {}) };
  }
  // the YouTube tool's download of a queue place: its progress, and the saved file takes the place
  jobUpdate(j) {
    let ch = false;
    for (const e of this.S.queue.filter(x => x.wait && x.yt === j.id)) {
      if ((j.state === 'done' || j.state === 'moving') && j.file) {
        delete e.wait; delete e.pct; e.path = j.file; e.ext = path.extname(j.file).slice(1).toUpperCase(); e.kind = 'video';
        this.durations.want([j.file]); ch = true; this.save();
      } else if (j.state === 'error') {
        this.drop([e.id]); this.toast(`“${e.name}” was not saved: ${j.error}`, true); ch = true; this.save();
      } else if (e.pct !== (j.pct || 0)) { e.pct = j.pct || 0; ch = true; }
    }
    if (ch) this.changed(false);
  }
  // a YouTube download that waited on the Pi reached its save folder (or went on to the NAS): the queue, the saved
  // playlists and the Library's lists follow the file to its new place (the one before is gone)
  pathMoved(from, to) {
    from = String(from || ''); to = String(to || '');
    if (!from || !to || from === to) return false;
    const move = (list) => { let n = 0; for (const x of list) if (x && x.path === from) { x.path = to; n++; } return n; };
    const q = move(this.S.queue);
    if (this.undoSnap) move(this.undoSnap.queue);
    if (this.places[from] !== undefined) { this.places[to] = this.places[from]; delete this.places[from]; this.cfg.set({ vplaces: this.places }); }
    const lists = this.playlists();
    const p = lists.reduce((n, l) => n + move(l.items), 0);
    if (p) this.cfg.set({ vplaylists: lists });
    let h = move(this.H.favs) + move(this.H.recent);
    if (this.H.counts[from]) { this.H.counts[to] = { ...this.H.counts[from], path: to }; delete this.H.counts[from]; h++; }
    if (h) this.saveHistory();
    if (q) { this.durations.want([to]); this.changed(); } else if (p) this.emit('change');
    return !!(q || p || h);
  }
  cur() { return this.index >= 0 ? this.S.queue[this.index] || null : null; }

  // ---- the Library's lists: Favourites, Recently played (newest first), Most played ----
  static itemOf(e) { return { path: String(e.path), kind: e.kind === 'url' ? 'url' : e.kind === 'picture' ? 'picture' : 'video', name: String(e.name || '').slice(0, 200) }; }
  saveHistory() { this.hv++; this.cfg.set({ vh: this.H }); this.emit('change'); }
  remember(e) {
    const it = VideoPlayer.itemOf(e), now = Date.now();
    this.H.recent = [{ ...it, at: now }, ...this.H.recent.filter(x => x.path !== it.path)].slice(0, 100);
    const c = this.H.counts[it.path] || { n: 0 };
    this.H.counts[it.path] = { ...it, n: (c.n || 0) + 1, last: now };
    const keys = Object.keys(this.H.counts);
    if (keys.length > 500) { keys.sort((a, b) => (this.H.counts[a].last || 0) - (this.H.counts[b].last || 0)); for (const k of keys.slice(0, keys.length - 500)) delete this.H.counts[k]; }
    this.saveHistory();
  }
  isFav(p) { return this.H.favs.some(x => x.path === p); }
  setFav(e, on) {
    const it = VideoPlayer.itemOf(e), was = this.isFav(it.path);
    if (on === undefined) on = !was;
    if (on === was) return on;
    this.H.favs = on ? [...this.H.favs, it] : this.H.favs.filter(x => x.path !== it.path);
    this.saveHistory();
    return on;
  }
  history(name) {
    if (name === 'favs') return this.H.favs.slice();
    if (name === 'recent') return this.H.recent.slice();
    if (name === 'most') return Object.values(this.H.counts).filter(x => x && x.path && x.n > 0).sort((a, b) => b.n - a.n || (b.last || 0) - (a.last || 0)).slice(0, 100);
    return [];
  }
  forget(name, paths) {
    const drop = new Set((Array.isArray(paths) ? paths : []).map(String)), all = !paths;
    if (name === 'favs') this.H.favs = all ? [] : this.H.favs.filter(x => !drop.has(x.path));
    else if (name === 'recent') this.H.recent = all ? [] : this.H.recent.filter(x => !drop.has(x.path));
    else if (name === 'most') { if (all) this.H.counts = {}; else for (const p of drop) delete this.H.counts[p]; }
    else return false;
    this.saveHistory();
    return true;
  }
  // a message for every open page (and the answer of the request that caused it)
  toast(msg, error = false) { this.lastToast = String(msg || ''); this.emit('toast', { msg: this.lastToast, error: !!error }); }
  said(fallback = '') { return { ok: true, msg: this.lastToast || fallback }; }
  active() { const o = this.tv.opts(); return !!(o.enabled && o.mode === 'queue'); }
  start() {
    this.posTimer = setInterval(() => this.pollPosition().catch(() => {}), 1000);
    this.posTimer.unref?.();
    if (this.resumeOnBoot) this.resumeAtBoot();
  }
  close() { clearTimeout(this.picTimer); clearInterval(this.posTimer); clearInterval(this.resumeTimer); clearTimeout(this.sleepTimer); clearTimeout(this.gapTimer); clearTimeout(this.schedEndTimer); }

  // ---- the last played mode after power-on (Settings › TV screen › When the Pi is switched on) ----
  // what plays now is kept (cfg "vresume": the item and its place, every 15 s while a video plays); Stop / Pause / the
  // end of the queue clear it. Switched on again with "Last played mode" in the Video player: after the start screen,
  // that item plays on from its place.
  keepResume(force = false) {
    const e = this.cur(), on = this.playing && !this.paused && !this.black && e;
    const r = on ? { id: e.id, pos: e.kind === 'video' ? Math.max(0, Math.round(this.pos || 0)) : 0 } : null;
    const was = this.cfg.get('vresume', null);
    if (!force && JSON.stringify(r) === JSON.stringify(was)) return;
    if (!force && r && was && r.id === was.id && Math.abs(r.pos - was.pos) < 15) return;
    this.cfg.set({ vresume: r });
  }
  resumeAtBoot() {
    const r = this.cfg.get('vresume', null), o = this.tv.opts();
    if (!r || o.bootMode !== 'last' || !o.enabled || o.mode !== 'queue' || this.tv.uptime() >= 300) return;
    const i = this.S.queue.findIndex(e => e.id === r.id);
    if (i < 0) return;
    let tries = 0;
    this.resumeTimer = setInterval(() => {
      if (++tries > 900 || this.playing) return clearInterval(this.resumeTimer);       // (15 minutes at most; something was played meanwhile)
      if (this.tv.starting()) return;                                                 // after the start screen
      clearInterval(this.resumeTimer);
      if (!this.active() || this.S.queue[i] !== this.S.queue.find(e => e.id === r.id)) return;
      this.log(`video: switched on — the last played: “${this.S.queue[i].name}”${r.pos ? ` from ${Math.floor(r.pos / 60)}:${String(r.pos % 60).padStart(2, '0')}` : ''}`);
      this.play(i, r.pos).catch((e) => this.log(`video: ${e.message}`));
    }, this.resumeTick || 1000);
    this.resumeTimer.unref?.();
  }

  // ---- what Tv shows ----
  current() {
    if (!this.playing) return null;
    const e = this.cur();
    if (!e) return null;
    if (this.black || this.gapUntil) return { black: true };
    // start: where it is now — the same as its start point until it plays; shown again (mpv started again, the TV
    // plugged in again, back from another tab or a TV Scheduler time) it carries on from there. A live stream, or a
    // link whose length is not known: as it comes
    const from = e.kind === 'url' && (e.live || !(this.dur > 0)) ? this.startAt : this.pos;
    return { file: e.path, name: e.name, kind: e.kind === 'url' ? 'url' : e.kind, seq: this.seq, start: from, speed: this.S.speed, paused: this.paused,
      loop: this.S.loop === 'one' && !this.sleepEnd && !e.sched && e.kind === 'video' };
  }
  changed(save = true) { this.qv++; if (save) this.save(); this.keepResume(); this.emit('change'); }
  save() {
    // (scheduled videos are not kept: they come back at their time; a download's place is: the download starts again)
    const keep = this.S.queue.filter(e => !e.sched), cur = this.cur();
    const run = this.schedRun, back = cur && cur.sched && run && run.interrupted ? keep.findIndex(e => e.id === run.interrupted) : -1;
    const index = cur && !cur.sched ? keep.indexOf(cur) : back >= 0 ? back : Math.min(this.index, keep.length - 1);
    this.cfg.set({ vq: { queue: keep.map(e => ({ id: e.id, kind: e.kind, path: e.path, name: e.name, start: e.start, ...(e.yt ? { yt: e.yt } : {}), ...(e.d ? { d: e.d } : {}), ...(e.wait ? { wait: true } : {}) })), index,
      loop: this.S.loop, shuffle: this.S.shuffle, stopAfter: this.S.stopAfter, removePlayed: this.S.removePlayed, clearAtEnd: this.S.clearAtEnd, picSecs: this.S.picSecs, speed: this.S.speed,
      gap: this.S.gap, placeLong: this.S.placeLong } });
  }
  state() {
    const e = this.cur();
    return { active: this.active(), playing: this.playing, paused: this.paused, black: this.black, index: this.index, curId: e ? e.id : '', kind: e ? e.kind : '',
      pos: Math.round(this.pos * 10) / 10, dur: Math.round(this.dur * 10) / 10, speed: this.S.speed, loop: this.S.loop, shuffle: this.S.shuffle, stopAfter: this.S.stopAfter,
      removePlayed: this.S.removePlayed, clearAtEnd: this.S.clearAtEnd, picSecs: this.S.picSecs, qv: this.qv, count: this.S.queue.length,
      fav: e ? this.isFav(e.path) : false, hv: this.hv,
      gap: this.S.gap, placeLong: this.S.placeLong, gapLeft: this.gapUntil ? Math.max(0, Math.ceil((this.gapUntil - Date.now()) / 1000)) : 0,
      sleep: this.sleepEnd ? 'end' : this.sleepAt ? Math.max(0, Math.round((this.sleepAt - Date.now()) / 1000)) : 0,
      sleepSetting: this.sleepEnd ? 'end' : this.sleepAt ? this.sleepMinutes : 0,
      undo: !!this.undoSnap, sched: this.schedRun ? { name: this.schedRun.name, time: this.schedRun.time } : null, soon: this.schedSoon, schv: this.ver.sched,
      // lines: the picture the TV gets now (720 = 720p; 0: not known yet) · ytq: the YouTube quality on the TV (one setting)
      lines: this.lines || 0, ytq: this.tv.opts ? this.tv.opts().ytQuality : 1080 };
  }
  list() {
    return { ok: true, qv: this.qv, index: this.index, items: this.S.queue.map(e => ({ ...e, dur: e.kind === 'video' && !e.wait ? this.durations.get(e.path) || 0 : e.d || 0 })) };
  }

  // ---- playing ----
  async ensureActive() {
    if (this.active()) return;
    await this.tv.set({ enabled: true, mode: 'queue' });
  }
  // auto: the queue goes on by itself (the end of a gap, of a schedule): the TV is not switched to the queue when it
  // shows something else by now — the item plays when the queue is on the TV again
  async play(i, from, auto = false) {
    const e = this.S.queue[i];
    if (!e) return false;
    // something that is not part of the scheduled videos playing now: the schedule is over (its other videos leave)
    if (this.schedRun && !(e.sched && e.sched.run === this.schedRun.id)) { this.schedEnd(); i = this.S.queue.indexOf(e); if (i < 0) return false; }
    if (e.wait) { this.toast(`“${e.name}” is still being saved (${e.pct || 0}%)`, true); return false; }
    if (!auto) { await this.ensureActive(); this.tv.endStart(); }
    clearTimeout(this.picTimer); clearTimeout(this.gapTimer); this.gapUntil = 0;
    if (this.playing && this.cur() !== e) this.rememberPlace();
    const place = from === undefined && !e.start && e.kind === 'video' && this.S.placeLong ? Math.round(+this.places[e.path] || 0) : 0;
    this.index = i; this.playing = true; this.paused = false; this.black = false; this.posId = e.id;
    this.startAt = e.kind === 'video' && from > 0 ? from : place || e.start || 0;
    if (place) this.toast(`“${e.name}” carries on from ${Math.floor(place / 60)}:${String(place % 60).padStart(2, '0')} — where it was stopped`); this.pos = this.startAt; this.lines = 0; this.dur = e.kind === 'video' ? this.durations.get(e.path) || 0 : 0;
    this.seq++; this.playedIds.add(e.id);
    this.remember(e);
    if (e.kind === 'video') this.durations.want([e.path]);
    this.changed();
    await this.tv.apply();
    return true;
  }
  // the screen opened the item: a picture's time starts now
  opened(seq) {
    if (seq !== this.seq) return;
    const e = this.cur();
    this.failN = 0; if (e) delete this.failSaid[e.id];
    if (e && e.kind === 'picture') this.armPicture();
  }
  armPicture() {
    clearTimeout(this.picTimer);
    const e = this.cur();
    if (!this.playing || this.paused || this.black || !e || e.kind !== 'picture') return;
    const seq = this.seq;
    this.picTimer = setTimeout(() => this.ended(seq), this.S.picSecs * this.msPerSec);
    this.picTimer.unref?.();
  }
  // the queue's item is what the TV shows now (not another tab, a TV Scheduler time, the start screen, the TV off)
  onTv() { const c = this.tv.cur; return !!(c && c.queue && c.seq === this.seq && this.tv.screen.queueFile); }
  // the item played to its end (a video's end, a picture's time) — while the TV shows something else the queue
  // waits: it does not go on (and take the TV back) by itself
  ended(seq) {
    if (seq !== this.seq || !this.playing || this.black || !this.onTv()) return;
    this.advance(false).catch((e) => this.log(`video: ${e.stack || e}`));
  }
  // the item did not open, or stopped with an error (a file that is gone or damaged, a link that does not play):
  // the pages say so and the queue goes on with its next item, like Next (nothing is removed, its place is kept) —
  // a scheduled video the schedule's way. Once everything in the queue failed in a row, the queue stops
  failed(seq, why) {
    const e = this.cur();
    if (seq !== this.seq || !this.playing || this.black || !e) return;
    const last = !e.sched && ++this.failN >= this.S.queue.filter(x => !x.wait).length;
    // (said once for an item, until it plays again: a queue that loops, a scheduled live stream that has not started
    // yet and is tried again every 30 seconds)
    if (last || this.failSaid[e.id] !== why) {
      this.failSaid[e.id] = why;
      this.toast(`“${e.name}” could not be played: ${why}${last ? ' — stopped: nothing in the queue plays' : ''}`, true);
      this.log(`video: “${e.name}” could not be played — ${why}`);
    }
    if (last) { this.failN = 0; this.failSaid = {}; }
    // (shuffle with loop off: it was the last one of the round — the end of the queue, not a new round as with Next)
    const over = !e.sched && this.S.shuffle && this.S.loop !== 'all' && !this.S.queue.some(x => !x.wait && !this.playedIds.has(x.id));
    if (over) this.playedIds = new Set();
    (last || over ? this.stop() : this.advance(!e.sched, false, true)).catch((x) => this.log(`video: ${x.stack || x}`));
  }
  pickNext(manual, back = false) {
    const all = this.S.queue, e = this.cur();
    // a place still being downloaded is skipped (it plays when it is saved and its turn comes again)
    const q = all.filter(x => !x.wait || x === e), n = q.length;
    if (!n) return null;
    const at = q.indexOf(e);
    if (back) return at > 0 ? q[at - 1] : (this.S.loop === 'all' ? q[n - 1] : q[0]);
    if (!manual && this.S.loop === 'one' && e) return e;
    if (this.S.shuffle) {
      let pool = q.filter(x => !this.playedIds.has(x.id));
      if (!pool.length) {
        if (!manual && this.S.loop !== 'all') return null;
        this.playedIds = new Set(e ? [e.id] : []);
        pool = q.filter(x => !e || x.id !== e.id);
        if (!pool.length) pool = q.slice();
      }
      return pool[Math.floor(Math.random() * pool.length)];
    }
    const i = at + 1;
    if (at >= 0 && i < n) return q[i];
    if (at < 0) {                      // the playing one is gone: the next one after its place
      const after = all.slice(Math.max(0, this.index)).find(x => !x.wait);
      if (after) return after;
    }
    return this.S.loop === 'all' ? q[0] : null;
  }
  // manual: Next / Previous pressed (nothing is removed, Stop after does not apply)
  // failed: the item did not play (see failed) — a scheduled live stream is then tried again
  async advance(manual, back = false, failed = false) {
    if (this.schedRun && (manual || !this.sleepEnd)) { const r = await this.schedAdvance(manual, back, failed); if (r !== null) return r; }
    const fin = this.cur();
    if (!manual && fin) this.forgetPlace(fin);           // played to its end: from the start next time
    let nxt = this.pickNext(manual, back);
    if (!nxt) this.playedIds = new Set();                // the end of the queue (shuffle: everything has played): Play starts a new round
    if (!manual && this.S.removePlayed && fin && this.S.loop !== 'one') this.drop([fin.id]);
    if (nxt && !this.S.queue.includes(nxt)) nxt = null;  // (loop all + Remove played: the last one left has played and is gone — the end)
    if (!manual && (this.S.stopAfter || this.sleepEnd)) {
      if (this.sleepEnd) this.toast('Sleep timer: stopped after the video');
      this.sleepEnd = false;
      this.index = nxt ? this.S.queue.indexOf(nxt) : (this.S.queue.length ? 0 : -1);
      return this.stop();
    }
    if (!nxt) {
      if (!manual && this.S.clearAtEnd) { this.S.queue = []; this.index = -1; }
      else if (!manual) this.index = this.S.queue.length ? 0 : -1;
      return this.stop();
    }
    if (!manual && this.S.gap > 0 && nxt !== fin) return this.startGap(nxt);
    return this.play(this.S.queue.indexOf(nxt));
  }
  async next() { if (!this.S.queue.length) return false; if (!this.playing) return this.play(Math.max(0, Math.min(this.index + 1, this.S.queue.length - 1))); return this.advance(true); }
  async prev() {
    if (!this.S.queue.length) return false;
    // a video that has played for a few seconds starts again; a quick second press goes to the one before
    if (this.playing && this.cur() && this.cur().kind === 'video' && this.pos > 3) { this.forgetPlace(this.cur()); return this.play(this.index, 0); }
    return this.playing ? this.advance(true, true) : this.play(Math.max(0, this.index - 1));
  }
  async stop() {
    clearTimeout(this.picTimer); clearTimeout(this.gapTimer); this.gapUntil = 0;
    if (this.playing) this.rememberPlace();
    this.playing = false; this.paused = false; this.black = false; this.pos = 0; this.seq++;
    if (this.schedRun) this.schedEnd();
    this.changed();
    await this.tv.apply();
    return true;
  }
  async setPaused(on) {
    if (!this.playing) return on ? false : this.S.queue.length ? this.play(Math.max(0, this.index)) : false;
    if (this.gapUntil) return on ? false : this.play(this.index);          // Play during the gap: the next one now
    if (this.black) return false;
    this.paused = !!on;
    // (while the TV shows something else — another tab's video, a TV Scheduler time — that is not paused, moved or made
    // faster: the queue's item takes it over when it is on the TV again, see current)
    if (this.onTv()) await this.tv.screen.setPause(this.paused).catch(() => {});
    if (this.paused) clearTimeout(this.picTimer); else this.armPicture();
    this.changed(false);
    return true;
  }
  togglePause() { return this.playing && !this.gapUntil ? this.setPaused(!this.paused) : this.setPaused(false); }
  async seek(s) {
    if (!this.playing || this.black || !this.cur() || this.cur().kind !== 'video') return false;
    const to = Math.max(0, this.dur > 0 ? Math.min(+s || 0, this.dur) : +s || 0);
    if (this.onTv()) await this.tv.screen.seekTo(to);
    this.pos = to; this.changed(false);
    return true;
  }
  async jump(d) { return this.seek((this.pos || 0) + (+d || 0)); }
  async setSpeed(x) {
    const v = SPEEDS.includes(+x) ? +x : null;
    if (!v) return false;
    this.S.speed = v;
    if (this.onTv()) await this.tv.screen.setSpeed(v).catch(() => {});
    this.changed();
    return true;
  }
  // black: the TV goes dark, the place in the video is kept; again: it carries on from there
  async toggleBlack() {
    if (!this.playing) return false;
    if (!this.black) { this.blackPos = this.pos; this.black = true; clearTimeout(this.picTimer); }
    else { this.black = false; this.startAt = this.blackPos; this.pos = this.blackPos; this.seq++; }
    this.changed(false);
    await this.tv.apply();
    return true;
  }
  // the YouTube quality on the TV changed (Settings › YouTube, the queue row's menu, the YouTube link's tab): a YouTube
  // video the queue plays now opens again in it — an ordinary video at its place, a live stream at the live point
  async reopenStream() {
    const e = this.cur();
    if (!this.playing || this.black || this.gapUntil || !e || e.kind !== 'url' || !/youtu/i.test(e.path) || !(this.tv.cur && this.tv.cur.queue)) return false;
    this.startAt = e.live || !(this.dur > 0) ? 0 : Math.floor(this.pos);
    this.pos = this.startAt; this.lines = 0; this.seq++;
    this.changed(false);
    await this.tv.apply();
    return true;
  }
  async pollPosition() {
    const e = this.cur();
    if (!this.playing || this.black || this.gapUntil || !e || e.kind === 'picture' || !this.tv.cur || !this.tv.cur.shown || !this.tv.screen.running()) return;
    // (only while the queue's item is what the screen plays: another tab's video has its own place and length)
    if (!this.onTv()) return;
    const seq = this.seq;
    const p = await this.tv.screen.position();
    if (!p || this.seq !== seq || !this.onTv()) return;
    this.pos = p.pos; this.lines = p.lines || 0;
    if (p.dur > 0) { this.dur = p.dur; if (e.kind === 'video') this.durations.set(e.path, p.dur); }
    this.keepResume();          // (written every 15 s of the video)
  }

  // ---- the queue ----
  // entries: [{ path, kind?, name?, start? }]; how: end | next | now (after the playing one, and play it)
  async add(list, how = 'end') {
    const fresh = list.filter(e => e && e.path).map(e => this.entry(e));
    if (!fresh.length) return { ok: false, error: 'Nothing to add' };
    const q = this.S.queue;
    let at = q.length;
    if (how === 'next' || how === 'now') at = this.index >= 0 && (this.playing || how === 'now') ? this.index + 1 : q.length;
    q.splice(at, 0, ...fresh);
    if (this.index < 0) this.index = 0;
    this.durations.want(fresh.filter(e => e.kind === 'video').map(e => e.path));
    this.changed();
    if (how === 'now') await this.play(at);
    return { ok: true, added: fresh.length, ids: fresh.map(e => e.id) };
  }
  // youtube links typed or pasted (many at once) → entries
  youtubeEntries(text) {
    const out = [];
    for (const p of parseYouTube(String(text || ''))) out.push({ kind: 'url', path: p.kind === 'video' ? `https://www.youtube.com/watch?v=${p.id}` : `https://www.youtube.com/playlist?list=${p.id}`, name: p.kind === 'video' ? 'YouTube video' : 'YouTube playlist' });
    return out;
  }
  indexOfId(id) { return this.S.queue.findIndex(e => e.id === id); }
  drop(ids) {
    const set = new Set(ids), cur = this.cur();
    const before = this.S.queue.length;
    const earlier = this.S.queue.slice(0, Math.max(0, this.index)).filter(e => set.has(e.id)).length;
    this.S.queue = this.S.queue.filter(e => !set.has(e.id));
    if (this.S.queue.length === before) return 0;
    if (cur && set.has(cur.id)) {
      // the playing one is removed: the screen goes on with the one that took its place (or stops) — its place moved
      // up by the ones removed before it
      this.index = Math.min(this.index - earlier, this.S.queue.length - 1);
      this.removedPlaying = true;
    } else this.index = cur ? this.S.queue.indexOf(cur) : Math.min(this.index, this.S.queue.length - 1);
    if (!this.S.queue.length) this.index = -1;
    return before - this.S.queue.length;
  }
  async remove(ids) {
    const earlier = this.undoSnap;
    if (ids.length) this.snap();                    // (Undo puts it back — only the last removal)
    const wasPlaying = this.cur() && ids.includes(this.cur().id) && this.playing;
    this.removedPlaying = false;
    const n = this.drop(ids);
    if (!n) { this.undoSnap = earlier; return { ok: false, error: 'Not in the queue' }; }      // (nothing went: the last real removal can still be undone)
    this.changed();
    if (wasPlaying) {
      // (a place that is still being downloaded can't play: the next one that can — none: the screen stops)
      const i = this.index < 0 ? -1 : this.S.queue.findIndex((e, k) => k >= this.index && !e.wait);
      if (i >= 0) await this.play(i); else await this.stop();
    }
    return { ok: true, removed: n };
  }
  move(ids, to) {
    const set = new Set(ids), q = this.S.queue, cur = this.cur();
    const moving = q.filter(e => set.has(e.id));
    if (!moving.length) return { ok: false, error: 'Not in the queue' };
    const before = q.slice(0, Math.max(0, Math.min(to, q.length))).filter(e => !set.has(e.id));
    const after = q.slice(Math.max(0, Math.min(to, q.length))).filter(e => !set.has(e.id));
    this.S.queue = [...before, ...moving, ...after];
    this.index = cur ? this.S.queue.indexOf(cur) : this.index;
    this.changed();
    return { ok: true };
  }
  async clear() {
    if (this.S.queue.length) this.snap();
    if (this.schedRun) this.schedEnd();
    this.S.queue = []; this.index = -1;
    const was = this.playing;
    this.changed();
    if (was) await this.stop();
    return { ok: true };
  }
  setStart(id, s) {
    const e = this.S.queue.find(x => x.id === id);
    if (!e || e.kind !== 'video') return { ok: false, error: 'Only a video has a start point' };
    e.start = Math.max(0, Math.round((+s || 0) * 10) / 10);
    this.changed();
    return { ok: true };
  }
  option(k, v) {
    const S = this.S;
    if (k === 'loop') {
      if (!LOOPS.includes(v)) return { ok: false, error: 'unknown setting' };
      S.loop = v;
      // "loop one" is mpv's own loop of the file: switched on or off while the video plays, without a break
      this.updateScreenLoop();
    }
    else if (k === 'gap') { if (!GAPS.includes(+v)) return { ok: false, error: 'unknown setting' }; S.gap = +v; }
    else if (k === 'placeLong') { S.placeLong = !!v; if (!v) { this.places = {}; this.cfg.set({ vplaces: {} }); } }
    else if (k === 'sleep') return this.setSleep(v);
    else if (['shuffle', 'stopAfter', 'removePlayed', 'clearAtEnd'].includes(k)) { S[k] = !!v; if (k === 'shuffle') this.playedIds = new Set(this.cur() ? [this.cur().id] : []); }
    else if (k === 'picSecs') {
      const n = Math.round(+v);
      if (!(n >= PIC_MIN && n <= PIC_MAX)) return { ok: false, error: `Type a number of seconds from ${PIC_MIN} to ${PIC_MAX}` };
      S.picSecs = n; this.armPicture();
    } else return { ok: false, error: 'unknown setting' };
    this.changed();
    return { ok: true };
  }

  // ---- long videos remember where they were stopped (Settings › Playback; 10 minutes or more) ----
  rememberPlace() {
    const e = this.cur();
    if (!this.S.placeLong || !e || e.kind !== 'video' || e.sched || e.id !== this.posId) return;
    const d = this.dur || this.durations.get(e.path) || 0, p = Math.round(this.pos || 0);
    if (d < LONG) return;
    if (p > 30 && p < d - 30) this.places[e.path] = p;
    else if (this.places[e.path] === undefined) return;
    else delete this.places[e.path];
    const keys = Object.keys(this.places);
    if (keys.length > 300) delete this.places[keys[0]];
    this.cfg.set({ vplaces: this.places });
  }
  forgetPlace(e) {
    if (!e || this.places[e.path] === undefined) return;
    delete this.places[e.path]; this.cfg.set({ vplaces: this.places });
  }

  // ---- Between videos: N seconds of black, then the next one (Play starts it at once) ----
  async startGap(nxt) {
    clearTimeout(this.picTimer);
    this.index = this.S.queue.indexOf(nxt); this.gapUntil = Date.now() + this.S.gap * 1000; this.seq++;
    this.pos = nxt.kind === 'video' ? nxt.start || (this.S.placeLong && this.places[nxt.path]) || 0 : 0;
    this.dur = nxt.kind === 'video' ? this.durations.get(nxt.path) || 0 : 0;
    const seq = this.seq;
    this.changed();
    await this.tv.apply();
    clearTimeout(this.gapTimer);
    this.gapTimer = setTimeout(() => { if (this.seq === seq && this.gapUntil) this.play(this.index, undefined, true).catch((e) => this.log(`video: ${e.message}`)); }, this.S.gap * this.msPerSec);
    this.gapTimer.unref?.();
    return true;
  }

  // ---- the sleep timer: minutes, or "end" (after the video that plays now) ----
  updateScreenLoop() {
    const item = this.current();
    if (item?.kind === 'video' && this.onTv()) this.tv.screen.setLoop?.(item.loop);      // (not another tab's video: it keeps its own loop)
  }
  setSleep(v) {
    if (v !== 'end' && !(+v >= 0 && +v <= 600)) return { ok: false, error: 'unknown setting' };
    clearTimeout(this.sleepTimer); this.sleepAt = 0; this.sleepEnd = false;
    if (v === 'end') this.sleepEnd = true;
    else {
      const m = +v;
      if (m > 0) {
        this.sleepMinutes = m;
        this.sleepAt = Date.now() + m * 60000;
        this.sleepTimer = setTimeout(() => {
          this.sleepAt = 0;
          if (this.playing) { this.log('video: sleep timer — stopped'); this.toast('Sleep timer: stopped'); this.stop().catch(() => {}); } else this.changed(false);
        }, m * 60 * this.msPerSec);
        this.sleepTimer.unref?.();
      }
    }
    this.updateScreenLoop();
    this.changed(false);
    return { ok: true };
  }

  // ---- undo the last removal (one item, several, clear, duplicates, played ones) ----
  snap() { this.undoSnap = { queue: this.S.queue.filter(e => !e.sched).map(e => ({ ...e })), index: this.index }; }
  async undo() {
    const u = this.undoSnap;
    if (!u) return { ok: false, error: 'Nothing to undo' };
    const cur = this.cur(), have = new Set(this.S.queue.map(e => e.id));
    // what was added since stays too (after the restored list)
    const restored = u.queue.map(e => this.S.queue.find(x => x.id === e.id) || e);
    const ids = new Set(restored.map(e => e.id));
    const replacingCurrent = !!cur && !!u.replacements?.has(cur.id);
    this.S.queue = [...restored, ...this.S.queue.filter(e => !ids.has(e.id) && !u.replacements?.has(e.id))];
    this.index = cur && !replacingCurrent ? this.S.queue.indexOf(cur) : Math.min(u.index, this.S.queue.length - 1);
    if (this.index < 0 && this.S.queue.length) this.index = 0;
    this.undoSnap = null;
    if (replacingCurrent && this.playing) {
      if (this.paused || !this.cur()) await this.stop();
      else await this.play(this.index);
    }
    const back = restored.filter(e => !have.has(e.id)).length;
    this.changed();
    return { ok: true, msg: back ? `Put back ${back === 1 ? '1 item' : back + ' items'}` : 'The queue is as it was' };
  }

  // ---- queue tools (⋯) ----
  tool(name) {
    const q = this.S.queue, cur = this.cur();
    if (!q.length) return { ok: false, error: 'The queue is empty' };
    if (name === 'dedupe' || name === 'removePlayed') {
      let drop = [];
      if (name === 'dedupe') {
        const seen = new Set(cur ? [cur.path] : []);
        for (const e of q) { if (e === cur) continue; if (seen.has(e.path)) drop.push(e.id); else seen.add(e.path); }
      } else drop = this.index > 0 ? q.slice(0, this.index).filter(e => !e.sched).map(e => e.id) : [];
      if (!drop.length) return { ok: true, msg: name === 'dedupe' ? 'No duplicates in the queue' : 'Nothing has played before this one' };
      this.snap();
      this.drop(drop); this.changed();
      return { ok: true, undo: true, msg: `${drop.length === 1 ? '1 item' : drop.length + ' items'} taken out — Undo puts ${drop.length === 1 ? 'it' : 'them'} back` };
    }
    const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
    let ord;
    if (name === 'shuffleOnce') {
      const rest = q.filter(e => !(cur && this.playing && e === cur));
      for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
      ord = cur && this.playing ? [cur, ...rest] : rest;
    } else if (name === 'sortName') ord = [...q].sort(byName);
    else if (name === 'sortFolder') ord = [...q].sort((a, b) => (a.kind === 'url') - (b.kind === 'url') || path.dirname(a.path).localeCompare(path.dirname(b.path), undefined, { numeric: true, sensitivity: 'base' }) || byName(a, b));
    else if (name === 'reverse') ord = [...q].reverse();
    else return { ok: false, error: 'unknown tool' };
    this.S.queue = ord;
    this.index = cur ? ord.indexOf(cur) : Math.min(this.index, ord.length - 1);
    this.changed();
    return { ok: true, msg: { shuffleOnce: cur && this.playing ? 'Queue shuffled — the playing one stays first' : 'Queue shuffled', sortName: 'Queue sorted by name', sortFolder: 'Queue sorted by folder', reverse: 'Queue order reversed' }[name] };
  }

  // ---- playlists: the queue saved under a name (cfg "vplaylists"; in the backup with the settings) ----
  playlists() { const l = this.cfg.get('vplaylists', []); return Array.isArray(l) ? l.filter(p => p && p.name && Array.isArray(p.items)) : []; }
  plList() { return { ok: true, items: this.playlists().map(p => ({ name: p.name, count: p.items.length, at: p.at || 0, first: (p.items[0] || {}).name || '' })) }; }
  plSave(name, ids) {
    name = String(name || '').trim().slice(0, 80);
    if (!name) return { ok: false, error: 'Type a name for the playlist' };
    const pick = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
    const items = this.S.queue.filter(e => !e.wait && !e.sched && (!pick || pick.has(e.id)))
      .map(e => ({ path: e.path, kind: e.kind, name: e.name, ...(e.start ? { start: e.start } : {}), ...(e.yt ? { yt: e.yt } : {}), ...(e.d ? { d: e.d } : {}) }));
    if (!items.length) return { ok: false, error: 'The queue is empty' };
    const was = this.playlists().some(p => p.name.toLowerCase() === name.toLowerCase());
    const list = this.playlists().filter(p => p.name.toLowerCase() !== name.toLowerCase());
    list.push({ name, items, at: Date.now() });
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    this.cfg.set({ vplaylists: list });
    this.emit('change');
    return { ok: true, msg: `${was ? 'Replaced' : 'Saved'} the playlist “${name}” (${items.length === 1 ? '1 item' : items.length + ' items'})` };
  }
  async plLoad(name, how = 'end') {
    const p = this.playlists().find(x => x.name === String(name || ''));
    if (!p) return { ok: false, error: 'That playlist was not found' };
    if (!p.items.length) return { ok: false, error: 'That playlist is empty' };
    if (how === 'replace') {
      const was = this.playing && !this.paused;
      this.snap();
      const replacement = p.items.map(e => ({ ...e, id: newId() }));
      this.undoSnap.replacements = new Set(replacement.map(e => e.id));
      if (this.schedRun) this.schedEnd();
      if (this.playing) await this.stop();
      this.S.queue = []; this.index = -1;
      const r = await this.add(replacement, 'end');
      if (r.ok && was) await this.play(0);
      return { ...r, msg: `The queue is now the playlist “${p.name}”${this.undoSnap ? ' — Undo puts the old queue back' : ''}` };
    }
    const r = await this.add(p.items, ['next', 'now'].includes(how) ? how : 'end');
    return { ...r, msg: `Added the playlist “${p.name}” (${p.items.length === 1 ? '1 item' : p.items.length + ' items'})${how === 'next' ? ' after the playing one' : ''}` };
  }
  plDelete(name) {
    const list = this.playlists(), p = list.find(x => x.name === String(name || ''));
    if (!p) return { ok: false, error: 'That playlist was not found' };
    this.cfg.set({ vplaylists: list.filter(x => x !== p) }); this.emit('change');
    return { ok: true, msg: `Deleted the playlist “${p.name}”` };
  }
  plRename(name, to) {
    to = String(to || '').trim().slice(0, 80);
    const list = this.playlists(), p = list.find(x => x.name === String(name || ''));
    if (!p) return { ok: false, error: 'That playlist was not found' };
    if (!to) return { ok: false, error: 'Type a name for the playlist' };
    if (list.some(x => x !== p && x.name.toLowerCase() === to.toLowerCase())) return { ok: false, error: `There is already a playlist “${to}”` };
    p.name = to; this.cfg.set({ vplaylists: list }); this.emit('change');
    return { ok: true, msg: `Renamed to “${to}”` };
  }

  // ---- the Scheduler: videos at set times (scheduler.js, the same as the audio player's, decides when) ----
  // At its time the scheduled videos go in the queue after the playing one (amber on the page) and play; each leaves
  // the queue when it has played. Then, as the schedule says: resume (the interrupted video, from its place), next
  // (the one after it) or stop. A video chosen meanwhile ends the schedule. An end time ("until") stops it then.
  isMainCard() { return true; }
  deviceLabel() { return ''; }
  async schedulePlay(item, label = '', { endIn = 0 } = {}) {
    const title = String(item.name || '') || 'Scheduled videos';
    const list = [];
    for (const s of Array.isArray(item.songs) ? item.songs : []) {
      const p = String((s && s.path) || ''); if (!p) continue;
      const live = liveLinkOf(p);
      if (live) { list.push({ path: live, kind: 'url', name: s.name || 'YouTube live', live: true }); continue; }
      if (isUrl(p)) { list.push({ path: p, kind: 'url', name: s.name || 'YouTube video' }); continue; }
      if (!fs.existsSync(p)) continue;
      list.push({ path: p, ...(s.name ? { name: s.name } : {}) });
    }
    if (!list.length) {
      this.toast(`Schedule “${title}”: none of its videos were found`, true); this.log(`schedule: “${title}” ${label} — no videos found`);
      return { ok: false, error: 'None of its videos were found' };
    }
    const endAt = endIn > 0 ? Date.now() + endIn : 0;
    let run = this.schedRun;
    const id = run ? run.id : ++this.schedN;
    const entries = list.map(e => this.entry({ ...e, sched: { run: id, name: title, time: label, ...(e.live ? { live: true } : {}) } }));
    this.ver.sched++;
    if (run) {        // another schedule while scheduled videos play: its videos follow them
      const last = Math.max(...this.S.queue.map((e, k) => (e.sched && e.sched.run === run.id ? k : -1)));
      this.S.queue.splice(last + 1, 0, ...entries);
      this.changed(); this.toast(`Scheduled ${label}: “${title}” plays after the scheduled videos`);
      return { ok: true };
    }
    const cur = this.cur();
    run = this.schedRun = {
      id, name: title, time: label, after: ['resume', 'next', 'stop'].includes(item.after) ? item.after : 'resume',
      interrupted: cur && !cur.sched ? cur.id : null, pos: cur && cur.kind === 'video' && this.playing ? Math.round(this.pos || 0) : 0,
      wasPlaying: this.playing && !this.paused, endAt,
    };
    const at = this.index >= 0 ? this.index + (this.playing ? 1 : 0) : 0;
    this.S.queue.splice(at, 0, ...entries);
    if (!this.playing && this.index >= at) this.index += entries.length;
    const until = endAt ? new Date(endAt).toTimeString().slice(0, 5) : '';
    this.log(`schedule: “${title}” ${label} — ${entries.length} video(s)${until ? ` until ${until}` : ''}`);
    this.toast(`Scheduled ${label}: “${title}”${until ? ` until ${until}` : ''}`);
    clearTimeout(this.schedEndTimer);
    if (endAt) {
      this.schedEndTimer = setTimeout(() => {
        if (this.schedRun !== run) return;
        this.toast(`Schedule “${title}” ended at ${until}`); this.log(`schedule: “${title}” — its end time (${until})`);
        this.schedFinish(true).catch((e) => this.log(`schedule: ${e.message}`));
      }, Math.max(0, endAt - Date.now()));
      this.schedEndTimer.unref?.();
    }
    await this.play(at);
    return { ok: true };
  }
  // a scheduled video ended (or Next / Previous): the next scheduled one, or what the schedule says afterwards.
  // null: the playing one is not a scheduled one (the queue goes on as usual)
  async schedAdvance(manual, back, failed = false) {
    const run = this.schedRun, fin = this.cur();
    if (!fin || !fin.sched || fin.sched.run !== run.id) return null;
    if (back) return this.play(this.index, 0);
    // a live stream that stopped before its end time: tried again in 30 seconds (black meanwhile) — without an end
    // time: one that did not play (not on yet, the internet away), until it does
    if (!manual && fin.sched.live && (run.endAt ? Date.now() < run.endAt - 5000 : failed)) {
      this.gapUntil = Date.now() + 30000; this.seq++;
      const seq = this.seq;
      this.changed(false); await this.tv.apply();
      clearTimeout(this.gapTimer);
      this.gapTimer = setTimeout(() => { if (this.seq === seq && this.gapUntil && this.schedRun === run) this.play(this.index, 0, true).catch(() => {}); }, 30 * this.msPerSec);
      this.gapTimer.unref?.();
      return true;
    }
    const rest = this.S.queue.filter(e => e.sched && e.sched.run === run.id && e !== fin);
    this.drop([fin.id]);
    if (rest.length) return this.play(this.S.queue.indexOf(rest[0]));
    return this.schedFinish();
  }
  // the scheduled videos leave the queue (no "afterwards")
  schedEnd() {
    const run = this.schedRun; if (!run) return;
    clearTimeout(this.schedEndTimer); this.schedRun = null;
    const ids = this.S.queue.filter(e => e.sched && e.sched.run === run.id).map(e => e.id);
    if (ids.length) this.drop(ids);
    this.ver.sched++;
    this.changed();
    return run;
  }
  // the schedule is over: then what it says — resume · next · stop (nothing was playing before: stop)
  // (auto: at its end time — see play)
  async schedFinish(auto = false) {
    const held = auto && this.paused;             // (paused by hand when its end time came: nothing starts by itself)
    const run = this.schedEnd(); if (!run) return false;
    clearTimeout(this.gapTimer); this.gapUntil = 0;
    const i = run.interrupted ? this.indexOfId(run.interrupted) : -1;
    if (run.after === 'stop' || !run.wasPlaying || held) { if (i >= 0) this.index = i; return this.stop(); }
    if (run.after === 'next') {
      let j = i >= 0 ? i + 1 : this.index;
      while (j >= 0 && j < this.S.queue.length && this.S.queue[j].wait) j++;       // (still being downloaded: passed over, as with Next)
      if (j >= 0 && j < this.S.queue.length) return this.play(j, undefined, auto);
      if (i >= 0) this.index = i;
      return this.stop();
    }
    if (i >= 0) return this.play(i, run.pos > 0 ? run.pos : 0, auto);
    return this.stop();
  }
  async schedStop() { if (!this.schedRun) return false; await this.schedFinish(); return true; }
}

module.exports = { VideoPlayer, LOOPS, SPEEDS, GAPS, PIC_MIN, PIC_MAX };

