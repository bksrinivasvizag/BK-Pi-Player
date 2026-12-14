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
// Skips ("Coming up" › Skip): skips holds 'YYYY-MM-DD HH:MM' keys of times that are not to play (Undo puts one back);
// songSkips { 'YYYY-MM-DD HH:MM': [song path] } holds the songs skipped at one time — the other songs play. Both are
// kept only for yesterday on. The schedule log (opts.schedLog, play-log.js) says what each schedule did.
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
      // the songs: [key (the song's path), name, seconds]
      const all = (it.songs || []).map(s => [s.path, s.name || songName(s.path), this.songSecs(s)]);
      const skips = it.skips || [], songSkips = it.songSkips || {};
      const main = !!this.player.isMainCard(it.card);
      for (let d = 0; d < 2; d++) {          // today, and tomorrow just after midnight
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
        if (!this.dayMatches(it, day)) continue;
        for (const t of it.times || []) {
          const [h, m] = t.split(':').map(Number);
          const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
          const end = this.endOf(it, t, day);
          if (at - now > within || now - at >= (end ? Math.max(GRACE_MS, end - at) : GRACE_MS) || (it.fired || []).includes(`${ymd(at)} ${t}`)) continue;
          const when = `${ymd(at)} ${t}`, off = new Set(songSkips[when] || []);
          const list = all.map(([k, n, secs]) => ({ k, name: n, ...(secs ? { secs: Math.round(secs) } : {}), ...(off.has(k) ? { skipped: true } : {}) }));
          const songs = list.filter(x => !x.skipped).map(x => x.name);
          out.push({ id: it.id, key: `${it.id} ${when}`, name: it.name || '', time: t, ...(end ? { until: hm(end) } : {}), date: ymd(at), at: at.getTime(), mins: Math.max(0, Math.ceil((at - now) / 60000)),
            songs: songs.slice(0, 20), count: songs.length, list: list.slice(0, 200), main, card: main ? '' : (this.player.deviceLabel(it.card) || 'another sound card'), after: it.after || 'resume',
            ...(main && preOf(it) ? { pre: preOf(it) } : {}),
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
        // “fade out … s before the time”: it comes that much early (and a tick more) — the player starts its songs at the time
        const pre = preOf(it), early = pre ? pre * 1000 + this.tickMs + 1000 : 0;
        if (late < -early || late > (end ? Math.max(GRACE_MS, end - due - 30000) : GRACE_MS)) continue;
        const key = `${ymd(now)} ${t}`;
        if ((it.fired || []).includes(key)) continue;
        if ((it.skips || []).includes(key)) {          // skipped ("Coming up" › Skip): nothing plays
          // (written once; not marked as played: Undo still plays it late, within its time)
          if (!this.skipLogged.has(`${it.id} ${key}`)) {
            this.skipLogged.add(`${it.id} ${key}`);
            this.hist(`·  “${it.name || 'Schedule'}” at ${t} — skipped (Coming up › Skip): nothing played`);
          }
          continue;
        }
        this.markFired(it.id, key);
        this.log(`scheduler: “${it.name || 'schedule'}” due at ${t}${end ? ` until ${hm(end)}` : ''}${late > GRACE_MS ? ` (${Math.round(late / 60000)} min late)` : ''}`);
        // (the time as the player's clock has it: the scheduler's clock may be another one in tests)
        const extra = late < 0 ? { startAt: Date.now() - late, pre } : {};
        Promise.resolve(this.fire(it, t, end ? end - now : 0, (it.songSkips || {})[key] || [], false, extra)).catch((e) => this.log(`scheduler: ${e.message}`));
      }
    }
  }
  // the player plays it. endIn (ms): the scheduled songs stop then. off: the songs skipped at this time ("Coming up" ›
  // its songs › Skip) — they are left out
  // extra: { startAt, pre } — it came early to fade the music out before its time (fadeBefore)
  fire(it, label, endIn = 0, off = [], byHand = false, extra = {}) {
    const skip = new Set(off);
    const list = (it.songs || []).filter(s => !skip.has(s.path));
    const nm = it.name || 'Schedule';
    const lines = [`▶  “${nm}” at ${label}${byHand ? ' (Run now — tried by hand)' : ''} — ${list.length} song${list.length === 1 ? '' : 's'}${endIn ? `, until ${hm(new Date(this.now().getTime() + endIn))}` : ''}${this.cardWords(it)}`];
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
    return { ok: true, msg: wholeDay && keys.length > 1 ? `“${it.name || 'Schedule'}” skipped today` : `“${it.name || 'Schedule'}” at ${time} skipped` };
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
  nextRun(it, from = this.now()) {
    if (!it.enabled || !(it.times || []).length) return null;
    for (let d = 0; d < 8; d++) {
      const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + d);
      if (!this.dayMatches(it, day)) continue;
      const times = [...it.times].sort();
      for (const t of times) {
        const [h, m] = t.split(':').map(Number);
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
        if ((it.skips || []).includes(`${ymd(at)} ${t}`)) continue;          // (skipped in Coming up)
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
        return { ...it, songs, fired: undefined, skips: undefined, songSkips: undefined, summary: this.describe(it), next: n ? { date: ymd(n), time: hm(n), today: ymd(n) === ymd(now) } : null, done };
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
    const fadeBefore = preOf(x);          // (seconds; 0: the usual short fade at the time)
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
    return { item: { name, songs, times, ...(Object.keys(ends).length ? { ends } : {}), repeat, date, days, card, after, volume, ...(fadeBefore ? { fadeBefore } : {}), enabled: x.enabled !== false } };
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
      if (e) { let d = mins(e) - mins(t); if (d <= 0) d += 1440; return { m: d, sure: true }; }
      let secs = 0, sure = true;
      for (const x of it.songs || []) { const d = this.songSecs(x); if (d > 0) secs += d; else { secs += 240; sure = false; } }
      return { m: Math.max(1, secs / 60), sure };
    };
    const days = (it) => it.repeat === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : it.repeat === 'days' ? (it.days || []) : it.repeat === 'date' && DATE_RE.test(it.date || '') ? [new Date(it.date + 'T12:00:00').getDay()] : [];
    const sameDay = (a, b) => (a.repeat === 'date' && b.repeat === 'date' ? a.date === b.date : days(a).some(d => days(b).includes(d)));
    const cardKey = (c) => (this.player.isMainCard ? this.player.isMainCard(c) : !c || c === 'main') ? 'main' : String(c);
    const span = (it, t) => { const l = lenOf(it, t), a = mins(t); return { a, b: a + l.m, end: hmOfMin(a + l.m), about: !l.sure, txt: `${t}–${l.sure ? '' : 'about '}${hmOfMin(a + l.m)}` }; };
    const title = (it) => it.name || (it.songs && it.songs[0] && (it.songs[0].name || songName(it.songs[0].path))) || 'a schedule';
    const out = [];
    const add = (o, t, u, x, y, own) => out.push({ id: o.id || '', name: title(o), time: t, end: x.end, about: x.about, otherTime: u, otherEnd: y.end, otherAbout: y.about, own,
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
  upsert(x) {
    const c = this.check(x || {});
    if (c.error) return { ok: false, error: c.error };
    const list = this.items().slice();
    const i = x.id ? list.findIndex(s => s.id === x.id) : -1;
    const id = i >= 0 ? list[i].id : 's' + crypto.randomBytes(4).toString('hex');
    const item = { id, ...c.item, fired: i >= 0 ? (list[i].fired || []) : [] };
    if (i >= 0 && list[i].skips) item.skips = list[i].skips;                 // (skipped times and songs stay)
    if (i >= 0 && list[i].songSkips) item.songSkips = list[i].songSkips;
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
    return this.fire(it, hm(now), endIn, [], true);
  }
}

module.exports = { Scheduler, ymd, hm };
