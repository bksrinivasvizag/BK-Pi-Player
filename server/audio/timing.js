// The audio player's timing rules, ported from the BK Audio Player (Windows, commit 2e2d6b3) to the Pi: play only part of
// a song, wait / stop after a song, an entry that plays at a set time, folders in the queue (one entry that plays some
// of a folder's songs each turn, for a length of time or until a time of day), the Long-songs rule, the Play log texts.
// These are methods of Player (installed by install(Player) at the end of player.js); the rules run here on the Pi,
// the pages only show what the player reports.
//
// Queue entry fields (saved with the queue as `queueTiming`, and in playlists):
//   song    cut (seconds ≥ 5; -1 = always the whole song) · a wait after it, one of three kinds: waitAfter (seconds of
//           silence) | waitUntil ('HH:MM': silence until that time of day) | waitNext (true: silence until the next entry
//           with a set time, which then plays) · stopAfter (stop after it) · playAt (epoch ms: it plays at that time; until
//           then the queue passes it over)
//   folder  kind 'folder', folder (path), fo (its own options | null: the defaults) · playFor (seconds) | playUntil ('HH:MM')
//           · the waits · stopAfter · playAt; runtime only: pfOn, pfUsed, pfEnd, finfo
//   folder songs (runtime only, never saved): ff { g: the turn's number, entry: the folder entry }
const fq = require('./folder-queue');
const { fmtTime } = require('./util');

