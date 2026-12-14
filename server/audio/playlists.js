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
const fq = require('./folder-queue');
// a playlist is written so that a power cut leaves the old file or the new one, never half of one: to a .tmp file,
// flushed, then put in place (as the desktop app)
async function writeFileSafe(file, text) {
  const tmp = file + '.tmp';
  try {
    const fh = await fsp.open(tmp, 'w');
    try { await fh.writeFile(text, 'utf8'); await fh.sync(); } finally { await fh.close(); }
    await fsp.rename(tmp, file);
  } catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}
// a YouTube video, or a YouTube live channel (its live page: what it streams live when the playlist plays)
const YT_WATCH = { test: (p) => YT_VIDEO.test(p) || YT_LIVE_PAGE.test(p) };

const isM3U = (f) => /\.m3u8?$/i.test(f);
const itemPath = (it) => (typeof it === 'string' ? it : it.path);
const pathKey = (p) => (YT_WATCH.test(p) || fq.isFolderLine(p) ? p : isWin ? path.resolve(p).toLowerCase() : path.resolve(p));

// a song's own timing kept with it: { cut, wait, wu, wn, stop, pf, pu } (seconds; cut -1 = always the whole song; wu 'HH:MM':
// a wait until a time of day; wn 1: a wait until the next song's set time; pf / pu: a folder that plays for a length of
// time / until 'HH:MM'). In an .m3u8 it is a line before the path:
// #BKTIMING:cut=..,wait=..,stop=0|1,pf=..[,pu=HHMM][,wu=HHMM][,wn=1] (the same as the BK Audio Player on Windows; 00:00 is wu=0000)
const hasTiming = (it) => typeof it === 'object' && !!it && !!(it.cut || it.wait || it.stop || it.pf || it.pu || it.wu || it.wn);
const timingObj = (it) => ({ ...(it.cut ? { cut: it.cut } : {}), ...(it.wait ? { wait: it.wait } : {}), ...(it.stop ? { stop: 1 } : {}), ...(it.pf ? { pf: it.pf } : {}), ...(it.pu ? { pu: it.pu } : {}),
  ...(it.wu ? { wu: it.wu } : {}), ...(it.wn ? { wn: 1 } : {}) });
const timingLine = (it) => (hasTiming(it)
  ? `#BKTIMING:cut=${Math.round(+it.cut || 0)},wait=${Math.round(+it.wait || 0)},stop=${it.stop ? 1 : 0},pf=${Math.round(+it.pf || 0)}${/^\d\d:\d\d$/.test(it.pu || '') ? `,pu=${it.pu.replace(':', '')}` : ''}${/^\d\d:\d\d$/.test(it.wu || '') ? `,wu=${it.wu.replace(':', '')}` : ''}${it.wn ? ',wn=1' : ''}\n` : '');
// a playlist file's text: UTF-8 — or Windows-1252, for a file another program saved in the Windows code page (names
// with accents would otherwise come out broken)
const m3uDecode = (buf) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {}
  try { return new TextDecoder('windows-1252').decode(buf); } catch { return Buffer.from(buf).toString('latin1'); }
};

