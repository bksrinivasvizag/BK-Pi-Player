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
const { parseYouTube } = require('./util');

const LOOPS = ['off', 'all', 'one'];
const PIC_MIN = 1, PIC_MAX = 3600;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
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
    };
    this.index = Number.isInteger(s.index) && s.index >= 0 && s.index < this.S.queue.length ? s.index : (this.S.queue.length ? 0 : -1);
    this.playing = false; this.paused = false; this.black = false; this.blackPos = 0;
    this.seq = 0; this.startAt = 0; this.pos = 0; this.dur = 0;
    this.playedIds = new Set();
    this.picTimer = null; this.posTimer = null; this.qv = 1;
    // the Library's lists (like the audio player): Favourites, Recently played, Most played — cfg "vh"
    const h = this.cfg.get('vh', {}) || {};
    this.H = { favs: Array.isArray(h.favs) ? h.favs.filter(x => x && x.path) : [], recent: Array.isArray(h.recent) ? h.recent.filter(x => x && x.path) : [],
      counts: h.counts && typeof h.counts === 'object' ? h.counts : {} };
    this.hv = 1;
    this.tv.queue = this;
    this.tv.on('finished', () => this.ended(this.seq));
    this.tv.on('opened', (seq) => this.opened(seq));
  }
  // a queue entry: { id, kind: video | picture | url, path (a file, or the link), name, ext, start }
  entry(e) {
    const p = String(e.path);
    const url = isUrl(p);
    const kind = url ? 'url' : e.kind === 'picture' || media.isImage(p) ? 'picture' : 'video';
    // yt: the YouTube video's id · d: its length (YouTube links) · wait: a YouTube download that is not saved yet (a place in the queue)
    const wait = !!e.wait && !url;
    return { id: e.id || newId(), kind, path: p, name: String(e.name || (url ? p : path.basename(p, path.extname(p)))), ext: url || e.yt ? 'YT' : path.extname(p).slice(1).toUpperCase(),
      start: kind === 'video' && e.start > 0 ? Math.round(e.start * 10) / 10 : 0, ...(e.yt ? { yt: String(e.yt) } : {}), ...(e.d > 0 ? { d: +e.d } : {}),
      ...(wait ? { wait: true, pct: 0 } : {}) };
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
  close() { clearTimeout(this.picTimer); clearInterval(this.posTimer); clearInterval(this.resumeTimer); }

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
    if (this.black) return { black: true };
    return { file: e.path, name: e.name, kind: e.kind === 'url' ? 'url' : e.kind, seq: this.seq, start: this.startAt, speed: this.S.speed, paused: this.paused,
      loop: this.S.loop === 'one' && e.kind === 'video' };
  }
  changed(save = true) { this.qv++; if (save) this.save(); this.keepResume(); this.emit('change'); }
  save() {
    this.cfg.set({ vq: { queue: this.S.queue.filter(e => !e.wait).map(e => ({ id: e.id, kind: e.kind, path: e.path, name: e.name, start: e.start, ...(e.yt ? { yt: e.yt } : {}), ...(e.d ? { d: e.d } : {}) })), index: this.index,
      loop: this.S.loop, shuffle: this.S.shuffle, stopAfter: this.S.stopAfter, removePlayed: this.S.removePlayed, clearAtEnd: this.S.clearAtEnd, picSecs: this.S.picSecs, speed: this.S.speed } });
  }
  state() {
    const e = this.cur();
    return { active: this.active(), playing: this.playing, paused: this.paused, black: this.black, index: this.index, curId: e ? e.id : '', kind: e ? e.kind : '',
      pos: Math.round(this.pos * 10) / 10, dur: Math.round(this.dur * 10) / 10, speed: this.S.speed, loop: this.S.loop, shuffle: this.S.shuffle, stopAfter: this.S.stopAfter,
      removePlayed: this.S.removePlayed, clearAtEnd: this.S.clearAtEnd, picSecs: this.S.picSecs, qv: this.qv, count: this.S.queue.length,
      fav: e ? this.isFav(e.path) : false, hv: this.hv };
  }
  list() {
    return { ok: true, qv: this.qv, index: this.index, items: this.S.queue.map(e => ({ ...e, dur: e.kind === 'video' && !e.wait ? this.durations.get(e.path) || 0 : e.d || 0 })) };
  }

  // ---- playing ----
  async ensureActive() {
    if (this.active()) return;
    await this.tv.set({ enabled: true, mode: 'queue' });
  }
  async play(i, from = 0) {
    const e = this.S.queue[i];
    if (!e) return false;
    if (e.wait) { this.toast(`“${e.name}” is still being saved (${e.pct || 0}%)`, true); return false; }
    await this.ensureActive();
    this.tv.endStart();
    clearTimeout(this.picTimer);
    this.index = i; this.playing = true; this.paused = false; this.black = false;
    this.startAt = e.kind === 'video' && from > 0 ? from : e.start || 0; this.pos = this.startAt; this.dur = e.kind === 'video' ? this.durations.get(e.path) || 0 : 0;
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
  // the item played to its end (a video's end, a picture's time)
  ended(seq) {
    if (seq !== this.seq || !this.playing || this.black) return;
    this.advance(false).catch((e) => this.log(`video: ${e.stack || e}`));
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
  async advance(manual, back = false) {
    const fin = this.cur();
    const nxt = this.pickNext(manual, back);
    if (!manual && this.S.removePlayed && fin && this.S.loop !== 'one') this.drop([fin.id]);
    if (!manual && this.S.stopAfter) {
      this.index = nxt ? this.S.queue.indexOf(nxt) : (this.S.queue.length ? 0 : -1);
      return this.stop();
    }
    if (!nxt) {
      if (!manual && this.S.clearAtEnd) { this.S.queue = []; this.index = -1; }
      else if (!manual) this.index = this.S.queue.length ? 0 : -1;
      return this.stop();
    }
    return this.play(this.S.queue.indexOf(nxt));
  }
  async next() { if (!this.S.queue.length) return false; if (!this.playing) return this.play(Math.max(0, Math.min(this.index + 1, this.S.queue.length - 1))); return this.advance(true); }
  async prev() {
    if (!this.S.queue.length) return false;
    // a video that has played for a few seconds starts again; a quick second press goes to the one before
    if (this.playing && this.cur() && this.cur().kind === 'video' && this.pos > 3) return this.play(this.index);
    return this.playing ? this.advance(true, true) : this.play(Math.max(0, this.index - 1));
  }
  async stop() {
    clearTimeout(this.picTimer);
    this.playing = false; this.paused = false; this.black = false; this.pos = 0; this.seq++;
    this.changed();
    await this.tv.apply();
    return true;
  }
  async setPaused(on) {
    if (!this.playing) return on ? false : this.S.queue.length ? this.play(Math.max(0, this.index)) : false;
    if (this.black) return false;
    this.paused = !!on;
    await this.tv.screen.setPause(this.paused).catch(() => {});
    if (this.paused) clearTimeout(this.picTimer); else this.armPicture();
    this.changed(false);
    return true;
  }
  togglePause() { return this.playing ? this.setPaused(!this.paused) : this.setPaused(false); }
  async seek(s) {
    if (!this.playing || this.black || !this.cur() || this.cur().kind !== 'video') return false;
    const to = Math.max(0, this.dur > 0 ? Math.min(+s || 0, this.dur) : +s || 0);
    await this.tv.screen.seekTo(to);
    this.pos = to; this.changed(false);
    return true;
  }
  async jump(d) { return this.seek((this.pos || 0) + (+d || 0)); }
  async setSpeed(x) {
    const v = SPEEDS.includes(+x) ? +x : null;
    if (!v) return false;
    this.S.speed = v;
    await this.tv.screen.setSpeed(v).catch(() => {});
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
  async pollPosition() {
    const e = this.cur();
    if (!this.playing || this.black || !e || e.kind === 'picture' || !this.tv.cur || !this.tv.cur.shown || !this.tv.screen.running()) return;
    const p = await this.tv.screen.position();
    if (!p) return;
    this.pos = p.pos;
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
    this.S.queue = this.S.queue.filter(e => !set.has(e.id));
    if (this.S.queue.length === before) return 0;
    if (cur && set.has(cur.id)) {
      // the playing one is removed: the screen goes on with the one that took its place (or stops)
      this.index = Math.min(this.index, this.S.queue.length - 1);
      this.removedPlaying = true;
    } else this.index = cur ? this.S.queue.indexOf(cur) : Math.min(this.index, this.S.queue.length - 1);
    if (!this.S.queue.length) this.index = -1;
    return before - this.S.queue.length;
  }
  async remove(ids) {
    const wasPlaying = this.cur() && ids.includes(this.cur().id) && this.playing;
    this.removedPlaying = false;
    const n = this.drop(ids);
    if (!n) return { ok: false, error: 'Not in the queue' };
    this.changed();
    if (wasPlaying) { if (this.S.queue.length && this.index >= 0) await this.play(this.index); else await this.stop(); }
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
      if (this.playing && this.cur() && this.cur().kind === 'video' && !this.black) this.tv.screen.setLoop?.(v === 'one');
    }
    else if (['shuffle', 'stopAfter', 'removePlayed', 'clearAtEnd'].includes(k)) { S[k] = !!v; if (k === 'shuffle') this.playedIds = new Set(this.cur() ? [this.cur().id] : []); }
    else if (k === 'picSecs') {
      const n = Math.round(+v);
      if (!(n >= PIC_MIN && n <= PIC_MAX)) return { ok: false, error: `Type a number of seconds from ${PIC_MIN} to ${PIC_MAX}` };
      S.picSecs = n; this.armPicture();
    } else return { ok: false, error: 'unknown setting' };
    this.changed();
    return { ok: true };
  }
}

module.exports = { VideoPlayer, LOOPS, SPEEDS, PIC_MIN, PIC_MAX };

