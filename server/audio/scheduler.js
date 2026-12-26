// Scheduler: songs that play at set times — every day, on a date (e.g. today only), or on selected weekdays,
// at one or more times a day, on the player's sound card or on another card. This file keeps the schedules
// and decides when one is due; the player plays it (player.schedulePlay).
// Times are the Pi's own clock (its time zone). A schedule fires once per time; a time missed while the Pi
// was off is not played late (only within 2 minutes, in case the Pi was busy at that moment).
//
// Songs on a NAS or a pendrive are copied to the Pi (<music>/Scheduled) when a schedule is saved, so they play
// even when the NAS is off or the pendrive is out at that time. A schedule song is then { path: the Pi copy,
// from: where it came from }. A NAS that is off: tried again every minute. Copies no schedule uses any more are
// removed (only copies made here; songs uploaded into that folder are kept).
//
// “Ends at” (finish: the times that are END times): the songs finish at that time — their lengths are added up (on the
// player's card less the silence that is skipped, at the playing speed) and they start that much earlier. The lengths are
// measured ahead and kept (schedLengths: by the file's size and date, so one replaced under its name is measured again),
// as the start has to be known before it comes. A YouTube live has no length, so it can't be used. Everything else (the
// day, skips, "already played") still goes by the time that was chosen.
//
// Skips ("Coming up" › Skip): skips holds 'YYYY-MM-DD HH:MM' keys of times that are not to play (Undo puts one back);
// songSkips { 'YYYY-MM-DD HH:MM': [song path] } holds the songs skipped at one time — the other songs play. Both are
// kept only for yesterday on. The schedule log (opts.schedLog, play-log.js) says what each schedule did.
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { isInside, withTimeout, YT_WATCH, YT_LIVE_PAGE } = require('./util');
const { clockSecs } = require('./timing');
// an end time ("until", e.g. a YouTube live 07:00 – 08:30): ends[start] = 'HH:MM'. At it the scheduled songs stop
// (then what "after" says); a Pi switched on between the start and the end still plays it (late). An end at or
// before the start is the next day (23:00 – 01:00).

