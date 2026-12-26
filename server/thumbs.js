// Small pictures of videos and pictures for the page's tiles: one frame (videos, from a little way in) or a
// shrunk copy (pictures), made with ffmpeg one at a time, kept in <data>/thumbs (named by path + size + date).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const media = require('./media');

const FAILED_MS = 10 * 60000;      // a picture that could not be made is not tried again for ten minutes
const KEEP_DAYS = 60;              // a small picture nobody asked for in this many days is removed
const DAY = 24 * 3600000;

class Thumbs {
  // opts: dir, ffmpeg, run (tests: (args) → Promise<boolean>)
  constructor(opts) {
    this.dir = opts.dir;
    this.ffmpeg = opts.ffmpeg || process.env.BKP_FFMPEG || 'ffmpeg';
    this.run = opts.run || null;
    this.chain = Promise.resolve();
    this.pending = new Map();
    this.failed = new Map();       // the jpeg's file → when it could not be made (ffmpeg is not run again every second)
    this.prunedAt = 0;
    this.now = opts.now || (() => Date.now());
  }
  // old small pictures leave the folder: looked at once a day, in the background (the ones still in use are kept
  // fresh by get())
  async prune() {
    const now = this.now();
    if (now - this.prunedAt < DAY) return 0;
    this.prunedAt = now;
    let gone = 0;
    try {
      for (const n of await fsp.readdir(this.dir)) {
        if (!n.endsWith('.jpg')) continue;
        const f = path.join(this.dir, n);
        const st = await fsp.stat(f).catch(() => null);
        if (!st || !st.isFile()) continue;
        const age = now - st.mtimeMs;
        if (age > KEEP_DAYS * DAY || (n.endsWith('.tmp.jpg') && age > DAY)) { await fsp.unlink(f).catch(() => {}); gone++; }
      }
    } catch {}
    return gone;
  }
  run1(args) {
    if (this.run) return this.run(args);
    return new Promise((resolve) => {
      let p;
      try { p = spawn(this.ffmpeg, args, { windowsHide: true, stdio: 'ignore' }); } catch { return resolve(false); }
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 30000);
      p.on('error', () => { clearTimeout(t); resolve(false); });
      p.on('close', (c) => { clearTimeout(t); resolve(c === 0); });
    });
  }
  // → the jpeg's file, or '' (not possible: ffmpeg missing, a damaged file)
  async get(file) {
    let st;
    try { st = await fsp.stat(file); } catch { return ''; }
    if (!st.isFile() || !media.isMedia(file)) return '';
    const name = crypto.createHash('sha1').update(`${file}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 24) + '.jpg';
    const out = path.join(this.dir, name);
    this.prune().catch(() => {});
    if (fs.existsSync(out)) {
      // (still in use: its date moves on, at most once a day, so prune() keeps it)
      try { const t = this.now(); if (t - fs.statSync(out).mtimeMs > DAY) fs.utimesSync(out, new Date(t), new Date(t)); } catch {}
      return out;
    }
    if (this.pending.has(out)) return this.pending.get(out);
    const bad = this.failed.get(out);
    if (bad && this.now() - bad < FAILED_MS) return '';
    const job = this.chain.then(async () => {
      await fsp.mkdir(this.dir, { recursive: true });
      const vf = 'scale=320:-2:force_original_aspect_ratio=decrease';
      const tmp = out + '.tmp.jpg';
      const args = media.isImage(file) ? ['-v', 'error', '-y', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '5', tmp]
        : ['-v', 'error', '-y', '-ss', '3', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '5', tmp];
      let ok = await this.run1(args);
      if (!ok && !media.isImage(file)) ok = await this.run1(['-v', 'error', '-y', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '5', tmp]);   // a video shorter than 3 s
      if (!ok || !fs.existsSync(tmp)) {
        await fsp.unlink(tmp).catch(() => {});
        this.failed.set(out, this.now());
        if (this.failed.size > 500) this.failed.delete(this.failed.keys().next().value);
        return '';
      }
      await fsp.rename(tmp, out);
      this.failed.delete(out);
      return out;
    }).finally(() => this.pending.delete(out));
    this.chain = job.catch(() => {});
    this.pending.set(out, job);
    return job;
  }
}

module.exports = { Thumbs };
