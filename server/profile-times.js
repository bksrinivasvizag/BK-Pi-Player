// Settings › What this Pi does › Timed changes: from a time until a time this Pi is something else (16:30 – 21:30 Video
// player + Display), then what was chosen by hand again.
//
// The clock decides, not the moment of the change: whenever it is looked at — at the time itself, at power-on, after a
// restart, after the clock was set — the Pi is what the time that is on now says. So a Pi switched on at 17:00, in the
// middle of a time, comes on as that time says; switched on after its end, as usual.
//
//   cfg profile          what the Pi does as usual (chosen by hand) — a timed change never writes it
//   cfg profileTimes     [{ id, from, until, profile, show, link, title, repeat, date, days, songs, sound, soundName, enabled }]
//                        until at or before from: the next day (22:00 – 05:00). show: what the TV does then —
//                        '' as it was · play (the video player's queue plays) · queue (the video player, nothing starts) ·
//                        youtube (link) · pictures · videos · slideshow
//                        songs: the audio player in a time of the video player — off (or not there): it is off, its scheduled
//                        songs do not play · scheduled: only they do, the music goes on after the time · all: as always
//                        sound: where the TV's sound comes from in this time — not there: as in the settings (Settings › TV) ·
//                        tv (the HDMI cable) · off · default · a sound card's id (soundName: its name)
//   cfg profileTimeSkip  { id, until }: set aside by hand (another card tapped while a time is on) — until that time's end
//   cfg profileDefault   { profile, show, link, title } | null: what the Pi goes back to when a time is over — also when the
//                        Pi was off at that moment, or something else was chosen by hand meanwhile. null: what was chosen by
//                        hand, and what the TV showed before
//   cfg profileSettled   ms: ends of times up to then are dealt with (a choice by hand, a change of the list, the default taken)
//   cfg profileTimeNow   { id, from, until, profile, show, link, songs, sound, soundName, tv }: the time that is on; tv: what the TV showed before it
//
// The Pi's clock may be wrong after power-on (no internet yet, no clock chip): then nothing changes by the clock — the
// time that was on when the Pi went off stays on — until the clock is right (tv.js checkClock).
const crypto = require('crypto');
const Profiles = require('./profiles');
const { ytLinkOf } = require('./tv');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX = 40;
const LOOK_MS = 10000;               // looked at this often besides the changes themselves (the clock may be set)
const BOOT_SECS = 300;               // "the Pi was just switched on"
const SHOW_LABELS = { play: 'Video player — its queue plays', queue: 'Video player', youtube: 'YouTube link', pictures: 'Pictures', videos: 'Videos (loop)', slideshow: 'Slideshow' };
const SONGS = ['scheduled', 'all'], songsOf = (it) => (SONGS.includes(it.songs) ? it.songs : '');
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = (s, k = 0) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d + k); };
const plus = (d, k) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + k);
const modeOf = (show) => (show === 'play' ? 'queue' : show);
const realDate = (s) => DATE_RE.test(s) && ymd(dayOf(s)) === s;

// does it start on that day
function runsOn(it, day) {
  if (it.repeat === 'date') return it.date === ymd(day);
  if (it.repeat === 'days') return (it.days || []).includes(day.getDay());
  return true;
}
const at = (day, hm) => { const [h, m] = String(hm).split(':').map(Number); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m); };
// its time that starts on day → [start, end]
function spanOn(it, day) {
  const a = at(day, it.from), b = at(day, it.until);
  if (b <= a) b.setDate(b.getDate() + 1);
  return [a, b];
}
const good = (it) => !!it && it.enabled !== false && TIME_RE.test(it.from) && TIME_RE.test(it.until) && Profiles.valid(it.profile);

