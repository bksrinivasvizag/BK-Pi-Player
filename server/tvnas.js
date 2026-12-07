// New files from the NAS for the TV's Pictures, Videos (loop) and Slideshow — each tab's box "From the NAS":
// its own NAS folder, "Update now", and (ticked) at power-on — it waits up to 5 minutes for the NAS.
// - In the background: each file is copied to a hidden ".part" name in the tab's folder, then renamed into place.
//   The TV keeps showing what it shows (it changes only when the picture / video on it changed, or a new one is due).
// - New and changed files (by size and time) are copied; a file that is no longer in the NAS folder is deleted on
//   the Pi too — the tab matches the NAS folder. Nothing is deleted when the NAS is not really connected.
// - Pictures / videos of past days are not copied back when "Remove … of past days" is on.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { pipeline } = require('stream/promises');
const { EventEmitter } = require('events');
const { isImage, isVideo, dateOf } = require('./tv');
const { withTimeout } = require('./util');

const KINDS = {
  pictures: { dir: (tv) => tv.folder, ok: isImage, word: ['picture', 'pictures'], tab: 'Pictures' },
  videos: { dir: (tv) => tv.videoFolder, ok: isVideo, word: ['video', 'videos'], tab: 'Videos (loop)' },
  slides: { dir: (tv) => tv.slideFolder, ok: isImage, word: ['picture', 'pictures'], tab: 'Slideshow' },
};
const BOOT_WAIT = 5 * 60000;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const n = (k, w) => `${k} ${w[k === 1 ? 0 : 1]}`;

