// A folder in the queue (or in a playlist): one entry that, when its turn comes, plays some of the folder's songs and
// then the queue goes on. The player asks pick() for the songs each time (it reads the folder, measures song lengths
// for a time, and remembers which songs have played). The same rules as the BK Audio Player (Windows).
//
// A folder entry is kept as one line: 'bkfolder:' + JSON { p: the folder, o: its own options (none: the defaults
// of Settings) } — in the saved queue and in playlists (.m3u8 / .json) alike.
//
// Options:
//   how     'count' (n songs) | 'time' (as many whole songs as fit in min minutes — none cut off) | 'all'
//   order   'random' | 'name' (1, 2, 3…)
//   rep     'round': a song plays again only after every song of the folder has played (remembered, also after a
//           restart) | 'fresh': chosen afresh each time (a song may come again)
//   newSongs 'join': songs added to the folder join in | 'first': they play first
//   done    when every song has played: 'again' (a new round) | 'skip' (the folder is passed over until its round
//           is started again)
//   then    after the folder's songs: 'next' (the queue goes on) | 'again' (this folder again) | 'stop'
//   sub     with its subfolders
//   cut     'whole' (each song plays to its end) | 'cut' (each song plays at most cutMin minutes)
const path = require('path');
const { scanFolder, pickRotation, advanceRotation } = require('./rotation');

const PREFIX = 'bkfolder:';
const DEFAULTS = { how: 'count', n: 4, min: 10, cut: 'whole', cutMin: 3, order: 'random', rep: 'round', newSongs: 'join', done: 'again', then: 'next', sub: true };
const N_MAX = 200, MIN_MAX = 600, KEEP = 300;
const NEAR = 15, ASK_MS = 2500;          // a song for a silence (pickFit): this many seconds may be left over; lengths not known are read this long
const pick1 = (v, list, d) => (list.includes(v) ? v : d);
const int = (v, lo, hi, d) => { const n = Math.round(+v); return n >= lo ? Math.min(hi, n) : d; };
function cleanOpts(o) {
  if (!o || typeof o !== 'object') return null;
  return {
    how: pick1(o.how, ['count', 'time', 'all'], DEFAULTS.how), n: int(o.n, 1, N_MAX, DEFAULTS.n), min: int(o.min, 1, MIN_MAX, DEFAULTS.min),
    cut: pick1(o.cut, ['whole', 'cut'], DEFAULTS.cut), cutMin: int(o.cutMin, 1, MIN_MAX, DEFAULTS.cutMin),
    order: pick1(o.order, ['random', 'name'], DEFAULTS.order), rep: pick1(o.rep, ['round', 'fresh'], DEFAULTS.rep),
    newSongs: pick1(o.newSongs, ['join', 'first'], DEFAULTS.newSongs), done: pick1(o.done, ['again', 'skip'], DEFAULTS.done),
    then: pick1(o.then, ['next', 'again', 'stop'], DEFAULTS.then), sub: o.sub !== false,
  };
}
const isFolderLine = (s) => typeof s === 'string' && s.startsWith(PREFIX);
function parse(line) {
  if (!isFolderLine(line)) return null;
  try {
    const d = JSON.parse(line.slice(PREFIX.length));
    if (!d || typeof d.p !== 'string' || !path.isAbsolute(d.p)) return null;
    return { folder: d.p, opts: cleanOpts(d.o) };
  } catch { return null; }
}
function line(folder, opts) { return PREFIX + JSON.stringify(opts ? { p: folder, o: cleanOpts(opts) } : { p: folder }); }
// the queue entry for it (as the player makes song entries)
function folderTrack(lineText, title) {
  const d = parse(lineText); if (!d) return null;
  return { path: line(d.folder, d.opts), kind: 'folder', folder: d.folder, fo: d.opts, name: title || path.basename(d.folder) || d.folder, ext: 'FOLDER' };
}

