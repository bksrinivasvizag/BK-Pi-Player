// Small helpers shared by the server parts.
const path = require('path');

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { clearTimeout(t); t = null; fn(...a); };
  d.cancel = () => { clearTimeout(t); t = null; };
  return d;
}
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function fmtTime(s) {
  s = Math.max(0, Math.floor(+s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
const folderName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
const relShow = (t) => (t.rel || '').split(/[\\/]/).filter(Boolean).join(' › ');
const relKey = (t) => (t.rel || '').split(/[\\/]/).filter(Boolean).join('/');
const isWin = process.platform === 'win32';
const safeName = (n) => String(n).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 100) || 'Playlist';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- YouTube addresses ----
const YT_WATCH = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{11})/i;
const ytWatch = (id) => 'https://www.youtube.com/watch?v=' + id;
// watch / youtu.be / shorts / live / embed links, and playlist pages (same rules as the desktop app)
function parseYouTube(text) {
  const out = [], seen = new Set();
  const found = String(text || '').match(/(?:https?:\/\/)?(?:[\w-]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s"'<>]+/gi) || [];
  for (let raw of found) {
    if (!/^https?:/i.test(raw)) raw = 'https://' + raw;
    let u; try { u = new URL(raw); } catch { continue; }
    const host = u.hostname.replace(/^(www|m|music)\./i, '').toLowerCase();
    let it = null;
    if (host === 'youtu.be') { const id = u.pathname.slice(1, 12); if (/^[\w-]{11}$/.test(id)) it = { kind: 'video', id }; }
    else {
      const v = u.searchParams.get('v'), list = u.searchParams.get('list');
      const pm = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/);
      if (v && /^[\w-]{11}$/.test(v)) it = { kind: 'video', id: v };
      else if (pm) it = { kind: 'video', id: pm[1] };
      else if (list && /^\/playlist/i.test(u.pathname) && /^[\w-]+$/.test(list)) it = { kind: 'list', id: list };
    }
    if (it && !seen.has(it.kind + it.id)) { seen.add(it.kind + it.id); out.push({ ...it, link: raw }); }
  }
  return out;
}

// a channel's live page — whatever it streams live at that moment (the Scheduler: a YouTube live at set times):
// youtube.com/channel/UC…/live · /@name/live · /c/name/live · /user/name/live → the page's address, or ''
const YT_LIVE_PAGE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/((?:@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+))\/live\/?(?:[?#].*)?$/i;
function liveLinkOf(text) {
  let t = String(text || '').trim();
  if (t && !/^https?:/i.test(t)) t = 'https://' + t;
  const m = YT_LIVE_PAGE.exec(t);
  return m ? `https://www.youtube.com/${m[1]}/live` : '';
}

// a channel's live page → a short name until its own name is known: @handle, or the channel's ID
function channelLabel(url) { const m = /youtube\.com\/(?:channel\/|c\/|user\/)?([^/?#]+)\/live/i.exec(String(url || '')); return m ? decodeURIComponent(m[1]) : 'YouTube live'; }

// is `child` the same as or inside `parent` (both absolute)?
function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}
// a promise that gives up after ms (a dead network share can make file calls hang)
function withTimeout(p, ms, fallback) {
  let t;
  return Promise.race([p, new Promise((resolve) => { t = setTimeout(() => resolve(fallback), ms); })]).finally(() => clearTimeout(t));
}

module.exports = { clamp, debounce, coll, fmtTime, folderName, relShow, relKey, isWin, safeName, plural, YT_WATCH, ytWatch, parseYouTube, YT_LIVE_PAGE, liveLinkOf, channelLabel, isInside, withTimeout };
