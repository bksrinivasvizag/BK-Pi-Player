// Stop at a time (as the desktop player's “Stop at…” button): the music fades out and stops at a time of day — once, or
// every day. Several times can be set. kind 'end': the music is silent at the time (the fade ends then) · 'start': the
// fade starts at the time. fade: 1–300 s (10). Kept in the audio settings ("stopAt"); the pages only show and change
// the list — hiding its button does not turn the times off. Looked at every half second (player.js: stopAt.tick()).
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const fadeOf = (c) => Math.max(1, Math.min(300, Math.round(+(c && c.fade)) || 10));
// `hm` on the day of `now` (plusDays later), as epoch ms
const dayTime = (hm, plusDays = 0, now = Date.now()) => {
  const [h, m] = hm.split(':').map(Number), d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plusDays, h, m, 0, 0).getTime();
};
// the next time `hm` comes (today, or tomorrow when it has passed)
const nextOf = (hm, now = Date.now()) => { const t = dayTime(hm, 0, now); return t > now + 1000 ? t : dayTime(hm, 1, now); };

class StopAt {
  constructor(P) {
    this.P = P;
    this.list = [];        // [{ id, time 'HH:MM', kind 'end'|'start', fade, daily, at (once: epoch ms) }]
    this.done = {};        // id → the time (ms) it last stopped the music (a daily one: not twice the same day)
  }
  clean(c, now = Date.now()) {
    return {
      id: String(c.id || '') || 'sa' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      time: c.time, kind: c.kind === 'start' ? 'start' : 'end', fade: fadeOf(c), daily: !!c.daily,
      ...(c.daily ? {} : { at: +c.at || nextOf(c.time, now) }),
    };
  }
  load(saved) { this.list = (Array.isArray(saved) ? saved : []).filter(c => c && typeof c === 'object' && HM.test(c.time || '')).map(c => this.clean(c)); }
  saved() { return this.list.map(c => ({ ...c })); }
  // when c stops the music next (ms)
  when(c, now = Date.now()) {
    if (!c.daily) return +c.at || 0;
    const t = dayTime(c.time, 0, now);
    // (looked at a little late — the Pi was busy at that moment: for 10 s it is still today's)
    return t > (this.done[c.id] || 0) && now < t + 10000 ? t : dayTime(c.time, 1, now);
  }
  // the one that comes next: { c, at } | null
  next(now = Date.now()) {
    let best = null;
    for (const c of this.list) { const at = this.when(c, now); if (at && (!best || at < best.at)) best = { c, at }; }
    return best;
  }
  fadeAt(c, at) { return c.kind === 'start' ? at : at - fadeOf(c) * 1000; }
  // for the pages (status.stopAt): the next one | null
  status(now = Date.now()) {
    const n = this.next(now);
    return n ? { id: n.c.id, time: n.c.time, at: n.at, fadeAt: this.fadeAt(n.c, n.at), kind: n.c.kind, fade: n.c.fade, daily: n.c.daily, more: this.list.length - 1 } : null;
  }
  // the list for its dialog (each with when it stops the music next)
  json(now = Date.now()) { return this.list.map(c => ({ ...c, when: this.when(c, now) })); }
  changed() {
    this.list.sort((a, b) => a.time.localeCompare(b.time) || (a.daily ? 0 : 1) - (b.daily ? 0 : 1));
    this.P.settingsChanged();
  }
  dayWord(at, now = Date.now()) { return at && new Date(at).getDate() !== new Date(now).getDate() ? ' tomorrow' : ''; }
  // a time added — or, with its id, changed (the same time and “every day / once” a second time: that one is changed)
  put(item = {}, now = Date.now()) {
    if (!HM.test(String(item.time || ''))) return { ok: false, error: 'Type the time the music stops at (HH:MM)' };
    // (once: the time given — else, the same one changed, its day stays — else the next time it comes)
    const had = item.id ? this.list.find(x => x.id === String(item.id) && x.time === item.time) : null;
    const hmOf = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const at = +item.at > now && hmOf(+item.at) === item.time ? +item.at : had && had.at > now ? had.at : 0;
    const c = this.clean({ ...item, at }, now);
    if (!c.daily && c.at <= now) c.at = nextOf(c.time, now);
    this.list = this.list.filter(x => x.id === c.id || !(x.time === c.time && !!x.daily === c.daily));
    const k = this.list.findIndex(x => x.id === c.id);
    if (k >= 0) this.list[k] = c; else this.list.push(c);
    // (every day, set just after today's time: it counts from tomorrow — it does not stop the music the moment it is set)
    const today = dayTime(c.time, 0, now);
    if (c.daily && today <= now) this.done[c.id] = today; else delete this.done[c.id];
    this.changed();
    this.P.toast(`The music stops at ${this.P.hmShow(c.time)}${c.daily ? ' every day' : this.dayWord(c.at, now)}`);
    return { ok: true, id: c.id, msg: this.P.lastToast };
  }
  remove(id) {
    const c = this.list.find(x => x.id === String(id));
    if (!c) return { ok: false, error: 'That time is not set any more' };
    if (this.pending && this.pending.c.id === c.id) this.pending = null;
    this.list = this.list.filter(x => x !== c); this.changed();
    this.P.toast(`Stop at ${this.P.hmShow(c.time)}: taken out`);
    return { ok: true, msg: this.P.lastToast };
  }
  clear() {
    this.pending = null;
    if (this.list.length) { this.list = []; this.changed(); }
    this.P.toast('Stop at a time: off');
    return { ok: true, msg: this.P.lastToast };
  }
  // every half second: a time whose fade is due — the music fades out and stops (in a wait between songs: the next
  // song does not start). A once-only time that passed more than a minute ago (the player was off) is dropped.
  tick(now = Date.now()) {
    if (!this.P.clockRight()) return null;       // (the Pi's clock is not right yet — no internet time: no time is due)
    if (this.pending) return this.act(this.pending, now);
    if (!this.list.length) return null;
    let due = null, changed = false;
    for (const c of this.list.slice()) {
      const at = this.when(c, now); if (!at) continue;
      if (!c.daily && now > at + 60000) { this.list = this.list.filter(x => x !== c); changed = true; continue; }
      if (now < this.fadeAt(c, at)) continue;
      this.done[c.id] = at;
      if (!c.daily) { this.list = this.list.filter(x => x !== c); changed = true; }       // (once: done, it leaves the list)
      if (!due) due = { c, at };
    }
    if (changed) this.changed();
    if (!due) return null;
    // (the moment the fade is over: kind 'end' at the time, 'start' its fade after it)
    return this.act({ ...due, end: due.c.kind === 'start' ? due.at + fadeOf(due.c) * 1000 : due.at }, now);
  }
  // due: { c, at, end }. A song still opening (the next song, a YouTube link, a live stream reconnecting) is waited for: it
  // fades out once it plays — or, when the fade should be over by then, it does not start at all.
  act(due, now) {
    const P = this.P, time = P.hmShow(due.c.time), why = `Stop at a time${due.c.daily ? ', every day' : ''}`;
    this.pending = null;
    // (the default folder was about to play — it could not be read yet: it does not start by itself later)
    const filling = !!P.fillWait; P.fillStop();
    // a schedule is on: scheduled songs still play — its songs play on (or start after the fade that is on its way); only
    // the music it interrupted does not come back after them
    if (P.schedStopMusic()) {
      P.plog(`■ Stopped at ${time} (${why}) — the scheduled songs play on; the music does not come back after them`);
      P.toast(`Stop at ${time}: the music stays stopped after the scheduled songs`);
      P.changed();
      return 'sched';
    }
    // the music is fading out for a song's set time already: that fade goes on (stopping it would lose the start) — the
    // music stops with it, and what is due at that moment still plays
    if (P.playing && P.fading && P.fadeThen && P.fadeThen.starts) {
      P.plog(`■ Stopped at ${time} (${why}) — the music stops; the song whose set time has come still plays`);
      P.toast(`Stop at ${time}: the music stops — what is due at that moment still plays`);
      P.changed();
      return 'due';
    }
    if (P.playing) {
      P.cancelFade(); P.sleepStopping = true;
      P.plog(`■ Stopped at ${time} (${why}) — the music fades out`);
      P.fadeOut(Math.max(0.2, (due.end - now) / 1000));
      P.toast(`Stop at ${time}: the music fades out and stops`);
      P.changed();
      return 'fade';
    }
    if (P.gapUntil > Date.now()) {
      const w = P.gapWall, mus = P.gapMus.on() || P.gapMus.busy();
      P.gapMus.end(Math.max(0.2, (due.end - now) / 1000), `stopped at ${time}`); P.clearGap();      // (music fills it: it fades out by the time)
      if (w && w.playAt) {             // (silence before a set time: that song still plays at its time)
        P.plog(`■ Stopped at ${time} (${why}) — ${mus ? 'the music in the silence fades out' : 'it was silent already'}; “${w.name}” still plays at its set time, ${P.atLabel(w.playAt)}`);
        P.toast(`Stop at ${time}: “${w.name}” still plays at ${P.atLabel(w.playAt)} (its set time)`);
      } else {
        P.plog(`■ Stopped at ${time} (${why}) — the next song did not start`);
        P.toast(`Stop at ${time}: the next song does not start`);
      }
      P.changed();
      return 'gap';
    }
    if ((P.loading && P.wantPlay) || P.reconnecting) {
      if (now < due.end) { this.pending = due; return 'later'; }
      P.pause();
      P.plog(`■ Stopped at ${time} (${why}) — the next song did not start`);
      P.toast(`Stop at ${time}: the next song does not start`);
      P.changed();
      return 'stopped';
    }
    if (filling) {
      P.plog(`■ Stopped at ${time} (${why}) — the default folder did not start`);
      P.toast(`Stop at ${time}: the default folder does not start`);
      P.changed();
      return 'fill';
    }
    return 'idle';
  }
}

module.exports = { StopAt, fadeOf, nextOf, HM };
