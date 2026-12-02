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
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { isInside, withTimeout, YT_WATCH, YT_LIVE_PAGE } = require('./util');
// an end time ("until", e.g. a YouTube live 07:00 – 08:30): ends[start] = 'HH:MM'. At it the scheduled songs stop
// (then what "after" says); a Pi switched on between the start and the end still plays it (late). An end at or
// before the start is the next day (23:00 – 01:00).

const GRACE_MS = 2 * 60000;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const firstTime = (it) => [...(it.times || [])].sort()[0] || '99:99';
const byTime = (a, b) => firstTime(a).localeCompare(firstTime(b)) || String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });

class Scheduler {
  // opts: cfg, player, log, now (tests), tickMs, folder (the Pi copies), storage (NAS / pendrive places)
  constructor(opts) {
    this.cfg = opts.cfg; this.player = opts.player;
    this.log = opts.log || (() => {});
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
      const songs = (it.songs || []).map(s => s.name || String(s.path || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));
      const main = !!this.player.isMainCard(it.card);
      for (let d = 0; d < 2; d++) {          // today, and tomorrow just after midnight
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
        if (!this.dayMatches(it, day)) continue;
        for (const t of it.times || []) {
          const [h, m] = t.split(':').map(Number);
          const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
          const end = this.endOf(it, t, day);
          if (at - now > within || now - at >= (end ? Math.max(GRACE_MS, end - at) : GRACE_MS) || (it.fired || []).includes(`${ymd(at)} ${t}`)) continue;
          out.push({ id: it.id, name: it.name || '', time: t, ...(end ? { until: hm(end) } : {}), date: ymd(at), at: at.getTime(), mins: Math.max(0, Math.ceil((at - now) / 60000)),
            songs: songs.slice(0, 20), count: songs.length, main, card: main ? '' : (this.player.deviceLabel(it.card) || 'another sound card'), after: it.after || 'resume' });
        }
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
  // the pages see it in the player's state; it changes as time goes by (checked with each tick)
  refreshSoon() {
    const soon = this.upcoming();
    const sig = JSON.stringify(soon);
    if (sig === this.soonSig) return;
    this.soonSig = sig; this.player.schedSoon = soon; this.player.changed();
  }
  save(list) { this.cfg.set({ schedules: list }); this.changed(); this.onSaved?.(); }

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
  }
  fireDue() {
    const now = this.now();
    for (const it of this.items()) {
      if (!it.enabled || !this.dayMatches(it, now)) continue;
      for (const t of it.times || []) {
        const [h, m] = t.split(':').map(Number);
        const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
        const late = now - due;
        // with an end time: still played late, until the end (a Pi switched on during a live stream's time)
        const end = this.endOf(it, t, now);
        if (late < 0 || late > (end ? Math.max(GRACE_MS, end - due - 30000) : GRACE_MS)) continue;
        const key = `${ymd(now)} ${t}`;
        if ((it.fired || []).includes(key)) continue;
        this.markFired(it.id, key);
        this.log(`scheduler: “${it.name || 'schedule'}” due at ${t}${end ? ` until ${hm(end)}` : ''}${late > GRACE_MS ? ` (${Math.round(late / 60000)} min late)` : ''}`);
        this.player.schedulePlay(it, t, { endIn: end ? end - now : 0 }).catch((e) => this.log(`scheduler: ${e.message}`));
      }
    }
  }
  markFired(id, key) {
    const list = this.items().map(x => (x.id === id ? { ...x, fired: [...(x.fired || []), key].slice(-20) } : x));
    this.cfg.set({ schedules: list }); this.cfg.saveNow();      // written at once: never twice after a restart
  }
  // the next time a schedule plays (within 8 days), or null
  nextRun(it, from = this.now()) {
    if (!it.enabled || !(it.times || []).length) return null;
    for (let d = 0; d < 8; d++) {
      const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + d);
      if (!this.dayMatches(it, day)) continue;
      const times = [...it.times].sort();
      for (const t of times) {
        const [h, m] = t.split(':').map(Number);
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
        if (at > from || (from - at < GRACE_MS && !(it.fired || []).includes(`${ymd(at)} ${t}`))) return at;
      }
    }
    return null;
  }
  describe(it) {
    const when = it.repeat === 'daily' ? 'every day' : it.repeat === 'date' ? (it.date === ymd(this.now()) ? 'today only' : `on ${it.date}`)
      : (it.days || []).length === 7 ? 'every day' : (it.days || []).slice().sort().map(d => DAY_NAMES[d]).join(' ');
    return `${(it.times || []).slice().sort().map(t => (it.ends && it.ends[t] ? `${t}–${it.ends[t]}` : t)).join(' · ')} — ${when}`;
  }
  list() {
    const now = this.now();
    if (this.folder) { try { fs.mkdirSync(this.folder, { recursive: true }); } catch {} }   // "Add file" uploads go here
    return {
      ok: true, on: this.on(), now: hm(now), today: ymd(now), day: now.getDay(), clockWait: !this.clockOk(),
      folder: this.folder, copies: this.copyInfo(), waiting: this.waitingCopies(),
      roots: this.storage ? { nas: this.storage.nasRoot, media: this.storage.mediaRoot } : null,
      items: this.items().map(it => {
        const n = this.nextRun(it, now);
        const done = it.repeat === 'date' && it.date < ymd(now);
        const songs = (it.songs || []).map(s => ({ ...s, where: this.songWhere(s) }));
        return { ...it, songs, fired: undefined, summary: this.describe(it), next: n ? { date: ymd(n), time: hm(n), today: ymd(n) === ymd(now) } : null, done };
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
  async copyIn(src) {
    const ext = path.extname(src), stem = path.basename(src, ext);
    let to = path.join(this.folder, stem + ext);
    for (let n = 2; fs.existsSync(to); n++) to = path.join(this.folder, `${stem} (${n})${ext}`);
    const part = path.join(this.folder, `.${path.basename(to)}.copying`);
    try { await fsp.copyFile(src, part); await fsp.rename(part, to); }
    catch (e) { await fsp.unlink(part).catch(() => {}); throw e; }
    return to;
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
    let copied = 0, waiting = 0, failed = 0;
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
    // end times, one for a start time (optional): never the same as its start
    const ends = {};
    for (const [t, e] of Object.entries(x.ends && typeof x.ends === 'object' ? x.ends : {})) {
      if (!times.includes(t) || !e) continue;
      if (!TIME_RE.test(String(e))) return { error: `Choose the end time for ${t}` };
      if (e === t) return { error: `The end time for ${t} is the same as its start` };
      ends[t] = String(e);
    }
    // a channel's live page plays as long as it is live: it needs an end time
    if (songs.some(s => YT_LIVE_PAGE.test(s.path)) && times.some(t => !ends[t])) return { error: 'A YouTube live needs an end time for every start time (“until”)' };
    return { item: { name, songs, times, ...(Object.keys(ends).length ? { ends } : {}), repeat, date, days, card, after, volume, enabled: x.enabled !== false } };
  }
  upsert(x) {
    const c = this.check(x || {});
    if (c.error) return { ok: false, error: c.error };
    const list = this.items().slice();
    const i = x.id ? list.findIndex(s => s.id === x.id) : -1;
    const id = i >= 0 ? list[i].id : 's' + crypto.randomBytes(4).toString('hex');
    const item = { id, ...c.item, fired: i >= 0 ? (list[i].fired || []) : [] };
    if (i >= 0) list[i] = item; else list.push(item);
    this.save(list);
    const n = this.nextRun(item);
    const toCopy = item.songs.filter(s => this.copySource(s)).length;
    this.syncCopies(true).catch(() => {});        // NAS / pendrive songs → the Pi; unused copies go
    return { ok: true, id, msg: `Saved “${item.name || 'schedule'}”` + (n ? ` — next: ${ymd(n) === ymd(this.now()) ? 'today' : ymd(n)} ${hm(n)}` : '') +
      (toCopy ? ` · copying ${toCopy === 1 ? '1 song' : toCopy + ' songs'} to the Pi` : '') };
  }
  remove(id) {
    const list = this.items(); const it = list.find(s => s.id === id);
    if (!it) return { ok: false, error: 'That schedule was not found' };
    this.save(list.filter(s => s.id !== id));
    this.syncCopies().catch(() => {});            // its Pi copies are removed when no other schedule uses them
    return { ok: true, msg: `Deleted “${it.name || 'schedule'}”` };
  }
  setEnabled(id, on) {
    const list = this.items().map(s => (s.id === id ? { ...s, enabled: !!on } : s));
    if (!list.some(s => s.id === id)) return { ok: false, error: 'That schedule was not found' };
    this.save(list); return { ok: true };
  }
  setOn(on) { this.cfg.set({ schedulerOn: !!on }); this.changed(); return { ok: true, msg: on ? 'Scheduler on' : 'Scheduler off — no schedule plays until it is on again' }; }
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
    return this.player.schedulePlay(it, hm(now), { endIn });
  }
}

module.exports = { Scheduler, ymd, hm };
