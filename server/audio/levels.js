// Level meters: how loud the music is, left and right, before the volume (Settings › Show / hide › Player › “Level
// meters” — off until a page switches them on; the desktop player's meters.js).
// mpv measures: one small filter of ffmpeg (“astats”: the loudest value of the newest piece of sound, for each channel)
// stands at the end of its filter chain — after “Even out loudness”, before the volume — and passes the sound on as it
// is. Its last values are read from mpv when a page asks (the property af-metadata/<label>).
//
// The music comes first:
//  · nothing of this is there until a page that shows the meters asks: mpv's chain is as it always was;
//  · the filter is put in, and taken out again, only at a moment when that cannot be heard: a song is loaded and paused,
//    or it has only just been opened (at those moments it is also looked at whether it is still there). Switched on in the middle of a song, the meters begin with the next song (or when
//    the music is paused once). It is put in while a song is loaded, so mpv tries it at once: a Pi whose mpv can't do it
//    says so, the chain stays as it was, and it is not tried again;
//  · mpv is asked a few times a second at most, however many pages ask, and not at all while paused or muted;
//  · two minutes after the last page asked, it is taken out at the next such moment.
// The pretend engine (tests, a PC without mpv) has no filter chain: no meters there.
const LABEL = 'bklvl';
const FILTER = `@${LABEL}:lavfi=[astats=metadata=1:reset=1:measure_perchannel=Peak_level:measure_overall=none]`;
const MIN_MS = 150;                // mpv is asked this often at most
const IDLE_MS = 120000;            // no page has asked for this long: the filter goes
const FLOOR = -120;                // dB: silence

// mpv's answer ({ 'lavfi.astats.1.Peak_level': '-12.3', 'lavfi.astats.2.Peak_level': '-14.0' }) → [left, right] in dB
// (0 = as loud as it can be; null: nothing measured yet)
function parse(m) {
  if (!m || typeof m !== 'object') return null;
  const one = (n) => { const v = m[`lavfi.astats.${n}.Peak_level`]; if (v === undefined || v === null) return null; const d = parseFloat(v); return Number.isFinite(d) ? Math.max(FLOOR, Math.min(0, d)) : FLOOR; };
  const l = one(1), r = one(2);
  if (l === null) return null;
  return [l, r === null ? l : r];                   // (a mono song: both bars show it)
}

// opts: engine (mpv.js: send, state, events), rest: () → true while the music is muted, log, now (tests), idleMs, minMs
class Levels {
  constructor({ engine, rest = () => false, log = () => {}, now = Date.now, idleMs = IDLE_MS, minMs = MIN_MS } = {}) {
    Object.assign(this, { engine, rest, log, now, idleMs, minMs });
    this.in = false;             // the filter is in mpv's chain
    this.busy = false;           // it is being put in or taken out
    this.why = engine && typeof engine.send === 'function' ? '' : 'There are no level meters with this sound engine';
    this.askedAt = -Infinity;    // when a page last asked
    this.readAt = -Infinity; this.reading = false; this.vals = null;
    this.asks = 0;               // times mpv was asked for values (tests)
    if (!this.why) {
      engine.on('loaded', () => this.sync(true));
      engine.on('pause', () => this.sync());
      engine.on('restarted', () => { this.in = false; this.vals = null; });        // (a new mpv: its chain is as it always was)
    }
  }
  wanted() { return !this.why && this.now() - this.askedAt < this.idleMs; }
  // in, or out, only when that cannot be heard: a song is loaded and paused, or it has only just been opened
  // (out also when nothing is loaded at all)
  sync(opened = false) {
    if (this.why || this.busy) return;
    const st = this.engine.state, quiet = st.loaded && (st.paused || opened);
    if (this.wanted() && quiet) { if (this.in) this.check(opened); else this.put(); }
    else if (!this.wanted() && this.in && (quiet || !st.loaded)) this.take();
  }
  // is it still there? (“Even out loudness” switched on or off sets mpv's whole chain anew, without it) — only looked at
  async check(opened) {
    this.busy = true;
    let list = null;
    try { list = await this.engine.send(['get_property', 'af']); } catch {}
    this.busy = false;
    if (Array.isArray(list) && !list.some((f) => f && f.label === LABEL)) { this.in = false; this.vals = null; this.sync(opened); }
  }
  async put() {
    this.busy = true;
    try { await this.engine.send(['af', 'add', FILTER]); this.in = true; this.vals = null; }
    catch (e) {
      // (mpv itself was away for a moment: tried again. Else this mpv can't do it — it keeps its chain as it was)
      if (!/not connected|did not answer|mpv stopped/.test(String(e && e.message))) {
        this.why = 'The level meters can’t be used on this Pi (its mpv does not measure the sound)';
        this.log(`level meters: mpv refused the measuring filter (${e && e.message}) — they stay off`);
      }
    } finally { this.busy = false; }
  }
  async take() {
    this.busy = true;
    try { await this.engine.send(['af', 'remove', '@' + LABEL]); } catch {}
    this.in = false; this.vals = null; this.busy = false;
  }
  // a page asks. rest: it only says that it shows the meters (while paused or muted: nothing is measured)
  // → { ok, on: the measuring runs, l, r: dB (0 = full, null = at rest), wait: it begins with the next song, error }
  async ask({ rest } = {}) {
    this.askedAt = this.now();
    this.sync();
    const st = this.why ? null : this.engine.state;
    if (this.why) return { ok: true, on: false, l: null, r: null, error: this.why };
    if (!this.in) return { ok: true, on: false, l: null, r: null, wait: true };
    if (rest || !st.loaded || st.paused || this.rest()) return { ok: true, on: true, l: null, r: null };
    const t = this.now();
    if (t - this.readAt >= this.minMs && !this.reading) {
      this.reading = true; this.readAt = t; this.asks++;
      try { this.vals = parse(await this.engine.send(['get_property', 'af-metadata/' + LABEL])); }
      catch (e) {
        this.vals = null;
        // (“Even out loudness” was switched meanwhile — that sets mpv's whole chain anew: put back at the next quiet moment)
        if (/not found/.test(String(e && e.message))) this.in = false;
      } finally { this.reading = false; }
    }
    if (!this.in) return { ok: true, on: false, l: null, r: null, wait: true };
    return { ok: true, on: true, l: this.vals ? this.vals[0] : null, r: this.vals ? this.vals[1] : null };
  }
}

// the audio player's own meters (ctx: what the requests get — handlers.js): the speakers' engine
//   POST /api/q/levels { rest? } → Levels.ask
// (music in a silence has an engine of its own — gap-fill.js: while it plays, that one is measured)
function makeLevels(ctx, opts = {}) {
  const P = ctx.player, make = (engine) => new Levels({ engine, rest: () => !!P.S.muted, log: ctx.log || P.log || (() => {}), ...opts });
  const main = make(P.main), ask = main.ask.bind(main); let gap = null;
  main.ask = (p) => {
    const g = P.gapMus, eng = g && g.eng;
    if (!eng || main.why) return ask(p);
    if (!gap || gap.engine !== eng) gap = make(eng);
    gap.askedAt = gap.now();                            // (ready for when its next song is opened)
    if (!g.on()) return ask(p);
    main.askedAt = main.now(); return gap.ask(p);
  };
  return main;
}

module.exports = { Levels, makeLevels, parse, FILTER, LABEL };