function m3uEntries(items) {
  return items.map(it => {
    const p = itemPath(it);
    const title = (typeof it === 'object' && it.name) || (fq.isFolderLine(p) ? path.basename((fq.parse(p) || {}).folder || '') || 'Folder' : YT_WATCH.test(p) ? 'YouTube' : path.basename(p, path.extname(p)));
    return `#EXTINF:-1,${String(title).replace(/[\r\n]+/g, ' ')}\n${timingLine(it)}${p}`;
  }).join('\n');
}
const m3uText = (name, items) => '#EXTM3U\n#PLAYLIST:' + String(name).replace(/[\r\n]+/g, ' ') + '\n' + m3uEntries(items) + '\n';
// the lines of an .m3u: [{ path, title, timing? }] (relative paths resolved against `base`)
function parseM3U(text, base) {
  const out = [];
  let title = '', timing = null;
  for (let l of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    if (l.startsWith('#BKTIMING:')) { timing = {}; for (const [k, v] of l.slice(10).split(',').map(x => x.split('='))) timing[String(k).trim()] = +v; continue; }
    if (l.startsWith('#')) { const m = /^#EXTINF:[^,]*,(.*)$/.exec(l); if (m) title = m[1].trim(); continue; }
    const tm = timing; timing = null;
    const keep = tm ? { timing: tm } : {};
    if (fq.isFolderLine(l)) { out.push({ path: l, title, ...keep }); title = ''; continue; }
    if (YT_WATCH.test(l)) { out.push({ path: l, title: title === 'YouTube' ? '' : title, ...keep }); title = ''; continue; }
    if (l.startsWith('file://')) { try { l = fileURLToPath(l); } catch { title = ''; continue; } }
    const abs = path.isAbsolute(l) || /^[A-Za-z]:[\\/]/.test(l) || l.startsWith('\\\\');
    out.push({ path: abs || !base ? l : path.resolve(base, l), title, ...keep });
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
    if (folder) { await writeFileSafe(path.join(folder, safeName(name) + '.m3u8'), m3uText(name, items)); return; }
    await fsp.mkdir(this.appDir, { recursive: true });
    const names = {}, timing = {};
    for (const it of items) if (typeof it === 'object' && it && YT_WATCH.test(it.path) && it.name) names[it.path] = it.name;
    items.forEach((it, k) => { if (hasTiming(it)) timing[k] = timingObj(it); });
    await writeFileSafe(path.join(this.appDir, safeName(name) + '.json'), JSON.stringify({ name, saved: Date.now(), paths: items.map(itemPath), names, ...(Object.keys(timing).length ? { timing } : {}) }, null, 2));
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
      if (!f) { created = true; add = newOnes(new Set()); await writeFileSafe(path.join(folder, safeName(name) + '.m3u8'), m3uText(name, add)); }
      else {
        const text = m3uDecode(await fsp.readFile(f)).replace(/^\uFEFF/, '');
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
      for (const it of add) {
        const p = itemPath(it); d.paths.push(p);
        if (typeof it === 'object' && it.name && YT_WATCH.test(p)) d.names[p] = it.name;
        if (hasTiming(it)) { d.timing = d.timing || {}; d.timing[d.paths.length - 1] = timingObj(it); }      // (its own timing goes along)
      }
      d.saved = Date.now();
      await fsp.mkdir(this.appDir, { recursive: true });
      await writeFileSafe(file, JSON.stringify(d, null, 2));
    }
    return { name, added: add.length, already: items.length - add.length, created };
  }
  async entries(name) {
    const folder = this.userFolder();
    if (folder) {
      const f = await this.m3uFileFor(folder, name);
      if (!f) return null;
      return parseM3U(m3uDecode(await fsp.readFile(f)), path.dirname(f));
    }
    let d; try { d = JSON.parse(await fsp.readFile(path.join(this.appDir, safeName(name) + '.json'), 'utf8')); } catch { return null; }
    const names = d.names || {};
    return (d.paths || []).map((p, k) => ({ path: p, title: names[p] || '', ...(d.timing && d.timing[k] ? { timing: d.timing[k] } : {}) }));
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
    return m3uText(name, e.map(x => {
      const it = x.title && (YT_WATCH.test(x.path) || fq.isFolderLine(x.path)) ? { path: x.path, name: x.title } : x.path;
      return x.timing ? { ...(typeof it === 'string' ? { path: it } : it), ...x.timing } : it;
    }));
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
        const items = (d.paths || []).map((p, k) => (d.timing && d.timing[k] ? { path: p, ...(d.names && d.names[p] ? { name: d.names[p] } : {}), ...d.timing[k] } : p));
        if (!fs.existsSync(target)) { await fsp.writeFile(target, m3uText(n, items), 'utf8'); copied++; }
      } catch {}
    }
    this.cfg.set({ playlistFolder: folder });
    return { folder, copied };
  }
}

module.exports = { Playlists, parseM3U, m3uText, m3uEntries, hasTiming, timingObj, m3uDecode };
