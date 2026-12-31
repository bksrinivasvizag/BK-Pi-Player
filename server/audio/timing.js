// The audio player's timing rules, ported from the BK Audio Player (Windows, commit 2e2d6b3) to the Pi: play only part of
// a song, wait / stop after a song, an entry that plays at a set time, folders in the queue (one entry that plays some
// of a folder's songs each turn, for a length of time or until a time of day), the Long-songs rule, the Play log texts.
// These are methods of Player (installed by install(Player) at the end of player.js); the rules run here on the Pi,
// the pages only show what the player reports.
//
// Queue entry fields (saved with the queue as `queueTiming`, and in playlists):
//   song    cut (seconds ≥ 5; -1 = always the whole song) · a wait after it, one of three kinds: waitAfter (seconds of
//           silence) | waitUntil ('HH:MM': silence until that time of day) | waitNext (true: silence until the next entry
//           with a set time, which then plays) · waitFill (with a wait: the folder whose music plays in it — see gap-fill.js) ·
//           stopAfter (stop after it) · playAt (epoch ms: it plays at that time; the songs below it play after it — the
//           queue plays up to it, then there is silence until its time) · gapFill (with playAt: the folder whose music fills
//           that silence, '' none) · atPass (with playAt: “Fill with songs” — the songs below it play until its time: the
//           queue passes it over, and it cuts in)
//   folder  kind 'folder', folder (path), fo (its own options | null: the defaults) · playFor (seconds) | playUntil ('HH:MM')
//           · the waits · stopAfter · playAt; runtime only: pfOn, pfUsed, pfEnd, finfo
//   folder songs (runtime only, never saved): ff { g: the turn's number, entry: the folder entry }
const fq = require('./folder-queue');
const path = require('path');
const { fmtTime } = require('./util');

const FO_DEFAULTS = fq.DEFAULTS;
const FADE_TIMES = [1, 2, 3, 5, 8, 10, 15, 20, 30];
const END_LATE = 2 * 60000;                       // “End at a specific time”: later than this at its start — its time is cancelled
const TL_EST = 240, TL_HOURS = 6;                 // a song whose length is not known: about 4 minutes; the Timeline looks 6 hours ahead
const pad = (n) => String(n).padStart(2, '0');
const isFolderEntry = (t) => !!t && t.kind === 'folder';
const hmOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const num = (v, lo, hi, d) => { const n = Math.round(+v); return n >= lo ? Math.min(hi, n) : d; };
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// a wait after a song (or a folder): for a length of time, until a time of day, or until the next set time
const hasWait = (t) => !!t && (t.waitAfter > 0 || !!t.waitUntil || !!t.waitNext);
const dropWait = (t) => { delete t.waitAfter; delete t.waitUntil; delete t.waitNext; };      // (waitFill: gone with the wait, setTiming)
// a set time (“play at” / “end at”) is done with, or cancelled
const atClear = (t) => { delete t.playAt; delete t.endAt; delete t.atPass; delete t.gapFill; };
// a song or a folder that waits for an entry with a set time above it
const atBehind = (t) => !t.playAt && !t.ff && !t.sched && !t.fill;
// how long a song of d seconds plays by the clock, start to end: without the silence at its ends that is skipped (v: { a, b }
// as trimOf gives it | null — see trimStart / trimTick), at the playing speed
const clockSecs = (d, v, speed = 1) => {
  const from = v && v.a ? Math.max(0, v.a - 0.12) : 0, to = v && v.b && d >= 8 ? d - v.b + 0.3 : d;
  return Math.max(0, to - from) / Math.max(0.5, Math.min(2, +speed || 1));
};
// 'HH:MM' | HHMM (a number, as an .m3u8 #BKTIMING line gives it: 0730 → 730, 00:00 → 0) → 'HH:MM' | ''
const hmOfWu = (v) => {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) v = String(v).padStart(4, '0').replace(/^(\d\d)(\d\d)$/, '$1:$2');
  return HM_RE.test(String(v || '')) ? String(v) : '';
};

