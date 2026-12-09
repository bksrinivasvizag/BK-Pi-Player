// A folder's songs in rotation: reading a folder and its subfolders, and choosing songs from it so that none plays
// again until every song has played (a "round"). The same rules as the BK Audio Player (Windows) — used by
// folder-queue.js (a folder in the queue). Pure functions, apart from scanFolder (it reads the disk).
const fsp = require('fs').promises;
const path = require('path');
const { withTimeout } = require('./util');

const ROT_MAX = 5000, ROT_DEPTH = 6;
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// the songs of a folder and its subfolders: paths inside it ('a/b.mp3'), by name — or null: it can't be read now.
// exts: a Set of file endings ('.mp3'); accept(name): optional, false for a file that is not a song (a download that is
// not finished yet)
async function scanFolder(dir, exts, timeoutMs = 20000, maxDepth = ROT_DEPTH, accept = null) {
  const out = [];
  let unreadable = false;
  const walk = async (d, rel, depth) => {
    let ents;
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { if (!rel) unreadable = true; return; }
    const dirs = [];
    for (const e of ents) {
      if (out.length >= ROT_MAX) return;
      if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'lost+found' || e.name === 'System Volume Information') continue;   // (hidden, and copies being made)
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) dirs.push([path.join(d, e.name), r]);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase()) && (!accept || accept(e.name))) out.push(r);
    }
    if (depth < maxDepth) for (const [full, r] of dirs) await walk(full, r, depth + 1);
  };
  const done = await withTimeout(walk(dir, '', 0).then(() => true), timeoutMs, false);
  if (!done || unreadable) return null;
  // by the song's own name (1, 2, 3…), wherever it is in the folder; then by its subfolder
  const base = (r) => r.slice(r.lastIndexOf('/') + 1);
  return out.sort((a, b) => natural.compare(base(a), base(b)) || natural.compare(a, b));
}
const emptyRot = () => ({ played: [], next: [], last: [], round: 1, total: 0 });
// the songs for the next time. limit: { k } songs, or { secs, len } — songs that fit in secs together (len: the
// length of each song; none is cut off): at random, any that still fit; by name, in order until the next one doesn't
// fit (it is the first next time). From the songs not played in this round; when they run out, the first of a new
// round (not the songs that just played, while there are others). exclude: not these ("play another song")
function pickRotation(files, rot, limit, order, rand = Math.random, exclude = []) {
  if (typeof limit === 'number') limit = { k: limit };
  const secs = limit.secs || 0, len = limit.len || {};
  const k = secs ? Infinity : Math.min(limit.k || 1, files.length);
  const played = new Set(rot.played || []), ex = new Set(exclude), out = [];
  let left = secs, stopped = false;
  const full = () => (secs ? stopped : out.length >= k);
  const take = (pool) => {
    while (!full() && pool.length) {
      if (!secs) { out.push(pool.splice(order === 'name' ? 0 : Math.floor(rand() * pool.length), 1)[0]); continue; }
      if (order === 'name') {
        if (!(len[pool[0]] <= left)) { stopped = true; break; }
        const f = pool.shift(); out.push(f); left -= len[f];
      } else {
        const fit = pool.filter(f => len[f] <= left);
        if (!fit.length) break;
        const f = fit[Math.floor(rand() * fit.length)];
        pool.splice(pool.indexOf(f), 1); out.push(f); left -= len[f];
      }
    }
  };
  const last = new Set(rot.last || []);
  const unplayed = files.filter(f => !played.has(f) && !ex.has(f));
  take(unplayed.filter(f => !last.has(f)));            // (a round that just began: not the songs that just played)
  take(unplayed.filter(f => last.has(f) && !out.includes(f)));
  // a new round only once every song of this one is in (a song never plays twice in a round)
  if (!full() && unplayed.every(f => out.includes(f))) {
    const chosen = new Set(out);
    const pool = files.filter(f => !chosen.has(f) && !ex.has(f));
    const fresh = pool.filter(f => !last.has(f));
    take(secs || fresh.length >= k - out.length ? fresh : pool);
  }
  if (!out.length || (!secs && out.length < k)) take(files.filter(f => !out.includes(f)));      // (only when exclude leaves too few)
  return out;
}
// are the next songs still right? (all still in the folder, as many as wanted / fitting in the time; a played one
// only once the round has no unplayed song left out of them)
function nextValid(files, rot, limit) {
  if (typeof limit === 'number') limit = { k: limit };
  const next = rot.next || [], have = new Set(files), played = new Set(rot.played || []);
  if (!next.length || new Set(next).size !== next.length || !next.every(f => have.has(f))) return false;
  if (limit.secs) { if (next.reduce((t, f) => t + (limit.len[f] || Infinity), 0) > limit.secs) return false; }
  else if (next.length !== Math.min(limit.k, files.length)) return false;
  if (next.some(f => played.has(f))) return files.every(f => played.has(f) || next.includes(f));
  return true;
}
// after picks played: they count; when every song of the folder has played, a new round (with the picks that
// were already from it)
function advanceRotation(files, rot, picks) {
  const old = new Set(rot.played || []);
  const merged = new Set([...old, ...picks]);
  if (files.length && files.every(f => merged.has(f))) return { ...rot, played: picks.filter(p => old.has(p)), round: (rot.round || 1) + 1, last: picks };
  return { ...rot, played: files.filter(f => merged.has(f)), last: picks };
}

module.exports = { scanFolder, pickRotation, nextValid, advanceRotation, emptyRot, ROT_DEPTH, ROT_MAX };
