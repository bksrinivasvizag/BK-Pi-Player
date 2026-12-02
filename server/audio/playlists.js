// Saved playlists — the same two ways as the desktop app:
//  - inside the app (<data>/playlists/*.json, the desktop's format), or
//  - as standard .m3u8 files in a folder the user picks (on the Pi, a pendrive or the NAS) — other players
//    can open them, and any .m3u / .m3u8 put in that folder shows up here.
// Songs of a playlist made on a Windows PC (D:\Music\…) are found in the Pi's library by folder + file name.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { fileURLToPath } = require('url');
const { safeName, YT_WATCH: YT_VIDEO, YT_LIVE_PAGE, isWin } = require('./util');
// a YouTube video, or a YouTube live channel (its live page: what it streams live when the playlist plays)
const YT_WATCH = { test: (p) => YT_VIDEO.test(p) || YT_LIVE_PAGE.test(p) };

const isM3U = (f) => /\.m3u8?$/i.test(f);
const itemPath = (it) => (typeof it === 'string' ? it : it.path);
const pathKey = (p) => (YT_WATCH.test(p) ? p : isWin ? path.resolve(p).toLowerCase() : path.resolve(p));

function m3uEntries(items) {
  return items.map(it => {
    const p = itemPath(it);
    const title = (typeof it === 'object' && it.name) || (YT_WATCH.test(p) ? 'YouTube' : path.basename(p, path.extname(p)));
    return `#EXTINF:-1,${String(title).replace(/[\r\n]+/g, ' ')}\n${p}`;
  }).join('\n');
}
const m3uText = (name, items) => '#EXTM3U\n#PLAYLIST:' + String(name).replace(/[\r\n]+/g, ' ') + '\n' + m3uEntries(items) + '\n';
// the lines of an .m3u: [{ path, title }] (relative paths resolved against `base`)
function parseM3U(text, base) {
  const out = [];
  let title = '';
  for (let l of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    if (l.startsWith('#')) { const m = /^#EXTINF:[^,]*,(.*)$/.exec(l); if (m) title = m[1].trim(); continue; }
    if (YT_WATCH.test(l)) { out.push({ path: l, title: title === 'YouTube' ? '' : title }); title = ''; continue; }
    if (l.startsWith('file://')) { try { l = fileURLToPath(l); } catch { title = ''; continue; } }
    const abs = path.isAbsolute(l) || /^[A-Za-z]:[\\/]/.test(l) || l.startsWith('\\\\');
    out.push({ path: abs || !base ? l : path.resolve(base, l), title });
    title = '';
  }
  return out;
}

class Playlists {
  // resolve(entries[{path,title}]) → { tracks, missing } is given by the player (library, YouTube, disk)
  constructor(dataDir, cfg, resolve) {
    this.appDir = path.join(dataDir, 'playlists');
    this.cfg = cfg;
    this.resolve = resolve;
  }
  userFolder() { const f = this.cfg.get('playlistFolder'); return f && fs.existsSync(f) ? f : null; }
  async m3uFileFor(folder, name) {
    for (const ext of ['.m3u8', '.m3u']) {
      const f = path.join(folder, safeName(name) + ext);
      try { await fsp.access(f); return f; } catch {}
    }
    for (const f of await fsp.readdir(folder).catch(() => [])) if (isM3U(f) && path.basename(f, path.extname(f)) === name) return path.join(folder, f);
    return null;
  }
  async list() {
    const folder = this.userFolder(), list = [];
    if (folder) {
      for (const f of await fsp.readdir(folder).catch(() => [])) {
        if (!isM3U(f)) continue;
        const full = path.join(folder, f);
        try {
          const st = await fsp.stat(full);
          const n = (await fsp.readFile(full, 'utf8')).split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#')).length;
          list.push({ name: path.basename(f, path.extname(f)), count: n, saved: st.mtimeMs });
        } catch {}
      }
    } else {
      await fsp.mkdir(this.appDir, { recursive: true });
      for (const f of (await fsp.readdir(this.appDir)).filter(f => f.endsWith('.json'))) {
        try { const d = JSON.parse(await fsp.readFile(path.join(this.appDir, f), 'utf8')); list.push({ name: d.name || f.slice(0, -5), count: (d.paths || []).length, saved: d.saved || 0 }); } catch {}
      }
    }
    return list.sort((a, b) => b.saved - a.saved);
  }
  // items: paths, or { path, name } (YouTube songs keep their titles)
  async save(name, items) {
    name = String(name || '').trim();
    if (!name) throw new Error('Type a name for the playlist');
    const folder = this.userFolder();
    if (folder) { await fsp.writeFile(path.join(folder, safeName(name) + '.m3u8'), m3uText(name, items), 'utf8'); return; }
    await fsp.mkdir(this.appDir, { recursive: true });
    const names = {};
    for (const it of items) if (typeof it === 'object' && it && YT_WATCH.test(it.path) && it.name) names[it.path] = it.name;
    await fsp.writeFile(path.join(this.appDir, safeName(name) + '.json'), JSON.stringify({ name, saved: Date.now(), paths: items.map(itemPath), names }, null, 2));
  }
  // add songs (made if new); songs already in it are left out
  async add(name, items) {
    name = String(name || '').trim();
    if (!name) throw new Error('the playlist has no name');
    const seen = new Set();
    const newOnes = (have) => items.filter(it => { const k = pathKey(itemPath(it)); if (have.has(k) || seen.has(k)) return false; seen.add(k); return true; });
    const folder = this.userFolder();
    let created = false, add;
    if (folder) {
      const f = await this.m3uFileFor(folder, name);
      if (!f) { created = true; add = newOnes(new Set()); await fsp.writeFile(path.join(folder, safeName(name) + '.m3u8'), m3uText(name, add), 'utf8'); }
      else {
        const text = (await fsp.readFile(f, 'utf8')).replace(/^\uFEFF/, '');
        add = newOnes(new Set(parseM3U(text, path.dirname(f)).map(e => pathKey(e.path))));
        if (add.length) await fsp.appendFile(f, (text && !text.endsWith('\n') ? '\n' : '') + m3uEntries(add) + '\n', 'utf8');
      }
    } else {
      const file = path.join(this.appDir, safeName(name) + '.json');
      let raw = null;
      try { raw = await fsp.readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const d = raw === null ? { name, paths: [], names: {} } : JSON.parse(raw);    // a damaged file is not overwritten
      created = raw === null;
      d.paths = d.paths || []; d.names = d.names || {};
      add = newOnes(new Set(d.paths.map(pathKey)));
      for (const it of add) { const p = itemPath(it); d.paths.push(p); if (typeof it === 'object' && it.name && YT_WATCH.test(p)) d.names[p] = it.name; }
      d.saved = Date.now();
      await fsp.mkdir(this.appDir, { recursive: true });
      await fsp.writeFile(file, JSON.stringify(d, null, 2));
    }
    return { name, added: add.length, already: items.length - add.length, created };
  }
  async entries(name) {
    const folder = this.userFolder();
    if (folder) {
      const f = await this.m3uFileFor(folder, name);
      if (!f) return null;
      return parseM3U(await fsp.readFile(f, 'utf8'), path.dirname(f));
    }
    let d; try { d = JSON.parse(await fsp.readFile(path.join(this.appDir, safeName(name) + '.json'), 'utf8')); } catch { return null; }
    const names = d.names || {};
    return (d.paths || []).map(p => ({ path: p, title: names[p] || '' }));
  }
  async load(name) {
    const e = await this.entries(name);
    if (!e) return { tracks: [], missing: 0, notFound: true };
    return this.resolve(e);
  }
  async remove(name) {
    const folder = this.userFolder();
    if (folder) { const f = await this.m3uFileFor(folder, name); if (f) await fsp.unlink(f).catch(() => {}); }
    else await fsp.unlink(path.join(this.appDir, safeName(name) + '.json')).catch(() => {});
  }
  async exportText(name) {
    const e = await this.entries(name);
    if (!e) return null;
    return m3uText(name, e.map(x => (x.title && YT_WATCH.test(x.path) ? { path: x.path, name: x.title } : x.path)));
  }
  // keep playlists as .m3u8 files in this folder from now on (the ones saved inside the app are copied there)
  async useFolder(folder) {
    if (!folder) { this.cfg.set({ playlistFolder: null }); return { folder: null, copied: 0 }; }
    const st = await fsp.stat(folder).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error('That folder was not found');
    let copied = 0;
    await fsp.mkdir(this.appDir, { recursive: true });
    for (const f of (await fsp.readdir(this.appDir).catch(() => [])).filter(f => f.endsWith('.json'))) {
      try {
        const d = JSON.parse(await fsp.readFile(path.join(this.appDir, f), 'utf8'));
        const n = d.name || f.slice(0, -5);
        const target = path.join(folder, safeName(n) + '.m3u8');
        if (!fs.existsSync(target)) { await fsp.writeFile(target, m3uText(n, d.paths || []), 'utf8'); copied++; }
      } catch {}
    }
    this.cfg.set({ playlistFolder: folder });
    return { folder, copied };
  }
}

module.exports = { Playlists, parseM3U, m3uText, m3uEntries };