class FolderQueue {
  // opts: cfg { get, set }, exts (the songs' file endings), measure(file) → seconds, rand (tests), accept(name) (a file
  // that is not a song: false), mkTracks(paths, folder) → track objects (default: the library's makeTrack)
  constructor(opts) {
    this.cfg = opts.cfg; this.exts = new Set((opts.exts || []).map(e => String(e).toLowerCase()));
    this.measure = opts.measure || null; this.rand = opts.rand || Math.random; this.accept = opts.accept || null;
    this.mkTracks = opts.mkTracks || null;
    this.chain = Promise.resolve(); this.noLen = new Set(); this.learning = new Set();
  }
  defaults() { return cleanOpts(this.cfg.get('folderDefaults', null)) || { ...DEFAULTS }; }
  setDefaults(o) { const d = cleanOpts(o); this.cfg.set({ folderDefaults: d }); return d || { ...DEFAULTS }; }
  optsFor(o) { return cleanOpts(o) || this.defaults(); }
  key(folder, o) { return `${process.platform === 'win32' ? folder.toLowerCase() : folder}|${o.sub ? 'sub' : 'top'}`; }
  store() { return this.cfg.get('folderRot', {}) || {}; }
  getRot(k) { return { played: [], last: [], seen: [], round: 1, len: {}, ...(this.store()[k] || {}) }; }
  setRot(k, rot) {
    const all = { ...this.store(), [k]: { ...rot, at: Date.now() } };
    const keys = Object.keys(all);
    if (keys.length > KEEP) keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0)).slice(0, keys.length - KEEP).forEach(x => delete all[x]);
    this.cfg.set({ folderRot: all });
  }
  serial(fn) { const p = this.chain.then(fn); this.chain = p.catch(() => {}); return p; }
  async read(folder, o, rot) {
    const files = await scanFolder(folder, this.exts, 20000, o.sub ? 6 : 0, this.accept);
    if (!files) return { files: null };
    let len = rot.len || {};
    if (o.how === 'time') {
      const have = new Set(files);
      len = Object.fromEntries(Object.entries(len).filter(([f, d]) => have.has(f) && d > 0));
      if (this.measure) {
        for (const f of files) {
          if (len[f] > 0) continue;
          const d = await Promise.resolve(this.measure(path.join(folder, f))).catch(() => 0);
          if (d > 0) len[f] = Math.round(d * 10) / 10;
        }
      }
    }
    const secs = o.how === 'time' ? o.min * 60 : 0;
    // "each song at most N min": a longer song counts as N min (it is faded out then)
    const raw = len;
    if (o.cut === 'cut') len = Object.fromEntries(Object.entries(len).map(([f, d]) => [f, Math.min(d, o.cutMin * 60)]));
    const pool = secs ? files.filter(f => len[f] > 0 && len[f] <= secs) : files;
    return { files, pool, len, raw, secs, long: secs ? files.filter(f => len[f] > secs).length : 0 };
  }
  // the songs to play now (counted at once as played). → { ok, paths, played, total, round, long, secs } or { ok: false, error, done }
  pick(folder, o) {
    return this.serial(async () => {
      o = this.optsFor(o);
      const k = this.key(folder, o);
      let rot = this.getRot(k);
      const r = await this.read(folder, o, rot);
      // (away: a NAS or a pendrive that is not there for a moment — the player tries it again, see timing.js)
      if (!r.files) return { ok: false, away: true, error: `The folder “${path.basename(folder)}” can’t be read now` };
      if (!r.files.length) return { ok: false, error: `No songs in the folder “${path.basename(folder)}”` };
      if (!r.pool.length) return { ok: false, error: `No song in “${path.basename(folder)}” is ${o.min} min or shorter` };
      const pool = r.pool, inPool = new Set(pool);
      const limit = o.how === 'time' ? { secs: r.secs, len: r.len } : o.how === 'count' ? { k: o.n } : null;
      const order = (list) => (o.order === 'name' ? list : shuffle(list.slice(), this.rand));
      let picks;
      if (o.rep === 'fresh') {
        // chosen afresh: any song (not the ones that just played, while there are others)
        picks = limit ? pickRotation(pool, { played: [], last: rot.last }, limit, o.order, this.rand) : order(pool);
        rot = { ...rot, last: picks, len: r.raw };
      } else {
        rot.played = (rot.played || []).filter(f => inPool.has(f));
        if (rot.played.length >= pool.length) {
          if (o.done === 'skip') return { ok: false, done: true, error: `Every song of “${path.basename(folder)}” has played — start its round again to play it again` };
          rot = { ...rot, played: [], round: (rot.round || 1) + 1 };
        }
        const unplayed = pool.filter(f => !rot.played.includes(f));
        const lim = limit || { k: unplayed.length };           // all: every song not played yet in this round
        // songs new to the folder first (when asked)
        const seen = new Set(rot.seen || []);
        const fresh = o.newSongs === 'first' && seen.size ? unplayed.filter(f => !seen.has(f)) : [];
        picks = [];
        if (fresh.length) {
          picks = pickRotation(fresh, { played: [], last: [] }, lim, o.order, this.rand);
          const usedSecs = picks.reduce((t, f) => t + (r.len[f] || 0), 0);
          const more = lim.secs ? { secs: lim.secs - usedSecs, len: r.len } : { k: lim.k - picks.length };
          if ((more.secs || more.k) > 0) {
            // (“skip” when all have played: only songs not played yet, never into a new round)
            const rest = (o.done === 'skip'
              ? pickRotation(unplayed.filter(f => !picks.includes(f)), { played: [], last: rot.last }, more, o.order, this.rand)
              : pickRotation(pool, { ...rot, played: [...rot.played, ...picks] }, more, o.order, this.rand))
              .filter(f => !picks.includes(f) && (!more.secs || r.len[f] <= more.secs));
            // (time: the rest must still fit together)
            let left = more.secs || Infinity;
            for (const f of rest) { if (more.secs) { if (r.len[f] > left) continue; left -= r.len[f]; } picks.push(f); }
          }
        } else if (o.done === 'skip') picks = pickRotation(unplayed, { played: [], last: [] }, lim, o.order, this.rand);   // (never into a new round)
        else picks = pickRotation(pool, rot, lim, o.order, this.rand);
        rot = o.done === 'skip'      // (the round stays full: the folder is passed over until it is started again)
          ? { ...rot, played: [...new Set([...rot.played, ...picks])], last: picks, len: r.raw }
          : { ...advanceRotation(pool, rot, picks), len: r.raw };
      }
      rot.seen = r.files;
      this.setRot(k, rot);
      return { ok: true, paths: picks.map(f => path.join(folder, f)), played: rot.played.length, total: pool.length, round: rot.round || 1,
        long: r.long, secs: Math.round(picks.reduce((t, f) => t + (r.len[f] || 0), 0)) };
    });
  }
  // one song for a silence of `secs` seconds. First one that fits it: it fills the silence (at most NEAR seconds are left
  // over), else the next of its order that is short enough. None fits: the next of its order, however long it is (the
  // player fades it out at the end of the silence). Songs that have not played in this round go first.
  pickFit(folder, o, secs) {
    return this.serial(async () => {
      o = this.optsFor(o);
      const k = this.key(folder, o); let rot = this.getRot(k);
      const files = await scanFolder(folder, this.exts, 20000, o.sub ? 6 : 0, this.accept), base = path.basename(folder);
      if (!files) return { ok: false, away: true, error: `The folder “${base}” can’t be read now` };
      if (!files.length) return { ok: false, error: `No songs in the folder “${base}”` };
      const have = new Set(files), len = Object.fromEntries(Object.entries(rot.len || {}).filter(([f, d]) => have.has(f) && d > 0));
      rot.played = (rot.played || []).filter(f => have.has(f));
      if (rot.played.length >= files.length) rot = { ...rot, played: [], round: (rot.round || 1) + 1 };
      const played = new Set(rot.played), last = new Set(rot.last || []);
      const order = (list) => (o.order === 'name' ? list : shuffle(list.slice(), this.rand));
      const turn = [...order(files.filter(f => !played.has(f) && !last.has(f))), ...order(files.filter(f => !played.has(f) && last.has(f)))];
      // (lengths not known yet are read for a moment only — the silence is not kept waiting; the rest afterwards)
      await this.lengths(folder, [...turn, ...files.filter(f => played.has(f))], len, Date.now() + ASK_MS);
      const near = (list) => list.filter(f => len[f] <= secs && len[f] > secs - NEAR).sort((x, y) => len[y] - len[x])[0];
      const hit = near(turn) || near(files.filter(f => played.has(f) && !last.has(f))) || turn.find(f => len[f] <= secs) || turn.find(f => len[f] > 0) || turn[0];
      this.setRot(k, { ...advanceRotation(files, rot, [hit]), len, seen: files });
      this.learn(folder, o, files, len);
      return { ok: true, paths: [path.join(folder, hit)], played: rot.played.length, total: files.length, round: rot.round || 1, long: 0, secs: Math.round(len[hit] || 0), fits: len[hit] <= secs };
    });
  }
  // reads the lengths that are missing in `len`, until the time `end` (ms) or for `most` songs → how many it asked for
  async lengths(folder, files, len, end, most = Infinity) {
    let n = 0;
    for (const f of files) {
      if (len[f] > 0 || !this.measure || this.noLen.has(path.join(folder, f))) continue;
      const wait = end - Date.now(); if (wait <= 0 || n >= most) break;
      n++;
      let timer; const p = path.join(folder, f);
      const d = await Promise.race([Promise.resolve().then(() => this.measure(p)).catch(() => 0), new Promise(r => { timer = setTimeout(() => r(-1), Math.min(wait, 30000)); timer.unref?.(); })]);
      clearTimeout(timer);
      if (d > 0) len[f] = Math.round(d * 10) / 10; else if (d === 0) this.noLen.add(p);      // (not asked again until the player is started again)
    }
    return n;
  }
  // the lengths of the folder's other songs, one after another while the music plays: the next choice knows them
  async learn(folder, o, files, len) {
    const k = this.key(folder, o); if (this.learning.has(k)) return;
    this.learning.add(k);
    try {
      const more = { ...len };
      if (await this.lengths(folder, files, more, Date.now() + 600000, 500)) await this.serial(async () => { const rot = this.getRot(k); this.setRot(k, { ...rot, len: { ...more, ...rot.len } }); });
    } catch {} finally { this.learning.delete(k); }
  }
  // pick(), and the picked songs as track objects (what the player puts in the queue): { …pick's answer, tracks }
  // (o.fit: one song for a silence of that many seconds — pickFit)
  async pickTracks(folder, o) {
    folder = String(folder || '');
    if (!path.isAbsolute(folder)) return { ok: false, error: 'That folder was not found' };
    const r = await (o && o.fit > 0 ? this.pickFit(folder, o, +o.fit) : this.pick(folder, o));
    if (r.ok) r.tracks = this.mkTracks ? await this.mkTracks(r.paths, folder) : r.paths.map(p => ({ path: p, name: path.basename(p, path.extname(p)), ext: path.extname(p).slice(1).toUpperCase() }));
    return r;
  }
  // how far its round is (for the queue row and the options) — without reading lengths
  async info(folder, o) {
    o = this.optsFor(o);
    const rot = this.getRot(this.key(folder, o));
    const files = await scanFolder(folder, this.exts, 8000, o.sub ? 6 : 0, this.accept);
    if (!files) return { ok: false, error: 'can’t be read now' };
    const have = new Set(files);
    return { ok: true, total: files.length, played: (rot.played || []).filter(f => have.has(f)).length, round: rot.round || 1 };
  }
  reset(folder, o) {
    return this.serial(async () => {
      o = this.optsFor(o);
      const k = this.key(folder, o), rot = this.getRot(k);
      this.setRot(k, { ...rot, played: [], last: [], round: (rot.round || 1) + 1 });
      return { ok: true };
    });
  }
}
function shuffle(a, rand) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// The Pi's folder queue: the library's file kinds, lengths from the player's durations (ffprobe) when not known yet.
// ctx: { cfg (the audio cfg), durations (media.Durations), rand?, measure? (tests) }
function makeFolderQueue(ctx) {
  const media = require('./media');
  const durations = ctx.durations;
  const measure = ctx.measure || (async (f) => {
    const known = durations && durations.get ? durations.get(f) : 0;     // (not durations.set: no page refresh for every song measured)
    if (known > 0) return known;
    return durations && durations.probe ? durations.probe(f) : 0;
  });
  return new FolderQueue({
    cfg: ctx.cfg, rand: ctx.rand, measure, exts: media.MEDIA_EXTS,
    accept: (name) => !media.isUnfinishedDownload(name),
    mkTracks: async (paths, folder) => media.markVideos(paths.map(p => media.makeTrack(p, folder))),
  });
}

module.exports = { FolderQueue, makeFolderQueue, DEFAULTS, cleanOpts, parse, line, folderTrack, isFolderLine, PREFIX };