const M = {
  // ======================= clock, fade length =======================
  fadeNow() { return this.S.fadeChoice || this.S.fadeLen; },
  clockFmt(ms, secs = false) {
    const d = new Date(ms), h = d.getHours(), m = pad(d.getMinutes()), x = secs ? ':' + pad(d.getSeconds()) : '';
    return this.S.clock12 ? `${h % 12 || 12}:${m}${x} ${h < 12 ? 'AM' : 'PM'}` : `${pad(h)}:${m}${x}`;
  },
  // 'HH:MM' (as the Scheduler gives it) → as the player shows times
  hmShow(hm) {
    if (!this.S.clock12 || !/^\d\d:\d\d$/.test(hm || '')) return hm || '';
    const [h, m] = hm.split(':').map(Number);
    return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
  },
  atLabel(ms) { const d = new Date(ms), today = new Date(); return `${d.toDateString() === today.toDateString() ? '' : 'tomorrow '}${this.clockFmt(ms)}`; },
  setClock12(on) { this.S.clock12 = !!on; this.settingsChanged(); this.ver.queue++; return this.S.clock12; },
  setFadeNow(secs) {
    const s = +secs;
    if (!FADE_TIMES.includes(s)) return false;
    this.S.fadeChoice = s === this.S.fadeLen ? 0 : s;
    this.toast(`Fade-out: ${s} s${s === this.S.fadeLen ? ' (the default)' : ''}`);
    this.settingsChanged();
    return true;
  },
  setLongCut(v) {
    const r = this.S.longCut || {};
    this.S.longCut = { on: v.on === undefined ? !!r.on : !!v.on, over: num(v.over === undefined ? r.over : v.over, 1, 600, 10), play: num(v.play === undefined ? r.play : v.play, 1, 600, 3) };
    this.cutFor = null;
    this.ver.queue++; this.settingsChanged();
    return this.S.longCut;
  },

  // ======================= play only part of a song =======================
  // The part counts from the song's start — or from where it starts, when that is further on (a long song resumed).
  // Without its own choice: its folder's option (Each song at most N min), then the Long-songs rule. Scheduled songs
  // and live streams always play as they are.
  cutRule(t) {
    if (!t || isFolderEntry(t) || t.live || t.sched || t.asched) return null;
    if (t.cut === -1) return null;
    if (t.cut > 0) return { secs: t.cut, why: 'its own setting' };
    if (t.ff) { const o = this.foOf(t.ff.entry); return o.cut === 'cut' ? { secs: o.cutMin * 60, why: `the folder “${t.ff.entry.name}”` } : null; }
    const r = this.S.longCut, d = this.dur(t);
    if (r && r.on && d > r.over * 60) return { secs: r.play * 60, why: 'Settings › Long songs' };
    return null;
  },
  // a part shorter than the song (else it simply plays to its end)
  cutPart(t) { const r = this.cutRule(t), d = this.dur(t); return r && !(d > 0 && d <= r.secs + 1) ? r : null; },
  // (not while a schedule waits for this song to end — Scheduler › “When its time comes”: softWait)
  wantLoop() { const t = this.S.queue[this.S.current]; return this.S.loopMode === 'one' && !(this.S.sleep && this.S.sleep.mode === 'end') && !(t && t.sched) && !(this.softList && this.softList.length); },
  // every position report of the playing song
  cutTick(c) {
    const t = this.S.queue[this.S.current];
    if (!t || !this.playing || this.fading || this.cutting) return;
    const r = this.cutRule(t); if (!r) return;
    if (this.cutFor !== t) { this.cutFor = t; this.cutSkip = false; this.cutBase = c > r.secs - 2 ? c : 0; }
    if (this.cutSkip) return;
    const end = this.cutBase + r.secs, d = this.main.state.duration;
    if (d > 0 && d <= end + 1) return;                     // it ends by itself first
    const F = Math.max(0.5, Math.min(this.fadeNow(), r.secs / 4));
    if (c < end - F) return;
    this.cutting = t;
    this.fadeOut(F, () => {
      const was = this.cutting; this.cutting = null;
      if (was !== t || this.S.queue[this.S.current] !== t) return;
      if (this.wantLoop()) { this.main.seek(this.cutBase); this.main.play(); this.applyVolume(); return; }   // (Loop one: the part again)
      this.onEnded(true);
    });
  },
  // the user moved past the end of the part: this time it plays on
  cutSeek(s) {
    const t = this.S.queue[this.S.current], r = this.cutRule(t);
    if (r && this.cutFor === t && !this.cutting && s >= this.cutBase + r.secs - 1) this.cutSkip = true;
  },
  // seconds of the playing song still to play (to its end, or the end of its part)
  curLeft() {
    const c = this.S.queue[this.S.current]; if (!c) return 0;
    const L = this.tlLen(c);
    return L.live ? 0 : Math.max(0, (L.part && this.cutFor === c ? this.cutBase : 0) + L.secs - this.pos);
  },
  // the engine paused: a fade towards "the next thing" (a part's end, a folder's time) stops — nothing else is started
  onMainPaused() {
    if (this.ownPause) return;
    if (this.cutting) { this.cutting = null; this.cancelFade(); }
    if (this.pfEnding) { if (this.fadeTimer) this.cancelFade(); this.pfEnding = false; }
  },
  // the fade button: while a part fades out, it stops there (instead of going on to the next song)
  fadeButton() {
    if (this.cutting) { this.cutting = null; this.changed(); return; }
    // (music fills a silence: it fades out, and the wait is over — a set time still counts)
    if (!this.playing && this.gapUntil > Date.now() && (this.gapMus.on() || this.gapMus.busy())) {
      const w = this.gapWall; this.gapMus.end(this.fadeNow(), 'faded out by hand'); this.clearGap(); this.stopped = true;
      this.toast(w && w.playAt ? `The music was faded out — “${w.name}” still plays at ${this.atLabel(w.playAt)}` : 'The music was faded out — press Play for the next song');
      return;
    }
    this.fadeOut(this.fadeNow());
  },

  // ======================= a folder entry plays for a length of time / until a time of day =======================
  // until a time of day: its end is the next time it is that time — if that is more than 12 hours away, the time has
  // passed (it plays its usual songs)
  puEnd(hm, from = Date.now()) {
    if (!/^\d\d:\d\d$/.test(hm || '')) return 0;
    const [h, m] = hm.split(':').map(Number), d = new Date(from); d.setHours(h, m, 0, 0);
    let at = d.getTime(); if (at <= from) at += 86400000;
    return at - from <= 12 * 3600000 ? at : 0;
  },
  pfTimed(e) { return !!(e && (e.playFor || e.playUntil)); },
  pfRemain(e) { return e.playUntil ? (e.pfEnd ? (e.pfEnd - Date.now()) / 1000 : 0) : e.playFor - (e.pfUsed || 0); },
  pfWords(e) { return e.playUntil ? `until ${this.hmShow(e.playUntil)}` : `for ${fmtTime(e.playFor)}`; },
  // its turn is on and time is left
  pfLeft(e) { return !!(e && e.pfOn && this.pfTimed(e) && this.pfRemain(e) > 2); },
  // Its songs play for that long: when the songs of its turn have played and time is left, more are picked (its own number
  // of songs doesn't limit it); at the time the song playing fades out and the queue goes on (or what "after it" says).
  pfTick(c) {
    const cur = this.S.queue[this.S.current], e = cur && cur.ff && cur.ff.entry;
    if (!e || !e.pfOn || !this.pfTimed(e) || !this.playing || this.fading) { this.pfLast = cur; this.pfPos = c; return; }
    if (this.pfLast === cur) { const d = c - this.pfPos; if (d > 0 && d < 1.5) e.pfUsed = (e.pfUsed || 0) + d; }
    this.pfLast = cur; this.pfPos = c;
    const F = Math.max(0.5, Math.min(this.fadeNow(), 4));
    if (this.pfEnding || this.pfRemain(e) > F) return;
    this.pfEnding = true;
    this.fadeOut(F, () => { this.pfEnding = false; this.pfDone(e, cur); });
  },
  pfDone(e, c) {
    const S = this.S;
    e.pfOn = false; e.pfUsed = 0;
    if (S.queue[S.current] !== c || !c.ff) return;
    // the other songs of its turn leave; then on as when a folder's songs have played
    const g = c.ff.g;
    S.queue = S.queue.filter(t => t === c || !(t.ff && t.ff.g === g));
    S.current = S.queue.indexOf(c);
    this.toast(`“${e.name}” has played ${this.pfWords(e)}`);
    this.plogClose(`faded out — folder “${e.name}” played ${this.pfWords(e)}`);
    this.plog(`📁 Folder “${e.name}” — played ${this.pfWords(e)} (its time)`);
    this.ver.queue++;
    this.onEnded(true);
  },

  // ======================= folders in the queue =======================
  // the options of a folder entry: its own over the defaults (Settings › Folders in the queue) over the built-in ones
  foDefaults() { const d = this.folders && this.folders.defaults ? this.folders.defaults() : this.S.folderDefaults; return { ...FO_DEFAULTS, ...(d || {}) }; },
  foOf(t) { return { ...this.foDefaults(), ...((t && t.fo) || {}) }; },
  foWords(o) {
    const how = o.how === 'all' ? 'all songs' : o.how === 'time' ? `${o.min} min of songs` : `${o.n} song${o.n === 1 ? '' : 's'}`;
    return `${how} ${o.order === 'name' ? 'by name' : 'at random'}${o.cut === 'cut' ? `, each at most ${o.cutMin} min` : ''}${o.rep === 'fresh' ? ', may repeat' : ''}${!o.sub ? ', no subfolders' : ''}`;
  },
  folderSongsOf(e) { return this.S.queue.filter(t => t.ff && t.ff.entry === e); },
  // the last song of a folder that says "stop" after its songs has ended: stop there (its songs leave the queue)
  folderThenStop(was) {
    const S = this.S, fe = S.queue[was];
    if (!(fe && fe.ff && this.foOf(fe.ff.entry).then === 'stop' && !this.pfLeft(fe.ff.entry) && !S.queue.some((t, k) => k > was && t.ff && t.ff.g === fe.ff.g))) return false;
    this.stop(); this.dropFolderGroup(fe.ff.g); S.current = -1; this.stood = fe.ff.entry; this.needsLoad = null; this.ver.queue++; this.saveSoon(); this.changed();
    this.toast(`“${fe.ff.entry.name}” has played — stopped`);
    return true;
  },
  dropFolderGroup(g) {
    const S = this.S, cur = S.queue[S.current];
    const gone = S.queue.filter(t => t.ff && t.ff.g === g);
    if (!gone.length) return;
    S.queue = S.queue.filter(t => !(t.ff && t.ff.g === g));
    S.current = cur ? S.queue.indexOf(cur) : -1;
    this.ver.queue++;
  },
  // the music moves to entry i: the songs of the folder that was playing leave the queue (→ i's new place)
  folderLeave(i) {
    const S = this.S, cur = S.queue[S.current], target = S.queue[i];
    if (!cur || !cur.ff || (target && target.ff && target.ff.g === cur.ff.g)) return i;
    this.dropFolderGroup(cur.ff.g);
    return S.queue.indexOf(target);
  },
  // the picked songs of a folder entry as tracks: { ok, tracks, played, total, round, long, secs } or { ok: false, error, done }
  async pickFolder(e) {
    if (!this.folders) return { ok: false, error: 'Folders in the queue are not available here' };
    try {
      if (this.folders.pickTracks) return await this.folders.pickTracks(e.folder, e.fo);
      const r = await this.folders.pick(e.folder, e.fo);
      if (r && r.ok) r.tracks = await this.tracksFor(r.paths);
      return r;
    } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  },
  // a folder entry's turn: its songs go in under it and the first plays. Nothing to play (the folder can't be read, every
  // song played with "pass over"): the queue goes on after it
  async playFolderEntry(i, { autoplay = true, auto = false } = {}, tries = 0) {
    const S = this.S, e = S.queue[i]; if (!isFolderEntry(e)) return;
    const attempt = ++this.folderAttempt;
    // its songs from before leave (the music isn't on them: playIndex took care of that)
    for (const g of new Set(this.folderSongsOf(e).map(t => t.ff.g))) { const c = S.queue[S.current]; if (!(c && c.ff && c.ff.g === g)) this.dropFolderGroup(g); }
    i = S.queue.indexOf(e);
    const pa = this.attempt;
    this.folderOpen = autoplay ? { e, attempt, pa } : null;                // (player.js, opening)
    const r = await this.pickFolder(e);
    if (attempt !== this.folderAttempt || pa !== this.attempt) return;     // (stopped, or something else played, meanwhile)
    this.folderOpen = null;
    i = S.queue.indexOf(e);
    // (removed while its songs were being picked: the queue goes on after the song that ended)
    if (i < 0) { if (auto && S.current >= 0 && !this.playing && !this.loading && !this.schedRun && !this.phone && !this.gapUntil) this.atGoOn(S.current); return; }
    this.shuffleDone.add(e);
    if (!r || !r.ok || !r.tracks || !r.tracks.length) {
      e.pfOn = false;
      this.toast((r && r.error) || `Nothing to play in “${e.name}”`, true);
      if (r && r.done) e.finfo = { ...(e.finfo || {}), done: true };
      else if (r && r.error) e.finfo = { ...(e.finfo || {}), error: r.error };
      this.ver.queue++; this.changed();
      // the default folder (player.js: fillStart) — Loop all: it was tried again from one of its songs and still can't be
      // played: the default folder goes on, and this one is not tried again for 10 minutes
      if (!(r && r.done)) e.failAt = Date.now();
      if (auto && this.fillTry && this.queueStuck()) return;
      // the folder can't be read just now (a NAS or a pendrive away for a moment, or still waking up at start-up) and nothing
      // else is there to play: it waits as the current entry and is tried again every minute (player.js: retryLater) —
      // with a default folder, that one plays on instead (queueStuck; this folder stays in the queue)
      const away = !!(r && r.away && autoplay && !this.playing);
      const later = () => { this.stop(); S.current = S.queue.indexOf(e); this.needsLoad = { startAt: 0 }; this.ver.queue++; this.saveSoon(); this.changed(); if (!this.queueStuck()) this.retryLater(); };
      if (!auto || tries >= S.queue.length) { if (away) later(); return; }
      const was = S.current; S.current = i;
      const j = this.nextIndex(true); S.current = was;
      const w = j < 0 ? this.atWaited(i) : null;               // (silence until a set time)
      if (w) return this.atWaitFor(w);
      if (j < 0 || j === i) { if (away) { later(); return; } this.stop(); this.queueFinished(); return; }
      if (isFolderEntry(S.queue[j])) return this.playFolderEntry(j, { autoplay, auto }, tries + 1);
      return this.playIndex(j, { autoplay, auto });
    }
    e.finfo = { played: r.played, total: r.total, round: r.round, long: r.long };
    if (this.pfTimed(e) && !e.pfOn) {                                       // (a length of time / until a time: its turn starts)
      e.pfEnd = e.playUntil ? this.puEnd(e.playUntil) : 0;
      if (!e.playUntil || e.pfEnd) { e.pfOn = true; e.pfUsed = 0; }
      else this.toast(`“${e.name}”: it is past ${this.hmShow(e.playUntil)} — its usual songs play`);
    }
    const g = ++this.folderGroupN;
    const kids = r.tracks.map(t => ({ ...t, ff: { g, entry: e } }));
    S.queue.splice(i + 1, 0, ...kids);
    if (S.current > i) S.current += kids.length;
    this.queueChanged();
    const n = kids.length === 1 ? '1 song' : kids.length + ' songs', rnd = this.foOf(e).rep === 'fresh' ? '' : ' this round';
    this.plog(`📁 Folder “${e.name}” — ${n} picked${r.secs ? ` (${fmtTime(r.secs)})` : ''}${e.pfOn ? `, plays ${this.pfWords(e)}` : ''} · ${r.played} of ${r.total} played${rnd}`);
    this.toast(`“${e.name}”: ${n}${r.secs ? ` (${fmtTime(r.secs)})` : ''} · ${r.played} of ${r.total} played${rnd}`);
    return this.playIndex(i + 1, { autoplay, auto });
  },
  // a folder (a path) put in the queue as one folder entry (all its songs instead: the page asks for those with `add`)
  addFolderEntry(folder, at, onRow = false) {
    const e = typeof folder === 'string' ? fq.folderTrack(fq.line(folder, null)) : null;
    if (!e) return { ok: false, error: 'Choose a folder' };
    const r = this.addToQueue([e], at === undefined || at === null ? undefined : +at, onRow);
    return { ok: true, id: r.added[0] ? this.entryId(r.added[0]) : 0, added: r.added.length, msg: this.lastToast };
  },

  // ======================= timing of entries (the page's dialogs) =======================
  // cut: seconds ≥ 5 | -1 (always the whole song) | 0 clears · stop: true / false · the wait, one kind at a time: wait (seconds
  // ≥ 1; 0 clears every kind of wait) · waitUntil ('HH:MM'; '' clears it) · waitNext (true / false). What is left out stays as
  // it is. A wait and a stop exclude each other: if both are set, the stop wins; one set alone replaces the other.
  setTiming(list, { cut, wait, stop, waitUntil, waitNext } = {}) {
    const S = this.S;
    const items = (list || []).filter(t => t && !t.sched && !t.ff);
    if (!items.length) return { ok: false, error: 'That is not in the queue' };
    const given = (v) => v !== undefined && v !== null;
    let wu = '';
    if (given(waitUntil) && waitUntil !== '') { wu = hmOfWu(String(waitUntil)); if (!wu) return { ok: false, error: 'Type the time of day the next song plays at' }; }
    const waitGiven = given(wait) || given(waitUntil) || given(waitNext);
    for (const t of items) {
      if (given(cut) && !isFolderEntry(t)) { const c = Math.round(+cut); if (c === -1) t.cut = -1; else if (c >= 5) t.cut = Math.min(36000, c); else delete t.cut; }
      if (given(wait)) { const w = Math.round(+wait); if (w >= 1) { dropWait(t); t.waitAfter = Math.min(36000, w); } else dropWait(t); }
      if (given(waitUntil)) { if (wu) { dropWait(t); t.waitUntil = wu; } else delete t.waitUntil; }
      if (given(waitNext)) { if (waitNext) { dropWait(t); t.waitNext = true; } else delete t.waitNext; }
      if (given(stop)) { if (stop) t.stopAfter = true; else delete t.stopAfter; }
      if (hasWait(t) && t.stopAfter) { if (stop) dropWait(t); else delete t.stopAfter; }
      if (!hasWait(t)) delete t.waitFill;
    }
    if (items.includes(S.queue[S.current])) this.cutFor = null;     // (the playing song: its part counts from where it is, if that is further)
    this.queueChanged(); this.gapMus.sync();
    const who = items.length === 1 ? `“${items[0].name}”` : `${items.length} songs`, t0 = items[0];
    const bits = [];
    if (given(cut) && !isFolderEntry(t0)) bits.push(t0.cut === -1 ? 'plays to its end' : t0.cut > 0 ? `plays only ${fmtTime(t0.cut)}` : 'plays as usual');
    if (hasWait(t0)) bits.push(`${this.waitSilence(t0)} after it`); else if (t0.stopAfter) bits.push('the music stops after it');
    else if (waitGiven || given(stop)) bits.push('the next one plays at once');
    return { ok: true, msg: `${who}: ${bits.join(', ') || 'timing changed'}` };
  },
  // a folder entry plays for a time / until a time of day (forSecs | until 'HH:MM'); clear: its usual songs again
  setPlayFor(list, { forSecs, until, clear } = {}) {
    const items = (list || []).filter(t => isFolderEntry(t) && !t.ff);
    if (!items.length) return { ok: false, error: 'That is not a folder in the queue' };
    let hm = '', secs = 0;
    if (!clear) {
      if (until !== undefined && until !== null && until !== '') {
        hm = String(until);
        if (!/^\d\d:\d\d$/.test(hm) || +hm.slice(0, 2) > 23 || +hm.slice(3) > 59) return { ok: false, error: 'Type the time of day' };
      } else { secs = Math.round(+forSecs); if (!(secs >= 5)) return { ok: false, error: 'Type how long it plays — at least 5 seconds' }; secs = Math.min(36000, secs); }
    }
    for (const t of items) {
      if (clear) { delete t.playFor; delete t.playUntil; t.pfOn = false; continue; }
      if (hm) { t.playUntil = hm; delete t.playFor; } else { t.playFor = secs; delete t.playUntil; }
      if (t.pfOn) { t.pfEnd = t.playUntil ? this.puEnd(t.playUntil) : 0; if (t.playUntil && !t.pfEnd) t.pfOn = false; }   // (playing now: the new time counts)
    }
    this.queueChanged();
    const t0 = items[0];
    return { ok: true, msg: clear ? `“${t0.name}”: ${this.foWords(this.foOf(t0))} again` : `“${t0.name}” plays ${this.pfWords(t0)}` };
  },

  // ======================= play at a specific time =======================
  // t.playAt: the time (ms) this queue entry — a song or a folder — plays. It stays in its place in the queue: the songs
  // above it play until then, the songs below it play after it (see “the songs below an entry with a set time”). At its
  // time the playing song fades out and it plays (also when nothing plays then); then the queue goes on after it. A
  // schedule playing then goes first: it plays right after it.
  atWhen(hm) {
    if (!/^\d\d:\d\d$/.test(hm || '')) return 0;
    const [h, m] = hm.split(':').map(Number);
    if (h > 23 || m > 59) return 0;
    const now = new Date();
    let at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0).getTime();
    if (at <= Date.now()) at += 86400000;                  // (past today: tomorrow)
    return at;
  },
  setPlayAt(list, hm) {
    const S = this.S;
    const items = (list || []).filter(t => t && !t.sched && !t.ff);
    if (!items.length) return { ok: false, error: 'That is not in the queue' };
    if (!hm) {
      const msg = this.atOff(items);
      for (const t of items) atClear(t);
      this.queueChanged();
      this.atWaitSync();                                   // (the queue was silent until that time: it is its turn now)
      return { ok: true, msg };
    }
    const at = this.atWhen(hm);
    if (!at) return { ok: false, error: 'Choose the time' };
    const cur = S.queue[S.current];
    // (the song playing now cannot get a time: said so — not "plays at …" for a song that was left out)
    const busy = items.filter(t => t === cur && this.playing), set = items.filter(t => !busy.includes(t));
    if (!set.length) return { ok: false, error: `“${busy[0].name}” is playing now — a set time is for a song that is not playing` };
    for (const t of set) { t.playAt = at; delete t.endAt; }          // (a start time now: not “end at” any more)
    this.queueChanged();
    this.atTick();
    return { ok: true, msg: `${set.length === 1 ? `“${set[0].name}”` : `${set.length} entries`} play${set.length === 1 ? 's' : ''} at ${this.atLabel(at)}${busy.length ? ` — not “${busy[0].name}”: it is playing now` : ''}${this.atSaid(set)}` };
  },
  // (above the playing song its turn has passed: that is said)
  atOff(list) {
    const S = this.S, at = S.shuffle || S.loopMode === 'all' || this.queueEnded ? -1 : this.queueAt().at;
    const up = list.filter(t => { const i = S.queue.indexOf(t); return i >= 0 && i < at; }).length;
    if (list.length === 1) return `The set time is cancelled — ${up ? 'it stands above the playing song: drag it down, or choose Play next, if it is to play' : 'it plays in its turn'}`;
    return `The set times are cancelled — ${up ? 'those above the playing song have had their turn: drag them down, or choose Play next, if they are to play' : 'they play in their turn'}`;
  },
  atCancel(t, why) {
    if (!t || !t.playAt) return;
    const was = t.endAt ? `to end at ${this.atLabel(t.endAt)}` : this.atLabel(t.playAt);
    atClear(t); this.ver.queue++; this.saveSoon(); this.changed();
    if (why) this.toast(`“${t.name}”: ${why} (was ${was})`);
  },
  // ---- end at a specific time: t.endAt (ms) — the song ends then; its start (t.playAt, as for any set time) is that less
  // the time it plays by the clock ----
  // how long a song plays by the clock from its beginning (seconds; 0: its length is not known): its part only (“Play only
  // part of it”, with the part's own fade), without the silence that is skipped, at the playing speed
  endSecs(t) {
    const d = this.dur(t);
    if (!(d > 0)) return 0;
    const v = this.trimOf(t), speed = Math.max(0.5, Math.min(2, +this.S.speed || 1));
    const from = v && v.a ? Math.max(0, v.a - 0.12) : 0, to = v && v.b && d >= 8 ? d - v.b + 0.3 : d;
    const r = this.cutPart(t);
    if (r) { const F = Math.max(0.5, Math.min(this.fadeNow(), r.secs / 4)); if (r.secs - F < to) return Math.max(1, (r.secs - F - from) / speed + F); }
    return Math.max(1, clockSecs(d, v, speed));
  },
  // a length that is not known yet is read now (a file: ffprobe; a YouTube video: asked)
  async readLen(t) {
    try {
      if (t.yt) {
        if (this.youtube && !(this.S.ytInfo[t.yt] && this.S.ytInfo[t.yt].d)) { const r = await this.youtube.resolveVideo(t.yt), v = r && r.items && r.items[0]; if (v) this.rememberYt(v); }
      } else await this.durations.one(t.path);
    } catch {}
  },
  // t: the queue entry · hm 'HH:MM' ('' cancels) · preview: nothing is saved, only when it would start
  // → { ok, secs, start, end, startHms, endHm, tomorrow, note, msg } | { ok: false, error }
  async setEndAt(t, hm, preview = false) {
    const S = this.S, gone = { ok: false, error: 'That is not in the queue' };
    if (!t || !S.queue.includes(t) || t.ff) return gone;
    if (!hm) return this.setPlayAt([t], '');
    if (t.sched) return { ok: false, error: 'A scheduled song can’t be given a time' };
    if (isFolderEntry(t)) return { ok: false, error: '“End at” is for one song — a folder can’t be set to end at a time' };
    if (t.live) return { ok: false, error: 'A live stream has no end, so it can’t be set to end at a time' };
    if (!this.atWhen(hm)) return { ok: false, error: 'Choose the time' };
    if (t === S.queue[S.current] && this.playing) return { ok: false, error: `“${t.name}” is playing now — a set time is for a song that is not playing` };
    if (!(this.dur(t) > 0)) await this.readLen(t);
    if (this.trimFor(t)) await this.trimAsk(t);              // (Skip silence: the silence at its ends is not played)
    if (!S.queue.includes(t)) return gone;
    const secs = this.endSecs(t);
    if (!secs) return { ok: false, error: 'The length of this song can’t be read, so it can’t be set to end at a time' };
    let end = this.atWhen(hm);
    if (end - secs * 1000 <= Date.now()) end += 86400000;          // (too late for it to end today: tomorrow)
    const start = end - secs * 1000, day = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? 'today' : 'tomorrow');
    const out = { ok: true, secs: Math.round(secs * 10) / 10, start, end, startHms: `${hmOf(start)}:${pad(new Date(start).getSeconds())}`, endHm: hmOf(end), tomorrow: day(end) === 'tomorrow',
      note: `It plays for ${fmtTime(Math.round(secs))}: it starts ${day(start)} at ${this.clockFmt(start, true)} and ends ${day(end)} at ${this.clockFmt(end)}. The song playing then fades out just before. It stays in its place in the queue: the songs above it play until then, the songs below it play after it.` };
    if (preview) return out;
    t.endAt = end; t.playAt = start;
    this.queueChanged();
    this.atTick();
    return { ...out, msg: `“${t.name}” ends at ${this.atLabel(end)} — it starts at ${this.clockFmt(start, true)}${this.atSaid([t])}` };
  },
  // every second: the starts of the songs set to end at a time are kept right (the speed, Skip silence, its part or its
  // length changed) → true: one moved
  endSync() {
    let moved = false;
    for (const t of this.S.queue) {
      if (!t.endAt || !t.playAt || t.ff) continue;
      if (this.trimFor(t) && !this.trims.has(t.path)) this.trimAsk(t);
      const secs = this.endSecs(t);
      if (secs > 0 && Math.abs(t.endAt - secs * 1000 - t.playAt) > 250) { t.playAt = t.endAt - secs * 1000; moved = true; }
    }
    if (moved) { this.ver.queue++; this.saveSoon(); this.changed(); }
    return moved;
  },
  // a timed entry started by hand (or its folder's turn): its time is done with
  atStarted(t) { if (t && t.playAt && t !== this.atFiring) this.atCancel(t, 'plays now — its time is cancelled'); },
  // the entries that the queue passes over until their time (t.atPass) stay right after the song playing (after this turn's
  // folder songs)
  atKeepAhead() {
    const S = this.S, cur = S.queue[S.current]; if (!cur) return;
    const held = S.queue.filter((t, k) => t.playAt && t.atPass && k < S.current && t !== cur && !t.ff);
    if (!held.length) return;
    for (const t of held) S.queue.splice(S.queue.indexOf(t), 1);
    let at = S.queue.indexOf(cur) + 1;
    if (cur.ff) while (at < S.queue.length && S.queue[at].ff && S.queue[at].ff.g === cur.ff.g) at++;
    S.queue.splice(at, 0, ...held);
    S.current = S.queue.indexOf(cur);
  },

  // ---- the songs below an entry with a set time ----
  // They play after it: the queue plays up to it, then there is silence until its time (gapWall: the entry the silence is
  // for) — or music that fills it (gap-fill.js). A set time never moves an entry in the queue. At random (Shuffle) there is
  // no order to keep: the queue passes it over.
  // t.atPass: “Fill with songs” was chosen for it (or its time was set before version 1.6) — the songs below it play until
  // its time, then it cuts in; it stands where its time falls (atPlace).
  atBehind(t) { return atBehind(t); },
  // does the queue wait for entry i? (something stands below it)
  atHeld(i) { const S = this.S, t = S.queue[i]; return !!t && !!t.playAt && !t.atPass && !t.ff && !S.shuffle && S.queue.some((x, k) => k > i && atBehind(x)); },
  // the place of the entry ahead that the queue does not go past, or -1
  atWall(from = this.S.current) {
    const S = this.S; if (S.shuffle) return -1;
    let last = S.queue.length - 1; while (last > from && !atBehind(S.queue[last])) last--;        // (below the last song there is nothing to hold back)
    for (let i = from + 1; i < last; i++) { const t = S.queue[i]; if (t.playAt && !t.atPass && !t.ff) return i; }
    return -1;
  },
  // nothing plays before it any more: what the queue waits for then — the first entry with a set time up to that place | null
  atWaited(from = this.S.current) {
    const w = this.atWall(from);
    return w < 0 ? null : this.S.queue.slice(from + 1, w + 1).find(t => t.playAt && !t.ff) || null;
  },
  // is entry i what the queue waits for, by its place? (songs stand below it, or it stands right before such a one)
  atPlaced(i) {
    const S = this.S, e = S.queue[i]; if (!e || !e.playAt || e.ff || S.shuffle) return false;
    if (this.atHeld(i)) return true;
    const w = this.atWall(i); return w >= 0 && S.queue.slice(i + 1, w).every(t => t.playAt || t.ff);
  },
  // …or the last of the queue, that music plays until (trailE — gap-fill.js)
  atTurn(i) { const e = this.S.queue[i]; return !!e && !!e.playAt && !e.ff && (e === this.trailE || this.atPlaced(i)); },
  // the music is over for now: silence until e's time. It is the current entry (not opened yet), and atCheck starts it
  atWaitFor(e) {
    let i = this.S.queue.indexOf(e); if (i < 0) return;
    if (this.plogCur) this.plogClose(this.plogWhy || 'the queue went on');
    i = this.folderLeave(i); if (i < 0) return;
    this.fillLeave(i);
    this.stop();
    this.atWaitSet(e);
  },
  atWaitSet(e) {
    const S = this.S, id = this.entryId(e);              // (by its id: the entry may become another track meanwhile — swapEntry)
    S.current = S.queue.indexOf(e); this.needsLoad = { startAt: 0 }; this.queueEnded = false; this.stood = null;
    this.trailE = this.atPlaced(S.current) ? null : e;
    this.startGap(Math.max(0.05, (e.playAt - Date.now()) / 1000), null, () => this.atWaitOver(id), e);
  },
  // the silence is over
  atWaitOver(id) {
    const S = this.S, e = S.queue[this.entryIndex(id)]; if (!e) return;
    if (e.playAt > Date.now()) return this.atWaitSet(e);         // (not yet: the Pi's clock was set back meanwhile)
    if (e.playAt && this.atCheck(e)) return;
    // (too late for it to end at its time: it plays in its turn — which is now)
    if (S.queue.includes(e) && !this.schedRun && !this.playing && !this.loading) this.playIndex(S.queue.indexOf(e), { auto: true });
  },
  // the queue goes on after place k
  atGoOn(k) {
    const S = this.S;
    S.current = k;
    const j = this.nextIndex(true), w = j < 0 ? this.atWaited(k) : null;
    S.current = -1;
    if (j >= 0) this.playIndex(j, { auto: true }); else if (w) this.atWaitFor(w); else { this.stop(); this.needsLoad = null; this.queueFinished(); }
  },
  // while it is silent: the time was changed, or cancelled (then it is its turn now)
  atWaitSync() {
    const S = this.S, f = this.fading ? this.fadeThen : null;
    // (the music fades out for an entry that was given a later time now: the music plays on)
    if (f && f.timed && !f.who().length && f.ids.some(id => this.entryIndex(id) >= 0)) { this.cancelFade(); this.plogWhy = ''; }
    if (this.gapSync() || !(this.gapUntil > Date.now())) return;
    const e = this.gapWall, g = this.gapAfter;
    if (!e) {
      // (“wait until the next song's set time”: that time was changed to a later one)
      const x = g && g.waitNext ? this.waitNextE(g) : null;
      if (x && x.playAt - this.gapUntil > 1000) { const kept = this.gapKept, base = this.gapBase; this.startGap((x.playAt - Date.now()) / 1000, g, this.gapThen); this.gapKept = kept; this.gapBase = base; }
      return;
    }
    if (!S.queue.includes(e)) return this.clearGap();
    if (!e.playAt) { this.clearGap(); this.playIndex(S.queue.indexOf(e), { auto: true }); return; }
    if (Math.abs(e.playAt - this.gapUntil) > 250) return this.atWaitSet(e);
    // (the last of the queue, passed over until its time — “Fill with songs” — and songs stand below it now: they play)
    if (e.atPass && S.queue[S.current] === e && this.nextIndex(true, true) >= 0) { const i = S.current; this.clearGap(); this.atGoOn(i); }
  },
  // entries are about to be removed from the queue → what to do after that | null. The one it is silent for: the queue goes
  // on now · the playing song, while it fades out for a set time: the entry with that time plays all the same
  atWaitGone(list) {
    const S = this.S, e = this.gapUntil > Date.now() ? this.gapWall : null, b = this.gapNow();
    // (a wait between two songs, and it is the one that is ready: the wait goes on, for what stands next)
    if (b && list.includes(b.e)) {
      const was = this.gapWas(), p = this.phone, on = p && p.wasPlaying;
      return () => {
        if (this.schedRun || this.phone !== p) return;
        if (p) { p.wasPlaying = on; p.base = b; }
        this.gapRedo(b, was);
      };
    }
    if (!e || !list.includes(e)) {
      const f = this.fading ? this.fadeThen : null;
      return f && f.timed && list.includes(S.queue[S.current]) && f.who().some(x => !list.includes(x)) ? f : null;
    }
    const before = S.queue.slice(0, S.queue.indexOf(e));
    return () => {
      this.clearGap(); if (!S.queue.length) { if (this.fillReady()) this.queueFinished(); return; }      // (the default folder plays on)
      let k = -1; for (const t of before) k = Math.max(k, S.queue.indexOf(t));
      this.atGoOn(k);
    };
  },
  // the silence (or the music in it) before e's set time, by the forecast: seconds, and the words for it
  wallSecs(e) { return Math.round(this.buildTimeline().items.filter(y => y.kind === 'wait' && y.wall === e).reduce((a, y) => a + (y.end - y.at), 0) / 1000); },
  wallWords(e) { const f = this.gapMus.before(e); return f ? `music from “${this.gapMus.nameOf(f)}”` : 'silence'; },
  // entries were moved by hand (was: the queue before; list: what was moved; added: new songs, dropped on a place in the
  // queue) — before queueChanged. → what to do and say after it | null
  atMoved(was, list, added = false) {
    const S = this.S; this.atPlaceWas = [];              // (a new order: atPlace looks at it afresh)
    if (S.shuffle) return null;
    const old = new Map(was.map((t, i) => [t, i])), now = new Map(S.queue.map((t, i) => [t, i])), cur = S.queue[S.current];
    const curWas = cur && old.has(cur) ? old.get(cur) : -1;
    // (a song of the default folder plays: it only visits the queue — a song put below a set time above it still plays after that)
    const from = cur && cur.fill ? -1 : S.current;
    let held = null; const after = new Set();
    for (const e of S.queue) {
      if (!e.playAt || e.ff) continue;
      for (const x of S.queue) {
        if (x === cur || !atBehind(x) || now.get(x) < now.get(e)) continue;
        // (not a song that has had its turn and was only passed on the way — unless it was moved by hand itself)
        if (now.get(x) < from || (!list.includes(x) && old.has(x) && old.get(x) < curWas)) continue;
        // (it stood above it before · new songs: only those dropped right under it — “Fill with songs” is over then)
        if (old.has(x) && old.has(e) ? old.get(x) < old.get(e) : added && list.includes(x) && S.queue[now.get(list[0]) - 1] === e) { delete e.atPass; held = e; after.add(x); }
      }
    }
    if (held && cur && cur.fill && now.get(held) < now.get(cur)) {
      S.queue.splice(now.get(cur), 1); S.queue.splice(S.queue.indexOf(held), 0, cur); S.current = S.queue.indexOf(cur);
    }
    // in the silence, a song put before the one it is silent for: it plays now
    const w = this.gapUntil > Date.now() ? this.gapWall : null;
    const x = w && S.queue.find(t => atBehind(t) && now.get(t) < now.get(w) && (old.has(t) ? old.get(t) > old.get(w) : added && list.includes(t)));
    if (x) return () => { this.clearGap(); this.playIndex(S.queue.indexOf(x), { auto: true }); };
    if (!held) return null;
    return () => {
      const secs = this.wallSecs(held);
      const who = after.size === 1 ? `“${[...after][0].name}” plays` : `${after.size} entries play`;
      this.toast(`${who} after “${held.name}”${secs > 0 ? ` — ${fmtTime(secs)} of ${this.wallWords(held)} before “${held.name}”, until ${this.atLabel(held.playAt)}` : ''}`);
    };
  },
  // what a time that was just set means for the songs around it
  atSaid(set) {
    const S = this.S, e = set.find(t => t.playAt && this.atHeld(S.queue.indexOf(t)) && S.queue.indexOf(t) > S.current); if (!e) return '';
    const secs = this.wallSecs(e);
    return `. The songs below play after it${secs > 0 ? ` — ${fmtTime(secs)} of ${this.wallWords(e)} before it` : ''}`;
  },
  // songs were put into the queue below an entry with a set time: they wait for it
  atLater(list) {
    const S = this.S, from = (e) => S.queue.indexOf(e);
    const w = this.gapWall && this.gapUntil > Date.now() && from(this.gapWall) >= 0 ? from(this.gapWall) : this.atWall(); if (w < 0 || S.shuffle) return '';
    const n = list.filter(t => atBehind(t) && from(t) > w).length, e = S.queue[w]; if (!n || e.atPass) return '';
    return ` — ${list.length === 1 ? 'it plays' : n === list.length ? 'they play' : `${n} of them play`} after “${e.name}” (${this.atLabel(e.playAt)})`;
  },
  // the order was changed: which songs wait for a set time now
  atOrder() { const e = this.S.queue[this.atWall()]; return e ? `. The songs below “${e.name}” play after it (${this.atLabel(e.playAt)})` : ''; },
  // “Fill with songs”: no silence before it — the songs below it play until its time, then it cuts in. on false: they play
  // after it again
  atFill(t, on = true) {
    const S = this.S, i = S.queue.indexOf(t);
    if (i < 0 || !t.playAt || t.ff) return { ok: false, error: 'It has no set time' };
    this.atPlaceWas = [];
    if (!on) {
      delete t.atPass; this.queueChanged();
      return { ok: true, msg: `“${t.name}” keeps its place${this.atSaid([t]) || ' in the queue'}` };
    }
    if (!t.atPass && !this.atHeld(i)) return { ok: false, error: 'No songs stand below it' };
    const silent = this.gapUntil > Date.now() && this.gapWall === t;
    t.atPass = true;
    if (silent) { this.clearGap(); this.atGoOn(i); }                  // (silent now: they start)
    this.queueChanged(); this.atTick();
    return { ok: true, msg: `The songs below it play until ${this.atLabel(t.playAt)}, then “${t.name}” cuts in` };
  },

  // an entry that is passed over until its time (t.atPass) stands where it plays: right after the entry playing at that time
  // (from the timeline), so the queue reads in time order. No other entry is ever moved. true: the queue changed
  atPlace(data) {
    const S = this.S;
    const cur = S.queue[S.current], held = S.queue.filter(t => t.playAt && t.atPass && !t.ff && t !== cur).sort((a, b) => a.playAt - b.playAt || S.queue.indexOf(a) - S.queue.indexOf(b));
    if (!held.length || !data) return false;
    const starts = new Map();
    for (const x of data.items) if (x.track && !x.cont && !starts.has(x.track)) starts.set(x.track, x.at);
    const rest = S.queue.filter(t => !held.includes(t));
    const curK = cur ? rest.indexOf(cur) : -1;
    for (const e of held) {
      // the last entry (not played yet) that starts at or before its time
      let k = -1;
      for (let j = Math.max(0, curK); j < rest.length; j++) { const at = held.includes(rest[j]) ? rest[j].playAt : starts.get(rest[j]); if (at != null && at <= e.playAt + 1000) k = j; }
      if (k < 0) {                                         // nothing starts before it: before the first that has a time
        const first = rest.findIndex((x, j) => j >= Math.max(0, curK) && starts.has(x));
        k = first < 0 ? rest.length - 1 : first - 1;
      }
      let p = k + 1;
      const x = rest[k];
      if (x && (x.ff || isFolderEntry(x))) { const g = x.ff ? x.ff.g : null; while (p < rest.length && rest[p].ff && (rest[p].ff.g === g || rest[p].ff.entry === x)) p++; }   // (past a folder's songs)
      if (cur && p <= rest.indexOf(cur)) p = rest.indexOf(cur) + 1;           // (never above the song playing)
      rest.splice(p, 0, e);
    }
    if (rest.every((t, i) => t === S.queue[i])) return false;
    // (going back to an order it left a moment ago: leave it — the times would only swap them again)
    this.atPlaceWas = this.atPlaceWas.filter(o => Date.now() - o.at < 10000);
    if (this.atPlaceWas.some(o => o.q.length === rest.length && rest.every((t, i) => t === o.q[i]))) return false;
    this.atPlaceWas.push({ q: S.queue.slice(), at: Date.now() });
    S.queue = rest;
    S.current = cur ? S.queue.indexOf(cur) : -1;
    return true;
  },
  // its time has come (waited: the entry whose turn it is right now — the one it was silent for, or what comes after the
  // scheduled songs: what is due plays before it). → true: something starts
  atCheck(waited = null) {
    const S = this.S, now = Date.now();
    const waitE = [waited, this.gapUntil > now ? this.gapWall : null].find(t => t && S.queue.includes(t)) || null;
    // “end at”: a schedule played at its start (or the player was busy) and it is too late now for it to end at its time —
    // the time is cancelled, and it plays in its turn
    // (above the playing song its turn has passed: it plays next)
    let nowE = null;
    for (const t of S.queue.filter(x => x.endAt && x.playAt && !x.ff && now - x.playAt > END_LATE)) {
      const label = this.atLabel(t.endAt), q = this.queueAt(), i = S.queue.indexOf(t);
      const up = S.current >= 0 && i !== S.current && i <= q.at && !S.shuffle && S.loopMode !== 'all' && !this.queueEnded;
      atClear(t);
      if (up) {
        const cur = S.queue[S.current]; S.queue.splice(i, 1); S.current = S.queue.indexOf(cur);
        S.queue.splice(this.nextSlot(), 0, t); S.current = S.queue.indexOf(cur);
        if (waitE && this.gapWall === waitE && this.gapUntil > now) nowE = nowE || t;
      }
      this.queueChanged();
      if (up) this.gapSync([t]);
      this.toast(`“${t.name}” did not start: it is too late for it to end at ${label} — it plays ${up ? 'next' : 'in its turn'}`);
      this.plog(`⤼ “${t.name}” — too late to end at ${label}: its set time is cancelled`);
    }
    if (nowE && !this.schedRun) { this.clearGap(); this.playIndex(S.queue.indexOf(nowE), { auto: true }); return true; }      // (in the silence before another set time)
    // (“end at”: it comes early — the music's fade-out ends at its start, so it starts to the second · not in the silence
    // before it: that ends at its second by itself)
    const lead = (t) => (t.endAt && !waitE ? (this.playing && !this.fading ? this.fadeNow() * 1000 : 0) + 1000 : 0);
    const due = S.queue.filter(t => t.playAt && t.playAt - lead(t) <= now && !t.ff).sort((a, b) => a.playAt - b.playAt);
    if (!due.length || this.schedRun) return false;        // (a schedule playing: right after it)
    // a song waits for this very time ("Wait until the next song's set time"): its wait ends, and that entry plays
    // (not when it is the time of that song itself, or of the one that is ready — given to it meanwhile: as any set time)
    if (this.gapUntil && this.gapAfter && this.gapAfter.waitNext && this.gapThen && due[0] !== this.gapAfter && due[0] !== S.queue[S.current]) {
      if (!due.some(t => t.playAt <= now + 250)) return false;          // (“end at”, a second early: at its second)
      const f = this.gapThen; this.clearGap(); f(); return true;
    }
    const e = due[0], label = this.atLabel(e.playAt);
    const cur = S.queue[S.current], playing = this.playing;
    const startAt = e.endAt ? e.playAt : 0, endLabel = e.endAt ? this.atLabel(e.endAt) : '';      // (“end at”: it starts at startAt itself)
    // what is only ready, or waited for, has not played: the entry goes in before it, and it follows. (In a wait between songs
    // the current one is ready — as waitNextGo does; so it is after “Stop after each song” / a song's own “stop after it”: the
    // next song, or the folder, waits for Play)
    const open = playing ? null : this.opening();                    // (…or the song that is still opening, the folder whose songs are being picked)
    const ready = waitE || (cur && cur !== e && (this.gapUntil > now || ((cur === this.readyT || cur === open) && !playing && !cur.ff)) ? cur : null) || (open && open !== e && !open.ff ? open : null);
    // others due at the same moment (set together, or their times passed while the Pi was off, or a schedule played): they
    // follow it in order — each firing by itself a second later would cut the one before it off
    const more = due.slice(1).filter(x => x !== cur || x === ready);
    const kept = [e, ...more].map(x => ({ id: this.entryId(x), playAt: x.playAt, endAt: x.endAt, atPass: x.atPass, gapFill: x.gapFill }));      // (by id: the entry may become another track in the fade — swapEntry)
    for (const x of due) atClear(x);
    // (nothing is the current one: the songs above it have not played — or only those above the one that was removed by hand
    // while it played, “stood”)
    if (e !== cur && e !== ready && !(!cur && !ready && this.stood === e)) {
      S.queue.splice(S.queue.indexOf(e), 1);
      let at = ready ? S.queue.indexOf(ready) : cur ? S.queue.indexOf(cur) + 1 : S.queue.indexOf(this.stood) + 1;
      if (!ready && cur && cur.ff) while (at < S.queue.length && S.queue[at].ff && S.queue[at].ff.g === cur.ff.g) at++;
      S.queue.splice(at, 0, e);
    }
    if (more.length) {
      S.queue = S.queue.filter(x => !more.includes(x));
      let at = S.queue.indexOf(e) + 1;
      while (at < S.queue.length && S.queue[at].ff && S.queue[at].ff.entry === e) at++;
      S.queue.splice(at, 0, ...more);
    }
    if (cur) S.current = S.queue.indexOf(cur);
    this.queueChanged();
    if (startAt) this.toast(`“${e.name}” starts, to end at ${endLabel}`);
    else this.toast(`${label}: “${e.name}” plays now (its set time)${more.length ? ` — then ${more.length === 1 ? `“${more[0].name}”` : `${more.length} more set for that time`}` : ''}`);
    this.plog(startAt ? `⏰ “${e.name}” — starts at ${this.clockFmt(startAt, true)}, to end at ${endLabel}` : `⏰ “${e.name}”${isFolderEntry(e) ? ' (folder)' : ''} — its set time, ${label}`);
    this.plogWhy = `“${e.name}” started at its set time`;
    // (the queue may be changed by hand until it starts: those that still start now — not removed, nor given a later time)
    const who = () => kept.map(k => S.queue[this.entryIndex(k.id)]).filter(x => x && !(x.playAt > Date.now() + 1500));
    const base = this.gapNow(), was = this.gapWas();
    let tried = 0;
    const go = (ended = false) => {        // (ended: the song before it ended in its fade)
      clearTimeout(this.endGoT); this.endGoT = null;
      const set = who(), x = set[0], c = S.queue[S.current];
      if (!x) {
        if (playing) this.plogWhy = '';
        if (playing && ended) this.onEnded();
        else if (playing && !kept.some(k => this.entryIndex(k.id) >= 0)) this.next(true);      // (removed while the music faded out for it: the queue goes on)
        else if (playing) { if (!this.playing && !this.stopped && !this.schedRun && this.main.state.loaded) { this.main.play(); this.changed(); } }
        // (it was a wait between two songs, ended a moment ago for its second: it goes on)
        else if (base && this.attempt === tried && !this.playing && !this.schedRun && !this.phone && !(this.gapUntil > Date.now())) this.gapRedo({ ...base, e: null }, was);
        return;
      }
      // (“end at”: not before its second — the music ended in its fade, or nothing was playing)
      const ms = (x === S.queue[this.entryIndex(kept[0].id)] ? startAt : 0) - Date.now();
      if (ms > 60) { this.endGoT = setTimeout(go, ms); this.endGoT.unref?.(); return; }
      for (const y of set) if (y.playAt) atClear(y);
      // (songs put between the playing one and it while the music faded out: they follow it)
      if (playing && c && !c.sched && !set.includes(c)) {
        const q = S.queue.filter(y => !set.includes(y)); let at = q.indexOf(c) + 1;
        if (c.ff) while (at < q.length && q[at].ff && q[at].ff.g === c.ff.g) at++;
        q.splice(at, 0, ...set);
        if (q.some((y, k) => y !== S.queue[k])) { S.queue = q; S.current = q.indexOf(c); this.queueChanged(); }
      }
      this.atFiring = x;
      try { this.playIndex(S.queue.indexOf(x), { auto: true }); } finally { this.atFiring = null; }
    };
    go.starts = true;              // (a fade that leads to its start: “Stop at…” lets it run — stop-at.js)
    go.timed = kept[0].id;         // (…also when the song that fades out is removed — atWaitGone)
    go.ids = kept.map(k => k.id); go.who = who;
    // (something else starts while the music fades out for it — a schedule, a song started by hand (but), a phone: its time is
    // not lost, it plays right after)
    go.back = (but = null) => {
      for (const k of kept) {
        const x = S.queue[this.entryIndex(k.id)]; if (!x || x === but || x.playAt) continue;
        for (const f of ['playAt', 'endAt', 'atPass', 'gapFill']) if (k[f] !== undefined) x[f] = k[f];
      }
      this.queueChanged();
    };
    this.clearGap(); tried = this.attempt;
    // (“end at”: the fade-out of the music ends as it starts)
    if (playing) this.fadeOut(startAt - Date.now() > 250 ? (startAt - Date.now()) / 1000 : Math.max(0.05, this.fadeNow()), go); else go();
    return true;
  },
  // every second: a set time that has come, and the places of the entries that are passed over until theirs
  atTick() {
    const S = this.S;
    if (this.quiet) return;                                  // (a timed change: only the scheduled songs play — player.js setQuiet)
    // a wait kept over a restart ends at its time of the clock (the Pi's clock may have been set since)
    if (this.gapKept && this.gapUntil && Date.now() >= this.gapUntil && this.clockRight()) this.endGap();
    this.atWaitSync();
    if (!S.queue.some(t => t.playAt && !t.ff)) return;
    if (!this.clockRight()) return;                          // (the Pi's clock is not right yet — no internet time: no set time is due)
    // (start-up with a clock that was not right: the times that passed while the player was off are dropped now — or they are
    // due now, when the player carries on after a power-on: see init)
    if (this.atUnsure) { this.atUnsure = false; if (!S.resumeOnBoot) for (const t of S.queue.filter(x => x.playAt && !x.ff && x.playAt <= Date.now() - 60000)) this.atCancel(t, 'that time passed while the player was off'); }
    this.endSync();
    this.atCheck();
    if (this.atBusy) return;
    if (S.queue.some(t => t.playAt && t.atPass && !t.ff) && this.atPlace(this.buildTimeline())) this.queueChanged();
  },

  // ======================= a wait after a song =======================
  // "wait after this song": silence, then the next song (state.wait for the pages; Play / Play now end it)
  waitNow() {
    if (!this.gapUntil) return false;
    this.gapSync(); if (!this.gapUntil) return true;
    const w = this.gapWall;
    if (w && this.S.queue.includes(w)) { this.clearGap(); this.playIndex(this.S.queue.indexOf(w)); return true; }      // (silent until its set time: it starts now, its time is cancelled)
    this.endGap(true);
    return true;
  },
  hasWait(t) { return hasWait(t); },
  // the entry of the queue whose set time comes next (after `from`, within 12 hours) — what a "waitNext" waits for
  waitNextE(t, from = Date.now()) {
    let best = null;
    for (const x of this.S.queue) if (x !== t && x.playAt && !x.ff && x.playAt > from && x.playAt - from <= 12 * 3600000 && (!best || x.playAt < best.playAt)) best = x;
    return best;
  },
  // how long it waits (seconds) when its song ends at `from` — until a time that has passed by then (or no set time to
  // come): no wait
  waitLen(t, from = Date.now()) {
    if (!t) return 0;
    if (t.waitNext) { const e = this.waitNextE(t, from); return e ? Math.max(0.05, (e.playAt - from) / 1000) : 0; }
    if (!t.waitUntil) return t.waitAfter > 0 ? t.waitAfter : 0;
    const end = this.puEnd(t.waitUntil, from);
    return end ? Math.max(0.05, (end - from) / 1000) : 0;
  },
  waitKind(t) { return t && t.waitNext ? 'next' : t && t.waitUntil ? 'until' : 'secs'; },
  waitWords(t) { return t.waitNext ? 'until the next set time' : t.waitUntil ? `until ${this.hmShow(t.waitUntil)}` : fmtTime(t.waitAfter); },
  waitSilence(t) { return t.waitNext ? 'silence until the next song’s set time' : t.waitUntil ? `silence until ${this.hmShow(t.waitUntil)}` : `${fmtTime(t.waitAfter)} of silence`; },
  // a set time still to come within 12 hours (the pages offer "until the next song's set time" only then)
  hasAt() { return !!this.waitNextE(null); },
  // the wait for the next song's set time is over (or "Play now"): that song plays — before the one that was made ready
  // meanwhile, which follows it. Nothing with a set time any more (or a schedule playing): as after any wait (fallback,
  // else the song made ready plays)
  // by: the entry whose wait it is — a new set time of its own is not what was waited for
  waitNextGo(before, fallback, by = null, hand = false) {
    const S = this.S;
    const e = S.queue.filter(x => x !== before && x !== by && x.playAt && !x.ff).sort((a, b) => a.playAt - b.playAt)[0];
    if (!e || this.schedRun) { if (fallback) return fallback(hand); return this.gapGo(hand); }
    const label = this.atLabel(e.playAt), onTime = e.playAt <= Date.now() + 1500;
    const more = S.queue.filter(x => x !== e && x !== before && x.playAt && !x.ff && x.playAt <= e.playAt + 1000);      // (set for the same moment: they follow it)
    if (before && before.playAt && before.playAt <= e.playAt + 1000) atClear(before);      // (the one made ready too: it follows them anyway)
    for (const x of [e, ...more]) atClear(x);
    const cur = S.queue[S.current];
    S.queue = S.queue.filter(x => x !== e && !more.includes(x));
    const k = before && S.queue.includes(before) ? S.queue.indexOf(before) : cur && S.queue.includes(cur) ? S.queue.indexOf(cur) + 1 : 0;
    S.queue.splice(k, 0, e, ...more);
    S.current = cur ? S.queue.indexOf(cur) : -1;
    this.queueChanged();
    this.toast(onTime ? `${label}: “${e.name}” plays now (its set time)` : `“${e.name}” plays now — its set time (${label}) is cancelled`);
    if (onTime) { this.plog(`⏰ “${e.name}”${isFolderEntry(e) ? ' (folder)' : ''} — its set time, ${label} (the song before it waited for it)`); this.plogWhy = `“${e.name}” started at its set time`; }
    this.atFiring = e;
    try { this.playIndex(S.queue.indexOf(e), { auto: true }); } finally { this.atFiring = null; }
  },

  // ======================= the Play log =======================
  plog(lines) { if (!this.playLog) return; try { const p = this.playLog.write(lines); if (p && p.catch) p.catch(() => {}); } catch {} },
  plogWhere(t) {
    if (t.sched) return ` · scheduled “${t.sched.name}” (${t.sched.time})`;
    if (t.ff) return ` · from folder “${t.ff.entry.name}”`;
    return t.yt ? ' · YouTube' : '';
  },
  plogOpen(t) { this.plogCur = { t, at: Date.now(), played: 0, pos: this.pos }; },
  plogClose(how) {
    const c = this.plogCur; this.plogCur = null;
    const why = how || this.plogWhy || 'another song was started'; this.plogWhy = '';
    if (!c) return;
    const t = c.t, d = this.dur(t), secs = Math.round(c.played);
    if (secs < 2 && !/end/.test(why)) { this.plog(`⤼ “${t.name}”${this.plogWhere(t)} — not played (${why})`); return; }
    this.plog(`♪ “${t.name}”${this.plogWhere(t)} · ${this.clockFmt(c.at, true)}–${this.clockFmt(Date.now(), true)} · played ${fmtTime(secs)}${d && !t.live ? ` of ${fmtTime(d)}` : ''} — ${why}`);
  },
  // the engine started playing: the Play log opens its line for the song
  plogPlaying() {
    const c = this.S.queue[this.S.current]; if (!c) return;
    if (this.plogCur && this.plogCur.t === c) return;
    if (this.plogCur) this.plogClose();
    this.plogOpen(c);
  },
  plogTick(c) {
    const p = this.plogCur; if (!p || p.t !== this.S.queue[this.S.current]) return;
    const d = c - p.pos;
    if (this.playing && d > 0 && d < 1.5) p.played += d;
    p.pos = c;
  },
  // how a song cut short ended
  plogCutWhy(t) {
    const e = t && t.ff && t.ff.entry;
    if (e && this.pfTimed(e) && !e.pfOn) return `faded out — folder “${e.name}” played ${this.pfWords(e)}`;
    const r = t && this.cutRule(t);
    return r ? `✂ faded out after ${fmtTime(r.secs)} (${r.why})` : 'faded out';
  },

  // ======================= what the Timeline needs =======================
  // how long a song plays: { secs, live | part | est }
  tlLen(t) {
    if (t.live) return { secs: Infinity, live: true };
    const d = this.dur(t), r = this.cutRule(t);
    if (d > 0) return r && d > r.secs + 1 ? { secs: r.secs, part: true } : { secs: d };
    return { secs: r ? Math.min(TL_EST, r.secs) : TL_EST, est: true };
  },
  tlFolderLen(e, from = Date.now()) {
    if (e.playUntil) { const end = this.puEnd(e.playUntil, from); if (end) return { secs: (end - from) / 1000 }; }
    else if (e.playFor) return { secs: e.playFor };
    const o = this.foOf(e);
    if (o.how === 'time') return { secs: o.min * 60, est: true };
    const each = o.cut === 'cut' ? Math.min(TL_EST, o.cutMin * 60) : TL_EST;
    if (o.how === 'all') return { secs: Math.max(1, (e.finfo && e.finfo.total ? e.finfo.total - (o.rep === 'round' ? e.finfo.played || 0 : 0) : 10)) * each, est: true };
    return { secs: o.n * each, est: true };
  },
  // the schedules in the next hours (the Scheduler's occurrences), for the Timeline
  schedAhead(hours) { return this.schedUpcoming ? this.schedUpcoming(hours * 3600000) : this.schedSoon || []; },
  buildTimeline(opts = {}) { return require('./timeline').buildTimeline(this, opts); },
  // each queue entry's planned start / end (epoch ms) and the wait that follows it, from the timeline: Map(entry → { start, end, waitFrom, waitTo, cutBy })
  queueTimes(opts = {}) {
    const data = this.buildTimeline(opts), m = new Map();
    for (const x of data.items) {
      // (the silence before an entry with a set time; a schedule may play in the middle of it: secs is the silence alone)
      // (mus: the folder whose music fills it · idle: nothing plays now — the music starts with Play)
      if (x.kind === 'wait' && x.wall) { const r = m.get(x.wall) || {}; m.set(x.wall, { ...r, holdFrom: r.holdFrom === undefined ? x.at : r.holdFrom, holdTo: x.end, holdSecs: (r.holdSecs || 0) + (x.end - x.at) / 1000, ...(x.mus ? { holdMus: x.mus } : {}), ...(x.idle ? { holdIdle: true } : {}) }); continue; }
      if (x.kind === 'wait' && x.wfor) { const r = m.get(x.wfor) || {}; if (r.waitFrom === undefined) m.set(x.wfor, { ...r, waitFrom: x.at, waitTo: x.end, ...(x.mus ? { waitMus: x.mus } : {}) }); continue; }
      if (!x.track) continue;
      const r = m.get(x.track) || {};
      if (r.start === undefined) m.set(x.track, { ...r, start: x.at, end: x.end, ...(x.cut && typeof x.cut === 'object' ? { cutBy: { name: x.cut.name || 'Schedule', at: x.end } } : {}) });
      else if (x.cont && x.end > r.end) m.set(x.track, { ...r, end: x.end });
    }
    return m;
  },

  // ======================= what the pages see: an entry's timing =======================
  timingJson(t, times) {
    const out = {};
    if (isFolderEntry(t)) {
      Object.assign(out, { kind: 'folder', folder: t.folder, fo: t.fo || null, foEff: this.foOf(t), finfo: t.finfo || null });
    }
    if (t.cut) out.cut = t.cut;
    if (t.waitAfter > 0) out.waitAfter = t.waitAfter;
    if (t.waitUntil) out.waitUntil = t.waitUntil;
    if (t.waitNext) out.waitNext = true;
    if (hasWait(t) && t.waitFill) out.waitFill = t.waitFill;            // (the music in its wait: '*' the default folder | a folder)
    if (t.stopAfter) out.stopAfter = true;
    const part = this.cutPart(t);
    out.cutEff = part ? { secs: part.secs, why: part.why } : null;
    out.at = t.playAt ? { hm: hmOf(t.playAt), ms: t.playAt } : null;
    // (set to END at a time: at is its worked-out start — hms: that start with its seconds)
    if (t.endAt && t.playAt) out.endAt = { hm: hmOf(t.endAt), ms: t.endAt, hms: `${hmOf(t.playAt)}:${pad(new Date(t.playAt).getSeconds())}` };
    out.pf = isFolderEntry(t) && this.pfTimed(t)
      ? { for: t.playFor || 0, until: t.playUntil || '', on: !!t.pfOn, left: t.pfOn ? Math.round(Math.max(0, this.pfRemain(t))) : t.playFor || 0 } : null;
    out.ffg = t.ff ? t.ff.g : 0;
    out.ffEntry = t.ff ? this.entryId(t.ff.entry) : 0;
    const tm = times && times.get(t);
    out.start = tm && tm.start !== undefined ? tm.start : null;
    out.end = tm && tm.end !== undefined ? tm.end : null;
    if (tm && tm.waitFrom !== undefined) { out.waitFrom = tm.waitFrom; out.waitTo = tm.waitTo; }
    // (hold: songs below it wait for it · pass: “Fill with songs”, they do not · gapFill: what fills the silence before it —
    // '' silent, '*' the default folder, a folder; none: as Settings say)
    if (t.playAt && this.atHeld(this.S.queue.indexOf(t))) out.hold = true;
    if (t.playAt && t.atPass) out.pass = true;
    if (t.playAt && t.gapFill !== undefined) out.gapFill = t.gapFill;
    if (t.playAt && tm && tm.holdFrom !== undefined) {
      out.holdFrom = tm.holdFrom; out.holdTo = tm.holdTo; out.holdSecs = Math.round(tm.holdSecs);
      if (tm.holdMus) out.holdMus = tm.holdMus;
      if (tm.holdIdle) out.holdIdle = true;
    }
    if (tm && tm.waitMus) out.waitMus = tm.waitMus;
    if (tm && tm.cutBy) out.cutBy = tm.cutBy;
    if (t.sched && t.sched.skipped) out.skipped = true;
    return out;
  },
  // state() additions
  timingState() {
    const g = this.gapUntil && this.gapAfter ? this.gapAfter : null, next = g ? this.S.queue[this.S.current] : null;
    return {
      now: Date.now(), clock12: !!this.S.clock12, longCut: { ...this.S.longCut }, fadeNow: this.fadeNow(), fadeLens: FADE_TIMES.slice(),
      // kind: 'secs' (a length of time) | 'until' (a time of day: hm) | 'next' (the next song's set time) | 'hold' (the silence
      // before an entry with a set time, nextId) · music in it: state.gapMus (gap-fill.js)
      wait: this.gapUntil && this.gapWall ? { until: this.gapUntil, secs: this.gapLen, from: this.gapUntil - this.gapLen * 1000, forId: 0, next: this.gapWall.name || '', nextId: this.entryId(this.gapWall), kind: 'hold', hm: hmOf(this.gapUntil) } : g ? { until: this.gapUntil, secs: this.gapLen, from: this.gapUntil - this.gapLen * 1000, forId: this.entryId(g), next: next ? next.name || '' : '', nextId: next ? this.entryId(next) : 0,
        kind: this.waitKind(g), ...(g.waitUntil ? { hm: g.waitUntil } : {}) } : null,
      queueEnded: !!this.queueEnded,
      hasAt: this.hasAt(),
    };
  },
  // a queue entry's timing for the saved settings / playlists
  timingSave(keep) {
    return keep.map((t, k) => (t.cut || hasWait(t) || t.stopAfter || t.playAt || t.playFor || t.playUntil
      ? { k, p: t.path, ...(t.waitUntil ? { wu: t.waitUntil } : {}), ...(t.waitNext ? { wn: 1 } : {}), ...(t.cut ? { cut: t.cut } : {}), ...(t.waitAfter > 0 ? { wait: t.waitAfter } : {}), ...(t.stopAfter ? { stop: 1 } : {}),
        ...(t.playAt ? { at: t.playAt } : {}), ...(t.playAt && t.endAt ? { ea: t.endAt } : {}), ...(t.playAt && !t.atPass ? { ah: 1 } : {}), ...(t.playAt && t.gapFill !== undefined ? { gf: t.gapFill } : {}), ...(hasWait(t) && t.waitFill ? { wf: t.waitFill } : {}), ...(t.playFor ? { pf: t.playFor } : {}), ...(t.playUntil ? { pu: t.playUntil } : {}) } : null)).filter(Boolean);
  },
  // an entry's timing as a playlist keeps it: { cut, wait, wu, wn, stop, pf, pu } | null (a set time is not kept in a playlist)
  plTiming(t) {
    const o = {};
    if (t.cut) o.cut = t.cut;
    if (t.waitAfter > 0) o.wait = t.waitAfter;
    if (t.waitUntil) o.wu = t.waitUntil;
    if (t.waitNext) o.wn = 1;
    if (hasWait(t) && t.waitFill) o.wf = t.waitFill;
    if (t.stopAfter) o.stop = 1;
    if (isFolderEntry(t)) { if (t.playFor) o.pf = t.playFor; if (t.playUntil) o.pu = t.playUntil; }
    return Object.keys(o).length ? o : null;
  },
  // a song's own timing from a saved queue or a playlist: { cut, wait, wu, wn, stop, pf, pu } (seconds; cut -1 = always the
  // whole song; wu 'HH:MM' — HHMM in an .m3u8 — a wait until a time of day; wn 1: a wait until the next song's set time)
  takeTiming(t, x) {
    if (!t || !x) return t;
    const c = Math.round(+x.cut), w = Math.round(+x.wait);
    if (c === -1 || (c >= 5 && c <= 36000)) t.cut = c;
    if (w >= 1 && w <= 36000) t.waitAfter = w;
    else if (+x.stop) t.stopAfter = true;
    const pf = Math.round(+x.pf); if (isFolderEntry(t) && pf >= 5 && pf <= 36000) t.playFor = pf;
    let pu = x.pu; if (typeof pu === 'number' && pu > 0) pu = String(pu).padStart(4, '0').replace(/^(\d\d)(\d\d)$/, '$1:$2');
    if (isFolderEntry(t) && /^\d\d:\d\d$/.test(pu || '')) { t.playUntil = pu; delete t.playFor; }
    const wu = x.wu === undefined || x.wu === null || x.wu === '' ? '' : hmOfWu(x.wu);
    if (wu) { t.waitUntil = wu; delete t.waitAfter; delete t.stopAfter; delete t.waitNext; }
    else if (+x.wn) { t.waitNext = true; delete t.waitAfter; delete t.stopAfter; delete t.waitUntil; }
    // (the music in the wait: '*' — 1 in an .m3u8 — the default folder, else a folder)
    if (hasWait(t) && x.wf) { if (x.wf === '*' || +x.wf === 1) t.waitFill = '*'; else if (typeof x.wf === 'string' && path.isAbsolute(x.wf)) t.waitFill = x.wf; }
    return t;
  },
  // queue entry old becomes track nt (a moved file, a saved YouTube song): what only the queue entry knows stays — its
  // timing, that it is a scheduled song / a folder's song — and so does its place in the shuffle round and the runtime marks
  swapEntry(old, nt) {
    const e = { ...nt, ...(old.sched ? { sched: old.sched } : {}), ...(old.ch && !nt.ch ? { ch: old.ch } : {}) };
    for (const k of ['cut', 'waitAfter', 'waitUntil', 'waitNext', 'stopAfter', 'waitFill', 'playAt', 'endAt', 'atPass', 'gapFill', 'goFrom', 'ff']) if (old[k] !== undefined) e[k] = old[k];
    if (this.ids.has(old)) this.ids.set(e, this.ids.get(old));
    if (this.cutFor === old) this.cutFor = e;
    if (this.cutting === old) this.cutting = e;
    if (this.gapAfter === old) this.gapAfter = e;
    if (this.gapWall === old) this.gapWall = e;
    if (this.stood === old) this.stood = e;
    if (this.trailE === old) this.trailE = e;
    if (this.readyT === old) this.readyT = e;
    if (this.folderOpen && this.folderOpen.e === old) this.folderOpen.e = e;
    for (const b of [this.gapBase, this.phone && this.phone.base]) if (b) { if (b.e === old) b.e = e; if (b.after === old) b.after = e; if (b.above.delete(old)) b.above.add(e); }
    this.gapMus.swap(old, e);
    if (this.plogCur && this.plogCur.t === old) this.plogCur.t = e;
    if (this.shuffleDone.delete(old)) this.shuffleDone.add(e);
    this.S.shuffleHistory = this.S.shuffleHistory.map(x => (x === old ? e : x));
    if (this.schedRun && this.schedRun.interrupted === old) this.schedRun.interrupted = e;
    return e;
  },
};

// the Player's own state the methods above use (set up in the constructor)
function initState(P) {
  Object.assign(P, {
    cutFor: null, cutBase: 0, cutSkip: false, cutting: null, ownPause: false,
    pfLast: null, pfPos: 0, pfEnding: false,
    gapAfter: null, gapWall: null, gapLen: 0, gapThen: null, gapKept: false, gapBase: null, atUnsure: false, stood: null, trailE: null,
    plogCur: null, plogWhy: '',
    queueEnded: false, atFiring: null, atPlaceWas: [], atBusy: false,
    folderAttempt: 0, folderOpen: null, folderGroupN: 0, fadeThen: null,
  });
}

function install(Player) { Object.assign(Player.prototype, M); }

module.exports = { install, initState, isFolderEntry, hasWait, atBehind, hmOfWu, FO_DEFAULTS, FADE_TIMES, TL_EST, TL_HOURS, hmOf, clockSecs };