class TvNas extends EventEmitter {
  // opts: cfg, tv, storage, log, now (tests), bootWait / bootEvery (ms; tests)
  constructor(opts) {
    super();
    Object.assign(this, { bootWait: BOOT_WAIT, bootEvery: 10000, log: () => {} }, opts);
    this.running = {};             // kind → the update going on
    this.stopped = false;
  }
  saved() { const o = this.cfg.get('tvNas', {}); return o && typeof o === 'object' ? o : {}; }
  one(kind) { return { path: '', boot: true, last: null, ...(this.saved()[kind] || {}) }; }
  put(kind, x) { this.cfg.set({ tvNas: { ...this.saved(), [kind]: { ...this.one(kind), ...x } } }); }
  // for the pages: { pictures: { path, boot, last, running }, videos, slides }
  info() {
    const out = {};
    for (const k of Object.keys(KINDS)) { const o = this.one(k); out[k] = { path: o.path, boot: o.boot !== false, last: o.last, running: !!this.running[k] }; }
    return out;
  }
  changed() { this.tv.picsV++; this.tv.emit('change'); }
  // the box: the NAS folder (or '' — none), "Also when the Pi starts"
  async set(kind, x = {}) {
    const K = KINDS[kind];
    if (!K) return { ok: false, error: 'unknown tab' };
    const o = {};
    if (x.boot !== undefined) o.boot = !!x.boot;
    if (x.path !== undefined) {
      const p = String(x.path || '');
      if (p) {
        if (!path.isAbsolute(p) || !this.storage.isRemote(p)) return { ok: false, error: 'Choose a folder on a NAS share (Settings › Pendrives and NAS)' };
        const st = await withTimeout(fsp.stat(p).catch(() => null), 8000, null);
        if (!st || !st.isDirectory()) return { ok: false, error: 'That NAS folder is not reachable — is the NAS switched on?' };
        if (path.resolve(p) === path.resolve(K.dir(this.tv))) return { ok: false, error: 'That is the Pi’s own folder' };
      }
      o.path = p;
      if (p !== this.one(kind).path) o.last = null;
    }
    this.put(kind, o);
    this.changed();
    if (x.path !== undefined) return { ok: true, msg: o.path ? `${K.tab}: new files come from ${o.path}` : `${K.tab}: no NAS folder` };
    return { ok: true, msg: o.boot ? `${K.tab}: updated from the NAS when the Pi starts` : `${K.tab}: not updated when the Pi starts` };
  }
  // "Update now" (and at power-on): the result when it is done
  update(kind, how = 'by hand') {
    const K = KINDS[kind];
    if (!K) return Promise.resolve({ ok: false, error: 'unknown tab' });
    if (this.running[kind]) return this.running[kind];
    if (!this.one(kind).path) return Promise.resolve({ ok: false, error: 'Choose the NAS folder first' });
    this.running[kind] = this.sync(kind, how).catch(e => ({ ok: false, error: e.message })).then((r) => {
      delete this.running[kind];
      this.put(kind, { last: { at: Date.now(), how, ...(r.ok ? { added: r.added, changed: r.changed, removed: r.removed, failed: r.failed } : { error: r.error }) } });
      this.log(`tv: ${K.tab} from the NAS (${how}) — ${r.ok ? r.msg : r.error}`);
      this.changed();
      this.emit('done', kind, r);
      return r;
    });
    this.changed();
    return this.running[kind];
  }
  async sync(kind, how) {
    const K = KINDS[kind], tv = this.tv, src = this.one(kind).path, dst = K.dir(tv);
    if (!(await this.storage.mountedFor(src))) return { ok: false, error: 'The NAS is not connected — nothing was changed' };
    const ents = await withTimeout(fsp.readdir(src, { withFileTypes: true }).catch(() => null), 30000, null);
    if (!ents) return { ok: false, error: 'The NAS folder could not be read — nothing was changed' };
    // the NAS folder's files (only the top folder, like the tab's own folder)
    const nas = new Map();
    for (const e of ents) {
      if (!K.ok(e.name) || e.isDirectory()) continue;
      const st = await withTimeout(fsp.stat(path.join(src, e.name)).catch(() => null), 10000, null);
      if (!st) return { ok: false, error: `Could not read “${e.name}” on the NAS. Nothing was changed.` };
      if (st.isFile()) nas.set(e.name, st);
    }
    await fsp.mkdir(dst, { recursive: true });
    const here = new Map();
    for (const name of await fsp.readdir(dst).catch(() => [])) {
      if (/^\.nas-.*\.part$/.test(name)) { await fsp.unlink(path.join(dst, name)).catch(() => {}); continue; }     // (one left over)
      if (!K.ok(name)) continue;
      const st = await fsp.stat(path.join(dst, name)).catch(() => null);
      if (st && st.isFile()) here.set(name, st);
    }
    // a NAS folder with none of this tab's files (the wrong folder, a folder of folders — only the top folder is read, an
    // empty share) would delete everything on the Pi: nothing is changed, and the page says why
    if (!nas.size && here.size) {
      return { ok: false, error: `The NAS folder has no ${K.word[1]} in it — only the folder itself is read, not the folders inside it. Nothing was changed (${n(here.size, K.word)} here ${here.size === 1 ? 'is' : 'are'} kept).` };
    }
    // past days, when they are removed after N days: not copied back
    const o = tv.opts(), now = (this.now || (() => new Date()))();
    const before = o.keepDays > 0 && kind !== 'slides' ? ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - o.keepDays)) : '';
    let added = 0, changed = 0, removed = 0, failed = 0;
    for (const [name, st] of nas) {
      if (this.stopped) break;
      if (before) { const d = dateOf(name); if (d && d < before) continue; }
      const h = here.get(name);
      if (h && h.size === st.size && Math.abs(h.mtimeMs - st.mtimeMs) < 2000) continue;
      const tmp = path.join(dst, `.nas-${name}.part`);
      try {
        await pipeline(fs.createReadStream(path.join(src, name)), fs.createWriteStream(tmp));
        await fsp.utimes(tmp, new Date(), new Date(st.mtimeMs));
        await fsp.rename(tmp, path.join(dst, name));
        if (h) changed++; else added++;
      } catch (e) {
        failed++;
        await fsp.unlink(tmp).catch(() => {});
        this.log(`tv: could not copy “${name}” from the NAS — ${e.message}`);
      }
    }
    // the tab matches the NAS folder: one deleted there is deleted here
    if (!this.stopped) {
      for (const name of here.keys()) {
        if (nas.has(name)) continue;
        try { await fsp.unlink(path.join(dst, name)); removed++; } catch { failed++; }
      }
    }
    if (removed) {
      const t = tv.opts(), x = {};
      if (kind === 'pictures' && t.defaultName && !nas.has(t.defaultName)) x.defaultName = '';
      if (kind === 'videos' && t.defaultVideo && !nas.has(t.defaultVideo)) x.defaultVideo = '';
      if (Object.keys(x).length) this.cfg.set({ tv: { ...tv.opts(), ...x } });
    }
    if (added || changed || removed) {
      if (kind === 'pictures') tv.screensChanged();
      tv.picsV++;
      tv.emit('saved');
      await tv.apply();
    }
    const parts = [added && `${n(added, K.word)} new`, changed && `${changed} changed`, removed && `${removed} deleted`, failed && `${failed} could not be copied`].filter(Boolean);
    return { ok: true, added, changed, removed, failed, msg: `${K.tab} from the NAS: ${parts.length ? parts.join(', ') : 'nothing new'}` };
  }
  // at power-on: each tab with a NAS folder and "Also when the Pi starts" — once its NAS is connected (up to 5 minutes)
  async boot() {
    const todo = Object.keys(KINDS).filter(k => { const o = this.one(k); return o.path && o.boot !== false; });
    await Promise.all(todo.map(async (k) => {
      const until = Date.now() + this.bootWait;
      while (!this.stopped) {
        const src = this.one(k).path;
        if (!src) return;
        if (await this.storage.mountedFor(src).catch(() => false)) {
          const st = await withTimeout(fsp.stat(src).catch(() => null), 8000, null);
          if (st && st.isDirectory()) { await this.update(k, 'when the Pi started'); return; }
        }
        if (Date.now() >= until) {
          this.put(k, { last: { at: Date.now(), how: 'when the Pi started', error: 'The NAS was not connected within 5 minutes — nothing was changed' } });
          this.log(`tv: ${KINDS[k].tab} from the NAS — not connected within 5 minutes`);
          this.changed();
          return;
        }
        await new Promise(r => { const t = setTimeout(r, this.bootEvery); t.unref?.(); });
      }
    }));
  }
  stop() { this.stopped = true; }
}

module.exports = { TvNas, KINDS };