const GRACE_MS = 2 * 60000;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hms = (d) => `${hm(d)}:${pad(d.getSeconds())}`;
const MAX_RUN = 12 * 3600;          // “ends at”: the longest its songs may be (seconds)
const LEN_EVERY = 2 * 60000;        // …and how often their files are looked at again (one replaced under its name)
const SOFT = [-1, 5, 10, 15, 30, 60];          // “when its time comes”: wait for the playing song — however long (-1), or so many minutes at most
const LIVE_FINISH = 'A YouTube live has no length, so it can’t use “Ends at” — use “Starts at” with “until”';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const firstTime = (it) => [...(it.times || [])].sort()[0] || '99:99';
// “fade the playing song out … s before the time” (0: off; on the player's card only — elsewhere nothing to fade)
const preOf = (it) => Math.max(0, Math.min(300, Math.round(+(it && it.fadeBefore) || 0)));
const byTime = (a, b) => firstTime(a).localeCompare(firstTime(b)) || String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
const songName = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
const slen = (secs) => { secs = Math.max(0, Math.round(+secs || 0)); const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), x = secs % 60; return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`; };

class Scheduler {
  // opts: cfg, player, log, now (tests), tickMs, folder (the Pi copies), storage (NAS / pendrive places)
  constructor(opts) {
    this.cfg = opts.cfg; this.player = opts.player;
    this.log = opts.log || (() => {});
    // the schedule log (play-log.js): lines for people to read — what played, when, what was skipped (none: no log)
    this.hist = opts.schedLog ? (lines) => { try { opts.schedLog.write(lines); } catch {} } : () => {};
    this.skipLogged = new Set();
    this.now = opts.now || (() => new Date());
    this.tickMs = opts.tickMs || 5000;
    this.timer = null;
    this.folder = opts.folder || null;
    this.storage = opts.storage || null;
    this.onSaved = opts.onSaved || null;        // a schedule was added / changed / deleted (the backup follows)
    this.syncing = null; this.syncAgain = false; this.lastSync = 0; this.announce = false;
    // the Pi's clock can be trusted (internet time, a clock chip that kept the time, or set by hand from a phone).
    // Until then nothing plays at a time: a Pi without internet and without a clock chip starts with a wrong time.
    this.clockOk = opts.clockOk || (() => true);
    this.waitLogged = false;
    // (the player's own times — a song's set time, “Stop at…” — wait for the right clock too)
    if (this.player && !this.player.clockOk) this.player.clockOk = this.clockOk;
    // the schedules with an end time that were playing when the player stopped (a restart, a power cut; the player keeps
    // them, "schedOn"): before their end time they are started again, once — [{ id, time, until }]
    const on = this.cfg.get('schedOn', null);
    this.wasOn = on && Array.isArray(on.items) ? on.items.filter(x => x && x.id && TIME_RE.test(String(x.time || ''))).map(x => ({ id: x.id, time: x.time, until: +on.until || 0 })) : [];
    // “ends at”: (file) → its length in seconds (0: can't be read) — ffprobe; a length the player knows already will do
    // when the file can't be read now
    this.measure = opts.measure || (async (f) => { const D = this.player.durations; return (D && ((await D.probe(f)) || D.get(f))) || 0; });
    this.measuring = null; this.lenAt = 0;
  }
  // waiting for the right clock: no time is due, none is shown as coming
  clockWaiting() {
    const ok = !!this.clockOk();
    if (!ok && !this.waitLogged) { this.waitLogged = true; this.log('scheduler: the Pi’s clock is not right yet (no internet time) — scheduled songs wait for it'); }
    if (ok && this.waitLogged) { this.waitLogged = false; this.log('scheduler: the clock is right — scheduled songs play at their times'); }
    return !ok;
  }
  items() { return this.cfg.get('schedules', []); }
  // the end of the time t (a start) on day — or null: no end time (the songs play to their end)
  endOf(it, t, day) {
    const e = it.ends && it.ends[t];
    if (!e || !TIME_RE.test(e)) return null;
    const [h, m] = t.split(':').map(Number), [eh, em] = e.split(':').map(Number);
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), eh, em);
    if (end <= start) end.setDate(end.getDate() + 1);
    return end;
  }
  on() { return this.cfg.get('schedulerOn', true) !== false; }
  // ---- “ends at”: how long the songs are, so the start can be worked out ----
  isFinish(it, t) { return Array.isArray(it.finish) && it.finish.includes(t); }
  hasFinish(it) { return Array.isArray(it.finish) && it.finish.length > 0; }
  // where a song plays from: its Pi copy (a copy that is gone: from where it came from) — as the player does
  playPath(s) { return s.from && !this.exists(s.path) ? s.from : s.path; }
  // the songs whose lengths decide the start: k as songSkips knows them, file as they are played
  timedSongs(it) { return (it.songs || []).map(s => ({ k: s.path, name: s.name || songName(s.path), file: this.playPath(s), alt: s.from || s.path })); }
  onMain(it) { return this.player.isMainCard ? !!this.player.isMainCard(it.card) : !it.card || it.card === 'main'; }
  fadeLen() { const f = this.player.fadeNow ? +this.player.fadeNow() : 3; return f > 0 && f <= 60 ? f : 3; }
  // how long a measured file plays: on the player's card at its speed, less the silence it skips (as the player does —
  // Settings › Skip silence); on another card as it is
  playSecs(it, e) {
    if (!e || !(e.d > 0)) return 0;
    if (!this.onMain(it)) return e.d;
    const P = this.player;
    return clockSecs(e.d, P.trimOn && e.a !== undefined ? { a: e.a >= 0.4 ? e.a : 0, b: e.b >= 0.8 ? e.b : 0 } : null, (P.S && P.S.speed) || 1);
  }
  // { secs (without the skipped ones), each: { k: secs }, pending: some not measured yet, unknown: names that can't be read }
  runLength(it, off = []) {
    const cache = this.cfg.get('schedLengths', {}), skip = new Set(off), each = {}, unknown = [];
    let secs = 0, pending = false;
    for (const x of this.timedSongs(it)) {
      const e = cache[x.file] || cache[x.alt];
      if (!e) { pending = true; continue; }
      const d = this.playSecs(it, e);
      if (!(d > 0)) { unknown.push(x.name); continue; }
      each[x.k] = d;
      if (!skip.has(x.k)) secs += d;
    }
    return { secs, each, pending, unknown };
  }
  // the time t of a day: tm (that time), at (when its songs start — earlier than tm with “ends at”)
  startOf(it, t, day) {
    const [h, m] = t.split(':').map(Number);
    const tm = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
    if (!this.isFinish(it, t)) return { tm, at: tm, finish: false };
    const r = this.runLength(it, (it.songSkips || {})[`${ymd(tm)} ${t}`] || []);
    return { tm, at: new Date(tm.getTime() - Math.min(r.secs, MAX_RUN) * 1000), finish: true, secs: r.secs, pending: r.pending };
  }
  // Skip silence is on and this file's silence would be skipped (songs from files; not videos, not YouTube)
  wantsTrim(file) { const P = this.player; return !!(P.trimOn && P.silence && P.trimFor && P.trimFor({ path: file, ext: path.extname(file).slice(1) })); }
  // some length is not known yet (or, with Skip silence just turned on, the silence at a song's ends)
  lengthsWaiting() {
    const cache = this.cfg.get('schedLengths', {});
    return this.items().some(it => this.hasFinish(it) && this.timedSongs(it).some(x => { const e = cache[x.file]; return !e || (e.d > 0 && e.s !== undefined && e.a === undefined && this.wantsTrim(x.file)); }));
  }
  // a YouTube video's length (seconds; 0: not known — a live stream, or YouTube can't be asked now)
  async ytSecs(link) {
    const P = this.player, id = (YT_WATCH.exec(link) || [])[1];
    if (!id || !P.S || !P.S.ytInfo) return 0;
    let i = P.S.ytInfo[id];
    if (!(i && (i.d || i.l)) && P.youtube && P.youtube.resolveVideo) {
      const r = await Promise.resolve(P.youtube.resolveVideo(id)).catch(() => null), v = r && r.items && r.items[0];
      if (v) { P.rememberYt(v); i = P.S.ytInfo[id]; }
    }
    return (i && !i.l && +i.d) || 0;
  }
  // one file's length (and the silence at its ends), kept with its size and date → true when something changed
  async measureFile(file) {
    const old = this.cfg.get('schedLengths', {})[file];
    let e;
    if (YT_WATCH.test(file)) {
      if (old && old.d > 0) return false;
      const d = await withTimeout(this.ytSecs(file).catch(() => 0), 30000, 0);
      e = { d: Math.round((+d || 0) * 10) / 10 };
    } else {
      const st = await withTimeout(fsp.stat(file).catch(() => null), 8000, null);
      if (!st || !st.isFile()) {
        if (old) return false;          // (its drive is away: the length last seen stays)
        e = { d: 0 };
      } else {
        const P = this.player, s = st.size, m = Math.round(st.mtimeMs), trim = this.wantsTrim(file);
        if (old && old.s === s && old.m === m && old.d > 0 && (!trim || old.a !== undefined)) return false;
        const d = await withTimeout(Promise.resolve().then(() => this.measure(file)).catch(() => 0), 60000, 0);
        e = { s, m, d: Math.round((+d || 0) * 10) / 10 };
        if (e.d > 0 && P.durations) P.durations.set(file, e.d);          // (the pages show the same length)
        if (trim && e.d > 0) {
          const z = await withTimeout(Promise.resolve().then(() => P.silence.get(file)).catch(() => null), 60000, null);
          e.a = z ? z.a : 0; e.b = z ? z.b : 0;
        }
      }
    }
    if (old && JSON.stringify(old) === JSON.stringify(e)) return false;
    this.cfg.set({ schedLengths: { ...this.cfg.get('schedLengths', {}), [file]: e } });
    return true;
  }
  async measureItem(it) { let changed = false; for (const x of this.timedSongs(it)) if (await this.measureFile(x.file)) changed = true; return changed; }
  // the lengths of every “ends at” schedule; one pass at a time, asked again meanwhile: once more
  measureLengths() {
    if (this.measuring) { this.measureAgain = true; return this.measuring; }
    this.measuring = (async () => {
      do { this.measureAgain = false; await this.doMeasure(); } while (this.measureAgain);
    })().catch(e => this.log(`scheduler: lengths: ${e.message}`)).finally(() => { this.measuring = null; });
    return this.measuring;
  }
  async doMeasure() {
    this.lenAt = Date.now();
    const used = new Set();
    let changed = false;
    for (const it of this.items()) {
      if (!this.hasFinish(it)) continue;
      for (const x of this.timedSongs(it)) { used.add(x.file); used.add(x.alt); }
      if (await this.measureItem(it)) changed = true;
    }
    // (lengths no “ends at” schedule needs any more are forgotten)
    const cache = Object.entries(this.cfg.get('schedLengths', {})), keep = cache.filter(([f]) => used.has(f));
    if (keep.length !== cache.length) this.cfg.set({ schedLengths: Object.fromEntries(keep) });
    if (changed) { this.cfg.saveNow(); this.changed(); }
  }
  // for the editor: how long these songs play (“ends at” shows when they would start) → { ok, secs, unknown, starts, songs }
  async preview(x) {
    x = x && typeof x === 'object' ? x : {};
    const it = { card: String(x.card || 'main'), songs: (Array.isArray(x.songs) ? x.songs : []).slice(0, 200)
      .map(s => ({ path: String((s && s.path) || ''), name: String((s && s.name) || ''), ...(s && s.from ? { from: String(s.from) } : {}) })).filter(s => s.path) };
    if (it.songs.some(s => YT_LIVE_PAGE.test(s.path))) return { ok: false, error: LIVE_FINISH };
    await this.measureItem(it);
    const r = this.runLength(it), starts = {};
    for (const t of [...new Set((Array.isArray(x.finish) ? x.finish : []).map(String))].filter(t => TIME_RE.test(t))) {
      const [h, m] = t.split(':').map(Number);
      starts[t] = hms(new Date(new Date(2000, 0, 2, h, m, 0, 0).getTime() - Math.min(r.secs, MAX_RUN) * 1000));
    }
    const one = (n) => Math.round(n * 10) / 10;
    return { ok: true, secs: one(r.secs), unknown: r.unknown, starts, songs: this.timedSongs(it).map(s => ({ path: s.k, name: s.name, secs: one(r.each[s.k] || 0) })) };
  }
  start() {
    this.tick(); this.timer = setInterval(() => this.tick(), this.tickMs); this.timer.unref?.();
    this.syncCopies().catch(() => {});
  }
  stop() { clearInterval(this.timer); }
  changed() { this.player.ver.sched++; this.refreshSoon(); this.player.changed(); }
  // what plays within the next hour: shown at the top of the queue (amber), with the time and the songs
  upcoming(within = 3600000, now = this.now()) {
    if (!this.on() || !this.clockOk()) return [];
    const out = [];
    for (const it of this.items()) {
      if (!it.enabled) continue;
      // the songs: [key (the song's path), name, seconds] (“ends at”: as long as each plays by the clock)
      const len = this.hasFinish(it) ? this.runLength(it).each : {};
      const all = (it.songs || []).map(s => [s.path, s.name || songName(s.path), len[s.path] || this.songSecs(s)]);
      const skips = it.skips || [], songSkips = it.songSkips || {};
      const main = !!this.player.isMainCard(it.card);
      for (let d = 0; d < 2; d++) {          // today, and tomorrow just after midnight
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
        if (!this.dayMatches(it, day)) continue;
        for (const t of it.times || []) {
          // (“ends at”: at is when its songs start; the day, skips and "already played" go by the chosen time, w.tm)
          const w = this.startOf(it, t, day), at = w.at;
          const end = w.finish ? null : this.endOf(it, t, day);
          if (at - now > within || now - at >= (end ? Math.max(GRACE_MS, end - at) : GRACE_MS) || (it.fired || []).includes(`${ymd(w.tm)} ${t}`)) continue;
          const when = `${ymd(w.tm)} ${t}`, off = new Set(songSkips[when] || []);
          const list = all.map(([k, n, secs]) => ({ k, name: n, ...(secs ? { secs: Math.round(secs) } : {}), ...(off.has(k) ? { skipped: true } : {}) }));
          const songs = list.filter(x => !x.skipped).map(x => x.name);
          out.push({ id: it.id, key: `${it.id} ${when}`, name: it.name || '', time: t, ...(end ? { until: hm(end) } : {}),
            ...(w.finish ? { finish: true, start: hms(at), secs: Math.round(w.secs * 10) / 10, ...(w.pending ? { pending: true } : {}) } : {}), date: ymd(w.tm), at: at.getTime(), mins: Math.max(0, Math.ceil((at - now) / 60000)),
            songs: songs.slice(0, 20), count: songs.length, list: list.slice(0, 200), main, card: main ? '' : (this.player.deviceLabel(it.card) || 'another sound card'), after: it.after || 'resume',
            // (“ends at” on the player's card: the music's fade-out ends as its songs start)
            ...(main && (preOf(it) || w.finish) ? { pre: preOf(it) || this.fadeLen() } : {}),
            // (it waits for the song playing then: only on the player's card, and not for a time that is an end)
            ...(main && it.soft && !w.finish ? { soft: it.soft } : {}),
            ...(list.length && !songs.length ? { allSkipped: true } : {}), ...(skips.includes(when) ? { skipped: true } : {}) });
        }
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
  // a schedule song's length (seconds) when it is known — shown in Coming up
  songSecs(s) { try { return (this.player.dur && this.player.dur({ path: s.path })) || 0; } catch { return 0; } }
  // the pages see it in the player's state; it changes as time goes by (checked with each tick)
  refreshSoon() {
    const soon = this.upcoming();
    const sig = JSON.stringify(soon);
    if (sig === this.soonSig) return;
    this.soonSig = sig; this.player.schedSoon = soon; this.player.changed();
  }
  save(list) { this.cfg.set({ schedules: list }); this.changed(); this.onSaved?.(); }
  // a file has a new place (a YouTube download that waited on the Pi reached its save folder, or went on to the NAS):
  // the schedules that name it follow, with what is skipped of them. → true: one of them did
  pathMoved(from, to) {
    if (!from || !to || from === to) return false;
    const names = (it) => (it.songs || []).some(s => s.path === from) || Object.values(it.songSkips || {}).some(l => Array.isArray(l) && l.includes(from));
    if (!this.items().some(names)) return false;
    this.save(this.items().map(it => (!names(it) ? it : { ...it, songs: (it.songs || []).map(s => (s.path === from ? { ...s, path: to } : s)),
      ...(it.songSkips ? { songSkips: Object.fromEntries(Object.entries(it.songSkips).map(([k, l]) => [k, Array.isArray(l) ? l.map(p => (p === from ? to : p)) : l])) } : {}) })));
    return true;
  }

  dayMatches(it, d) {
    if (it.repeat === 'daily') return true;
    if (it.repeat === 'date') return it.date === ymd(d);
    if (it.repeat === 'days') return Array.isArray(it.days) && it.days.includes(d.getDay());
    return false;
  }
  // every few seconds: is a time due now?
  tick() {
    if (this.on() && !this.clockWaiting()) this.fireDue();
    this.refreshSoon();
    // songs still waiting to be copied to the Pi (NAS off when the schedule was saved): try again every minute
    if (Date.now() - this.lastSync > 60000 && this.waitingCopies()) this.syncCopies().catch(() => {});
    // every 10 minutes: songs replaced on the NAS / pendrive under their name are copied again
    else if (this.lastSync && Date.now() - this.lastSync > 10 * 60000 && Object.keys(this.cfg.get('schedCopies', {})).length) this.syncCopies().catch(() => {});
    // “ends at”: new songs are measured at once, all of them are looked at again every 2 minutes
    if (!this.measuring && (Date.now() - this.lenAt > LEN_EVERY ? this.items().some(it => this.hasFinish(it)) || Object.keys(this.cfg.get('schedLengths', {})).length : this.lengthsWaiting())) this.measureLengths();
  }
  fireDue() {
    const now = this.now();
    // (yesterday's times too — only one whose end time is after midnight, 23:00 – 01:00: it is still on)
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    // (…and tomorrow's: a time just after midnight that comes early — “fade out before”, or “ends at”: its songs start
    // before midnight)
    const tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    for (const it of this.items()) for (const day of [now, yest, tom]) {
      if (!it.enabled || !this.dayMatches(it, day)) continue;
      for (const t of it.times || []) {
        // (“ends at”: its songs start that much earlier — a length still being read: the next tick)
        const when = this.startOf(it, t, day);
        if (when.pending) continue;
        const due = when.at;
        const late = now - due;
        // with an end time: still played late, until the end (a Pi switched on during a live stream's time)
        const end = when.finish ? null : this.endOf(it, t, day);
        if (day === yest && !end) continue;
        // “fade out … s before the time”: it comes that much early (and a tick more) — the player starts its songs at the time.
        // “Ends at”: the songs must start to the second, so it always comes early, and on the player's card the music's
        // fade ends at the start
        const pre = preOf(it) || (when.finish && this.onMain(it) ? this.fadeLen() : 0), early = pre || when.finish ? pre * 1000 + this.tickMs + 1000 : 0;
        if (late < -early || late > (end ? Math.max(GRACE_MS, end - due - 30000) : GRACE_MS)) continue;
        const key = `${ymd(day)} ${t}`;
        // played already — but it was on when the player stopped (a restart, a power cut) and its end time has not come:
        // it is started again, once
        const was = this.wasOn.find(x => x.id === it.id && x.time === t);
        const again = (it.fired || []).includes(key) && !!end && late >= 0 && !!was && was.until > Date.now();
        if ((it.fired || []).includes(key) && !again) continue;
        if (was) this.wasOn = this.wasOn.filter(x => x !== was);        // (once — and not after it has played anew)
        if ((it.skips || []).includes(key)) {          // skipped ("Coming up" › Skip): nothing plays
          // (written once; not marked as played: Undo still plays it late, within its time)
          if (!this.skipLogged.has(`${it.id} ${key}`)) {
            this.skipLogged.add(`${it.id} ${key}`);
            this.hist(`·  “${it.name || 'Schedule'}” at ${t} — skipped (Coming up › Skip): nothing played`);
          }
          continue;
        }
        if (!again) this.markFired(it.id, key);
        this.log(`scheduler: “${it.name || 'schedule'}” ${when.finish ? `to end at ${t}, starts ${hms(due)}` : `due at ${t}`}${end ? ` until ${hm(end)}` : ''}${again ? ' (it was on when the player stopped: it goes on)' : late > GRACE_MS ? ` (${Math.round(late / 60000)} min late)` : ''}`);
        // (the time as the player's clock has it: the scheduler's clock may be another one in tests)
        const extra = { ...(late < 0 ? { startAt: Date.now() - late, pre } : {}), ...(when.finish ? { finish: true, starts: hms(due) } : {}) };
        Promise.resolve(this.fire(it, t, end ? end - now : 0, (it.songSkips || {})[key] || [], false, extra)).catch((e) => this.log(`scheduler: ${e.message}`));
      }
    }
  }
  // the player plays it. endIn (ms): the scheduled songs stop then. off: the songs skipped at this time ("Coming up" ›
  // its songs › Skip) — they are left out
  // extra: { startAt, pre } — it came early to fade the music out before its time (fadeBefore) · { finish, starts } — the
  // time is when its songs end (“ends at”), they start at starts ('HH:MM:SS')
  fire(it, label, endIn = 0, off = [], byHand = false, extra = {}) {
    const skip = new Set(off);
    const list = (it.songs || []).filter(s => !skip.has(s.path));
    const nm = it.name || 'Schedule';
    const lines = [`▶  “${nm}” ${extra.finish ? `to end at ${label} (starts ${extra.starts})` : `at ${label}`}${byHand ? ' (Run now — tried by hand)' : ''} — ${list.length} song${list.length === 1 ? '' : 's'}${endIn ? `, until ${hm(new Date(this.now().getTime() + endIn))}` : ''}${this.cardWords(it)}`];
    if (list.length) lines.push(`     songs: ${list.map(s => s.name || songName(s.path)).join(' · ')}`);
    if (skip.size) lines.push(`     skipped beforehand (Coming up): ${[...skip].map(songName).join(' · ')}`);
    if (!list.length && (it.songs || []).length) {
      lines.push('     every song was skipped — nothing played'); this.hist(lines);
      this.log(`scheduler: “${nm}”: every song skipped at ${label}`);
      return { ok: true, msg: 'Every song was skipped — nothing played' };
    }
    this.hist(lines);
    return this.player.schedulePlay(skip.size ? { ...it, songs: list } : it, label, { endIn, ...extra });
  }
  cardWords(it) { return it.card && !(this.player.isMainCard ? this.player.isMainCard(it.card) : it.card === 'main') ? ' · on another sound card' : ''; }
  // ---- what the player says really happened (the schedule log) ----
  // ev: { kind: 'song', id, name, time, title, outcome: 'played'|'skipped'|'notReached'|'takenOut', why, from, to (ms),
  //       secs (played), dur }  |  { kind: 'end', id, name, time, how, then, played, skipped, from, to }  |  { kind: 'note', id, name, time, text }
  report(ev) {
    if (!ev || typeof ev !== 'object') return { ok: false };
    const it = this.items().find(x => x.id === ev.id);
    const nm = String(ev.name || (it && it.name) || 'Schedule').slice(0, 120), title = String(ev.title || '').slice(0, 200);
    const t = (ms) => (ms ? new Date(+ms).toTimeString().slice(0, 8) : '');
    if (ev.kind === 'song') {
      if (ev.outcome === 'played') this.hist(`     ♪ played       ${title} — ${t(ev.from)}–${t(ev.to)} (${slen(ev.secs)}${ev.dur && Math.abs(ev.dur - ev.secs) > 3 ? ` of ${slen(ev.dur)}` : ''})${ev.why ? ` · ${ev.why}` : ''}`);
      else {
        const what = ev.outcome === 'takenOut' ? 'taken out  ' : ev.outcome === 'notReached' ? 'not played ' : 'skipped    ';
        const when = ev.from ? ` — ${t(ev.from)}–${t(ev.to)}, after ${slen(ev.secs)}${ev.dur ? ` of ${slen(ev.dur)}` : ''}` : '';
        this.hist(`     ⤼ ${what}  ${title}${when}${ev.why ? ` (${ev.why})` : ''}`);
      }
      return { ok: true };
    }
    if (ev.kind === 'end') {
      const mins = ev.from && ev.to ? Math.round((ev.to - ev.from) / 60000) : 0;
      this.hist(`■  “${nm}” at ${ev.time} ${ev.how || 'finished'} — ${ev.played || 0} played${ev.skipped ? `, ${ev.skipped} skipped` : ''}${ev.from ? ` · ${t(ev.from).slice(0, 5)}–${t(ev.to).slice(0, 5)} (${mins} min)` : ''}${ev.then ? ` · then ${ev.then}` : ''}`);
      return { ok: true };
    }
    if (ev.kind === 'note') { this.hist(`·  “${nm}”${ev.time ? ` at ${ev.time}` : ''}: ${String(ev.text || '').slice(0, 300)}`); return { ok: true }; }
    return { ok: false };
  }
  // ---- skipping a time ("Coming up" › Skip) ----
  // wholeDay: every time of that day too
  skip(id, date, time, wholeDay = false) {
    if (!DATE_RE.test(String(date)) || !TIME_RE.test(String(time))) return { ok: false, error: 'That time was not found' };
    const it = this.items().find(x => x.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    const [y, mo, d] = date.split('-').map(Number);
    const day = new Date(y, mo - 1, d);
    const keys = wholeDay ? (this.dayMatches(it, day) ? it.times || [] : []).map(t => `${date} ${t}`) : [`${date} ${time}`];
    if (!keys.includes(`${date} ${time}`)) keys.push(`${date} ${time}`);
    const skips = [...new Set([...this.keepSkips(it.skips), ...keys])];
    this.cfg.set({ schedules: this.items().map(x => (x.id === id ? { ...x, skips } : x)) }); this.cfg.saveNow();
    this.changed();
    this.hist(`·  Coming up: “${it.name || 'Schedule'}” ${wholeDay && keys.length > 1 ? `— all its times on ${date} skipped` : `at ${time} (${date}) will be skipped`}`);
    return { ok: true, msg: wholeDay && keys.length > 1 ? `“${it.name || 'Schedule'}” skipped ${date === ymd(this.now()) ? 'today' : `on ${date}`}` : `“${it.name || 'Schedule'}” at ${time} skipped` };
  }
  unskip(id, date, time) {
    const it = this.items().find(x => x.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    const skips = this.keepSkips(it.skips).filter(k => k !== `${date} ${time}`);
    this.cfg.set({ schedules: this.items().map(x => (x.id === id ? { ...x, skips } : x)) }); this.cfg.saveNow();
    this.skipLogged.delete(`${id} ${date} ${time}`);
    this.changed();
    this.hist(`·  Coming up: “${it.name || 'Schedule'}” at ${time} (${date}) — skip undone, it plays`);
    return { ok: true, msg: `“${it.name || 'Schedule'}” at ${time} plays again` };
  }
  // one song at one time ("Coming up" › its songs); on false: put back
  skipSong(id, date, time, song, on = true) {
    if (!DATE_RE.test(String(date)) || !TIME_RE.test(String(time)) || typeof song !== 'string' || !song) return { ok: false, error: 'That song was not found' };
    const it = this.items().find(x => x.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    const key = `${date} ${time}`;
    const all = this.keepSongSkips(it.songSkips);
    const cur = new Set(all[key] || []);
    if (on) cur.add(song); else cur.delete(song);
    if (cur.size) all[key] = [...cur].slice(-200); else delete all[key];
    this.cfg.set({ schedules: this.items().map(x => (x.id === id ? { ...x, songSkips: all } : x)) }); this.cfg.saveNow();
    this.changed();
    const nm = (it.songs || []).find(s => s.path === song)?.name || songName(song);
    this.hist(`·  Coming up: “${it.name || 'Schedule'}” at ${time} — “${nm}” ${on ? 'will be skipped' : 'skip undone, it plays'}`);
    return { ok: true, msg: on ? `“${nm}” skipped at ${time}` : `“${nm}” plays at ${time} again` };
  }
  // skips of times long gone are dropped (from yesterday on are kept)
  keepSkips(list) {
    const n = this.now(), y = ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1));
    return (Array.isArray(list) ? list : []).filter(k => typeof k === 'string' && k.slice(0, 10) >= y).slice(-50);
  }
  keepSongSkips(obj) {
    const n = this.now(), y = ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1));
    const out = {};
    for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) if (k.slice(0, 10) >= y && Array.isArray(v)) out[k] = v.filter(x => typeof x === 'string');
    return out;
  }
  markFired(id, key) {
    const list = this.items().map(x => (x.id === id ? { ...x, fired: [...(x.fired || []), key].slice(-20) } : x));
    this.cfg.set({ schedules: list }); this.cfg.saveNow();      // written at once: never twice after a restart
  }
  // the next time a schedule plays (within 8 days), or null
  nextRun(it, from = this.now()) { const n = this.nextPlay(it, from); return n ? n.at : null; }
  // …with what is known of it: { at (when its songs start), tm (the chosen time), t ('HH:MM'), finish, pending } or null
  nextPlay(it, from = this.now()) {
    if (!it.enabled || !(it.times || []).length) return null;
    let best = null;
    // (one day past the first found: with “ends at” a time just after midnight starts before it)
    for (let d = 0, after = 0; d < 9 && after < 2 && (d < 8 || best); d++) {
      const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + d);
      if (this.dayMatches(it, day)) for (const t of it.times) {
        const w = this.startOf(it, t, day), key = `${ymd(w.tm)} ${t}`;
        if ((it.skips || []).includes(key)) continue;          // (skipped in Coming up)
        const fired = (it.fired || []).includes(key);
        // (“ends at”, played already: shorter songs now don't bring it back)
        if (w.at > from ? w.finish && fired : fired || from - w.at >= GRACE_MS) continue;
        if (!best || w.at < best.at) best = { ...w, t };
      }
      if (best) after++;
    }
    return best;
  }
  describe(it) {
    const when = it.repeat === 'daily' ? 'every day' : it.repeat === 'date' ? (it.date === ymd(this.now()) ? 'today only' : `on ${it.date}`)
      : (it.days || []).length === 7 ? 'every day' : (it.days || []).slice().sort().map(d => DAY_NAMES[d]).join(' ');
    return `${(it.times || []).slice().sort().map(t => (this.isFinish(it, t) ? `ends ${t}` : it.ends && it.ends[t] ? `${t}–${it.ends[t]}` : t)).join(' · ')} — ${when}`;
  }
  list() {
    const now = this.now();
    if (this.folder) { try { fs.mkdirSync(this.folder, { recursive: true }); } catch {} }   // "Add file" uploads go here
    return {
      ok: true, on: this.on(), now: hm(now), today: ymd(now), day: now.getDay(), clockWait: !this.clockOk(),
      folder: this.folder, copies: this.copyInfo(), waiting: this.waitingCopies(),
      roots: this.storage ? { nas: this.storage.nasRoot, media: this.storage.mediaRoot } : null,
      items: this.items().map(it => {
        const n = this.nextPlay(it, now);
        const done = it.repeat === 'date' && it.date < ymd(now);
        const songs = (it.songs || []).map(s => ({ ...s, where: this.songWhere(s) }));
        // “ends at”: how long its songs play (0: still being read), and when they start for each such time
        const run = this.hasFinish(it) ? this.runLength(it) : null;
        const fin = run ? { runSecs: run.pending ? 0 : Math.round(run.secs * 10) / 10, starts: Object.fromEntries(it.finish.map(t => [t, hms(this.startOf(it, t, now).at)])) } : {};
        return { ...it, songs, fired: undefined, skips: this.keepSkips(it.skips), songSkips: undefined, summary: this.describe(it), done, ...fin,
          next: n ? { date: ymd(n.at), time: hm(n.at), today: ymd(n.at) === ymd(now), ...(n.finish ? { finish: true, ends: n.t, start: hms(n.at) } : {}) } : null };
      }).sort(byTime),            // arranged by time of day: the earliest time first (then the name)
    };
  }

  // ---- songs from a NAS / pendrive: copied to the Pi ----
  // a song on a NAS or a pendrive (not a YouTube link, not on the Pi's own card)
  needsCopy(p) {
    if (!this.folder || !this.storage || !p || YT_WATCH.test(p) || !path.isAbsolute(p)) return false;
    return this.storage.isRemote(p) || isInside(p, this.storage.mediaRoot);
  }
  exists(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
  // where a schedule song plays from: 'pi' (on the Pi), 'wait' (to be copied to the Pi), 'yt' (YouTube: needs
  // the internet), 'gone' (not found)
  songWhere(s) {
    if (YT_WATCH.test(s.path) || YT_LIVE_PAGE.test(s.path)) return 'yt';
    if (this.needsCopy(s.path)) return 'wait';
    if (this.exists(s.path)) return 'pi';
    return s.from && this.needsCopy(s.from) ? 'wait' : 'gone';
  }
  // the song to copy for this schedule song, or null
  copySource(s) {
    if (this.needsCopy(s.path)) return s.path;
    if (s.from && this.needsCopy(s.from) && !this.exists(s.path)) return s.from;      // its Pi copy was deleted
    return null;
  }
  waitingCopies() {
    if (!this.folder) return 0;
    const src = new Set();
    for (const it of this.items()) for (const s of it.songs || []) { const c = this.copySource(s); if (c) src.add(c); }
    return src.size;
  }
  copyInfo() {
    const copies = this.cfg.get('schedCopies', {});
    let count = 0, bytes = 0;
    for (const f of Object.keys(copies)) { try { bytes += fs.statSync(f).size; count++; } catch {} }
    return { count, bytes };
  }
  async reachable(src) {
    return withTimeout((async () => {
      if (this.storage.mountedFor && !(await this.storage.mountedFor(src))) return false;
      return (await fsp.stat(src)).isFile();
    })().catch(() => false), 10000, false);
  }
  // over: the Pi copy to write again (the song was replaced on its drive)
  async copyIn(src, over = '') {
    const ext = path.extname(src), stem = path.basename(src, ext);
    let to = over || path.join(this.folder, stem + ext);
    if (!over) for (let n = 2; fs.existsSync(to); n++) to = path.join(this.folder, `${stem} (${n})${ext}`);
    const part = path.join(path.dirname(to), `.${path.basename(to)}.copying`);
    const st = await fsp.stat(src);      // (noted before copying: a change meanwhile is seen the next time)
    try { await fsp.copyFile(src, part); await fsp.rename(part, to); }
    catch (e) { await fsp.unlink(part).catch(() => {}); throw e; }
    this.stamp(to, st);
    return to;
  }
  // what a copy's song was like when it was copied (size and time)
  stamp(local, st) { this.cfg.set({ schedCopyStamps: { ...this.cfg.get('schedCopyStamps', {}), [local]: { size: st.size, mtime: st.mtimeMs } } }); }
  replaced(local, st) {
    const was = this.cfg.get('schedCopyStamps', {})[local];
    if (was) return st.size !== was.size || Math.abs(st.mtimeMs - was.mtime) > 2000;
    // (copied by an older version, nothing noted: another size, or changed after the copy was made)
    let copy; try { copy = fs.statSync(local); } catch { return false; }
    if (st.size !== copy.size || st.mtimeMs > copy.mtimeMs + 2000) return true;
    this.stamp(local, st);
    return false;
  }
  // a song replaced on its NAS / pendrive (same name) since it was copied: copied again over its Pi copy, so the
  // schedule keeps its path. A NAS that is off, a pendrive that is out: the copy is all there is. → how many were copied
  async refreshCopies() {
    const used = new Set(this.items().flatMap(it => (it.songs || []).map(s => s.path)));
    const off = new Set();      // (a drive that doesn't answer is not asked again for each of its songs)
    const driveOf = (src) => { const root = this.storage.isRemote(src) ? this.storage.nasRoot : this.storage.mediaRoot; return path.join(root, path.relative(root, path.resolve(src)).split(path.sep)[0] || ''); };
    let n = 0;
    for (const [local, src] of Object.entries(this.cfg.get('schedCopies', {}))) {
      if (!used.has(local) || !isInside(local, this.folder) || !this.exists(local)) continue;
      const drive = driveOf(src);
      if (off.has(drive)) continue;
      if (!(await this.reachable(src))) { off.add(drive); continue; }
      const st = await withTimeout(fsp.stat(src).catch(() => null), 10000, null);
      if (!st || !st.isFile() || !this.replaced(local, st)) continue;
      try { await this.copyIn(src, local); n++; this.log(`scheduler: ${src} was replaced — copied again → ${local}`); }
      catch (e) { this.log(`scheduler: could not copy ${src} again: ${e.message}`); }      // (the copy may be playing: next time)
    }
    return n;
  }
  // one at a time; asked again while running: runs once more at the end
  syncCopies(announce = false) {
    if (!this.folder || !this.storage) return Promise.resolve(null);
    if (announce) this.announce = true;
    if (this.syncing) { this.syncAgain = true; return this.syncing; }
    this.syncing = (async () => {
      let r;
      do { this.syncAgain = false; r = await this.doSync(); } while (this.syncAgain);
      return r;
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }
  async doSync() {
    this.lastSync = Date.now();
    await fsp.mkdir(this.folder, { recursive: true }).catch(() => {});
    const copies = { ...this.cfg.get('schedCopies', {}) };
    const bySrc = new Map(Object.entries(copies).filter(([l]) => this.exists(l)).map(([l, s]) => [s, l]));
    const sources = new Set();
    for (const it of this.items()) for (const s of it.songs || []) { const c = this.copySource(s); if (c) sources.add(c); }
    let copied = await this.refreshCopies(), waiting = 0, failed = 0;
    for (const src of sources) {
      let local = bySrc.get(src);
      if (!local) {
        if (!(await this.reachable(src))) { waiting++; continue; }
        try {
          local = await this.copyIn(src);
          copies[local] = src; bySrc.set(src, local); copied++;
          this.cfg.set({ schedCopies: { ...this.cfg.get('schedCopies', {}), [local]: src } });
          this.log(`scheduler: copied ${src} → ${local}`);
        } catch (e) { failed++; this.log(`scheduler: could not copy ${src}: ${e.message}`); continue; }
      }
      // every schedule with this song plays the Pi copy from now on
      const list = this.items().map(it => ({ ...it, songs: (it.songs || []).map(s => (this.copySource(s) === src ? { ...s, path: local, from: src } : s)) }));
      this.cfg.set({ schedules: list });
    }
    // copies no schedule uses any more
    const used = new Set();
    for (const it of this.items()) for (const s of it.songs || []) used.add(s.path);
    const keep = {};
    let removed = 0;
    for (const [local, src] of Object.entries(this.cfg.get('schedCopies', {}))) {
      if (used.has(local) || !isInside(local, this.folder)) { keep[local] = src; continue; }
      await fsp.unlink(local).catch(() => {}); removed++;
    }
    if (removed || Object.keys(keep).length !== Object.keys(this.cfg.get('schedCopies', {})).length) this.cfg.set({ schedCopies: keep });
    { const stamps = Object.entries(this.cfg.get('schedCopyStamps', {})), left = stamps.filter(([l]) => l in keep);
      if (left.length !== stamps.length) this.cfg.set({ schedCopyStamps: Object.fromEntries(left) }); }
    const announce = this.announce; this.announce = false;
    if (copied || removed) this.changed();
    if (copied) this.player.toast(`Scheduler: ${copied === 1 ? '1 song' : copied + ' songs'} copied to the Pi (${path.basename(this.folder)}) — ${copied === 1 ? 'it plays' : 'they play'} even when the NAS is off`);
    if (announce && (waiting || failed)) this.player.toast(`Scheduler: ${waiting + failed === 1 ? '1 song' : waiting + failed + ' songs'} could not be copied to the Pi yet — is the NAS on? Trying again every minute`, true);
    return { copied, waiting, failed, removed };
  }
  // ---- changes from the Scheduler window ----
  check(x) {
    const name = String(x.name || '').trim().slice(0, 80);
    const songs = (Array.isArray(x.songs) ? x.songs : []).slice(0, 200)
      .map(s => {
        const o = { path: String((s && s.path) || '').slice(0, 2000), name: String((s && s.name) || '').slice(0, 200) };
        // a Pi copy remembers where it came from (only a NAS / pendrive place)
        const from = String((s && s.from) || '').slice(0, 2000);
        if (from && this.needsCopy(from) && this.folder && isInside(o.path, this.folder)) o.from = from;
        return o;
      }).filter(s => s.path);
    if (!songs.length) return { error: 'Add at least one song' };
    const times = [...new Set((Array.isArray(x.times) ? x.times : []).map(String).filter(t => TIME_RE.test(t)))].sort();
    if (!times.length) return { error: 'Add at least one time' };
    const repeat = ['daily', 'date', 'days'].includes(x.repeat) ? x.repeat : 'daily';
    let date = '', days = [];
    if (repeat === 'date') { date = String(x.date || ''); if (!DATE_RE.test(date)) return { error: 'Choose the date' }; }
    if (repeat === 'days') { days = [...new Set((Array.isArray(x.days) ? x.days : []).map(Number).filter(d => d >= 0 && d <= 6))].sort(); if (!days.length) return { error: 'Choose at least one day' }; }
    const card = String(x.card || 'main').slice(0, 200);
    const after = ['resume', 'next', 'stop'].includes(x.after) ? x.after : 'resume';
    const volume = Math.max(0, Math.min(100, Math.round(+x.volume >= 0 ? +x.volume : 80)));
    // “when its time comes” (soft): 0 — it starts at the time; -1 — it waits until the playing song has ended; 5 … 60 — it
    // waits that many minutes at most, then cuts in. With a wait there is no “fade out before” (the song plays to its end)
    const soft = SOFT.includes(+x.soft) ? +x.soft : 0;
    const fadeBefore = soft ? 0 : preOf(x);          // (seconds; 0: the usual short fade at the time)
    // “ends at”: these times are when the songs finish
    const finish = [...new Set((Array.isArray(x.finish) ? x.finish : []).map(String))].filter(t => times.includes(t)).sort();
    if (finish.length && songs.some(s => YT_LIVE_PAGE.test(s.path))) return { error: LIVE_FINISH };
    // end times, one for a start time (optional): never the same as its start (a time that is itself an end has none)
    const ends = {};
    for (const [t, e] of Object.entries(x.ends && typeof x.ends === 'object' ? x.ends : {})) {
      if (!times.includes(t) || !e || finish.includes(t)) continue;
      if (!TIME_RE.test(String(e))) return { error: `Choose the end time for ${t}` };
      if (e === t) return { error: `The end time for ${t} is the same as its start` };
      ends[t] = String(e);
    }
    // a channel's live page plays as long as it is live: it needs an end time
    if (songs.some(s => YT_LIVE_PAGE.test(s.path)) && times.some(t => !ends[t])) return { error: 'A YouTube live needs an end time for every start time (“until”)' };
    return { item: { name, songs, times, ...(Object.keys(ends).length ? { ends } : {}), ...(finish.length ? { finish } : {}), repeat, date, days, card, after, volume, ...(fadeBefore ? { fadeBefore } : {}), ...(soft ? { soft } : {}), enabled: x.enabled !== false } };
  }
  // ---- the overlap warning (Settings › Scheduler: “Warn when a schedule overlaps another”) ----
  // the times of `item` that run into another schedule's (or one of its own) on the same days and the same sound card
  // (another card never clashes with the player's card: they play side by side). How long a time lasts: until its end
  // time — else the length of its songs (4 minutes for a song not measured yet: then the end is “about”).
  // → [{ id, name (the other schedule), time, end, about, otherTime, otherEnd, otherAbout, own, text }]
  overlaps(item, others = this.items()) {
    const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
    const hmOfMin = (m) => { m = ((Math.round(m) % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
    const lenOf = (it, t) => {
      const e = it.ends && it.ends[t];
      if (e && !this.isFinish(it, t)) { let d = mins(e) - mins(t); if (d <= 0) d += 1440; return { m: d, sure: true }; }
      // (“ends at”: as long as its songs play, when their lengths have been read)
      if (this.isFinish(it, t)) { const r = this.runLength(it); if (!r.pending && !r.unknown.length && r.secs > 0) return { m: r.secs / 60, sure: true }; }
      let secs = 0, sure = true;
      for (const x of it.songs || []) { const d = this.songSecs(x); if (d > 0) secs += d; else { secs += 240; sure = false; } }
      return { m: Math.max(1, secs / 60), sure };
    };
    const days = (it) => it.repeat === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : it.repeat === 'days' ? (it.days || []) : it.repeat === 'date' && DATE_RE.test(it.date || '') ? [new Date(it.date + 'T12:00:00').getDay()] : [];
    const sameDay = (a, b) => (a.repeat === 'date' && b.repeat === 'date' ? a.date === b.date : days(a).some(d => days(b).includes(d)));
    const cardKey = (c) => (this.player.isMainCard ? this.player.isMainCard(c) : !c || c === 'main') ? 'main' : String(c);
    // (“ends at”: its songs run up to the time — start: when they begin)
    const span = (it, t) => {
      const l = lenOf(it, t), a = mins(t);
      if (this.isFinish(it, t)) return { a: a - l.m, b: a, end: t, start: hmOfMin(a - l.m), about: !l.sure, txt: `${l.sure ? '' : 'about '}${hmOfMin(a - l.m)}–${t}` };
      return { a, b: a + l.m, end: hmOfMin(a + l.m), about: !l.sure, txt: `${t}–${l.sure ? '' : 'about '}${hmOfMin(a + l.m)}` };
    };
    const title = (it) => it.name || (it.songs && it.songs[0] && (it.songs[0].name || songName(it.songs[0].path))) || 'a schedule';
    const out = [];
    const add = (o, t, u, x, y, own) => out.push({ id: o.id || '', name: title(o), time: t, end: x.end, about: x.about, otherTime: u, otherEnd: y.end, otherAbout: y.about, own,
      ...(x.start ? { finish: true, start: x.start } : {}), ...(y.start ? { otherFinish: true, otherStart: y.start } : {}),
      text: own ? `${x.txt} runs into its own time ${y.txt}` : `${x.txt} runs into “${title(o)}” (${y.txt})` });
    for (const o of others) {
      if (!o || (item.id && o.id === item.id) || o.enabled === false || o.done) continue;
      if (cardKey(o.card) !== cardKey(item.card) || !sameDay(item, o)) continue;
      for (const t of item.times || []) for (const u of o.times || []) {
        const x = span(item, t), y = span(o, u);
        if (x.a < y.b && y.a < x.b) add(o, t, u, x, y, false);
      }
    }
    const own = [...(item.times || [])].sort();
    for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
      const x = span(item, own[i]), y = span(item, own[j]);
      if (x.a < y.b && y.a < x.b) add(item, own[i], own[j], x, y, true);
    }
    return out;
  }
  // (read: its lengths were read just now — see below)
  upsert(x, read = false) {
    const c = this.check(x || {});
    if (c.error) return { ok: false, error: c.error };
    // “ends at”: every song's length must be known, or there is no start to work out. Lengths not read yet (the editor
    // reads them when “Ends at” is chosen — preview), or one that could not be read last time: they are read first, and
    // the answer comes when that is done (a promise; the page's request waits for it)
    if (c.item.finish) {
      const r = this.runLength(c.item);
      if ((r.pending || r.unknown.length) && !read) return this.measureItem(c.item).then(() => { const a = this.upsert(x, true); if (a.ok) this.player.toast(a.msg); return a; });
      const no = r.pending ? ['one of its songs'] : r.unknown;
      if (no.length) return { ok: false, error: `“Ends at” needs every song’s length — it can’t be read for “${no[0]}”${no.length > 1 ? ` and ${no.length - 1} more` : ''}` };
      if (r.secs > MAX_RUN) return { ok: false, error: '“Ends at”: the songs together are longer than 12 hours' };
    }
    const list = this.items().slice();
    const i = x.id ? list.findIndex(s => s.id === x.id) : -1;
    const id = i >= 0 ? list[i].id : 's' + crypto.randomBytes(4).toString('hex');
    const item = { id, ...c.item, fired: i >= 0 ? (list[i].fired || []) : [] };
    if (i >= 0 && list[i].skips) item.skips = list[i].skips;                 // (skipped times and songs stay)
    if (i >= 0 && list[i].songSkips) item.songSkips = list[i].songSkips;
    if (i >= 0) list[i] = item; else list.push(item);
    this.save(list);
    const n = this.nextPlay(item);
    const toCopy = item.songs.filter(s => this.copySource(s)).length;
    this.syncCopies(true).catch(() => {});        // NAS / pendrive songs → the Pi; unused copies go
    return { ok: true, id, msg: `Saved “${item.name || 'schedule'}”` + (n ? ` — next: ${ymd(n.at) === ymd(this.now()) ? 'today' : ymd(n.at)} ${n.finish ? `${hms(n.at)}, to end at ${n.t}` : hm(n.at)}` : '') +
      (toCopy ? ` · copying ${toCopy === 1 ? '1 song' : toCopy + ' songs'} to the Pi` : '') };
  }
  remove(id) {
    const list = this.items(); const it = list.find(s => s.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    this.save(list.filter(s => s.id !== id));
    this.forget(id);                              // (a start of it that still waits is called off)
    this.syncCopies().catch(() => {});            // its Pi copies are removed when no other schedule uses them
    return { ok: true, msg: `Deleted “${it.name || 'schedule'}”` };
  }
  setEnabled(id, on) {
    const list = this.items().map(s => (s.id === id ? { ...s, enabled: !!on } : s));
    if (!list.some(s => s.id === id)) return { ok: false, error: 'That schedule was not found' };
    this.save(list); if (!on) this.forget(id); return { ok: true };
  }
  // a schedule turned off or deleted, or the Scheduler switched off: a start that still waits in the player (for its
  // time — it came early —, for a YouTube live to begin, for the playing song to end) is called off
  forget(id = '') { try { if (this.player.schedForget) this.player.schedForget(id); } catch (e) { this.log(`scheduler: ${e.message}`); } }
  setOn(on) { this.cfg.set({ schedulerOn: !!on }); if (!on) this.forget(); this.changed(); return { ok: true, msg: on ? 'Scheduler on' : 'Scheduler off — no schedule plays until it is on again' }; }
  async runNow(id) {
    const it = this.items().find(s => s.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    // played now, to try it: the end of the time it is in now (if it has one), else as long as its first time lasts
    const now = this.now();
    let endIn = 0;
    for (const t of it.times || []) {
      for (const d of [0, -1]) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
        const [h, m] = t.split(':').map(Number);
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m), end = this.endOf(it, t, day);
        if (end && at <= now && now < end) endIn = end - now;
      }
    }
    if (!endIn && it.ends) {
      const t = (it.times || []).find(x => it.ends[x]);
      const end = t && this.endOf(it, t, now);
      if (end) { const [h, m] = t.split(':').map(Number); endIn = end - new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m); }
    }
    return this.fire(it, hm(now), endIn, [], true);
  }
}

module.exports = { Scheduler, ymd, hm };
