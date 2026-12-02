// Library folders on the Pi (its music folder, pendrives, NAS): scanning, subfolder tree, search, browse.
// Same rules as the desktop app (hidden / "$" folders skipped, unfinished YouTube downloads skipped,
// sorted by subfolder then name, search ranking: names that START with what you typed come first).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { EventEmitter } = require('events');
const media = require('./media');
const { coll, folderName, relKey, isWin, withTimeout } = require('./util');

async function scanFolder(root) {
  const out = [];
  async function walk(dir, depth) {
    if (depth > 25) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'lost+found' || e.name === 'System Volume Information') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (e.isFile() && media.isMedia(e.name) && !media.isUnfinishedDownload(e.name)) out.push(media.makeTrack(full, root));
    }
  }
  await walk(root, 0);
  out.sort((a, b) => coll.compare(a.rel, b.rel) || coll.compare(a.name, b.name));
  return media.markVideos(out);
}
function buildTree(tracks) {
  const root = { name: '', key: '', count: 0, children: new Map() };
  for (const t of tracks) {
    root.count++;
    let node = root;
    for (const part of relKey(t).split('/').filter(Boolean)) {
      if (!node.children.has(part)) node.children.set(part, { name: part, key: node.key ? node.key + '/' + part : part, count: 0, children: new Map() });
      node = node.children.get(part);
      node.count++;
    }
  }
  return root;
}
function findNode(tree, key) {
  let node = tree;
  for (const part of String(key || '').split('/').filter(Boolean)) { node = node && node.children.get(part); if (!node) return null; }
  return node;
}
// ---- search ranking (same as the desktop) ----
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bareName = (n) => n.replace(/^[\s\d._\-–—()\[\]#]+/, '');
const wordStart = (n, w) => new RegExp('(^|[^\\p{L}\\p{N}\\p{M}])' + escRe(w), 'u').test(n);
function searchRank(t, q, first) {
  const n = t.name.toLowerCase(), b = bareName(n);
  if (n.startsWith(q)) return 0;
  if (b.startsWith(q)) return 1;
  if (wordStart(n, q)) return 2;
  if (n.startsWith(first) || b.startsWith(first)) return 3;
  if (n.includes(q)) return 4;
  if (wordStart(n, first)) return 5;
  if (n.includes(first)) return 6;
  return 7;
}
function rankResults(list, q, terms) {
  if (!terms.length) return list;
  return list.map((t, i) => ({ t, i, r: searchRank(t, q, terms[0]) }))
    .sort((a, b) => a.r - b.r || coll.compare(bareName(a.t.name), bareName(b.t.name)) || a.i - b.i)
    .map(x => x.t);
}
const haystack = (t) => (t.name + ' ' + t.rel + ' ' + t.rootName + ' ' + t.ext + (t.video ? ' video' : t.yt ? ' youtube' : '')).toLowerCase();
const pathKey = (p) => (isWin ? String(p).toLowerCase() : String(p));

class Library extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.folders = [];            // { path, enabled, tracks, tree, scanning, missing }
    this.version = 0;
    this.index = new Map();       // path key → track
    this.tail = new Map();        // "parent/file" (lower case) → track, to find songs of playlists made on another computer
    this.watchers = new Map();
    this.watchTimers = new Map();
    this.remoteRoots = opts.remoteRoots || (() => []);   // NAS mount points: no file watching there, rescanned now and then
    this.scanTimeoutMs = opts.scanTimeoutMs || 10 * 60000;
  }
  bump() { this.version++; this.emit('change', this.version); }
  load(list) {
    this.folders = (Array.isArray(list) ? list : []).filter(f => f && f.path).map(f => ({ path: f.path, enabled: f.enabled !== false, tracks: [], tree: buildTree([]), scanning: true, missing: false }));
    this.bump();
    return Promise.all(this.folders.map(f => this.scan(f)));
  }
  saved() { return this.folders.map(f => ({ path: f.path, enabled: f.enabled })); }
  find(root) { return this.folders.find(f => f.path === root); }
  async add(p) {
    p = path.resolve(String(p));
    if (this.folders.some(f => pathKey(f.path) === pathKey(p))) return { ok: false, already: true };
    let st; try { st = await fsp.stat(p); } catch { return { ok: false, error: 'That folder was not found' }; }
    if (!st.isDirectory()) return { ok: false, error: 'That is not a folder' };
    const f = { path: p, enabled: true, tracks: [], tree: buildTree([]), scanning: true, missing: false };
    this.folders.push(f);
    this.bump();
    this.scan(f);
    return { ok: true, folder: f };
  }
  remove(root) {
    const i = this.folders.findIndex(f => f.path === root);
    if (i < 0) return false;
    this.folders.splice(i, 1);
    this.unwatch(root);
    this.reindex(); this.bump();
    return true;
  }
  setEnabled(root, on) { const f = this.find(root); if (!f) return false; f.enabled = !!on; this.bump(); return true; }
  async scan(f) {
    if (!f) return;
    f.scanning = true; this.bump();
    let ok = false;
    try { ok = await withTimeout(fsp.stat(f.path).then(st => st.isDirectory(), () => false), 15000, false); } catch {}
    const wasMissing = f.missing;
    f.missing = !ok;
    f.tracks = ok ? await withTimeout(scanFolder(f.path), this.scanTimeoutMs, []) : [];
    f.tree = buildTree(f.tracks);
    f.scanning = false;
    this.reindex(); this.bump();
    if (ok) this.watch(f.path); else this.unwatch(f.path);
    if (wasMissing && ok) this.emit('available', f);
  }
  rescanAll() { return Promise.all(this.folders.map(f => this.scan(f))); }
  // folders that went missing (pendrive pulled out, NAS off) come back by themselves
  rescanMissing() { return Promise.all(this.folders.filter(f => f.missing && !f.scanning).map(f => this.scan(f))); }
  reindex() {
    this.index.clear(); this.tail.clear();
    for (const f of this.folders) for (const t of f.tracks) {
      this.index.set(pathKey(t.path), t);
      const parts = t.path.split(/[\\/]/);
      this.tail.set(parts.slice(-2).join('/').toLowerCase(), t);
    }
  }
  track(p) { return this.index.get(pathKey(p)) || null; }
  // a song from a playlist made on another computer (e.g. D:\Music\Bhajans\song.mp3): the library song with
  // the same folder and file name
  byTail(p) { return this.tail.get(String(p).split(/[\\/]/).slice(-2).join('/').toLowerCase()) || null; }
  // ---- watching (new / removed songs show up without a rescan) ----
  watch(root) {
    if (this.closed || this.watchers.has(root) || this.remoteRoots().some(r => root === r || root.startsWith(r + path.sep))) return;
    try {
      const w = fs.watch(root, { recursive: true }, (_type, file) => {
        const name = file ? String(file) : '';
        if (name && path.extname(name) && !media.isMedia(name)) return;
        clearTimeout(this.watchTimers.get(root));
        this.watchTimers.set(root, setTimeout(() => { this.watchTimers.delete(root); const f = this.find(root); if (f && !f.scanning) this.scan(f); }, 2500));
      });
      w.on('error', () => this.unwatch(root));
      this.watchers.set(root, w);
    } catch {}
  }
  unwatch(root) { const w = this.watchers.get(root); if (w) { try { w.close(); } catch {} this.watchers.delete(root); } clearTimeout(this.watchTimers.get(root)); }
  close() { this.closed = true; for (const r of [...this.watchers.keys()]) this.unwatch(r); }
  // ---- answers ----
  search(q, limit = 200) {
    const terms = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { total: 0, items: [] };
    const out = [];
    for (const f of this.folders) {
      if (!f.enabled) continue;
      for (const t of f.tracks) { const h = haystack(t); if (terms.every(w => h.includes(w))) out.push(t); }
    }
    const ranked = rankResults(out, terms.join(' '), terms);
    return { total: ranked.length, items: ranked.slice(0, limit) };
  }
  folderSongs(f, key, deep) {
    return f.tracks.filter(t => { const rk = relKey(t); return rk === key || (deep && (!key || rk.startsWith(key + '/'))); });
  }
  // deep: the files of the sub-folders too (the Library Folders list: a folder shows everything in it, like the audio player)
  browse(root, key = '', deep = false) {
    const f = this.find(root);
    const node = f && f.tree && (key ? findNode(f.tree, key) : f.tree);
    if (!node) return null;
    return {
      root, key, crumbs: [folderName(root), ...String(key).split('/').filter(Boolean)],
      subs: [...node.children.values()].sort((a, b) => coll.compare(a.name, b.name)).map(n => ({ name: n.name, key: n.key, count: n.count })),
      songs: this.folderSongs(f, key, !!deep).sort((a, b) => coll.compare(a.name, b.name)).slice(0, 3000),
    };
  }
  list() { return this.folders.map(f => ({ root: f.path, name: folderName(f.path), count: f.tracks.length, enabled: f.enabled, missing: !!f.missing, scanning: !!f.scanning })); }
  // everything, compact, for the desktop-style page (it searches and builds the tree itself, like the desktop)
  payload() {
    return {
      lv: this.version,
      folders: this.folders.map(f => ({
        root: f.path, name: folderName(f.path), enabled: f.enabled, missing: !!f.missing, scanning: !!f.scanning, count: f.tracks.length,
        tracks: f.tracks.map(t => [t.path, t.name, t.ext, relKey(t), t.video ? 1 : t.pic ? 2 : 0]),     // kind: 1 video, 2 picture
      })),
    };
  }
}

module.exports = { Library, scanFolder, buildTree, findNode, rankResults, bareName, searchRank };