class ProfileTimes {
  // cfg · tv (tv.js: checkClock, clockOk, syncTime, uptime, opts, timedSet) · now, log, toast(msg)
  // apply(profile, tv, quick): the parts run as that profile says (app.js) · current(): the profile that runs now
  // cards(show, sound, soundName): the sound cards in such a time (look)
  // play(stillOn): the video player's queue starts, as soon as the TV is ready · fade(): the music fades out (before the
  // audio player goes off) · clock12(): times with AM / PM · off(): no timed changes at all (the tests' internal profile)
  constructor(o) {
    this.o = o; this.cfg = o.cfg; this.tv = o.tv;
    this.now = o.now || (() => new Date());
    this.log = o.log || (() => {});
    this.timer = null; this.on = false; this.busy = Promise.resolve(); this.clockAt = 0; this.waitSaid = false; this.late = false; this.bootShow = '';
  }
  items() { const l = this.cfg.get('profileTimes', []); return Array.isArray(l) ? l : []; }
  any() { return this.items().some(good); }
  usual() { return Profiles.clean(this.cfg.get('profile')); }
  // the default to go back to → { profile, show, link, title }, or null
  def() { const d = this.cfg.get('profileDefault', null); return d && Profiles.valid(d.profile) ? d : null; }
  // the display modes that are ticked (Settings › What this Pi does), with the one the time on now shows — for its time only
  picksNow(picks) {
    const n = this.cfg.get('profileTimeNow', null);
    return n && n.profile === this.o.current() ? this.withMode(picks, n.profile, n.show) || picks : picks;
  }
  // picks with one mode more, or null when it is ticked already (or that profile has no such mode)
  withMode(picks, profile, show) {
    const all = Profiles.DISPLAY[profile], mode = modeOf(show || ''), cur = picks && picks[profile];
    if (!all || !all.includes(mode) || !Array.isArray(cur) || cur.includes(mode) || !all.some(m => cur.includes(m))) return null;
    return { ...picks, [profile]: all.filter(m => m === mode || cur.includes(m)) };
  }
  // the audio player in the time that is on now, when what the Pi is then does not have it: '' (off) | 'scheduled' (only the
  // scheduled songs and recordings) | 'all' (as always)
  songsNow() { const n = this.cfg.get('profileTimeNow', null); return n && n.profile === this.o.current() && SONGS.includes(n.songs) ? n.songs : ''; }
  // the sound card of the TV in the time that is on now → { sound, soundName, until }, or null: as in the settings
  soundNow() { const n = this.cfg.get('profileTimeNow', null); return n && n.sound && n.profile === this.o.current() ? { sound: n.sound, soundName: n.soundName || '', until: this.fmt(new Date(n.until)) } : null; }
  // the default is how the Pi is from then on: what it shows is ticked for good. → true: it was not
  tickMode(d) {
    const p = this.withMode(this.cfg.get('displayModes', {}) || {}, d.profile, d.show);
    if (p) this.cfg.set({ displayModes: p });
    return !!p;
  }
  // (the clock not right yet: noted once it is — see follow)
  settle() { this.late = !this.clockOk(); this.cfg.set({ profileSettled: this.now().getTime() }); }
  clockOk() { return this.tv.clockOk === true; }

  // ---------- which time is on ----------
  // by the clock → { it, from, until } (Dates), or null
  at(now = this.now()) {
    for (const it of this.items()) {
      if (!good(it)) continue;
      for (const d of [-1, 0]) {
        const day = plus(now, d);
        if (!runsOn(it, day)) continue;
        const [a, b] = spanOn(it, day);
        if (a <= now && now < b) return { it, from: a, until: b };
      }
    }
    return null;
  }
  // the time on now, with the clock's doubts → { it, from, until, aside } or null
  target(now = this.now()) {
    if (this.o.off && this.o.off()) return null;
    let s = null;
    if (this.clockOk()) s = this.at(now);
    else {
      // (the clock is not right yet: what was on when the Pi went off)
      const was = this.cfg.get('profileTimeNow', null), it = was && this.items().find(i => i.id === was.id);
      if (good(it)) s = { it, from: new Date(was.from), until: new Date(was.until) };
    }
    if (!s) return null;
    const k = this.cfg.get('profileTimeSkip', null);
    return { ...s, aside: !!(k && k.id === s.it.id && k.until === s.until.getTime()) };
  }
  // the next start or end after now → a Date, or null
  next(now = this.now()) {
    let best = null;
    for (const it of this.items()) {
      if (!good(it)) continue;
      for (let d = -1; d <= 8; d++) {
        const day = plus(now, d);
        if (runsOn(it, day)) for (const t of spanOn(it, day)) if (t > now && (!best || t < best)) best = t;
      }
    }
    return best;
  }
  // the last end of a time up to now → ms, or 0
  lastEnd(now = this.now()) {
    let best = 0;
    const see = (it, day) => { if (!runsOn(it, day)) return; const b = spanOn(it, day)[1]; if (b <= now && b.getTime() > best) best = b.getTime(); };
    for (const it of this.items()) {
      if (!good(it)) continue;
      if (it.repeat === 'date') { if (DATE_RE.test(it.date || '')) see(it, dayOf(it.date)); } else for (let d = -9; d <= 0; d++) see(it, plus(now, d));
    }
    return best;
  }
  nextOf(it, now = this.now()) {
    if (it.repeat === 'date') { if (!DATE_RE.test(it.date || '')) return null; const [a, b] = spanOn(it, dayOf(it.date)); return a > now ? { at: a, until: b } : null; }
    for (let d = 0; d <= 8; d++) { const day = plus(now, d); if (!runsOn(it, day)) continue; const [a, b] = spanOn(it, day); if (a > now) return { at: a, until: b }; }
    return null;
  }
  // what the TV is to show because of the time on now, or of the default taken at this power-on (tv.js: "When the Pi is
  // switched on" does not count then)
  showNow() { const t = this.target(); return t && !t.aside && t.it.show ? modeOf(t.it.show) : this.bootShow; }

