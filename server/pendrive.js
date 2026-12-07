// A new pendrive: each player asks once whether to add it to its Library folders (Library › the bar "Pendrive
// “BK-USB” plugged in · 24 videos — Add to Library · Always add · Not now").
// - Only a drive with something the player plays (videos / pictures, or songs) and not already in its Library
//   (the drive, a folder on it, or a folder above it) is offered.
// - "Not now" lasts while the drive stays in (it is remembered over a restart, and forgotten when it is taken out).
// - "Always add": from then on a new drive goes in by itself (Settings can switch it off again).
// One of these per player, each with its own settings (the audio player's are kept as audio.pdSkip / audio.pdAuto).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const COUNT_MAX = 5000;          // a drive with more than this shows "5000+"
const DEPTH_MAX = 8;

const inside = (a, b) => { const r = path.relative(path.resolve(b), path.resolve(a)); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };

// how many playable files there are on a drive (stops at COUNT_MAX, and after 10 s)
async function countMedia(root, isMedia, maxMs = 10000) {
  let n = 0;
  const until = Date.now() + maxMs;
  async function walk(dir, depth) {
    if (depth > DEPTH_MAX || n >= COUNT_MAX || Date.now() > until) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (n >= COUNT_MAX) return;
      if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'lost+found' || e.name === 'System Volume Information') continue;
      if (e.isDirectory()) await walk(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && isMedia(e.name)) n++;
    }
  }
  await walk(root, 0);
  return n;
}

class PendriveOffer {
  // opts: cfg, library, storage, isMedia(name), words ([one, many] for the toast), save() (keeps the Library folders),
  //       toast(msg), changed() (the pages get the new state)
  constructor(opts) {
    Object.assign(this, opts);
    this.counts = new Map();        // drive path → number of playable files (counted once per plug-in)
    this.offers = [];
    this.looking = null; this.again = false;
  }
  auto() { return this.cfg.get('pdAuto', false) === true; }
  skipped() { const s = this.cfg.get('pdSkip', []); return Array.isArray(s) ? s : []; }
  covered(p) { return this.library.folders.some(f => inside(p, f.path) || inside(f.path, p)); }
  // what the page shows: [{ label, path, count, more }]
  list() { return this.offers; }
  // looks at the drives again (a drive in / out, a Library folder added or removed); one look at a time
  look() {
    // (one already running: the look after it is the one that sees this change — wait for that one)
    if (this.looking) { this.again = true; return this.looking.then(() => this.looking); }
    this.looking = this.lookNow().catch(() => {}).finally(() => {
      this.looking = null;
      if (this.again) { this.again = false; this.look(); }
    });
    return this.looking;
  }
  async lookNow() {
    const drives = await this.storage.drives();
    const here = new Set(drives.map(d => d.path));
    for (const p of [...this.counts.keys()]) if (!here.has(p)) this.counts.delete(p);
    // "Not now" is forgotten when the drive is taken out
    const skip = this.skipped(), keep = skip.filter(p => here.has(p));
    if (keep.length !== skip.length) this.cfg.set({ pdSkip: keep });
    const out = [];
    for (const d of drives) {
      if (this.covered(d.path)) continue;
      if (!this.counts.has(d.path)) this.counts.set(d.path, await countMedia(d.path, this.isMedia));
      const n = this.counts.get(d.path);
      if (!n || this.covered(d.path)) continue;
      if (this.auto()) { await this.addDrive(d.path, d.label, true); continue; }
      if (keep.includes(d.path)) continue;
      out.push({ label: d.label, path: d.path, count: n, more: n >= COUNT_MAX });
    }
    const was = JSON.stringify(this.offers);
    this.offers = out;
    if (JSON.stringify(out) !== was) this.changed();
  }
  async addDrive(p, label, byItself = false) {
    const r = await this.library.add(p);
    if (!r.ok && !r.already) return r;
    this.save();
    const n = this.counts.get(p);
    this.toast(`Added the pendrive “${label || path.basename(p)}” to the Library${n ? ` (${n >= COUNT_MAX ? COUNT_MAX + '+' : n} ${(this.words || ['file', 'files'])[n === 1 ? 0 : 1]})` : ''}${byItself ? ' — new pendrives are added by themselves' : ''}`);
    return { ok: true };
  }
  find(p) { return this.offers.find(o => o.path === String(p || '')); }
  // the bar's buttons: add | always | skip
  async answer(p, how) {
    const o = this.find(p);
    if (!o) return { ok: false, error: 'That pendrive is not plugged in any more' };
    if (how === 'skip') {
      this.cfg.set({ pdSkip: [...new Set([...this.skipped(), o.path])] });
      this.offers = this.offers.filter(x => x !== o); this.changed();
      return { ok: true, msg: `Not now — “${o.label}” is asked about again the next time it is plugged in` };
    }
    if (how === 'always') this.cfg.set({ pdAuto: true });
    else if (how !== 'add') return { ok: false, error: 'unknown answer' };
    const r = await this.addDrive(o.path, o.label);
    if (!r.ok) return r;
    this.offers = this.offers.filter(x => x !== o); this.changed();
    if (how === 'always') this.look();               // other drives plugged in go in too
    return { ok: true };
  }
  setAuto(on) { this.cfg.set({ pdAuto: !!on }); if (on) this.look(); return { ok: true, msg: on ? 'New pendrives are added to the Library by themselves' : 'A new pendrive asks before it is added to the Library' }; }
}

module.exports = { PendriveOffer, countMedia };
