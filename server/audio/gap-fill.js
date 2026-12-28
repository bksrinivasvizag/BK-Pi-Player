// Music in the silences: where the queue is silent — until the set time of the next song, or in a “wait after this song” —
// songs of a folder can play: the default folder (Settings › When the queue ends …) or another one. Chosen for one silence
// (its row in the queue), for every silence there is now, or by itself before every set time (Settings). The same rules as
// the BK Audio Player (Windows).
//
// The queue knows nothing of it: it waits as in silence (player.js, startGap), and a second sound engine sounds meanwhile —
// started when it is needed for the first time. The music starts softly, and has faded out when the silence is over, so the
// next song starts at its time. An HDMI card plays one sound at a time: the player's own engine lets go of the card before
// the music starts, and the music lets go of it before the next song is opened (letGo).
// The folder is asked for one song at a time (folder-queue.js, pickFit): one that fits the time that is left, else any.
//
// What is chosen:  entry.gapFill  (the silence before its set time)  undefined: as Settings say · '': silent · '*': the default folder · a folder
//                  song.waitFill  (the wait after it)                undefined: silent · '*' · a folder
const path = require('path');
const { fmtTime } = require('./util');

const MIN = 15;                  // a shorter silence stays silent (seconds)
const CUT = 1;                   // something else plays now, or Stop: it goes quickly, but not with a click (seconds)
const QUICK = 0.4;               // …and another song is about to be opened on the card
const EARLY = 0.2;               // the music is over this long before the end of the silence: the card is free then
const TRIES = 5;                 // so many songs of the folder one after another can't be played: tried again later
const now = () => performance.now();                 // (not the time of day: the Pi's clock may be set)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class GapFill {
  constructor(P) {
    this.P = P;
    this.eng = null; this.engReady = null;
    this.min = MIN; this.retryMs = 20000; this.tickMs = 50;
    // who: the entry whose silence it fills now · t: the song that plays in it · until: when it is over (ms) · soft: how long
    // it takes to start and to end (s) · held: paused by hand · out: it is fading out { at, ms, v, why, then }
    this.who = null; this.t = null; this.folder = ''; this.src = ''; this.until = 0; this.soft = 5; this.down = 0;
    this.v = 0; this.up = 0; this.at = 0; this.d = 0; this.held = false; this.out = null;
    this.no = 0; this.picking = 0; this.bad = 0; this.said = false; this.again = null; this.timer = null;
    this.holdNext = false;                            // (it was paused when the player was restarted: it stays paused)
    this.lent = null; this.capT = null; this.letting = null; this.waits = [];
  }
  // ---- what is chosen ----
  nameOf(f) { return f ? path.basename(f) || f : ''; }
  softS() { return clamp(+this.P.S.fill.soft || 5, 1, 30); }
  // every silence before a set time by itself (null: not chosen yet — as the default folder itself)
  gaps() { const f = this.P.S.fill; return f.gaps === null || f.gaps === undefined ? !!f.on : !!f.gaps; }
  dir(c) { return !this.P.folders ? '' : c === '*' ? this.P.S.fill.folder : c || ''; }
  // the folder whose music fills the silence before e's set time / the wait after t ('': silent)
  before(e) {
    const l = this.lent;
    return this.dir(e.gapFill !== undefined ? e.gapFill : this.gaps() ? '*' : l && l.e === e && l.until > Date.now() ? l.f : '');
  }
  after(t) { return this.dir(t.waitFill); }
  // a song's wait, filled with music, runs into the silence before a set time (e): its music plays there, as long as the wait
  lend(t, e) {
    const P = this.P, w = P.hasWait(t) ? t : t && t.ff && P.hasWait(t.ff.entry) ? t.ff.entry : null, s = w && e ? P.waitLen(w) : 0;
    this.lent = s && w.waitFill ? { e, f: w.waitFill, until: Date.now() + s * 1000 } : null;
  }

  // ---- what plays ----
  get waiting() { return this.P.gapUntil > Date.now(); }
  // music fills the silence now (it plays, or it is paused by hand)
  on() { return !!(this.who && this.t && this.waiting); }
  // a song of the folder is being chosen (a slow drive: this takes a moment) — it is not “silent” then
  busy() { return !!this.who && this.waiting && this.picking > 0 && this.picking === this.no; }
  get playing() { return this.on() && !this.held; }
  // it is on the sound card now (also while it fades out)
  sounds() { return !!(this.eng && this.eng.state.loaded && !this.eng.state.paused); }
  get pos() { return this.eng && this.t ? this.eng.state.position || 0 : 0; }
  get dur() { return (this.eng && this.eng.state.duration) || this.d || 0; }
  // for the pages: what fills the silence (state: gapMus)
  json() {
    const P = this.P;
    if (this.on()) return { name: this.t.name || '', path: this.t.path, folder: this.nameOf(this.folder), held: this.held, until: this.until, who: P.entryId(this.who), wait: !P.gapWall };
    return this.busy() ? { name: '', path: '', folder: this.nameOf(this.folder), held: this.held, until: this.until, who: P.entryId(this.who), wait: !P.gapWall, busy: true } : null;
  }

  // ---- the silence now: is it to be filled, and until when ----
  want() {
    const P = this.P, S = P.S, t = Date.now();
    const who = P.gapUntil > t && !P.schedRun && !P.phone && !S.stopEach ? P.gapWall || P.gapAfter : null; if (!who) return null;
    const folder = P.gapWall ? this.before(P.gapWall) : this.after(P.gapAfter);
    if (!folder) return null;
    // (another song's set time may fall into it: that one cuts in)
    let until = P.gapUntil, down = 0;
    if (P.gapWall && P.gapWall.gapFill === undefined && !this.gaps() && this.lent && this.lent.e === P.gapWall) until = Math.min(until, this.lent.until);
    for (const x of S.queue) if (x.playAt > t && x.playAt < until && !x.ff) until = x.playAt;
    // (a schedule is about to start, and fades the music out before its time — player.js, schedStart)
    const c = this.capT; if (c && t - c.seen < 2000 && c.at > t && c.at < until) { until = c.at; down = c.secs; }
    return { who, folder, until, down };
  }
  cap(at, secs) { if (this.who) this.capT = { at, secs, seen: Date.now() }; }
  // (called when a silence begins, when something is chosen for it, and by tick)
  sync() {
    const w = this.want();
    if (!w) { if (this.who) this.end(CUT, 'the silence was ended'); return; }
    const left = w.until - Date.now();
    this.down = w.down;
    if (this.who === w.who && this.folder === w.folder) {
      this.until = w.until;
      if (!this.t && !this.out && !this.again && !this.picking && left >= this.min * 1000) this.pick();      // (it was nearly over, and now lasts longer)
      return;
    }
    if (left < this.min * 1000) { if (this.who) this.end(CUT, 'the silence was ended'); return; }
    Object.assign(this, { who: w.who, folder: w.folder, until: w.until, soft: Math.min(this.softS(), left / 3000), held: this.holdNext, holdNext: false, bad: 0, said: false });
    this.arm();
    if (this.t) this.fade(CUT, 'another folder was chosen', () => this.pick()); else this.pick();
  }
  arm() { if (!this.timer) { this.timer = setInterval(() => this.tick(), this.tickMs); this.timer.unref?.(); } }
  // the next song of the folder
  async pick() {
    const no = ++this.no; this.picking = no;
    try { await this.pickOne(no); }
    catch (e) { this.P.log(`music in the silence: ${(e && e.message) || e}`); if (no === this.no && this.who) this.failed(`“${this.nameOf(this.folder)}” can’t fill the silence: ${(e && e.message) || e}`); }
    finally { if (this.picking === no) { this.picking = 0; this.P.changed(); } }
  }
  async pickOne(no) {
    const P = this.P, left = () => (this.until - Date.now()) / 1000, mine = () => no === this.no && !!this.who;
    clearTimeout(this.again); this.again = null; this.t = null; this.v = 0; P.changed();
    if (left() < this.min) { this.free(); return; }           // (what is left stays silent)
    const r = await P.folders.pickTracks(this.folder, { how: 'count', n: 1, order: P.S.fill.order, rep: 'round', done: 'again', cut: 'whole', sub: true, newSongs: 'join', then: 'next', fit: Math.max(1, left() * P.S.speed) });
    if (!mine()) return;
    if (!r || !r.ok || !r.tracks || !r.tracks.length) return this.failed(`“${this.nameOf(this.folder)}” can’t fill the silence: ${(r && r.error) || 'it has no songs'}`);
    if (left() < this.min / 2) { this.free(); return; }       // (it took too long)
    await this.engine();
    if (!mine()) return;
    // the sound card: the player's own engine lets go of it first (a song made ready there is opened again when the silence
    // is over), and so do the TV screen's videos
    await this.freeMain(); if (!mine()) return;
    if (this.letting) { await this.letting; if (!mine()) return; }
    await P.letGoSound('out'); if (!mine()) return;
    if (P.hwVolume) { await P.hwCheckSoon(); if (!mine()) return; }
    const t = this.t = r.tracks[0];
    this.src = this.nameOf(this.folder); this.up = 0; this.at = 0; this.d = +r.secs || 0; this.level(0);
    try { await this.eng.load({ file: t.path }, { paused: this.held }); }
    catch (e) { if (mine() && this.t === t) this.wrong(e.message); return; }
    if (!mine() || this.t !== t) return;
    this.bad = 0; this.said = false;
    if (!this.held) { this.up = now(); this.at = Date.now(); if (this.eng.state.paused) this.eng.play(); }
  }
  // nothing could be chosen (a drive that is off): silent, and asked again
  failed(why) {
    if (!this.said) { this.said = true; this.P.toast(`${why} — it is tried again every ${Math.round(this.retryMs / 1000)} seconds`, true); this.P.plog('⚠ ' + why); }
    this.t = null; this.free();
    clearTimeout(this.again); this.again = setTimeout(() => { this.again = null; if (this.who) this.pick(); }, this.retryMs); this.again.unref?.();
  }
  // this song can't be played: another one — not for ever
  wrong(msg) {
    const t = this.t; if (!t || !this.who) return;
    this.P.plog(`⤼ “${t.name}” · from folder “${this.nameOf(this.folder)}” — could not be played (${msg})`);
    if (++this.bad >= TRIES) { this.bad = 0; this.no++; this.failed(`The songs of “${this.nameOf(this.folder)}” can’t be played now`); return; }
    this.pick();
  }

  // ---- its sound ----
  engine() {
    if (!this.engReady) {
      const P = this.P, eng = P.makeEngine('gap');
      this.engReady = (async () => {
        eng.on('ended', () => { if (this.out || this.eng !== eng) return; this.logLine('played to the end'); this.pick(); });
        eng.on('error', (m) => { if (this.t && !this.out && !this.busy()) this.wrong(m); });
        eng.on('restarted', () => this.level(this.v));
        await eng.start();
        this.eng = eng;
        await eng.setDevice(this.card());
        eng.setSpeed(P.S.speed); eng.setLeveling(!!P.S.leveling);
      })();
      this.engReady.catch(() => { this.engReady = null; this.eng = null; });
    }
    return this.engReady;
  }
  card(id = this.P.sinkNow.out) { return id && id !== 'default' ? id : 'auto'; }
  // (the player's own card was changed: the music follows it)
  async setDevice(id) { if (this.eng) await this.eng.setDevice(this.card(id)); }
  setSpeed(x) { if (this.eng) this.eng.setSpeed(x); }
  setLeveling(on) { if (this.eng) this.eng.setLeveling(on); }
  // v: 0…1 of a fade (it sounds even when it rises as its square), × the player's volume, × the announcement button
  level(v = this.v) {
    this.v = v; if (!this.eng) return;
    const P = this.P, S = P.S;
    this.eng.setVolume(S.muted ? 0 : Math.pow(S.volume / 100, 2) * P.annMul * v * v);
  }
  // a song made ready for after the wait is opened then, not now
  async freeMain() {
    const P = this.P;
    if (P.playing || (P.loading && P.wantPlay)) { this.end(CUT, 'the silence was ended'); return; }      // (a song has started meanwhile: the card is its own)
    if ((P.loading && !P.wantPlay) || (P.main.state.loaded && P.main.state.paused)) { P.cancelPending(); P.loading = false; clearTimeout(P.ytHint); P.needsLoad = { startAt: 0 }; }
    if (P.main.letGo) await P.main.letGo(); else P.main.stop();
  }
  // the engine stops and lets go of the card
  free() {
    if (!this.eng) return Promise.resolve();
    this.level(0);
    const eng = this.eng;
    const p = this.letting = Promise.resolve().then(() => (eng.letGo ? eng.letGo() : eng.stop())).catch(() => {}).then(() => { if (this.letting === p) this.letting = null; for (const f of this.waits.splice(0)) f(); });
    return p;
  }
  // another song is about to be opened on the card (or a phone plays on it): the music goes, and the card is free then
  letGo(why = 'the silence was ended') {
    if (!this.eng) { if (this.who) this.end(QUICK, why); return Promise.resolve(); }
    if (this.who) this.end(QUICK, why);
    this.cut(QUICK);
    if (!this.out) return this.letting || Promise.resolve();
    return new Promise((r) => { this.waits.push(r); setTimeout(r, 3000).unref?.(); });
  }
  tick() {
    const P = this.P, t = now();
    if (this.out) {
      if (!this.who && (P.playing || P.schedRun)) this.cut();         // (something else sounds now)
      const o = this.out, v = o.v * clamp(1 - (t - o.at) / o.ms, 0, 1);
      this.level(v);
      if (v > 0) return;
      this.out = null; this.logLine(o.why);
      // (what was to follow: only while this silence lasts)
      if (o.then && this.who && this.want()) { this.eng.stop(); this.t = null; o.then(); return; }
      this.off();
      return;
    }
    this.sync();
    if (!this.who || this.out || !this.t || !this.up) return;
    const left = (this.until - Date.now()) / 1000 - EARLY;
    this.level(clamp(Math.min((t - this.up) / (this.soft * 1000), left / (this.down || this.soft)), 0, 1));
    if (left > 0) return;
    this.logLine('faded out at the end of the silence');
    this.no++; this.t = null; this.free(); P.changed();
  }
  // it fades out from where it is, then stops — or goes on with something else
  fade(secs, why, then = null) {
    this.no++; clearTimeout(this.again); this.again = null;
    if (!this.t || !this.eng || this.eng.state.paused || !(this.v > 0)) {
      this.logLine(why); if (then) { if (this.eng) this.eng.stop(); this.t = null; then(); } else this.off();
      return;
    }
    this.out = { at: now(), ms: Math.max(0.05, secs) * 1000, v: this.v, why, then };
    this.arm();
  }
  // a long fade-out is cut short: something else sounds now, or Stop
  cut(secs = CUT) {
    const o = this.out; if (!o || o.then || o.ms - (now() - o.at) <= secs * 1000) return;
    Object.assign(o, { at: now(), ms: secs * 1000, v: this.v });
  }
  // the silence is over (secs: how long it fades out)
  end(secs, why = '') {
    if (!this.who) return;
    if (this.until - Date.now() < 1200) why = 'faded out at the end of the silence';
    this.who = null;
    if (this.until > Date.now()) secs = Math.min(secs, Math.max(CUT, (this.until - Date.now()) / 1000));      // (a long one ends when the next song starts)
    if (this.out) this.out.then = null; else this.fade(secs, why);
    this.P.changed();                              // (the pages show the queue again)
  }
  off() {
    clearInterval(this.timer); this.timer = null; clearTimeout(this.again); this.again = null;
    Object.assign(this, { who: null, t: null, out: null, held: false, up: 0, v: 0, picking: 0, capT: null, down: 0 }); this.no++;
    this.free(); this.P.changed(); this.P.saveSoon();
  }
  async close() {
    if (this.t && !this.out) this.logLine('the player was closed');
    clearInterval(this.timer); clearTimeout(this.again); this.timer = this.again = null; this.who = this.t = this.out = null; this.no++;
    for (const f of this.waits.splice(0)) f();
    if (this.engReady) { await this.engReady.catch(() => {}); if (this.eng) await this.eng.quit(); }
  }

  // ---- the player's buttons, while it plays ----
  toggle() {
    if (!this.t) this.held = !this.held;              // (being chosen: it will not start, or start after all)
    else if (this.held) { this.held = false; this.up = now(); if (!this.at) this.at = Date.now(); this.level(0); this.eng.play(); }
    else { this.held = true; this.eng.pause(); }
    this.P.changed(); this.P.saveSoon();
  }
  next() { if (!this.out) { this.held = false; this.fade(0.5, 'Next', () => this.pick()); this.P.changed(); } }
  seek(s) { if (this.eng && this.t && this.eng.state.duration) { this.eng.seek(clamp(+s || 0, 0, Math.max(0, this.eng.state.duration - 0.5))); this.P.changed(); } }
  // the Play log: as any other song
  logLine(how) {
    const P = this.P, t = this.t, at = this.at; this.at = 0; if (!t || !at) return;
    const secs = how === 'played to the end' ? Math.round(this.dur) : Math.round(this.pos), d = this.dur;
    if (secs < 2) return;
    P.plog(`♪ “${t.name}” · from folder “${this.src}”, in the silence · ${P.clockFmt(at, true)}–${P.clockFmt(Date.now(), true)} · played ${fmtTime(secs)}${d ? ` of ${fmtTime(d)}` : ''} — ${how || 'the silence was ended'}`);
  }

  // ---- the last of the queue is over, and a song with a set time is still to come: music until then ----
  first() { return this.P.S.queue.filter(t => t.playAt && !t.ff).sort((a, b) => a.playAt - b.playAt)[0] || null; }
  // will music fill the time from now until its set time?
  fills(e) { return !!e && !!e.playAt && !e.ff && !this.P.S.stopEach && this.P.clockRight() && e.playAt - Date.now() > this.min * 1000 && !!this.before(e); }
  trail() { const e = this.first(); return this.fills(e) ? e : null; }
  trailGo(e) {
    const P = this.P, S = P.S;
    P.fillStop(); P.queueEnded = false;
    if (S.shuffle) P.shuffleDone = new Set(S.queue);      // (at random: the songs before it have had their turn)
    // (“Clear at end”: the list that has ended goes; what still waits for its set time stays)
    if (S.clearEnd) { S.queue = S.queue.filter(t => t.playAt && !t.ff); S.current = -1; S.shuffleHistory = []; }
    // (songs that have played stand below it — its time was set when they were on: its turn is after them. Others set for the
    // same moment go with it, in the order they stand)
    const cur = S.queue[S.current]; let last = S.queue.length - 1;
    while (last >= 0 && !P.atBehind(S.queue[last])) last--;
    if (!S.shuffle && S.queue.indexOf(e) < last) {
      const set = S.queue.filter(t => t === e || (t !== cur && t.playAt && !t.ff && Math.abs(t.playAt - e.playAt) <= 1000)), end = S.queue[last];
      S.queue = S.queue.filter(t => !set.includes(t)); S.queue.splice(S.queue.indexOf(end) + 1, 0, ...set);
      S.current = cur ? S.queue.indexOf(cur) : -1;
    }
    P.atWaitFor(e); P.queueChanged();
  }
  // (nothing plays now, and nothing is to come but that one) → does it?
  trailNow() {
    const P = this.P, e = !P.schedRun && !P.phone && !P.playing && !(P.loading && P.wantPlay) ? this.trail() : null;
    if (e) this.trailGo(e);
    return !!e;
  }
  // (the entry became another track — timing.js, swapEntry)
  swap(old, e) { if (this.who === old) this.who = e; if (this.lent && this.lent.e === old) this.lent.e = e; }

  // ---- choosing it ----
  // every silence of the queue: [entry, 'wall' (before its set time) | 'wait' (after it)]
  all() {
    const out = [];
    for (const t of this.P.S.queue) { if (t.playAt && !t.ff && !t.atPass) out.push([t, 'wall']); if (this.P.hasWait(t)) out.push([t, 'wait']); }
    return out;
  }
  of([t, kind]) { return kind === 'wall' ? this.before(t) : this.after(t); }
  // list: as all() gives it · c: '' silent · '*' the default folder · a folder
  set(list, c, said = '') {
    if (!list.length) return { ok: false, error: 'There is no silence in the queue' };
    if (c === '*' && !this.P.S.fill.folder) return { ok: false, error: 'Choose the default folder first', noFolder: true };
    for (const [t, kind] of list) { if (kind === 'wall') t.gapFill = c; else if (c) t.waitFill = c; else delete t.waitFill; }
    this.changed();
    const f = this.dir(c), what = said || (list[0][1] === 'wall' ? `the silence before “${list[0][0].name}”` : `the wait after “${list[0][0].name}”`);
    return { ok: true, msg: f ? `Music from “${this.nameOf(f)}” fills ${what}` : `${what[0].toUpperCase()}${what.slice(1)} stays silent` };
  }
  setAll(c) { const l = this.all(); return this.set(l, c, l.length === 1 ? 'the silence in the queue' : `the ${l.length} silences in the queue`); }
  changed() {
    const P = this.P;
    P.queueChanged(); this.sync();
    if (P.queueEnded) this.trailNow();                 // (the queue has ended, and is silent until a set time: the music starts now)
  }
}

module.exports = { GapFill, MIN };