  // ---------- the change itself ----------
  // before the parts start: is the clock right already (a clock chip, internet time)? Just switched on, and it is not:
  // internet time is waited for a little — so the right parts start at once, not the usual ones for a moment
  async boot() {
    if (!this.any() && !this.cfg.get('profileTimeNow', null)) return;
    const soon = (p, ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); Promise.resolve(p).catch(() => {}).then(() => { clearTimeout(t); r(); }); });
    await soon(this.tv.checkClock(), 6000);
    if (this.clockOk() || this.tv.uptime() >= BOOT_SECS || !this.tv.syncTime) return;
    this.log('timed changes: the clock is not right yet — internet time first');
    await soon(this.tv.syncTime(), this.o.bootWaitMs || 20000);
    await soon(this.tv.checkClock(), 6000);
  }
  start() { this.on = true; this.arm(); }
  stop() { this.on = false; clearTimeout(this.timer); }
  arm() {
    clearTimeout(this.timer);
    if (!this.on || (!this.any() && !this.cfg.get('profileTimeNow', null))) return;
    const n = this.now(), next = this.next(n);
    this.timer = setTimeout(() => this.tick().catch((e) => this.log(`timed changes: ${e.stack || e}`)), Math.max(20, Math.min(next ? next - n + 30 : LOOK_MS, LOOK_MS)));
    this.timer.unref?.();
  }
  async tick() {
    if (!this.clockOk()) {
      if (Date.now() - this.clockAt > 25000) { this.clockAt = Date.now(); await this.tv.checkClock(); }
      if (!this.clockOk() && !this.waitSaid) { this.waitSaid = true; this.log('timed changes: they wait for the right clock (no internet time yet)'); }
    }
    await this.sync();
    this.arm();
  }
  // one change at a time: by the clock, by hand, a time saved or deleted
  run(fn) { const r = this.busy.then(fn); this.busy = r.catch(() => {}); return r; }
  // the Pi follows the clock. boot: just started (the parts do not run yet) · force: by hand — the parts are set again
  // anyway, and at once (no fade)
  sync({ boot = false, force = false } = {}) { return this.run(() => this.follow({ boot, force })); }
  async follow({ boot = false, force = false } = {}) {
    const t = this.target(), on = t && !t.aside ? t : null, was = this.cfg.get('profileTimeNow', null);
    const k = this.cfg.get('profileTimeSkip', null);
    if (k && this.clockOk() && this.now().getTime() >= k.until) this.cfg.set({ profileTimeSkip: null });
    if (this.clockOk() && (this.late || +this.cfg.get('profileSettled', 0) > this.now().getTime() + 60000)) this.settle();
    // a time is over (or was, while the Pi was off): the default, when one is set. Not while a time is only set aside by hand
    const def = !t || on ? this.def() : null, ended = !!def && this.clockOk() && this.lastEnd() > (+this.cfg.get('profileSettled', 0) || 0);
    const home = !!def && !on && (!!was || ended);
    // (one was over, and the next one is on already: the default is what comes after it, and what the TV "was" before it)
    const between = !!on && ended;
    if (home || between) { this.cfg.set({ profile: def.profile }); this.settle(); }
    const same = !!(on && was && was.id === on.it.id && was.from === on.from.getTime());
    const begins = !!on && !(same && was.profile === on.it.profile && (was.show || '') === (on.it.show || '') && (was.link || '') === (on.it.link || ''));
    const songs = on ? this.songsFor(on.it) : '', sound = (on && on.it.sound) || '', other = ((was && was.songs) || '') !== songs || ((was && was.sound) || '') !== sound;      // (also changed in the middle of the time)
    const to = on ? on.it.profile : this.usual(), from = this.o.current();
    let tv = null;
    if (on) {
      // (one time right after another: the TV goes back to what it showed before the first)
      let back = was ? was.tv : this.tvNow();
      if (between && def.show && this.showsOf(def.profile).includes(def.show)) back = { ...back, ...this.showTv(def) };
      if (begins || between || other || was.until !== on.until.getTime()) this.cfg.set({ profileTimeNow: { id: on.it.id, from: on.from.getTime(), until: on.until.getTime(), profile: on.it.profile, show: on.it.show || '', link: on.it.link || '', songs, ...(sound ? { sound, soundName: on.it.soundName || '' } : {}), tv: back } });
      const mode = modeOf(on.it.show || '');
      // (also at power-on in the middle of it: what the TV shows then is this time's)
      if (mode && (begins || (boot && this.tv.uptime() < BOOT_SECS))) tv = this.showTv(on.it);
      else if (begins && (was || between)) tv = this.backTv(back, to);
    } else if (was || home) {
      this.cfg.set({ profileTimeNow: null });
      if (was) tv = this.backTv(was.tv, to);
      if (home && def.show && this.showsOf(to).includes(def.show)) { this.tickMode(def); tv = this.showTv(def); }
      if (boot && home) this.bootShow = modeOf(def.show || '');
    }
    if (begins || (was && !on) || home) {
      this.cfg.saveNow();
      const say = on ? `Timed change: ${Profiles.LABELS[to]}${on.it.show ? ` — ${this.showText(on.it)}` : ''} until ${this.fmt(on.until)}${songs ? (songs === 'all' ? ' · the music goes on' : ' · only the scheduled songs play') : ''}` : `Timed change over: ${Profiles.LABELS[to]}${home && def.show ? ` — ${this.showText(def)}` : ''}`;
      this.log(`timed changes: ${say}`);
      if (!boot && this.o.toast) this.o.toast(say);
    }
    if (other) this.cfg.saveNow();
    // (switched on in a time in which the audio player is off: its music does not start by itself hours later, at the end of
    // it — only with “When the Pi starts, carry on playing”, as after every power-on)
    if (boot && on && !songs && !Profiles.describe(to).features.audio && this.tv.uptime() <= 180 && !this.cfg.get('audio.resumeOnBoot') && (this.cfg.get('audio.wasPlaying') || this.cfg.get('audio.wasFill'))) this.cfg.set({ 'audio.wasPlaying': false, 'audio.wasFill': false });
    if (boot || force || to !== from || tv || other) {
      if (!boot && !force && this.o.fade && !songs && !Profiles.describe(to).features.audio) await this.o.fade().catch(() => {});
      await this.o.apply(to, tv, force);
    }
    if (on && on.it.show === 'play' && (begins || (boot && this.tv.uptime() < BOOT_SECS)) && this.o.play) {
      const id = on.it.id, end = on.until.getTime();
      this.o.play(() => { const n = this.cfg.get('profileTimeNow', null); return !!(n && n.id === id && n.until === end && n.show === 'play'); });
    } else if (home && def.show === 'play' && this.o.play) this.o.play(() => !this.cfg.get('profileTimeNow', null) && this.o.current() === def.profile);
    this.arm();
    return { on, changed: to !== from };
  }
  showTv(x) { const mode = modeOf(x.show); return { enabled: true, mode, ...(mode === 'youtube' ? { ytLink: x.link || '', ytTitle: x.title || '' } : {}) }; }
  tvNow() { const o = this.tv.opts(); return { enabled: o.enabled, mode: o.mode, ytLink: o.ytLink || '', ytTitle: o.ytTitle || '', before: !!this.cfg.get('tvBeforeAudio') }; }
  // the TV as it was before the time. The TV off because the Pi was the audio player only (before): app.js turns it on
  // again when the Pi has a screen. A tab this profile does not have: its first one, as with every change of the profile
  backTv(b, to) {
    if (!b) return null;
    if (this.cfg.get('tvBeforeAudio', false) !== !!b.before) this.cfg.set({ tvBeforeAudio: !!b.before });
    const modes = Profiles.describe(to, this.cfg.get('displayModes', {}) || {}).tvModes;
    return { enabled: !!b.enabled, mode: modes.includes(b.mode) || !modes.length ? b.mode : modes[0], ytLink: b.ytLink || '', ytTitle: b.ytTitle || '' };
  }

  // ---------- by hand ----------
  // a card tapped: what the Pi does as usual from now on. While a time is on: the time is set aside until its end — or,
  // with the card of that very time, it is on (again)
  choose(profile) {
    return this.run(async () => {
      const t = this.target();
      if (t && profile === t.it.profile) { if (t.aside) this.cfg.set({ profileTimeSkip: null }); }
      else this.cfg.set({ profile, ...(t ? { profileTimeSkip: { id: t.it.id, until: t.until.getTime() } } : {}) });
      this.settle(); this.cfg.saveNow();
      await this.follow({ force: true });
      return { aside: t && profile !== t.it.profile ? this.fmt(t.until) : '' };
    });
  }
  // "Use it again": the time that was set aside is on
  async back() {
    const t = this.target();
    if (!t || !t.aside) return { ok: false, error: 'No timed change is set aside now' };
    this.cfg.set({ profileTimeSkip: null }); this.cfg.saveNow();
    await this.sync();
    return { ok: true, msg: `${Profiles.LABELS[t.it.profile]} until ${this.fmt(t.until)}` };
  }

  // ---------- the list ----------
  fmt(d) {
    const h = d.getHours(), m = pad(d.getMinutes());
    return this.o.clock12 && this.o.clock12() ? `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}` : `${pad(h)}:${m}`;
  }
  fmtHm(hm) { return this.fmt(at(new Date(2000, 0, 2), hm)); }
  // (a saved live link is called by its saved name, also after it played: the stream's own title is another one every day)
  showText(it) { const l = it.show === 'youtube' && this.liveLinks().find(x => x.link === it.link); return it.show === 'youtube' ? `YouTube: ${(l && l.title) || it.title || String(it.link || '').replace(/^https?:\/\/(www\.)?/, '')}` : SHOW_LABELS[it.show] || ''; }
  when(it) {
    if (it.repeat === 'date') return it.date === ymd(this.now()) ? 'today only' : `on ${String(it.date).split('-').reverse().join('-')}`;
    if (it.repeat === 'days') return (it.days || []).length === 7 ? 'every day' : (it.days || []).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => DAY_NAMES[d]).join(' ');
    return 'every day';
  }
  spanText(it) { return `${this.fmtHm(it.from)} – ${this.fmtHm(it.until)}`; }
  // the days on which two times are looked at together: the coming week, and the dates of the one-day times
  days(list) {
    const now = this.now(), days = new Set(), yesterday = ymd(plus(now, -1));
    for (let d = -1; d <= 8; d++) days.add(ymd(plus(now, d)));
    for (const x of list) if (x.repeat === 'date' && DATE_RE.test(x.date || '') && x.date >= yesterday) days.add(x.date);
    return [...days];
  }
  // the time that is at the same time as this one, or null (what has passed already is in nobody's way)
  clash(item) {
    const list = this.items(), now = this.now();
    for (const b of list) {
      if (b.id === item.id || !good(b)) continue;
      for (const s of this.days([item, b])) {
        if (!runsOn(item, dayOf(s))) continue;
        const [a1, a2] = spanOn(item, dayOf(s));
        for (const k of [-1, 0, 1]) {
          if (!runsOn(b, dayOf(s, k))) continue;
          const [b1, b2] = spanOn(b, dayOf(s, k));
          if (a1 < b2 && b1 < a2 && a2 > now && b2 > now) return b;
        }
      }
    }
    return null;
  }
  // a time that is being set up: the songs and recordings scheduled in it, and the sound cards → for its editor
  look(x = {}) {
    const now = this.now(), repeat = x.repeat === 'today' ? 'date' : String(x.repeat || 'daily'), date = x.repeat === 'today' ? ymd(now) : String(x.date || '');
    const it = { from: String(x.from || ''), until: String(x.until || ''), profile: Profiles.clean(x.profile), repeat, date, days: Array.isArray(x.days) ? x.days.map(Number) : [], enabled: true };
    const off = this.audioOff(it), cards = this.o.cards ? this.o.cards(modeOf(String(x.show || '')), String(x.sound || ''), String(x.soundName || '')) : null, right = TIME_RE.test(it.from) && TIME_RE.test(it.until) && it.from !== it.until && (repeat !== 'date' || realDate(date));
    // (card: where it plays · same: the TV's sound comes from that card too — tv: from which one; null: it has no sound)
    const songs = off && right ? this.missed(it).filter(m => m.what !== 'video').map(({ card, ...m }) => ({ ...m, ...(cards && m.what !== 'recording' ? cards.of(card) : {}) })) : [];
    return { ok: true, off, songs, live: this.liveLinks(), card: cards ? cards.of('main') : null, tv: cards ? cards.tv : null, tvNote: cards ? cards.note : '',
      ...(cards && this.hasSound(it.profile, String(x.show || '')) ? { sound: { muted: cards.muted, usual: cards.usual, hdmi: cards.hdmi, list: cards.list } } : {}) };
  }
  // can the TV have sound then (pictures have none; the audio player only: no TV)
  hasSound(profile, show) { return profile !== 'audio' && show !== 'pictures'; }
  soundText(it) { return !it.sound ? '' : it.sound === 'off' ? 'No sound' : it.sound === 'tv' ? 'Sound from the TV (HDMI cable)' : it.sound === 'default' ? 'Sound from the system default card' : `Sound from ${it.soundName || it.sound}`; }
  songsFor(it) { return this.audioOff(it) ? songsOf(it) : ''; }
  // the audio player is there as usual, and not in what the Pi is in that time
  audioOff(it) { return Profiles.describe((this.def() || { profile: this.usual() }).profile).features.audio && !Profiles.describe(it.profile).features.audio; }
  // the scheduled songs, recordings and videos of a player that is off in that time (and on as usual), and the songs of its
  // queue with a set time → [{ at, name, what: song | recording | queue | video, card }]
  missed(it) {
    const have = Profiles.describe((this.def() || { profile: this.usual() }).profile).features, then = Profiles.describe(it.profile).features, out = new Map();
    const look = (list, on, what) => {
      if (on === false || !Array.isArray(list)) return;
      for (const x of list) {
        if (!x || x.enabled === false) continue;
        for (const s of this.days([it])) {
          if (!runsOn(it, dayOf(s))) continue;
          const [a, b] = spanOn(it, dayOf(s));
          if (b <= this.now()) continue;
          for (const k of [0, 1]) for (const tm of x.times || []) {
            const hm = typeof tm === 'string' ? tm : (tm && tm.t) || '', day = dayOf(s, k);
            if (!TIME_RE.test(hm) || !runsOn(x, day)) continue;
            const w = at(day, hm);
            if (w >= a && w < b) out.set(`${what} ${hm} ${x.name || ''}`, { hm, at: this.fmtHm(hm), name: x.name || '', what, ...(what === 'song' ? { card: x.card || 'main' } : {}) });
          }
        }
      }
    };
    if (have.audio && !then.audio) {
      look(this.cfg.get('audio.schedules', []), this.cfg.get('audio.schedulerOn'), 'song');
      look(this.cfg.get('audio.recSchedules', []), this.cfg.get('audio.schedulerOn'), 'recording');
      for (const q of this.cfg.get('audio.queueTiming', []) || []) {
        const w = q && +q.at > this.now() ? new Date(+q.at) : null; if (!w) continue;
        if ([-1, 0].some(k => { const d = plus(w, k), [a, b] = spanOn(it, d); return runsOn(it, d) && w >= a && w < b; })) {
          const hm = `${pad(w.getHours())}:${pad(w.getMinutes())}`, name = String(q.p || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{2,5}$/i, '');
          out.set(`queue ${+q.at} ${name}`, { hm, at: this.fmtHm(hm), name, what: 'queue', card: 'main' });
        }
      }
    }
    if (have.video && !then.video) look(this.cfg.get('vschedules', []), this.cfg.get('vschedOn'), 'video');
    return [...out.values()].sort((p, q) => p.hm.localeCompare(q.hm));
  }
  // the live links saved on this Pi (Settings › YouTube › Live channels: one list for both players) → [{ link, title }]
  liveLinks() { const l = this.cfg.get('ytChannels'); return (Array.isArray(l) ? l : []).filter(c => c && ytLinkOf(c.url)).map(c => ({ link: ytLinkOf(c.url).url, title: `${c.name || 'Live channel'} — live` })); }
  // changes with the list and with what is on now: an open page that shows the times (Home) reads them again then
  sig() {
    if (!this.any() && !this.cfg.get('profileTimeNow', null)) return '';
    const n = this.cfg.get('profileTimeNow', null), k = this.cfg.get('profileTimeSkip', null); let h = 7;
    for (const c of JSON.stringify([this.items(), this.def(), n && [n.id, n.until], k && [k.id, k.until]])) h = (h * 31 + c.charCodeAt(0)) | 0;
    return (h >>> 0).toString(36);
  }
  // for the pages (with every answer about what this Pi does)
  info() {
    const now = this.now(), t = this.target(now), usual = this.usual(), def = this.def();
    return {
      usual, usualLabel: Profiles.LABELS[usual],
      // what comes after a time: the default, or (null) what was chosen by hand
      def: def ? { profile: def.profile, show: def.show || '', link: def.link || '', title: def.title || '', label: Profiles.LABELS[def.profile], showLabel: def.show ? this.showText(def) : '' } : null,
      today: ymd(now), secs: now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds(), clockWait: this.any() && !this.clockOk(),
      timeNow: t ? { id: t.it.id, label: Profiles.LABELS[t.it.profile], show: this.showText(t.it), from: this.fmt(t.from), until: this.fmt(t.until), aside: t.aside } : null,
      live: this.liveLinks(),
      // what the TV can show then, for each profile — ticked or not
      shows: Object.fromEntries(Profiles.PROFILES.map(p => [p, this.showsOf(p).map(id => ({ id, label: id === 'queue' ? 'Video player — nothing starts by itself' : SHOW_LABELS[id] }))])),
      times: this.items().map((it) => {
        const n = good(it) ? this.nextOf(it, now) : null, on = !!(t && t.it.id === it.id);
        return { ...it, label: Profiles.LABELS[it.profile] || it.profile, showLabel: it.show ? this.showText(it) : '', soundLabel: this.soundText(it), span: this.spanText(it), when: this.when(it), on, over: it.repeat === 'date' && !on && !n && it.enabled !== false,
          ...this.fate(it), nextAt: n ? n.at.getTime() : 0, nextDay: n ? (ymd(n.at) === ymd(now) ? 'today' : ymd(n.at) === ymd(plus(now, 1)) ? 'tomorrow' : `${DAY_NAMES[n.at.getDay()]} ${pad(n.at.getDate())}-${pad(n.at.getMonth() + 1)}`) : '', next: n ? `${ymd(n.at) === ymd(now) ? 'today' : ymd(n.at) === ymd(plus(now, 1)) ? 'tomorrow' : `${DAY_NAMES[n.at.getDay()]} ${pad(n.at.getDate())}-${pad(n.at.getMonth() + 1)}`} ${this.fmt(n.at)}` : '' };
      }).sort((a, b) => a.from.localeCompare(b.from) || a.until.localeCompare(b.until)),
    };
  }
  // what is scheduled in it for a player that is off then: missed (it will not play) · plays (the audio player stays on for it)
  // · asked: whether they play was chosen (or it is no question)
  fate(it) {
    const yes = this.songsFor(it), plays = (m) => !!yes && m.what !== 'video' && (yes === 'all' || m.what !== 'queue'), all = this.missed(it).map(({ card, ...m }) => m);
    return { asked: it.songs !== undefined || !this.audioOff(it), missed: all.filter(m => !plays(m)), plays: all.filter(plays) };
  }
  showsOf(profile) {
    return Profiles.describe(profile).tvModes.flatMap(m => (m === 'queue' ? ['queue', 'play'] : [m]));
  }

  // ---------- changes of the list ----------
  // what the Pi does, and what its TV shows → { profile, show, link, title } or { error }
  checkWhat(x) {
    const profile = String(x.profile || ''), show = String(x.show || '');
    if (!Profiles.valid(profile)) return { error: 'Choose what this Pi does then' };
    if (show && !this.showsOf(profile).includes(show)) return { error: `${Profiles.LABELS[profile]} does not have ${SHOW_LABELS[show] || 'that'} — choose what the TV shows` };
    if (show !== 'youtube') return { profile, show, link: '', title: '' };
    const yt = ytLinkOf(x.link);
    if (!yt) return { error: 'Paste a YouTube link — a video, a live stream, a playlist, or a channel’s …/live page' };
    // (its name: as it was saved in the live links, else the title it had when it was played)
    const known = this.liveLinks().find(l => l.link === yt.url) || (this.tv.opts().ytLinks || []).find(l => l && l.link === yt.url);
    return { profile, show, link: yt.url, title: String((known && known.title) || x.title || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200) };
  }
  check(x, id, old = null) {
    const from = String(x.from || ''), until = String(x.until || ''), profile = String(x.profile || ''), show = String(x.show || '');
    if (!TIME_RE.test(from)) return { error: 'Choose the start time' };
    if (!TIME_RE.test(until)) return { error: 'Choose the end time (“until”)' };
    if (from === until) return { error: 'The end time is the same as the start' };
    const w = this.checkWhat(x); if (w.error) return w;
    const { link, title } = w;
    const repeat = x.repeat === 'today' ? 'date' : ['daily', 'date', 'days'].includes(x.repeat) ? x.repeat : 'daily';
    let date = '', days = [];
    if (repeat === 'date') { date = x.repeat === 'today' ? ymd(this.now()) : String(x.date || ''); if (!realDate(date)) return { error: 'Choose the date' }; }
    if (repeat === 'days') {
      days = [...new Set((Array.isArray(x.days) ? x.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      if (!days.length) return { error: 'Choose at least one day' };
    }
    // (its own sound card: one that is connected — or the one it had, unplugged for now)
    let sound = this.hasSound(profile, show) ? String(x.sound || '') : '', soundName = '';
    if (sound && !['tv', 'off', 'default'].includes(sound)) {
      const d = (this.tv.devices() || []).find(c => c.id === sound); if (!d && !(old && old.sound === sound)) return { error: 'That sound card is not connected' };
      soundName = d ? d.label : old.soundName || '';
    }
    const item = { id, from, until, profile, show, ...(link ? { link, title } : {}), repeat, ...(date ? { date } : {}), ...(days.length ? { days } : {}), ...(Profiles.describe(profile).features.audio || !['off', ...SONGS].includes(x.songs) ? {} : { songs: x.songs }), ...(sound ? { sound, ...(soundName ? { soundName } : {}) } : {}), enabled: x.enabled !== false };
    if (item.enabled) {
      if (repeat === 'date' && spanOn(item, dayOf(date))[1] <= this.now()) return { error: 'That time has passed already' };
      const b = this.clash(item); if (b) return { error: this.clashText(b) };
    }
    return { item };
  }
  clashText(b) { return `It is at the same time as ${this.spanText(b)} ${Profiles.LABELS[b.profile]} (${this.when(b)}) — the Pi can do only one of them`; }
  // (an end that has passed already is not one to go back to the default for)
  async store(list) { this.cfg.set({ profileTimes: list }); this.settle(); this.cfg.saveNow(); await this.sync(); }
  // the default: what the Pi goes back to after every timed change (no profile: none). It changes nothing right now
  async setDefault(x = {}) {
    if (!x.profile) { this.cfg.set({ profileDefault: null }); this.settle(); this.cfg.saveNow(); return { ok: true, msg: 'No default: after a timed change the Pi goes back to what was chosen by hand' }; }
    const w = this.checkWhat(x); if (w.error) return { ok: false, error: w.error };
    const ticked = this.tickMode(w);
    this.cfg.set({ profileDefault: { profile: w.profile, show: w.show, ...(w.link ? { link: w.link, title: w.title } : {}) } }); this.settle(); this.cfg.saveNow();
    if (ticked && this.o.current() === w.profile) await this.run(() => this.o.apply(w.profile, null));
    return { ok: true, msg: `Default saved: after a timed change ${Profiles.LABELS[w.profile]}${w.show ? ` — ${this.showText(w)}` : ''}${ticked ? ' (ticked under its card too)' : ''}` };
  }
  async save(x = {}) {
    const list = this.items(), old = x.id ? list.find(i => i.id === x.id) : null;
    if (x.id && !old) return { ok: false, error: 'That timed change was not found' };
    if (!old && list.length >= MAX) return { ok: false, error: `${MAX} timed changes at most — delete one first` };
    const c = this.check(x, old ? old.id : crypto.randomBytes(6).toString('hex'), old);
    if (c.error) return { ok: false, error: c.error };
    // (the editor: with songs scheduled in it, whether they play is asked — not decided here)
    if (x.ask && c.item.enabled && c.item.songs === undefined && this.audioOff(c.item) && this.missed(c.item).some(m => m.what !== 'video')) return { ok: false, ask: true, error: 'Choose what happens with the songs scheduled in this time' };
    // (a time saved is to be used: one that was set aside by hand is on again)
    const k = this.cfg.get('profileTimeSkip', null); if (k && k.id === c.item.id) this.cfg.set({ profileTimeSkip: null });
    if (this.tv.clockOk !== true) await this.tv.checkClock().catch(() => {});
    await this.store(old ? list.map(i => (i.id === old.id ? c.item : i)) : [...list, c.item]);
    const it = c.item;
    return { ok: true, id: it.id, msg: `Timed change saved: ${this.spanText(it)} ${Profiles.LABELS[it.profile]}, ${this.when(it)}${it.enabled ? '' : ' (off)'}` };
  }
  async remove(id) {
    const list = this.items(), it = list.find(i => i.id === id);
    if (!it) return { ok: false, error: 'That timed change was not found' };
    await this.store(list.filter(i => i.id !== id));
    return { ok: true, msg: `Timed change deleted: ${this.spanText(it)} ${Profiles.LABELS[it.profile] || ''}` };
  }
  async enable(id, on) {
    const list = this.items(), it = list.find(i => i.id === id);
    if (!it) return { ok: false, error: 'That timed change was not found' };
    if (on) { const b = this.clash({ ...it, enabled: true }); if (b) return { ok: false, error: this.clashText(b) }; }
    if (this.tv.clockOk !== true) await this.tv.checkClock().catch(() => {});
    await this.store(list.map(i => (i.id === id ? { ...i, enabled: !!on } : i)));
    return { ok: true, msg: `Timed change ${on ? 'on' : 'off'}: ${this.spanText(it)} ${Profiles.LABELS[it.profile] || ''}` };
  }
}

module.exports = { ProfileTimes, SHOW_LABELS };