const FO_DEFAULTS = fq.DEFAULTS;
const FADE_TIMES = [1, 2, 3, 5, 8, 10, 15, 20, 30];
const TL_EST = 240, TL_HOURS = 6;                 // a song whose length is not known: about 4 minutes; the Timeline looks 6 hours ahead
const pad = (n) => String(n).padStart(2, '0');
const isFolderEntry = (t) => !!t && t.kind === 'folder';
const hmOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const num = (v, lo, hi, d) => { const n = Math.round(+v); return n >= lo ? Math.min(hi, n) : d; };
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// a wait after a song (or a folder): for a length of time, until a time of day, or until the next set time
const hasWait = (t) => !!t && (t.waitAfter > 0 || !!t.waitUntil || !!t.waitNext);
const dropWait = (t) => { delete t.waitAfter; delete t.waitUntil; delete t.waitNext; };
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
  wantLoop() { const t = this.S.queue[this.S.current]; return this.S.loopMode === 'one' && !(this.S.sleep && this.S.sleep.mode === 'end') && !(t && t.sched); },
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
    this.stop(); this.dropFolderGroup(fe.ff.g); S.current = -1; this.needsLoad = null; this.ver.queue++; this.saveSoon(); this.changed();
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
    const r = await this.pickFolder(e);
    if (attempt !== this.folderAttempt || pa !== this.attempt) return;     // (stopped, or something else played, meanwhile)
    i = S.queue.indexOf(e); if (i < 0) return;
    this.shuffleDone.add(e);
    if (!r || !r.ok || !r.tracks || !r.tracks.length) {
      e.pfOn = false;
      this.toast((r && r.error) || `Nothing to play in “${e.name}”`, true);
      if (r && r.done) e.finfo = { ...(e.finfo || {}), done: true };
      else if (r && r.error) e.finfo = { ...(e.finfo || {}), error: r.error };
      this.ver.queue++; this.changed();
      if (!auto || tries >= S.queue.length) return;
      const was = S.current; S.current = i;
      const j = this.nextIndex(true); S.current = was;
      if (j < 0 || j === i) { this.stop(); this.toast('End of queue'); this.queueFinished(); return; }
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
  addFolderEntry(folder, at) {
    const e = typeof folder === 'string' ? fq.folderTrack(fq.line(folder, null)) : null;
    if (!e) return { ok: false, error: 'Choose a folder' };
    const r = this.addToQueue([e], at === undefined || at === null ? undefined : +at);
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
    }
    if (items.includes(S.queue[S.current])) this.cutFor = null;     // (the playing song: its part counts from where it is, if that is further)
    this.queueChanged();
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
  // t.playAt: the time (ms) this queue entry — a song or a folder — plays. Until then the queue passes it over: it moves
  // down to stay right after the song playing. At its time the playing song fades out and it plays (also when nothing
  // plays then); then the queue goes on after it. A schedule playing then goes first: it plays right after it.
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
      for (const t of items) delete t.playAt;
      this.queueChanged();
      return { ok: true, msg: 'The set time is cancelled — it plays in its turn' };
    }
    const at = this.atWhen(hm);
    if (!at) return { ok: false, error: 'Choose the time' };
    const cur = S.queue[S.current];
    for (const t of items) { if (t === cur && this.playing) continue; t.playAt = at; }
    this.queueChanged();
    this.atTick();
    return { ok: true, msg: `${items.length === 1 ? `“${items[0].name}”` : `${items.length} entries`} play${items.length === 1 ? 's' : ''} at ${this.atLabel(at)}` };
  },
  atCancel(t, why) {
    if (!t || !t.playAt) return;
    const was = this.atLabel(t.playAt);
    delete t.playAt; this.ver.queue++; this.saveSoon(); this.changed();
    if (why) this.toast(`“${t.name}”: ${why} (was ${was})`);
  },
  // a timed entry started by hand (or its folder's turn): its time is done with
  atStarted(t) { if (t && t.playAt && t !== this.atFiring) this.atCancel(t, 'plays now — its time is cancelled'); },
  // the entries waiting for their time stay right after the song playing (after this turn's folder songs)
  atKeepAhead() {
    const S = this.S, cur = S.queue[S.current]; if (!cur) return;
    const held = S.queue.filter((t, k) => t.playAt && k < S.current && t !== cur && !t.ff);
    if (!held.length) return;
    for (const t of held) S.queue.splice(S.queue.indexOf(t), 1);
    let at = S.queue.indexOf(cur) + 1;
    if (cur.ff) while (at < S.queue.length && S.queue[at].ff && S.queue[at].ff.g === cur.ff.g) at++;
    S.queue.splice(at, 0, ...held);
    S.current = S.queue.indexOf(cur);
  },
  // an entry with a set time stands where it plays: right after the entry playing at that time (from the timeline), so the
  // queue reads in time order. (The times don't change: the queue passes it over until its time.) true: the queue changed
  atPlace(data) {
    const S = this.S;
    const held = S.queue.filter(t => t.playAt && !t.ff).sort((a, b) => a.playAt - b.playAt || S.queue.indexOf(a) - S.queue.indexOf(b));
    if (!held.length || !data) return false;
    const starts = new Map();
    for (const x of data.items) if (x.track && !x.cont && !starts.has(x.track)) starts.set(x.track, x.at);
    const cur = S.queue[S.current];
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
    // (going straight back to the order it just left: leave it — the times would only swap them again)
    const was = this.atPlaceWas;
    if (was && Date.now() - was.at < 10000 && was.q.length === rest.length && rest.every((t, i) => t === was.q[i])) return false;
    this.atPlaceWas = { q: S.queue.slice(), at: Date.now() };
    S.queue = rest;
    S.current = cur ? S.queue.indexOf(cur) : -1;
    return true;
  },
  // its time has come
  atCheck() {
    const S = this.S, now = Date.now();
    const due = S.queue.filter(t => t.playAt && t.playAt <= now && !t.ff).sort((a, b) => a.playAt - b.playAt);
    if (!due.length || this.schedRun) return false;        // (a schedule playing: right after it)
    // a song waits for this very time ("Wait until the next song's set time"): its wait ends, and that entry plays
    if (this.gapUntil && this.gapAfter && this.gapAfter.waitNext && this.gapThen) { const f = this.gapThen; this.clearGap(); f(); return true; }
    const e = due[0], label = this.atLabel(e.playAt);
    const cur = S.queue[S.current], playing = this.playing;
    // others due at the same moment (set together, or their times passed while the Pi was off): they follow it in
    // order — each firing by itself a second later would cut the one before it off
    const more = due.slice(1).filter(x => x !== cur);
    for (const x of due) delete x.playAt;
    if (e !== cur) {
      S.queue.splice(S.queue.indexOf(e), 1);
      let at = cur ? S.queue.indexOf(cur) + 1 : 0;
      if (cur && cur.ff) while (at < S.queue.length && S.queue[at].ff && S.queue[at].ff.g === cur.ff.g) at++;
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
    this.toast(`${label}: “${e.name}” plays now (its set time)${more.length ? ` — then ${more.length === 1 ? `“${more[0].name}”` : `${more.length} more set for that time`}` : ''}`);
    this.plog(`⏰ “${e.name}”${isFolderEntry(e) ? ' (folder)' : ''} — its set time, ${label}`);
    this.plogWhy = `“${e.name}” started at its set time`;
    const go = () => {
      if (!S.queue.includes(e)) return;
      this.atFiring = e;
      try { this.playIndex(S.queue.indexOf(e), { auto: true }); } finally { this.atFiring = null; }
    };
    this.clearGap();
    if (playing) this.fadeOut(Math.max(0.05, this.fadeNow()), go); else go();
    return true;
  },
  // every second: a set time that has come, and the places of the entries that have one
  atTick() {
    const S = this.S;
    if (!S.queue.some(t => t.playAt && !t.ff)) return;
    this.atCheck();
    if (this.atBusy) return;
    if (S.queue.some(t => t.playAt && !t.ff) && this.atPlace(this.buildTimeline())) this.queueChanged();
  },

  // ======================= a wait after a song =======================
  // "wait after this song": silence, then the next song (state.wait for the pages; Play / Play now end it)
  waitNow() {
    if (!this.gapUntil) return false;
    this.endGap();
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
  waitNextGo(before, fallback) {
    const S = this.S;
    const e = S.queue.filter(x => x !== before && x.playAt && !x.ff).sort((a, b) => a.playAt - b.playAt)[0];
    if (!e || this.schedRun) { if (fallback) return fallback(); return this.gapPlay(); }
    const label = this.atLabel(e.playAt), onTime = e.playAt <= Date.now() + 1500;
    const more = S.queue.filter(x => x !== e && x !== before && x.playAt && !x.ff && x.playAt <= e.playAt + 1000);      // (set for the same moment: they follow it)
    for (const x of [e, ...more]) delete x.playAt;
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
      if (x.kind === 'wait' && x.wfor) { const r = m.get(x.wfor) || {}; if (r.waitFrom === undefined) m.set(x.wfor, { ...r, waitFrom: x.at, waitTo: x.end }); continue; }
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
    if (t.stopAfter) out.stopAfter = true;
    const part = this.cutPart(t);
    out.cutEff = part ? { secs: part.secs, why: part.why } : null;
    out.at = t.playAt ? { hm: hmOf(t.playAt), ms: t.playAt } : null;
    out.pf = isFolderEntry(t) && this.pfTimed(t)
      ? { for: t.playFor || 0, until: t.playUntil || '', on: !!t.pfOn, left: t.pfOn ? Math.round(Math.max(0, this.pfRemain(t))) : t.playFor || 0 } : null;
    out.ffg = t.ff ? t.ff.g : 0;
    out.ffEntry = t.ff ? this.entryId(t.ff.entry) : 0;
    const tm = times && times.get(t);
    out.start = tm && tm.start !== undefined ? tm.start : null;
    out.end = tm && tm.end !== undefined ? tm.end : null;
    if (tm && tm.waitFrom !== undefined) { out.waitFrom = tm.waitFrom; out.waitTo = tm.waitTo; }
    if (tm && tm.cutBy) out.cutBy = tm.cutBy;
    if (t.sched && t.sched.skipped) out.skipped = true;
    return out;
  },
  // state() additions
  timingState() {
    const g = this.gapUntil && this.gapAfter ? this.gapAfter : null, next = g ? this.S.queue[this.S.current] : null;
    return {
      now: Date.now(), clock12: !!this.S.clock12, longCut: { ...this.S.longCut }, fadeNow: this.fadeNow(), fadeLens: FADE_TIMES.slice(),
      // kind: 'secs' (a length of time) | 'until' (a time of day: hm) | 'next' (the next song's set time)
      wait: g ? { until: this.gapUntil, secs: this.gapLen, from: this.gapUntil - this.gapLen * 1000, forId: this.entryId(g), next: next ? next.name || '' : '', nextId: next ? this.entryId(next) : 0,
        kind: this.waitKind(g), ...(g.waitUntil ? { hm: g.waitUntil } : {}) } : null,
      queueEnded: !!this.queueEnded,
      hasAt: this.hasAt(),
    };
  },
  // a queue entry's timing for the saved settings / playlists
  timingSave(keep) {
    return keep.map((t, k) => (t.cut || hasWait(t) || t.stopAfter || t.playAt || t.playFor || t.playUntil
      ? { k, p: t.path, ...(t.waitUntil ? { wu: t.waitUntil } : {}), ...(t.waitNext ? { wn: 1 } : {}), ...(t.cut ? { cut: t.cut } : {}), ...(t.waitAfter > 0 ? { wait: t.waitAfter } : {}), ...(t.stopAfter ? { stop: 1 } : {}),
        ...(t.playAt ? { at: t.playAt } : {}), ...(t.playFor ? { pf: t.playFor } : {}), ...(t.playUntil ? { pu: t.playUntil } : {}) } : null)).filter(Boolean);
  },
  // an entry's timing as a playlist keeps it: { cut, wait, wu, wn, stop, pf, pu } | null (a set time is not kept in a playlist)
  plTiming(t) {
    const o = {};
    if (t.cut) o.cut = t.cut;
    if (t.waitAfter > 0) o.wait = t.waitAfter;
    if (t.waitUntil) o.wu = t.waitUntil;
    if (t.waitNext) o.wn = 1;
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
    return t;
  },
  // queue entry old becomes track nt (a moved file, a saved YouTube song): what only the queue entry knows stays — its
  // timing, that it is a scheduled song / a folder's song — and so does its place in the shuffle round and the runtime marks
  swapEntry(old, nt) {
    const e = { ...nt, ...(old.sched ? { sched: old.sched } : {}), ...(old.ch && !nt.ch ? { ch: old.ch } : {}) };
    for (const k of ['cut', 'waitAfter', 'waitUntil', 'waitNext', 'stopAfter', 'playAt', 'ff']) if (old[k] !== undefined) e[k] = old[k];
    if (this.ids.has(old)) this.ids.set(e, this.ids.get(old));
    if (this.cutFor === old) this.cutFor = e;
    if (this.cutting === old) this.cutting = e;
    if (this.gapAfter === old) this.gapAfter = e;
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
    gapAfter: null, gapLen: 0, gapThen: null,
    plogCur: null, plogWhy: '',
    queueEnded: false, atFiring: null, atPlaceWas: null, atBusy: false,
    folderAttempt: 0, folderGroupN: 0, fadeThen: null,
  });
}

function install(Player) { Object.assign(Player.prototype, M); }

module.exports = { install, initState, isFolderEntry, hasWait, hmOfWu, FO_DEFAULTS, FADE_TIMES, TL_EST, TL_HOURS, hmOf };
