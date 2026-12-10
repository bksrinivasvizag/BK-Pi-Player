/* BK Audio Player for Raspberry Pi — the page in a browser (the desktop app's window, same design).
   The sound plays on the Pi (server/ + mpv). This page holds no player at all: every button sends a request
   to the Pi (see API.md) and everything shown comes from the Pi — the live state over /api/events, the lists
   over /api/q/*, the whole library over /api/library. Most of the drawing code (icons, folder tree, song list
   and search ranking, queue rows, menus, selecting several songs, drag & drop, keyboard, themes, sizes) is
   the desktop app's renderer/app.js, kept as close to it as possible. */
'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMac = isIOS || /Mac/i.test(navigator.platform || '');
// a mouse is there: rows can be dragged (on touch screens a long press opens the menu instead)
const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
// iPhone / iPad zoom into small text boxes when they are tapped; this stops that (pinch-zoom still works there)
if (isIOS) { const m = document.querySelector('meta[name=viewport]'); if (m && !/maximum-scale/.test(m.content)) m.content += ', maximum-scale=1'; }

// ---------------- icons (the desktop app's, plus a few for the Pi) ----------------
const ICONS = {
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>',
  prev: '<path d="M6 5v14"/><path d="M19 5 9 12l10 7z" fill="currentColor"/>',
  next: '<path d="M18 5v14"/><path d="M5 5l10 7-10 7z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
  fade: '<path d="M3 6h3l4 4 4 4h7"/><path d="M17 10l4 4-4 4"/>',
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
  repeat1: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M10.6 10.2 12.4 9v6.2" stroke-width="2.4"/>',
  vol: '<path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  volLow: '<path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>',
  mute: '<path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor"/><path d="M22 9l-6 6"/><path d="M16 9l6 6"/>',
  speaker: '<rect x="5" y="2" width="14" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><circle cx="12" cy="6.5" r="1" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="M5 12l5 5 9-10" stroke-width="3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1" fill="currentColor"/><circle cx="3.5" cy="12" r="1" fill="currentColor"/><circle cx="3.5" cy="18" r="1" fill="currentColor"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  note: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="18" cy="16" r="3" fill="currentColor"/>',
  grip: '<circle cx="9" cy="6" r="1.3" fill="currentColor"/><circle cx="15" cy="6" r="1.3" fill="currentColor"/><circle cx="9" cy="12" r="1.3" fill="currentColor"/><circle cx="15" cy="12" r="1.3" fill="currentColor"/><circle cx="9" cy="18" r="1.3" fill="currentColor"/><circle cx="15" cy="18" r="1.3" fill="currentColor"/>',
  headphones: '<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z" fill="currentColor"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>',
  heartFill: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z" fill="currentColor"/>',
  top: '<path d="M5 4h14"/><path d="M12 20V9"/><path d="M7 13l5-5 5 5"/>',
  bottom: '<path d="M5 20h14"/><path d="M12 4v11"/><path d="M7 11l5 5 5-5"/>',
  playNext: '<path d="M3 6h12M3 12h8M3 18h8"/><path d="M15 12v8l6-4z" fill="currentColor"/>',
  speed: '<path d="M12 14l4-4"/><path d="M3.3 19a10 10 0 1 1 17.4 0"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  down2: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  folderOpen: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7l-4 9z"/><path d="M3 19l3-8h16l-3 8z"/>',
  dot: '',
  stopEach: '<path d="M5 5v14l9-7z" fill="currentColor" stroke="none"/><rect x="16" y="5" width="3" height="14" rx="1" fill="currentColor" stroke="none"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M5 8h2M5 11h2" stroke-width="1.6"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  shuffleOnce: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  sortAZ: '<path d="M4 6h10M4 12h7M4 18h4"/><path d="M18 5v14M15 16l3 3 3-3"/>',
  reverse: '<path d="M7 4v16M3 16l4 4 4-4"/><path d="M17 20V4M13 8l4-4 4 4"/>',
  dedupe: '<rect x="3" y="3" width="12" height="12" rx="2"/><path d="M9 21h10a2 2 0 0 0 2-2V9"/>',
  chev: '<path d="M9 6l6 6-6 6" stroke-width="2.5"/>',
  playSmall: '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  reveal: '<path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>',
  video: '<rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 10.5 21.5 7v10l-6-3.5z"/>',
  yt: '<rect x="2" y="5" width="20" height="14" rx="4"/><path d="M10 9v6l5.2-3z" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  clearEnd: '<path d="M3 6h13M3 11h10M3 16h6"/><path d="M14.5 14.5l6 6M20.5 14.5l-6 6"/>',
  removePlayed: '<path d="M3 6h13M3 11h13M3 16h8"/><path d="M14.5 17.5h6.5"/>',
  back10: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/><text x="13" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
  fwd10: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/><text x="11" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
  // for the Pi
  upload: '<path d="M12 20V9M7 14l5-5 5 5"/><path d="M5 4h14"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/>',
  usb: '<rect x="7" y="9" width="10" height="13" rx="2"/><path d="M9 9V3h6v6"/><path d="M10.5 5.5h.01M13.5 5.5h.01"/>',
  nas: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  eject: '<path d="M12 5l7 8H5z" fill="currentColor" stroke="none"/><path d="M5 18h14"/>',
  power: '<path d="M12 3v9"/><path d="M6.3 7a8 8 0 1 0 11.4 0"/>',
  pi: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  bluetooth: '<path d="M7 7l10 10-5 5V2l5 5L7 17"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18h2"/>',
  // timing and the Timeline
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9"/><path d="M14.5 14.5 20 20"/><path d="M8.1 8.1 12 12"/>',
  hourglass: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22"/><path d="M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2"/>',
  timeline: '<rect x="3" y="4" width="10" height="4" rx="1.2"/><rect x="9" y="10" width="12" height="4" rx="1.2"/><rect x="5" y="16" width="9" height="4" rx="1.2"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
const icon = (name) => `<i data-icon="${name}">${svg(name)}</i>`;
function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach(el => { if (!el.firstChild) el.innerHTML = svg(el.dataset.icon); });
}
function setIcon(btn, name) { const i = btn.querySelector('i[data-icon]'); if (!i || i.dataset.icon === name) return; i.dataset.icon = name; i.innerHTML = svg(name); }

// ---------------- helpers ----------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '0:00';
  s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
// at most once every `ms` while it keeps being called, and once more at the end
const throttle = (fn, ms) => {
  let last = 0, timer = null, args = [];
  return (...a) => {
    args = a;
    const run = () => { last = Date.now(); timer = null; fn(...args); };
    const wait = ms - (Date.now() - last);
    if (wait <= 0) run(); else if (!timer) timer = setTimeout(run, wait);
  };
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function hashHue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
// shortcut names on a Mac: ⌘ instead of Ctrl, ⌥ instead of Alt, ⇧ instead of Shift (messages, tooltips, menus)
function modKeys(s) {
  if (!isMac) return String(s);
  return String(s).replace(/Ctrl\/⌘/g, '⌘').replace(/Ctrl ?\+ ?/g, '⌘').replace(/Alt ?\+ ?/g, '⌥').replace(/Shift ?\+ ?/g, '⇧').replace(/\bCtrl\b/g, '⌘');
}
function fmtBytes(n) {
  n = +n; if (!isFinite(n) || n < 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i && n < 10 ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
}
const songs = (n) => `${n} song${n === 1 ? '' : 's'}`;
const plural = (n, list) => (n === 1 && list && list[0] ? `“${list[0].name || 'YouTube video'}”` : songs(n));
let toastTimer, lastToast = '', lastToastAt = 0;
// the same message from the answer and from the Pi's live messages is shown once
function toast(msg, bad) {
  msg = String(msg || '').trim(); if (!msg) return;
  if (msg === lastToast && Date.now() - lastToastAt < 1800) return;
  lastToast = msg; lastToastAt = Date.now();
  const t = $('#toast'); t.textContent = modKeys(msg); t.classList.toggle('bad', !!bad); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 4000 : 2600);
}

// ================= THE REMOTE KEY & TALKING TO THE PI =================
// The key comes in the address (?k=KEY, from the QR code or the link); it is remembered in this browser, so the
// page also opens without it. It goes with every request (X-Key header; the live updates need it in the address).
const KEY_LS = 'bkap-pi-key';
let KEY = '';
try { KEY = new URLSearchParams(location.search).get('k') || localStorage.getItem(KEY_LS) || ''; } catch { KEY = new URLSearchParams(location.search).get('k') || ''; }
function rememberKey(k) {
  KEY = String(k || '');
  try { localStorage.setItem(KEY_LS, KEY); } catch {}
  try { const u = new URL(location.href); if (u.searchParams.get('k') !== KEY) { u.searchParams.set('k', KEY); history.replaceState(null, '', u.href); } } catch {}
}
if (KEY) rememberKey(KEY);
let keyIsGone = false;
function keyGone() {
  if (keyIsGone) return;
  keyIsGone = true;
  $('#keyGone').hidden = false;
  try { es && es.close(); } catch {}
  clearTimeout(reconnectTimer);
  setTimeout(() => $('#kgKey')?.focus(), 50);
}
// a request: POST /api/q/NAME with a JSON body → { ok, msg?, error?, ... }
// opt: true = say nothing; { quiet, okMsg } — okMsg is shown when the Pi answers ok without a message of its own
async function q(name, params = {}, opt = {}) {
  if (typeof opt === 'boolean') opt = { quiet: opt };
  let r;
  try {
    r = await fetch('/api/q/' + name, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Key': KEY }, body: JSON.stringify(params || {}) });
  } catch {
    if (!opt.quiet) toast('Not connected to the Pi — try again in a moment', true);
    return { ok: false, error: 'offline' };
  }
  if (r.status === 403) { keyGone(); return { ok: false, error: 'wrong key' }; }
  let j;
  try { j = await r.json(); } catch { j = { ok: false, error: `The Pi answered with an error (${r.status})` }; }
  if (!j || typeof j !== 'object') j = { ok: false, error: 'No answer from the Pi' };
  if (!opt.quiet) {
    if (j.ok === false && j.error) toast(j.error, true);
    else if (j.msg) toast(j.msg);
    else if (j.ok !== false && opt.okMsg) toast(opt.okMsg);
  }
  return j;
}
const cmd = (name, arg) => q('cmd', arg === undefined ? { name } : { name, arg }, true);
const setOpt = (what, value, opt) => q('set', { what, value }, opt);
async function getJSON(path) {
  const r = await fetch(path, { cache: 'no-store', headers: { 'X-Key': KEY } });
  if (r.status === 403) { keyGone(); throw new Error('wrong key'); }
  return r.json();
}
// runs fn; if it is asked again while running, it runs once more afterwards (a list that changed twice is read twice, never at once)
function loader(fn) {
  let running = false, again = false;
  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } catch (e) { console.warn(e); }
    finally { running = false; if (again) { again = false; run(); } }
  };
  return run;
}
// copy text (also on a plain http:// page, where the clipboard API is not allowed)
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch {}
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
// a file for this computer (playlists as .m3u8)
function downloadText(text, file, type = 'audio/x-mpegurl;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = file;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const safeFile = (s) => String(s || 'Queue').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Queue';

// ================= WHAT THIS BROWSER REMEMBERS =================
// Theme, sizes, what is shown, panel sizes and open folders belong to this browser (every computer, tablet
// or phone can have its own). Everything about playing is on the Pi.
const PREF_LS = 'bkap-pi-page-v1';
const S = {
  theme: 'midnight', textSize: 1, uiZoom: 'auto', show: {},
  layout: { leftPct: 38, leftPctStacked: 45, foldersPct: 45 },
  expanded: new Set(),     // open folders in the tree: 'root|key'
  scope: null,             // {root, key} — library folder (key '') or subfolder (key 'A/B') to browse, or {coll}
  mediaFilter: 'all',      // song list: all | songs | videos
  uploadDir: '',           // the folder on the Pi songs were last uploaded to
  remoteNet: '',           // Settings › Phone…: the address picked for the QR code
};
(function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREF_LS) || 'null'); } catch {}
  if (!p || typeof p !== 'object') return;
  if (typeof p.theme === 'string') S.theme = p.theme;
  if (+p.textSize) S.textSize = +p.textSize;
  if (p.uiZoom) S.uiZoom = String(p.uiZoom);
  if (p.show && typeof p.show === 'object') for (const [k, v] of Object.entries(p.show)) if (v === false) S.show[k] = false;
  if (p.layout && typeof p.layout === 'object') Object.assign(S.layout, p.layout);
  if (Array.isArray(p.expanded)) S.expanded = new Set(p.expanded);
  if (['all', 'songs', 'videos'].includes(p.mediaFilter)) S.mediaFilter = p.mediaFilter;
  if (typeof p.uploadDir === 'string') S.uploadDir = p.uploadDir;
  if (typeof p.remoteNet === 'string') S.remoteNet = p.remoteNet;
})();
function saveNow() {
  try {
    localStorage.setItem(PREF_LS, JSON.stringify({ theme: S.theme, textSize: S.textSize, uiZoom: S.uiZoom, show: S.show, layout: S.layout,
      expanded: [...S.expanded], mediaFilter: S.mediaFilter, uploadDir: S.uploadDir, remoteNet: S.remoteNet }));
  } catch {}
}
const save = debounce(saveNow, 300);

// ================= WHAT THE PI SAYS =================
let ST = {};                 // the live state (API.md › State object)
let stAt = 0;                // performance.now() when it came
const seen = { qv: null, lv: null, pv: null, dv: null, sv: null, cv: null, fv: null };   // change counters already read
let LIB = [];                // library folders: { root, name, enabled, missing, scanning, count, tracks, tree }
let Q = [];                  // the queue: tracks with their entry id
let COLL = { fav: [], recent: [], most: [], live: [] };   // favourites, recently played, most played, YouTube live channels
let favSet = new Set();      // favourite paths
let SET = {};                // every setting (q('settings'))
let DEV = null;              // sound cards (q('devices'))
let PLS = null;              // playlists (q('playlists'))
const durations = new Map(); // path -> seconds

// ================= THE PI'S CLOCK: every time on the page follows it (24-hour or 12-hour) =================
// The Pi sends epoch milliseconds; the page shows them in the Pi's time zone (not this device's). Between two states
// the Pi's clock is kept by this device's own (clockOff: the Pi's clock minus this device's, read from each state).
let clockOff = 0, tzFmt = null, tzFmtFor = '';
const srvNow = () => Date.now() + clockOff;
const is12 = () => !!ST.clock12;
const piTzName = () => tzOk((ST && ST.tz) || (SYS && SYS.clock && SYS.clock.tz) || '');
function clockParts(ms) {          // → { y, mo, d, h, mi, s } in the Pi's time zone
  const tz = piTzName();
  if (!tz) { const d = new Date(ms); return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() }; }
  if (!tzFmt || tzFmtFor !== tz) {
    tzFmtFor = tz;
    tzFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  }
  const o = {};
  for (const p of tzFmt.formatToParts(ms)) if (p.type !== 'literal') o[p.type] = +p.value;
  return { y: o.year, mo: o.month, d: o.day, h: o.hour % 24, mi: o.minute, s: o.second };
}
// 14:05 · 2:05 PM — with seconds: 14:05:09 · 2:05:09 PM
function clockFmt(ms, secs = false) {
  const c = clockParts(ms), m = String(c.mi).padStart(2, '0'), x = secs ? ':' + String(c.s).padStart(2, '0') : '';
  return is12() ? `${c.h % 12 || 12}:${m}${x} ${c.h < 12 ? 'AM' : 'PM'}` : `${String(c.h).padStart(2, '0')}:${m}${x}`;
}
const tlClock = (ms) => clockFmt(ms);
const tlClockS = (ms) => clockFmt(ms, true);
// 'HH:MM' (as the Pi and the Scheduler write it) → as the page shows times
function hmShow(hm) {
  if (!is12() || !/^\d\d:\d\d$/.test(hm || '')) return hm || '';
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function dayWord(ms) {             // today · tomorrow · Thu 12 Dec
  const a = clockParts(ms), b = clockParts(srvNow());
  const diff = Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return new Date(Date.UTC(a.y, a.mo - 1, a.d, 12)).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
const atLabel = (ms) => `${dayWord(ms) === 'today' ? '' : dayWord(ms) + ' '}${clockFmt(ms)}`;

// ---- tracks ----
const isYt = (t) => !!(t && t.yt);
const isVideo = (t) => !!t && !t.yt && !!t.video;
const ytIdOf = (p) => (/[?&]v=([\w-]{11})/.exec(String(p || '')) || [])[1] || '';
// a YouTube channel's live page (…/channel/UC…/live, …/@name/live): the Scheduler plays what it streams live then
const LIVE_PAGE_RE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/((?:@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+))\/live\/?(?:[?#].*)?$/i;
function liveLinkOf(text) {
  let t = String(text || '').trim();
  if (t && !/^https?:/i.test(t)) t = 'https://' + t;
  const m = LIVE_PAGE_RE.exec(t);
  return m ? `https://www.youtube.com/${m[1]}/live` : '';
}
function mediaMark(t) {
  if (isYt(t)) return `<i class="mmark yt" title="YouTube — only the sound plays">${svg('yt')}</i>`;
  if (isVideo(t)) return `<i class="mmark vid" title="Video file — only the sound plays">${svg('video')}</i>`;
  return '';
}
const relShow = (rel) => String(rel || '').split(/[\\/]/).filter(Boolean).join(' › ');
const relKey = (t) => String(t.rel || '').split(/[\\/]/).filter(Boolean).join('/');
const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
// a song from the Pi's lists (queue, favourites…): { path, name, sub, ext, dur, yt, video, fav, id?, extra? }
function apiTrack(t) {
  const yt = !!t.yt;
  const o = { ...t, path: String(t.path || ''), name: t.name || (yt ? '' : folderName(t.path)), sub: t.sub || '', ext: t.ext || (yt ? 'YT' : ''), yt, video: !!t.video, dur: +t.dur || 0 };
  if (o.dur) durations.set(o.path, o.dur);
  return o;
}
// a song of the library (GET /api/library): [path, name, ext, rel, video]
function libTrack(f, a) {
  const rel = String(a[3] || '');
  return { path: String(a[0]), name: String(a[1] || folderName(a[0])), ext: String(a[2] || ''), rel, video: !!a[4], yt: false, root: f.root, rootName: f.name,
    sub: f.name + (rel ? ' › ' + relShow(rel) : '') };
}
const kindWord = (t) => (isVideo(t) ? ' video' : isYt(t) ? ' youtube' : '');
const hayOf = (t) => t.hay || (t.hay = (t.name + ' ' + (t.sub || '') + ' ' + t.ext + kindWord(t)).toLowerCase());

// ================= THEME =================
const THEME_BG = { midnight: '#0b0d12', studio: '#111111', serene: '#e8eefc', 'serene-dark': '#161a2b' };
function applyTheme(t) {
  if (!THEME_BG[t]) t = 'midnight';
  S.theme = t;
  const app = $('#app');
  [...app.classList].filter(c => c.startsWith('theme-')).forEach(c => app.classList.remove(c));
  app.classList.add('theme-' + t);
  $('#themeSelect').value = t;
  $('#themeCards').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.theme === t));
  document.documentElement.style.background = document.body.style.background = THEME_BG[t];
  const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = THEME_BG[t];
  renderQueue();   // studio shows numbers differently
  showNowPlaying();
  save();
}

// ================= LAYOUT / SPLITTERS =================
const split = $('#split'), leftBox = $('#leftBox'), foldersPane = $('#foldersPane');
const qList = $('#queueList');
let stacked = false;
const ZOOMS = [0.75, 0.8, 0.85, 0.9, 1, 1.1, 1.25, 1.5];
const currentZoom = () => (S.uiZoom === 'auto' ? 1 : clamp(+S.uiZoom || 1, 0.5, 2));
// the size of the page in its own pixels (Settings › Interface size zooms everything)
function viewSize() { const z = currentZoom(); return { w: innerWidth / z, h: innerHeight / z }; }
// window-size classes (used by app.css instead of @media, as in the desktop app)
function setViewClasses(box, w, h) {
  if (!box) return;
  box.classList.toggle('vw1000', w <= 1000);
  box.classList.toggle('vw760', w <= 760);
  box.classList.toggle('vw520', w <= 520);
  box.classList.toggle('vh520', h <= 520);
  box.classList.toggle('cmp', w <= 900 || h <= 680);
}
function applyLayout() {
  const L = S.layout, { w, h } = viewSize(), app = $('#app');
  app.style.setProperty('--vw', w + 'px'); app.style.setProperty('--vh', h + 'px');
  setViewClasses(app, w, h);
  stacked = w < 480 || (w < 640 && h > w);
  split.classList.toggle('stacked', stacked);
  leftBox.style.flexBasis = (stacked ? L.leftPctStacked : L.leftPct) + '%';
  foldersPane.style.flexBasis = L.foldersPct + '%';
  applyTlSide();
}
function dragSplitter(el, onMove, cursorClass) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.split-arrow')) return;   // the arrow button is clicked, not dragged
    if (el.id === 'mainSplitter' && S.layout.leftHidden) return;        // nothing to resize while the library is folded
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag');
    const cls = typeof cursorClass === 'function' ? cursorClass() : cursorClass;
    document.body.classList.add('resizing', cls);
    const move = (ev) => onMove(ev);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.classList.remove('drag');
      document.body.classList.remove('resizing', cls);
      save();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up, { once: true });
    el.addEventListener('pointercancel', up, { once: true });
  });
}
dragSplitter($('#mainSplitter'), (ev) => {
  const r = split.getBoundingClientRect();
  if (stacked) {
    const min = 120 / r.height * 100;
    S.layout.leftPctStacked = clamp((ev.clientY - r.top) / r.height * 100, min, 100 - min);
  } else {
    const min = 220 / r.width * 100;
    S.layout.leftPct = clamp((ev.clientX - r.left) / r.width * 100, min, 100 - Math.max(min, 300 / r.width * 100));
  }
  applyLayout();
}, () => stacked ? 'resizing-row' : 'resizing-col');
dragSplitter($('#leftSplitter'), (ev) => {
  const r = leftBox.getBoundingClientRect();
  const min = 80 / r.height * 100;
  S.layout.foldersPct = clamp((ev.clientY - r.top) / r.height * 100, min, 100 - Math.max(min, 130 / r.height * 100));
  applyLayout();
}, 'resizing-row');
// the Timeline panel on the right (D): its width in pixels; the splitter drags it, a double-click makes it 340 again
dragSplitter($('#tlSplitter'), (ev) => {
  const r = split.getBoundingClientRect();
  S.layout.tlW = Math.round(clamp(r.right - ev.clientX, 220, Math.min(700, Math.max(220, r.width - 520))));
  $('#tlSide').style.flexBasis = S.layout.tlW + 'px';
}, 'resizing-col');
$('#tlSplitter').addEventListener('dblclick', (e) => { if (e.target.closest('.split-arrow')) return; S.layout.tlW = 340; applyTlSide(); save(); });
$('#mainSplitter').addEventListener('dblclick', () => { if (S.layout.leftHidden) return; S.layout.leftPct = 38; S.layout.leftPctStacked = 45; applyLayout(); save(); });
$('#leftSplitter').addEventListener('dblclick', () => { S.layout.foldersPct = 45; applyLayout(); save(); });
window.addEventListener('resize', applyLayout);

// ================= LIBRARY FOLDERS =================
// The whole library comes from the Pi in one piece (GET /api/library), so search, the folder tree, browsing a
// folder, "Add all", the media filter and Favourites / Recent / Most played work here exactly as in the desktop app.
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const expKey = (root, key) => root + '|' + key;
const isScoped = (root, key) => !!S.scope && S.scope.root === root && S.scope.key === key;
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
  for (const part of key.split('/').filter(Boolean)) { node = node?.children.get(part); if (!node) return null; }
  return node;
}
const kids = (n) => [...n.children.values()].sort((a, b) => coll.compare(a.name, b.name));
const loadLibrary = loader(async () => {
  seen.lv = ST.lv;
  const j = await getJSON('/api/library');
  if (!j || j.ok === false) return;
  if (j.lv !== undefined) seen.lv = j.lv;
  LIB = (j.folders || []).map((f) => {
    const lf = { root: String(f.root), name: f.name || folderName(f.root), enabled: f.enabled !== false, missing: !!f.missing, scanning: !!f.scanning, count: +f.count || 0 };
    lf.tracks = (f.tracks || []).map(a => libTrack(lf, a));
    lf.tree = buildTree(lf.tracks);
    lf.hasVideo = lf.tracks.some(isVideo);
    return lf;
  });
  if (S.scope && !S.scope.coll) {
    const f = LIB.find(x => x.root === S.scope.root);
    if (!f || (S.scope.key && !findNode(f.tree, S.scope.key))) S.scope = null;
  }
  renderFolders(); renderResults();
  if (STO && !$('#settingsModal').hidden) renderStorage();   // its "Add to library" buttons
});
const libFolder = (root) => LIB.find(f => f.root === root);
const inLibrary = (p) => LIB.some(f => f.root === p);

function renderSubfolders(f, i, node, depth) {
  return kids(node).map(n => {
    const has = n.children.size > 0;
    const open = has && S.expanded.has(expKey(f.root, n.key));
    return `
    <div class="row subf ${f.enabled ? '' : 'off'} ${isScoped(f.root, n.key) ? 'scoped' : ''}" data-i="${i}" data-key="${esc(n.key)}"${canHover ? ' draggable="true"' : ''}
         style="padding-left:${6 + depth * 18}px" title="${esc(n.key.replace(/\//g, ' › '))}\nClick to see the songs in this folder">
      <span class="tw ${has ? '' : 'none'} ${open ? 'open' : ''}" data-act="expand" title="${has ? 'Show subfolders' : ''}">${has ? icon('chev') : ''}</span>
      <span class="ficon">${icon('folder')}</span>
      <div class="t"><div>${esc(n.name)}</div></div>
      <span class="count">${n.count}</span>
    </div>` + (open ? renderSubfolders(f, i, n, depth + 1) : '');
  }).join('');
}
function renderStorageLibrary() {
  $('#storageLibraryList').innerHTML = LIB.map((folder, i) =>
    `<div class="pi-item"><div class="t">${esc(folder.name)}<div class="sub">${esc(folder.root)}</div></div>
       <div class="btns"><label><input type="checkbox" data-library-toggle="${i}" ${folder.enabled ? 'checked' : ''}> Show</label>
       <button type="button" data-library-remove="${i}">Remove</button></div></div>`).join('') || '<div class="sub">No library folders yet.</div>';
}
$('#storageLibraryList').addEventListener('change', e => {
  const folder = LIB[e.target.dataset.libraryToggle];
  if (folder) setFolderEnabled(folder, e.target.checked);
});
$('#storageLibraryList').addEventListener('click', e => {
  const folder = LIB[e.target.dataset.libraryRemove];
  if (folder) removeFolder(folder);
});
$('#storageLibraryAdd').onclick = () => $('#addFolderBtn').click();
$('#storageLibraryRescan').onclick = () => $('#rescanBtn').click();
function renderFolders() {
  renderStorageLibrary();
  const el = $('#folderList');
  const keepScroll = el.scrollTop;
  const collRow = (c, ic, label, n) => `
    <div class="row coll ${S.scope?.coll === c ? 'scoped' : ''}" data-coll="${c}" title="Click to see ${label.toLowerCase()}">
      <span class="tw none"></span><span class="ficon coll-ic">${icon(ic)}</span>
      <div class="t"><div>${label}</div></div><span class="count">${n}</span>
    </div>`;
  const parts = [
    isShown('fav') && collRow('fav', 'heartFill', 'Favourites', COLL.fav.length),
    isShown('recent') && collRow('recent', 'clock', 'Recently played', COLL.recent.length),
    isShown('most') && collRow('most', 'chart', 'Most played', COLL.most.length),
    isShown('live') && collRow('live', 'yt', 'YouTube live', COLL.live.length),
  ].filter(Boolean);
  const colls = parts.length ? parts.join('') + `<div class="coll-sep"></div>` : '';
  if (!LIB.length) {
    el.innerHTML = colls + `<div class="empty">No folders yet.<br>Click <b>Add</b> to choose a folder on the Pi, a pendrive or a NAS.</div>`;
    return;
  }
  el.innerHTML = colls + LIB.map((f, i) => {
    const has = !!f.tree && f.tree.children.size > 0;
    const open = has && S.expanded.has(expKey(f.root, ''));
    const n = f.tracks.length || f.count;
    return `
    <div class="row folder ${f.enabled ? '' : 'off'} ${f.missing ? 'missing' : ''} ${isScoped(f.root, '') ? 'scoped' : ''}" data-i="${i}" data-key=""${canHover ? ' draggable="true"' : ''} title="${esc(f.root)}\nClick to see only this folder's songs">
      <span class="tw ${has ? '' : 'none'} ${open ? 'open' : ''}" data-act="expand" title="${has ? 'Show subfolders' : ''}">${has ? icon('chev') : ''}</span>
      <span class="chk ${f.enabled ? 'on' : ''}" data-act="toggle" title="Include in search">${f.enabled ? icon('check') : ''}</span>
      <span class="ficon">${icon('folder')}</span>
      <div class="t"><div>${esc(f.name)}</div><div class="sub">${f.missing ? 'Not found — is the pendrive or NAS connected?' : esc(f.root)}</div></div>
      ${f.scanning ? `<span class="count"><i data-icon="refresh" class="spin" style="width:11px;height:11px">${svg('refresh')}</i></span>` : `<span class="count">${f.missing ? '!' : n}</span>`}
      <span class="acts">
        <button class="icon-btn" data-act="rescan" title="Rescan">${icon('refresh')}</button>
        <button class="icon-btn" data-act="remove" title="Remove from library (files are not deleted)">${icon('x')}</button>
      </span>
    </div>` + (open ? renderSubfolders(f, i, f.tree, 1) : '');
  }).join('');
  el.scrollTop = keepScroll;
}
function setFolderEnabled(f, on, quiet) {
  f.enabled = !!on;
  if (!f.enabled && S.scope?.root === f.root) S.scope = null;
  renderFolders(); renderResults();
  q('folderEnable', { root: f.root, enabled: f.enabled }, true);
  if (!quiet) toast(f.enabled ? `“${f.name}” is searched again` : `“${f.name}” is left out of the search`);
}
function rescanFolder(f) { f.scanning = true; renderFolders(); q('rescan', { root: f.root }, { okMsg: `Rescanning “${f.name}”…` }); }
function removeFolder(f) {
  if (!f) return;
  LIB = LIB.filter(x => x !== f);
  if (S.scope?.root === f.root) S.scope = null;
  for (const k of [...S.expanded]) if (k.startsWith(f.root + '|')) S.expanded.delete(k);
  renderFolders(); renderResults(); save();
  q('folderRemove', { root: f.root }, { okMsg: 'Folder removed from library (files are not deleted)' });
}
$('#folderList').addEventListener('click', (e) => {
  const cr = e.target.closest('.coll');
  if (cr) { S.scope = S.scope?.coll === cr.dataset.coll ? null : { coll: cr.dataset.coll }; renderFolders(); renderResults(); return; }
  const row = e.target.closest('.folder, .subf'); if (!row) return;
  const i = +row.dataset.i, f = LIB[i], key = row.dataset.key || '';
  if (!f) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'expand') {
    if (e.target.closest('.tw.none')) return;
    const k = expKey(f.root, key);
    S.expanded.has(k) ? S.expanded.delete(k) : S.expanded.add(k);
    renderFolders(); save(); return;
  }
  if (act === 'toggle') { setFolderEnabled(f, !f.enabled, true); return; }
  if (act === 'rescan') { rescanFolder(f); return; }
  if (act === 'remove') { removeFolder(f); return; }
  S.scope = isScoped(f.root, key) ? null : { root: f.root, key };
  if (S.scope) {
    if (!f.enabled) setFolderEnabled(f, true, true);
    // opening a folder to browse it also shows its subfolders
    if (row.querySelector('.tw:not(.none)')) S.expanded.add(expKey(f.root, key));
  }
  renderFolders(); renderResults(); save();
});
async function addLibraryFolder(path) {
  if (!path) return;
  if (inLibrary(path)) { toast(`“${folderName(path)}” is already in the library`); return; }
  const r = await q('folderAdd', { path }, { okMsg: `Added “${folderName(path)}” to the library` });
  if (r.ok) loadLibrary();
}
$('#addFolderBtn').onclick = async () => {
  addLibraryFolder(await pickFolder({ title: 'Add a folder to the library', ok: 'Add this folder',
    note: 'Choose a folder on the Pi, a pendrive or a NAS. Its songs (and those in its subfolders) appear in the library.' }));
};
$('#rescanBtn').onclick = () => { LIB.forEach(f => { f.scanning = true; }); renderFolders(); q('rescan', {}, { okMsg: 'Rescanning folders…' }); };

// ================= FAVOURITES, RECENTLY PLAYED, MOST PLAYED =================
const loadColl = loader(async () => {
  seen.fv = ST.fv;
  const [a, b, c, d] = await Promise.all(['fav', 'recent', 'most', 'live'].map(which => q('coll', { which }, true)));
  if (a.ok) COLL.fav = (a.items || []).map(apiTrack);
  if (b.ok) COLL.recent = (b.items || []).map(apiTrack);
  if (c.ok) COLL.most = (c.items || []).map(apiTrack);
  if (d.ok) COLL.live = (d.items || []).map(apiTrack);
  if (!$('#settingsModal').hidden) renderYtChannels();
  if (!$('#schedModal').hidden) fillSchedLiveChannels();
  if (a.ok) { favSet = new Set(COLL.fav.map(t => t.path)); collLoaded = true; }
  renderFolders();
  renderResults();
  renderQueueRows();
  updateFavBtn();
});
let collLoaded = false;
const isFav = (t) => !!t && (collLoaded ? favSet.has(t.path) : !!t.fav);
const favMark = (t) => isFav(t) ? `<span class="favmark" title="Favourite">${icon('heartFill')}</span>` : '';
function toggleFav(t) {
  if (!t || !t.path) return;
  // shown at once; the Pi's answer (and its new list) follows
  if (favSet.has(t.path)) favSet.delete(t.path); else favSet.add(t.path);
  renderQueueRows(); renderResults(); updateFavBtn();
  q('fav', { path: t.path }, { okMsg: favSet.has(t.path) ? `Added “${t.name}” to favourites` : `Removed “${t.name}” from favourites` });
}
const favItem = (t) => ({ label: isFav(t) ? 'Remove from favourites' : 'Add to favourites', icon: isFav(t) ? 'heartFill' : 'heart', action: () => toggleFav(t) });
function addFavs(list) {
  const paths = list.map(t => t.path).filter(p => !favSet.has(p));
  if (!paths.length) { toast('They are already favourites'); return; }
  q('favMany', { paths }, { okMsg: `Added ${songs(paths.length)} to favourites` });
}
function collTracks(c) { return COLL[c] || []; }
function extraInfo(t) { return S.scope?.coll && t.extra ? ' · ' + esc(t.extra) : ''; }
async function clearColl(c) {
  const what = { fav: 'all favourites', recent: 'the history of recently played songs', most: 'all play counts' }[c];
  if (!(await confirmBox({ message: `Clear ${what}?`, detail: 'The songs themselves are not touched.', ok: 'Clear', danger: true }))) return;
  q('collClear', { which: c }, { okMsg: { fav: 'Favourites cleared', recent: 'History cleared', most: 'Play counts reset' }[c] });
}

// ================= SEARCH / RESULTS =================
// ---- song list filter: All / Songs / Videos (shown only when the library has videos) ----
function mediaFilterOn() {
  if (S.scope?.coll) return collTracks(S.scope.coll).some(isVideo);
  return LIB.some(f => f.enabled && f.hasVideo);
}
function showMediaFilter() {
  const el = $('#mediaFilter');
  el.hidden = !mediaFilterOn();
  el.querySelectorAll('[data-mf]').forEach(b => b.classList.toggle('on', b.dataset.mf === S.mediaFilter));
}
const RESULT_LIMIT = 400;
let results = [];
function computeResults() {
  const term = $('#searchInput').value.trim().toLowerCase();
  const terms = term.split(/\s+/).filter(Boolean);
  const matches = (t) => !terms.length || terms.every(w => hayOf(t).includes(w));
  const mf = mediaFilterOn() ? S.mediaFilter : 'all';
  const fits = (t) => mf === 'all' || (mf === 'videos' ? isVideo(t) : !isVideo(t));
  if (S.scope?.coll) return rankResults(collTracks(S.scope.coll).filter(t => fits(t) && matches(t)), term, terms);
  const out = [];
  for (const f of LIB) {
    if (!f.enabled || (S.scope && S.scope.root !== f.root)) continue;
    const sk = S.scope?.key || '';
    for (const t of f.tracks) {
      if (mf !== 'all' && !fits(t)) continue;
      if (sk) { const rk = relKey(t); if (rk !== sk && !rk.startsWith(sk + '/')) continue; }
      if (terms.length && !terms.every(w => hayOf(t).includes(w))) continue;
      out.push(t);
    }
  }
  return rankResults(out, term, terms);
}
// ---- search ranking: names that START with what you typed come first ----
// Leading track numbers ("075 ", "01 - ") are skipped, so "075 SHIVA BABA" counts as starting with "shiva".
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bareName = (n) => n.replace(/^[\s\d._\-–—()\[\]#]+/, '');
function wordStart(n, w) {
  return new RegExp('(^|[^\\p{L}\\p{N}\\p{M}])' + escRe(w), 'u').test(n);
}
function searchRank(t, term, first) {
  const n = t.name.toLowerCase(), b = bareName(n);
  if (n.startsWith(term)) return 0;              // name starts with the whole search
  if (b.startsWith(term)) return 1;              // …after a track number
  if (wordStart(n, term)) return 2;              // a word in the name starts with it
  if (n.startsWith(first) || b.startsWith(first)) return 3;
  if (n.includes(term)) return 4;                // somewhere in the name
  if (wordStart(n, first)) return 5;
  if (n.includes(first)) return 6;
  return 7;                                      // matched only by folder name
}
function rankResults(list, term, terms) {
  if (!terms.length) return list;
  return list.map((t, i) => ({ t, i, r: searchRank(t, term, terms[0]) }))
    .sort((a, b) => a.r - b.r || coll.compare(bareName(a.t.name), bareName(b.t.name)) || a.i - b.i)
    .map(x => x.t);
}
// highlight the matching letters in the song name
function markName(name) {
  const term = $('#searchInput').value.trim();
  if (!term) return esc(name);
  const terms = term.toLowerCase().split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
  const low = name.toLowerCase();
  const ranges = [];
  for (const w of terms) {
    let from = 0, i;
    while ((i = low.indexOf(w, from)) !== -1) { ranges.push([i, i + w.length]); from = i + w.length; }
  }
  if (!ranges.length) return esc(name);
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [a, b] of ranges) {
    if (a < pos) continue;
    out += esc(name.slice(pos, a)) + '<mark>' + esc(name.slice(a, b)) + '</mark>';
    pos = b;
  }
  return out + esc(name.slice(pos));
}
function updateAddAll(count) {
  const button = $('#addAllBtn');
  const label = count ? `Add ${count.toLocaleString()} ${count === 1 ? 'result' : 'results'}` : 'Add all';
  button.querySelector('span').textContent = label;
  button.title = count ? `${label} to the queue` : 'No matching results to add';
  button.disabled = count === 0;
}
// search box turns red while something is typed in it (the song list is then filtered)
function markSearchActive() { $('#searchInput').closest('.search').classList.toggle('active', !!$('#searchInput').value.trim()); }
function renderResults() {
  markSearchActive();
  results = computeResults();
  updateAddAll(results.length);
  const term = $('#searchInput').value.trim();
  const total = LIB.filter(f => f.enabled).reduce((n, f) => n + f.tracks.length, 0);
  const scopeF = S.scope && !S.scope.coll && libFolder(S.scope.root);
  const scopeName = scopeF ? [scopeF.name, ...S.scope.key.split('/').filter(Boolean)].join(' › ') : '';
  const collName = { fav: 'Favourites', recent: 'Recently played', most: 'Most played', live: 'YouTube live' }[S.scope?.coll];
  showMediaFilter();
  const noun = mediaFilterOn() && S.mediaFilter === 'videos' ? 'Videos' : 'Songs';
  $('#resultsTitle').innerHTML = (collName ? `${collName} (${results.length})` : term ? `Results (${results.length})` : `${noun} (${results.length})`) +
    (scopeF ? `<span class="scope-chip" id="scopeChip" title="Show all folders">in ${esc(scopeName)} ✕</span>` : '') +
    (collName ? `<span class="scope-chip" id="scopeChip" title="Back to all folders">✕</span>` : '');
  $('#searchInput').placeholder = `Search ${total} song${total === 1 ? '' : 's'} in selected folders…`;
  const el = $('#resultsList');
  if (collName && !results.length) {
    el.innerHTML = `<div class="empty">${term ? `No songs match <b>${esc(term)}</b>.` : { fav: 'No favourites yet.<br>Right-click a song or press ♡ on the player to add one.', recent: 'Nothing played yet.', most: 'Nothing played yet.', live: 'No live channels yet.<br>Add them in Settings › YouTube (the channel’s …/live page).' }[S.scope.coll]}</div>`;
    rSel.clear(); updateSelBar(); return;
  }
  if (!LIB.length && !collName) { el.innerHTML = `<div class="empty">Add a music folder to see songs here.</div>`; rSel.clear(); updateSelBar(); return; }
  if (!results.length) { el.innerHTML = `<div class="empty">${term ? `No songs match <b>${esc(term)}</b>.` : 'No songs in the selected folders.'}</div>`; rSel.clear(); updateSelBar(); return; }
  const shown = results.slice(0, RESULT_LIMIT);
  const drag = canHover ? ' draggable="true"' : '';
  el.innerHTML = shown.map((t, i) => `
    <div class="row res ${rSel.has(t.path) ? 'sel' : ''}" data-i="${i}" data-path="${esc(t.path)}"${drag} title="${esc(t.path)}\nDouble-click to add to the end of the queue · drag to the queue · Ctrl/Shift + click to select several">
      <div class="t"><div>${mediaMark(t)}${markName(t.name || 'YouTube video')}${favMark(t)}</div><div class="sub">${esc(t.sub)}${extraInfo(t)}</div></div>
      <span class="fmt">${esc(t.ext)}</span>
      <span class="acts">
        <button class="icon-btn" data-act="cue" title="Pre-listen (headphones)">${icon('headphones')}</button>
        <button class="icon-btn" data-act="play" title="Play now">${icon('playSmall')}</button>
        <button class="icon-btn" data-act="add" title="Add to queue">${icon('plus')}</button>
      </span>
    </div>`).join('') +
    (results.length > RESULT_LIMIT ? `<div class="more">Showing ${RESULT_LIMIT} of ${results.length} — type to narrow down</div>` : '');
  if (rSel.size) { const have = new Set(shown.map(t => t.path)); for (const p of [...rSel]) if (!have.has(p)) rSel.delete(p); }
  updateSelBar();
}
$('#searchInput').addEventListener('input', markSearchActive);
$('#searchInput').addEventListener('input', debounce(renderResults, 120));
$('#searchClear').onclick = () => { $('#searchInput').value = ''; renderResults(); $('#searchInput').focus(); };
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && results[0]) { e.shiftKey ? addToQueue(results) : playNow(results[0]); }
  if (e.key === 'Escape') { e.target.value = ''; renderResults(); }
});
$('#resultsTitle').addEventListener('click', (e) => { if (e.target.closest('#scopeChip')) { S.scope = null; renderFolders(); renderResults(); } });
$('#resultsList').addEventListener('click', (e) => {
  const row = e.target.closest('.res');
  if (!row) { if (e.target === e.currentTarget && rSel.size) { rSel.clear(); markResSel(); } return; }
  const i = +row.dataset.i, t = results[i]; if (!t) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'add') addToQueue(rSel.size > 1 && rSel.has(t.path) ? selectedResults() : [t]);
  else if (act === 'play') playNow(t);
  else if (act === 'cue') prelisten(t);
  else selectResultRow(i, e);
});
// double-click in the song list / search results: add the song to the END of the queue (does not start playing)
$('#resultsList').addEventListener('dblclick', (e) => {
  const row = e.target.closest('.res'); if (!row || e.target.closest('[data-act]')) return;
  const t = results[+row.dataset.i]; if (!t) return;
  addToQueue([t]);
  scrollQueueEnd = true;   // show where it went (once the Pi's new queue is here)
});
$('#addAllBtn').onclick = () => { if (results.length) addToQueue(results); };

// ================= SELECTING SEVERAL SONGS =================
// Click = one song, Ctrl/⌘ + click = add or remove one, Shift + click = a range, Ctrl/⌘ + A = all
const qSel = new Set();          // selected queue entries (by entry id — kept when the order changes)
let qFocus = null;               // the queue entry clicked last (id)
const rSel = new Set();          // selected songs in the song list (by path)
let rAnchor = -1;
let activeList = 'queue';        // the list the keyboard works on
const selMod = (e) => !!e && (isMac ? e.metaKey : e.ctrlKey);
const qIdx = (id) => (id == null ? -1 : Q.findIndex(t => t.id === id));
const qSelected = () => Q.filter(t => qSel.has(t.id));          // in queue order
const selectedResults = () => results.filter(t => rSel.has(t.path));
function syncQueueSel() {
  if (qSel.size) { const inQ = new Set(Q.map(t => t.id)); for (const id of [...qSel]) if (!inQ.has(id)) qSel.delete(id); }
  if (qIdx(qFocus) < 0) qFocus = null;
  if (qSel.size <= 1) { qSel.clear(); if (qFocus != null) qSel.add(qFocus); }
}
function markQueueSel() {
  qList.querySelectorAll('.q').forEach(r => r.classList.toggle('sel', qSel.has(Q[+r.dataset.i]?.id)));
  updateSelBar();
}
function markResSel() {
  $('#resultsList').querySelectorAll('.res').forEach(r => r.classList.toggle('sel', rSel.has(r.dataset.path)));
  updateSelBar();
}
function updateSelBar() {
  const qn = qSel.size, rn = rSel.size;
  $('#qSelBar').hidden = qn < 2; $('#qSelN').textContent = `${qn} selected`;
  $('#rSelBar').hidden = rn < 2; $('#rSelN').textContent = `${rn} selected`;
}
function selectQueueRow(i, e) {
  const t = Q[i]; if (!t) return;
  activeList = 'queue';
  const fi = qIdx(qFocus);
  if (e && e.shiftKey && fi >= 0) {
    if (!selMod(e)) qSel.clear();
    const a = Math.min(fi, i), b = Math.max(fi, i);
    for (let k = a; k <= b; k++) qSel.add(Q[k].id);
  } else if (selMod(e)) {
    if (qSel.has(t.id)) qSel.delete(t.id); else qSel.add(t.id);
    const left = qSelected();
    qFocus = qSel.has(t.id) ? t.id : (left.length ? left[left.length - 1].id : null);
  } else { qSel.clear(); qSel.add(t.id); qFocus = t.id; }
  markQueueSel();
}
function selectResultRow(i, e) {
  const t = results[i]; if (!t) return;
  activeList = 'results';
  if (e && e.shiftKey && rAnchor >= 0 && rAnchor < results.length) {
    if (!selMod(e)) rSel.clear();
    const a = Math.min(rAnchor, i), b = Math.min(Math.max(rAnchor, i), RESULT_LIMIT - 1);
    for (let k = a; k <= b; k++) rSel.add(results[k].path);
  } else if (selMod(e)) {
    if (rSel.has(t.path)) rSel.delete(t.path); else rSel.add(t.path);
    rAnchor = i;
  } else { rSel.clear(); rSel.add(t.path); rAnchor = i; }
  markResSel();
}
function selectAllIn(list) {
  if (list === 'results') {
    rSel.clear(); results.slice(0, RESULT_LIMIT).forEach(t => rSel.add(t.path)); markResSel();
    if (rSel.size) toast(`${rSel.size} selected — drag them to the queue or press Enter to add them`);
  } else {
    qSel.clear(); Q.forEach(t => qSel.add(t.id)); if (Q.length && qFocus == null) qFocus = Q[0].id; markQueueSel();
    if (qSel.size) toast(`${qSel.size} selected`);
  }
}
const nextSlot = () => { const c = curIndex(); return c >= 0 ? c + 1 : 0; };
function queueSelAction(a) {
  const list = qSelected();
  if (a === 'none') { qSel.clear(); qFocus = null; markQueueSel(); return; }
  if (!list.length) return;
  if (a === 'remove') removeEntries(list);
  if (a === 'top' || a === 'bottom') { moveEntries(list, a === 'top' ? 0 : Q.length, false); q('queueMany', { ids: list.map(t => t.id), act: a }, true); }
  if (a === 'next') { const cur = Q[curIndex()]; const l = list.filter(t => t !== cur); if (l.length) q('queueMany', { ids: l.map(t => t.id), act: 'next' }, { okMsg: `${plural(l.length, l)} will play next` }); }
}
function resultsSelAction(a) {
  const list = selectedResults();
  if (a === 'none') { rSel.clear(); markResSel(); return; }
  if (!list.length) return;
  if (a === 'add') addToQueue(list);
  if (a === 'next') queueNext(list);
  if (a === 'play') q('add', { paths: list.map(t => t.path), how: 'play' });
}
$('#qSelBar').addEventListener('click', (e) => { const b = e.target.closest('[data-sa]'); if (b) queueSelAction(b.dataset.sa); });
$('#rSelBar').addEventListener('click', (e) => { const b = e.target.closest('[data-sa]'); if (b) resultsSelAction(b.dataset.sa); });
$('#queueList').addEventListener('pointerdown', () => { activeList = 'queue'; });
$('#resultsList').addEventListener('pointerdown', () => { activeList = 'results'; });
$('.queue-pane').addEventListener('focusin', () => { activeList = 'queue'; });
$('.search-pane').addEventListener('focusin', () => { activeList = 'results'; });

// ================= QUEUE =================
// The queue lives on the Pi. Changes made here are shown at once and sent to the Pi; its new queue follows.
let scrollQueueEnd = false;
const loadQueue = loader(async () => {
  seen.qv = ST.qv;
  const r = await q('queue', {}, true);
  if (!r.ok) return;
  Q = (r.items || []).map(apiTrack);
  qLoaded.at = performance.now();
  for (const id of [...foOpen]) if (!Q.some(x => x.id === id)) foOpen.delete(id);
  renderQueue();
  tlSoon();
  if (scrollQueueEnd) { scrollQueueEnd = false; requestAnimationFrame(() => { qList.scrollTop = qList.scrollHeight; renderQueueRows(); }); }
});
// the playing entry: found by its id (the queue can change order), else by its place
function curIndex() {
  if (ST.currentId) return Q.findIndex(t => t.id === ST.currentId);
  return Number.isInteger(ST.index) && ST.index >= 0 && ST.index < Q.length ? ST.index : -1;
}
const queueIndexOfPath = (p) => Q.findIndex(t => t.path === p);
function addToQueue(tracks, at) {
  if (!tracks.length) return;
  const paths = tracks.map(t => t.path);
  // songs already in the queue are not added twice (the Pi says so too): select the one that is there
  if (paths.every(p => queueIndexOfPath(p) >= 0)) {
    toast(paths.length > 1 ? `All ${paths.length} songs are already in the queue` : `“${tracks[0].name || 'YouTube video'}” is already in the queue`);
    showInQueue(queueIndexOfPath(paths[0]));
    return;
  }
  q('add', at === undefined ? { paths, how: 'add' } : { paths, how: 'add', at },
    { okMsg: tracks.length === 1 ? `Added “${tracks[0].name}”` : `Added ${tracks.length} songs to the queue` });
}
function playNow(t) { q('add', { paths: [t.path], how: 'play' }); }   // right after the playing song, and play it
function queueNext(list) { q('add', { paths: list.map(t => t.path), how: 'next' }, { okMsg: `${plural(list.length, list)} will play next` }); }
function showInQueue(i) {                        // select a queue row and scroll it into view
  if (i < 0 || i >= Q.length) return;
  qSel.clear(); qSel.add(Q[i].id); qFocus = Q[i].id;
  if (queueIsVirtual() && qRowH) {
    const y = i * qRowH, top = qList.scrollTop, view = qList.clientHeight;
    if (y < top || y + qRowH > top + view) qList.scrollTop = Math.max(0, y - view / 2 + qRowH / 2);
    renderQueueRows();
  } else qList.querySelector(`.q[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  markQueueSel();
}
// move several queue entries so they sit at position "to" (an index in the queue as it is now)
function moveEntries(list, to, send = true) {
  list = list.filter(t => Q.includes(t));
  if (!list.length) return;
  const set = new Set(list);
  const at = Q.slice(0, clamp(to, 0, Q.length)).filter(t => !set.has(t)).length;
  const rest = Q.filter(t => !set.has(t));
  rest.splice(at, 0, ...list);
  if (rest.every((t, k) => t === Q[k])) return;
  Q = rest; renderQueue();                       // at once; the Pi's queue follows
  if (send) q('queueMove', { ids: list.map(t => t.id), to }, true);
}
function moveOne(i, where) {
  const t = Q[i]; if (!t) return;
  const to = { up: i - 1, down: i + 2, top: 0, bottom: Q.length }[where];
  if (to !== undefined) moveEntries([t], to, false);
  q('moveAt', { id: t.id, to: where }, true);
}
// ---- undo the last bulk removal (clear, several removed, duplicates…) ----
let undoAt = 0;
function showUndo() { undoAt = Date.now(); $('#undoQueueBtn').hidden = false; }
function hideUndo() { undoAt = 0; $('#undoQueueBtn').hidden = true; }
function syncQueueUndo() { if (undoAt && Date.now() - undoAt > 5 * 60000) hideUndo(); }
async function undoQueueRemoval() {
  if (!undoAt) return;
  hideUndo();
  q('undo', {}, { okMsg: 'Queue restored' });
}
function removeEntries(list) {
  list = list.filter(t => Q.includes(t));
  if (!list.length) return;
  if (list.length === 1) { removeFromQueue(Q.indexOf(list[0])); return; }
  const gone = new Set(list);
  Q = Q.filter(t => !gone.has(t)); qSel.clear(); qFocus = null;
  renderQueue();
  q('queueMany', { ids: list.map(t => t.id), act: 'remove' }, { okMsg: `Removed ${list.length} songs from the queue` }).then(r => { if (r.ok) showUndo(); });
}
function removeFromQueue(i) {
  const t = Q[i]; if (!t) return;
  qSel.delete(t.id);
  Q.splice(i, 1); renderQueue();
  q('removeAt', { id: t.id }, true);
}
function clearQueue() {
  if (!Q.length) return;
  q('clearQueue', {}, { okMsg: 'Queue cleared' }).then(r => { if (r.ok) showUndo(); });
}
const EQ_HTML = '<span class="eq"><i></i><i></i><i></i></span>';
function queueLead(i, studio, cur) {
  if (i === cur) return `<span class="num">${ST.playing ? EQ_HTML : icon('pause')}</span>`;
  return `<span class="num">${qNumText(i, studio)}</span>`;
}
// the number of a row: the songs a folder picked are not counted (they come and go), so the numbers follow what the queue holds
let qNums = [];
function qNumText(i, studio) { const n = qNums[i] ?? i + 1; return n === '' ? '' : studio ? String(n).padStart(2, '0') : n; }
// what the second line of a row says: folder, or for YouTube the channel, saving %, problems
const ytState = new Map();   // video id -> { saving: pct } | { error: text }
function queueSub(t) {
  if (t.sched) return `${icon('clock')} Scheduled ${esc(t.sched.time)}${t.sched.name ? ' · ' + esc(t.sched.name) : ''} · leaves the queue when done`;
  if (!isYt(t)) return esc(t.sub);
  const st = ytState.get(ytIdOf(t.path));
  if (st && st.saving !== undefined) return `YouTube · saving ${st.saving}%`;
  if (st && st.error) return `YouTube · <span class="yt-err">${esc(st.error)}</span>`;
  if (!t.name) return 'YouTube · getting the title…';
  const s = String(t.sub || 'YouTube');
  return esc(/^YouTube/.test(s) ? s : 'YouTube · ' + s);
}
// B: the time each entry should start (the Pi works it out); a set time in yellow
function tlRowTime(t) {
  if (!isShown('tlQueue')) return '';
  if (t.at && t.at.ms) return `<span class="qtime set" title="Set to play at ${esc(atLabel(t.at.ms))}${t.start && t.start - t.at.ms > 60000 ? ` — about ${esc(clockFmt(t.start))}, right after the schedule playing then` : ''}">${esc(clockFmt(t.at.ms))}</span>`;
  return t.start ? `<span class="qtime" title="Starts about ${esc(clockFmt(t.start))}">${esc(clockFmt(t.start))}</span>` : '<span class="qtime"></span>';
}
function tlRowCut(t) {
  const c = t.cutBy;
  if (!isShown('tlQueue') || !c || typeof c !== 'object') return '';
  return `<span class="qcut" title="The song fades out then and the scheduled songs play">${icon('clock')} ${esc(clockFmt(c.at))} “${esc(c.name || 'Schedule')}” cuts in</span>`;
}
function queueRowHtml(t, i, studio, cur) {
  const d = t.dur || durations.get(t.path);
  if (isFolderEntry(t)) {
    folderInfoAsk(t);
    const cu = Q[cur], on = !!(cu && (cu === t || cu.ffEntry === t.id));
    const kids = qKids.get(t.id) || [], nowK = on ? kids.indexOf(cu) : -1, open = foOpen.has(t.id);
    // this turn's songs: folded under it; the small dropdown shows them (with the one playing now)
    const sub = on && nowK >= 0 ? `${icon('playSmall')} Now: ${esc(cu.name)} (${nowK + 1} of ${kids.length})` : folderRowSub(t);
    const chev = kids.length ? `<button class="fo-drop ${open ? 'open' : ''}" data-act="fopen" title="${open ? 'Hide' : 'Show'} the songs it plays now">${kids.length} song${kids.length === 1 ? '' : 's'}${icon('chev')}</button>` : '';
    return `
    <div class="row q qfolder ${on ? 'fon' : ''} ${qSel.has(t.id) ? 'sel' : ''}" data-i="${i}"${canHover ? ' draggable="true"' : ''} title="${esc(t.folder || t.path)}">
      <span class="grip">${icon('grip')}</span>${on ? `<span class="num">${ST.playing ? EQ_HTML : icon('pause')}</span>` : `<span class="num">${qNumText(i, studio)}</span>`}
      ${tlRowTime(t)}<div class="t"><div>${icon('folderOpen')}${esc(t.name)}${chev}</div><div class="sub">${sub}${atTag(t)}${timingTags(t)}${tlRowCut(t)}</div></div>
      <span class="acts">
        <button class="icon-btn" data-act="fopts" title="Folder options">${icon('gear')}</button>
        <button class="icon-btn" data-act="remove" title="Remove from queue">${icon('x')}</button>
      </span>
      <span class="dur"></span>
    </div>`;
  }
  const hidden = t.ffg && !foOpen.has(t.ffEntry) && !queueIsVirtual();
  return `
    <div class="row q ${i === cur ? 'cur' : ''} ${qSel.has(t.id) ? 'sel' : ''} ${cur > i && !ST.shuffle && !t.sched ? 'played' : ''} ${t.sched ? 'sched' : ''} ${t.ffg ? 'qchild' : ''} ${hidden ? 'qhide' : ''}" data-i="${i}"${canHover ? ' draggable="true"' : ''} title="${esc(t.path)}">
      <span class="grip">${icon('grip')}</span>${queueLead(i, studio, cur)}
      ${tlRowTime(t)}<div class="t"><div>${mediaMark(t)}${esc(t.name || 'YouTube video')}${favMark(t)}</div><div class="sub">${queueSub(t)}${atTag(t)}${timingTags(t)}${tlRowCut(t)}</div></div>
      ${studio ? `<span class="fmt">${esc(t.ext)}</span>` : ''}
      <span class="acts">
        <button class="icon-btn" data-act="cue" title="Pre-listen (headphones)">${icon('headphones')}</button>
        ${isYt(t) && !t.live ? `<button class="icon-btn" data-act="ytsave" title="Save the sound to the save folder on the Pi">${icon('download')}</button>` : ''}
        <button class="icon-btn" data-act="remove" title="Remove from queue">${icon('x')}</button>
      </span>
      <span class="dur">${t.live ? '<span class="live-tag" title="YouTube live stream">LIVE</span>' : d ? fmtTime(d) : ''}</span>
    </div>`;
}
// A long queue only draws the rows that can be seen (plus a few around them); empty space above and below
// stands in for the rest. Thousands of rows don't slow the page down.
const VIRT_MIN = 250, VIRT_EXTRA = 15;
let qRowH = 0;   // height of one queue row (measured)
const queueIsVirtual = () => Q.length > VIRT_MIN;
function renderQueue() {
  syncQueueUndo();
  updateQueueTitle();
  syncQueueSel();
  renderQueueRows();
}
function renderQueueRows() {
  const el = qList;
  if (!Q.length) {
    el.innerHTML = `<div class="empty">The queue is empty.<br>Double-click a song, press <b>+</b>, or drag songs here.</div>`;
    updateSelBar();
    return;
  }
  const studio = S.theme === 'studio', cur = curIndex();
  const n = Q.length;
  let from = 0, to = n, html = '';
  qKids = new Map(); qNums = [];
  { let c = 0; Q.forEach((x, i) => { qNums[i] = x.ffg ? '' : ++c; }); }
  for (const x of Q) if (x.ffEntry) { if (!qKids.has(x.ffEntry)) qKids.set(x.ffEntry, []); qKids.get(x.ffEntry).push(x); }
  if (queueIsVirtual()) {
    if (!qRowH) {   // measure one row once
      el.innerHTML = queueRowHtml(Q[0], 0, studio, cur) + queueRowHtml(Q[1], 1, studio, cur);
      const r = el.querySelectorAll('.row.q');
      qRowH = (r[1].offsetTop - r[0].offsetTop) || r[0].offsetHeight || 44;
    }
    const top = el.scrollTop, view = el.clientHeight || 600;
    from = Math.max(0, Math.floor(top / qRowH) - VIRT_EXTRA);
    to = Math.min(n, Math.ceil((top + view) / qRowH) + VIRT_EXTRA);
    html += `<div class="qv-pad" style="height:${from * qRowH}px"></div>`;
  }
  // a song that waits after it has a strip under it (a folder's: after its songs); a long, drawn-in-part queue has none
  const strips = !queueIsVirtual(), w = ST.wait, lost = !!(strips && w && w.until > srvNow() - 600 && w.forId && !Q.some(x => x.id === w.forId));
  for (let i = from; i < to; i++) {
    const x = Q[i], nx = Q[i + 1];
    if (lost && i === cur) html += waitStripHtml({ id: w.forId, name: '' }, -1);      // (the song that waits was removed after playing)
    html += queueRowHtml(x, i, studio, cur);
    if (!strips) continue;
    if (isFolderEntry(x) && nx && nx.ffEntry === x.id) continue;                       // (a folder's strip: after its songs)
    if (x.ffg) { if (!(nx && nx.ffg === x.ffg)) { const e = Q.find(y => y.id === x.ffEntry); if (e) html += waitStripHtml(e, Q.indexOf(e), x); } }
    else html += waitStripHtml(x, i);
  }
  if (to < n) html += `<div class="qv-pad" style="height:${(n - to) * qRowH}px"></div>`;
  const keep = el.scrollTop;
  el.innerHTML = html;
  if (el.scrollTop !== keep) el.scrollTop = keep;
  if (queueIsVirtual()) {
    // the row height changes with the theme, text size and compact mode: measure again when it differs
    const r = el.querySelectorAll('.row.q');
    const h = r.length > 1 ? r[1].offsetTop - r[0].offsetTop : 0;
    if (h > 0 && Math.abs(h - qRowH) > 0.5) { qRowH = h; requestAnimationFrame(renderQueueRows); }
  }
  updateSelBar();
  syncEqTimer();
}
let qScrollFrame = 0;
qList.addEventListener('scroll', () => {
  if (!queueIsVirtual() || qScrollFrame) return;
  qScrollFrame = requestAnimationFrame(() => { qScrollFrame = 0; renderQueueRows(); });
}, { passive: true });
// play / pause only changes the playing row's icon: no need to draw the list again
function updateCurrentRowIcon() {
  for (const num of qList.querySelectorAll('.row.q.cur .num, .row.q.fon .num')) num.innerHTML = ST.playing ? EQ_HTML : icon('pause');   // (a folder whose song plays, too)
}
qList.addEventListener('click', (e) => {
  const row = e.target.closest('.q'); if (!row) return;
  const i = +row.dataset.i, t = Q[i]; if (!t) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'remove') return qSel.size > 1 && qSel.has(t.id) ? removeEntries(qSelected()) : removeFromQueue(i);
  if (act === 'ytsave') return saveYouTube(qSel.size > 1 && qSel.has(t.id) ? qSelected() : [t]);
  if (act === 'cue') return prelisten(t);
  if (act === 'fopts') return openFolderOptions(t);
  if (act === 'fopen') { if (!foOpen.delete(t.id)) foOpen.add(t.id); renderQueueRows(); return; }
  if (act === 'atx') return void setPlayAt([t], '', 'The set time is cancelled — it plays in its turn');
  // update the selection without redrawing the list (a redraw would swallow double-clicks)
  selectQueueRow(i, e);
});
qList.addEventListener('click', (e) => { if (e.target === e.currentTarget && qSel.size) { qSel.clear(); qFocus = null; markQueueSel(); } });
// double-click in the queue: play that song where it is (the order of the queue does not change)
function playFromQueue(i) {
  const t = Q[i]; if (!t) return;
  qFocus = t.id; qSel.clear(); qSel.add(t.id);
  ST.currentId = t.id; ST.index = i; renderQueueRows();   // shown at once
  q('playAt', { id: t.id }, true);
}
qList.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.q'); if (!row || e.target.closest('[data-act]')) return;
  playFromQueue(+row.dataset.i);
});
$('#undoQueueBtn').onclick = undoQueueRemoval;
$('#clearBtn').onclick = clearQueue;

// ---- drag & drop: reorder the queue, drag songs from the song list into it ----
let drag = null; // {type:'queue', items} | {type:'results', tracks}
$('#resultsList').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.res'); if (!row) return;
  const t = results[+row.dataset.i]; if (!t) return;
  if (!rSel.has(t.path)) { rSel.clear(); rSel.add(t.path); rAnchor = +row.dataset.i; markResSel(); }
  drag = { type: 'results', tracks: rSel.size > 1 ? selectedResults() : [t] };
  e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', 'track');
});
qList.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.q'); if (!row) return;
  const t = Q[+row.dataset.i]; if (!t) return;
  if (!qSel.has(t.id)) { qSel.clear(); qSel.add(t.id); qFocus = t.id; markQueueSel(); }
  drag = { type: 'queue', items: qSelected() };
  qList.querySelectorAll('.q.sel').forEach(r => r.classList.add('dragging'));
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'queue');
});
function clearDropMarks() { qList.querySelectorAll('.drop-before,.drop-after,.dragging').forEach(r => r.classList.remove('drop-before', 'drop-after', 'dragging')); }
function dropIndex(e) {
  const row = e.target.closest?.('.q');
  if (!row) return Q.length;
  const r = row.getBoundingClientRect();
  return +row.dataset.i + (e.clientY > r.top + r.height / 2 ? 1 : 0);
}
function markDrop(e) {
  qList.querySelectorAll('.drop-before,.drop-after').forEach(r => r.classList.remove('drop-before', 'drop-after'));
  const row = e.target.closest?.('.q');
  if (row) { const r = row.getBoundingClientRect(); row.classList.add(e.clientY > r.top + r.height / 2 ? 'drop-after' : 'drop-before'); }
}
qList.addEventListener('dragover', (e) => {
  if (!drag) return;
  e.preventDefault();
  markDrop(e);
});
qList.addEventListener('drop', (e) => {
  if (!drag) return;
  e.preventDefault(); e.stopPropagation();
  const to = dropIndex(e), d = drag;
  if (d.type === 'results') addToQueue(d.tracks, to);
  else if (d.type === 'folder') dropFolder(e, d, to);
  else moveEntries(d.items, to);
  clearDropMarks(); drag = null;
});
document.addEventListener('dragend', () => { clearDropMarks(); drag = null; });
// touch screens: move songs in the queue by dragging their grip (⋮⋮)
qList.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' || !e.isPrimary) return;
  const grip = e.target.closest('.grip'); if (!grip) return;
  const row = grip.closest('.q'); const t = Q[+row.dataset.i]; if (!t) return;
  e.preventDefault();
  if (!qSel.has(t.id)) { qSel.clear(); qSel.add(t.id); qFocus = t.id; markQueueSel(); }
  const items = qSelected();
  qList.querySelectorAll('.q.sel').forEach(r => r.classList.add('dragging'));
  try { grip.setPointerCapture(e.pointerId); } catch {}
  let last = null, scrollTimer = null;
  const at = (ev) => ({ target: document.elementFromPoint(ev.clientX, ev.clientY) || qList, clientY: ev.clientY });
  const edgeScroll = () => {
    if (!last) return;
    const r = qList.getBoundingClientRect(), y = last.clientY;
    const d = y < r.top + 36 ? -12 : y > r.bottom - 36 ? 12 : 0;
    if (d) { qList.scrollTop += d; markDrop(at(last)); }
  };
  const move = (ev) => { last = ev; markDrop(at(ev)); };
  scrollTimer = setInterval(edgeScroll, 40);
  const up = (ev) => {
    clearInterval(scrollTimer);
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
    const p = at(ev);
    const inList = qList.contains(p.target);
    clearDropMarks();
    if (ev.type === 'pointerup' && inList && last) moveEntries(items, dropIndex(p));
    else renderQueueRows();
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
});

// ================= A FOLDER IN THE QUEUE =================
// One entry stands for a folder: when its turn comes the Pi picks some of its songs (a number, a length of time, or all;
// at random or by name; songs already played wait for the rest) and puts them in the queue right under it; they play, then
// the queue goes on. Those songs (item.ffg = their group, item.ffEntry = the folder entry's id) leave the queue when the music
// moves on, and are not saved. Options: right-click › Folder options…; the defaults: Settings › Folders in the queue.
const isFolderEntry = (t) => !!t && t.kind === 'folder';
const FO_DEFAULTS = { how: 'count', n: 4, min: 10, cut: 'whole', cutMin: 3, order: 'random', rep: 'round', newSongs: 'join', done: 'again', then: 'next', sub: true };
let FDEF = null;                              // Settings › Folders in the queue (what every folder without options of its own follows)
const foOf = (t) => (t && t.foEff ? { ...FO_DEFAULTS, ...t.foEff } : { ...FO_DEFAULTS, ...(FDEF || {}), ...((t && t.fo) || {}) });
function foWords(o) {
  const how = o.how === 'all' ? 'all songs' : o.how === 'time' ? `${o.min} min of songs` : `${o.n} song${o.n === 1 ? '' : 's'}`;
  return `${how} ${o.order === 'name' ? 'by name' : 'at random'}${o.cut === 'cut' ? `, each at most ${o.cutMin} min` : ''}${o.rep === 'fresh' ? ', may repeat' : ''}${!o.sub ? ', no subfolders' : ''}`;
}
const foOpen = new Set();                     // folder entries (ids) whose songs of this turn are shown under them
let qKids = new Map();                        // folder entry id → its songs of this turn (made again with each drawing)
const foAsked = new Map();                    // folder entry id → when its round was asked for (a row asks once, then again after a while)
function folderInfoAsk(e) {
  if (e.finfo || (foAsked.get(e.id) || 0) > Date.now() - 20000) return;
  foAsked.set(e.id, Date.now());
  q('folderInfo', { id: e.id }, true);        // the Pi puts it in the queue and tells every page
}
function folderRowSub(e) {
  const o = foOf(e), f = e.finfo || {};
  const where = f.error ? ` · <span class="yt-err">${esc(f.error)}</span>` : f.done ? ' · every song has played' : f.total ? ` · ${f.played} of ${f.total} played` : '';
  return `${icon('folder')} Folder · ${esc(foWords(o))}${e.fo ? '' : ' (default)'}${where}`;
}
// ---- the options form (Folder options…, and the defaults in Settings) ----
const FO_FIELDS = [
  ['how', 'Each time', [['all', 'all songs'], ['count', 'songs'], ['time', 'minutes']]],
  ['cut', 'Each song', [['whole', 'plays to its end'], ['cut', 'plays at most (min)']]],
  ['order', 'Order', [['random', 'At random'], ['name', 'By name (1, 2, 3…)']]],
  ['rep', 'Songs already played', [['round', 'Not again until every song has played'], ['fresh', 'Any song, chosen afresh each time']]],
  ['newSongs', 'Songs added to the folder later', [['join', 'Join in'], ['first', 'Play first']]],
  ['done', 'When every song has played', [['again', 'Start a new round'], ['skip', 'Pass the folder over']]],
  ['then', 'After the folder’s songs', [['next', 'Go on with the queue'], ['again', 'Play this folder again'], ['stop', 'Stop']]],
];
function foFormMake(box, onChange) {
  box.innerHTML = FO_FIELDS.map(([k, label, opts]) => `<div class="fo-row" data-row="${k}"><span class="fo-lbl">${esc(label)}</span><span class="fo-ctl">`
    + (k === 'how' ? '<input type="number" class="fo-num" data-n="how" min="1" step="1" title="How many songs, or how many minutes">' : '')
    + `<span class="seg se-seg" data-f="${k}">${opts.map(([v, t]) => `<button type="button" data-v="${v}">${esc(t)}</button>`).join('')}</span>`
    + (k === 'cut' ? '<input type="number" class="fo-num" data-n="cutMin" min="1" max="600" step="1" title="How many minutes each song plays at most">' : '') + '</span></div>').join('')
    + '<label class="set-row check fo-sub"><input type="checkbox" data-f="sub"> With its subfolders</label><div class="set-note fo-note"></div>';
  box._change = onChange;
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]'); if (!b || !box._o) return;
    box._o[b.closest('[data-f]').dataset.f] = b.dataset.v; foFormShow(box); box._change?.();
  });
  const num = box.querySelector('.fo-num[data-n="how"]');
  const take = (n) => { if (box._o.how === 'time') box._o.min = n; else box._o.n = n; };
  num.addEventListener('input', () => { const n = Math.round(+num.value); if (n >= 1 && box._o) { take(Math.min(box._o.how === 'time' ? 600 : 200, n)); foFormShow(box); box._change?.(); } });
  num.addEventListener('change', () => { if (!box._o) return; const n = Math.round(+num.value); if (n >= 1) take(Math.min(box._o.how === 'time' ? 600 : 200, n)); num.value = ''; foFormShow(box); box._change?.(); });
  const cn = box.querySelector('.fo-num[data-n="cutMin"]');
  cn.addEventListener('input', () => { const n = Math.round(+cn.value); if (n >= 1 && box._o) { box._o.cutMin = Math.min(600, n); foFormShow(box); box._change?.(); } });
  cn.addEventListener('change', () => { if (box._o) { cn.value = ''; foFormShow(box); } });
  box.querySelector('[data-f="sub"]').addEventListener('change', (e) => { if (box._o) { box._o.sub = e.target.checked; foFormShow(box); box._change?.(); } });
}
function foFormSet(box, o) { box._o = { ...FO_DEFAULTS, ...o }; foFormShow(box); }
function foFormShow(box) {
  const o = box._o; if (!o) return;
  box.querySelectorAll('[data-f] [data-v]').forEach(b => b.classList.toggle('on', o[b.closest('[data-f]').dataset.f] === b.dataset.v));
  const num = box.querySelector('.fo-num[data-n="how"]');
  num.hidden = o.how === 'all'; num.max = o.how === 'time' ? '600' : '200';
  if (document.activeElement !== num) num.value = String(o.how === 'time' ? o.min : o.n);
  box.querySelector('[data-f="sub"]').checked = o.sub !== false;
  const cn = box.querySelector('.fo-num[data-n="cutMin"]');
  cn.hidden = o.cut !== 'cut';
  if (document.activeElement !== cn) cn.value = String(o.cutMin || 3);
  box.querySelector('[data-row="newSongs"]').hidden = box.querySelector('[data-row="done"]').hidden = o.rep === 'fresh';
  const how = o.how === 'all' ? (o.rep === 'round' ? 'all its songs not played yet in this round play' : 'all its songs play')
    : o.how === 'time' ? (o.cut === 'cut' ? `as many songs as fit in ${o.min} min play (each counts as at most ${o.cutMin} min${o.order === 'name' ? '; by name it stops before a song that would go over' : ''})`
      : `as many whole songs as fit in ${o.min} min play (none is cut off; songs longer than ${o.min} min are left out${o.order === 'name' ? '; by name it stops before a song that would go over, so it is often a little less' : ''})`)
    : `${o.n === 1 ? '1 song plays' : o.n + ' songs play'}`;
  box.querySelector('.fo-note').textContent = `When its turn comes, ${how}, ${o.order === 'name' ? 'in name order (going on from where it stopped last time)' : 'chosen at random'}. `
    + (o.rep === 'round' ? `A song plays again only once every song of the folder has played (remembered, also after a restart)${o.newSongs === 'first' ? '; songs added to the folder play first' : ''}. When every song has played: ${o.done === 'skip' ? 'the folder is passed over until you start its round again' : 'a new round starts'}. ` : 'Any song may come again. ')
    + (o.cut === 'cut' ? `Each song plays at most ${o.cutMin} min, then fades out to the next (a shorter one plays to its end). ` : '')
    + { next: 'Then the queue goes on.', again: 'Then this folder plays again (it never moves on by itself).', stop: 'Then the music stops.' }[o.then];
}
let foEntry = null;
function openFolderOptions(e) {
  if (!isFolderEntry(e)) return;
  foEntry = e;
  $('#foTitle').textContent = `Folder options — ${e.name}`;
  $('#foPath').textContent = e.folder || '';
  $('#foUseDef').checked = !e.fo;
  foFormSet($('#foForm'), foOf(e));
  $('#foForm').classList.toggle('off', !e.fo);
  const f = e.finfo;
  $('#foRoundRow').hidden = !(f && f.total) || foOf(e).rep !== 'round';
  if (f && f.total) $('#foRound').textContent = f.done ? `Every song (${f.total}) has played` : `Round ${f.round || 1}: ${f.played} of ${f.total} played`;
  openModal('#folderModal');
}
$('#foUseDef').addEventListener('change', (e) => {
  $('#foForm').classList.toggle('off', e.target.checked);
  if (e.target.checked && foEntry) foFormSet($('#foForm'), foOf({}));        // (shows the defaults)
});
$('#foCancel').onclick = () => closeModal($('#folderModal'));
$('#foSave').onclick = async () => {
  const e = foEntry; if (!e) return;
  const o = $('#foUseDef').checked ? null : { ...$('#foForm')._o };
  const r = await q('folderOptions', { id: e.id, opts: o });
  if (r.ok === false) return;
  closeModal($('#folderModal')); foAsked.clear(); loadQueue();
};
$('#foNewRound').onclick = () => { if (foEntry) folderNewRound(foEntry).then((ok) => { if (ok) closeModal($('#folderModal')); }); };
async function folderNewRound(e) {
  if (!(await confirmBox({ message: `Start the round of “${e.name}” again?`, detail: 'Every song of the folder can play again — also the ones that played in this round.', ok: 'Start again' }))) return false;
  const r = await q('folderNewRound', { id: e.id });
  foAsked.clear(); loadQueue();
  return r.ok !== false;
}
// Settings › Folders in the queue: the defaults (every folder without options of its own follows them)
foFormMake($('#foForm'));
const sendFolderDefaults = debounce(() => q('folderDefaults', { opts: FDEF }, true).then(() => { foAsked.clear(); loadQueue(); }), 400);
foFormMake($('#foDefForm'), () => { FDEF = { ...$('#foDefForm')._o }; sendFolderDefaults(); });
async function loadFolderDefaults() {
  const r = await q('folderDefaults', {}, true);
  if (r && r.ok && r.defaults && typeof r.defaults === 'object') FDEF = r.defaults;
  foFormSet($('#foDefForm'), foOf({}));
}
// a library folder (or a folder picked on the Pi) as one entry of the queue; at: its place (the end without it)
async function addFolderEntry(folder, at) {
  if (!folder) return;
  const r = await q('folderAdd', { path: folder, as: 'folder', ...(at === undefined ? {} : { at }) }, { okMsg: `Added the folder “${folderName(folder)}” — some of its songs play in turn` });
  if (r.ok !== false) loadQueue();
}
// a folder of the library, dragged to the queue: as a folder (some songs in turn) or all its songs — asked on the drop
$('#folderList').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.folder, .subf'); if (!row) return;
  const f = LIB[+row.dataset.i]; if (!f) return;
  const key = row.dataset.key || '';
  const full = key ? f.root.replace(/\/+$/, '') + '/' + key : f.root;
  const list = key ? f.tracks.filter(t => relKey(t) === key || relKey(t).startsWith(key + '/')) : f.tracks;
  const n = key ? (findNode(f.tree, key)?.count || 0) : (f.tracks.length || f.count);
  drag = { type: 'folder', full, name: key ? key.split('/').pop() : f.name, list, n, root: f.root, key };
  e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', 'folder');
});
function dropFolder(e, d, to) {
  showMenu(e, [
    { label: `“${d.name}”`, icon: 'folder', disabled: true },
    '-',
    { label: 'Add as a folder — plays some songs in turn', icon: 'folderOpen', hl: true, action: () => addFolderEntry(d.full, to) },
    { label: `Add all ${d.n} song${d.n === 1 ? '' : 's'}`, icon: 'plus', disabled: !d.n, action: () => (d.list.length ? addToQueue(d.list, to) : q('addFolder', { root: d.root, key: d.key, how: 'add' }, { okMsg: `Added ${songs(d.n)} to the queue` })) },
  ]);
}

// ================= SONG TIMING: play only part of a song; wait after a song; stop after it =================
// The Pi plays by these rules (queue item: cut = its own part in seconds, -1 the whole song; cutEff = the part that really
// applies — its own, its folder's option or Settings › Playback › Long songs; waitAfter = silence after this song only;
// stopAfter). Here they are chosen, and shown as tags and a strip under the song.
const pfWords = (pf) => (pf.until ? `until ${hmShow(pf.until)}` : `for ${fmtTime(pf.for)}`);
const qLoaded = { at: 0 };                     // performance.now() when the queue came (counting down "left" between two readings)
function pfLeftNow(pf) { return Math.max(0, (pf.left || 0) - ((pf.until || ST.playing) ? (performance.now() - qLoaded.at) / 1000 : 0)); }
function timingTags(t) {
  const wait = t.waitAfter > 0 ? `<span class="qtag" data-tm="wait" title="After ${isFolderEntry(t) ? 'its songs' : 'it'}: ${fmtTime(t.waitAfter)} of silence, then the next ${isFolderEntry(t) ? 'entry' : 'song'} — double-click to change">${icon('hourglass')}${fmtTime(t.waitAfter)}</span>` : '';
  const stop = t.stopAfter ? `<span class="qtag stop" data-tm="${isFolderEntry(t) ? 'wait' : 'cut'}" title="The music stops after ${isFolderEntry(t) ? 'its songs' : 'it'} (the next song waits for Play) — double-click to change">${icon('stop')}stop</span>` : '';
  if (isFolderEntry(t)) {
    const pf = t.pf && (t.pf.for || t.pf.until) ? t.pf : null;
    return (pf ? `<span class="qtag" data-tm="cut" title="Its songs play ${esc(pfWords(pf))} (more are picked if needed), then the queue goes on — double-click to change">${icon(pf.until ? 'clock' : 'scissors')}${esc(pfWords(pf))}${pf.on ? ` · <span data-pfleft="${t.id}">${fmtTime(pfLeftNow(pf))}</span> left` : ''}</span>` : '') + wait + stop;
  }
  const r = t.cutEff;
  return (r ? `<span class="qtag" data-tm="cut" title="Plays only the first ${fmtTime(r.secs)} (${esc(r.why || '')}), then fades out and the next song plays — double-click to change">${icon('scissors')}${fmtTime(r.secs)}</span>` : '') + wait + stop;
}
// the time boxes: minutes and seconds (p: 'tmCut' or 'tmWait') → seconds (at least 5 s for a part, 1 s for a wait)
function msRead(p, least = 1) {
  const m = Math.max(0, Math.floor(+$(`#${p}M`).value || 0)), s = Math.max(0, Math.floor(+$(`#${p}S`).value || 0));
  const t = m * 60 + s;
  return t >= least ? Math.min(36000, t) : 0;
}
function msSet(p, secs) { $(`#${p}M`).value = String(Math.floor(secs / 60)); $(`#${p}S`).value = String(secs % 60).padStart(2, '0'); }
// seconds until the next HH:MM on the Pi's clock (a time that has passed today: tomorrow's)
function secsUntilHm(hm) {
  if (!/^\d\d:\d\d/.test(hm || '')) return 0;
  const [h, m] = hm.split(':').map(Number), c = clockParts(srvNow());
  let d = h * 3600 + m * 60 - (c.h * 3600 + c.mi * 60 + c.s);
  if (d <= 0) d += 86400;
  return d;
}
const hmOf = (ms) => { const c = clockParts(ms); return `${String(c.h).padStart(2, '0')}:${String(c.mi).padStart(2, '0')}`; };
const fadeNowSecs = () => +ST.fadeNow || +ST.fadeLen || 3;
// Two dialogs: "Play only part of it…" (how much plays, then: continue / stop / wait and continue) and
// "Wait after this song…" (only the time). For a folder the first is "Play for a time, or until a time…".
var tmList = [], tmMode = 'cut', tmAfter = 'next', tmPf = 'for';
function openTiming(list, mode) {
  tmList = list.filter(t => t && !t.sched && !t.ffg);
  if (!tmList.length) return;
  tmMode = mode === 'wait' ? 'wait' : 'cut';
  const t = tmList[0], n = tmList.length, d = t.dur || durations.get(t.path), fold = isFolderEntry(t);
  $('#tmTitle').textContent = `${tmMode === 'cut' ? (fold ? 'How long the folder plays' : 'Play only part') : fold ? 'Wait after the folder' : 'Wait after the song'} — ${n === 1 ? t.name || 'song' : n + ' entries'}`;
  $('#tmWhat').textContent = n > 1 ? `The ${n} selected` : fold ? `Folder · usually plays ${foWords(foOf(t))} each time` : d ? `Length ${fmtTime(d)}` : '';
  $('#tmCutH').textContent = fold ? 'Keep playing songs from this folder' : 'How much of it plays';
  $('#tmCutLbl').textContent = fold ? 'Play for' : 'The first';
  $('#tmAfterH').textContent = fold ? 'When the time is up' : 'After it';
  $('#tmOnly').textContent = fold ? 'Only this folder in the queue — kept when the queue is saved as a playlist.' : 'Only this song in the queue — kept when the queue is saved as a playlist.';
  $('#tmPfKind').hidden = !fold;
  tmPf = fold && t.pf && t.pf.until ? 'until' : 'for';
  const r = fold ? null : t.cutEff;
  msSet('tmCut', fold ? (t.pf && t.pf.for) || 600 : t.cut > 0 ? t.cut : r ? r.secs : 180);
  if (fold) $('#tmUntil').value = (t.pf && t.pf.until) || `${String((clockParts(srvNow() + 3600000).h)).padStart(2, '0')}:00`;
  msSet('tmWait', t.waitAfter > 0 ? t.waitAfter : 240);
  tmAfter = t.stopAfter ? 'stop' : t.waitAfter > 0 ? 'wait' : 'next';
  tmShow();
  openModal('#timingModal');
  setTimeout(() => (tmMode === 'cut' ? $('#tmCutM') : $('#tmWaitM')).select(), 40);
}
function tmShow() {
  const cut = tmMode === 'cut';
  $('#tmCutBox').hidden = !cut;
  $('#tmWaitBox').hidden = cut && tmAfter !== 'wait';
  $('#tmWaitH').hidden = cut;
  $('#tmAfter').querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === tmAfter));
  const cs = msRead('tmCut', 5), ws = msRead('tmWait');
  const fl = fadeNowSecs(), F = Math.max(0.5, Math.min(fl, (cs || 180) / 4));
  const fold = tmList.length && isFolderEntry(tmList[0]), until = fold && tmPf === 'until';
  $('#tmPfKind').querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === tmPf));
  $('#tmForLine').hidden = until; $('#tmUntilLine').hidden = !until;
  const FF = Math.max(0.5, Math.min(fl, 4)), usual = fold ? foWords(foOf(tmList[0])) : '';
  if (until) {
    const hm = $('#tmUntil').value, secs = secsUntilHm(hm), ok = secs > 0 && secs <= 12 * 3600;
    $('#tmUntilIn').textContent = ok ? `— ${fmtTime(secs)} from now` : '';
    $('#tmCutNote').textContent = !/^\d\d:\d\d/.test(hm) ? 'Type the time of day.'
      : `Songs from this folder keep playing until ${hmShow(hm)} by the Pi’s clock. When its usual songs (${usual}) have played, more are picked. At ${hmShow(hm)} the song playing fades out (${FF} s). If the folder starts after ${hmShow(hm)}, it plays its usual songs.`;
  } else $('#tmCutNote').textContent = !cs ? 'Type the time — at least 5 seconds.' : fold
    ? `Songs from this folder keep playing for ${fmtTime(cs)} in all. When its usual songs (${usual}) have played, more are picked. Then the song playing fades out (${FF} s).`
    : `It plays the first ${fmtTime(cs)}, then fades out (${F} s). A song shorter than that plays to its end.`;
  $('#tmAfterNote').textContent = { next: 'Then the next song in the queue plays.', stop: 'Then the music stops — the next song is ready: press Play (Space) for it.', wait: ws ? `Then ${fmtTime(ws)} of silence (a strip under the song in the queue counts it down), and the next song plays.` : 'Type how long to wait.' }[tmAfter];
  $('#tmWaitNote').textContent = ws ? `When the song has finished: ${fmtTime(ws)} of silence — a strip under it in the queue counts it down (“Play now” ends the wait) — then the next song plays.` : 'Type how long to wait.';
}
$('#tmPfKind').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; tmPf = b.dataset.v; tmShow(); (tmPf === 'until' ? $('#tmUntil') : $('#tmCutM')).focus(); });
$('#tmUntil').addEventListener('input', tmShow);
$('#tmUntil').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#tmSave').click(); });
$('#tmAfter').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { tmAfter = b.dataset.v; tmShow(); if (tmAfter === 'wait') $('#tmWaitM').select(); } });
for (const id of ['tmCutM', 'tmCutS', 'tmWaitM', 'tmWaitS']) {
  const el = $('#' + id);
  el.addEventListener('input', tmShow);
  el.addEventListener('focus', () => el.select());
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#tmSave').click(); });
  // seconds over 59 carry into the minutes
  if (id.endsWith('S')) el.addEventListener('change', () => { const p = id.slice(0, -1), t = (+$(`#${p}M`).value || 0) * 60 + (+el.value || 0); msSet(p, Math.max(0, Math.round(t))); tmShow(); });
}
$('#tmCancel').onclick = () => closeModal($('#timingModal'));
$('#tmSave').onclick = async () => {
  const cs = msRead('tmCut', 5), ws = msRead('tmWait');
  const cut = tmMode === 'cut', wait = cut ? tmAfter === 'wait' : true;
  const fold = isFolderEntry(tmList[0]), until = cut && fold && tmPf === 'until', hm = $('#tmUntil').value;
  if (until && !/^\d\d:\d\d/.test(hm)) { toast('Type the time of day'); $('#tmUntil').focus(); return; }
  if (cut && !until && !cs) { toast('Type how much of it plays — at least 5 seconds'); $('#tmCutM').focus(); return; }
  if (wait && !ws) { toast('Type how long to wait'); $('#tmWaitM').focus(); return; }
  const ids = tmList.map(t => t.id), who = tmList.length === 1 ? `“${tmList[0].name}”` : `${tmList.length} songs`;
  const stop = cut && tmAfter === 'stop';
  let r;
  if (cut && fold) r = await q('playFor', until ? { ids, until: hm.slice(0, 5) } : { ids, forSecs: cs });
  if (r && r.ok === false) return;
  const p = { ids, wait: wait ? ws : 0, stop };
  if (cut && !fold) p.cut = cs;
  r = await q('timing', p, { okMsg: `${who}: ${cut ? `plays ${fold ? (until ? `until ${hmShow(hm.slice(0, 5))}` : `for ${fmtTime(cs)}`) : fmtTime(cs)}, then ` : 'after it, '}${wait ? `${fmtTime(ws)} of silence, then the next song` : stop ? 'the music stops' : 'the next song'}` });
  if (r.ok === false) return;
  closeModal($('#timingModal')); loadQueue();
};
// set the timing of some entries at once and read the queue again
async function setTiming(list, fields, msg) {
  const r = await q('timing', { ids: list.map(t => t.id), ...fields }, msg ? { okMsg: msg } : {});
  if (r.ok !== false) loadQueue();
  return r;
}
// the right-click items (one song or folder, or the selected ones)
function timingMenu(list) {
  const folders = list.filter(t => isFolderEntry(t));
  if (folders.length && folders.length === list.length) {
    const t = folders[0], one = folders.length === 1, pf = one && t.pf && (t.pf.for || t.pf.until) ? t.pf : null;
    return [
      { label: pf ? `Plays ${pfWords(pf)} — change…` : 'Play for a time, or until a time…', icon: 'scissors', action: () => openTiming(folders, 'cut') },
      pf && { label: `Play its usual songs (${foWords(foOf(t))})`, icon: 'folderOpen', action: async () => { const r = await q('playFor', { ids: [t.id], clear: true }, { okMsg: `“${t.name}”: ${foWords(foOf(t))} again` }); if (r.ok !== false) loadQueue(); } },
      { label: one && t.waitAfter > 0 ? `Waits ${fmtTime(t.waitAfter)} after it — change…` : 'Wait after it…', icon: 'hourglass', action: () => openTiming(folders, 'wait') },
      one && t.waitAfter > 0 && { label: 'No wait after it', icon: 'next', action: () => setTiming([t], { wait: 0 }, `After “${t.name}” the next plays at once`) },
      one && t.stopAfter && { label: 'Don’t stop after it', icon: 'next', action: () => setTiming([t], { stop: false }, `After “${t.name}” the queue goes on`) },
    ];
  }
  const songs = list.filter(t => !isFolderEntry(t) && !t.sched && !t.ffg);
  if (!songs.length) return [];
  const t = songs[0], one = songs.length === 1, r = one ? t.cutEff : null;
  return [
    !songs.every(x => x.live) && { label: one && t.cut > 0 ? `Plays only ${fmtTime(t.cut)} — change…` : one && r ? `Plays only ${fmtTime(r.secs)} (as set) — change…` : 'Play only part of it…', icon: 'scissors', action: () => openTiming(songs, 'cut') },
    one && r && { label: 'Play the whole song', icon: 'playSmall', action: () => setTiming([t], { cut: -1 }, `“${t.name}” plays to its end`) },
    { label: one && t.waitAfter > 0 ? `Waits ${fmtTime(t.waitAfter)} after it — change…` : 'Wait after this song…', icon: 'hourglass', action: () => openTiming(songs, 'wait') },
    one && t.waitAfter > 0 && { label: 'No wait after it', icon: 'next', action: () => setTiming([t], { wait: 0 }, `After “${t.name}” the next song plays at once`) },
    !one && songs.some(x => x.stopAfter || x.waitAfter > 0 || x.cut) && { label: 'Clear their timing', icon: 'x', action: () => setTiming(songs, { cut: 0, wait: 0, stop: false }, `Timing cleared on ${songs.length} songs`) },
    { label: one && t.stopAfter ? 'Don’t stop after it' : 'Stop after this song', icon: one && t.stopAfter ? 'next' : 'stop', action: () => setTiming(songs, { stop: !(one && t.stopAfter) }, one && t.stopAfter ? `After “${t.name}” the next song plays` : `The music stops after ${one ? `“${t.name}”` : `these ${songs.length} songs`}`) },
  ];
}

// ================= PLAY AT A SPECIFIC TIME =================
// t.at = { hm, ms }: the time this queue entry — a song or a folder — plays. Until then the queue passes it over (the Pi
// keeps it right after the song playing, in time order). At its time the playing song fades out and it plays — also when
// nothing plays then; then the queue goes on after it. A schedule playing at that time goes first. In the queue: its
// time in yellow, × cancels it.
function atTag(t) {
  if (!t.at || !t.at.ms) return '';
  return `<span class="qat" data-tm="at" title="Plays at ${esc(atLabel(t.at.ms))} — until then the queue passes it over (double-click to change)">${icon('clock')}${esc(atLabel(t.at.ms))}<button class="qat-x" data-act="atx" title="Cancel: play it in its turn again">${icon('x')}</button></span>`;
}
var atList = [];
function openPlayAt(list) {
  atList = list.filter(t => t && !t.sched && !t.ffg);
  if (!atList.length) return;
  const t = atList[0];
  $('#atTitle').textContent = `Play at a specific time — ${atList.length === 1 ? t.name || 'song' : atList.length + ' entries'}`;
  $('#atTime').value = t.at && t.at.hm ? t.at.hm : hmOf(srvNow() + 10 * 60000);
  $('#atRemove').hidden = !atList.some(x => x.at);
  atShow();
  openModal('#atModal');
  setTimeout(() => $('#atTime').focus(), 40);
}
function atShow() {
  const hm = $('#atTime').value, secs = secsUntilHm(hm);
  if (!secs) { $('#atNote').textContent = 'Choose the time.'; return; }
  const at = srvNow() + secs * 1000, c = clockFmt(at);
  $('#atNote').textContent = `${dayWord(at) === 'today' ? 'Today' : 'Tomorrow'} at ${c} (the Pi’s clock) — in ${fmtTime(secs)}. Until then the queue passes it over (it moves down, staying right after the song playing). At ${c} the playing song fades out and it plays — also if nothing is playing then — and the queue goes on after it.`;
}
$('#atTime').addEventListener('input', atShow);
$('#atTime').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#atSave').click(); });
$('#atQuick').addEventListener('click', (e) => { const b = e.target.closest('[data-in]'); if (!b) return; $('#atTime').value = hmOf(srvNow() + +b.dataset.in * 60000); atShow(); });
$('#atCancel').onclick = () => closeModal($('#atModal'));
async function setPlayAt(list, time, msg) {
  const r = await q('playAt', { ids: list.map(t => t.id), time }, msg ? { okMsg: msg } : {});
  if (r.ok !== false) { loadQueue(); tlSoon(); }
  return r;
}
$('#atRemove').onclick = async () => { const r = await setPlayAt(atList, '', 'The set time is cancelled — it plays in its turn'); if (r.ok !== false) closeModal($('#atModal')); };
$('#atSave').onclick = async () => {
  const hm = $('#atTime').value; if (!/^\d\d:\d\d/.test(hm)) { toast('Choose the time'); return; }
  const at = srvNow() + secsUntilHm(hm) * 1000;
  const r = await setPlayAt(atList, hm.slice(0, 5), `${atList.length === 1 ? `“${atList[0].name}”` : `${atList.length} entries`} play${atList.length === 1 ? 's' : ''} at ${atLabel(at)}`);
  if (r.ok !== false) closeModal($('#atModal'));
};
function atMenu(list) {
  const items = list.filter(t => !t.sched && !t.ffg);
  if (!items.length) return [];
  const t = items[0], one = items.length === 1;
  return [
    { label: one && t.at ? `${isFolderEntry(t) ? 'Starts' : 'Plays'} at ${atLabel(t.at.ms)} — change…` : isFolderEntry(t) ? 'Start at a specific time…' : 'Play at a specific time…', icon: 'clock', action: () => openPlayAt(items) },
    items.some(x => x.at) && { label: 'Cancel the set time', icon: 'x', action: () => setPlayAt(items, '', 'The set time is cancelled — it plays in its turn') },
  ];
}
// double-click a tag in the queue: change it (instead of playing the song)
qList.addEventListener('dblclick', (e) => {
  const g = e.target.closest('[data-tm]'); if (!g) return;
  const row = g.closest('.q'), t = row && Q[+row.dataset.i]; if (!t) return;
  e.stopPropagation(); e.preventDefault();
  if (g.dataset.tm === 'at') openPlayAt([t]); else openTiming([t], g.dataset.tm);
}, true);

// ---- the strip under a song that waits after it ----
// before the wait: while its song plays, how long until the wait starts; for a later song, its clock times; while it waits:
// the time left, the bar and "Play now"
function curLeft() {
  const c = nowEntry(); if (!c || ST.live) return 0;
  const d = ST.duration || 0, part = c.cutEff && c.cutEff.secs > 0 && (!d || c.cutEff.secs < d) ? c.cutEff.secs : 0;
  return Math.max(0, (part || d) - livePos());
}
function waitWhen(t) {
  const c = nowEntry();
  if (c && c.id === t.id && ST.title) return ` · starts in <b class="qw-in">${fmtTime(curLeft())}</b>${ST.playing ? '' : ' (paused)'}`;
  return t.waitFrom && t.waitTo ? ` · <b>${esc(clockFmt(t.waitFrom))}</b> – <b>${esc(clockFmt(t.waitTo))}</b>` : '';
}
function waitStripHtml(t, i, lastSong) {
  const w = ST.wait, on = !!(t && w && (w.forId === t.id || (lastSong && w.forId === lastSong.id)) && w.until > srvNow() - 600);
  if (!on && !(t && t.waitAfter > 0)) return '';
  const secs = on ? w.secs : t.waitAfter, left = on ? Math.max(0, Math.ceil((w.until - srvNow()) / 1000)) : secs;
  const pct = on && w.secs ? clamp(100 - left / w.secs * 100, 0, 100) : 0;
  return `<div class="qwait${on ? ' on' : ''}" title="${on ? 'Silence after the song — the next song starts when the time is up' : `After “${esc(t.name)}”: ${fmtTime(secs)} of silence, then the next song (right-click the song › Wait after this song… to change it)`}">
    <span class="qw-ic">${icon('hourglass')}</span>
    <span class="qw-t">${on ? `Waiting — ${w.next ? `“${esc(w.next)}”` : 'the next song'} plays in <b class="qw-left">${fmtTime(left)}</b>` : `Wait <b>${fmtTime(secs)}</b>, then the next song${waitWhen(t)}`}</span>
    <span class="qw-bar"><i style="width:${pct.toFixed(1)}%"></i></span>
    ${on ? '<button class="qw-btn" data-wact="now" title="End the wait: play the next song now">Play now</button>' : i >= 0 ? `<button class="qw-btn" data-wact="edit" data-i="${i}" title="Change the wait">Change</button>` : ''}
  </div>`;
}
qList.addEventListener('click', (e) => {
  const b = e.target.closest('.qwait [data-wact]'); if (!b) return;
  e.stopPropagation();
  if (b.dataset.wact === 'now') q('waitNow', {}, true);
  else if (Q[+b.dataset.i]) openTiming([Q[+b.dataset.i]], 'wait');
}, true);
// the countdowns in the queue (the wait, the time until a wait starts, a folder's "left")
setInterval(() => {
  if (document.hidden) return;
  const on = qList.querySelector('.qwait.on'), w = ST.wait;
  if (on && w) {
    const left = Math.max(0, Math.ceil((w.until - srvNow()) / 1000));
    const lt = on.querySelector('.qw-left'); if (lt) lt.textContent = fmtTime(left);
    const bar = on.querySelector('.qw-bar i'); if (bar && w.secs) bar.style.width = clamp(100 - left / w.secs * 100, 0, 100).toFixed(1) + '%';
  }
  const inn = qList.querySelector('.qwait .qw-in'); if (inn) inn.textContent = fmtTime(curLeft());
  qList.querySelectorAll('[data-pfleft]').forEach(el => { const t = Q.find(x => x.id === +el.dataset.pfleft); if (t && t.pf) el.textContent = fmtTime(pfLeftNow(t.pf)); });
}, 500);

// ---- queue header: number of songs, total length and — while playing — how long until the queue ends ----
function updateQueueTitle() {
  const name = S.theme === 'studio' ? 'Cue list' : 'Queue';
  const el = $('#queueTitle');
  if (!Q.length) { el.textContent = name; el.title = ''; return; }
  const dur = (t) => t.dur || durations.get(t.path) || 0;
  const total = Q.reduce((n, t) => n + dur(t), 0);
  const nFold = Q.reduce((n, t) => n + (isFolderEntry(t) ? 1 : 0), 0), nSongs = Q.length - nFold;
  let txt = `${name} · ${nSongs} song${nSongs === 1 ? '' : 's'}${nFold ? ` + ${nFold} folder${nFold === 1 ? '' : 's'}` : ''}${total ? ' · ' + fmtTime(total) : ''}`;
  let tip = '';
  const cur = curIndex();
  if (cur >= 0 && !ST.shuffle && ST.duration > 0) {
    let left = Math.max(0, ST.duration - livePos());
    for (let i = cur + 1; i < Q.length; i++) left += dur(Q[i]);
    txt += ` · ${fmtTime(left)} left`;
    tip = `About ${fmtTime(left)} until the end of the queue`;
  }
  el.textContent = txt; el.title = tip;
}

// ================= PLAYBACK (shown from the Pi's state) =================
// Between two state updates the position moves on here by itself while playing (position + time × speed).
const livePos = () => {
  const d = ST.duration || 0, p = (ST.position || 0) + (ST.playing ? ((performance.now() - stAt) / 1000) * (ST.speed || 1) : 0);
  return d > 0 ? Math.min(p, d) : p;
};
const liveCuePos = () => {
  const c = ST.cue; if (!c) return 0;
  const p = (c.position || 0) + (c.playing ? ((performance.now() - stAt) / 1000) * (c.speed || 1) : 0);
  return c.duration ? Math.min(p, c.duration) : p;
};
const nowEntry = () => Q[curIndex()] || null;
function nowTrack() {      // the playing song as a track (from the queue when it is there)
  if (!ST.title && !ST.path) return null;
  const e = nowEntry();
  if (e && (!ST.path || e.path === ST.path)) return e;
  const yt = !!ytIdOf(ST.path) || /^YouTube/.test(ST.folder || '');
  return { path: ST.path || '', name: ST.title || '', sub: ST.folder || '', ext: ST.ext || '', yt, video: !yt && !!e?.video };
}
function updatePlayState() {
  updateTopBar();
  setIcon($('#playBtn'), ST.playing ? 'pause' : 'play');
  updateCurrentRowIcon();
  syncEqTimer();
}
// top bar: always "BK Audio Player" (what plays is shown under the controls; here only as the hover text)
function updateTopBar() {
  const t = nowTrack();
  const el = $('#tbNow'), brand = $('#tbBrand');
  // the player's own name beside it (always): several players on one network are told apart
  const nm = $('#tbName');
  if (nm) { nm.textContent = ST.name || ''; nm.hidden = !ST.name; }
  el.textContent = 'BK Audio Player';
  if (ST.phone) { el.title = `Bluetooth: ${ST.phone.name} — a phone plays through the Pi, the player is paused`; brand.className = 'brand'; return; }
  if (!t) { el.title = ST.name ? `BK Audio Player — ${ST.name}` : ''; brand.className = 'brand idle'; return; }
  el.title = t.yt ? (t.name || 'YouTube video') + ' (YouTube)' : (t.path || t.name || '');
  brand.className = 'brand' + (ST.playing ? '' : ' paused');
}
let npKey = '';
function showNowPlaying() {
  const t = nowTrack();
  btShowNow();
  // a phone plays through the Pi (Bluetooth): it is what plays now
  if (ST.phone) {
    const key = `phone|${ST.phone.name}|${S.theme}`;
    if (key !== npKey) {
      npKey = key;
      $('#npTitle').innerHTML = `<span class="mmark">${svg('bluetooth')}</span>${esc(ST.phone.name)}`;
      $('#npSub').textContent = `Playing from a phone over Bluetooth — the player is paused${t ? ` (“${t.name || 'YouTube video'}”)` : ''}`;
      $('#npFmt').textContent = 'BT';
      $('#art').classList.add('bt-art'); $('#art').style.background = '';
    }
    document.title = ST.name ? `${ST.name} — BK Audio Player` : 'BK Audio Player';
    updateFavBtn(); updateTopBar();
    return;
  }
  $('#art').classList.remove('bt-art');
  const key = t ? `${t.path}|${t.name}|${t.sub}|${t.ext}|${t.yt}|${t.video}|${S.theme}` : '|' + S.theme;
  if (key !== npKey) {
    npKey = key;
    $('#npTitle').innerHTML = t ? mediaMark(t) + esc(t.name || 'YouTube video') : 'Nothing playing';
    $('#npSub').textContent = t ? (t.sub || '') : 'Add songs from the left to start';
    $('#npFmt').textContent = t ? t.ext : '';
    const art = $('#art');
    if (t && S.theme !== 'studio') {
      const h = hashHue(t.name || t.path);
      art.style.background = `linear-gradient(135deg, hsl(${h} 75% 62%), hsl(${(h + 60) % 360} 80% 60%))`;
    } else art.style.background = '';
  }
  document.title = ST.name ? `${ST.name} — BK Audio Player` : 'BK Audio Player';
  updateFavBtn();
  updateTopBar();
}
function updateFavBtn() {
  const t = nowTrack(), b = $('#favBtn');
  const on = !!t && (collLoaded ? favSet.has(t.path) : !!ST.fav);
  b.disabled = !t || !t.path;
  b.classList.toggle('on', on);
  setIcon(b, on ? 'heartFill' : 'heart');
}
$('#favBtn').onclick = () => { const t = nowTrack(); if (t) toggleFav(t); };

// ---- playing bars: a few steps a second, only while playing and while the page can be seen ----
const EQ_STEPS = [[.5, .9, .65], [.85, .45, 1], [.6, 1, .4], [1, .6, .8], [.4, .8, .55], [.9, .5, .95]];
let eqTimer = null, eqStep = 0;
function eqTick() {
  const f = EQ_STEPS[eqStep++ % EQ_STEPS.length];
  qList.querySelectorAll('.row.q.cur .eq i, .row.q.fon .eq i').forEach((b, k) => { b.style.transform = `scaleY(${f[k % 3]})`; });
}
function syncEqTimer() {
  const run = !!ST.playing && !document.hidden;
  if (run && !eqTimer) eqTimer = setInterval(eqTick, 250);
  else if (!run && eqTimer) { clearInterval(eqTimer); eqTimer = null; }
}
document.addEventListener('visibilitychange', syncEqTimer);
function scrollCurrentIntoView() {
  const cur = curIndex();
  if (queueIsVirtual() && qRowH && cur >= 0) {
    const y = cur * qRowH, top = qList.scrollTop, view = qList.clientHeight;
    if (y < top || y + qRowH > top + view) { qList.scrollTop = Math.max(0, y - view / 2 + qRowH / 2); renderQueueRows(); }
    return;
  }
  const row = qList.querySelector('.row.cur');
  if (row) row.scrollIntoView({ block: 'nearest' });
}
function togglePlay() {
  if (!ST.title && !ST.path) {                     // nothing loaded: the selected queue song, else the first
    const i = qFocus != null ? qIdx(qFocus) : -1;
    if (Q.length) { playFromQueue(i >= 0 ? i : 0); return; }
    if (results.length) { playNow(results[0]); return; }
  }
  ST.playing = !ST.playing; stAt = performance.now(); updatePlayState();   // shown at once
  cmd('playpause');
}

// ---- time display modes (click the right-hand time to switch) ----
//  left  → left "1:37"         right "−3:12"   (default)
//  both  → left "1:37 / 4:49"  right "−3:12"
//  total → left "1:37"         right "4:49"
const TIME_MODES = ['left', 'both', 'total'];
const timeMode = () => (TIME_MODES.includes(ST.timeMode) ? ST.timeMode : 'left');
function leftTime(d, c) { return fmtTime(c) + (timeMode() === 'both' && d > 0 ? ' / ' + fmtTime(d) : ''); }
function rightTime(d, c) {
  if (!(d > 0)) return '0:00';
  return timeMode() === 'total' ? fmtTime(d) : '−' + fmtTime(Math.max(0, d - c));
}
const seek = $('#seek');
let seeking = false;
function updateTime() {
  const d = ST.duration || 0, c = livePos();
  seek.disabled = !!ST.live;                       // a live stream: no length, no seeking
  if (!seeking) {
    $('#curTime').textContent = ST.live ? fmtTime(c) : leftTime(d, c); $('#durTime').textContent = ST.live ? 'LIVE' : rightTime(d, c);
    const p = ST.live ? 1000 : d ? c / d * 1000 : 0; seek.value = p; seek.style.setProperty('--p', p / 10 + '%');
  }
}
seek.addEventListener('input', () => {
  seeking = true;
  seek.style.setProperty('--p', seek.value / 10 + '%');
  if (ST.duration) {
    const c = seek.value / 1000 * ST.duration;
    $('#curTime').textContent = leftTime(ST.duration, c);
    $('#durTime').textContent = rightTime(ST.duration, c);
  }
});
seek.addEventListener('change', () => {
  if (ST.duration) {
    const s = seek.value / 1000 * ST.duration;
    ST.position = s; stAt = performance.now();    // stays there until the Pi says where it is
    cmd('seek', Math.round(s * 10) / 10);
  }
  seeking = false;
});
function setTimeMode(m) {
  ST.timeMode = TIME_MODES.includes(m) ? m : 'left';
  $('#timeMode').value = ST.timeMode;
  updateTime();
  setOpt('timeMode', ST.timeMode, { okMsg: { both: 'Showing played / full length and time left', left: 'Showing played and time left', total: 'Showing played and full length' }[ST.timeMode] });
}
$('#durTime').addEventListener('click', () => setTimeMode(TIME_MODES[(TIME_MODES.indexOf(timeMode()) + 1) % TIME_MODES.length]));
$('#timeMode').addEventListener('change', (e) => setTimeMode(e.target.value));

// ---- loop / shuffle / stop after each / clear at end / remove played: the Pi says "Loop all: on" etc. ----
function showModes() {
  $('#shuffleBtn').classList.toggle('on', !!ST.shuffle);
  $('#loopAllBtn').classList.toggle('on', ST.loop === 'all');
  $('#loopOneBtn').classList.toggle('on', ST.loop === 'one');
  $('#stopEachBtn').classList.toggle('on', !!ST.stopEach);
  $('#clearEndBtn').classList.toggle('on', !!ST.clearEnd);
  $('#removePlayedBtn').classList.toggle('on', !!ST.removePlayed);
  $('#stopEachSet').checked = !!ST.stopEach;
  $('#clearEndChk').checked = !!ST.clearEnd;
  $('#removePlayedChk').checked = !!ST.removePlayed;
  if (ST.leveling !== undefined) $('#levelingSet').checked = !!ST.leveling;
  if (ST.resumeLong !== undefined) $('#resumeLong').checked = !!ST.resumeLong;
  setSelect($('#transitionSel'), ST.transition);
  setSelect($('#fadeLen'), ST.fadeLen);
  setSelect($('#timeMode'), timeMode());
}
// a toggle: shown at once, the Pi confirms (and tells every page)
function setMode(what, value, okMsg) { ST[what] = value; showModes(); updateQueueTitle(); renderQueueRows(); setOpt(what, value, { okMsg }); }
const setLoop = (m) => setMode('loop', m, m === 'off' ? 'Loop: off' : `Loop ${m}: on`);
function cycleLoop() { setLoop({ off: 'all', all: 'one', one: 'off' }[ST.loop] || 'all'); }
const toggleShuffle = () => setMode('shuffle', !ST.shuffle, !ST.shuffle ? 'Shuffle: on' : 'Shuffle: off');
const setStopEach = (on) => setMode('stopEach', !!on, on ? 'Stop after each song: on' : 'Stop after each song: off');
const setClearEnd = (on) => setMode('clearEnd', !!on, on ? 'Clear at end: on — the queue list is cleared after the last song' : 'Clear at end: off — the queue list stays');
const setRemovePlayed = (on) => setMode('removePlayed', !!on, on ? 'Remove played: on — each song leaves the queue after it has played (or when Next skips it)' : 'Remove played: off — songs stay in the queue');
$('#loopAllBtn').onclick = () => setLoop(ST.loop === 'all' ? 'off' : 'all');
$('#loopOneBtn').onclick = () => setLoop(ST.loop === 'one' ? 'off' : 'one');
$('#shuffleBtn').onclick = toggleShuffle;
$('#stopEachBtn').onclick = () => setStopEach(!ST.stopEach);
$('#stopEachSet').addEventListener('change', (e) => setStopEach(e.target.checked));
$('#clearEndBtn').onclick = () => setClearEnd(!ST.clearEnd);
$('#clearEndChk').addEventListener('change', (e) => setClearEnd(e.target.checked));
$('#removePlayedBtn').onclick = () => setRemovePlayed(!ST.removePlayed);
$('#removePlayedChk').addEventListener('change', (e) => setRemovePlayed(e.target.checked));
$('#levelingSet').addEventListener('change', (e) => setMode('leveling', e.target.checked, e.target.checked ? 'Even out loudness: on' : 'Even out loudness: off'));
$('#transitionSel').addEventListener('change', (e) => setMode('transition', e.target.value, 'Between songs: ' + e.target.selectedOptions[0].textContent));
$('#fadeLen').addEventListener('change', (e) => setMode('fadeLen', +e.target.value, `Fade-out length: ${e.target.value} s`));
$('#resumeLong').addEventListener('change', (e) => setMode('resumeLong', e.target.checked, e.target.checked ? 'Long tracks remember where you stopped' : 'Long tracks start from the beginning'));
$('#resumeOnBoot').addEventListener('change', (e) => setOpt('resumeOnBoot', e.target.checked, { okMsg: e.target.checked ? 'After a restart the Pi carries on playing' : 'After a restart the Pi waits for Play' }));
function setSelect(sel, v) {
  if (!sel || v === undefined || v === null) return;
  v = String(v);
  if (sel.value !== v && [...sel.options].some(o => o.value === v)) sel.value = v;
}

// ---- transport buttons ----
$('#playBtn').onclick = togglePlay;
$('#nextBtn').onclick = () => cmd('next');
$('#prevBtn').onclick = () => cmd('prev');
$('#stopBtn').onclick = () => { ST.playing = false; ST.position = 0; stAt = performance.now(); updatePlayState(); updateTime(); cmd('stop'); };
$('#fadeBtn').onclick = () => cmd('fade');
function jump(sec) {
  if (!ST.duration) return;
  ST.position = clamp(livePos() + sec, 0, ST.duration); stAt = performance.now(); updateTime();
  cmd('jump', sec);
}

// ---- volume ----
const vol = $('#volume');
let volBusyUntil = 0;   // while the slider is being moved, the Pi's (older) number doesn't move it back
function showVolume() {
  if (Date.now() < volBusyUntil) return;
  const v = ST.volume ?? 80;
  vol.value = v;
  vol.style.setProperty('--p', (ST.muted ? 0 : v) + '%');
  setIcon($('#muteBtn'), ST.muted || v === 0 ? 'mute' : v < 50 ? 'volLow' : 'vol');
  // scheduled songs play at their schedule's own volume: the slider is theirs meanwhile (amber), yours is back after them
  $('.vol-g').classList.toggle('vol-sched', !!ST.volSched);
  vol.title = ST.volSched ? `Scheduled songs: their own volume (${v}%). Moving it changes these scheduled songs only — yours (${ST.volOwn ?? ''}%) is back after them.` : '';
}
const sendVolume = throttle((v) => q('set', { what: 'volume', value: v }, true), 120);
function setVolume(v) {
  v = clamp(Math.round(v), 0, 100);
  volBusyUntil = Date.now() + 1200;
  ST.volume = v; ST.muted = false;
  vol.value = v; vol.style.setProperty('--p', v + '%');
  setIcon($('#muteBtn'), v === 0 ? 'mute' : v < 50 ? 'volLow' : 'vol');
  sendVolume(v);
}
const changeVolume = (d) => setVolume((ST.volume ?? 80) + d);
vol.addEventListener('input', () => setVolume(+vol.value));
vol.addEventListener('wheel', (e) => { e.preventDefault(); changeVolume(e.deltaY < 0 ? 5 : -5); }, { passive: false });
function toggleMute() { ST.muted = !ST.muted; volBusyUntil = 0; showVolume(); setOpt('muted', ST.muted, true); }
$('#muteBtn').onclick = toggleMute;

// ---- speed & sleep timer ----
function showSpeedSleep() {
  const sp = +ST.speed || 1;
  setSelect($('#speedSel'), sp);
  $('#speedMini').classList.toggle('on', sp !== 1);
  const sl = ST.sleep;
  const sel = $('#sleepSel');
  if (document.activeElement !== sel) {
    if (sl === 'end') sel.value = 'end';
    else if (!sl) sel.value = '0';
    else if (sel.value === '0' || sel.value === 'end') {   // a timer set somewhere else: the nearest choice
      const m = (+sl || 0) / 60, mins = [...sel.options].map(o => +o.value).filter(v => v > 0).sort((a, b) => a - b);
      sel.value = String(mins.find(v => v >= m - 0.01) || mins[mins.length - 1]);
    }
  }
  $('#sleepMini').classList.toggle('on', !!sl);
  updateSleepLeft();
}
function updateSleepLeft() {
  const el = $('#sleepLeft'), sl = ST.sleep;
  if (!sl) { el.textContent = ''; return; }
  if (sl === 'end') { el.textContent = 'after song'; return; }
  const left = (+sl || 0) - (performance.now() - stAt) / 1000;
  el.textContent = fmtTime(Math.max(0, left));
}
$('#speedSel').addEventListener('change', (e) => { ST.speed = +e.target.value; showSpeedSleep(); setOpt('speed', +e.target.value, { okMsg: `Speed: ${e.target.value}×` }); });
$('#sleepSel').addEventListener('change', (e) => {
  const v = e.target.value;
  setOpt('sleep', v, { okMsg: v === '0' ? 'Sleep timer: off' : v === 'end' ? 'Sleep timer: stop after this song' : `Sleep timer: ${v} min` });
});
// "Between songs": N seconds of silence
function updateGap() {
  const note = $('#gapNote'), g = +ST.gap || 0, w = ST.wait;
  if (w && w.until > srvNow()) {       // a wait after a song (set on the song): the strip in the queue has the same count
    note.hidden = false;
    const who = (Q.find(x => x.id === w.forId) || {}).name;
    note.textContent = `Waiting${who ? ` after “${who}”` : ''} — ${w.next ? `“${w.next}”` : 'the next song'} plays in ${fmtTime(Math.max(0, Math.ceil((w.until - srvNow()) / 1000)))}`;
    return;
  }
  if (!g) { note.hidden = true; return; }
  const left = Math.max(1, Math.ceil(g - (performance.now() - stAt) / 1000));
  note.hidden = false; note.textContent = `Next song in ${left} s — press Play to start now`;
}

// ================= SOUND OUTPUT (the Pi's sound cards) =================
const loadDevices = loader(async () => {
  seen.dv = ST.dv;
  const r = await q('devices', {}, true);
  if (!r.ok) return;
  DEV = r;
  showDeviceChoices();
});
function fillDeviceSelect(sel, which) {
  if (!sel || !DEV) return;
  const list = DEV.list || [];
  const id = which === 'out' ? DEV.out : DEV.cue, missing = which === 'out' ? DEV.outMissing : DEV.cueMissing;
  const name = which === 'out' ? DEV.outName : DEV.cueName;
  let html = list.map(o => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('');
  if (missing || !list.some(o => o.id === id)) html += `<option value="${esc(id || '')}">${esc(name || 'Saved sound card')} — not connected</option>`;
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  sel.value = id ?? '';
}
function showDeviceChoices() {
  fillDeviceSelect($('#outputSelect'), 'out'); fillDeviceSelect($('#outputSelect2'), 'out');
  fillDeviceSelect($('#cueSelect'), 'cue'); fillDeviceSelect($('#cueSelect2'), 'cue');
  const same = !!DEV && DEV.cue === DEV.out;
  const box = $('#cueOut');
  box.classList.toggle('same', same);
  box.title = same ? 'Pre-listen plays on the same sound card as the main player — pick your headphones here' : 'Sound card of the Pi the pre-listen plays on';
  // a card plugged in or out while a schedule is being edited: its card list follows too
  if (seItem && !$('#schedModal').hidden && !$('#schedEditView').hidden) fillSchedCards();
}
async function chooseDevice(which, id) {
  const d = (DEV?.list || []).find(x => x.id === id);
  if (!d) { showDeviceChoices(); return; }     // the "not connected" entry: it stays the choice
  if (DEV) { DEV[which] = id; DEV[which === 'out' ? 'outMissing' : 'cueMissing'] = false; showDeviceChoices(); }
  const r = await q('setDevice', { which, id }, { okMsg: (which === 'out' ? 'Sound output: ' : 'Pre-listen output: ') + d.label });
  if (!r.ok) loadDevices();
}
$('#outputSelect').addEventListener('change', (e) => chooseDevice('out', e.target.value));
$('#outputSelect2').addEventListener('change', (e) => chooseDevice('out', e.target.value));
$('#cueSelect').addEventListener('change', (e) => chooseDevice('cue', e.target.value));
$('#cueSelect2').addEventListener('change', (e) => chooseDevice('cue', e.target.value));   // the same choice, right in the pre-listen bar
$('#refreshDevBtn').onclick = async () => { await loadDevices(); toast('Device list refreshed'); };
$('#testOutBtn').onclick = () => q('testSound', { which: 'out' }, { okMsg: 'Playing a short beep on the player’s sound card' });
$('#cueOnChk').addEventListener('change', (e) => setOpt('cueOn', e.target.checked));
$('#testCueBtn').onclick =() => q('testSound', { which: 'cue' }, { okMsg: 'Playing a short beep on the pre-listen sound card' });
// ---- pre-listen card not connected: ask which card to use (pre-listen never moves to another card by itself)
let cueAsked = false;
function askCueCard() {
  const label = DEV?.cueName || ST.cueCard || 'saved sound card';
  $('#cueCardMsg').textContent = `The sound card chosen for pre-listen, “${label}”, is not connected to the Pi. ` +
    'Pre-listen doesn’t move to another sound card by itself (it could be the speakers everybody hears). Choose one:';
  const list = DEV?.list || [], mainId = DEV?.out;
  const pick = $('#cueCardPick');
  pick.innerHTML = list.map(o => `<option value="${esc(o.id)}">${esc(o.label)}${o.id === mainId ? ' — main player' : ''}</option>`).join('');
  const best = list.find(o => o.id !== 'default' && o.id !== mainId) || list[0];
  if (best) pick.value = best.id;
  openModal('#cueCardModal');
}
$('#cueCardUse').onclick = async () => {
  const id = $('#cueCardPick').value;
  closeModal($('#cueCardModal'));
  await chooseDevice('cue', id);
};

// ================= PRE-LISTEN (second sound card of the Pi, e.g. headphones) =================
function prelisten(t) {
  if (!t) return;
  const p = t.id ? { act: 'start', id: t.id } : { act: 'start', path: t.path };
  q('cue', p);
  if (DEV && DEV.cue === DEV.out && !prelisten.warned) { prelisten.warned = true; toast('Pre-listen is using the same speakers — pick your headphones under the pre-listen bar'); }
}
const cueAct = (act, v) => q('cue', v === undefined ? { act } : { act, v });
let cueName = '';
function renderCue() {
  const c = ST.cue, row = $('#cueRow');
  if (!c) { if (!row.hidden) { row.hidden = true; requestAnimationFrame(fitControls); } cueName = ''; return; }
  if (row.hidden) { row.hidden = false; requestAnimationFrame(fitCueTop); }
  if (c.name !== cueName) { cueName = c.name || ''; $('#cueName').textContent = cueName || 'YouTube video'; $('#cueName').title = cueName; }
  $('#cuePlay').classList.toggle('on', !!c.playing);
  $('#cuePause').classList.toggle('on', !c.playing && (c.position || 0) > 0);
  if (Date.now() > cueVolBusyUntil) { $('#cueVol').value = c.volume ?? 80; $('#cueVol').style.setProperty('--p', (c.volume ?? 80) + '%'); }
  setSelect($('#cueSpeed'), +c.speed || 1);
  $('#cueSpeedMini').classList.toggle('on', (+c.speed || 1) !== 1);
  updateCueTime();
}
const cueSeek = $('#cueSeek'); let cueSeeking = false;
function updateCueTime() {
  const c = ST.cue; if (!c) return;
  const d = c.duration || 0, p = liveCuePos();
  $('#cueTime').textContent = fmtTime(p) + ' / ' + (d ? fmtTime(d) : '–:––');
  if (!cueSeeking) { const f = d ? p / d * 1000 : 0; cueSeek.value = f; cueSeek.style.setProperty('--p', f / 10 + '%'); }
}
cueSeek.addEventListener('input', () => { cueSeeking = true; cueSeek.style.setProperty('--p', cueSeek.value / 10 + '%'); });
cueSeek.addEventListener('change', () => {
  const c = ST.cue;
  if (c && c.duration) { const s = cueSeek.value / 1000 * c.duration; c.position = s; cueAct('seek', Math.round(s * 10) / 10); }
  cueSeeking = false;
});
let cueVolBusyUntil = 0;
const sendCueVol = throttle((v) => q('cue', { act: 'volume', v }, true), 150);
$('#cueVol').addEventListener('input', (e) => { cueVolBusyUntil = Date.now() + 1200; e.target.style.setProperty('--p', e.target.value + '%'); sendCueVol(+e.target.value); });
$('#cueSpeed').addEventListener('change', (e) => cueAct('speed', +e.target.value));
$('#cueClose').onclick = () => { ST.cue = null; renderCue(); cueAct('close'); };
$('#cuePlay').onclick = () => cueAct('play');
$('#cuePause').onclick = () => cueAct('pause');
$('#cueStopBtn').onclick = () => cueAct('stop');
$('#cueBack').onclick = () => cueAct('back');
$('#cueFwd').onclick = () => cueAct('fwd');
$('#cueNext').onclick = () => cueAct('next');
$('#cueToMain').onclick = () => cueAct('toMain');
$('#cueAdd').onclick = () => cueAct('add');
// keyboard: P = play / pause, Shift + P = stop (back to the start)
function cueKey(shift) {
  if (!ST.cue) return false;
  cueAct(shift ? 'stop' : ST.cue.playing ? 'pause' : 'play');
  return true;
}

// ================= LIVE CONNECTION TO THE PI =================
let es = null, reconnectTimer = null, connected = false, startedAt = Date.now();
function setConn(ok) {
  connected = ok;
  $('#app').classList.toggle('offline', !ok);
  // a short moment while the page opens is not "lost"
  $('#connBar').hidden = ok || keyIsGone || Date.now() - startedAt < 2500;
}
// a page left, or put in the background, lets go of its live updates (and takes them again when it is shown): a browser
// keeps only 6 connections to one server — pages kept for the Back button and background tabs holding theirs made the
// next page wait for a free one (it looked frozen, mostly on phones)
let livePaused = false;
function pauseLive() { if (livePaused || keyIsGone) return; livePaused = true; clearTimeout(reconnectTimer); const s = es; es = null; try { s && s.close(); } catch {} }
function resumeLive() { if (!livePaused) return; livePaused = false; connect(); }
window.addEventListener('pagehide', pauseLive);
window.addEventListener('pageshow', (e) => { if (e.persisted) resumeLive(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseLive(); else resumeLive(); });
function connect() {
  if (keyIsGone || livePaused) return;
  clearTimeout(reconnectTimer);
  try { es && es.close(); } catch {}
  if (!window.EventSource) { poll(); return; }
  const src = new EventSource('/api/events?k=' + encodeURIComponent(KEY));
  es = src;
  src.addEventListener('state', (e) => {
    let s; try { s = JSON.parse(e.data); } catch { return; }
    if (!connected) { for (const k of Object.keys(seen)) seen[k] = null; }   // back after a break: read every list again
    setConn(true);
    onState(s);
  });
  src.addEventListener('toast', (e) => { try { const t = JSON.parse(e.data); toast(t.msg, !!t.error); } catch {} });
  src.addEventListener('yt', (e) => { try { onYtEvent(JSON.parse(e.data)); } catch {} });
  src.onerror = () => {
    if (es !== src) return;
    setConn(false);
    if (src.readyState === 2) checkAndReconnect();   // closed for good (the Pi restarted, or the key changed)
  };
}
async function checkAndReconnect() {
  clearTimeout(reconnectTimer);
  try {
    const r = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': KEY } });
    if (r.status === 403) { keyGone(); return; }
  } catch {}
  reconnectTimer = setTimeout(connect, 2000);
}
async function poll() {   // a browser without live updates: ask every second
  try {
    const r = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': KEY } });
    if (r.status === 403) { keyGone(); return; }
    const s = await r.json();
    if (!connected) for (const k of Object.keys(seen)) seen[k] = null;
    setConn(true); onState(s);
  } catch { setConn(false); }
  reconnectTimer = setTimeout(poll, 1000);
}
// back from the background (phones stop pages that can't be seen), or the network is back
document.addEventListener('visibilitychange', () => { if (!document.hidden && !keyIsGone && (!es || es.readyState === 2)) connect(); });
window.addEventListener('online', () => { if (!keyIsGone && (!es || es.readyState !== 1)) connect(); });
setInterval(() => { if (!connected) setConn(false); }, 1000);

// everything shown follows the Pi's state; a list is read again when its change counter moved
let lastPlaying = null, lastCurrentId = null, lastQv = null, cueWasMissing = false;
function onState(s) {
  if (!s || typeof s !== 'object') return;
  const prev = ST;
  ST = s; stAt = performance.now();
  if (typeof ST.now === 'number' && ST.now > 1e12) clockOff = ST.now - Date.now();      // (the Pi's clock minus this device's)
  if (ST.qv !== seen.qv) loadQueue();
  // the Pi says whether the last bulk removal can still be undone (any open page shows Undo)
  if (typeof ST.canUndo === 'boolean') { if (ST.canUndo && $('#undoQueueBtn').hidden) showUndo(); else if (!ST.canUndo && !$('#undoQueueBtn').hidden) hideUndo(); }
  else if (undoAt && Date.now() - undoAt > 4000 && lastQv !== null && ST.qv !== lastQv) hideUndo();
  lastQv = ST.qv;
  if (ST.lv !== seen.lv) loadLibrary();
  if (ST.fv !== seen.fv) loadColl();
  if (ST.dv !== seen.dv) loadDevices();
  if (ST.cv !== seen.cv) loadSettings();
  if (ST.pv !== seen.pv) { if (!$('#playlistModal').hidden || !$('#plPickModal').hidden) loadPlaylists(); else seen.pv = ST.pv, PLS = null; }
  if (ST.sv !== seen.sv) { if (!$('#settingsModal').hidden) loadStorage(); else seen.sv = ST.sv; }
  if (ST.schv !== seen.schv) { seen.schv = ST.schv; logOnSched(); if (!$('#schedModal').hidden) loadSchedules(); if (!$('#settingsModal').hidden) loadSchedSettings(); }
  schedShowNow();
  renderSoon();
  renderPd();
  netKeepCheck();
  bkProgress();
  tvState();
  btState();
  clockBar();
  // pre-listen turned on / off (Settings › Sound output; also from another page)
  document.body.classList.toggle('cue-off', ST.cueOn === false);
  if ($('#cueOnChk') && document.activeElement !== $('#cueOnChk')) $('#cueOnChk').checked = ST.cueOn !== false;
  showNowPlaying();
  updatePlayState();
  if (ST.currentId !== lastCurrentId || (prev.index !== ST.index && !ST.currentId)) {
    lastCurrentId = ST.currentId;
    renderQueueRows();
    requestAnimationFrame(scrollCurrentIntoView);
  } else if (ST.playing !== lastPlaying || prev.shuffle !== ST.shuffle) renderQueueRows();
  lastPlaying = ST.playing;
  showModes();
  showVolume();
  showSpeedSleep();
  updateGap();
  renderCue();
  updateTime();
  updateQueueTitle();
  timingOnState(prev);
  if (DEV && (prev.out !== ST.out || prev.cueCard !== ST.cueCard || prev.outMissing !== ST.outMissing || prev.cueMissing !== ST.cueMissing)) loadDevices();
  // the pre-listen card went away while pre-listen is open: ask for another (once)
  if (ST.cueMissing && ST.cue && !cueWasMissing && !cueAsked) { cueAsked = true; (DEV ? Promise.resolve() : loadDevices()).then(askCueCard); }
  if (!ST.cueMissing) cueAsked = false;
  cueWasMissing = !!ST.cueMissing && !!ST.cue;
  const busy = +ST.ytBusy || 0, yb = $('#ytBtn');
  if (busy) yb.dataset.busy = busy > 9 ? '9+' : String(busy); else delete yb.dataset.busy;
  // the Pi was updated: this page loads its new version too (the queue and everything else are on the Pi)
  if (prev.version && ST.version && prev.version !== ST.version) {
    toast(`BK Audio Player ${ST.version} is installed — reloading this page`);
    setTimeout(() => location.reload(), 1500);
  }
}
// the clock: moves the progress bar, the times, the sleep timer and the pre-listen time between updates
setInterval(() => {
  if (!connected) return;
  if (ST.playing || ST.cue?.playing) { updateTime(); updateCueTime(); }
  if (ST.sleep && ST.sleep !== 'end') updateSleepLeft();
  if (ST.gap || ST.wait) updateGap();
  if (ST.playing && !ST.shuffle) updateQueueTitleSlow();
}, 250);
let lastTitleAt = 0;
function updateQueueTitleSlow() { if (Date.now() - lastTitleAt > 1000) { lastTitleAt = Date.now(); updateQueueTitle(); } }

// ================= WINDOWS INSIDE THE PAGE (dialogs) =================
function openModal(id) {
  const m = typeof id === 'string' ? $(id) : id;
  // the newest one comes to the front
  m.parentElement.appendChild(m);
  m.hidden = false;
  fitDialog(m.querySelector('.dialog'));
}
// a dialog nobody has moved stays in the middle (also when the window or the phone turns); a moved one stays inside
function fitDialog(d) {
  if (!d.dataset.moved) {
    d.style.left = '0px'; d.style.top = '0px'; d.style.transform = 'none';
    const r = d.getBoundingClientRect();
    placeDialog(d, (innerWidth - r.width) / 2, Math.max(8, (innerHeight - r.height) / 2));
  } else placeDialog(d, parseFloat(d.style.left) * currentZoom(), parseFloat(d.style.top) * currentZoom());
}
// dialogs can be dragged anywhere by their title bar (kept inside the window); x / y in screen pixels
function placeDialog(d, x, y) {
  const r = d.getBoundingClientRect(), z = currentZoom();
  d.style.transform = 'none';
  d.style.left = clamp(x, Math.min(8, innerWidth - r.width) - r.width + 120, innerWidth - 120) / z + 'px';
  d.style.top = clamp(y, 4, innerHeight - 44) / z + 'px';
  if (r.width >= innerWidth - 20) d.style.left = Math.max(0, (innerWidth - r.width) / 2) / z + 'px';   // phones: the dialog stays on screen
}
document.querySelectorAll('.dialog').forEach((d) => {
  const hdr = d.querySelector('.dlg-hdr');
  hdr.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input')) return;
    e.preventDefault();
    const r = d.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    hdr.setPointerCapture(e.pointerId);
    const move = (ev) => placeDialog(d, ev.clientX - dx, ev.clientY - dy);
    hdr.addEventListener('pointermove', move);
    hdr.addEventListener('pointerup', () => { hdr.removeEventListener('pointermove', move); d.dataset.moved = '1'; }, { once: true });
  });
  hdr.addEventListener('dblclick', (e) => { if (e.target.closest('button')) return; delete d.dataset.moved; const m = d.closest('.modal'); if (!m.hidden) openModal(m); });
});
window.addEventListener('resize', debounce(() => document.querySelectorAll('.modal:not([hidden]) .dialog').forEach(fitDialog), 60));
// lists arrive a moment after a dialog opens: keep it in the middle while it grows
const dialogGrow = new ResizeObserver((entries) => {
  for (const en of entries) { const d = en.target; if (!d.closest('.modal').hidden && !d.dataset.moved) fitDialog(d); }
});
document.querySelectorAll('.dialog').forEach(d => dialogGrow.observe(d));
const modalHooks = new Map();   // modal → what to do when it closes
function closeModal(m) {
  if (!m || m.hidden) return;
  m.hidden = true;
  const h = modalHooks.get(m); if (h) { modalHooks.delete(m); h(); }
}
const topModal = () => [...document.querySelectorAll('.modal')].filter(m => !m.hidden).pop() || null;
document.querySelectorAll('.modal').forEach(m => {
  m.addEventListener('click', (e) => {
    if (e.target === m || e.target.closest('[data-close]')) closeModal(m);
  });
});

// ---- are you sure? ----
function confirmBox({ message, detail = '', ok = 'OK', cancel = 'Cancel', danger = false, title = 'BK Audio Player' }) {
  return new Promise((resolve) => {
    const m = $('#confirmModal');
    closeModal(m);
    $('#confirmTitle').textContent = title;
    $('#confirmMsg').textContent = message;
    $('#confirmDetail').textContent = detail; $('#confirmDetail').hidden = !detail;
    const okBtn = $('#confirmOk');
    okBtn.textContent = ok; okBtn.classList.toggle('danger', !!danger); okBtn.classList.toggle('primary', !danger);
    $('#confirmCancel').textContent = cancel;
    let answer = false;
    okBtn.onclick = () => { answer = true; closeModal(m); };
    modalHooks.set(m, () => resolve(answer));
    openModal(m);
    setTimeout(() => okBtn.focus(), 30);
  });
}

// ================= CHOOSE A FOLDER ON THE PI =================
// Places (the Pi's music folder, pendrives, NAS) → click into subfolders → "New folder" → "Use this folder"
let pick = null;   // { resolve, path, parent, places }
const placeIcon = (k) => (k === 'usb' ? 'usb' : k === 'nas' ? 'nas' : 'note');
// files: choose songs instead of a folder (click songs to tick them) → resolves with [{ path, name }]
function pickFolder({ title = 'Choose a folder', ok = 'Use this folder', note = '', start = '', files = false } = {}) {
  return new Promise(async (resolve) => {
    const m = $('#pickModal');
    if (pick) { const old = pick; pick = null; old.resolve(null); }
    closeModal(m);
    const me = { resolve, path: null, parent: null, places: [], files, okText: ok, chosen: new Map() };
    pick = me;
    $('#pickTitle').textContent = title;
    $('#pickOk').textContent = ok;
    $('#pickNote').textContent = note; $('#pickNote').hidden = !note;
    $('#pickNewRow').hidden = true;
    $('#pickNewBtn').hidden = files;
    pickShowChosen();
    $('#pickPlaces').innerHTML = ''; $('#pickList').innerHTML = `<div class="empty">Looking for places…</div>`; $('#pickPath').textContent = '';
    modalHooks.set(m, () => { if (pick === me) { pick = null; resolve(null); } });
    openModal(m);
    const r = await q('fsList', {}, true);
    if (pick !== me) return;
    me.places = r.places || [];
    if (!me.places.length) { $('#pickList').innerHTML = `<div class="empty">No places found on the Pi.<br>Plug in a pendrive or add a NAS (Settings › Storage › NAS).</div>`; renderPickPlaces(); return; }
    const inPlace = start && me.places.some(p => start === p.path || start.startsWith(p.path.replace(/\/+$/, '') + '/'));
    await pickGo(inPlace ? start : me.places[0].path, inPlace ? me.places[0].path : '');
  });
}
function renderPickPlaces() {
  if (!pick) return;
  const cur = pick.path || '';
  const owner = pick.places.filter(p => cur === p.path || cur.startsWith(p.path.replace(/\/+$/, '') + '/')).sort((a, b) => b.path.length - a.path.length)[0];
  $('#pickPlaces').innerHTML = pick.places.map((p, i) => `<button data-pi="${i}" class="${p === owner ? 'on' : ''}" title="${esc(p.path)}">${icon(placeIcon(p.kind))}<span>${esc(p.name)}</span></button>`).join('');
}
async function pickGo(path, fallback) {
  const me = pick; if (!me || !path) return;
  $('#pickList').classList.add('loading');
  const r = await q('fsList', { path, files: me.files }, true);
  if (pick !== me) return;
  $('#pickList').classList.remove('loading');
  if (!r.ok) {
    if (fallback && fallback !== path) return pickGo(fallback);
    toast(r.error || 'Couldn’t open that folder', true); return;
  }
  me.path = r.path || path; me.parent = r.parent || null;
  if (r.places && r.places.length) me.places = r.places;
  const dirs = (r.dirs || []).slice().sort((a, b) => coll.compare(a.name, b.name));
  const fl = me.files ? (r.files || []) : [];
  $('#pickPath').textContent = me.path;
  $('#pickUp').disabled = !me.parent;
  $('#pickUp').style.opacity = me.parent ? '' : '.35';
  $('#pickList').innerHTML = (dirs.length || fl.length) ? dirs.map((d, i) => `
    <div class="row" data-di="${i}" title="${esc(d.path)}">
      <span class="ficon">${icon('folder')}</span><div class="t"><div>${esc(d.name)}</div></div><span class="chev">${icon('chev')}</span>
    </div>`).join('') + fl.map((f, i) => `
    <div class="row pick-file ${me.chosen.has(f.path) ? 'on' : ''}" data-fi="${i}" title="${esc(f.path)}">
      <span class="ficon pick-tick">${icon(me.chosen.has(f.path) ? 'check' : 'note')}</span><div class="t"><div>${esc(f.name)}</div></div>
    </div>`).join('')
    : `<div class="empty">${me.files ? 'No songs or folders here.' : 'No folders inside — this one can be used as it is.'}</div>`;
  $('#pickList').scrollTop = 0;
  me.dirs = dirs; me.fileList = fl;
  renderPickPlaces();
}
function pickShowChosen() {
  const me = pick; if (!me) return;
  if (!me.files) { $('#pickOk').disabled = false; return; }
  const n = me.chosen.size;
  $('#pickOk').textContent = n ? `${me.okText} (${n})` : me.okText;
  $('#pickOk').disabled = !n;
}
$('#pickPlaces').addEventListener('click', (e) => { const b = e.target.closest('[data-pi]'); if (b && pick) pickGo(pick.places[+b.dataset.pi].path); });
$('#pickList').addEventListener('click', (e) => {
  if (!pick) return;
  const r = e.target.closest('[data-di]'); if (r) { pickGo(pick.dirs[+r.dataset.di].path); return; }
  const f = e.target.closest('[data-fi]'); if (!f) return;
  const it = pick.fileList[+f.dataset.fi]; if (!it) return;
  if (pick.chosen.has(it.path)) pick.chosen.delete(it.path); else pick.chosen.set(it.path, it);
  const on = pick.chosen.has(it.path);
  f.classList.toggle('on', on);
  f.querySelector('.pick-tick').innerHTML = icon(on ? 'check' : 'note');
  pickShowChosen();
});
$('#pickUp').onclick = () => { if (pick?.parent) pickGo(pick.parent); };
$('#pickOk').onclick = () => {
  if (!pick || !pick.path) { toast('Choose a place first'); return; }
  if (pick.files && !pick.chosen.size) { toast('Click the songs to choose them'); return; }
  const me = pick; pick = null;
  closeModal($('#pickModal'));
  me.resolve(me.files ? [...me.chosen.values()] : me.path);
};
$('#pickNewBtn').onclick = () => {
  if (!pick?.path) { toast('Choose a place first'); return; }
  $('#pickNewRow').hidden = false; $('#pickNewName').value = ''; $('#pickNewName').focus();
};
$('#pickNewCancel').onclick = () => { $('#pickNewRow').hidden = true; };
async function pickMakeFolder() {
  const name = $('#pickNewName').value.trim();
  if (!name) { toast('Type a name for the new folder'); return; }
  if (/[\\/]/.test(name) || name === '.' || name === '..') { toast('A folder name can’t contain / or \\'); return; }
  const me = pick; if (!me?.path) return;
  const r = await q('mkdir', { path: me.path, name }, { okMsg: `Made the folder “${name}”` });
  if (!r.ok || pick !== me) return;
  $('#pickNewRow').hidden = true;
  pickGo(r.path || (me.path.replace(/\/+$/, '') + '/' + name));
}
$('#pickNewOk').onclick = pickMakeFolder;
$('#pickNewName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pickMakeFolder(); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('#pickNewRow').hidden = true; } });

// ================= PLAYLISTS =================
const loadPlaylists = loader(async () => {
  seen.pv = ST.pv;
  const r = await q('playlists', {}, true);
  if (!r.ok) return;
  PLS = r;
  renderPlaylists();
  if (!$('#plPickModal').hidden) renderPlPick();
});
function renderPlaylists() {
  if (!PLS) { $('#plList').innerHTML = `<div class="empty">Loading…</div>`; return; }
  const r = PLS;
  const custom = !!r.folder && r.folder !== r.appFolder;
  $('#plFolderName').textContent = custom ? folderName(r.folder) : 'Inside the app';
  $('#plFolderPath').textContent = custom ? r.folder + '  ·  saved as .m3u8 files' : 'Choose a folder on the Pi, a pendrive or a NAS to keep playlists as .m3u8 files you can copy or open in other players';
  $('#plFolderReset').hidden = !custom;
  const list = r.items || [];
  $('#plList').innerHTML = list.length ? list.map(p => `
    <div class="row" data-name="${esc(p.name)}">
      <div class="t"><div>${esc(p.name)}</div><div class="sub">${songs(+p.count || 0)}</div></div>
      <button data-act="load" title="Replace the queue with this playlist">Load</button>
      <button data-act="append" title="Add to the end of the queue">Append</button>
      <button data-act="export" class="icon-btn small" title="Download it as an .m3u8 file to this computer">${icon('download')}</button>
      <button data-act="delete" class="icon-btn small" title="Delete playlist">${icon('trash')}</button>
    </div>`).join('') : `<div class="empty">No saved playlists yet.</div>`;
}
function openPlaylists(focusName) {
  openModal('#playlistModal');
  renderPlaylists(); loadPlaylists();
  if (focusName) setTimeout(() => $('#plName').focus(), 50);
}
$('#savePlBtn').onclick = () => openPlaylists(true);
$('#loadPlBtn').onclick = () => openPlaylists(false);
async function savePlaylist() {
  const name = $('#plName').value.trim();
  if (!name) return toast('Type a name for the playlist');
  if (!Q.length) return toast('The queue is empty');
  const r = await q('playlistSave', { name }, { okMsg: `Saved playlist “${name}”` });
  if (r.ok) { $('#plName').value = ''; loadPlaylists(); }
}
$('#plSaveBtn').onclick = savePlaylist;
$('#plName').addEventListener('keydown', (e) => { if (e.key === 'Enter') savePlaylist(); });
$('#plList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-name]'); const act = e.target.closest('[data-act]')?.dataset.act;
  if (!row || !act) return;
  const name = row.dataset.name;
  if (act === 'delete') {
    const sure = await confirmBox({ message: `Delete the playlist “${name}”?`, ok: 'Delete', danger: true,
      detail: 'The playlist is removed for good. The songs themselves are not touched.' });
    if (!sure) return;
    const r = await q('playlistDelete', { name }, { okMsg: `Deleted “${name}”` });
    if (r.ok) loadPlaylists();
    return;
  }
  if (act === 'export') {
    const r = await q('playlistExport', { name }, true);
    if (!r.ok) { toast(r.error || 'Couldn’t read that playlist', true); return; }
    downloadText(r.text || '', r.file || safeFile(name) + '.m3u8');
    toast(`Downloading “${name}.m3u8”`);
    return;
  }
  const r = await q('playlistLoad', { name, replace: act === 'load' }, { okMsg: `${act === 'load' ? 'Loaded' : 'Appended'} “${name}”` });
  if (r.ok) closeModal($('#playlistModal'));
});
// "Open playlist file…": an .m3u / .m3u8 file from this computer — its songs (paths on the Pi) are added to the queue
$('#m3uImportBtn').onclick = () => { $('#m3uFile').value = ''; $('#m3uFile').click(); };
$('#m3uFile').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  if (f.size > 20 * 1024 * 1024) { toast('That file is too big for a playlist', true); return; }
  const text = await f.text();
  const r = await q('playlistImport', { name: f.name.replace(/\.m3u8?$/i, ''), text });
  if (r.ok) closeModal($('#playlistModal'));
});
// "Save queue to a file…": downloaded to this computer as .m3u8
$('#m3uExportBtn').onclick = async () => {
  if (!Q.length) return toast('The queue is empty');
  const r = await q('queueExport', {}, true);
  if (!r.ok) { toast(r.error || 'Couldn’t read the queue', true); return; }
  const name = safeFile($('#plName').value.trim() || 'Queue');
  downloadText(r.text || '', name + '.m3u8');
  toast(`Downloading “${name}.m3u8”`);
};
$('#plFolderChoose').onclick = async () => {
  const path = await pickFolder({ title: 'Playlists folder', ok: 'Keep playlists here', start: PLS?.folder || '',
    note: 'Playlists are saved as .m3u8 files in this folder (on the Pi, a pendrive or a NAS).' });
  if (!path) return;
  const r = await q('playlistFolder', { path }, { okMsg: `Playlists will be saved in ${path}` });
  if (r.ok) loadPlaylists();
};
$('#plFolderReset').onclick = async () => {
  const r = await q('playlistFolder', { path: null }, { okMsg: 'Playlists are kept inside the app again' });
  if (r.ok) loadPlaylists();
};
// ---- "Add to playlist…" (right-click a song) ----
let plPickPaths = [];
function renderPlPick() {
  const list = PLS?.items || [];
  $('#plPickList').innerHTML = list.length ? list.map(p => `
    <div class="row" data-name="${esc(p.name)}" title="Add to “${esc(p.name)}”">
      <div class="t"><div>${esc(p.name)}</div><div class="sub">${songs(+p.count || 0)}</div></div>
      <button data-act="add">Add</button>
    </div>`).join('') : `<div class="empty">No saved playlists yet. Type a name above.</div>`;
}
function openPlaylistPicker(tracks) {
  plPickPaths = tracks.map(t => t.path);
  const names = tracks.map(t => t.name || 'YouTube video');
  $('#plPickWhat').textContent = `${songs(tracks.length)}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}`;
  $('#plPickName').value = '';
  renderPlPick(); loadPlaylists();
  openModal('#plPickModal');
  setTimeout(() => $('#plPickName').focus(), 50);
}
async function plPickAdd(name) {
  if (!plPickPaths.length) return;
  const paths = plPickPaths; plPickPaths = [];
  closeModal($('#plPickModal'));
  await q('playlistAdd', { name, paths }, { okMsg: `Added ${songs(paths.length)} to “${name}”` });
}
$('#plPickList').addEventListener('click', (e) => { const row = e.target.closest('[data-name]'); if (row) plPickAdd(row.dataset.name); });
$('#plPickNew').onclick = () => { const n = $('#plPickName').value.trim(); if (!n) return toast('Type a name for the playlist'); plPickAdd(n); };
$('#plPickName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#plPickNew').click(); });

// ================= SETTINGS =================
const loadSettings = loader(async () => {
  seen.cv = ST.cv;
  const r = await q('settings', {}, true);
  if (!r.ok) return;
  SET = r;
  $('#resumeOnBoot').checked = !!r.resumeOnBoot;
  if (r.resumeLong !== undefined) $('#resumeLong').checked = !!r.resumeLong;
  setSelect($('#ytQualitySet'), r.ytQuality); setSelect($('#ytQuality2'), r.ytQuality);
  $('#ytAddLibSet').checked = r.ytAddLib !== false;
  setSelect($('#ytWhereSel'), r.ytWhere);
  $('#ytFolderPath').textContent = r.ytFolder || '';
  $('#ytWhere').textContent = r.ytFolder ? `Downloads are saved on the Pi in: ${r.ytFolder}` : '';
  showYtNas();
  if (!$('#settingsModal').hidden) showRemote();
});
let optionsLoaded = false;
async function loadOptions() {
  const r = await q('options', {}, true);
  if (!r.ok) return;
  optionsLoaded = true;
  const fill = (sel, items) => {
    if (!sel || !Array.isArray(items) || !items.length) return;
    const v = sel.value;
    sel.innerHTML = items.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    if ([...sel.options].some(o => o.value === v)) sel.value = v;
  };
  fill($('#transitionSel'), r.transitions); fill($('#fadeLen'), r.fadeLens); fill($('#sleepSel'), r.sleeps);
  fill($('#speedSel'), r.speeds); fill($('#cueSpeed'), r.speeds);
  showModes(); showSpeedSleep(); renderCue();
}
// ---- Settings: each section folds open / closed with its arrow — one at a time, easier to read ----
// (the sections are made here from the headings, so the window's markup stays as it was)
(function foldSettings() {
  const body = $('#settingsModal .dlg-body');
  let inner = null;
  for (const el of [...body.children]) {
    if (el.tagName === 'H4') {
      const name = el.textContent.trim();
      const sec = document.createElement('section');
      sec.className = 'set-sec'; sec.dataset.sec = name;
      sec.innerHTML = `<button type="button" class="set-sec-head" aria-expanded="false" title="Show / hide ${esc(name)}"><span>${esc(name)}</span><i class="chev" aria-hidden="true">${svg('chev')}</i></button><div class="set-sec-body"></div>`;
      body.insertBefore(sec, el); el.remove();
      inner = sec.querySelector('.set-sec-body');
      continue;
    }
    if (inner) inner.appendChild(el);
  }
  body.addEventListener('click', (e) => {
    const h = e.target.closest('.set-sec-head'); if (!h) return;
    const sec = h.parentElement;
    openSetSec(sec.classList.contains('open') ? null : sec.dataset.sec);
  });
})();
// Every section has a handle (⋮⋮) to drag it where you want it; one order for this page and the video player's page, kept on the Pi
// (/set-order.js, the same file the video player's page uses — an older server without it simply has no handles)
// Settings shows only what the audio player needs; "Show all settings" (the note, last in the window) brings back the rest — Theme, Start screen.
const AUDIO_SETTINGS = { label: 'Audio player', names: ['What this Pi does', 'Display', 'Show / hide', 'Sound output', 'Bluetooth', 'Playback', 'Folders in the queue', 'Extra features',
  'YouTube', 'Scheduler', 'Storage', 'Backup (to the NAS)', 'Phone, tablet and Companion', 'Network (the Pi\'s address)', 'This Pi', 'Help', 'Keyboard shortcuts'] };
if (window.SetOrder) SetOrder.init({ modal: '#settingsModal', ask: (name, args) => q(name, args, true), scope: () => AUDIO_SETTINGS });
// open one section (and close the others); null closes them all
function openSetSec(name) {
  let opened = null;
  document.querySelectorAll('#settingsModal .set-sec').forEach(s => {
    const on = s.dataset.sec === name;
    s.classList.toggle('open', on);
    s.querySelector('.set-sec-head').setAttribute('aria-expanded', String(on));
    if (on) opened = s;
  });
  if (opened) setTimeout(() => opened.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30);
}
function openSettings(section = null) {
  if (window.SetOrder) SetOrder.reveal(section);     // (only what the audio player needs — a section asked for by name is always there)
  openSetSec(section);                 // opens with every section folded (or the one asked for)
  openModal('#settingsModal');
  if (window.SetOrder) { SetOrder.apply(); SetOrder.load(); }       // ("What this Pi does" is added to the window by chrome.js, so the order is applied again here)
  loadSettings(); loadDevices(); loadStorage(); loadSystem(); refreshYtTool(); renderYtChannels(); loadSchedSettings(); loadNet(); loadBackup(); loadTv(); loadWifi(); loadRegion(); loadBt(); loadFolderDefaults();
  showRemote();
}
$('#settingsBtn').onclick = () => { if ($('#settingsModal').hidden) openSettings(); else closeModal($('#settingsModal')); };
// the toolbar's phone icon: the audio player's phone remote, in this tab (its monitor icon comes back here)
$('#phoneBtn').addEventListener('click', () => location.assign('/audio/phone/' + (KEY ? '?k=' + encodeURIComponent(KEY) : '')));
$('#themeSelect').addEventListener('change', (e) => applyTheme(e.target.value));
$('#themeCards').addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (b) applyTheme(b.dataset.theme); });
if (isMac) {
  document.querySelectorAll('.mod').forEach(m => m.textContent = '⌘');
  document.querySelectorAll('[title]').forEach(el => { el.title = modKeys(el.title); });
} else document.querySelectorAll('.mac-only').forEach(m => m.remove());

// ---- Settings › YouTube ----
async function refreshYtTool() {
  const i = await q('ytTool', {}, true);
  if (!i.ok) return;
  $('#ytToolInfo').textContent = i.installed ? (i.version ? 'version ' + i.version : 'ready') : 'downloads the first time you add a YouTube link';
  showYtAuto(i);
}
function ytCheckedText(r) {
  if (!r.installed) return '';
  if (!r.checked) return r.auto ? 'Not checked yet — it checks within a day' : 'Updates only when you press “Update now”';
  const d = new Date(r.checked), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = d.toDateString() === now.toDateString() ? 'today' : d.toDateString() === y.toDateString() ? 'yesterday' : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return `Last checked ${day} at ${t}`;
}
function showYtAuto(r) {
  const c = $('#ytAutoChk'); if (c) c.checked = r.auto !== false;
  const el = $('#ytChecked'); if (el) el.textContent = ytCheckedText(r);
}
$('#ytAutoChk').addEventListener('change', async (e) => {
  const r = await q('ytAuto', { on: e.target.checked }, true);
  if (!r.ok) { e.target.checked = !e.target.checked; toast(r.error || 'Couldn’t save', true); } else toast(r.msg);
});

$('#ytFolderChoose').onclick = async () => {
  const path = await pickFolder({ title: 'YouTube save folder', ok: 'Save YouTube sound here', start: SET.ytFolder || '',
    note: 'Downloaded YouTube sound is saved in this folder. On a NAS that can’t be reached, files wait on the Pi and move there by themselves later.' });
  if (!path) return;
  const r = await q('ytFolder', { path }, { okMsg: `YouTube sound will be saved in ${path}` });
  if (r.ok) { SET.ytFolder = path; $('#ytFolderPath').textContent = path; loadSettings(); }
};
// ---- YouTube live channels: kept by the channel's live page (…/channel/UC…/live) — they play what the channel
// streams live now (a broadcast's own link stops working when it ends). Also in the library and the Scheduler. ----
function renderYtChannels() {
  const el = $('#ytChList'); if (!el) return;
  const list = COLL.live || [];
  el.innerHTML = list.length ? list.map((c, i) => `
    <div class="yt-ch" data-url="${esc(c.path)}">
      <i class="yt-ch-ic">${svg('yt')}</i>
      <div class="t"><div>${esc(c.name)}</div><div class="sub">${esc(c.path)}</div></div>
      <button class="icon-btn small" data-act="up" title="Move up" ${i ? '' : 'disabled'}>${icon('up')}</button>
      <button class="icon-btn small" data-act="rename" title="Rename">${icon('edit')}</button>
      <button class="icon-btn small" data-act="rm" title="Remove">${icon('x')}</button>
    </div>`).join('') : '<div class="set-note">No live channels yet — paste a channel’s live page below.</div>';
}
$('#ytChAdd').onclick = async () => {
  const url = $('#ytChUrl').value.trim(), name = $('#ytChName').value.trim();
  if (!url) { toast('Paste the channel’s live page (youtube.com/channel/UC…/live)', true); return; }
  if (!liveLinkOf(url)) { toast('That is not a channel’s live page — it looks like youtube.com/channel/UC…/live or youtube.com/@name/live', true); return; }
  const b = $('#ytChAdd'); b.disabled = true; b.textContent = 'Reading…';
  const r = await q('ytChannelSave', { url, name });
  b.disabled = false; b.textContent = 'Add';
  if (r && r.ok) { $('#ytChUrl').value = ''; $('#ytChName').value = ''; }
};
for (const id of ['#ytChUrl', '#ytChName']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#ytChAdd').click(); } });
$('#ytChList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'), row = e.target.closest('.yt-ch'); if (!b || !row) return;
  const url = row.dataset.url, c = (COLL.live || []).find(x => x.path === url); if (!c) return;
  if (b.dataset.act === 'up') q('ytChannelMove', { url, to: 'up' });
  if (b.dataset.act === 'rm' && await confirmBox({ message: `Remove the live channel “${c.name}”?`, detail: 'Schedules that play it keep it.', ok: 'Remove', danger: true })) q('ytChannelDelete', { url });
  if (b.dataset.act === 'rename') {
    const name = prompt('Name of this live channel', c.name); if (name === null || !name.trim() || name.trim() === c.name) return;
    q('ytChannelSave', { url, name: name.trim(), old: url });
  }
});

// also on the NAS: each download is copied / moved from the save folder to a NAS folder
function showYtNas() {
  const mode = SET.ytNasMode || 'off', folder = SET.ytNasFolder || '', waiting = SET.ytNasWaiting || 0;
  setSelect($('#ytNasMode'), mode);
  $('#ytNasBox').hidden = mode === 'off';
  $('#ytNasLabel').textContent = mode === 'move' ? 'Move to this NAS folder' : 'Copy to this NAS folder';
  $('#ytNasPath').textContent = folder || 'Not chosen yet';
  $('#ytNasNow').textContent = mode === 'move' ? 'Move the songs already saved' : 'Copy the songs already saved';
  const what = mode === 'move'
    ? 'Each download is moved to this folder when it has finished, so it no longer takes space on the Pi. The queue, favourites, playlists and schedules follow the song.'
    : 'Each download is copied to this folder when it has finished, and stays in the save folder on the Pi too.';
  $('#ytNasNote').textContent = what + ' When the NAS is off, songs wait on the Pi and go over by themselves when it is back.' +
    (waiting ? ` Waiting for the NAS now: ${waiting === 1 ? '1 song' : waiting + ' songs'}.` : '');
}
async function chooseYtNasFolder(mode) {
  const shares = SET.nasShares || [];
  const path = await pickFolder({ title: 'NAS folder for YouTube songs', ok: mode === 'move' ? 'Move YouTube songs here' : 'Copy YouTube songs here',
    start: SET.ytNasFolder || (shares[0] && shares[0].path) || '',
    note: shares.length ? 'Choose a folder on the NAS (or make a new one, e.g. “YouTube”).' : 'No NAS is added yet: add one in Settings › Storage › NAS first.' });
  if (!path) return false;
  const r = await q('ytNas', { mode, path });
  if (r.ok) loadSettings();
  return r.ok;
}
$('#ytNasMode').addEventListener('change', async (e) => {
  const mode = e.target.value;
  if (mode !== 'off' && !SET.ytNasFolder) {       // first time: choose the folder first
    if (!(await chooseYtNasFolder(mode))) setSelect($('#ytNasMode'), SET.ytNasMode || 'off');
    return;
  }
  const r = await q('ytNas', { mode });
  if (!r.ok) setSelect($('#ytNasMode'), SET.ytNasMode || 'off');
  loadSettings();
});
$('#ytNasChoose').onclick = () => chooseYtNasFolder(SET.ytNasMode && SET.ytNasMode !== 'off' ? SET.ytNasMode : 'copy');
$('#ytNasNow').onclick = () => q('ytNasNow', {});
$('#ytAddLibSet').addEventListener('change', (e) => setOpt('ytAddLib', e.target.checked, { okMsg: e.target.checked ? 'The save folder is added to the library' : 'The save folder is not added to the library' }));
$('#ytQualitySet').addEventListener('change', (e) => { $('#ytQuality2').value = e.target.value; setOpt('ytQuality', e.target.value, true); });
$('#ytQuality2').addEventListener('change', (e) => { $('#ytQualitySet').value = e.target.value; setOpt('ytQuality', e.target.value, true); });
$('#ytUpdateBtn').onclick = async () => {
  $('#ytToolInfo').textContent = 'updating…';
  const r = await q('ytUpdate', {}, true);
  if (!r.ok) toast(`Couldn’t update the YouTube tool: ${r.error || 'failed'}`, true);
  else toast(r.version ? `YouTube tool is up to date (version ${r.version})` : 'YouTube tool is up to date');
  refreshYtTool();
};

// ================= DISPLAY: interface size, text size & what to show (kept in this browser) =================
function applyZoom(notify) {
  const z = currentZoom();
  $('#app').style.setProperty('--zoom', z);
  $('#uiZoom').value = String(S.uiZoom);
  if (notify) toast(`Interface size: ${Math.round(z * 100)}%${S.uiZoom === 'auto' ? ' (auto)' : ''}`);
  applyLayout();
  requestAnimationFrame(() => { fitControls(); renderQueueRows(); });
}
function stepZoom(dir) {
  const z = currentZoom();
  const nz = dir > 0 ? ZOOMS.find(v => v > z + 0.001) : [...ZOOMS].reverse().find(v => v < z - 0.001);
  if (nz) { S.uiZoom = String(nz); applyZoom(true); save(); }
}
$('#uiZoom').addEventListener('change', (e) => { S.uiZoom = e.target.value; applyZoom(true); save(); });
const TEXT_SIZES = [0.9, 1, 1.15, 1.3, 1.5];
function setTextSize(v, notify) {
  S.textSize = TEXT_SIZES.includes(+v) ? +v : 1;
  $('#app').style.setProperty('--fs', S.textSize);
  $('#textSize').value = String(S.textSize);
  requestAnimationFrame(() => { fitControls(); applyLayout(); qRowH = 0; renderQueueRows(); });
  if (notify) { toast(`Text size: ${$('#textSize').selectedOptions[0]?.textContent || S.textSize}`); save(); }
}
function stepText(dir) {
  const i = TEXT_SIZES.indexOf(S.textSize);
  const j = clamp((i < 0 ? 1 : i) + dir, 0, TEXT_SIZES.length - 1);
  if (TEXT_SIZES[j] !== S.textSize) setTextSize(TEXT_SIZES[j], true);
}
$('#textSize').addEventListener('change', (e) => setTextSize(e.target.value, true));
$('#textSmaller').onclick = () => stepText(-1);
$('#textBigger').onclick = () => stepText(1);

// every part of the window that can be hidden
const SHOW_ITEMS = [
  ['Library list', [['fav', 'Favourites'], ['recent', 'Recently played'], ['most', 'Most played'], ['live', 'YouTube live channels'], ['addAll', '“Add all” button'], ['rescan', 'Rescan button'], ['upload', 'Upload button']]],
  ['Songs', [['mediaFilter', 'All / Songs / Videos filter'], ['sub', 'Folder name under each song'], ['fmt', 'Format tags (MP3, FLAC…)'], ['dur', 'Song lengths in the queue'], ['acts', 'Quick buttons on hover'], ['cueBtn', 'Pre-listen buttons']]],
  ['Queue', [['ytBtn', 'YouTube button'], ['queueTools', 'Save / playlists / clear buttons'], ['queueMore', 'Queue tools (⋯) button']]],
  ['Timeline', [['tlBtn', 'Timeline button (above the queue)'], ['tlQueue', 'Start time on each queue row'], ['tlBar', 'Bar of the next hour (under the player)'], ['tlSide', 'Timeline panel (beside the queue)']]],
  ['Player', [['art', 'Album art'], ['favBtn', 'Favourite (♡) button'], ['times', 'Time counters'], ['shuffle', 'Shuffle'], ['loopAll', 'Loop all'], ['loopOne', 'Loop one'],
              ['stop', 'Stop'], ['fade', 'Fade out'], ['stopEachBtn', 'Stop after each song'], ['clearEnd', 'Clear at end'], ['removePlayed', 'Remove played'], ['volume', 'Volume'], ['output', 'Sound output'], ['speed', 'Speed'], ['sleep', 'Sleep timer']]],
  ['Panel divider', [['splitArrow', 'Arrow between the library and the queue']]],
  ['Top bar', [['tbNow', 'Name of the playing file'], ['clock', 'Clock'], ['libBtn', 'Library panel button'], ['themePick', 'Theme picker']]],
];
const isShown = (k) => S.show[k] !== false;
function buildShowChecks() {
  $('#showChecks').innerHTML = SHOW_ITEMS.map(([group, items]) =>
    `<div class="show-group">${group}</div>` +
    items.map(([k, label]) => `<label${k === 'cueBtn' ? ' class="cue-only"' : ''}><input type="checkbox" data-show="${k}" ${isShown(k) ? 'checked' : ''}> ${esc(label)}</label>`).join('')).join('');
}
function applyShow() {
  const app = $('#app');
  for (const [, items] of SHOW_ITEMS) for (const [k] of items) app.classList.toggle('hide-' + k, !isShown(k));
  if (S.scope?.coll && !isShown(S.scope.coll)) S.scope = null;
  requestAnimationFrame(() => fitControls());
  applyTlSide(); renderQueueRows(); tlRender(true);              // (the Timeline parts that come and go)
  $('#showChecks').querySelectorAll('input[data-show]').forEach(cb => { cb.checked = isShown(cb.dataset.show); });
}
$('#showChecks').addEventListener('change', (e) => {
  const k = e.target.dataset.show; if (!k) return;
  if (e.target.checked) delete S.show[k]; else S.show[k] = false;
  applyShow(); renderFolders(); renderResults(); save();
});
$('#showAllBtn').onclick = () => { S.show = {}; applyShow(); renderFolders(); renderResults(); save(); toast('Everything is shown again'); };
buildShowChecks();
// right-click a control → "Hide"
const HIDE_TARGETS = [['.theme-pick', 'themePick'], ['#addAllBtn', 'addAll'], ['#rescanBtn', 'rescan'], ['#uploadBtn', 'upload'], ['.queue-pane .q-tools', 'queueTools'],
  ['.art', 'art'], ['#favBtn', 'favBtn'], ['.seek-row .time', 'times'], ['#shuffleBtn', 'shuffle'], ['#loopAllBtn', 'loopAll'], ['#loopOneBtn', 'loopOne'],
  ['#stopBtn', 'stop'], ['#fadeBtn', 'fade'], ['#fadeLenBtn', 'fade'], ['#tlBtn', 'tlBtn'], ['#tlBar', 'tlBar'], ['#tlTab', 'tlSide'], ['#stopEachBtn', 'stopEachBtn'], ['#clearEndBtn', 'clearEnd'], ['#removePlayedBtn', 'removePlayed'], ['#queueMoreBtn', 'queueMore'], ['#ytBtn', 'ytBtn'], ['#mediaFilter', 'mediaFilter'], ['#libBtn', 'libBtn'], ['#splitArrow', 'splitArrow'], ['.vol-g', 'volume'], ['.out-dev', 'output'], ['#speedMini', 'speed'], ['#sleepMini', 'sleep']];
const showLabel = (k) => SHOW_ITEMS.flatMap(g => g[1]).find(([kk]) => kk === k)?.[1] || k;
function hidePart(k) {
  S.show[k] = false; applyShow(); renderFolders(); renderResults(); save();
  toast(`“${showLabel(k)}” hidden — bring it back in Settings › Show / hide`);
}
document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;            // songs / folders have their own menus
  const hit = HIDE_TARGETS.find(([sel]) => e.target.closest?.(sel));
  if (!hit) return;
  showMenu(e, [
    { label: `Hide “${showLabel(hit[1])}”`, icon: 'x', action: () => hidePart(hit[1]) },
    { label: 'Show / hide settings…', icon: 'gear', action: () => openSettings('Show / hide') },
  ]);
});

// ================= FIT PLAYER CONTROLS TO THE REAL FREE SPACE =================
const ctrlEl = $('.ctrl'), btnRow = $('.btn-row');
// The first layout that fits wins: text labels off → smaller buttons → tiny buttons (all on one line)
// → two lines with normal buttons → two lines, smaller → (only if still too narrow) no Stop & Fade.
const FIT_STEPS = [[], ['fit-1'], ['fit-1', 'fit-s'], ['fit-1', 'fit-s', 'fit-xs'],
  ['fit-1', 'fit-3'], ['fit-1', 'fit-3', 'fit-s'], ['fit-1', 'fit-3', 'fit-s', 'fit-2']];
function fitControls() {
  const over = () => btnRow.scrollWidth > btnRow.clientWidth + 1 ||
    [...btnRow.children].some(g => g.scrollWidth > g.clientWidth + 1);
  for (const step of FIT_STEPS) {
    ctrlEl.classList.remove('fit-1', 'fit-2', 'fit-3', 'fit-s', 'fit-xs');
    ctrlEl.classList.add(...step);
    if (!over()) break;
  }
}
new ResizeObserver(() => requestAnimationFrame(fitControls)).observe(ctrlEl);
// pre-listen top line: hide the least needed parts until + and × fit (also when the time text grows)
const cueTop = $('.cue-top');
const CUE_STEPS = [[], ['cfit-1'], ['cfit-1', 'cfit-2'], ['cfit-1', 'cfit-2', 'cfit-3']];
function fitCueTop() {
  if ($('#cueRow').hidden) return;
  for (const step of CUE_STEPS) {
    cueTop.classList.remove('cfit-1', 'cfit-2', 'cfit-3');
    cueTop.classList.add(...step);
    if (cueTop.scrollWidth <= cueTop.clientWidth + 1) break;
  }
}
const cueFit = new ResizeObserver(() => requestAnimationFrame(fitCueTop));
cueFit.observe(cueTop); cueFit.observe($('#cueTime'));

// ================= HIDE / SHOW THE LIBRARY PANEL & FOLD ITS SECTIONS =================
// (In the desktop app the window also shrinks by the library's size; a browser page keeps its size,
// so here the queue simply takes the space.)
function applyPanels() {
  const L = S.layout, app = $('#app');
  app.classList.toggle('left-hidden', !!L.leftHidden);
  app.classList.toggle('folders-collapsed', !!L.foldersCollapsed);
  app.classList.toggle('results-collapsed', !!L.resultsCollapsed);
  const b = $('#libBtn');
  b.classList.toggle('on', !L.leftHidden);
  b.title = modKeys((L.leftHidden ? 'Show' : 'Hide') + ' the library panel (Ctrl+B)');
  $('#pLeft').checked = !L.leftHidden;
  $('#pFolders').checked = !L.foldersCollapsed;
  $('#pResults').checked = !L.resultsCollapsed;
  document.querySelector('[data-collapse="folders"]').title = L.foldersCollapsed ? 'Show the library folders' : 'Fold away the library folders';
  document.querySelector('[data-collapse="results"]').title = L.resultsCollapsed ? 'Show the song list' : 'Fold away the song list';
  $('#splitArrow').title = modKeys((L.leftHidden ? 'Show' : 'Hide') + ' the library panel (Ctrl+B)');
  $('#mainSplitter').title = L.leftHidden ? '' : 'Drag to resize';
  requestAnimationFrame(() => { applyLayout(); fitControls(); renderQueueRows(); });
}
function setLeftHidden(hidden, notify) {
  hidden = !!hidden;
  if (hidden === !!S.layout.leftHidden) { applyPanels(); return; }
  S.layout.leftHidden = hidden;
  applyPanels(); save();
  if (notify) toast(hidden ? 'Library panel hidden — click the arrow, “Library” or press Ctrl+B to bring it back' : 'Library panel shown');
}
function setSection(which, collapsed) {
  S.layout[which === 'folders' ? 'foldersCollapsed' : 'resultsCollapsed'] = !!collapsed;
  applyPanels(); save();
}
const toggleSection = (which) => setSection(which, !S.layout[which === 'folders' ? 'foldersCollapsed' : 'resultsCollapsed']);
$('#libBtn').onclick = () => setLeftHidden(!S.layout.leftHidden, true);
$('#libTab').onclick = () => setLeftHidden(false, false);
$('#splitArrow').onclick = (e) => { e.stopPropagation(); setLeftHidden(!S.layout.leftHidden, false); };
$('#splitArrow').addEventListener('dblclick', (e) => e.stopPropagation());   // don't reset the panel sizes
document.querySelectorAll('[data-collapse]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); toggleSection(b.dataset.collapse); }));
document.querySelectorAll('[data-collapse-title]').forEach(t => t.addEventListener('dblclick', (e) => {
  if (e.target.closest('#scopeChip')) return;
  toggleSection(t.dataset.collapseTitle);
}));
$('#pLeft').addEventListener('change', (e) => setLeftHidden(!e.target.checked));
$('#pFolders').addEventListener('change', (e) => setSection('folders', !e.target.checked));
$('#pResults').addEventListener('change', (e) => setSection('results', !e.target.checked));
// right-click a section header
document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  const hdr = e.target.closest?.('.folders-pane > .hdr, .search-pane > .hdr');
  if (!hdr || e.target.closest('button')) return;
  const which = hdr.parentElement.classList.contains('folders-pane') ? 'folders' : 'results';
  const folded = S.layout[which === 'folders' ? 'foldersCollapsed' : 'resultsCollapsed'];
  showMenu(e, [
    { label: folded ? 'Show this section' : 'Fold away this section', icon: 'chev', action: () => toggleSection(which) },
    { label: 'Hide the library panel (Ctrl+B)', icon: 'sidebar', action: () => setLeftHidden(true, true) },
  ]);
}, true);

// ================= SETTINGS › PHONE, TABLET AND COMPANION =================
// The page links (this page, the phone remote), the QR code and the remote key. Changing the key stops every
// old link and QR code (Companion and Stream Deck buttons too) — this page goes on with the new key by itself.
const qrCache = new Map();
async function qrSvg(text) {
  if (!qrCache.has(text)) { const r = await q('qr', { text }, true); if (!r.ok || !r.svg) return ''; qrCache.set(text, r.svg); }
  return qrCache.get(text);
}
function remoteUrls() {
  const r = SET.remote || {};
  const key = r.key || KEY;
  let urls = (Array.isArray(r.urls) ? r.urls : []).map((u) => {
    const url = typeof u === 'string' ? u : (u && u.url) || '';
    let host = ''; try { host = new URL(url).host; } catch {}
    return url ? { url, name: (u && u.name) || host, host } : null;
  }).filter(Boolean);
  if (!urls.length) urls = [{ url: `${location.origin}/?k=${encodeURIComponent(key)}`, name: location.host, host: location.host }];
  return { key, urls };
}
const withPath = (url, path) => { try { const u = new URL(url); u.pathname = path; return u.href; } catch { return url; } };
let remoteBigQR = false, remoteQRFor = 'phone';
async function showRemote() {
  const { key, urls } = remoteUrls();
  if ($('#remoteKeyEditRow').hidden) $('#remoteKey').textContent = key;
  const net = urls.find(u => u.url === S.remoteNet || u.host === S.remoteNet) || urls[0];
  const page = net.url, phone = withPath(page, '/phone/');
  let apiNext = withPath(page, '/api/next');
  const host = (() => { try { return new URL(page).hostname; } catch { return location.hostname; } })();
  const qrText = remoteQRFor === 'phone' ? phone : page;
  const svgText = await qrSvg(qrText);
  $('#remoteLinks').innerHTML = `
    <div class="rl rq-title"><b>Phone / tablet on the same network</b></div>
    <div class="rq-card${remoteBigQR ? ' big' : ''}">
      <button class="rq-qr" data-rq="size" title="${remoteBigQR ? 'Click for a smaller QR code' : 'Click for a bigger QR code'}">${svgText || ''}</button>
      <div class="rq-side">
        <div class="rq-hint">Scan with the phone’s camera</div>
        <span class="seg yt-seg rq-seg"><button data-rq="for-phone" class="${remoteQRFor === 'phone' ? 'on' : ''}">Phone remote</button><button data-rq="for-page" class="${remoteQRFor === 'page' ? 'on' : ''}">Full page</button></span>
        <code>${esc(qrText)}</code>
        ${urls.length > 1
          ? `<label class="rq-net">Network <select id="remoteNet">${urls.map(u => `<option value="${esc(u.url)}"${u === net ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`
          : `<div class="rq-net">Address: ${esc(net.host || net.name)}</div>`}
        <div class="rq-btns"><button data-rq="copy">Copy link</button><button data-rq="size">${remoteBigQR ? 'Smaller QR' : 'Bigger QR'}</button></div>
      </div>
    </div>
    <div class="rq-links">
      <div class="rq-link"><b>This page (PC, tablet)</b><a href="${esc(page)}" target="_blank" rel="noopener">${esc(page)}</a></div>
      <div class="rq-link"><b>Phone remote</b><a href="${esc(phone)}" target="_blank" rel="noopener">${esc(phone)}</a></div>
      <div class="rq-link"><b>Companion (Stream Deck)</b>Companion runs on this Pi too: open <a href="http://${esc(host)}:8000/" target="_blank" rel="noopener">http://${esc(host)}:8000</a>,
        add the <b style="display:inline">BK Audio Player</b> module and set host <code style="display:inline;padding:0 4px">127.0.0.1</code>, port <code style="display:inline;padding:0 4px">${esc(SET.remote?.port || location.port || 8080)}</code> and the remote key.
        <span class="sub">Or use a “Generic HTTP” button with:</span><code>${esc(apiNext)}</code>
        <span class="sub">Replace <i>next</i> with playpause, prev, stop, fade, volup, voldown, mute, loop, shuffle or stopeach.</span></div>
    </div>`;
}
$('#remoteInfo').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-rq]'); if (!b) return;
  const a = b.dataset.rq;
  if (a === 'size') { remoteBigQR = !remoteBigQR; showRemote(); }
  if (a === 'for-phone' || a === 'for-page') { remoteQRFor = a.slice(4); showRemote(); }
  if (a === 'copy') {
    const { urls } = remoteUrls();
    const net = urls.find(u => u.url === S.remoteNet || u.host === S.remoteNet) || urls[0];
    const link = remoteQRFor === 'phone' ? withPath(net.url, '/phone/') : net.url;
    toast((await copyText(link)) ? 'Link copied — paste it on the phone, or scan the QR code' : 'Couldn’t copy — select the link and copy it');
  }
});
$('#remoteInfo').addEventListener('change', (e) => { if (e.target.id === 'remoteNet') { S.remoteNet = e.target.value; save(); showRemote(); } });
// ---- your own remote key ----
const KEY_NOTE = '4 to 20 letters or numbers. Saving a new key stops all old links and QR codes (Companion and Stream Deck buttons too) — scan the new QR code on each phone.';
function keyEditing(on) {
  $('#remoteKeyView').hidden = on; $('#remoteKeyEditRow').hidden = !on;
  const note = $('#remoteKeyNote'); note.hidden = !on; note.textContent = KEY_NOTE; note.classList.remove('warn');
  if (on) { const i = $('#remoteKeyInput'); i.value = SET.remote?.key || KEY; setTimeout(() => { i.focus(); i.select(); }, 30); }
}
async function changeKey(params) {
  const r = await q('remoteKey', params, true);
  if (!r.ok || !r.key) return r;
  rememberKey(r.key);                     // this page goes on with the new key
  SET.remote = { ...(SET.remote || {}), key: r.key, urls: r.urls || SET.remote?.urls || [] };
  qrCache.clear();
  connect();
  showRemote();
  return r;
}
async function saveKey() {
  const v = $('#remoteKeyInput').value.trim(), note = $('#remoteKeyNote');
  const bad = (msg) => { note.textContent = msg; note.classList.add('warn'); $('#remoteKeyInput').focus(); };
  if (!/^[A-Za-z0-9]{4,20}$/.test(v)) return bad('Use 4 to 20 letters or numbers (no spaces or other signs).');
  if (v === (SET.remote?.key || KEY)) { keyEditing(false); return; }
  const r = await changeKey({ key: v });
  if (!r.ok) return bad(r.error || 'Couldn’t change the key');
  keyEditing(false);
  toast('Remote key saved — scan the new QR code on each phone');
}
$('#remoteKeyEdit').onclick = () => keyEditing(true);
$('#remoteKeyCancel').onclick = () => keyEditing(false);
$('#remoteKeySave').onclick = saveKey;
$('#remoteKeyInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveKey(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keyEditing(false); }   // don't close Settings
});
$('#remoteNewKey').onclick = async () => {
  const sure = await confirmBox({ message: 'Make a new random remote key?', ok: 'New key',
    detail: 'All old links and QR codes stop working (Companion and Stream Deck buttons too). This page goes on with the new key; scan the new QR code on each phone.' });
  if (!sure) return;
  const r = await changeKey({ newKey: true });
  if (r.ok) toast('New remote key — scan the new QR code on each phone');
  else toast(r.error || 'Couldn’t change the key', true);
};
// the "key changed" page: try a key typed by hand
async function tryKey() {
  const v = $('#kgKey').value.trim(); if (!v) return;
  const r = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': v } }).catch(() => null);
  if (!r) { toast('Not connected to the Pi', true); return; }
  if (r.status === 403) { toast('That key doesn’t work', true); $('#kgKey').select(); return; }
  rememberKey(v);
  location.reload();
}
$('#kgTry').onclick = tryKey;
$('#kgKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryKey(); });

// ================= SETTINGS › PENDRIVES AND NAS =================
let STO = null;
const loadStorage = loader(async () => {
  seen.sv = ST.sv;
  const r = await q('storage', {}, true);
  if (!r.ok) { if (!STO) for (const id of ['storageLocal', 'storageDrives', 'storageNas']) document.getElementById(id).textContent = 'Couldn’t read storage on the Pi.'; return; }
  STO = r;
  renderStorage();
});
const spaceText = (free, size) => (size ? `${fmtBytes(free)} free of ${fmtBytes(size)}` : free ? `${fmtBytes(free)} free` : '');
function renderStorage() {
  const r = STO || {};
  const libBtn = (p) => p && !inLibrary(p) ? `<button data-st="lib" data-p="${esc(p)}" title="Add this place to the library">Add to library</button>` : '';
  const nasParts = [];
  $('#storageLocal').replaceChildren();
  if (r.music) {
    $('#storageLocal').innerHTML = `<div class="pi-item"><i data-icon="note">${svg('note')}</i><div class="t"><div>Pi music folder</div>
      <div class="sub">${esc(r.music.path || '')}${r.music.size || r.music.free ? ' · ' + spaceText(r.music.free, r.music.size) : ''}</div></div>
      <div class="btns">${libBtn(r.music.path)}</div></div>`;
  }
  const drives = r.drives || [];
  $('#storageDrives').innerHTML = drives.length ? drives.map(d => `<div class="pi-item"><i data-icon="usb">${svg('usb')}</i><div class="t"><div>${esc(d.label || d.name || folderName(d.path))}</div>
      <div class="sub">${esc(d.path || '')}${d.fs ? ' · ' + esc(d.fs) : ''}${d.size || d.free ? ' · ' + spaceText(d.free, d.size) : ''}</div></div>
      <div class="btns">${libBtn(d.path)}<button data-st="eject" data-p="${esc(d.path)}" data-n="${esc(d.label || d.name || '')}" title="Stop using it, so it can be unplugged safely">${icon('eject')} Safely remove</button></div></div>`).join('')
    : `<div class="sub">No pendrive connected. Plug one into the Pi — it shows up here by itself.</div>`;
  const nas = r.nas || [];
  nasParts.push(nas.length ? nas.map(n => `<div class="pi-item ${n.connected ? '' : 'bad'}"><i data-icon="nas">${svg('nas')}</i><div class="t"><div>${esc(n.name || n.share || n.host)}</div>
      <div class="sub">${esc(n.type === 'nfs' ? `${n.host}:${n.share}` : `//${n.host}/${n.share}`)} · ${String(n.type || 'smb').toUpperCase()}${n.guest ? ' · guest' : n.user ? ' · ' + esc(n.user) : ''}</div>
      <div class="sub">${n.connected ? '<span class="ok">Connected</span>' + (n.path ? ' · ' + esc(n.path) : '') : `<span class="err">Not connected${n.error ? ': ' + esc(n.error) : ''}</span>`}</div></div>
      <div class="btns">${n.connected ? libBtn(n.path) : `<button data-st="retry" data-id="${esc(n.id)}">Retry</button>`}<button data-st="nasrm" data-id="${esc(n.id)}" data-n="${esc(n.name || n.host)}">Remove</button></div></div>`).join('')
    : `<div class="sub">No NAS added yet — add one below.</div>`);
  if (r.pending && r.pending.count) {
    nasParts.push(`<div class="pi-warn">${r.pending.count} file${r.pending.count === 1 ? '' : 's'}${r.pending.bytes ? ` (${fmtBytes(r.pending.bytes)})` : ''} waiting on the Pi to move to the NAS — they move by themselves when the NAS can be reached.</div>`);
  }
  $('#storageNas').innerHTML = nasParts.join('');
}
$('#storageMenu').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-st]'); if (!b) return;
  const a = b.dataset.st;
  if (a === 'lib') { await addLibraryFolder(b.dataset.p); renderStorage(); }
  if (a === 'eject') { b.disabled = true; const r = await q('driveEject', { path: b.dataset.p }, { okMsg: `“${b.dataset.n || 'The pendrive'}” can be unplugged now` }); b.disabled = false; if (r.ok) loadStorage(); }
  if (a === 'retry') { b.disabled = true; await q('nasRetry', { id: b.dataset.id }, { okMsg: 'Trying to connect again…' }); loadStorage(); }
  if (a === 'nasrm') {
    const sure = await confirmBox({ message: `Disconnect and forget “${b.dataset.n}”?`, ok: 'Remove', danger: true,
      detail: 'Its folders leave the library and its saved password is deleted from the Pi. The files on the NAS are not touched.' });
    if (!sure) return;
    const r = await q('nasRemove', { id: b.dataset.id }, { okMsg: `“${b.dataset.n}” removed` });
    if (r.ok) loadStorage();
  }
});
// ---- add a NAS ----
let nasType = 'smb';
function syncNasForm() {
  $('#nasForm').classList.toggle('nfs', nasType === 'nfs');
  $('#nasForm').classList.toggle('guest', $('#nasGuest').checked);
  $('#nasUser').disabled = $('#nasPass').disabled = $('#nasGuest').checked;
  $('#nasType').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === nasType));
}
$('#nasType').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { nasType = b.dataset.v; syncNasForm(); } });
$('#nasGuest').addEventListener('change', syncNasForm);
$('#nasFind').onclick = async () => {
  const b = $('#nasFind'); b.disabled = true; $('#nasFindNote').textContent = 'Looking…';
  const r = await q('nasDiscover', {}, true);
  b.disabled = false;
  const items = r.ok ? (r.items || []) : [];
  $('#nasFindNote').textContent = !r.ok ? (r.error || 'Couldn’t look on the network') : items.length ? `Found ${items.length} — click one` : 'Nothing found — type the address below';
  $('#nasFound').hidden = !items.length;
  $('#nasFound').innerHTML = items.map((it, i) => `<button data-i="${i}" title="${esc(it.host)}">${esc(it.name || it.host)}${it.name && it.name !== it.host ? `<small>${esc(it.host)}</small>` : ''}</button>`).join('');
  $('#nasFound').onclick = (e) => {
    const x = e.target.closest('[data-i]'); if (!x) return;
    const it = items[+x.dataset.i];
    $('#nasHost').value = it.host;
    if (it.kind === 'nfs') { nasType = 'nfs'; syncNasForm(); } else if (it.kind === 'smb') { nasType = 'smb'; syncNasForm(); }
    if (!$('#nasName').value) $('#nasName').value = it.name || '';
    $('#nasShare').focus();
  };
};
$('#nasListShares').onclick = async () => {
  const host = $('#nasHost').value.trim();
  if (!host) { toast('Type the address of the NAS first'); $('#nasHost').focus(); return; }
  const guest = $('#nasGuest').checked;
  const p = { host, guest };
  if (!guest && nasType === 'smb') { p.user = $('#nasUser').value.trim(); p.password = $('#nasPass').value; }
  const b = $('#nasListShares'); b.disabled = true;
  const r = await q('nasShares', p, true);
  b.disabled = false;
  const items = r.ok ? (r.items || []) : [];
  if (!r.ok) toast(r.error || 'Couldn’t ask the NAS for its shares', true);
  else if (!items.length) toast('The NAS shows no shares — type the share name');
  $('#nasShareList').hidden = !items.length;
  $('#nasShareList').innerHTML = items.map((s, i) => `<button data-i="${i}" title="${esc(s.comment || '')}">${esc(s.name)}${s.comment ? `<small>${esc(s.comment)}</small>` : ''}</button>`).join('');
  $('#nasShareList').onclick = (e) => { const x = e.target.closest('[data-i]'); if (x) { $('#nasShare').value = items[+x.dataset.i].name; } };
};
$('#nasAddBtn').onclick = async () => {
  const host = $('#nasHost').value.trim(), share = $('#nasShare').value.trim().replace(/^[\\/]+/, '');
  if (!host) { toast('Type the address of the NAS'); $('#nasHost').focus(); return; }
  if (!share) { toast('Type the name of the share (or press “List shares”)'); $('#nasShare').focus(); return; }
  const guest = $('#nasGuest').checked;
  const p = { type: nasType, host, share, name: $('#nasName').value.trim() || undefined, addToLibrary: $('#nasLib').checked };
  if (nasType === 'smb') {
    p.guest = guest;
    if (!guest) { p.user = $('#nasUser').value.trim(); p.password = $('#nasPass').value; }
  }
  const b = $('#nasAddBtn'); b.disabled = true; b.textContent = 'Connecting…';
  const r = await q('nasAdd', p, { okMsg: `Connected to ${share} on ${host}` });
  b.disabled = false; b.textContent = 'Connect';
  $('#nasPass').value = '';                       // never kept in the page
  if (r.ok) {
    ['#nasHost', '#nasShare', '#nasUser', '#nasName'].forEach(s => { $(s).value = ''; });
    $('#nasFound').hidden = $('#nasShareList').hidden = true;
    $('#nasFindNote').textContent = '';
    loadStorage(); loadLibrary();
  }
};
syncNasForm();

// ================= SETTINGS › THIS PI =================
let SYS = null;
async function loadSystem() {
  const r = await q('system', {}, true);
  if (!r.ok) { if (!SYS) $('#piBox').innerHTML = `<div class="sub">Couldn’t read the Pi’s details.</div>`; return; }
  SYS = r;
  renderSystem();
}
function upTime(s) {
  s = +s || 0; const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} day${d === 1 ? '' : 's'} ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
function renderSystem() {
  const r = SYS || {}, u = r.update || {};
  const facts = [
    ['Version', `BK Audio Player ${esc(r.version || ST.version || '')}${u.available && u.latest ? ` — <b>${esc(u.latest)} is available</b>` : u.checked ? ' — the newest version' : ''}`],
    // the player's own name: shown at the top of the pages and in the browser tab (several players on one network)
    ['Name', `<span class="pi-name"><input id="piName" maxlength="40" spellcheck="false" value="${esc(r.playerName || '')}" placeholder="${esc(r.hostname || ST.hostname || '')}" title="This player’s own name — at the top of the page, in the browser tab and on the phone remote"><button id="piNameSave">Save</button></span>
      <span class="sub pi-name-note">Empty: the Pi’s network name${r.hostname ? ` (${esc(r.hostname)})` : ''}. Shown at the top of the page, in the browser tab and on the phone remote — to tell the players on one network apart.</span>`],
    ['Address', esc((r.ips || []).join(', '))],
    r.temp !== undefined && r.temp !== null && ['Temperature', `${esc(Math.round(+r.temp))} °C${+r.temp >= 80 ? ' — <span class="err">very hot</span>' : ''}`],
    r.memory && ['Memory', spaceText(r.memory.free, r.memory.total)],
    r.disk && ['Memory card', spaceText(r.disk.free, r.disk.size)],
    r.uptime && ['Running for', upTime(r.uptime)],
    ...clockFacts(r.clock),
    (r.mpv || r.node) && ['Programs', [r.mpv && 'mpv ' + esc(r.mpv), r.node && 'Node.js ' + esc(r.node)].filter(Boolean).join(' · ')],
  ].filter(Boolean);
  $('#piBox').innerHTML = `<div class="pi-facts">${facts.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;
  tickPiClock();
  // no internet time: the clock can be set from this device
  $('#piTimeSet').hidden = !(r.clock && r.clock.available && !r.clock.synced);
  $('#piInstallBtn').hidden = !u.available;
  $('#piInstallBtn').textContent = u.latest ? `Install ${u.latest}` : 'Install update';
  const pill = $('#updateBtn');
  pill.hidden = !u.available;
  pill.textContent = u.latest ? `Update to ${u.latest}` : 'Update available';
  pill.title = `BK Audio Player ${u.latest || ''} is out for the Pi. Click to install it (the player restarts).`;
  $('#piAutoChk').checked = u.auto !== false;
  $('#piAutoNote').textContent = autoUpdateText(u);
}
// the line under "Update automatically": the last look, what it did, or what went wrong
function autoUpdateText(u) {
  const when = (t) => {
    const d = new Date(t), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
    const day = d.toDateString() === now.toDateString() ? 'today' : d.toDateString() === y.toDateString() ? 'yesterday' : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
    return `${day} at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  };
  if (u.auto === false) return 'Updates only when you press “Check for updates”';
  if (u.autoError) return `The last automatic update didn’t work: ${u.autoError}`;
  if (u.available) return `${u.latest} is ready — it installs by itself when nothing is playing`;
  const l = u.autoLast, bits = [u.checked ? `Last checked ${when(u.checked)} — the newest version` : 'Not checked yet — it checks a few minutes after the Pi starts, then every day'];
  if (l && l.ok) bits.push(`it updated itself to ${l.to} ${when(l.at)}`);
  return bits.join(' · ');
}
$('#piAutoChk').addEventListener('change', async (e) => {
  const r = await q('updateAuto', { on: e.target.checked }, true);
  if (!r.ok) { e.target.checked = !e.target.checked; toast(r.error || 'Couldn’t save', true); return; }
  toast(r.msg); loadSystem();
});
// ---- the player's own name (This Pi › Name) ----
async function savePlayerName() {
  const i = $('#piName'); if (!i) return;
  const r = await q('playerName', { name: i.value });
  if (r.ok) { ST.name = r.name; updateTopBar(); showNowPlaying(); loadSystem(); }
}
$('#piBox').addEventListener('click', (e) => { if (e.target.closest('#piNameSave')) savePlayerName(); });
$('#piBox').addEventListener('keydown', (e) => { if (e.target.id === 'piName' && e.key === 'Enter') { e.preventDefault(); savePlayerName(); } });
$('#piBox').addEventListener('input', (e) => { if (e.target.id === 'piName') $('#piNameSave')?.classList.toggle('primary', e.target.value.trim() !== ((SYS && SYS.playerName) || '')); });
// ---- the Pi's date and time: shown live (the Pi's clock and time zone, not this computer's) ----
let piClockOff = 0, piClockTz = '', piClockTimer = null;
function clockFacts(c) {
  if (!c) return [];
  piClockOff = c.now - Date.now(); piClockTz = c.tz || '';
  const out = [['Date and time', `<span id="piClock" class="pi-clock"></span>${c.tz ? ` <span class="sub">${esc(c.tz)}<span id="piClockOff"></span></span>` : ''}`]];
  if (!c.available) return out;
  const last = c.lastSync ? new Date(c.lastSync).toLocaleString([], { timeZone: tzOk(c.tz), dateStyle: 'medium', timeStyle: 'short' }) : '';
  out.push(['Time sync', !c.ntp ? '<span class="err">Internet time is off</span> — press Sync time now'
    : c.synced ? `<span class="se-where pi">Synchronized</span> with internet time${c.server ? ` · ${esc(c.server)}` : ''}${last ? ` · last ${esc(last)}` : ''}`
    : c.manual ? '<span class="se-where wait">Set by hand</span> from a phone / computer (no internet time) — internet time takes over when the internet comes'
    : '<span class="se-where wait">Not synchronized</span> — is the internet connected? The schedules go by this clock. No internet: Set the time from this device'] );
  if (c.rtc && c.battery == null) {
    const chip = /ds1307|ds3231/i.test(c.rtcName || '') ? 'DS3231 / DS1307 (I2C)' : c.rtcName || 'Hardware clock';
    out.push(['Hardware clock', `${esc(chip)} - ${c.rtcOk ? 'time is set' : 'time unavailable or unset'}. Battery voltage unavailable.`]);
  } else if (c.rtc) out.push(['Clock battery', c.battery >= 1.5
    ? `${esc(c.battery.toFixed(2))} V — keeps the time while the Pi is off`
    : 'none — after a power cut the time comes from the internet']);
  return out;
}
function tzOk(tz) { try { if (tz) { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } } catch {} return undefined; }
function tickPiClock() {
  clearInterval(piClockTimer);
  const show = () => {
    const el = $('#piClock'); if (!el) { clearInterval(piClockTimer); return; }
    if ($('#settingsModal').hidden) return;
    const d = new Date(Date.now() + piClockOff), tz = tzOk(piClockTz);
    el.textContent = d.toLocaleString([], { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const off = $('#piClockOff');
    if (off && tz) { try { const p = new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(d).find(x => x.type === 'timeZoneName'); off.textContent = p ? ` (${p.value.replace('GMT', 'UTC')})` : ''; } catch {} }
  };
  show(); piClockTimer = setInterval(show, 1000);
}
$('#piTimeCheck').onclick = async () => { await loadSystem(); toast('Read the Pi\'s date and time again'); };
// ---- no internet time: the Pi doesn't know today's date — set its clock from this computer / phone ----
// (a bar at the top while the Pi waits for the time; "Later" hides it on this page)
let clockLater = false, clockBarTimer = null;
const devTime = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
async function setPiTime(btn) {
  if (btn) btn.disabled = true;
  const r = await q('timeSet', { now: Date.now() });
  if (btn) btn.disabled = false;
  if (r.ok && !$('#settingsModal').hidden) loadSystem();
  return r;
}
function clockBar() {
  const bar = $('#clockBar'), show = !!ST.clockWait && !clockLater;
  bar.hidden = !show;
  if (!show) { clearInterval(clockBarTimer); clockBarTimer = null; return; }
  if (!bar.firstChild) {
    bar.innerHTML = `<span><b>The Pi doesn’t know today’s date</b> (no internet time) — the TV’s picture of the day and the schedules need it.</span>
      <span>This device: <b class="cb-time"></b></span><button class="cb-set">Set the Pi’s clock to this</button><button class="cb-later">Later</button>`;
  }
  const paint = () => { const t = bar.querySelector('.cb-time'); if (t) t.textContent = devTime(); };
  paint();
  if (!clockBarTimer) clockBarTimer = setInterval(paint, 5000);
}
$('#clockBar').addEventListener('click', (e) => {
  if (e.target.closest('.cb-later')) { clockLater = true; clockBar(); return; }
  const b = e.target.closest('.cb-set'); if (b) setPiTime(b);
});
$('#piTimeSet').onclick = () => setPiTime($('#piTimeSet'));
$('#piTimeSync').onclick = async () => {
  const b = $('#piTimeSync'); b.disabled = true; b.textContent = 'Syncing…';
  await q('timeSync', {});
  b.disabled = false; b.textContent = 'Sync time now';
  loadSystem();
};
$('#piCheckBtn').onclick = async () => {
  const b = $('#piCheckBtn'); b.disabled = true; b.textContent = 'Checking…';
  const r = await q('updateCheck', {}, true);
  b.disabled = false; b.textContent = 'Check for updates';
  if (!r.ok) { toast(`Couldn’t check for updates: ${r.error || 'failed'}`, true); return; }
  await loadSystem();
  const u = SYS?.update || {};
  if (!r.msg) toast(u.available ? `BK Audio Player ${u.latest || ''} is available` : 'This is the newest version');
  else toast(r.msg);
};
async function installUpdate() {
  const u = SYS?.update || {};
  const sure = await confirmBox({ message: `Install BK Audio Player ${u.latest || 'update'} on the Pi?`, ok: 'Install',
    detail: 'The player restarts and the music stops for a moment. Your queue, library, playlists and settings are kept. This page reconnects by itself.' });
  if (!sure) return;
  q('updateInstall', {}, { okMsg: 'Installing the update — the player restarts' });
}
$('#piInstallBtn').onclick = installUpdate;
$('#updateBtn').onclick = installUpdate;
$('#piRestartBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Restart the player?', ok: 'Restart', detail: 'The music stops for a moment; the queue and settings are kept. This page reconnects by itself.' }))) return;
  q('restartPlayer', {}, { okMsg: 'Restarting the player…' });
};
$('#piRebootBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Reboot the Pi?', ok: 'Reboot', danger: true, detail: 'The music stops and the Pi starts again — that takes about a minute. This page reconnects by itself.' }))) return;
  q('reboot', {}, { okMsg: 'The Pi is restarting…' });
};
$('#piShutdownBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Shut down the Pi?', ok: 'Shut down', danger: true,
    detail: 'The music stops and the Pi switches off. To start it again, unplug its power and plug it back in. Wait until its green light stops blinking before you unplug it.' }))) return;
  q('shutdown', {}, { okMsg: 'The Pi is shutting down…' });
};

// ================= ADD FROM YOUTUBE =================
// ---- links: watch / youtu.be / shorts / live / embed links, and playlist pages ----
function parseYouTube(text) {
  const out = [], seenL = new Set();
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
      if (v && /^[\w-]{11}$/.test(v)) it = { kind: 'video', id: v };               // a video (even if opened from a playlist)
      else if (pm) it = { kind: 'video', id: pm[1] };
      else if (list && /^\/playlist/i.test(u.pathname) && /^[\w-]+$/.test(list)) it = { kind: 'list', id: list };
      else if (liveLinkOf(raw)) it = { kind: 'chlive', id: liveLinkOf(raw) };       // a channel's live page: what it streams now
    }
    if (it && !seenL.has(it.kind + it.id)) { seenL.add(it.kind + it.id); out.push(it); }
  }
  return out;
}
const ytRows = [];          // { k, link, kind, id, state: loading | ok | error, items, playlist, error, mode, p }
let ytKey = 0;
function openYT(prefill) {
  setSelect($('#ytQuality2'), SET.ytQuality);
  setSelect($('#ytWhereSel'), SET.ytWhere);
  $('#ytWhere').textContent = SET.ytFolder ? `Downloads are saved on the Pi in: ${SET.ytFolder}` : '';
  if (prefill) ytAddLinks(prefill);
  renderYtList(); loadYtJobs();
  if ($('#ytModal').hidden) openModal('#ytModal');
  setTimeout(() => $('#ytInput').focus(), 60);
}
const closeYT = () => closeModal($('#ytModal'));
// ---- status: what is being downloaded / saved on the Pi, and how it went ----
let ytJobList = [];   // { id, title, mode, state: waiting | saving | done | error | moving, pct, file, error }
let ytToolState = null;
async function loadYtJobs() {
  const r = await q('ytJobs', {}, true);
  if (!r.ok) return;
  ytJobList = (r.items || []).map(j => ({ ...j }));
  ytToolState = r.tool || null;
  renderYtJobs();
}
function onYtEvent(ev) {
  if (!ev) return;
  if (ev.id === 'tool' || ev.kind === 'tool') {   // the YouTube tool being fetched (first time only)
    ytToolState = ev.state === 'done' || ev.done ? null : { pct: ev.pct || 0 };
    renderYtJobs(); return;
  }
  if (!ev.id) return;
  let j = ytJobList.find(x => x.id === ev.id && x.state !== 'done' && x.state !== 'error') || ytJobList.find(x => x.id === ev.id);
  if (!j) { j = { id: ev.id }; ytJobList.push(j); }
  Object.assign(j, ev);
  const vid = ytIdOf(ev.id) || ev.id;
  if (j.state === 'saving' || j.state === 'waiting') setYtState(vid, { saving: j.pct || 0 });
  else if (j.state === 'error') setYtState(vid, { error: 'not saved: ' + (j.error || 'failed') });
  else setYtState(vid, null);
  renderYtJobs();
}
function setYtState(id, st) {
  if (st) ytState.set(id, st); else ytState.delete(id);
  // update just those rows (redrawing the whole queue would swallow clicks while downloads report progress)
  qList.querySelectorAll('.q').forEach(row => {
    const t = Q[+row.dataset.i];
    if (t && isYt(t) && ytIdOf(t.path) === id) { const sub = row.querySelector('.sub'); if (sub) sub.innerHTML = queueSub(t); }
  });
}
function renderYtJobs() {
  const box = $('#ytStatusBox');
  const show = ytJobList.length || ytToolState;
  box.hidden = !show;
  if (!show) return;
  const n = (st) => ytJobList.filter(j => j.state === st).length;
  const active = n('waiting') + n('saving') + n('moving');
  $('#ytStatusTitle').textContent = 'Status · ' + [active && `${active} in progress`, n('done') && `${n('done')} saved`, n('error') && `${n('error')} failed`].filter(Boolean).join(', ');
  const fmtName = SET.ytQuality === 'original' ? 'M4A' : 'MP3';
  const rows = [];
  if (ytToolState) rows.push(`<div class="yt-job tool"><span class="ic">◌</span><div class="t"><div>Getting the YouTube tool (first time only)</div><div class="sub">${ytToolState.pct || 0}%</div></div><div class="bar"><i style="width:${ytToolState.pct || 0}%"></i></div></div>`);
  for (const j of ytJobList.slice().reverse()) {
    const ic = { waiting: '…', saving: '◌', moving: '◌', done: '✓', error: '✕' }[j.state] || '…';
    const sub = j.state === 'waiting' ? 'Waiting…'
      : j.state === 'saving' ? `Saving as ${fmtName}… ${j.pct || 0}%`
      : j.state === 'moving' ? 'Waiting to move to the NAS…'
      : j.state === 'done' ? `Saved — ${j.file ? String(j.file).split(/[\\/]/).pop() : ''}${j.mode === 'download' ? ' (in the queue)' : ''}`
      : `Not saved: ${j.error || 'failed'}`;
    const cls = j.state === 'moving' ? 'saving' : j.state;
    rows.push(`<div class="yt-job ${esc(cls)}" title="${esc(j.file || '')}"><span class="ic">${ic}</span><div class="t"><div>${esc(j.title || 'YouTube video')}</div><div class="sub">${esc(sub)}</div></div><div class="bar"><i style="width:${+j.pct || 0}%"></i></div></div>`);
  }
  $('#ytJobs').innerHTML = rows.join('');
}
$('#ytClearDone').onclick = async () => {
  ytJobList = ytJobList.filter(j => j.state !== 'done' && j.state !== 'error'); renderYtJobs();
  await q('ytClearDone', {}, true);
};
function ytAddLinks(text) {
  const links = parseYouTube(text);
  let added = 0;
  for (const l of links) {
    if (ytRows.some(r => r.kind === l.kind && r.id === l.id)) continue;
    const link = l.kind === 'video' ? 'https://www.youtube.com/watch?v=' + l.id : l.kind === 'chlive' ? l.id : 'https://www.youtube.com/playlist?list=' + l.id;
    const row = { k: ++ytKey, link, kind: l.kind, id: l.id, state: 'loading', items: [], mode: SET.ytMode || 'stream' };
    row.p = q('ytResolve', { text: link }, true).then((r) => {
      const it = r && r.ok && (r.items || [])[0];
      const items = ((it && it.items) || []).filter(v => !v.unavailable);
      const playable = items.filter(v => !v.upcoming);       // live streams play on the Pi (Stream only)
      if (!it || it.error || !items.length) { row.state = 'error'; row.error = (it && it.error) || (r && r.error) || 'Could not read this link'; }
      else if (!playable.length) { row.state = 'error'; row.error = 'This live stream has not started yet'; }
      else {
        row.state = 'ok'; row.items = playable; row.playlist = l.kind === 'list' ? (it.playlist || 'YouTube playlist') : '';
        row.live = !row.playlist && playable.every(v => v.live);
        if (row.live) row.mode = 'stream';
      }
    }).catch(() => { row.state = 'error'; row.error = 'Could not read this link'; }).finally(renderYtList);
    ytRows.push(row); added++;
  }
  if (links.length && !added) toast('Already in the list');
  else if (!links.length && String(text || '').trim()) toast('That doesn\'t look like a YouTube link');
  renderYtList();
  return added;
}
const ytVideosIn = (r) => (r.state === 'ok' ? r.items.length : r.state === 'loading' ? 1 : 0);
function renderYtList() {
  const el = $('#ytList');
  if (!ytRows.length) {
    el.innerHTML = `<div class="empty">Paste one or more YouTube links above and press <b>Add</b>.<br>Keep pasting to add more — videos, Shorts and whole playlists.</div>`;
  } else {
    el.innerHTML = ytRows.map((r) => {
      const thumbId = r.kind === 'video' ? r.id : (r.items[0] && r.items[0].id);
      const first = r.items[0];
      const title = r.state === 'ok' ? (r.playlist || (first && first.title) || r.link) : r.link.replace(/^https?:\/\/(www\.)?/, '');
      const sub = r.state === 'loading' ? 'Reading the link…' : r.state === 'error' ? r.error
        : r.playlist ? `Playlist · ${r.items.length} video${r.items.length === 1 ? '' : 's'}`
        : r.live ? `● LIVE · ${(first && first.channel) || 'YouTube'} · streams only`
        : [(first && first.channel) || 'YouTube video', first && first.duration ? fmtTime(first.duration) : ''].filter(Boolean).join(' · ');
      return `<div class="yt-row ${r.state}" data-k="${r.k}" title="${esc(r.link)}">
        <span class="thumb">${thumbId ? `<img src="https://i.ytimg.com/vi/${esc(thumbId)}/mqdefault.jpg" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}${r.playlist ? '<span class="tdur">☰ ' + r.items.length + '</span>' : ''}</span>
        <div class="t"><div>${esc(title)}</div><div class="sub">${esc(sub)}</div></div>
        ${r.state === 'error' ? '' : `<span class="seg yt-seg">${(r.live ? [['stream', 'Stream']] : [['stream', 'Stream'], ['download', 'Download'], ['save', 'Save only']]).map(([m, l]) => `<button data-m="${m}" class="${r.mode === m ? 'on' : ''}">${l}</button>`).join('')}</span>`}
        <button class="icon-btn small" data-act="rm" title="Remove from the list">${icon('x')}</button>
      </div>`;
    }).join('');
  }
  const ok = ytRows.filter(r => r.state !== 'error');
  const vids = ok.reduce((n, r) => n + ytVideosIn(r), 0);
  const loading = ytRows.some(r => r.state === 'loading');
  const nDl = ok.filter(r => r.mode === 'download').length, nSv = ok.filter(r => r.mode === 'save').length, nSt = ok.length - nDl - nSv;
  $('#ytCount').textContent = !ytRows.length ? 'No videos yet'
    : `${ytRows.length} link${ytRows.length === 1 ? '' : 's'} · ${vids} video${vids === 1 ? '' : 's'}${loading ? ' (reading…)' : ''}` +
      (ok.length ? ' · ' + [`${nSt} stream`, `${nDl} download`, nSv && `${nSv} save only`].filter(Boolean).join(', ') : '');
  $('#ytSetAll').querySelectorAll('button').forEach(b => b.classList.toggle('on', ok.length > 0 && ok.every(r => r.mode === b.dataset.m)));
  const go = $('#ytGoBtn');
  go.disabled = !ok.length;
  const qv = ok.filter(r => r.mode !== 'save').reduce((n, r) => n + ytVideosIn(r), 0), sv = vids - qv;
  const vs = (n) => `${n} video${n === 1 ? '' : 's'}`;
  go.textContent = !ok.length ? 'Add to queue' : !sv ? `Add ${vs(qv)} to the queue` : !qv ? `Save ${vs(sv)}` : `Add ${qv} to the queue · save ${sv}`;
  $('#ytCancelBtn').textContent = ytRows.length ? 'Cancel' : 'Close';
}
async function ytAddAll() {
  if (!ytRows.some(r => r.state !== 'error')) { toast('Add a YouTube link first'); return; }
  const go = $('#ytGoBtn');
  if (ytRows.some(r => r.state === 'loading')) { go.textContent = 'Reading links…'; go.disabled = true; await Promise.all(ytRows.map(r => r.p)); }
  const rows = ytRows.filter(r => r.state === 'ok');
  if (!rows.length) { renderYtList(); toast('None of those links could be read'); return; }
  const where = $('#ytWhereSel').value;
  const saving = rows.some(r => r.mode !== 'stream');
  go.disabled = true;
  const r = await q('ytAdd', { rows: rows.map(x => ({ mode: x.mode, ids: x.items.map(v => v.id) })), where });
  if (!r.ok) { renderYtList(); return; }
  ytRows.length = 0;
  // downloads: keep the window open so their status can be followed; only streaming: close it
  if (saving) { renderYtList(); loadYtJobs(); } else { renderYtList(); closeYT(); }
}
$('#ytBtn').onclick = () => openYT();
$('#ytAddLinkBtn').onclick = () => { const v = $('#ytInput').value; ytAddLinks(v); if (parseYouTube(v).length) $('#ytInput').value = ''; $('#ytInput').focus(); };
$('#ytInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ytAddAll(); return; }
  if (e.key === 'Enter') { e.preventDefault(); $('#ytAddLinkBtn').click(); }
});
// pasting into the box adds the links straight away (many at once is fine)
$('#ytInput').addEventListener('paste', (e) => {
  const txt = e.clipboardData?.getData('text') || '';
  if (parseYouTube(txt).length) { e.preventDefault(); e.stopPropagation(); ytAddLinks(txt); $('#ytInput').value = ''; }
});
$('#ytList').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('bad'); }, true);
$('#ytList').addEventListener('click', (e) => {
  const rowEl = e.target.closest('.yt-row'); if (!rowEl) return;
  const i = ytRows.findIndex(r => r.k === +rowEl.dataset.k); if (i < 0) return;
  const b = e.target.closest('button');
  if (b && b.dataset.act === 'rm') { ytRows.splice(i, 1); renderYtList(); return; }
  if (b && b.dataset.m) { ytRows[i].mode = b.dataset.m; renderYtList(); }
});
$('#ytSetAll').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-m]'); if (!b) return;
  SET.ytMode = b.dataset.m; ytRows.forEach(r => { r.mode = r.live ? 'stream' : SET.ytMode; }); renderYtList();   // a live stream can only be streamed
  setOpt('ytMode', SET.ytMode, true);
});
$('#ytClearList').onclick = () => { ytRows.length = 0; renderYtList(); };
$('#ytGoBtn').onclick = ytAddAll;
$('#ytWhereSel').addEventListener('change', (e) => { SET.ytWhere = e.target.value; setOpt('ytWhere', e.target.value, true); });
$('#ytModal').addEventListener('keydown', (e) => { if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); ytAddAll(); } });
// "Save sound" for YouTube songs (an MP3 / M4A file in the save folder on the Pi)
function saveYouTube(tracks) {
  const paths = [...new Set(tracks.filter(isYt).map(t => t.path))];
  if (!paths.length) return;
  for (const p of paths) setYtState(ytIdOf(p), { saving: 0 });
  q('ytSave', { paths }, { okMsg: `Saving the sound of ${paths.length === 1 ? '1 YouTube song' : paths.length + ' YouTube songs'}…` });
}
// ---- Ctrl+V anywhere on the page (not while typing in a box) ----
document.addEventListener('paste', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const txt = e.clipboardData?.getData('text') || '';
  if (!parseYouTube(txt).length) return;
  e.preventDefault();
  if (!$('#ytModal').hidden) ytAddLinks(txt); else openYT(txt);
});

// ================= UPLOADING SONGS FROM THIS COMPUTER TO THE PI =================
// "Upload" button, or drop files on the page: they go into a folder on the Pi (chosen in the folder picker;
// it must be in the library, the Pi music folder, a pendrive or a NAS). Dropped on the queue, they are added there.
let upXhr = null, upStop = false;
function uploadOne(dir, file, onProgress) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest(); upXhr = x;
    x.open('POST', `/api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('X-Key', KEY);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      if (x.status === 403) { keyGone(); resolve({ ok: false, error: 'wrong key' }); return; }
      let j; try { j = JSON.parse(x.responseText); } catch { j = { ok: false, error: `The Pi answered with an error (${x.status})` }; }
      resolve(j && typeof j === 'object' ? j : { ok: false });
    };
    x.onerror = () => resolve({ ok: false, error: 'the connection to the Pi was lost' });
    x.onabort = () => resolve({ ok: false, error: 'stopped', stopped: true });
    x.send(file);
  });
}
const AUDIO_RE = /\.(mp3|m4a|m4b|aac|flac|wav|wave|ogg|oga|opus|wma|aif|aiff|alac|ape|wv|mka|mp4|m4v|mov|mkv|webm|avi|wmv|mpg|mpeg|flv|3gp)$/i;
// → the uploaded files' places on the Pi
async function uploadFiles(files, { dir, queueAt, keepDir = true } = {}) {
  files = [...files].filter(f => f && f.name);
  const skipped = files.filter(f => !AUDIO_RE.test(f.name) && !/^(audio|video)\//.test(f.type));
  files = files.filter(f => !skipped.includes(f));
  if (!files.length) { toast(skipped.length ? 'Only music and video files can be uploaded (folders: drop the songs inside them)' : 'No files to upload'); return []; }
  if (!dir) {
    dir = await pickFolder({ title: queueAt !== undefined ? 'Upload and add to the queue' : 'Upload songs to the Pi', ok: 'Upload here', start: await window.playerUploadStart('audio', S.uploadDir),
      note: `${songs(files.length)} (${fmtBytes(files.reduce((n, f) => n + f.size, 0))}) from this computer. Choose the folder on the Pi, a pendrive or a NAS to keep them in.` });
    if (!dir) return [];
  }
  if (keepDir) { S.uploadDir = dir; save(); }
  const box = $('#upBox'), total = files.reduce((n, f) => n + f.size, 0) || 1;
  let sent = 0;
  const done = [], failed = [];
  upStop = false;
  box.hidden = false;
  for (const [i, f] of files.entries()) {
    if (upStop) break;
    $('#upTitle').textContent = `Uploading ${i + 1} of ${files.length} to ${folderName(dir)}`;
    $('#upFile').textContent = f.name;
    const show = (frac) => {
      const p = Math.round(((sent + frac * f.size) / total) * 100);
      $('#upPct').textContent = p + '%'; $('#upBar').style.width = p + '%';
    };
    show(0);
    const r = await uploadOne(dir, f, show);
    sent += f.size;
    if (r.ok) done.push(r.path || dir.replace(/\/+$/, '') + '/' + f.name);
    else if (!r.stopped) failed.push(`${f.name}: ${r.error || 'failed'}`);
    if (keyIsGone) break;
  }
  upXhr = null; box.hidden = true;
  const where = folderName(dir);
  if (done.length) toast(`Uploaded ${songs(done.length)} to ${where}` + (failed.length ? ` — ${failed.length} failed (${failed[0]})` : '') + (skipped.length ? ` · ${skipped.length} skipped` : ''), failed.length > 0);
  else if (failed.length) toast(`Couldn’t upload: ${failed[0]}`, true);
  else if (upStop) toast('Upload stopped');
  if (done.length && queueAt !== undefined) q('add', { paths: done, how: 'add', at: Math.min(queueAt, Q.length) });
  if (done.length) loadLibrary();
  return done;
}
$('#upCancel').onclick = () => { upStop = true; try { upXhr && upXhr.abort(); } catch {} };
$('#uploadBtn').onclick = () => { $('#upFiles').value = ''; $('#upFiles').click(); };
$('#upFiles').addEventListener('change', (e) => { const files = [...(e.target.files || [])]; if (files.length) uploadFiles(files, { dir: uploadTarget }); uploadTarget = ''; });
let uploadTarget = '';   // a folder chosen from its right-click menu ("Upload songs into this folder…")
function uploadInto(path) { uploadTarget = path; $('#upFiles').value = ''; $('#upFiles').click(); }

// ================= RIGHT-CLICK MENUS (touch: press and hold) =================
const ctx = $('#ctxMenu');
let ctxItems = [];
function hideMenu() { ctx.hidden = true; }
function showMenu(e, items) {
  e.preventDefault();
  ctxItems = items.filter(Boolean);
  ctx.innerHTML = ctxItems.map((it, k) => it === '-' ? '<div class="ctx-sep"></div>' :
    `<button data-k="${k}" class="${it.danger ? 'danger' : ''}${it.hl ? ' hl' : ''}" ${it.disabled ? 'disabled' : ''}>${icon(it.icon || 'dot')}<span>${esc(modKeys(it.label))}</span></button>`).join('');
  ctx.style.left = '0px'; ctx.style.top = '0px';
  ctx.hidden = false;
  const r = ctx.getBoundingClientRect(), z = currentZoom();
  ctx.style.left = Math.max(4, Math.min(e.clientX, innerWidth - r.width - 6)) / z + 'px';
  ctx.style.top = Math.max(4, Math.min(e.clientY, innerHeight - r.height - 6)) / z + 'px';
  menuShownAt = Date.now();
}
let menuShownAt = 0;
ctx.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-k]'); if (!b) return;
  const it = ctxItems[+b.dataset.k]; hideMenu(); it.action();
});
ctx.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('pointerdown', (e) => { if (!ctx.hidden && !ctx.contains(e.target) && Date.now() - menuShownAt > 300) hideMenu(); });
document.addEventListener('scroll', (e) => { if (!ctx.contains(e.target)) hideMenu(); }, true);
window.addEventListener('blur', hideMenu);
window.addEventListener('resize', hideMenu);
// touch screens: a long press opens the same menu (iPhone / iPad don't send a right-click by themselves)
let lpTimer = null, lpFiredAt = 0, lpStart = null;
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' || !e.isPrimary) return;
  if (e.target.closest('.grip, .splitter, input, select, textarea, .ctx')) return;
  clearTimeout(lpTimer);
  lpStart = { x: e.clientX, y: e.clientY, target: e.target };
  lpTimer = setTimeout(() => {
    lpTimer = null;
    if (!lpStart) return;
    lpFiredAt = Date.now();
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: lpStart.x, clientY: lpStart.y });
    lpStart.target.dispatchEvent(ev);
    if (navigator.vibrate && ev.defaultPrevented && navigator.userActivation?.hasBeenActive) try { navigator.vibrate(15); } catch {}
  }, 550);
}, true);
const lpCancel = () => { clearTimeout(lpTimer); lpTimer = null; lpStart = null; };
document.addEventListener('pointermove', (e) => { if (lpStart && Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 10) lpCancel(); }, true);
document.addEventListener('pointerup', lpCancel, true);
document.addEventListener('pointercancel', lpCancel, true);
// Android sends its own right-click on a long press as well: only one menu, and no tap right after it
document.addEventListener('contextmenu', (e) => {
  if (!e.isTrusted) return;
  if (lpTimer) { lpCancel(); lpFiredAt = Date.now(); return; }            // the system was first: it opens the menu
  if (Date.now() - lpFiredAt < 1000) { e.preventDefault(); e.stopImmediatePropagation(); }   // we were first
}, true);
document.addEventListener('click', (e) => { if (Date.now() - lpFiredAt < 600 && !ctx.contains(e.target)) { e.preventDefault(); e.stopPropagation(); } }, true);

function mediaMenu(t) {
  if (isYt(t)) return [
    { label: `Save sound (${SET.ytQuality === 'original' ? 'M4A' : 'MP3'})`, icon: 'download', action: () => saveYouTube([t]) },
    { label: 'Open on YouTube', icon: 'yt', action: () => window.open(t.path, '_blank', 'noopener') },
  ];
  return [];
}
const playlistItem = (list) => ({ label: 'Add to playlist…', icon: 'list', action: () => openPlaylistPicker(list) });
qList.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.q'); if (!row) return;
  const i = +row.dataset.i, t = Q[i]; if (!t) return;
  activeList = 'queue';
  if (qSel.size > 1 && qSel.has(t.id)) {
    const list = qSelected(), n = list.length, yts = list.filter(isYt);
    showMenu(e, [
      { label: `${n} selected`, icon: 'check', disabled: true },
      '-',
      { label: 'Play next', icon: 'playNext', action: () => queueSelAction('next') },
      { label: 'Move to top', icon: 'top', action: () => queueSelAction('top') },
      { label: 'Move to bottom', icon: 'bottom', action: () => queueSelAction('bottom') },
      '-',
      ...atMenu(list),
      ...timingMenu(list),
      '-',
      { label: 'Add to favourites', icon: 'heart', action: () => addFavs(list.filter(x => !isFolderEntry(x))) },
      playlistItem(list),
      yts.length && { label: `Save the sound of ${yts.length} YouTube song${yts.length === 1 ? '' : 's'}`, icon: 'download', action: () => saveYouTube(yts) },
      { label: 'Select all', icon: 'list', action: () => selectAllIn('queue') },
      { label: 'Clear the selection', icon: 'dot', action: () => queueSelAction('none') },
      '-',
      { label: `Remove ${n} from the queue`, icon: 'x', danger: true, action: () => removeEntries(list) },
    ]);
    return;
  }
  qFocus = t.id; qSel.clear(); qSel.add(t.id); markQueueSel();
  const cur = curIndex();
  if (isFolderEntry(t)) {
    showMenu(e, [
      { label: 'Play this folder now', icon: 'playSmall', action: () => playFromQueue(i) },
      { label: 'Folder options…', icon: 'gear', action: () => openFolderOptions(t) },
      foOf(t).rep === 'round' && { label: 'Start its round again', icon: 'refresh', action: () => folderNewRound(t) },
      '-',
      ...atMenu([t]),
      ...timingMenu([t]),
      '-',
      i !== cur && { label: 'Play next', icon: 'playNext', action: () => q('nextAt', { id: t.id }, { okMsg: `“${t.name}” will play next` }) },
      { label: 'Move to top', icon: 'top', disabled: i === 0, action: () => moveOne(i, 'top') },
      { label: 'Move to bottom', icon: 'bottom', disabled: i === Q.length - 1, action: () => moveOne(i, 'bottom') },
      playlistItem([t]),
      { label: 'Defaults for folders in Settings…', icon: 'gear', action: () => openSettings('Folders in the queue') },
      '-',
      { label: 'Remove from queue', icon: 'x', danger: true, action: () => removeFromQueue(i) },
    ]);
    return;
  }
  showMenu(e, [
    { label: 'Play', icon: 'playSmall', action: () => playFromQueue(i) },
    i !== cur && { label: 'Play next', icon: 'playNext', action: () => q('nextAt', { id: t.id }, { okMsg: `“${t.name || 'YouTube video'}” will play next` }) },
    { label: 'Move to top', icon: 'top', disabled: i === 0, action: () => moveOne(i, 'top') },
    { label: 'Move to bottom', icon: 'bottom', disabled: i === Q.length - 1, action: () => moveOne(i, 'bottom') },
    '-',
    ...atMenu([t]),
    ...timingMenu([t]),
    '-',
    ST.cueOn !== false && { label: 'Pre-listen', icon: 'headphones', action: () => prelisten(t) },
    favItem(t),
    playlistItem([t]),
    ...mediaMenu(t),
    '-',
    { label: 'Remove from queue', icon: 'x', danger: true, action: () => removeFromQueue(i) },
  ]);
});
$('#resultsList').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.res'); if (!row) return;
  const t = results[+row.dataset.i]; if (!t) return;
  activeList = 'results';
  if (rSel.size > 1 && rSel.has(t.path)) {
    const list = selectedResults(), n = list.length;
    showMenu(e, [
      { label: `${n} selected`, icon: 'check', disabled: true },
      '-',
      { label: `Add ${n} to the queue`, icon: 'plus', action: () => resultsSelAction('add') },
      { label: 'Play next', icon: 'playNext', action: () => resultsSelAction('next') },
      { label: 'Play now', icon: 'playSmall', action: () => resultsSelAction('play') },
      '-',
      { label: 'Add to favourites', icon: 'heart', action: () => addFavs(list) },
      playlistItem(list),
      { label: 'Select all', icon: 'list', action: () => selectAllIn('results') },
      { label: 'Clear the selection', icon: 'dot', action: () => resultsSelAction('none') },
    ]);
    return;
  }
  if (!rSel.has(t.path)) { rSel.clear(); rSel.add(t.path); rAnchor = +row.dataset.i; markResSel(); }
  showMenu(e, [
    { label: 'Play now', icon: 'playSmall', action: () => playNow(t) },
    { label: 'Play next', icon: 'playNext', action: () => queueNext([t]) },
    { label: 'Add to queue', icon: 'plus', action: () => addToQueue([t]) },
    '-',
    ST.cueOn !== false && { label: 'Pre-listen', icon: 'headphones', action: () => prelisten(t) },
    favItem(t),
    playlistItem([t]),
    ...mediaMenu(t),
    ...(S.scope?.coll === 'recent' || S.scope?.coll === 'most' ? ['-', { label: S.scope.coll === 'recent' ? 'Remove from history' : 'Reset its play count', icon: 'x', action: () => q('collRemove', { which: S.scope.coll, path: t.path }) }] : []),
    ...(S.scope?.coll === 'live' ? ['-', { label: 'Live channels in Settings…', icon: 'gear', action: () => openSettings('YouTube') }, { label: 'Remove this live channel', icon: 'x', action: () => q('ytChannelDelete', { url: t.path }) }] : []),
  ]);
});
// "Play all (replace queue)": these songs become the queue and the first one plays (Undo brings the old queue back)
async function playAllPaths(paths, root, key) {
  if (!paths.length && !root) return;
  const r = root !== undefined ? await q('addFolder', { root, key, how: 'replace' }) : await q('add', { paths, how: 'replace' });
  if (r && r.ok) showUndo();
}
$('#folderList').addEventListener('contextmenu', (e) => {
  const cr = e.target.closest('.coll');
  if (cr) {
    const c = cr.dataset.coll, list = collTracks(c);
    showMenu(e, [
      { label: 'Play all (replace queue)', icon: 'playSmall', disabled: !list.length, action: () => playAllPaths(list.map(t => t.path)) },
      { label: 'Add all to queue', icon: 'plus', disabled: !list.length, action: () => addToQueue(list) },
      '-',
      c === 'live' ? { label: 'Add / remove live channels…', icon: 'gear', action: () => openSettings('YouTube') }
        : { label: { fav: 'Clear favourites', recent: 'Clear history', most: 'Reset play counts' }[c], icon: 'trash', danger: true, disabled: !list.length, action: () => clearColl(c) },
      { label: 'Hide from this list', icon: 'x', action: () => hidePart(c) },
    ]);
    return;
  }
  const row = e.target.closest('.folder, .subf'); if (!row) return;
  const i = +row.dataset.i, f = LIB[i], key = row.dataset.key || '';
  if (!f) return;
  const n = key ? (findNode(f.tree, key)?.count || 0) : (f.tracks.length || f.count);
  const full = key ? f.root.replace(/\/+$/, '') + '/' + key : f.root;
  showMenu(e, [
    { label: 'Play all (replace queue)', icon: 'playSmall', disabled: !n, action: () => playAllPaths([], f.root, key) },
    { label: `Add all ${n} to queue`, icon: 'plus', disabled: !n, action: () => q('addFolder', { root: f.root, key, how: 'add' }, { okMsg: `Added ${songs(n)} to the queue` }) },
    { label: 'Play next', icon: 'playNext', disabled: !n, action: () => q('addFolder', { root: f.root, key, how: 'next' }, { okMsg: `${songs(n)} will play next` }) },
    { label: 'Add to queue as a folder (plays some songs in turn)', icon: 'folder', action: () => addFolderEntry(full) },
    { label: 'Browse this folder', icon: 'search', action: () => { S.scope = { root: f.root, key }; if (!f.enabled) setFolderEnabled(f, true, true); renderFolders(); renderResults(); } },
    { label: 'Upload songs into this folder…', icon: 'upload', disabled: f.missing, action: () => uploadInto(full) },
    !key && '-',
    !key && { label: 'Rescan', icon: 'refresh', action: () => rescanFolder(f) },
    !key && { label: 'Remove from library', icon: 'x', danger: true, action: () => removeFolder(f) },
  ]);
});

// ================= QUEUE TOOLS (⋯) =================
const queueTool = (tool, okMsg) => () => { if (!Q.length) return toast('The queue is empty'); q('queueTool', { tool }, { okMsg }).then(r => { if (r.ok && /^(dedupe|removePlayed)$/.test(tool)) showUndo(); }); };
const queueTools = () => [
  { label: 'Remove duplicates', icon: 'dedupe', action: queueTool('dedupe') },
  { label: 'Remove played songs', icon: 'x', disabled: curIndex() <= 0, action: queueTool('removePlayed') },
  '-',
  { label: 'Shuffle the order (once)', icon: 'shuffleOnce', action: queueTool('shuffleOnce', 'Queue shuffled — the playing song stays first') },
  { label: 'Sort by name (A–Z)', icon: 'sortAZ', action: queueTool('sortName', 'Queue sorted by name') },
  { label: 'Sort by folder', icon: 'folder', action: queueTool('sortFolder', 'Queue sorted by folder') },
  { label: 'Reverse the order', icon: 'reverse', action: queueTool('reverse', 'Queue order reversed') },
  '-',
  { label: 'History — everything played…', icon: 'clock', action: () => openPlayLog() },
  '-',
  { label: 'Add YouTube links…', icon: 'yt', action: () => openYT() },
  { label: 'Add a folder (plays some songs in turn)…', icon: 'folder', action: async () => addFolderEntry(await pickFolder({ title: 'Add a folder to the queue', ok: 'Add this folder', note: 'It is one entry in the queue: when its turn comes, some of its songs play. Folder options: right-click it in the queue.' })) },
  Q.some(isYt) && { label: `Save the sound of YouTube songs (${Q.filter(isYt).length})`, icon: 'download', action: queueTool('saveYouTube') },
  { label: 'Save queue to a file (.m3u8)…', icon: 'download', disabled: !Q.length, action: () => $('#m3uExportBtn').click() },
  '-',
  { label: 'Clear the queue', icon: 'trash', danger: true, disabled: !Q.length, action: clearQueue },
];
$('#queueMoreBtn').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu({ preventDefault() {}, clientX: r.right - 220 * currentZoom(), clientY: r.bottom + 4 }, queueTools());
};

// ================= KEYBOARD =================
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || keyIsGone) return;
  const editing = e.target.isContentEditable || e.target.matches('input, textarea, select');
  const activating = (e.key === ' ' || e.key === 'Enter') && e.target.closest('button, a[href]');
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); setLeftHidden(!S.layout.leftHidden, true); return; }
  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (S.layout.resultsCollapsed) setSection('results', false);
    const wasHidden = S.layout.leftHidden;
    if (wasHidden) setLeftHidden(false);
    setTimeout(() => { $('#searchInput').focus(); $('#searchInput').select(); }, wasHidden ? 250 : 30);
    return;
  }
  if (mod && e.shiftKey && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepText(1); return; }
  if (mod && e.shiftKey && (e.key === '_' || e.key === '-')) { e.preventDefault(); stepText(-1); return; }
  if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepZoom(1); return; }
  if (mod && (e.key === '-' || e.key === '_')) { e.preventDefault(); stepZoom(-1); return; }
  if (mod && e.key === '0') { e.preventDefault(); S.uiZoom = 'auto'; applyZoom(true); save(); return; }
  if (e.key === 'Escape') {
    if (!ctx.hidden) { hideMenu(); return; }
    const m = topModal();
    if (m) { closeModal(m); return; }
    if (editing) e.target.blur();
    return;
  }
  if (editing || activating || e.target.closest('.dialog')) return;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
    if (undoAt) { e.preventDefault(); undoQueueRemoval(); }
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAllIn(activeList); return; }
  if (e.shiftKey && !mod && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setClearEnd(!ST.clearEnd); return; }
  switch (e.key) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'ArrowRight': e.preventDefault(); mod ? cmd('next') : jump(5); break;
    case 'ArrowLeft': e.preventDefault(); mod ? cmd('prev') : jump(-5); break;
    case 'ArrowUp': e.preventDefault(); changeVolume(5); break;
    case 'ArrowDown': e.preventDefault(); changeVolume(-5); break;
    case 'm': case 'M': if (!mod) toggleMute(); break;
    case 'l': case 'L': if (!mod) cycleLoop(); break;
    case 'f': case 'F': if (!mod && nowTrack()) toggleFav(nowTrack()); break;
    case 's': case 'S': if (!mod) toggleShuffle(); break;
    case 'p': case 'P': if (!mod && !e.altKey && cueKey(e.shiftKey)) e.preventDefault(); break;   // pre-listen play-pause / stop
    case 'n': case 'N': if (!mod && !e.altKey && !e.shiftKey && ST.cueOn !== false) { e.preventDefault(); cueAct('next'); } break;
    case 'Backspace':   // the Mac ⌫ key (fn + ⌫ sends 'Delete')
      if (!isMac) break;
      // falls through
    case 'Delete':
      if (activeList !== 'queue') break;
      if (qSel.size > 1) removeEntries(qSelected());
      else if (qIdx(qFocus) >= 0) removeFromQueue(qIdx(qFocus));
      break;
    case 'Enter':
      if (activeList === 'results') {
        if (rSel.size) resultsSelAction('add');
      } else if (qIdx(qFocus) >= 0) playFromQueue(qIdx(qFocus));
      break;
  }
});

// ================= DRAG & DROP FROM THIS COMPUTER =================
//   left box  → the songs are uploaded to a folder on the Pi
//   right box → uploaded, then added to the queue where you drop them
//   a YouTube link dragged from another tab → "Add from YouTube"
let dragDepth = 0;
const isExternal = (e) => !drag && [...(e.dataTransfer?.types || [])].some(t => t === 'Files' || t === 'text/uri-list' || t === 'text/plain');
const dropZoneOf = (e) => (e.target.closest?.('#rightBox') ? 'queue' : 'library');
function markDropZone(zone) {
  const L = $('#leftBox'), R = $('#rightBox');
  L.classList.toggle('drop-zone', zone === 'library');
  R.classList.toggle('drop-zone', zone === 'queue');
  L.dataset.drop = 'Drop songs here to upload them to the Pi';
  R.dataset.drop = 'Drop songs here to upload them to the Pi and add them to the queue';
  if (zone !== 'queue') clearDropMarks();
}
window.addEventListener('dragenter', (e) => { if (isExternal(e)) { dragDepth++; markDropZone(dropZoneOf(e)); } });
window.addEventListener('dragleave', (e) => { if (isExternal(e) && --dragDepth <= 0) { dragDepth = 0; markDropZone(null); } });
window.addEventListener('dragover', (e) => {
  if (!isExternal(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const zone = dropZoneOf(e);
  markDropZone(zone);
  if (zone === 'queue') markDrop(e);   // show where the songs will land
});
window.addEventListener('drop', (e) => {
  if (!isExternal(e)) return;
  e.preventDefault();
  dragDepth = 0;
  const zone = dropZoneOf(e);
  const at = zone === 'queue' && e.target.closest('#queueList') ? dropIndex(e) : Q.length;
  markDropZone(null); clearDropMarks();
  const files = [...(e.dataTransfer.files || [])];
  if (!files.length) {        // a link dragged from the browser
    const text = (e.dataTransfer.getData('text/uri-list') || '') + '\n' + (e.dataTransfer.getData('text/plain') || '');
    if (parseYouTube(text).length) { if (!$('#ytModal').hidden) ytAddLinks(text); else openYT(text); }
    else toast('Drop YouTube links or music files here');
    return;
  }
  uploadFiles(files, zone === 'queue' ? { queueAt: at } : {});
});

// ---- a new pendrive: the bar above the Library asks — Add to Library · Always add · Not now (pendrive.js on the Pi) ----
let pdSig = null;
function renderPd() {
  const list = Array.isArray(ST.pd) ? ST.pd : [];
  const chk = $('#pdAutoChk'); if (chk && document.activeElement !== chk) chk.checked = !!ST.pdAuto;
  const sig = JSON.stringify(list);
  if (sig === pdSig) return;
  pdSig = sig;
  const el = $('#pdBar');
  el.hidden = !list.length;
  el.innerHTML = list.map(d => `<div class="pd-row" data-path="${esc(d.path)}">
    <span class="pd-ic">${icon('usb')}</span>
    <div class="t"><b>Pendrive “${esc(d.label)}” plugged in</b><span class="sub">${d.more ? d.count + '+' : d.count} ${d.count === 1 ? 'song' : 'songs'} — add it to the Library?</span></div>
    <div class="pd-btns"><button type="button" class="primary" data-pd="add">Add to Library</button><button type="button" data-pd="always" title="Add this one, and every new pendrive from now on, without asking">Always add</button><button type="button" class="text-btn" data-pd="skip" title="Asked again the next time it is plugged in">Not now</button></div>
  </div>`).join('');
}
$('#pdBar').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-pd]'), row = e.target.closest('[data-path]'); if (!b || !row) return;
  row.querySelectorAll('button').forEach(x => { x.disabled = true; });
  const r = await q('pdAnswer', { path: row.dataset.path, how: b.dataset.pd });
  if (!r.ok) row.querySelectorAll('button').forEach(x => { x.disabled = false; });
});
$('#pdAutoChk').addEventListener('change', (e) => q('pdAuto', { on: e.target.checked }));

// ================= SCHEDULER: SONGS AT SET TIMES =================
// A clock button beside the YouTube button opens the Scheduler window: a list of schedules, and an editor for one
// (songs, times, every day / today only / a date / selected days, sound card, what happens afterwards).
// On the player's card the Pi fades out the music and puts the scheduled songs in the queue (amber); on another
// card they play alongside the music.
let SCHED = null;            // q('schedules')
let seItem = null;           // the schedule being edited
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const loadSchedules = loader(async () => {
  const r = await q('schedules', {}, true);
  if (!r.ok) return;
  SCHED = r; renderSchedules(); schedShowNow();
});
function openScheduler() {
  showSchedList();
  openModal('#schedModal');
  loadSchedules();
  loadDevices();
}
$('#schedBtn').onclick = openScheduler;
function showSchedList() {
  $('#schedEditView').hidden = true; $('#schedLogView').hidden = true; $('#schedListView').hidden = false;
  $('#schedTitle').textContent = 'Scheduler'; seItem = null;
}
const mainCardLabel = () => (DEV && (DEV.list || []).find(d => d.id === DEV.out) || {}).label || 'the player’s sound output';
function schedCardLabel(card) {
  if (!card || card === 'main') return 'player’s sound output';
  if (DEV && card === DEV.out) return `${mainCardLabel()} (the player’s card)`;
  const d = DEV && (DEV.list || []).find(x => x.id === card);
  return (d ? d.label : 'another sound card') + ' — alongside';
}
function whenText(n) {
  if (!n) return '—';
  if (n.today) return 'next ' + n.time;
  const d = new Date(n.date + 'T00:00:00'), t = new Date(); t.setDate(t.getDate() + 1);
  const tomorrow = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  return (tomorrow ? 'tomorrow ' : DAYS[d.getDay()] + ' ') + n.time;
}
function renderSchedules() {
  if (!SCHED) return;
  $('#schedOn').checked = !!SCHED.on;
  $('#schedClock').textContent = `Times use the Pi’s clock — now ${SCHED.now}`;
  $('#schedList').classList.toggle('all-off', !SCHED.on);
  const el = $('#schedList');
  if (!SCHED.items.length) {
    el.innerHTML = '<div class="empty">No schedules yet.<br>Press <b>Add schedule</b> to play songs at set times — every day, today only, on a date or on selected days.</div>';
    return;
  }
  el.innerHTML = SCHED.items.map(it => {
    const next = it.done ? 'done' : !it.enabled ? 'off' : whenText(it.next);
    const n = (it.songs || []).length, waitN = (it.songs || []).filter(s => s.where === 'wait').length;
    return `<div class="row sched-row ${it.enabled && !it.done ? '' : 'off'}" data-id="${esc(it.id)}">
      <input type="checkbox" class="sched-en" data-act="enable" title="This schedule on / off" ${it.enabled ? 'checked' : ''}>
      <div class="t"><div>${esc(it.name || (it.songs[0] && it.songs[0].name) || 'Schedule')}</div>
        <div class="sub">${esc(it.summary)} · ${esc(schedCardLabel(it.card))} · ${n} song${n === 1 ? '' : 's'}${waitN ? ` · <span class="se-where wait">${waitN} waiting to be copied to the Pi</span>` : ''}</div></div>
      <span class="sub sched-next">${esc(next)}</span>
      <button class="icon-btn small" data-act="run" title="Play it now (to try it)">${icon('playSmall')}</button>
      <button class="icon-btn small" data-act="edit" title="Edit">${icon('edit')}</button>
      <button class="icon-btn small" data-act="delete" title="Delete">${icon('trash')}</button>
    </div>`;
  }).join('');
}
// what is playing from a schedule now (top of the window), and the clock button lit while it plays
function schedShowNow() {
  const box = $('#schedNowBox');
  const lit = !!(ST.sched || ST.schedAlong);
  $('#schedBtn').classList.toggle('on', lit);
  if (!box) return;
  const parts = [];
  if (ST.sched) parts.push(`Playing scheduled “${esc(ST.sched.name)}” (${esc(ST.sched.time)}) on the player’s sound card${ST.volSched ? `, at its own volume (${ST.muted ? 'muted' : (ST.volume ?? '') + '%'})` : ''}`);
  if (ST.schedAlong) parts.push(`Playing “${esc(ST.schedAlong.title || ST.schedAlong.name)}” (${esc(ST.schedAlong.name)}, ${esc(ST.schedAlong.time)}) on ${esc(ST.schedAlong.card)}, alongside the music`);
  box.hidden = !parts.length;
  if (parts.length) box.innerHTML = `${icon('clock')}<span>${parts.join('<br>')}</span><button id="schedStopBtn" class="text-btn">Stop</button>`;
}
$('#schedNowBox').addEventListener('click', (e) => { if (e.target.closest('#schedStopBtn')) q('schedStop'); });
// a phone plays through the Pi over Bluetooth: above the queue (blue), like a scheduled song
var btNowSig = null;          // (var: showNowPlaying may run before this line, at start-up)
// what happens when the phone is done (Settings › Bluetooth › When the phone disconnects)
function phoneAfterText(p) {
  if (p.after === 'stop') return ' and stays stopped when the phone disconnects';
  if (!p.resume) return '';
  return p.after === 'next' ? '; the next song plays when the phone disconnects' : ' and goes on when the phone disconnects';
}
function btShowNow() {
  const p = ST.phone, sig = JSON.stringify(p || null);
  if (sig === btNowSig) return;
  btNowSig = sig;
  const box = $('#btNow');
  box.hidden = !p;
  if (p) box.innerHTML = `${svg('bluetooth')}<span><b>Bluetooth: “${esc(p.name)}” is playing through the Pi.</b> The music is paused${phoneAfterText(p)}.</span><button id="btBackBtn" class="text-btn" title="Disconnect the phone (then what Settings › Bluetooth says)">Back to the player</button>`;
}
$('#btNow').addEventListener('click', (e) => { if (e.target.closest('#btBackBtn')) q('btBack'); });
// coming up within the hour: the time and the songs, in amber above the queue (the Pi works it out by its clock)
var soonSig = null;           // (var: the first state may arrive before this line runs)
function soonWhen(m) { return m <= 0 ? 'now' : m < 60 ? `in ${m} min` : 'in 1 hour'; }
// the times whose songs are shown (the small “7 songs” dropdown): 'id date time'; each song there can be skipped, and put back
const soonOpen = new Set();
const soonKey = (s) => s.key || `${s.id} ${s.date} ${s.time}`;
function soonSongsHtml(s) {
  const key = soonKey(s);
  return `<div class="soon-songs" data-sid="${esc(s.id)}" data-skey="${esc(key)}">` + s.list.map((x, n) => `
    <div class="soon-song ${x.skipped ? 'skipped' : ''}" data-k="${esc(x.k)}" title="${esc(x.k)}">
      <span class="sn">${n + 1}</span><span class="nm">${esc(x.name)}</span>${x.secs ? `<span class="len">${fmtTime(x.secs)}</span>` : ''}
      ${x.skipped ? `<span class="tag">skipped</span><button class="soon-btn small" data-songon title="Play it at ${esc(hmShow(s.time))} after all">${icon('refresh')}<span>Undo</span></button>`
        : `<button class="soon-btn small" data-songskip title="Don’t play this song at ${esc(hmShow(s.time))}">${icon('next')}<span>Skip</span></button>`}
    </div>`).join('') + '</div>';
}
function renderSoon() {
  const list = Array.isArray(ST.soon) ? ST.soon : [];
  const sig = JSON.stringify(list) + '|' + [...soonOpen].join(',') + (is12() ? '|12' : '');
  if (sig === soonSig) return;
  soonSig = sig;
  const el = $('#schedSoon');
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="soon-hdr">${icon('clock')}<span>Coming up — next hour</span></div>` + list.map(s => {
    const shown = (s.songs || []).slice(0, 3);
    const songsTxt = shown.join(' · ') + (s.count > shown.length ? ` + ${s.count - shown.length} more` : '');
    const where = s.main ? 'the music fades out and it plays here' : `plays on ${s.card}, alongside the music`;
    const after = s.main ? { resume: 'then back to the song', next: 'then the next song', stop: 'then stop' }[s.after] || '' : '';
    const key = soonKey(s), n = (s.list || []).length, open = n && soonOpen.has(key), nSkip = (s.list || []).filter(x => x.skipped).length;
    const at = `data-sid="${esc(s.id)}" data-skey="${esc(key)}"`;
    const time = `<b>${esc(hmShow(s.time))}${s.until ? `–${esc(hmShow(s.until))}` : ''}</b>`;
    if (s.skipped) {
      return `<div class="row soon-row skipped" ${at} title="Open this schedule">
      <span class="soon-time">${time}<small>skipped</small></span>
      <div class="t"><div>${esc(songsTxt || s.name || 'Scheduled songs')}</div><div class="sub">${esc(s.name || 'Schedule')} · skipped — nothing plays at this time</div></div>
      <button class="soon-btn" data-unskip title="Play it at ${esc(hmShow(s.time))} after all">${icon('refresh')}<span>Undo</span></button>
    </div>`;
    }
    if (s.allSkipped) songsTxt = 'Every song skipped — nothing plays';
    const drop = n && !s.allSkipped ? `<button class="fo-drop ${open ? 'open' : ''}" data-soonopen title="${open ? 'Hide' : 'Show'} the songs it plays — each can be skipped">${n} song${n === 1 ? '' : 's'}${nSkip ? ` · ${nSkip} skipped` : ''}${icon('chev')}</button>` : '';
    return `<div class="row soon-row ${s.allSkipped ? 'all-off' : ''}" ${at} title="Open this schedule">
      <span class="soon-time">${time}<small>${esc(soonWhen(s.mins))}</small></span>
      <div class="t"><div class="soon-what"><span class="soon-names">${esc(songsTxt || s.name || 'Scheduled songs')}</span>${drop}</div>
        <div class="sub">${esc(s.name || 'Schedule')} · ${s.count} song${s.count === 1 ? '' : 's'} · ${esc(where)}${after ? ', ' + esc(after) : ''}</div></div>
      <button class="soon-btn" data-skip title="Don’t play it this time, or today">${icon('next')}<span>Skip</span>${icon('chev')}</button>
    </div>` + (open ? soonSongsHtml(s) : '');
  }).join('');
}
// Skip / Undo: the Pi leaves that time out (the schedule log says so); the list comes back changed with the next state
const soonAsk = async (params, okMsg) => { const r = await q('soonSkip', params, okMsg ? { okMsg } : {}); soonSig = null; return r; };
$('#schedSoon').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-sid]'); if (!row) return;
  const key = row.dataset.skey, time = (key || '').split(' ')[2] || '';
  if (e.target.closest('[data-unskip]')) { soonAsk({ key, skip: false }); return; }
  // the songs of a time: shown / hidden; one of them skipped or put back
  if (e.target.closest('[data-soonopen]')) { if (!soonOpen.delete(key)) soonOpen.add(key); soonSig = null; renderSoon(); return; }
  const song = e.target.closest('[data-k]');
  if (song) {
    const k = song.dataset.k, nm = song.querySelector('.nm')?.textContent || 'this song';
    if (e.target.closest('[data-songon]')) soonAsk({ key, song: k, skip: false });
    else if (e.target.closest('[data-songskip]')) soonAsk({ key, song: k, skip: true }, `“${nm}” will not play at ${hmShow(time)}`);
    return;
  }
  const sk = e.target.closest('[data-skip]');
  if (sk) {
    const b = sk.getBoundingClientRect();
    showMenu({ preventDefault() {}, clientX: b.left, clientY: b.bottom + 2 }, [
      { label: `Skip this time (${hmShow(time)} only)`, icon: 'next', action: () => soonAsk({ key, skip: true }) },
      { label: 'Skip today (all its times today)', icon: 'x', action: () => soonAsk({ key, skip: true, day: true }) },
    ]);
    return;
  }
  if (e.target.closest('.soon-songs')) return;
  openScheduler();
  const r = await q('schedules', {}, true);
  if (!r.ok) return;
  SCHED = r; renderSchedules();
  const it = SCHED.items.find(x => x.id === row.dataset.sid);
  if (it) editSchedule(it);
});
// ---- History: the Play log (every song played) and the Schedule log (what each schedule did) — text files on the Pi, one a month ----
var logKind = 'play', logLines = { play: null, sched: null }, logInfo = { play: null, sched: null };
async function loadLogKind() {
  const kind = logKind, r = await q('playLog', { kind }, true);
  if (kind !== logKind) return;
  if (!r || r.ok === false) { logLines[kind] = null; $('#schedLogText').textContent = (r && r.error) || 'The Pi can’t give the log — update the Pi.'; $('#schedLogInfo').textContent = ''; return false; }
  logLines[kind] = r.lines || []; logInfo[kind] = r;
  $('#schedLogInfo').textContent = r.file || '';
  return true;
}
function setLogKind(k) {
  logKind = k === 'sched' ? 'sched' : 'play';
  $('#logKind').querySelectorAll('[data-k]').forEach(b => b.classList.toggle('on', b.dataset.k === logKind));
  $('#schedLogNoteSched').hidden = logKind !== 'sched'; $('#schedLogNotePlay').hidden = logKind !== 'play';
  $('#schedLogFind').placeholder = logKind === 'play' ? 'Find (a song, a folder, a date…)' : 'Find (a schedule’s name, a song, a date…)';
}
$('#logKind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; setLogKind(b.dataset.k); loadLogKind().then((ok) => ok !== false && renderSchedLog()); });
function showSchedLog(find = '', kind = 'play') {
  $('#schedListView').hidden = true; $('#schedEditView').hidden = true; $('#schedLogView').hidden = false;
  $('#schedTitle').textContent = 'History';
  $('#schedLogFind').value = find;
  setLogKind(kind);
  loadLogKind().then((ok) => ok !== false && renderSchedLog());
}
function renderSchedLog() {
  const f = $('#schedLogFind').value.trim().toLowerCase();
  let lines = logLines[logKind] || [];
  if (f) {
    // an entry: a line and the indented lines after it (a day's header kept above what is kept from that day)
    const out = []; let day = '', dayShown = false, keep = false;
    for (const l of lines) {
      if (/^─/.test(l)) { day = l; dayShown = false; keep = false; continue; }
      if (!l.trim()) continue;
      const detail = /^\d\d:\d\d:\d\d {5}/.test(l);
      if (!detail) keep = l.toLowerCase().includes(f) || day.toLowerCase().includes(f);
      if (keep || l.toLowerCase().includes(f)) { if (!dayShown) { out.push('', day); dayShown = true; } out.push(l); }
    }
    lines = out;
  }
  const box = $('#schedLogText');
  box.textContent = lines.length ? lines.join('\n') : (f ? 'Nothing found.' : logKind === 'play' ? 'Nothing yet — the log fills as songs play.' : 'Nothing yet — the log fills as schedules play.');
  box.scrollTop = box.scrollHeight;
}
$('#schedLogBtn').onclick = () => showSchedLog();
$('#schedLogBack').onclick = () => { showSchedList(); loadSchedules(); };
$('#schedLogRefresh').onclick = () => loadLogKind().then((ok) => ok !== false && renderSchedLog());
$('#schedLogFind').addEventListener('input', debounce(renderSchedLog, 150));
$('#schedLogSave').onclick = () => {
  const lines = logLines[logKind];
  if (!lines || !lines.length) { toast('Nothing to save yet'); return; }
  downloadText(lines.join('\r\n') + '\r\n', `${logKind === 'play' ? 'Play log' : 'Schedule log'}.txt`, 'text/plain;charset=utf-8');
};
// the schedule log changes as schedules run: an open History tab reads it again
function logOnSched() { if (!$('#schedModal').hidden && !$('#schedLogView').hidden && logKind === 'sched') loadLogKind().then((ok) => ok !== false && renderSchedLog()); }
function openPlayLog() { openScheduler(); showSchedLog('', 'play'); }
$('#schedOn').addEventListener('change', (e) => q('schedulerOn', { on: e.target.checked }).then(loadSchedules));
$('#schedAddBtn').onclick = () => editSchedule(null);
$('#schedList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]'); if (!row || !SCHED) return;
  const id = row.dataset.id, it = SCHED.items.find(x => x.id === id); if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'enable') { await q('scheduleEnable', { id, enabled: e.target.checked }, true); loadSchedules(); return; }
  if (act === 'run') { q('scheduleRunNow', { id }); return; }
  if (act === 'delete') {
    if (await confirmBox({ message: `Delete the schedule “${it.name || 'Schedule'}”?`, detail: 'The songs themselves are not touched.', ok: 'Delete', danger: true })) { await q('scheduleDelete', { id }); loadSchedules(); }
    return;
  }
  editSchedule(it);
});

// ---- one schedule ----
function editSchedule(it) {
  seItem = it ? JSON.parse(JSON.stringify(it)) : { name: '', songs: [], times: [], ends: {}, repeat: 'daily', date: '', days: [], card: 'main', after: 'resume', volume: 80, enabled: true };
  if (!seItem.ends) seItem.ends = {};
  $('#seUntil').value = '';
  seItem.ui = seItem.repeat === 'date' && SCHED && seItem.date === SCHED.today ? 'today' : seItem.repeat;
  if (!seItem.date && SCHED) seItem.date = SCHED.today;
  $('#schedTitle').textContent = it ? 'Edit schedule' : 'New schedule';
  $('#schedListView').hidden = true; $('#schedEditView').hidden = false;
  $('#seName').value = seItem.name || '';
  $('#seEnabled').checked = seItem.enabled !== false;
  $('#seSearch').value = ''; $('#seResults').hidden = true; $('#seYt').value = '';
  $('#seDate').value = seItem.date || '';
  $('#seVol').value = seItem.volume ?? 80; $('#seVolNum').textContent = String(seItem.volume ?? 80);
  fillSchedPlaylists(); fillSchedLiveChannels(); fillSchedCards(); renderEditor();
  const d = $('#schedModal .dialog'); if (!d.dataset.moved) fitDialog(d);
  setTimeout(() => $('#seName').focus(), 30);
}
function renderEditor() {
  const it = seItem; if (!it) return;
  const songsEl = $('#seSongs');
  songsEl.innerHTML = it.songs.length ? it.songs.map((s, i) => { const w = seWhere(s); return `<div class="row se-song" data-i="${i}">
      <span class="num">${i + 1}</span>
      <div class="t"><div>${ytIdOf(s.path) || liveLinkOf(s.path) ? `<i class="mmark yt">${svg('yt')}</i>` : ''}${esc(s.name || folderName(s.path))}</div><div class="sub"><span class="se-where ${w[0]}">${esc(w[1])}</span>${w[2] ? ' ' + esc(w[2]) : ''}</div></div>
      <button class="icon-btn small" data-act="up" title="Play it earlier" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
      <button class="icon-btn small" data-act="down" title="Play it later" ${i === it.songs.length - 1 ? 'disabled' : ''}>${icon('down2')}</button>
      <button class="icon-btn small" data-act="rm" title="Take it out">${icon('x')}</button>
    </div>`; }).join('') : '<div class="empty small">No songs yet — search the library below, add a file, a playlist, the playing song or a YouTube link.</div>';
  it.times.sort();
  const ends = it.ends || {};
  const hasLive = it.songs.some(s => liveLinkOf(s.path));
  $('#seTimes').innerHTML = it.times.length ? it.times.map(t => `<span class="se-chip${hasLive && !ends[t] ? ' warn' : ''}" title="${ends[t] ? `From ${esc(t)} until ${esc(ends[t])}` : hasLive ? 'A YouTube live needs an end time: take this time out and add it again with “until”' : ''}">${esc(t)}${ends[t] ? ` – ${esc(ends[t])}` : ''}<button data-t="${esc(t)}" title="Take this time out">${icon('x')}</button></span>`).join('')
    : '<span class="sub">No time yet — choose one below and press “Add this time”.</span>';
  $('#seRepeat').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.r === it.ui));
  $('#seDateRow').hidden = it.ui !== 'date';
  $('#seDays').hidden = it.ui !== 'days';
  $('#seDays').querySelectorAll('button').forEach(b => b.classList.toggle('on', it.days.includes(+b.dataset.d)));
  const main = it.card === 'main' || (DEV && it.card === DEV.out);
  $('#seAfterBox').hidden = !main;
  $('#seAfter').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.a === (it.after || 'resume')));
  $('#seCardNote').textContent = main
    ? `At its time the music fades out (fade-out length ${SET.fadeLen || 3} s), the scheduled songs play at the volume set here — shown in amber in the queue — and each leaves the queue when it has played. Then what you choose below. While they play the volume slider shows their volume; yours is back after them.`
    : 'They play on this sound card alongside the music, at the volume set here — the music on the player’s card keeps playing.';
}
function fillSchedCards() {
  const sel = $('#seCard');
  const list = (DEV && DEV.list) || [];
  let html = `<option value="main">The player’s sound output — ${esc(mainCardLabel())} (fades out the music)</option>`;
  for (const d of list) {
    if (d.id === 'default') continue;
    html += `<option value="${esc(d.id)}">${esc(d.label)}${DEV && d.id === DEV.out ? ' — the player’s card (fades out the music)' : ' — alongside the music'}</option>`;
  }
  if (seItem.card && seItem.card !== 'main' && !list.some(d => d.id === seItem.card)) html += `<option value="${esc(seItem.card)}">Saved sound card — not connected</option>`;
  sel.innerHTML = html;
  sel.value = seItem.card || 'main';
}
// the YouTube live channels of Settings › YouTube
function fillSchedLiveChannels() {
  const sel = $('#seLiveCh'); if (!sel) return;
  const list = COLL.live || [];
  sel.hidden = !list.length;
  sel.innerHTML = '<option value="">Add a YouTube live channel…</option>' + list.map(c => `<option value="${esc(c.path)}">${esc(c.name)}</option>`).join('');
}
$('#seLiveCh').addEventListener('change', (e) => {
  const url = e.target.value; e.target.value = ''; if (!url) return;
  const c = (COLL.live || []).find(x => x.path === url); if (!c) return;
  seAdd([{ path: c.path, name: `${c.name} — live`, sub: 'YouTube live' }]);
  toast(`Added “${c.name}” — it plays what the channel streams live at the scheduled time. Give each time an end time (“until”)`);
});
async function fillSchedPlaylists() {
  const sel = $('#sePlaylist');
  const r = PLS || await q('playlists', {}, true);
  const items = (r && r.items) || [];
  sel.innerHTML = '<option value="">Add a playlist…</option>' + items.map(p => `<option value="${esc(p.name)}">${esc(p.name)} (${p.count})</option>`).join('');
}
function seAdd(list) {
  let n = 0;
  for (const s of list) {
    if (!s || !s.path) continue;
    seItem.songs.push({ path: s.path, name: s.name || '', sub: s.sub || '' }); n++;
  }
  renderEditor();
  if (n) toast(n === 1 ? `Added “${list[0].name || 'song'}”` : `Added ${n} songs`);
}
// where a schedule song plays from: [badge class, badge text, more]
const slashes = (x) => String(x || '').replace(/\\/g, '/');
const under = (p, root) => { if (!root) return false; p = slashes(p); root = slashes(root).replace(/\/+$/, ''); return p === root || p.startsWith(root + '/'); };
function seWhere(s) {
  const roots = (SCHED && SCHED.roots) || {}, folder = SCHED && SCHED.folder;
  const fromText = (p) => (under(p, roots.nas) ? 'NAS' : under(p, roots.media) ? 'pendrive' : '') + ' › ' + slashes(p).split('/').slice(-2, -1)[0];
  if (liveLinkOf(s.path)) return ['yt', 'YouTube live', '· what the channel streams live at the time — needs the internet'];
  if (ytIdOf(s.path)) return ['yt', 'YouTube', '· streamed, needs the internet'];
  if (s.where === 'gone') return ['gone', 'Not found', '· ' + s.path];
  const remote = under(s.path, roots.nas) || under(s.path, roots.media);
  if (remote) return s.where === 'wait' ? ['wait', 'Waiting to be copied to the Pi', '· is the NAS on? (' + fromText(s.path) + ')'] : ['wait', 'Copied to the Pi when you save', '· from the ' + fromText(s.path)];
  if (s.from) return ['pi', 'On the Pi', '· copied from the ' + fromText(s.from)];
  return ['pi', 'On the Pi', s.sub && !/^On the Pi/.test(s.sub) ? '· ' + s.sub : (folder && under(s.path, folder) ? '· Scheduled folder' : '')];
}
// "Add file": from this computer (uploaded to the Pi's Scheduled folder), or a file on the Pi / pendrive / NAS
$('#seFileUp').onclick = () => { $('#seFiles').value = ''; $('#seFiles').click(); };
$('#seFiles').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])]; if (!files.length) return;
  const dir = SCHED && SCHED.folder;
  if (!dir) { toast('The Scheduler is not ready yet — try again in a moment', true); return; }
  const it = seItem;
  const done = await uploadFiles(files, { dir, keepDir: false });
  if (done.length && seItem && seItem === it) seAdd(done.map(p => ({ path: p, name: slashes(p).split('/').pop().replace(/\.[^.]+$/, ''), sub: '' })));
});
let sePickDir = '';
$('#seFilePi').onclick = async () => {
  const it = seItem;
  const list = await pickFolder({ title: 'Add songs to the schedule', ok: 'Add to the schedule', files: true, start: sePickDir,
    note: 'Open a folder and click the songs to choose them. Songs on the NAS or a pendrive are copied to the Pi when you save the schedule.' });
  if (!list || !list.length || !seItem || seItem !== it) return;
  sePickDir = list[0].path.replace(/[\\/][^\\/]*$/, '');
  seAdd(list.map(f => ({ path: f.path, name: f.name.replace(/\.[^.]+$/, ''), sub: '' })));
};

// ---- Settings › Backup: the player's settings, and the whole SD card, on the NAS ----
let BK = null;
const loadBackup = loader(async () => { const r = await q('backup', {}, true); if (r.ok) { BK = r; renderBackup(); } });
const bkWhen = (at) => (at ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const bkName = (name) => { const m = /(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)/.exec(name); return m ? `${m[1]} ${m[2]}:${m[3]}` : name; };
function bkLast(l, what) {
  if (!l) return `No ${what} yet`;
  return l.ok ? `${bkWhen(l.at)} · <span class="se-where pi">OK</span>${l.size ? ' · ' + fmtBytes(l.size) : ''}`
    : `${bkWhen(l.at)} · <span class="se-where gone">not made</span> ${esc(l.error || '')}`;
}
function renderBackup() {
  const b = BK, box = $('#bkBox'); if (!b || !box) return;
  const img = b.image && b.image.state === 'running' ? b.image : null;
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const opt = (list, v) => list.map(([k, l]) => `<option value="${k}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  box.innerHTML = `
    <div class="pl-folder"><i>${svg('nas')}</i><div class="t"><div>Backup folder on the NAS</div><div class="sub">${esc(b.hostDir || 'Add a NAS first (Settings › Storage › NAS)')}</div></div></div>
    <div class="set-row inline"><button id="bkFolder">Choose folder…</button></div>

    <div class="bk-part"><b>Player backup</b> — settings, schedules, playlists, favourites and the Scheduled songs</div>
    <div class="set-row"><label class="check"><input type="checkbox" id="bkDaily"${b.daily ? ' checked' : ''}> Every day at</label> <input type="time" id="bkTime" class="bk-time" value="${esc(b.time)}"></div>
    <label class="set-row check"><input type="checkbox" id="bkAfter"${b.afterChange ? ' checked' : ''}> Also a few minutes after a schedule or a setting changes</label>
    <label class="set-row">Keep the newest <select id="bkKeep">${opt([[7, '7'], [14, '14'], [30, '30'], [60, '60']], b.keep)}</select></label>
    <div class="set-row bk-last">Last backup: ${bkLast(b.last, 'backup')}</div>
    <div class="set-row inline">
      <button id="bkNow" class="primary"${b.busy ? ' disabled' : ''}>${b.busy ? 'Backing up…' : 'Back up now'}</button>
      <button id="bkExport" title="Download the settings backup to this computer">Export to this computer</button>
      <button id="bkImport" title="Put back a backup file from this computer">Import from this computer…</button>
    </div>
    <details class="bk-list"${b.backups.length ? '' : ' hidden'}><summary>Restore from the NAS (${b.backups.length})</summary>
      ${b.backups.map((x, i) => `<div class="row bk-row"><div class="t"><div>${esc(bkName(x.name))}</div><div class="sub">${esc(x.host)}${x.host === b.host ? ' (this Pi)' : ''} · ${fmtBytes(x.size)}</div></div><button data-bkr="${i}">Restore</button></div>`).join('')}
    </details>

    <div class="bk-part"><b>Full SD card image</b> — the whole Pi, ready to write onto a new SD card</div>
    <label class="set-row">Automatically <select id="bkImgAuto">${opt([['off', 'Off'], ['weekly', 'Every week'], ['monthly', 'Every month (on the 1st)']], b.imageAuto)}</select></label>
    <div class="set-row"${b.imageAuto === 'off' ? ' hidden' : ''}>${b.imageAuto === 'weekly' ? `On <select id="bkImgDay">${opt(days.map((d, i) => [i, d]), b.imageDay)}</select>` : ''} at <input type="time" id="bkImgTime" class="bk-time" value="${esc(b.imageTime)}"></div>
    <label class="set-row">Keep the newest <select id="bkImgKeep">${opt([[1, '1'], [2, '2'], [3, '3'], [4, '4']], b.imageKeep)}</select></label>
    <div class="set-row bk-last">Last image: ${bkLast(b.lastImage, 'image')}</div>
    ${img ? `<div class="bk-progress"><div class="bk-bar"><i id="bkBar" style="width:${img.pct || 0}%"></i></div><span id="bkStep">${esc(img.step || 'Making the image')} · ${img.pct || 0}%</span> <button id="bkImgStop">Stop</button></div>`
      : `<div class="set-row inline"><button id="bkImgNow" class="primary">Make an image now</button></div>`}
    ${b.images.length ? `<div class="bk-images">${b.images.map(x => `<div class="sub">${esc(x.name)} · ${fmtBytes(x.size)}</div>`).join('')}</div>` : ''}
    <div class="set-note">The music plays on while the image is made (10–30 minutes). <b>To build a new SD card:</b> on a PC open Raspberry Pi Imager → Choose OS → <i>Use custom</i> → choose the newest .img in the backup folder's <i>images</i> folder → choose the new SD card → Write. Put it in the Pi: it starts as it was. On a bigger card, the extra space is used after <i>sudo raspi-config</i> → Advanced Options → Expand Filesystem.</div>`;
}
async function bkSet(x) { const r = await q('backupSet', x, true); if (!r.ok) toast(r.error || 'Not saved', true); loadBackup(); }
$('#bkBox').addEventListener('change', (e) => {
  const id = e.target.id;
  if (id === 'bkDaily') bkSet({ daily: e.target.checked });
  else if (id === 'bkTime' && e.target.value) bkSet({ time: e.target.value });
  else if (id === 'bkAfter') bkSet({ afterChange: e.target.checked });
  else if (id === 'bkKeep') bkSet({ keep: +e.target.value });
  else if (id === 'bkImgAuto') bkSet({ imageAuto: e.target.value });
  else if (id === 'bkImgDay') bkSet({ imageDay: +e.target.value });
  else if (id === 'bkImgTime' && e.target.value) bkSet({ imageTime: e.target.value });
  else if (id === 'bkImgKeep') bkSet({ imageKeep: +e.target.value });
});
// after a restore the player restarts (maybe with the backup's remote key): open the page again with it
function bkAfterRestore(r) { setTimeout(() => { location.href = '/?k=' + encodeURIComponent(r.key || KEY); }, 6000); }
$('#bkBox').addEventListener('click', async (e) => {
  const t = e.target.closest('button'); if (!t || !BK) return;
  if (t.id === 'bkFolder') {
    const p = await pickFolder({ title: 'Backup folder on the NAS', ok: 'Keep backups here', start: BK.folder || ((BK.nasShares[0] || {}).path || ''),
      note: 'Choose a folder on the NAS (or make one, e.g. “BK-Audio-Player-Backup”). A folder named after this Pi is made inside it.' });
    if (p) { await q('backupFolder', { path: p }); loadBackup(); }
  } else if (t.id === 'bkNow') { t.disabled = true; t.textContent = 'Backing up…'; await q('backupNow', {}); loadBackup(); }
  else if (t.id === 'bkExport') location.href = '/api/backup.json?k=' + encodeURIComponent(KEY);
  else if (t.id === 'bkImport') { $('#bkFile').value = ''; $('#bkFile').click(); }
  else if (t.dataset.bkr !== undefined) {
    const x = BK.backups[+t.dataset.bkr]; if (!x) return;
    const sure = await confirmBox({ message: `Restore the backup of ${bkName(x.name)} (${x.host})?`, ok: 'Restore', danger: true,
      detail: 'Settings, schedules, playlists and favourites become the backup’s; Scheduled songs missing here are copied back from the NAS. This Pi’s NAS connections and backup settings stay. The player restarts.' });
    if (!sure) return;
    const r = await q('backupRestore', { file: x.file });
    if (r.ok) bkAfterRestore(r);
  } else if (t.id === 'bkImgNow') {
    const sure = await confirmBox({ message: 'Make a full image of the SD card on the NAS now?', ok: 'Make the image',
      detail: 'The music plays on. It takes 10–30 minutes and needs about as much space on the NAS as the Pi uses.' });
    if (sure) { await q('imageStart', {}); setTimeout(loadBackup, 1500); }
  } else if (t.id === 'bkImgStop') { await q('imageStop', {}); setTimeout(loadBackup, 2500); }
});
$('#bkFile').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { toast('That file is not a backup', true); return; }
  const sure = await confirmBox({ message: `Restore “${f.name}”?`, ok: 'Restore', danger: true,
    detail: 'Settings, schedules, playlists and favourites become the backup’s. This Pi’s NAS connections and backup settings stay. The player restarts.' });
  if (!sure) return;
  const r = await q('backupImport', { data });
  if (r.ok) bkAfterRestore(r);
});
// an SD card image being made: the progress, live
let bkWasRunning = false;
function bkProgress() {
  const img = ST.backup && ST.backup.image;
  if (img && $('#bkBar')) { $('#bkBar').style.width = (img.pct || 0) + '%'; $('#bkStep').textContent = `${img.step || 'Making the image'} · ${img.pct || 0}%`; }
  const running = !!(ST.backup && (ST.backup.image || ST.backup.busy));
  if (running !== bkWasRunning) { bkWasRunning = running; if (!$('#settingsModal').hidden) loadBackup(); }
}

// ---- Settings › TV screen: a picture by the date on the Pi's HDMI port ----
let TV = null, tvSeen = '', tvUpDate = '', tvTextDraft = null, tvPickOpen = false, tvKeepOwn = false;
let tvSecsOwn = false, tvVidDaySel = 0, tvUpKind = '', tvYtDraft = null, tvSlideOwn = false;
const KEEP_PRESETS = [0, 7, 30, 90, 365];
const START_PRESETS = [30, 60, 120, 300];
const SLIDE_PRESETS = [3, 5, 8, 10, 15, 20, 30, 60];
// a slideshow picture's small copy
function tvSlideThumb(name, mtime, cls = '') {
  return `<span class="tv-thumb ${cls}"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}&slide=1&v=${Math.round(mtime || 0)}" alt="" loading="lazy" onerror="this.classList.add('bad')"></span>`;
}
// a video's small picture (made by the Pi from a second in; none without ffmpeg)
function tvVidThumb(name, mtime, cls = '') {
  return `<span class="tv-thumb vid ${cls}"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}&video=1&v=${Math.round(mtime || 0)}" alt="" loading="lazy" onerror="this.classList.add('bad')"></span>`;
}
// a YouTube link's picture (YouTube's own, for a video); a playlist / a channel: the YouTube mark
function tvYtThumb(link, cls = '') {
  const id = (/[?&]v=([\w-]{11})/.exec(String(link || '')) || [])[1];
  return id ? `<span class="tv-thumb vid ${cls}"><img src="https://i.ytimg.com/vi/${id}/mqdefault.jpg" alt="" loading="lazy" onerror="this.classList.add('bad')"></span>`
    : `<span class="tv-thumb yt ${cls}"><span>${/playlist/.test(String(link)) ? 'Playlist' : link ? 'Live' : ''}</span></span>`;
}
// the start screen preview's address changes when something on it changes (the Pi makes it again)
function tvStartV(t, def) {
  const s = JSON.stringify([t.startText, t.startQr, t.startPath, t.rotate, t.fit, def ? def.name + def.mtime : '']);
  let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
const loadTv = loader(async () => { const r = await q('tv', {}, true); if (r.ok) { TV = r; renderTv(); } });
const tvSrc = (name, mtime, prev = true) => `/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}${prev ? '&prev=1' : ''}&v=${Math.round(mtime || 0)}`;
const tvDay = (date, long) => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' }); };
const tvDmy = (date) => date.split('-').reverse().join('-');
function tvThumb(name, mtime, cls = '') {
  return name ? `<span class="tv-thumb ${cls}"><img src="${tvSrc(name, mtime)}" alt="" loading="lazy" onerror="this.classList.add('bad')"></span>` : `<span class="tv-thumb ${cls} black"></span>`;
}
function renderTv() {
  // BK (Pi) Player: no "TV screen (HDMI)" section on this page (the TV's modes are on the Home screen) — only the Start screen
  const t = TV, box = $('#tvBox'); if (!t) return;
  // typing in a box while the TV changes: the box keeps the typing place
  const a0 = document.activeElement;
  const typing = a0 && ['tvStartText', 'tvYtLink', 'tvStartSecsOwn', 'tvKeepDays', 'tvSlideSecsOwn'].includes(a0.id) ? { id: a0.id, value: a0.value, s: a0.selectionStart, e: a0.selectionEnd } : null;
  if (box) drawTv(t, box);
  if ($('#tvStartBox')) drawTvStart(t, $('#tvStartBox'));          // Settings › Start screen
  tvStartSection(t.enabled);
  if (tsItem && !$('#tvSchedModal').hidden) tsRenderMore();          // the TV Scheduler's lists of pictures / videos / links
  const a = typing && document.getElementById(typing.id);
  if (a) { a.value = typing.value; a.focus(); try { a.setSelectionRange(typing.s, typing.e); } catch {} }
}
function drawTv(t, box) {
  const n = t.now || {}, files = t.files || [], videos = t.videos || [];
  // enabled: the switch at the top; the tabs choose what the TV shows (one is always chosen)
  const active = t.enabled ? (['videos', 'youtube', 'slideshow'].includes(t.mode) ? t.mode : 'pictures') : '';
  const vids = active === 'videos', yt = active === 'youtube', sl = active === 'slideshow';
  // what shows now — a TV Scheduler time's kind, else the tab's: "Now on the TV" follows it
  const nm = active && ['pictures', 'videos', 'youtube', 'slideshow'].includes(n.mode) ? n.mode : active;
  const nv = nm === 'videos', nyt = nm === 'youtube', nsl = nm === 'slideshow';
  const fileOf = (name) => files.find(f => f.name === name);
  const vidOf = (name) => videos.find(f => f.name === name);
  const opt = (list, v) => list.map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  // the switch: disabled — nothing plays on the HDMI port and the TV's own player does not run (a Pi for audio only)
  const power = `<label class="check tv-power"><input type="checkbox" id="tvOn"${t.enabled ? ' checked' : ''}> <span><b>Enable the TV screen</b> (HDMI)</span></label>`;
  // the three tabs: what the TV shows — one at a time
  const tab = (m, label, tip) => `<button class="tv-tab${active === m ? ' on' : ''}" data-tvmode="${m}" title="${esc(tip)}"><span class="tv-tick">${active === m ? '✓' : ''}</span><span>${esc(label)}</span></button>`;
  // the TV Scheduler: its own times on the TV (the tab chosen shows between them) — the next two
  const sc = t.sched || {};
  const coming = (sc.coming || []).map(c => `${c.today ? '' : tvDay(c.date) + ' '}${c.from}–${c.until} ${c.label}`).join(' · ');
  const onNow = n.sched ? `On now until ${n.sched.until}: ${n.sched.label}` : n.skipped ? `Set aside until ${n.skipped.until}` : '';
  const schedRow = `<div class="tv-sched-row"><button id="tvSchedOpen" title="Times of their own on the TV (pictures 07:00–08:00, videos 19:00–20:00 …) — between them the tab chosen here">${icon('clock')}<span>TV Scheduler…</span></button>
    <span class="sub">${!sc.count ? 'Show something else at set times — then back to the tab chosen here' : !sc.on ? 'Off — the tab chosen here shows all the time'
      : esc([onNow, coming ? `Next: ${coming}` : onNow ? '' : 'No TV time coming up'].filter(Boolean).join(' · '))}</span></div>`;
  const tabs = power + `<div class="tv-tabs">${tab('pictures', 'Pictures', 'Show a picture by the date on the TV')}${tab('videos', 'Videos (loop)', 'Play a video by the day of the month, again and again without a break')}${tab('youtube', 'YouTube link', 'Play a YouTube video (in a loop), a live stream or a playlist on the TV')}${tab('slideshow', 'Slideshow', 'The pictures of the slideshow folder one after another, with background music')}</div>` + schedRow;
  box.classList.remove('portrait', 'fill', 'stretch');
  if (!active) {
    box.innerHTML = power + '<div class="set-note">Disabled: nothing plays on the HDMI port, and the TV screen’s own player program does not run — no memory or processor time is used. Right for a Pi that only plays audio. The phone remote and Companion hide the TV controls meanwhile.</div>';
    return;
  }
  const portLabel = (p) => `${p.label}${p.id === 'HDMI-A-1' ? ' (next to the power socket)' : ''} — ${p.status === 'connected' ? 'TV connected' + (p.mode ? ', ' + p.mode : '') : 'nothing connected'}${p.pretend ? ' (pretend)' : ''}`;
  const ports = [['auto', 'Automatic — the port a TV is connected to'], ...t.ports.map(p => [p.id, portLabel(p)])];
  if (t.port !== 'auto' && !t.ports.some(p => p.id === t.port)) ports.push([t.port, `${t.port} — not on this Pi`]);
  const def = t.defaultFile ? fileOf(t.defaultFile) : null;
  const dvid = t.defaultVideoFile ? vidOf(t.defaultVideoFile) : null;
  // a vertical TV (turned 90° / 270°): the previews are tall, as the TV looks; fill / stretch as on the TV
  const vertical = +t.rotate === 90 || +t.rotate === 270;
  box.classList.toggle('portrait', vertical);
  box.classList.toggle('fill', t.fit === 'fill');
  box.classList.toggle('stretch', t.fit === 'stretch');

  // ---- now on the TV, and the choices until midnight (or the next TV Scheduler change)
  const kind = nv ? 'video' : nyt ? 'YouTube link' : nsl ? 'slideshow' : 'picture';
  const slides = t.slides || [];
  const hu = ` (until ${n.holdUntil || 'midnight'})`;
  const what = { start: `Start screen${n.left ? ` (${n.left} s more)` : ''}`, today: `Today’s ${kind}`,
    default: nv && n.video ? `The default video${n.held ? hu : n.note ? ` — ${n.note}` : ''}` : n.held ? `The default screen${hu}` : n.note ? `The default screen — ${n.note}` : 'The default screen',
    image: n.held ? `A chosen ${nsl ? 'slideshow picture' : kind}${hu}` : n.sched ? `The scheduled ${kind}` : `A chosen ${kind}`, blank: n.held ? `Black screen${hu}` : 'Black screen',
    youtube: n.opening ? 'Opening the YouTube link…' : n.held ? `Another YouTube link${hu}` : 'The YouTube link', slides: 'The slideshow',
    none: `The default screen, without a default picture${n.note ? ` — ${n.note}` : ''}` }[n.what] || '';
  // a TV Scheduler time on now (with "show the tab's screen instead"), or one set aside by hand (with "back to it")
  const normal = { pictures: 'the picture of the day', videos: 'the video of the day', youtube: 'the YouTube link', slideshow: 'the slideshow' }[active] || 'the tab chosen';
  const schedNow = n.sched ? `<div class="tv-sched-now">${icon('clock')}<span>TV Scheduler: <b>${esc(n.sched.label)}</b> ${esc(n.sched.from)}–${esc(n.sched.until)}${n.sched.name ? ` (${esc(n.sched.name)})` : ''}, then ${esc(normal)}</span><button id="tvSchedSkip" class="text-btn" title="Show ${esc(normal)} instead, until ${esc(n.sched.until)}">Show ${esc(normal)} now</button></div>`
    : n.skipped ? `<div class="tv-sched-now">${icon('clock')}<span>The TV Scheduler’s <b>${esc(n.skipped.label)}</b> is set aside until ${esc(n.skipped.until)}</span><button id="tvSchedBack" class="text-btn">Back to the TV Scheduler</button></div>` : '';
  const slideOf = (name) => slides.find(f => f.name === name);
  const nowThumb = n.slideshow && n.first ? tvSlideThumb(n.first, (slideOf(n.first) || {}).mtime, 'big') : n.slide && n.name ? tvSlideThumb(n.name, (slideOf(n.name) || {}).mtime, 'big') : n.youtube ? tvYtThumb(n.link, 'big') : n.video && n.name ? tvVidThumb(n.name, (vidOf(n.name) || {}).mtime, 'big') : (n.shown || n.error) && n.name && fileOf(n.name) ? tvThumb(n.name, fileOf(n.name).mtime, 'big') : tvThumb('', 0, 'big');
  const holdKind = !t.hold ? 'auto' : t.hold.what === 'image' || t.hold.what === 'video' ? 'custom' : t.hold.what;
  // (during a TV Scheduler time of one picture / video / the default picture / black: its button is "the scheduled …")
  const fixed = n.sched && ['picture', 'video', 'default', 'black'].includes(n.sched.show);
  const autoWord = fixed ? 'The scheduled screen' : null;
  const seg = (nv ? [['auto', autoWord || 'Video of the day'], ['default', 'Default video'], ['blank', 'Black screen'], ['custom', 'Custom video…']]
    : nyt ? [['auto', 'The YouTube link'], ['default', 'Default picture'], ['blank', 'Black screen']]
    : nsl ? [['auto', 'Slideshow'], ['default', 'Default picture'], ['next', 'Next picture ›']]       // (no black screen in the slideshow)
    : [['auto', autoWord || 'Picture of the day'], ['default', 'Default picture'], ['blank', 'Black screen'], ['custom', 'Custom picture…']])
    .map(([k, l]) => `<button data-tvshow="${k}"${holdKind === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('');
  // the sound (videos, YouTube): mute at hand; muted by itself while the player uses the same sound card
  const soundLine = nv || nyt || nsl ? `<div class="set-row inline tv-sound-now"><button id="tvMute" class="${t.mute ? 'on' : ''}" title="${t.mute ? 'Muted — click for sound' : 'Click to mute the TV’s sound'}">${t.mute ? '🔇 Muted' : '🔊 Sound on'}</button>
        <span class="sub">${t.sound === 'off' ? 'No sound (Sound card: no sound)' : n.autoMuted ? `<span class="tv-auto">${esc(n.soundNote || 'Muted while the music plays on the same sound card')}</span>` : n.soundNote ? esc(n.soundNote) : t.mute ? '' : `Volume ${t.volume}%`}</span></div>` : '';
  const cu = n.choiceUntil || 'midnight';
  const pick = !tvPickOpen || nyt || nsl ? '' : nv ? `
    <div class="tv-pick">
      <div class="sub">Click a video to play it on the TV (in a loop) until ${esc(cu)} — or add one from this computer.</div>
      <div class="tv-days tv-pick-grid">${videos.map((f, i) => `<button class="tv-day${t.hold && t.hold.what === 'video' && t.hold.name === f.name ? ' today' : ''}" data-tvvid="${i}" title="Play “${esc(f.name)}” until ${esc(cu)}">${tvVidThumb(f.name, f.mtime)}<span class="tv-dn">${esc(f.name)}</span></button>`).join('') || '<div class="sub">No videos on the Pi yet.</div>'}</div>
      <div class="set-row inline"><button id="tvAddCustomV" class="primary">Add a video from this computer…</button><button id="tvPickClose">Close</button></div>
    </div>` : `
    <div class="tv-pick">
      <div class="sub">Click a picture to show it on the TV until ${esc(cu)} — or add one from this computer.</div>
      <div class="tv-days tv-pick-grid">${files.map((f, i) => `<button class="tv-day${t.hold && t.hold.what === 'image' && t.hold.name === f.name ? ' today' : ''}" data-tvimg="${i}" title="Show “${esc(f.name)}” until ${esc(cu)}">${tvThumb(f.name, f.mtime)}<span class="tv-dn">${esc(f.name)}</span></button>`).join('') || '<div class="sub">No pictures on the Pi yet.</div>'}</div>
      <div class="set-row inline"><button id="tvAddCustom" class="primary">Add a picture from this computer…</button><button id="tvPickClose">Close</button></div>
    </div>`;
  const nowBlock = `
    <div class="tv-now">
      ${nowThumb}
      <div class="t">
        <div class="sub">Now on the TV</div>
        <div><b>${esc(what)}</b></div>
        ${n.name ? `<div class="sub">${esc(n.name)}${n.video ? ' · plays in a loop' : ''}</div>` : ''}
        ${n.error ? `<div class="tv-err tv-problem"><b>The TV player has a problem.</b> ${esc(n.error)} <span class="sub">It tries again by itself.</span></div>` : ''}
        ${schedNow}
        ${ST.clockWait && !nyt && !nsl ? `<div class="set-row inline"><button id="tvClockSet" class="primary" title="No internet: set the Pi’s clock to the time of this computer / phone (${esc(devTime())})">Set the Pi’s clock to this device’s time</button></div>` : ''}
        <div class="seg yt-seg tv-seg">${seg}</div>
        ${n.slideshow && n.music ? `<div class="sub">♪ ${esc(n.music)}${t.slideLoop ? ' · again and again' : ''}</div>` : ''}
        <div class="sub">${cu !== 'midnight' ? `A choice here lasts until ${esc(cu)} — the next TV Scheduler change.`
          : `A choice here lasts until midnight; then ${nyt ? 'the YouTube link plays' : nsl ? 'the slideshow plays' : `the ${kind} of the day ${nv ? 'plays' : 'shows'}`} again.`}</div>
        ${soundLine}
        <div class="sub tv-stats" id="tvStats" title="How the TV’s own player is doing (every 5 seconds while this section is open)">${esc(tvStatsText(tvStatsLast))}</div>
      </div>
    </div>
    ${pick}`;

  // ---- the screen (both kinds)
  const screenBlock = `
    <label class="set-row">HDMI port <select id="tvPort">${opt(ports, t.port)}</select></label>
    <label class="set-row">${vids ? 'Picture size' : 'Picture'} <select id="tvFit">${opt([['fit', 'Fit — the whole picture, black bars where it doesn’t fill the screen'], ['fill', 'Fill the screen — the edges are cut off'], ['stretch', 'Stretch to the screen']], t.fit)}</select></label>
    <div class="set-row">Screen <span class="seg yt-seg tv-orient"><button data-tvorient="h"${vertical ? '' : ' class="on"'} title="A TV standing normally (wide)">Horizontal</button><button data-tvorient="v"${vertical ? ' class="on"' : ''} title="A TV turned on its side (tall)">Vertical</button></span></div>
    <div class="set-row">Way up <span class="seg yt-seg tv-orient">${(vertical
      ? [[90, 'Top on the right', 'The top of the picture shows on the right side of the screen'], [270, 'Top on the left', 'The top of the picture shows on the left side of the screen']]
      : [[0, 'Normal', 'The TV stands the usual way'], [180, 'Upside down', 'The TV hangs upside down (from the ceiling)']])
      .map(([r, l, tip]) => `<button data-tvrot="${r}" title="${esc(tip)}"${+t.rotate === r ? ' class="on"' : ''}>${esc(l)}</button>`).join('')}</span></div>
    ${vertical ? `<div class="set-note">“Top on the right / left” is where the top of the picture shows on the screen. Turn the TV on its side, then choose the one where the picture stands upright. ${vids ? 'Videos' : 'Pictures'} made upright (1080 × 1920) fill a vertical TV.</div>` : ''}`;

  // ---- the pictures
  const keepOwn = tvKeepOwn || !KEEP_PRESETS.includes(+t.keepDays);     // a number of days of one's own
  const keepRow = `<div class="set-row tv-keep">Remove ${vids ? 'videos for one date' : 'pictures'} of past days <select id="tvKeep">${opt([[0, 'Never — keep them all'], [7, 'After 7 days'], [30, 'After 30 days'], [90, 'After 90 days'], [365, 'After a year'], ['custom', 'After … days (choose)']], keepOwn ? 'custom' : t.keepDays)}</select>
      ${keepOwn ? `<span class="tv-keep-own">after <input type="number" id="tvKeepDays" min="1" max="3650" step="1" value="${+t.keepDays || 60}"> days <button id="tvKeepSave"${tvKeepOwn && !KEEP_PRESETS.includes(+t.keepDays) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>`;
  // ---- the sound of videos and YouTube: the card, mute, the volume
  let soundBlock = '';
  if (vids || yt || sl) {
    const cards = [['tv', t.tvSound || 'The TV (through the HDMI cable)'], ['off', 'No sound'], ...(t.soundCards || []).map(d => [d.id, d.label]), ['default', 'System default']];
    if (!cards.some(([k]) => k === t.sound)) cards.push([t.sound, `${t.soundName || t.sound} — not connected`]);
    const sn = t.soundNow || {};
    soundBlock = `
    <div class="bk-part"><b>Sound</b> — of the ${yt ? 'YouTube link' : sl ? 'background music' : 'videos'}</div>
    <label class="set-row">Sound card <select id="tvSound">${opt(cards, t.sound)}</select></label>
    <div class="set-row tv-vol">Volume <input type="range" id="tvVol" min="0" max="100" step="1" value="${+t.volume}"${t.sound === 'off' ? ' disabled' : ''}> <span id="tvVolN">${+t.volume}%</span>
      <button id="tvMute2" class="${t.mute ? 'on' : ''}"${t.sound === 'off' ? ' disabled' : ''}>${t.mute ? '🔇 Muted' : 'Mute'}</button></div>
    ${sn.note ? `<div class="set-note ${sn.auto ? 'tv-auto' : ''}">${esc(sn.note)}</div>` : ''}
    <div class="set-note">${sl
      ? 'When a song, pre-listen or a phone plays on the same sound card, the background music stops by itself and starts again when the player stops — a sound card plays one sound at a time, and the audio player comes first.'
      : 'When a song, pre-listen or a phone plays on the same sound card, the TV’s sound is muted by itself and comes back when the player stops — a sound card plays one sound at a time, and the music comes first.'}</div>`;
  }
  let lib;
  if (sl) {
    // ---- the slideshow: its own folder of pictures, the time each, the order, its background music
    const secsOwn = tvSlideOwn || !SLIDE_PRESETS.includes(+t.slideSecs);
    const secsLabel = (s) => (s < 60 ? `${s} second${s === 1 ? '' : 's'}` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} minute${s > 60 ? 's' : ''}`);
    const hiddenN = slides.filter(f => f.hidden).length;
    const rows = slides.map((f, i) => `<div class="row tv-row tv-slide${f.hidden ? ' is-hidden' : ''}">${tvSlideThumb(f.name, f.mtime)}<div class="t"><div>${esc(f.name)}</div><div class="sub">${f.hidden ? '<span class="se-where wait">hidden</span> ' : ''}${i + 1} of ${slides.length} · ${fmtBytes(f.size)}${f.scheduled ? ` · ${f.scheduled} TV Scheduler time${f.scheduled === 1 ? '' : 's'}` : ''}</div></div>
        <button data-tvslidenow="${i}" title="Show this picture on the TV until midnight${f.hidden ? ' (it stays hidden from the slideshow)' : ''}">Show now</button>
        <button data-tvslidehide="${i}" title="${f.hidden ? 'Put this picture back in the slideshow' : 'Leave this picture out of the slideshow — it stays in the list, and can still be shown'}">${f.hidden ? 'Unhide' : 'Hide'}</button>
        <button data-tvslidedel="${i}" class="danger" title="${f.scheduled ? 'It has a TV Scheduler time — delete that time first' : 'Delete this picture from the slideshow'}">Delete</button></div>`).join('');
    const musics = t.musicFiles || [];
    const mrows = musics.map((f, i) => `<div class="row tv-row${f.name === t.slideMusic ? ' on' : ''}"><span class="tv-thumb tv-music">♪</span><div class="t"><div>${esc(f.name)}</div><div class="sub">${f.name === t.slideMusic ? '<span class="se-where pi">chosen</span> ' : ''}${fmtBytes(f.size)}</div></div>
        ${f.name === t.slideMusic ? '' : `<button data-tvmusicuse="${i}" title="The background music of the slideshow">Use</button>`}<button data-tvmusicdel="${i}" class="danger" title="Delete this music file from the Pi">Delete</button></div>`).join('');
    lib = `
    <div class="bk-part"><b>Slideshow</b> — the pictures in their own folder (${esc(t.slideFolder || '')}), one after another, again and again. The Pi starts straight into the slideshow every time it is switched on (no start screen).</div>
    <div class="set-row inline tv-add">
      <button id="tvAddSlides" class="primary" title="Choose pictures on this computer — several at once">Add pictures…</button>
      <span class="sub">${slides.length ? `${slides.length} picture${slides.length === 1 ? '' : 's'}${hiddenN ? ` (${hiddenN} hidden)` : ''}, in the order of their names (1, 2, … 10)` : 'No pictures yet'}</span>
    </div>
    <div class="set-row tv-keep">Change the picture every <select id="tvSlideSecs">${opt([...SLIDE_PRESETS.map(s => [s, secsLabel(s)]), ['custom', 'Seconds of my own…']], secsOwn ? 'custom' : t.slideSecs)}</select>
      ${secsOwn ? `<span class="tv-keep-own"><input type="number" id="tvSlideSecsOwn" min="1" max="3600" step="1" value="${+t.slideSecs || 10}"> seconds <button id="tvSlideSecsSave"${tvSlideOwn && !SLIDE_PRESETS.includes(+t.slideSecs) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>
    <div class="set-row">Order <span class="seg yt-seg tv-orient">${[['name', 'By name'], ['shuffle', 'Shuffle']].map(([k, l]) => `<button data-tvslideorder="${k}"${(t.slideOrder || 'name') === k ? ' class="on"' : ''}>${l}</button>`).join('')}</span></div>
    <div class="set-note">The pictures change without a black gap. JPG, PNG, WebP, BMP or GIF; a picture with the same name replaces the old one. Upright pictures fill a vertical TV (Screen › Vertical below). <b>Show now</b> puts one picture on the TV until midnight, <b>Hide</b> leaves one out of the slideshow without deleting it, and a picture with a TV Scheduler time cannot be deleted until that time is deleted.</div>
    <details class="bk-list tv-list"${slides.length ? ' open' : ' hidden'}><summary>The slideshow’s pictures (${slides.length}${hiddenN ? `, ${hiddenN} hidden` : ''})</summary>${rows}</details>
    <div class="bk-part"><b>Background music</b> — plays while the slideshow is on the TV (${esc(t.musicFolder || '')})</div>
    <label class="set-row">Music <select id="tvSlideMusic">${opt([['', musics.length ? 'None — no music' : 'None — add a music file'], ...musics.map(f => [f.name, f.name])], t.slideMusic || '')}</select></label>
    <div class="set-row inline tv-add">
      <button id="tvAddMusic" title="An MP3 (or M4A, OGG, FLAC, WAV) from this computer">Add music…</button>
      <label class="check"><input type="checkbox" id="tvSlideLoop"${t.slideLoop !== false ? ' checked' : ''}> Loop the music without a break</label>
    </div>
    ${t.musicErr ? `<div class="tv-err tv-problem"><b>The slideshow music has a problem.</b> ${esc(t.musicErr)}</div>` : ''}
    <div class="set-note">With <b>Loop</b>, the music starts again at once when it ends — the end joins the start without a pause (an MP3 made from a looping track loops seamlessly). Without it, the music plays once. Sound card, volume and mute: under <b>Sound</b> below.</div>
    <details class="bk-list tv-list"${musics.length ? '' : ' hidden'}><summary>Music files (${musics.length})</summary>${mrows}</details>`;
  } else if (yt) {
    // ---- the YouTube link: a video (in a loop), a live stream, a playlist
    const links = (t.ytLinks || []).map((l, i) => `<div class="row tv-row${l.link === t.ytLink ? ' on' : ''}">${tvYtThumb(l.link)}<div class="t"><div>${esc(l.title || (/playlist/.test(l.link) ? 'YouTube playlist' : 'YouTube video'))}</div><div class="sub">${l.link === t.ytLink ? '<span class="se-where pi">on the TV</span> ' : ''}${esc(l.link.replace(/^https:\/\/(www\.)?/, ''))}</div></div>
        ${l.link === t.ytLink ? '' : `<button data-tvytplay="${i}" title="Play this link on the TV">Play</button>`}<button data-tvytdel="${i}" class="danger" title="Remove it from this list">✕</button></div>`).join('');
    lib = `
    <div class="bk-part"><b>YouTube link</b> — a video (played in a loop), a live stream, or a playlist (all its videos, again and again)</div>
    <div class="set-row inline tv-add tv-yt-add">
      <input type="url" id="tvYtLink" placeholder="Paste a YouTube link here" value="${esc(tvYtDraft !== null ? tvYtDraft : '')}" spellcheck="false" autocomplete="off">
      <button id="tvYtPlay" class="primary">Play on the TV</button>
    </div>
    <div class="set-row tv-def">On the TV: ${t.ytLink ? `<b>${esc(t.ytTitle || (n.youtube && n.name) || 'YouTube')}</b> <span class="sub">${esc(t.ytLink.replace(/^https:\/\/(www\.)?/, ''))}</span>` : '<span class="sub">no link yet — paste one above</span>'}</div>
    ${t.ytFail ? `<div class="set-row inline"><span class="tv-err">${esc(t.ytFail)} — tried again every minute</span><button id="tvYtRetry">Try again now</button></div>` : ''}
    <label class="set-row">Quality <select id="tvYtQuality">${opt([[1080, 'Up to 1080p (Full HD)'], [720, 'Up to 720p — for a slower internet'], [480, 'Up to 480p — for a slow internet']], t.ytQuality)}</select></label>
    <div class="set-note">Links like <b>youtube.com/watch?v=…</b>, youtu.be/…, a live stream, a playlist (youtube.com/playlist?list=…), or a channel’s live page (<b>youtube.com/@channel/live</b> — whatever it streams live). Needs the internet; the Pi gets the video with the same free tool as YouTube songs. If the internet goes away or a live stream ends, the TV shows the default screen and tries again by itself.</div>
    <details class="bk-list tv-list"${links ? ' open' : ' hidden'}><summary>Links played on the TV (${(t.ytLinks || []).length})</summary>${links}</details>`;
  } else if (!vids) {
    const days = t.days.map((d, i) => {
      const f = d.name ? fileOf(d.name) : null;
      return `<button class="tv-day${i === 0 ? ' today' : ''}" data-tvday="${d.date}" title="${esc(f ? `${tvDay(d.date, true)}: ${d.name} — click to change it` : `${tvDay(d.date, true)}: no picture yet (${def ? 'the default picture shows' : 'black screen'}) — click to add one`)}">
        <span class="tv-dl">${i === 0 ? 'Today' : esc(tvDay(d.date))}</span>
        ${f ? tvThumb(f.name, f.mtime) : def ? tvThumb(def.name, def.mtime, 'dim') : tvThumb('')}
        <span class="tv-dn">${f ? esc(f.name) : def ? 'default picture' : 'black'}</span></button>`;
    }).join('');
    const rows = files.map((f, i) => {
      const k = f.isDefault ? '<span class="se-where pi">default picture</span>'
        : f.date ? (f.date === t.today ? '<span class="se-where pi">today</span> ' : f.date < t.today ? '<span class="se-where yt">past day</span> ' : '') + esc(tvDay(f.date, true))
        : '<span class="se-where wait">custom picture</span> shown when chosen (Custom picture…)';
      return `<div class="row tv-row">${tvThumb(f.name, f.mtime)}<div class="t"><div>${esc(f.name)}</div><div class="sub">${k} · ${fmtBytes(f.size)}</div></div>
        <button data-tvimg="${i}" title="Show this picture on the TV until midnight">Show</button>${f.isDefault ? '' : `<button data-tvdef="${i}" title="Show this picture on days without their own picture">Default</button>`}<button data-tvdel="${i}" class="danger" title="Delete this picture from the Pi">Delete</button></div>`;
    }).join('');
    lib = `
    <div class="bk-part"><b>Pictures</b> — kept on the Pi’s SD card (${esc(t.folder)})</div>
    <div class="set-row inline tv-add">
      <input type="date" id="tvDate" class="bk-time" value="${esc(tvUpDate && /^\d{4}-/.test(tvUpDate) ? tvUpDate : t.today)}">
      <button id="tvAddDay" class="primary" title="Choose a picture on this computer for the date on the left">Add a picture for this day…</button>
      <button id="tvAddDef" title="The picture for days without their own picture">Set the default picture…</button>
      <button id="tvAddMany" title="Pictures already named after their date, e.g. 27-11-2026.jpg — several at once">Add pictures named by date…</button>
    </div>
    <div class="set-note">Names like <b>27-11-2026.jpg</b>, 27-11-26.jpg or 2026-11-27.jpg (JPG, PNG, WebP, BMP or GIF). A new picture for a day replaces that day’s picture. The default picture is <b>image.jpg</b> (or the one you choose).</div>
    <div class="sub tv-h">The next two weeks — click a day to add or change its picture</div>
    <div class="tv-days">${days}</div>
    <div class="set-row tv-def">Default picture: ${def ? `<b>${esc(def.name)}</b>` : '<span class="sub">none yet — days without their own picture show a black screen</span>'}</div>
    <details class="bk-list tv-list"${files.length ? '' : ' hidden'}><summary>All pictures on the Pi (${t.count})</summary>${rows}</details>
    ${keepRow}`;
  } else {
    // ---- the videos: day 1 … 31 of every month
    const todayDay = +String(t.today || '').slice(8, 10);
    const vdays = (t.videoDays || []).map((d) => {
      const f = d.name ? vidOf(d.name) : null;
      return `<button class="tv-day${d.day === todayDay ? ' today' : ''}" data-tvvday="${d.day}" title="${esc(f ? `Day ${d.day} of every month: ${d.name} — click to change it` : `Day ${d.day}: no video yet (${dvid ? 'the default video plays' : 'nothing plays'}) — click to add one`)}">
        <span class="tv-dl">${d.day === todayDay ? 'Today · ' : ''}Day ${d.day}</span>
        ${f ? tvVidThumb(f.name, f.mtime) : dvid ? tvVidThumb(dvid.name, dvid.mtime, 'dim') : tvThumb('')}
        <span class="tv-dn">${f ? esc(f.name) : dvid ? 'default video' : '—'}</span></button>`;
    }).join('');
    const vrows = videos.map((f, i) => {
      const k = f.isDefault ? '<span class="se-where pi">default video</span>'
        : f.date ? (f.date === t.today ? '<span class="se-where pi">today</span> ' : f.date < t.today ? '<span class="se-where yt">past day</span> ' : '') + `${esc(tvDay(f.date, true))} only`
        : f.day ? `${f.day === todayDay ? '<span class="se-where pi">today</span> ' : ''}day ${f.day} of every month`
        : '<span class="se-where wait">custom video</span> played when chosen (Custom video…)';
      return `<div class="row tv-row">${tvVidThumb(f.name, f.mtime)}<div class="t"><div>${esc(f.name)}</div><div class="sub">${k} · ${fmtBytes(f.size)}</div></div>
        <button data-tvvid="${i}" title="Play this video on the TV until midnight">Play</button>${f.isDefault ? '' : `<button data-tvvdef="${i}" title="Play this video on days without their own video">Default</button>`}<button data-tvvdel="${i}" class="danger" title="Delete this video from the Pi">Delete</button></div>`;
    }).join('');
    lib = `
    <div class="bk-part"><b>Videos</b> — kept on the Pi’s SD card (${esc(t.videoFolder || '')}), each played in a loop without a break</div>
    <div class="set-row inline tv-add">
      <select id="tvVidDay" class="bk-time">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${i + 1 === (tvVidDaySel || todayDay) ? ' selected' : ''}>Day ${i + 1}</option>`).join('')}</select>
      <button id="tvAddVidDay" class="primary" title="Choose a video on this computer for this day of every month">Add the video for this day…</button>
      <button id="tvAddVidDef" title="The video for days without their own video">Set the default video…</button>
      <button id="tvAddVidMany" title="Videos already named after their day, e.g. 1.mp4 … 31.mp4 — several at once">Add videos named by day…</button>
    </div>
    <div class="set-note">Names like <b>1.mp4 … 31.mp4</b> (that day of every month; also “27 Murli.mp4”). A video named after a full date, like 27-11-2026.mp4, plays on that day only — before the one for the day. Days without a video play the default video (<b>video.mp4</b> or the one you choose). MP4, MOV, MKV or WebM; a new video for a day replaces that day’s video.</div>
    <div class="sub tv-h">Day 1 to 31 of every month — click a day to add or change its video${t.videoToday ? ` · today: <b>${esc(t.videoToday)}</b>` : ''}</div>
    <div class="tv-days tv-vdays">${vdays}</div>
    <div class="set-row tv-def">Default video: ${dvid ? `<b>${esc(dvid.name)}</b>` : '<span class="sub">none yet — days without their own video show the default screen</span>'}</div>
    <details class="bk-list tv-list"${videos.length ? '' : ' hidden'}><summary>All videos on the Pi (${t.videoCount || 0})</summary>${vrows}</details>
    ${keepRow}`;
  }
  // the YouTube link first (it is short); the pictures / videos after the settings
  // (the start screen has its own section: Settings › Start screen)
  box.innerHTML = yt || sl ? tabs + nowBlock + lib + soundBlock + screenBlock : tabs + nowBlock + soundBlock + screenBlock + lib;
}
// ---- how the TV's own player is doing: the picture, the decoder, frames dropped, the cache, its share of the Pi —
// asked every 5 seconds, only while Settings › TV screen is open
let tvStatsLast = null;
function tvStatsText(s) {
  if (!s || !s.running) return '';
  const parts = [];
  if (s.width) parts.push(`${s.width}×${s.height}${s.codec ? ' ' + s.codec : ''}${s.fps ? `, ${s.fps} fps` : ''}`);
  if (s.fps) {
    parts.push(s.hwdec ? 'decoded by the Pi’s video decoder' : 'decoded by the processor');
    parts.push(`frames dropped: ${s.dropped || 0}`);
  }
  if (s.cacheMB) parts.push(`cache ${s.cacheMB} MB${s.cacheSecs ? ` (${s.cacheSecs} s ahead)` : ''}`);
  if (s.kbps) parts.push(`${(s.kbps / 1000).toFixed(1)} Mbit/s`);
  const use = [s.cpu !== undefined ? `${s.cpu}% of the processor` : '', s.memMB ? `${s.memMB} MB memory` : ''].filter(Boolean).join(', ');
  if (use) parts.push(`TV player: ${use}`);
  return parts.join(' · ');
}
async function tvStatsPoll() {
  const sec = document.querySelector('#settingsModal .set-sec[data-sec="TV screen (HDMI)"]');
  if ($('#settingsModal').hidden || !sec || !sec.classList.contains('open') || !TV || !TV.enabled) { tvStatsLast = null; return; }
  const r = await q('tvStats', {}, true);
  tvStatsLast = r && r.ok ? r : null;
  const el = $('#tvStats'); if (el) el.textContent = tvStatsText(tvStatsLast);
}
setInterval(tvStatsPoll, 5000);
$('#settingsModal').addEventListener('click', (e) => { if (e.target.closest('.set-sec-head')) setTimeout(tvStatsPoll, 300); });
// Settings › Start screen shows only while the TV screen is enabled (a Pi for audio only does not need it)
function tvStartSection(on) {
  const sec = document.querySelector('#settingsModal .set-sec[data-sec="Start screen"]');
  if (!sec) return;
  if (!on && sec.classList.contains('open')) openSetSec(null);
  sec.hidden = !on;
}
tvStartSection(false);            // until the Pi says the TV screen is enabled
// ---- Settings › Start screen (its own section, after Theme): on the TV for a while when the Pi is switched on —
// meanwhile the Pi gets the internet, the date and the time. The same for pictures, videos and YouTube.
function drawTvStart(t, box) {
  const files = t.files || [], videos = t.videos || [];
  const opt = (list, v) => list.map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const def = t.defaultFile ? files.find(f => f.name === t.defaultFile) : null;
  const dvid = t.defaultVideoFile ? videos.find(f => f.name === t.defaultVideoFile) : null;
  const vertical = +t.rotate === 90 || +t.rotate === 270;
  const secsOwn = tvSecsOwn || !START_PRESETS.includes(+t.startSecs);
  const secsLabel = (s) => (s < 60 ? `${s} seconds` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} minute${s > 60 ? 's' : ''}`);
  const shows = t.startShow || 'screen';
  // when the Pi is switched on: the last played mode, or always one mode (BK (Pi) Player: the modes this profile has)
  const BOOT = { pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'YouTube link', slideshow: 'Slideshow' };
  const bootModes = (t.modes || Object.keys(BOOT)).filter(m => BOOT[m]);
  const boot = BOOT[t.bootMode] ? t.bootMode : 'last';
  box.innerHTML = `
    ${t.enabled ? '' : '<div class="set-note tv-auto">The TV screen is off — turn it on from the <b>Home</b> screen (Pictures, Videos, YouTube or Slideshow). These settings are kept for when it is on.</div>'}
    ${t.bootMode !== undefined ? `<label class="set-row">When the Pi is switched on <select id="tvBootMode">${opt([['last', 'Last played mode — what was on before'], ...bootModes.map(m => [m, `Default mode: ${BOOT[m]}`])], boot)}</select></label>
    <div class="set-note">${boot === 'last' ? 'The TV comes back to the mode it had.' : `The TV always starts in <b>${esc(BOOT[boot])}</b>, after the start screen — whatever was on before.`}</div>` : ''}
    <div class="set-row tv-keep"><label class="check"><input type="checkbox" id="tvStartOn"${t.startOn ? ' checked' : ''}> Show it for</label>
      <select id="tvStartSecs">${opt([...START_PRESETS.map(s => [s, secsLabel(s)]), ['custom', 'Seconds of my own…']], secsOwn ? 'custom' : t.startSecs)}</select>
      ${secsOwn ? `<span class="tv-keep-own"><input type="number" id="tvStartSecsOwn" min="5" max="900" step="1" value="${+t.startSecs || 60}"> seconds <button id="tvStartSecsSave"${tvSecsOwn && !START_PRESETS.includes(+t.startSecs) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>
    <div class="set-row tv-shows">Shows <span class="seg yt-seg tv-seg">${[['screen', 'The default picture with text and QR codes'], ['video', 'The default video'], ['black', 'Black screen']]
      .map(([k, l]) => `<button data-tvstartshow="${k}"${shows === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('')}</span></div>
    ${shows === 'video' && !dvid ? '<div class="set-note">There is no default video yet — until there is, the start screen shows the default picture with the text and QR codes. Add one in <b>Videos (loop)</b> on the Home screen.</div>' : ''}
    ${shows === 'screen' || (shows === 'video' && !dvid) ? `
    <label class="set-row">QR codes <select id="tvStartQr">${opt([['key', 'With the remote key — scan and control (first setup, a private hall)'], ['nokey', 'Without the key — the phone asks for the key (a TV the public sees)'], ['off', 'None — no QR codes or address on the TV']], t.startQr === true ? 'key' : t.startQr === false ? 'off' : t.startQr)}</select></label>
    <div class="set-note">The QR codes open the phone remote and the full page, with the Pi’s address under them. <b>With the remote key</b> anyone who scans them can control the player — right for the first setup. On a TV the public sees, choose <b>Without the key</b> (only people who know the key can control it) or <b>None</b>.</div>
    <label class="set-row check"><input type="checkbox" id="tvStartPath"${t.startPath ? ' checked' : ''}> Where the music and the pictures are kept on the Pi (${esc(t.musicDir ? t.musicDir + ', ' : '')}${esc(t.folder)})</label>
    <div class="tv-start">
      <div class="tv-start-edit">
        <label class="sub" for="tvStartText">Text (up to four lines — English, हिन्दी or తెలుగు)</label>
        <textarea id="tvStartText" rows="4" maxlength="300" spellcheck="false" placeholder="e.g. Om Shanti — welcome">${esc(tvTextDraft !== null ? tvTextDraft : t.startText || '')}</textarea>
        ${t.startErr ? `<div class="tv-err">${esc(t.startErr)}</div>` : ''}
      </div>
      <span class="tv-thumb tv-start-prev${vertical ? ' tall' : ''}" title="The start screen, as the TV shows it"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&start=1&v=${tvStartV(t, def)}" alt="" onerror="this.classList.add('bad')"></span>
    </div>
    <div class="tv-start-btns">
      <button id="tvStartSave"${tvTextDraft !== null && tvTextDraft !== (t.startText || '') ? ' class="primary"' : ''}>Save the text</button>
      <button id="tvStartBg" title="The background is the default picture">Change the background…</button>
      <button id="tvStartShow"${t.enabled ? '' : ' disabled title="The TV screen is off"'}>Show it on the TV now</button>
    </div>` : `<div class="tv-start-btns"><button id="tvStartShow"${t.enabled ? '' : ' disabled title="The TV screen is off"'}>Show it on the TV now</button></div>`}`;
}
// kind 'video': into the videos folder (date: 'day:N' — that day of every month · 'default' · 'custom' · '' named by day)
async function tvUpload(files, date, kind = '') {
  let added = 0, last = null;
  // for a TV Scheduler time (its one picture / video): kept on the Pi, not shown now — chosen in the editor
  const forTs = !!tsUpWait; tsUpWait = '';
  const word = kind === 'video' ? 'video' : kind === 'music' ? 'music file' : 'picture';
  if (files.length > 1 || files[0].size > 2e6) toast(`Sending ${files.length === 1 ? `the ${word}` : `${files.length} ${word}s`} to the Pi…${kind === 'video' ? ' (a big video takes a while)' : ''}`);
  for (const f of files) {
    let r;
    try {
      // a custom picture / video goes on the TV at once (until midnight)
      const res = await fetch(`/api/tvupload?name=${encodeURIComponent(f.name)}&date=${encodeURIComponent(date || '')}${date === 'custom' && !forTs ? '&show=1' : ''}${kind ? `&kind=${kind}` : ''}`, { method: 'POST', headers: { 'X-Key': KEY }, body: f });
      if (res.status === 403) { keyGone(); return; }
      r = await res.json();
    } catch { r = { ok: false, error: 'Not connected to the Pi — try again in a moment' }; }
    if (r.ok) { added++; last = r; } else toast(files.length > 1 ? `${f.name}: ${r.error || 'not added'}` : r.error || 'Not added', true);
  }
  if (added === 1 && last) toast(last.msg);
  else if (added > 1) toast(`Added ${added} of ${files.length} ${word}s`);
  if (forTs && last && tsItem) tsItem.file = last.name;
  else if (date === 'custom' && added) tvPickOpen = false;
  loadTv();
}
function tvPick(date, many, kind = '') {
  tvUpDate = date; tvUpKind = kind; tsUpWait = '';       // (the TV Scheduler sets tsUpWait after this)
  const i = $('#tvFiles'); i.multiple = !!many; i.value = '';
  i.accept = kind === 'video' ? 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.avi,.ts'
    : kind === 'music' ? 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav'
    : 'image/jpeg,image/png,image/webp,image/bmp,image/gif,.jpg,.jpeg,.png,.webp,.bmp,.gif';
  i.click();
}
$('#tvFiles').addEventListener('change', (e) => { const files = [...(e.target.files || [])]; if (files.length) tvUpload(files, tvUpDate, tvUpKind); });
async function tvSet(x) { await q('tvSet', x); loadTv(); }
// the same controls in Settings › TV screen and Settings › Start screen
const tvListen = (ev, fn) => ['#tvBox', '#tvStartBox'].forEach((s) => { const el = $(s); if (el) el.addEventListener(ev, fn); });
tvListen('change', (e) => {
  const id = e.target.id;
  if (id === 'tvOn') tvSet({ enabled: e.target.checked });
  else if (id === 'tvPort') tvSet({ port: e.target.value });
  else if (id === 'tvSound') tvSet({ sound: e.target.value });
  else if (id === 'tvVol') tvSet({ volume: +e.target.value });
  else if (id === 'tvYtQuality') tvSet({ ytQuality: +e.target.value });
  else if (id === 'tvVidDay') tvVidDaySel = +e.target.value;
  else if (id === 'tvSlideSecs') {
    if (e.target.value === 'custom') { tvSlideOwn = true; renderTv(); setTimeout(() => $('#tvSlideSecsOwn')?.select(), 30); }
    else { tvSlideOwn = false; tvSet({ slideSecs: +e.target.value }); }
  }
  else if (id === 'tvSlideMusic') tvSet({ slideMusic: e.target.value });
  else if (id === 'tvSlideLoop') tvSet({ slideLoop: e.target.checked });
  else if (id === 'tvFit') tvSet({ fit: e.target.value });
  else if (id === 'tvKeep') {
    if (e.target.value === 'custom') { tvKeepOwn = true; renderTv(); setTimeout(() => $('#tvKeepDays')?.select(), 30); }
    else { tvKeepOwn = false; tvSet({ keepDays: +e.target.value }); }
  }
  else if (id === 'tvStartOn') tvSet({ startOn: e.target.checked });
  else if (id === 'tvStartSecs') {
    if (e.target.value === 'custom') { tvSecsOwn = true; renderTv(); setTimeout(() => $('#tvStartSecsOwn')?.select(), 30); }
    else { tvSecsOwn = false; tvSet({ startSecs: +e.target.value }); }
  }
  else if (id === 'tvStartQr') tvSet({ startQr: e.target.value });
  else if (id === 'tvBootMode') tvSet({ bootMode: e.target.value });
  else if (id === 'tvStartPath') tvSet({ startPath: e.target.checked });
});
tvListen('keydown', (e) => {
  const enter = { tvKeepDays: '#tvKeepSave', tvStartSecsOwn: '#tvStartSecsSave', tvYtLink: '#tvYtPlay', tvSlideSecsOwn: '#tvSlideSecsSave' }[e.target.id];
  if (e.key === 'Enter' && enter) { e.preventDefault(); $(enter)?.click(); }
});
// the start screen text / the YouTube link: kept while it is typed (the box is drawn again when the TV changes)
tvListen('input', (e) => {
  if (e.target.id === 'tvVol') { const s = $('#tvVolN'); if (s) s.textContent = `${e.target.value}%`; return; }
  if (e.target.id === 'tvYtLink') { tvYtDraft = e.target.value; return; }
  if (e.target.id !== 'tvStartText') return;
  tvTextDraft = e.target.value;
  const b = $('#tvStartSave'); if (b) b.classList.toggle('primary', tvTextDraft !== (TV && TV.startText || ''));
});
tvListen('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !TV) return;
  const f = (k) => TV.files[+b.dataset[k]];
  const v = (k) => (TV.videos || [])[+b.dataset[k]];
  const l = (k) => (TV.ytLinks || [])[+b.dataset[k]];
  // the tabs: what the TV shows (the switch above turns the TV screen on / off)
  if (b.dataset.tvmode) {
    tvPickOpen = false;
    // (during a TV Scheduler time: also the tab already chosen — it shows instead, until that time's end)
    if (b.dataset.tvmode !== (TV.mode || 'pictures') || (TV.now && TV.now.sched)) tvSet({ mode: b.dataset.tvmode });
    return;
  }
  // the TV Scheduler: its window; the tab's screen instead of the time on now; back to it
  if (b.id === 'tvSchedOpen') { openTvScheduler(); return; }
  if (b.id === 'tvSchedSkip') { await q('tvShow', { what: 'skip' }); loadTv(); return; }
  if (b.id === 'tvSchedBack') { await q('tvShow', { what: 'sched' }); loadTv(); return; }
  if (b.id === 'tvMute' || b.id === 'tvMute2') { tvSet({ mute: !TV.mute }); return; }
  if (b.dataset.tvstartshow) { if (b.dataset.tvstartshow !== TV.startShow) tvSet({ startShow: b.dataset.tvstartshow }); return; }
  if (b.id === 'tvStartSecsSave') {
    const n = Number($('#tvStartSecsOwn').value);
    if (!Number.isInteger(n) || n < 5 || n > 900) { toast('Type a number of seconds from 5 to 900', true); return; }
    const r = await q('tvSet', { startSecs: n });
    if (r.ok) tvSecsOwn = !START_PRESETS.includes(n);
    loadTv(); return;
  }
  // the slideshow
  const sf = (k) => (TV.slides || [])[+b.dataset[k]], mf = (k) => (TV.musicFiles || [])[+b.dataset[k]];
  if (b.id === 'tvAddSlides') { tvPick('', true, 'slide'); return; }
  if (b.id === 'tvAddMusic') { tvPick('', false, 'music'); return; }
  if (b.id === 'tvSlideSecsSave') {
    const n = Number($('#tvSlideSecsOwn').value);
    if (!Number.isInteger(n) || n < 1 || n > 3600) { toast('Type a number of seconds from 1 to 3600', true); return; }
    const r = await q('tvSet', { slideSecs: n });
    if (r.ok) tvSlideOwn = !SLIDE_PRESETS.includes(n);
    loadTv(); return;
  }
  if (b.dataset.tvslideorder) { if (b.dataset.tvslideorder !== (TV.slideOrder || 'name')) tvSet({ slideOrder: b.dataset.tvslideorder }); return; }
  if (b.dataset.tvslidenow !== undefined && sf('tvslidenow')) { await q('tvShow', { what: 'slide', name: sf('tvslidenow').name }); loadTv(); return; }
  if (b.dataset.tvslidehide !== undefined && sf('tvslidehide')) { const x = sf('tvslidehide'); await q('tvSlideHide', { name: x.name, hidden: !x.hidden }); loadTv(); return; }
  if (b.dataset.tvslidedel !== undefined && sf('tvslidedel')) {
    const x = sf('tvslidedel');
    // a picture with a TV Scheduler time: the Pi says which time, and nothing is deleted
    if (!x.scheduled && !(await confirmBox({ message: `Delete “${x.name}” from the slideshow?`, ok: 'Delete', danger: true }))) return;
    await q('tvSlideDelete', { name: x.name }); loadTv(); return;
  }
  if (b.dataset.tvmusicuse !== undefined && mf('tvmusicuse')) { tvSet({ slideMusic: mf('tvmusicuse').name }); return; }
  if (b.dataset.tvmusicdel !== undefined && mf('tvmusicdel')) {
    const x = mf('tvmusicdel');
    if (!(await confirmBox({ message: `Delete the music “${x.name}” from the Pi?`, ok: 'Delete', danger: true }))) return;
    await q('tvMusicDelete', { name: x.name }); loadTv(); return;
  }
  // YouTube
  if (b.id === 'tvYtPlay') {
    const link = ($('#tvYtLink').value || '').trim();
    if (!link) { toast('Paste a YouTube link first', true); $('#tvYtLink').focus(); return; }
    const r = await q('tvSet', { ytLink: link });
    if (r.ok) tvYtDraft = null;
    loadTv(); return;
  }
  if (b.id === 'tvYtRetry') { await q('tvShow', { what: 'auto' }); loadTv(); return; }
  if (b.dataset.tvytplay !== undefined && l('tvytplay')) { await q('tvSet', { ytLink: l('tvytplay').link }); loadTv(); return; }
  if (b.dataset.tvytdel !== undefined && l('tvytdel')) { tvSet({ ytForget: l('tvytdel').link }); return; }
  // videos
  if (b.id === 'tvAddVidDay') { tvPick(`day:${+$('#tvVidDay').value}`, false, 'video'); return; }
  if (b.id === 'tvAddVidDef') { tvPick('default', false, 'video'); return; }
  if (b.id === 'tvAddVidMany') { tvPick('', true, 'video'); return; }
  if (b.id === 'tvAddCustomV') { tvPick('custom', false, 'video'); return; }
  if (b.dataset.tvvday) { tvVidDaySel = +b.dataset.tvvday; tvPick(`day:${b.dataset.tvvday}`, false, 'video'); return; }
  if (b.dataset.tvvid !== undefined && v('tvvid')) { tvPickOpen = false; await q('tvShow', { what: 'video', name: v('tvvid').name }); loadTv(); return; }
  if (b.dataset.tvvdef !== undefined && v('tvvdef')) { await q('tvVideoDefault', { name: v('tvvdef').name }); loadTv(); return; }
  if (b.dataset.tvvdel !== undefined && v('tvvdel')) {
    const x = v('tvvdel');
    if (!(await confirmBox({ message: `Delete “${x.name}” from the Pi?`, ok: 'Delete', danger: true, detail: x.day ? `It is the video for day ${x.day} of every month.` : x.date ? `It is the video for ${tvDay(x.date, true)}.` : '' }))) return;
    await q('tvVideoDelete', { name: x.name }); loadTv(); return;
  }
  if (b.dataset.tvshow === 'custom') { tvPickOpen = !tvPickOpen; renderTv(); }
  else if (b.dataset.tvshow) { tvPickOpen = false; await q('tvShow', { what: b.dataset.tvshow }); loadTv(); }
  else if (b.id === 'tvPickClose') { tvPickOpen = false; renderTv(); }
  else if (b.id === 'tvClockSet') { await setPiTime(b); loadTv(); }
  else if (b.id === 'tvKeepSave') {
    const n = Number($('#tvKeepDays').value);
    if (!Number.isInteger(n) || n < 1 || n > 3650) { toast('Type a number of days from 1 to 3650', true); return; }
    const r = await q('tvSet', { keepDays: n });
    if (r.ok) tvKeepOwn = !KEEP_PRESETS.includes(n);
    loadTv();
  }
  else if (b.id === 'tvAddCustom') tvPick('custom', false);
  else if (b.id === 'tvStartSave') { const r = await q('tvSet', { startText: $('#tvStartText').value }); if (r.ok) tvTextDraft = null; loadTv(); }
  else if (b.id === 'tvStartBg') tvPick('default', false);
  else if (b.id === 'tvStartShow') { if (tvTextDraft !== null) { await q('tvSet', { startText: tvTextDraft }, true); tvTextDraft = null; } await q('tvStart', {}); loadTv(); }
  else if (b.dataset.tvorient) {
    const vertical = +TV.rotate === 90 || +TV.rotate === 270;
    if ((b.dataset.tvorient === 'v') !== vertical) tvSet({ rotate: b.dataset.tvorient === 'v' ? 90 : 0 });
  } else if (b.dataset.tvrot !== undefined) { if (+b.dataset.tvrot !== +TV.rotate) tvSet({ rotate: +b.dataset.tvrot }); }
  else if (b.dataset.tvday) tvPick(b.dataset.tvday, false);
  else if (b.id === 'tvAddDay') { const d = $('#tvDate').value; if (!d) { toast('Choose the date first', true); return; } tvPick(d, false); }
  else if (b.id === 'tvAddDef') tvPick('default', false);
  else if (b.id === 'tvAddMany') tvPick('', true);
  else if (b.dataset.tvimg !== undefined && f('tvimg')) { tvPickOpen = false; await q('tvShow', { what: 'image', name: f('tvimg').name }); loadTv(); }
  else if (b.dataset.tvdef !== undefined && f('tvdef')) { await q('tvDefault', { name: f('tvdef').name }); loadTv(); }
  else if (b.dataset.tvdel !== undefined && f('tvdel')) {
    const x = f('tvdel');
    if (!(await confirmBox({ message: `Delete “${x.name}” from the Pi?`, ok: 'Delete', danger: true, detail: x.date ? `It is the picture for ${tvDay(x.date, true)}.` : '' }))) return;
    await q('tvDelete', { name: x.name }); loadTv();
  }
});
// the TV screen changed (from another page, Companion, midnight, a TV plugged in): the open Settings follow
function tvState() {
  const s = JSON.stringify(ST.tv ? { ...ST.tv, left: undefined, clockWait: !!ST.clockWait } : null);     // (not every second of the start screen)
  if (s === tvSeen) return;
  tvSeen = s;
  if (!$('#settingsModal').hidden) loadTv();
  if (!$('#tvSchedModal').hidden && $('#tsEditView').hidden) loadTvSched();       // (the list; not while one is edited)
}

// ---- the TV Scheduler (Settings › TV screen › TV Scheduler…): the TV's own times ----
// Each time shows something of its own from … until … (every day / today only / a date / selected days): pictures or
// videos by the date, a YouTube link, the slideshow, one chosen picture or video, the default picture, a black screen.
// Between the times the TV shows the tab chosen in Settings › TV screen. The Pi switches by its own clock.
var TSCH = null, tsItem = null, tsUpWait = '';
const TS_SHOWS = [['pictures', 'Pictures (by the date)'], ['videos', 'Videos (by the date)'], ['youtube', 'YouTube link'], ['slideshow', 'Slideshow'],
  ['picture', 'One picture'], ['video', 'One video'], ['default', 'Default picture'], ['black', 'Black screen']];
const TV_NORMAL = { pictures: 'the picture of the day', videos: 'the video of the day', youtube: 'the YouTube link', slideshow: 'the slideshow' };
const loadTvSched = loader(async () => { const r = await q('tvSchedules', {}, true); if (r.ok) { TSCH = r; renderTvSched(); } });
function openTvScheduler() {
  showTsList();
  openModal('#tvSchedModal');
  loadTvSched();
  loadTv();
}
function showTsList() {
  $('#tsEditView').hidden = true; $('#tsListView').hidden = false;
  $('#tsTitle').textContent = 'TV Scheduler'; tsItem = null;
}
// a small picture of what a TV time shows
function tsThumb(it) {
  const t = TV || {};
  if (it.show === 'picture' && it.src === 'slide') { const f = (t.slides || []).find(x => x.name === it.file); return f ? tvSlideThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'picture') { const f = (t.files || []).find(x => x.name === it.file); return f ? tvThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'video') { const f = (t.videos || []).find(x => x.name === it.file); return f ? tvVidThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'youtube') return tvYtThumb(it.link);
  if (it.show === 'slideshow') { const f = (t.slides || [])[0]; return f ? tvSlideThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'default') { const f = (t.files || []).find(x => x.name === t.defaultFile); return f ? tvThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'videos') { const f = (t.videos || []).find(x => x.name === t.videoToday); return f ? tvVidThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'pictures') { const d = (t.days || [])[0], f = d && d.name ? (t.files || []).find(x => x.name === d.name) : null; return f ? tvThumb(f.name, f.mtime) : tvThumb('', 0); }
  return tvThumb('', 0);           // black
}
function renderTvSched() {
  const s = TSCH; if (!s) return;
  $('#tsOn').checked = !!s.on;
  $('#tsClock').textContent = `Times use the Pi’s clock — now ${s.now}`;
  $('#tsList').classList.toggle('all-off', !s.on);
  $('#tsNormal').innerHTML = `Between these times the TV shows the tab chosen in <b>Settings › TV screen</b> — now <b>${esc(TV_NORMAL[s.normal] || 'the pictures')}</b>. A choice by hand (a tab, the default picture, a black screen…) lasts until the next change here.`
    + (s.enabled ? '' : ' <span class="tv-err">The TV screen is disabled — nothing shows until it is enabled in Settings › TV screen.</span>');
  const c = s.current, box = $('#tsNowBox');
  box.hidden = !c;
  if (c) box.innerHTML = `${icon('clock')}<span>${c.skipped ? `Set aside by hand until ${esc(c.until)}: ${esc(c.label)}` : `On the TV now: <b>${esc(c.label)}</b> until ${esc(c.until)}`}</span>`
    + `<button id="tsNowBtn" class="text-btn">${c.skipped ? 'Back to it' : `Show ${esc(TV_NORMAL[s.normal] || 'the tab chosen')} now`}</button>`;
  const el = $('#tsList');
  if (!s.items.length) {
    el.innerHTML = '<div class="empty">No TV times yet.<br>Press <b>Add TV time</b> to show something else on the TV at set times — for example the pictures 07:00–08:00 every day.</div>';
    return;
  }
  el.innerHTML = s.items.map(it => {
    const next = it.now ? (it.skipped ? 'set aside' : 'on now') : it.over ? 'over' : it.enabled === false ? 'off' : it.next ? (it.next.today ? 'today ' + it.next.time : whenText(it.next)) : '—';
    return `<div class="row sched-row${it.enabled !== false && !it.over ? '' : ' off'}${it.now && !it.skipped ? ' on-now' : ''}" data-id="${esc(it.id)}">
      <input type="checkbox" class="sched-en" data-act="enable" title="This TV time on / off" ${it.enabled !== false ? 'checked' : ''}>
      ${tsThumb(it)}
      <div class="t"><div>${esc(it.from)}–${esc(it.until)} · ${esc(it.label)}</div>
        <div class="sub">${it.name ? esc(it.name) + ' · ' : ''}${esc(it.when)}${it.missing ? ' · <span class="se-where gone">the file is not on the Pi</span>' : ''}</div></div>
      <span class="sub sched-next">${esc(next)}</span>
      <button class="icon-btn small" data-act="edit" title="Edit">${icon('edit')}</button>
      <button class="icon-btn small" data-act="delete" title="Delete">${icon('trash')}</button>
    </div>`;
  }).join('');
}
$('#tsOn').addEventListener('change', (e) => q('tvSchedOn', { on: e.target.checked }).then(() => { loadTvSched(); loadTv(); }));
$('#tsAddBtn').onclick = () => editTvTime(null);
$('#tsNowBox').addEventListener('click', async (e) => {
  if (!e.target.closest('#tsNowBtn') || !TSCH || !TSCH.current) return;
  await q('tvShow', { what: TSCH.current.skipped ? 'sched' : 'skip' });
  loadTvSched(); loadTv();
});
$('#tsList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]'); if (!row || !TSCH) return;
  const id = row.dataset.id, it = TSCH.items.find(x => x.id === id); if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'enable') { await q('tvSchedEnable', { id, enabled: e.target.checked }); loadTvSched(); loadTv(); return; }
  if (act === 'delete') {
    if (await confirmBox({ message: `Delete the TV time ${it.from}–${it.until} “${it.name || it.label}”?`, detail: 'The pictures and videos themselves are not touched.', ok: 'Delete', danger: true })) { await q('tvSchedDelete', { id }); loadTvSched(); loadTv(); }
    return;
  }
  editTvTime(it);
});

// ---- one TV time ----
function editTvTime(it) {
  const today = TSCH ? TSCH.today : '';
  tsItem = it ? JSON.parse(JSON.stringify(it)) : { name: '', from: '07:00', until: '08:00', show: 'pictures', repeat: 'daily', date: today, days: [], enabled: true };
  if (!Array.isArray(tsItem.days)) tsItem.days = [];
  if (!tsItem.date) tsItem.date = today;
  tsItem.ui = tsItem.repeat === 'date' && tsItem.date === today ? 'today' : tsItem.repeat || 'daily';
  $('#tsTitle').textContent = it ? 'Edit TV time' : 'New TV time';
  $('#tsListView').hidden = true; $('#tsEditView').hidden = false;
  $('#tsName').value = tsItem.name || '';
  $('#tsFrom').value = tsItem.from; $('#tsUntil').value = tsItem.until;
  $('#tsDate').value = tsItem.date || '';
  $('#tsEnabled').checked = tsItem.enabled !== false;
  renderTsEditor();
  const d = $('#tvSchedModal .dialog'); if (!d.dataset.moved) fitDialog(d);
}
function renderTsEditor() {
  const it = tsItem; if (!it) return;
  // (no "Black screen" to choose any more — a TV time that already shows it keeps it, and the button stays while that time is edited)
  $('#tsShow').innerHTML = TS_SHOWS.filter(([k]) => k !== 'black' || it.show === 'black').map(([k, l]) =>`<button data-show="${k}"${it.show === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('');
  tsRenderMore();
  $('#tsRepeat').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.r === it.ui));
  $('#tsDateRow').hidden = it.ui !== 'date';
  $('#tsDays').hidden = it.ui !== 'days';
  $('#tsDays').querySelectorAll('button').forEach(b => b.classList.toggle('on', it.days.includes(+b.dataset.d)));
}
// under "The TV shows": the pictures / videos to choose from, the YouTube link, or what that choice means
function tsRenderMore() {
  const it = tsItem, el = $('#tsMore'); if (!it || !el) return;
  const t = TV || {};
  const a0 = document.activeElement, typing = a0 && a0.id === 'tsYt' ? { s: a0.selectionStart, e: a0.selectionEnd } : null;
  const vertical = +t.rotate === 90 || +t.rotate === 270;
  el.classList.toggle('portrait', vertical);
  if (it.show === 'picture' || it.show === 'video') {
    // a picture: from the TV's pictures or the slideshow's; a video: from Videos (loop) — it plays again and again
    const vid = it.show === 'video', slide = !vid && it.src === 'slide', list = tsFiles(it);
    const srcSeg = vid ? '' : `<div class="seg yt-seg ts-src"><button data-tssrc=""${slide ? '' : ' class="on"'}>TV pictures</button><button data-tssrc="slide"${slide ? ' class="on"' : ''}>Slideshow pictures</button></div>`;
    el.innerHTML = `${srcSeg}<div class="sub">${vid ? 'Click a video from <b>Videos (loop)</b> — it plays again and again, without a break, at this time' : `Click the picture to show at this time — from ${slide ? 'the slideshow’s pictures' : 'the TV’s pictures'}`} — or add one from this computer.</div>
      ${list.length ? `<div class="tv-days tv-pick-grid">${list.map((f, i) => `<button class="tv-day${f.name === it.file ? ' today' : ''}" data-tsfile="${i}" title="${esc(f.name)}">${vid ? tvVidThumb(f.name, f.mtime) : slide ? tvSlideThumb(f.name, f.mtime) : tvThumb(f.name, f.mtime)}<span class="tv-dn">${esc(f.name)}</span></button>`).join('')}</div>`
        : `<div class="sub ts-none">${vid ? 'No loop videos on the Pi yet.' : slide ? 'No slideshow pictures yet.' : 'No pictures on the Pi yet.'}</div>`}
      <div class="set-row inline"><button id="tsAddFile">${vid ? 'Add a video from this computer…' : slide ? 'Add a slideshow picture from this computer…' : 'Add a picture from this computer…'}</button>${it.file ? `<span class="sub">Chosen: <b>${esc(it.file)}</b></span>` : ''}</div>`;
  } else if (it.show === 'youtube') {
    const links = t.ytLinks || [];
    el.innerHTML = `<div class="set-row inline"><input id="tsYt" type="text" placeholder="Paste a YouTube link — a video, a live stream, a playlist or a channel’s …/live page" spellcheck="false" autocomplete="off" value="${esc(it.link || '')}"></div>
      ${links.length ? `<div class="sub">Or one played before:</div><div class="ts-links">${links.map((l, i) => `<button data-tslink="${i}"${l.link === it.link ? ' class="on"' : ''} title="${esc(l.link)}">${tvYtThumb(l.link)}<span>${esc(l.title || l.link)}</span></button>`).join('')}</div>` : ''}`;
    const i = $('#tsYt');
    if (typing && i) { i.focus(); try { i.setSelectionRange(typing.s, typing.e); } catch {} }
  } else {
    el.innerHTML = `<div class="set-note">${esc({
      pictures: 'The picture of the day (named after the date, e.g. 27-11-2026.jpg) — else the default picture.',
      videos: 'The video of the day (1.mp4 … 31.mp4, or 27-11-2026.mp4), in a loop — else the default video.',
      slideshow: 'The slideshow’s pictures with its background music (Settings › TV screen › Slideshow).',
      default: 'The default picture with the text and QR codes (the default screen).',
      black: 'Nothing on the screen — for the night, or a class without pictures.',
    }[it.show] || '')}</div>`;
  }
}
$('#tsShow').addEventListener('click', (e) => {
  const b = e.target.closest('[data-show]'); if (!b || !tsItem) return;
  tsItem.show = b.dataset.show;
  renderTsEditor();
});
// the files a "one picture / one video" time chooses from
const tsFiles = (it) => (it.show === 'video' ? TV && TV.videos : it.src === 'slide' ? TV && TV.slides : TV && TV.files) || [];
$('#tsMore').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !tsItem || !TV) return;
  if (b.dataset.tsfile !== undefined) {
    const f = tsFiles(tsItem)[+b.dataset.tsfile];
    if (f) { tsItem.file = f.name; tsRenderMore(); }
  } else if (b.dataset.tssrc !== undefined) {
    // the TV's pictures ⇄ the slideshow's: a picture chosen from the other ones is chosen again
    if ((tsItem.src || '') !== b.dataset.tssrc) { tsItem.src = b.dataset.tssrc; if (!tsFiles(tsItem).some(f => f.name === tsItem.file)) tsItem.file = ''; }
    tsRenderMore();
  } else if (b.dataset.tslink !== undefined) {
    const l = (TV.ytLinks || [])[+b.dataset.tslink];
    if (l) { tsItem.link = l.link; tsItem.title = l.title || ''; tsRenderMore(); }
  } else if (b.id === 'tsAddFile') {
    // into the videos folder / the TV's pictures (with their own names) / the slideshow's pictures
    if (tsItem.show === 'video') tvPick('custom', false, 'video');
    else if (tsItem.src === 'slide') tvPick('', false, 'slide');
    else tvPick('custom', false);
    tsUpWait = tsItem.show;
  }
});
$('#tsMore').addEventListener('input', (e) => { if (e.target.id === 'tsYt' && tsItem) { tsItem.link = e.target.value; tsItem.title = ''; } });
$('#tsRepeat').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]'); if (!b || !tsItem) return;
  tsItem.ui = b.dataset.r;
  renderTsEditor();
});
$('#tsDays').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]'); if (!b || !tsItem) return;
  const d = +b.dataset.d;
  tsItem.days = tsItem.days.includes(d) ? tsItem.days.filter(x => x !== d) : [...tsItem.days, d];
  renderTsEditor();
});
$('#tsCancel').onclick = () => { showTsList(); loadTvSched(); };
$('#tsSave').onclick = async () => {
  const it = tsItem; if (!it) return;
  const from = $('#tsFrom').value, until = $('#tsUntil').value;
  if (!/^\d{2}:\d{2}$/.test(from) || !/^\d{2}:\d{2}$/.test(until)) { toast('Choose the start time and the end time', true); return; }
  if (it.show === 'youtube' && !String(it.link || '').trim()) { toast('Paste a YouTube link, or choose one played before', true); $('#tsYt')?.focus(); return; }
  const x = {
    id: it.id, name: $('#tsName').value.trim(), from, until, show: it.show,
    file: it.show === 'picture' || it.show === 'video' ? it.file || '' : '', src: it.show === 'picture' ? it.src || '' : '',
    link: it.show === 'youtube' ? String(it.link || '').trim() : '', title: it.title || '',
    repeat: it.ui === 'today' ? 'date' : it.ui, date: it.ui === 'today' ? (TSCH ? TSCH.today : '') : $('#tsDate').value, days: it.days, enabled: $('#tsEnabled').checked,
  };
  const r = await q('tvSchedSave', x);
  if (r.ok) { showTsList(); loadTvSched(); loadTv(); }
};

// ---- Settings › Network: the Pi's address — automatic (DHCP) or fixed (static) ----
// After Apply the Pi changes its address 3 s later; this page then opens at the new address, and that page
// tells the Pi to keep it. If nobody reaches the new address, the Pi goes back by itself after 3 minutes.
// One card per connection (cable, Wi-Fi): its address, router and DNS, Fixed / Automatic; "Change…" opens the form in it.
let NET = null, netSel = '', netMode = null, netKeepTried = false, netEdit = '';
const NET_SIZES = [[24, '/24 — 255.255.255.0 (most networks)'], [23, '/23 — 255.255.254.0'], [22, '/22 — 255.255.252.0'],
  [16, '/16 — 255.255.0.0'], [25, '/25 — 255.255.255.128'], [8, '/8 — 255.0.0.0']];
const NET_IC = {
  cable: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="3" width="12" height="9" rx="1.5"/><path d="M9.5 3v3M14.5 3v3M12 12v4"/><path d="M8 21v-2.5a4 4 0 0 1 8 0V21"/></svg>',
  wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.7 16a5 5 0 0 1 6.6 0"/><circle cx="12" cy="19.5" r="1.1" fill="currentColor"/></svg>',
};
const netIc = (k) => `<span class="net-ic">${NET_IC[k]}</span>`;
async function loadNet() {
  const r = await q('net', {}, true);
  if (!r.ok) return;
  NET = r; renderNet();
}
const netLabel = (k) => (k.kind === 'wifi' ? `Wi-Fi “${k.name.replace(/^netplan-wlan\d+-/, '')}”` : 'Cable') + ` (${k.device}) — ${k.now.address || 'no address'}`;
function renderNet() {
  const box = $('#netBox'); if (!box || !NET) return;
  if (!NET.available) { box.innerHTML = `<div class="sub">${esc(NET.why || 'Not available here')}</div>`; return; }
  if (!NET.conns.length) { box.innerHTML = '<div class="sub">No cable or Wi-Fi connection is up.</div>'; return; }
  if (!NET.conns.some(c => c.uuid === netSel)) { netSel = NET.conns[0].uuid; netMode = null; }
  if (netEdit && !NET.conns.some(c => c.uuid === netEdit)) netEdit = '';
  const p = NET.pending;
  // the connection to see / change (cable, a second cable, Wi-Fi), then its card
  const sel = NET.conns.find(c => c.uuid === netSel);
  box.innerHTML = (p ? `<div class="net-pending">${icon('clock')}<span>Trying the new address${p.address ? ' ' + esc(p.address) : ''}: it goes back by itself in about ${Math.max(1, Math.ceil(p.left / 60))} min, unless the page is opened at the new address.</span></div>` : '') +
    `<label class="net-conn">Connection <select id="netConn">${NET.conns.map(c => `<option value="${esc(c.uuid)}"${c === sel ? ' selected' : ''}>${esc(netLabel(c))}</option>`).join('')}</select></label>` +
    netCard(sel);
}
$('#netBox').addEventListener('change', (e) => {
  if (e.target.id !== 'netConn') return;
  netSel = e.target.value; if (netEdit) netEdit = netSel; netMode = null; renderNet();
});
function netCard(c) {
  const fixed = c.method === 'manual', editing = netEdit === c.uuid;
  const title = c.kind === 'wifi' ? `Wi-Fi “${esc(c.name.replace(/^netplan-wlan\d+-/, ''))}”` : 'Cable';
  return `<div class="net-card${editing ? ' editing' : ''}">
    <div class="net-card-h">${netIc(c.kind === 'wifi' ? 'wifi' : 'cable')}<b>${title}</b><span class="net-dev">${esc(c.device)}</span>
      <span class="net-badge${fixed ? ' fixed' : ''}">${fixed ? 'Fixed address' : 'Automatic'}</span></div>
    <div class="net-card-b">
      <div class="net-card-t"><div class="net-addr">${c.now.address ? `${esc(c.now.address)}<small> /${c.now.prefix}</small>` : '<span class="net-none">no address</span>'}</div>
        <div class="net-sub">router ${esc(c.now.gateway || '—')} · DNS ${esc(c.now.dns.join(', ') || '—')}</div></div>
      ${editing ? '' : `<button type="button" data-netedit="${esc(c.uuid)}">Change…</button>`}
    </div>
    ${editing ? netForm(c) : ''}
  </div>`;
}
function netForm(c) {
  const mode = netMode || c.method;
  const saved = c.saved.addresses.split(',')[0].trim();
  const pre = c.method === 'manual' && saved
    ? { address: saved.split('/')[0], prefix: +saved.split('/')[1] || 24, gateway: c.saved.gateway, dns: c.saved.dns.split(',').map(s => s.trim()).filter(Boolean).join(', ') }
    : { address: c.now.address, prefix: c.now.prefix || 24, gateway: c.now.gateway, dns: c.now.dns.join(', ') };
  const sizes = NET_SIZES.some(s => s[0] === pre.prefix) ? NET_SIZES : [[pre.prefix, `/${pre.prefix}`], ...NET_SIZES];
  return `<div class="net-edit">
    <span class="seg yt-seg" id="netMode"><button data-m="auto" class="${mode === 'auto' ? 'on' : ''}">Automatic (DHCP)</button><button data-m="manual" class="${mode === 'manual' ? 'on' : ''}">Fixed address (static)</button></span>
    <div class="net-fields" id="netFields"${mode === 'manual' ? '' : ' hidden'}>
      <div class="net-grid">
        <label>Address<input id="netAddr" type="text" inputmode="decimal" value="${esc(pre.address)}" placeholder="e.g. 192.168.1.50" spellcheck="false" autocomplete="off"></label>
        <label>Network size<select id="netPrefix">${sizes.map(([n, l]) => `<option value="${n}"${n === pre.prefix ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Router (gateway)<input id="netGw" type="text" inputmode="decimal" value="${esc(pre.gateway)}" placeholder="e.g. 192.168.1.1" spellcheck="false" autocomplete="off"></label>
        <label>DNS<input id="netDns" type="text" value="${esc(pre.dns)}" placeholder="the router, or 8.8.8.8" spellcheck="false" autocomplete="off"></label>
      </div>
      <div class="net-hint">Pick an address outside the range the router hands out (or reserve it in the router).</div>
    </div>
    <div class="net-hint" id="netAutoHint"${mode === 'manual' ? ' hidden' : ''}>The router gives the address. If it changes, the TV screen shows the new one.</div>
    <div class="net-actions"><span class="net-hint">Not reachable at the new address within 3 minutes: the Pi goes back by itself.</span>
      <button type="button" id="netCancel">Cancel</button><button type="button" id="netApply" class="primary">Apply</button></div>
  </div>`;
}
$('#netBox').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-netedit]');
  if (ed) { netEdit = netSel = ed.dataset.netedit; netMode = null; renderNet(); setTimeout(() => $('#netBox .net-edit')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30); return; }
  if (e.target.closest('#netCancel')) { netEdit = ''; netMode = null; renderNet(); return; }
  const m = e.target.closest('#netMode [data-m]');
  if (m) {
    netMode = m.dataset.m;
    $('#netMode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === m));
    $('#netFields').hidden = netMode !== 'manual';
    $('#netAutoHint').hidden = netMode === 'manual';
    return;
  }
  if (!e.target.closest('#netApply') || !NET) return;
  const c = NET.conns.find(k => k.uuid === netSel); if (!c) return;
  const mode = netMode || c.method;
  const body = mode === 'manual'
    ? { uuid: c.uuid, method: 'manual', address: $('#netAddr').value.trim(), prefix: +$('#netPrefix').value, gateway: $('#netGw').value.trim(), dns: $('#netDns').value }
    : { uuid: c.uuid, method: 'auto' };
  if (mode === 'auto' && c.method === 'auto') { toast('It is already automatic (DHCP)'); return; }
  if (mode === 'manual' && c.method === 'manual' && body.address === c.now.address && body.gateway === c.now.gateway && body.prefix === c.now.prefix
    && body.dns.split(/[\s,;]+/).filter(Boolean).join() === c.now.dns.join()) { toast('Nothing changed'); return; }
  const sure = await confirmBox({
    message: mode === 'manual' ? `Give the Pi the fixed address ${body.address}?` : 'Let the router give the Pi its address (automatic)?',
    detail: mode === 'manual'
      ? `${netLabel(c)}. The connection drops for a moment, then this page opens at ${body.address}. If the Pi can't be reached there, it goes back to the old settings by itself after 3 minutes.`
      : `${netLabel(c)}. The connection drops for a moment. This page waits for the Pi at ${c.now.address}; if the router gives it a new address, the TV screen shows the new one (and the router’s list of devices has it). If the router gives no address, the Pi goes back to the old settings by itself after 3 minutes.`,
    ok: 'Apply',
  });
  if (!sure) return;
  const r = await q('netSet', body);
  if (!r.ok) return;
  // wait until the Pi answers at the new address, then open the page there (it keeps the new settings);
  // never answering: say so — the Pi goes back by itself
  const url = r.goTo + '?k=' + encodeURIComponent(KEY), old = location.href;
  const started = Date.now();
  const show = (txt) => { $('#netBox').innerHTML = `<div class="net-pending">${icon('clock')}<span>${txt}</span></div>`; };
  const probe = () => fetch(r.goTo + 'icon.png?t=' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(2500) }).then(() => true, () => false);
  const step = async () => {
    const s = Math.round((Date.now() - started) / 1000);
    if (s > 4 && await probe()) { show(`The Pi answers at <a href="${esc(url)}">${esc(r.goTo)}</a> — opening it…`); setTimeout(() => { location.href = url; }, 800); return; }
    // automatic: no answer at the old address — the router has probably given the Pi a new one (kept by itself);
    // this page goes on waiting in case it comes back (no address from the router: the old settings come back)
    if (mode === 'auto' && s >= 40) {
      if (s >= 240) { show(`The Pi did not come back at <b>${esc(r.goTo)}</b>. Find its new address on the TV screen or in the router’s list of devices, and open <b>http://NEW-ADDRESS:${esc(location.port || 80)}/</b>.`); return; }
      show(`The Pi has not come back at <a href="${esc(url)}">${esc(r.goTo)}</a> (${s} s) — the router has probably given it a new address.<br>The TV screen shows the new address for a minute (when the TV screen is on), or look in the router’s list of devices. This page keeps waiting here.`);
      setTimeout(step, 3000);
      return;
    }
    if (s >= 150) {
      show(`The Pi did not answer at <b>${esc(r.goTo)}</b>. It goes back to its old settings by itself within a minute — then open <a href="${esc(old)}">the old address</a> again.<br>Is that address free, and in the router's network?`);
      return;
    }
    show(`Changing the Pi's address… waiting for it to answer at <a href="${esc(url)}">${esc(r.goTo)}</a> (${s} s).<br>If it never does, the Pi goes back to its old settings by itself after 3 minutes.`);
    setTimeout(step, 2000);
  };
  step();
});
// this page was opened at the Pi's new address: keep the new settings
function netKeepCheck() {
  const p = ST.netPending;
  if (!p || netKeepTried) return;
  if (p.method !== 'auto' && location.hostname !== p.address) return;
  netKeepTried = true;
  setTimeout(async () => {
    const r = await q('netKeep', { host: location.hostname }, true);
    if (r.ok && r.kept) { toast(r.msg); if (!$('#settingsModal').hidden) loadNet(); }
    else netKeepTried = false;                       // too early (the change hasn't happened yet): next state
  }, 2500);
}

// ---- Settings › Network › Wi-Fi: on / off (with the country), search, join (also a hidden network), forget ----
let WIFI = null, WSCAN = null, wifiJoin = null, wifiBusy = '', wifiUpping = '', wifiSavedOpen = true;
const loadWifi = loader(async () => { const r = await q('wifi', {}, true); if (r.ok) { WIFI = r; renderWifi(); } window.loadHotspot?.(); });   // (the Phone hotspot card, web/hotspot.js, follows the Wi-Fi card)
// Wi-Fi changes by itself for a while (just turned on: it joins a saved network): read it again a few times
function wifiFollow() { for (const ms of [4000, 10000, 20000]) setTimeout(() => { if (!$('#settingsModal').hidden && !wifiBusy) loadWifi(); }, ms); }
const wifiSec = (s) => (!s ? 'open' : /WPA3|SAE/.test(s) && !/WPA2|WPA1|WPA /.test(s + ' ') ? 'sae' : 'wpa');
const wifiBars = (sig) => `<span class="wifi-bars" title="Signal ${sig}%">${[25, 50, 75].map((t, i) => `<i class="b${i}${sig >= t ? ' on' : ''}"></i>`).join('')}<i class="b3${sig >= 90 ? ' on' : ''}"></i></span>`;
const countryOpts = (list, sel) => list.map(c => `<option value="${c.code}"${c.code === sel ? ' selected' : ''}>${esc(c.name)} (${c.code})</option>`).join('');
// this page reaches the Pi over its Wi-Fi: changing Wi-Fi may cut it off
const pageOverWifi = () => !!(NET && NET.conns && NET.conns.some(c => c.kind === 'wifi' && c.now.address === location.hostname));
function renderWifi() {
  const w = WIFI, box = $('#wifiBox'); if (!w || !box) return;
  if (!w.available) { box.innerHTML = `<div class="sub">${esc(w.why || 'Not available here')}</div>`; return; }
  // the Wi-Fi card: on / off, the network it is on, search, join, saved networks
  const head = (on) => `<div class="net-card-h">${netIc('wifi')}<b>Wi-Fi networks</b><span class="net-badge${on ? ' fixed' : ''}">${on ? 'On' : 'Off'}</span></div>`;
  if (!w.radio) {
    box.innerHTML = `<div class="net-card">${head(false)}
      <div class="net-card-b wifi-off">
        <label class="net-country">Country <select id="wifiCountry">${w.country ? '' : '<option value="">Choose the country…</option>'}${countryOpts(w.countries || [], w.country || w.guess)}</select></label>
        <button id="wifiOn" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiBusy || 'Turn Wi-Fi on'}</button>
      </div>
      <div class="net-hint">Wi-Fi stays off until the country is set (each country has its own radio rules).</div></div>`;
    return;
  }
  const cur = w.current, nets = WSCAN && WSCAN.networks;
  const join = wifiJoin;
  const joinForm = join ? `
    <div class="wifi-join">
      <div class="set-row"><b>${join.hidden ? 'Add a hidden network' : `Join “${esc(join.ssid)}”`}</b></div>
      ${join.hidden ? `<label class="set-row">Network name (SSID) <input id="wifiSsid" type="text" maxlength="32" spellcheck="false" autocomplete="off" value="${esc(join.ssid || '')}"></label>
        <label class="set-row">Security <select id="wifiSecSel">${[['wpa', 'WPA / WPA2 Personal'], ['sae', 'WPA3 Personal'], ['open', 'None (open network)']].map(([v, l]) => `<option value="${v}"${v === join.security ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
      ${join.security !== 'open' ? `<label class="set-row">Password <input id="wifiPass" type="password" maxlength="64" autocomplete="new-password" spellcheck="false"></label>
        <label class="set-row check"><input type="checkbox" id="wifiShowPass"> Show the password</label>` : ''}
      <div class="set-row inline"><button id="wifiJoinGo" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiBusy || 'Connect'}</button><button id="wifiJoinCancel"${wifiBusy ? ' disabled' : ''}>Cancel</button></div>
      <div class="set-note">The password is sent to the Pi only and kept there in a file only the system can read; it is never shown or sent back to a page.${pageOverWifi() ? ' <b>This page reaches the Pi over Wi-Fi</b>: if the Pi changes network, open it again at its new address.' : ''}</div>
    </div>` : '';
  const list = !nets ? '' : !nets.length ? '<div class="sub">No Wi-Fi networks found.</div>' : nets.map((n, i) => `
    <div class="row wifi-row${n.current ? ' cur' : ''}">${wifiBars(n.signal)}<div class="t"><div>${esc(n.ssid)}${n.secure ? ' <span class="wifi-lock" title="Needs a password">🔒</span>' : ''}</div>
      <div class="sub">${n.current ? '<span class="se-where pi">connected</span> · ' : ''}${esc(n.security || 'open')} · ${n.band} · ${n.signal}%</div></div>
      ${n.current ? '' : `<button data-wjoin="${i}">Connect</button>`}</div>`).join('');
  const saved = (w.saved || []).map((s, i) => `<div class="row wifi-row${s.active ? ' cur' : ''}"><div class="t"><div>${esc(s.ssid)}${s.hidden ? ' <span class="sub">(hidden)</span>' : ''}</div>
      <div class="sub">${s.active ? '<span class="se-where pi">connected</span>' : 'saved — joins by itself when in reach'}</div></div>
      ${s.active ? '' : `<button data-wup="${i}" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiUpping === s.uuid ? 'Connecting…' : 'Connect'}</button>`}
      <button data-wforget="${i}" class="danger"${wifiUpping === s.uuid ? ' disabled' : ''}>Forget</button></div>`).join('');
  box.innerHTML = `<div class="net-card">${head(true)}
    <div class="net-card-b">
      <div class="net-card-t">${cur ? `<div class="net-addr wifi-now">${wifiBars(cur.signal)} ${esc(cur.ssid)}</div><div class="net-sub">connected · signal ${cur.signal}%</div>`
        : '<div class="net-addr"><span class="net-none">not connected</span></div>'}</div>
    </div>
    <div class="net-actions left">
      <button id="wifiScanBtn" class="primary"${wifiBusy === 'Looking…' ? ' disabled' : ''}>${wifiBusy === 'Looking…' ? 'Looking…' : 'Search for networks'}</button>
      <button id="wifiHiddenBtn">Add a hidden network…</button>
      <button id="wifiOffBtn" class="link-btn">Turn Wi-Fi off</button>
    </div>
    ${join && join.hidden ? joinForm : ''}
    ${list ? `<div class="wifi-list">${list}</div>` : ''}
    ${join && !join.hidden ? joinForm : ''}
    ${saved ? `<details class="bk-list"${wifiSavedOpen ? ' open' : ''}><summary>Saved Wi-Fi networks (${w.saved.length})</summary>${saved}</details>` : ''}</div>`;
  const det = box.querySelector('details'); if (det) det.addEventListener('toggle', () => { wifiSavedOpen = det.open; });
  if (join) setTimeout(() => (($('#wifiSsid') && !$('#wifiSsid').value) ? $('#wifiSsid') : $('#wifiPass'))?.focus(), 30);
}
$('#wifiBox').addEventListener('change', (e) => {
  if (e.target.id === 'wifiShowPass') $('#wifiPass').type = e.target.checked ? 'text' : 'password';
  if (e.target.id === 'wifiSecSel' && wifiJoin) { wifiJoin.ssid = $('#wifiSsid').value; wifiJoin.security = e.target.value; renderWifi(); }
});
$('#wifiBox').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.id === 'wifiPass' || e.target.id === 'wifiSsid')) { e.preventDefault(); $('#wifiJoinGo')?.click(); } });
$('#wifiBox').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !WIFI) return;
  if (b.id === 'wifiOn') {
    const country = $('#wifiCountry').value;
    if (!country) { toast('Choose the country first', true); return; }
    wifiBusy = 'Turning on…'; renderWifi();
    await q('wifiRadio', { on: true, country });
    wifiBusy = ''; await loadWifi(); loadRegion(); wifiFollow();
  } else if (b.id === 'wifiOffBtn') {
    if (!(await confirmBox({ message: 'Turn Wi-Fi off?', ok: 'Turn off', danger: pageOverWifi(),
      detail: pageOverWifi() ? 'This page reaches the Pi over Wi-Fi: it will lose the Pi. Use the cable address to open it again.' : 'The cable keeps working.' }))) return;
    await q('wifiRadio', { on: false }); WSCAN = null; wifiJoin = null; loadWifi();
  } else if (b.id === 'wifiScanBtn') {
    wifiBusy = 'Looking…'; renderWifi();
    const r = await q('wifiScan', {}, true);
    wifiBusy = '';
    if (r.ok) WSCAN = r; else toast(r.error || 'Could not look for networks', true);
    loadWifi();                                       // "Now:" and the saved networks, fresh as well
  } else if (b.dataset.wup !== undefined) {
    const s = WIFI.saved[+b.dataset.wup]; if (!s) return;
    if (pageOverWifi() && !(await confirmBox({ message: `Join “${s.ssid}”?`, ok: 'Connect',
      detail: 'This page reaches the Pi over Wi-Fi: if the Pi moves to another network, open it again at its new address (or use the cable address).' }))) return;
    wifiUpping = s.uuid; wifiBusy = 'Connecting…'; renderWifi();
    await q('wifiUp', { uuid: s.uuid, ssid: s.ssid });
    wifiUpping = ''; wifiBusy = '';
    WSCAN = null; await loadWifi(); loadNet();
  } else if (b.id === 'wifiHiddenBtn') { wifiJoin = { hidden: true, ssid: '', security: 'wpa' }; renderWifi(); }
  else if (b.dataset.wjoin !== undefined) {
    const n = WSCAN && WSCAN.networks[+b.dataset.wjoin]; if (!n) return;
    wifiJoin = { hidden: false, ssid: n.ssid, security: wifiSec(n.security) };
    renderWifi();
  } else if (b.id === 'wifiJoinCancel') { wifiJoin = null; renderWifi(); }
  else if (b.id === 'wifiJoinGo' && wifiJoin) {
    const ssid = wifiJoin.hidden ? $('#wifiSsid').value.trim() : wifiJoin.ssid;
    const security = wifiJoin.hidden ? $('#wifiSecSel').value : wifiJoin.security;
    const password = $('#wifiPass') ? $('#wifiPass').value : '';
    if (!ssid) { toast('Type the network name', true); return; }
    if (security !== 'open' && password.length < 8) { toast('A Wi-Fi password has at least 8 characters', true); return; }
    wifiBusy = 'Connecting… (up to a minute)'; wifiJoin.ssid = ssid; wifiJoin.security = security;
    renderWifi();
    const r = await q('wifiConnect', { ssid, security, password, hidden: !!wifiJoin.hidden });
    wifiBusy = '';
    if (r.ok) { wifiJoin = null; WSCAN = null; loadNet(); }
    await loadWifi();
  } else if (b.dataset.wforget !== undefined) {
    const s = WIFI.saved[+b.dataset.wforget]; if (!s) return;
    if (!(await confirmBox({ message: `Forget “${s.ssid}”?`, ok: 'Forget', danger: true,
      detail: (s.active && pageOverWifi() ? 'This page reaches the Pi over this network: it will lose the Pi. ' : '') + 'The Pi no longer joins it by itself; its password is deleted.' }))) return;
    await q('wifiForget', { uuid: s.uuid }); loadWifi(); loadNet();
  }
});

// ---- Settings › Bluetooth: speakers / headphones (the Pi plays to them) and phones (they play through the Pi) ----
let BT = null, BTSCAN = null, btBusy = '', btNaming = false, btSeenV = null, btAdding = false, btVisEnd = 0, btCountTimer = null;
const loadBt = loader(async () => { const r = await q('bt', {}, true); if (r.ok) { BT = r; btVisEnd = Date.now() + (r.visible || 0) * 1000; renderBt(); } });
async function btSearch() {
  btBusy = 'scan'; renderBt();
  const r = await q('btScan', {}, true);
  btBusy = '';
  if (r.ok) BTSCAN = r.found; else toast(r.error || 'Could not search', true);
  loadBt();
}
const BT_KIND = { speaker: 'Speaker / headphones', phone: 'Phone / computer', other: 'Bluetooth device' };
const BT_CODEC_TIP = { SBC: 'SBC — standard Bluetooth sound (every device has it)', aptX: 'aptX — close to CD quality', 'aptX HD': 'aptX HD — high quality (24-bit)', LDAC: 'LDAC — the best Bluetooth sound (up to 990 kbps)' };
const btIcon = (k) => icon(k === 'phone' ? 'phone' : k === 'speaker' ? 'speaker' : 'bluetooth');
function renderBt() {
  const b = BT, box = $('#btBox'); if (!b || !box) return;
  clearInterval(btCountTimer); btCountTimer = null;
  if (!b.available) { box.innerHTML = `<div class="bt-empty">${esc(b.why || 'Bluetooth is not available here')}</div>`; return; }
  // on / off: one switch
  const sw = `<label class="bt-switch"><input type="checkbox" id="btOnChk"${b.on ? ' checked' : ''}${btBusy === 'power' ? ' disabled' : ''}><span class="bt-slider"></span>
    <b>${btBusy === 'power' ? (b.on ? 'Turning off…' : 'Turning on…') : b.on ? 'Bluetooth is on' : 'Bluetooth is off'}</b></label>`;
  if (!b.on) {
    box.innerHTML = `<div class="bt-top">${sw}</div><div class="bt-hint">Turn it on to play to a Bluetooth speaker, or to play music from a phone through the Pi.</div>`;
    return;
  }
  const typing = btNaming && $('#btNameIn') ? $('#btNameIn').value : null;
  const name = btNaming
    ? `<span class="bt-name-edit"><input id="btNameIn" type="text" maxlength="40" spellcheck="false" autocomplete="off" value="${esc(typing !== null ? typing : b.name)}"><button id="btNameSave" class="primary">Save</button><button id="btNameCancel">Cancel</button></span>`
    : `<span class="bt-name">Name on phones: <b>${esc(b.name)}</b> <button id="btNameBtn" class="link-btn">Change</button></span>`;
  const speakers = b.devices.filter(d => d.kind === 'speaker' || (d.kind === 'other' && d.playable));
  const phones = b.devices.filter(d => d.kind === 'phone');
  const others = b.devices.filter(d => d.kind === 'other' && !d.playable);
  // the codec a connected device uses (SBC, aptX, aptX HD, LDAC): the sound quality
  const chip = (d) => (d.playing ? '<span class="bt-chip play">Playing</span>' : d.connected ? '<span class="bt-chip on">Connected</span>' : '<span class="bt-chip">Not connected</span>')
    + (d.connected && d.codec ? `<span class="bt-chip codec${d.codec === 'SBC' ? '' : ' hq'}" title="${esc(BT_CODEC_TIP[d.codec] || 'The sound codec in use')}">${esc(d.codec)}</span>` : '');
  const dev = (d) => `<div class="bt-dev">${btIcon(d.kind)}<span class="bt-dn">${esc(d.name)}</span>${chip(d)}<span class="bt-acts">
      ${d.connected ? `<button data-btdisc="${esc(d.mac)}">Disconnect</button>` : d.kind !== 'phone' ? `<button data-btconn="${esc(d.mac)}" class="primary"${btBusy ? ' disabled' : ''}>Connect</button>` : ''}
      <button data-btforget="${esc(d.mac)}" class="danger">Remove</button></span></div>`;
  // ---- the Pi plays to a speaker / headphones
  const found = !BTSCAN ? '' : BTSCAN.length
    ? BTSCAN.map((d) => `<div class="bt-dev">${btIcon(d.kind)}<span class="bt-dn">${esc(d.name)}</span><span class="bt-acts">
        <button data-btpair="${esc(d.mac)}" class="primary"${btBusy ? ' disabled' : ''}>${btBusy === 'pair:' + d.mac ? 'Adding…' : 'Add'}</button></span></div>`).join('')
    : '<div class="bt-empty">Nothing found. Is the speaker in pairing mode? Search again.</div>';
  const speakerCard = `
    <div class="bt-card">
      <div class="bt-card-h">${svg('speaker')}<span>Play to a Bluetooth speaker or headphones</span></div>
      ${speakers.length ? speakers.map(dev).join('') : (btAdding ? '' : '<div class="bt-empty">No speaker or headphones added yet.</div>')}
      ${btAdding ? `<div class="bt-steps">
          <ol><li>Switch the speaker or headphones on and put them in <b>pairing mode</b> — the Bluetooth light flashes.</li>
            <li>Press <b>Search</b>, then <b>Add</b> next to its name.</li></ol>
          <div class="bt-btns"><button id="btScanBtn" class="primary"${btBusy ? ' disabled' : ''}>${btBusy === 'scan' ? 'Searching… (10 s)' : BTSCAN ? 'Search again' : 'Search'}</button><button id="btAddClose">Close</button></div>
          ${found}</div>`
        : `<button id="btAddSpk" class="primary bt-add">${svg('plus')}<span>Add a speaker or headphones</span></button>`}
      ${speakers.some(d => d.playable) ? '<div class="bt-hint">Choose it in <b>Sound output</b> (above): as <b>Player</b> for the music, or as <b>Pre-listen</b> to hear songs on Bluetooth headphones first.</div>' : ''}
      ${b.codecs && b.codecs.source && b.codecs.source.length ? `<div class="bt-hint">Sound quality: the best one both sides have — ${b.codecs.source.map(esc).join(', ')}. Most speakers have only SBC.</div>` : ''}
    </div>`;
  // ---- a phone plays through the Pi
  const left = Math.max(0, Math.round((btVisEnd - Date.now()) / 1000));
  const phoneCard = `
    <div class="bt-card">
      <div class="bt-card-h">${svg('phone')}<span>Play from a phone</span>
        <label class="bt-allow" title="Paired phones may play through the Pi's speakers"><input type="checkbox" id="btReceiver"${b.receiver ? ' checked' : ''}> Allowed</label></div>
      ${!b.receiver ? '<div class="bt-empty">Phones can’t play through the Pi now. Tick <b>Allowed</b> to let them.</div>' : `
        ${b.phone ? `<div class="bt-playing">${svg('bluetooth')}<span><b>${esc(b.phone.name)}</b> is playing${b.phone.codec ? ` (${esc(b.phone.codec)})` : ''} — the music is paused.</span><button id="btBackSet" class="primary">Back to the player</button></div>` : ''}
        ${phones.length ? phones.map(dev).join('') : (b.visible ? '' : '<div class="bt-empty">No phone added yet.</div>')}
        ${b.visible ? `<div class="bt-steps">
            <div class="bt-count">Waiting for the phone… <b id="btCount">${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</b></div>
            <ol><li>On the phone, open <b>Settings › Bluetooth</b>.</li>
              <li>Tap <b>${esc(b.name)}</b>. No code is needed.</li>
              <li>Play music on the phone. The player pauses until the phone disconnects.</li></ol></div>`
          : `<button id="btVisBtn" class="primary bt-add">${svg('plus')}<span>Add a phone</span></button>`}
        <div class="bt-after"><div class="bt-after-h">When the phone disconnects</div>
          <span class="seg se-seg" id="btAfter">${[['resume', 'Go back to the interrupted song'], ['next', 'Next song in the queue'], ['stop', 'Stop']]
            .map(([v, l]) => `<button data-btafter="${v}"${(b.after || 'resume') === v ? ' class="on"' : ''}>${l}</button>`).join('')}</span>
          <div class="bt-hint">Music that wasn’t playing when the phone started isn’t started.</div></div>`}
    </div>`;
  // more than one adapter (the Pi's own + a USB dongle): which one is used
  const ads = b.adapters || [];
  const adapterRow = ads.length > 1 || b.adapterMissing ? `
    <div class="bt-adapter"><label>Adapter <select id="btAdapter">${ads.map(a => `<option value="${esc(a.mac)}"${a.inUse ? ' selected' : ''}>${esc(a.label)}</option>`).join('')}</select></label>
      <div class="bt-hint">${b.adapterMissing ? 'The chosen USB adapter is not plugged in — the Pi’s own is used meanwhile. ' : ''}Each adapter has its own speakers and phones: after changing it, add them again.${ads.some(a => a.usb) ? ' A USB adapter reaches further and leaves the Pi’s own radio to Wi-Fi.' : ''}</div></div>` : '';
  box.innerHTML = `
    <div class="bt-top">${sw}${name}</div>
    ${adapterRow}
    ${b.why ? `<div class="tv-err">${esc(b.why)}</div>` : ''}
    ${speakerCard}${phoneCard}
    ${others.length ? `<details class="bk-list"><summary>Other Bluetooth devices (${others.length})</summary>${others.map(dev).join('')}</details>` : ''}
    <div class="bt-hint">Bluetooth sound comes about 0.2 s late. If it breaks up, use the cable or 5 GHz Wi-Fi for the Pi.</div>`;
  if (btNaming && typing === null) setTimeout(() => $('#btNameIn')?.select(), 30);
  // "Add a phone": the time left, counting down
  if (b.visible) btCountTimer = setInterval(() => {
    const s = Math.max(0, Math.round((btVisEnd - Date.now()) / 1000)), el = $('#btCount');
    if (!el || $('#settingsModal').hidden) { clearInterval(btCountTimer); btCountTimer = null; return; }
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (!s) { clearInterval(btCountTimer); btCountTimer = null; loadBt(); }
  }, 1000);
}
// the Pi's Bluetooth changed (from another page, a phone, a speaker): the open Settings follow
function btState() {
  const v = ST.bt ? `${ST.bt.v}|${ST.bt.on}|${!!ST.bt.visible}` : null;
  if (v === btSeenV) return;
  btSeenV = v;
  if (!$('#settingsModal').hidden && !btBusy) loadBt();
}
$('#btBox').addEventListener('change', async (e) => {
  if (e.target.id === 'btReceiver') { await q('btSet', { receiver: e.target.checked }); loadBt(); }
  else if (e.target.id === 'btAdapter') {
    const a = (BT.adapters || []).find(x => x.mac === e.target.value);
    if (!(await confirmBox({ message: `Use ${a ? a.label : 'this adapter'}?`, ok: 'Use it',
      detail: 'Speakers and phones added on the other adapter are not on this one — add them again. A phone playing now is disconnected.' }))) { renderBt(); return; }
    btBusy = 'power'; renderBt();
    await q('btSet', { adapter: e.target.value });
    btBusy = ''; BTSCAN = null; btAdding = false;
    loadBt(); loadDevices();
  }
  else if (e.target.id === 'btOnChk') {
    const on = e.target.checked;
    if (!on && !(await confirmBox({ message: 'Turn Bluetooth off?', ok: 'Turn off', detail: 'Bluetooth speakers disconnect (the music moves to the Pi’s own sound card) and phones can’t play through the Pi.' }))) { e.target.checked = true; return; }
    btBusy = 'power'; renderBt();
    await q('btSet', { on });
    btBusy = ''; BTSCAN = null; btAdding = false;
    loadBt(); loadDevices();
  }
});
$('#btBox').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'btNameIn') { e.preventDefault(); $('#btNameSave')?.click(); } });
$('#btBox').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !BT) return;
  const mac = b.dataset.btpair || b.dataset.btconn || b.dataset.btdisc || b.dataset.btforget;
  const dev = mac && (BT.devices.find(d => d.mac === mac) || (BTSCAN || []).find(d => d.mac === mac));
  if (b.id === 'btNameBtn') { btNaming = true; renderBt(); }
  else if (b.id === 'btNameCancel') { btNaming = false; renderBt(); }
  else if (b.id === 'btNameSave') {
    const r = await q('btSet', { name: $('#btNameIn').value });
    if (r.ok) { btNaming = false; loadBt(); }
  } else if (b.id === 'btAddSpk') { btAdding = true; BTSCAN = null; btSearch(); }   // "Add a speaker": the steps, and a search at once
  else if (b.id === 'btAddClose') { btAdding = false; BTSCAN = null; renderBt(); }
  else if (b.id === 'btScanBtn') btSearch();
  else if (b.dataset.btpair) {
    btBusy = 'pair:' + mac; renderBt();
    const r = await q('btPair', { mac });
    btBusy = '';
    if (r.ok) { BTSCAN = null; btAdding = false; }
    loadBt(); loadDevices();
  } else if (b.dataset.btconn) {
    btBusy = 'connect'; b.textContent = 'Connecting…'; b.disabled = true;
    await q('btConnect', { mac });
    btBusy = ''; loadBt(); loadDevices();
  } else if (b.dataset.btdisc) { await q('btDisconnect', { mac }); loadBt(); loadDevices(); }
  else if (b.dataset.btforget) {
    if (!(await confirmBox({ message: `Remove “${dev ? dev.name : mac}”?`, ok: 'Remove', danger: true, detail: 'To use it again, add it again.' }))) return;
    await q('btForget', { mac }); loadBt(); loadDevices();
  } else if (b.id === 'btVisBtn') { await q('btVisible', {}); loadBt(); }
  else if (b.id === 'btBackSet') { await q('btBack', {}); loadBt(); }
  else if (b.dataset.btafter) {
    if (b.dataset.btafter === BT.after) return;
    BT.after = b.dataset.btafter; renderBt();
    await q('btSet', { after: b.dataset.btafter }); loadBt();
  }
});

// ---- Settings › This Pi › Region: the time zone (the day and the times) and the country (Wi-Fi) ----
let REGION = null;
const loadRegion = loader(async () => { const r = await q('region', {}, true); if (r.ok) { REGION = r; renderRegion(); } });
function renderRegion() {
  const r = REGION, box = $('#regionBox'); if (!r || !box) return;
  if (!r.available) { box.innerHTML = ''; return; }
  const groups = new Map();
  for (const z of r.zones || []) { const g = z.includes('/') ? z.split('/')[0] : 'Other'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(z); }
  const zoneOpts = [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(z => `<option value="${esc(z)}"${z === r.timezone ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('')}</optgroup>`).join('');
  box.innerHTML = `
    <div class="bk-part"><b>Region</b></div>
    <label class="set-row">Time zone <select id="regTz">${r.timezone && !(r.zones || []).includes(r.timezone) ? `<option selected>${esc(r.timezone)}</option>` : ''}${zoneOpts}</select></label>
    <label class="set-row">Country <select id="regCountry">${r.country ? '' : '<option value="">Not set</option>'}${countryOpts(r.countries || [], r.country)}</select></label>
    <div class="set-note">The time zone decides the day and the time on the Pi: the TV's picture of the day, the schedules and the backups go by it. The country sets the Wi-Fi radio rules (Wi-Fi stays off until it is set).</div>`;
}
$('#regionBox').addEventListener('change', async (e) => {
  if (e.target.id === 'regTz') { const r = await q('regionSet', { timezone: e.target.value }); if (r.ok) { loadSystem(); } loadRegion(); }
  else if (e.target.id === 'regCountry' && e.target.value) { await q('regionSet', { country: e.target.value }); loadRegion(); loadWifi(); }
});

// ---- Settings › Scheduler ----
async function loadSchedSettings() {
  const r = await q('schedules', {}, true);
  if (!r.ok) return;
  SCHED = r;
  $('#setSchedOn').checked = !!r.on;
  const items = r.items || [];
  const next = items.filter(i => i.enabled && i.next && !i.done).sort((a, b) => (a.next.date + a.next.time).localeCompare(b.next.date + b.next.time))[0];
  $('#setSchedSum').innerHTML = !items.length ? 'No schedules yet.'
    : `${items.length} schedule${items.length === 1 ? '' : 's'}` + (!r.on ? ' · <b>all off</b>'
      : next ? ` · next: <b>${esc(next.next.today ? 'today ' + next.next.time : whenText(next.next))}</b> “${esc(next.name || (next.songs[0] && next.songs[0].name) || 'Schedule')}”` : '');
  const c = r.copies || {};
  $('#setSchedFolder').textContent = (r.folder || '') +
    (c.count ? `  ·  ${c.count} cop${c.count === 1 ? 'y' : 'ies'} of NAS / pendrive songs (${fmtBytes(c.bytes)})` : '') +
    (r.waiting ? `  ·  ${r.waiting} waiting to be copied (NAS off?)` : '');
}
$('#setSchedOn').addEventListener('change', async (e) => { await q('schedulerOn', { on: e.target.checked }); loadSchedSettings(); });
$('#setSchedOpen').onclick = () => { closeModal($('#settingsModal')); openScheduler(); };
$('#setSchedAdd').onclick = async () => {
  closeModal($('#settingsModal'));
  openScheduler();
  const r = await q('schedules', {}, true);
  if (r.ok) { SCHED = r; renderSchedules(); }
  editSchedule(null);
};
// search the library (the page has it all) — names that start with the words come first, as in the song list
const seSearch = debounce(() => {
  const term = $('#seSearch').value.trim().toLowerCase();
  const box = $('#seResults');
  if (!term) { box.hidden = true; box.innerHTML = ''; return; }
  const terms = term.split(/\s+/).filter(Boolean), out = [];
  for (const f of LIB) {
    if (!f.enabled) continue;
    for (const t of f.tracks) { const h = (t.name + ' ' + t.sub + ' ' + t.ext).toLowerCase(); if (terms.every(w => h.includes(w))) out.push(t); }
  }
  const ranked = rankResults(out, term, terms).slice(0, 40);
  box.hidden = false;
  box.innerHTML = ranked.length ? ranked.map((t, i) => `<div class="row se-res" data-i="${i}" title="Add it"><span class="plus">${icon('plus')}</span><div class="t"><div>${esc(t.name)}</div><div class="sub">${esc(t.sub)}</div></div></div>`).join('')
    + (out.length > 40 ? `<div class="sub se-more">${out.length - 40} more — type more of the name</div>` : '')
    : '<div class="sub se-more">No song matches</div>';
  box._list = ranked;
}, 150);
$('#seSearch').addEventListener('input', seSearch);
$('#seResults').addEventListener('click', (e) => { const r = e.target.closest('.se-res'); if (r) seAdd([$('#seResults')._list[+r.dataset.i]]); });
$('#sePlaylist').addEventListener('change', async (e) => {
  const name = e.target.value; e.target.value = ''; if (!name) return;
  const r = await q('playlistSongs', { name });
  if (r.ok) seAdd(r.items || []);
});
$('#sePlaying').onclick = () => {
  if (!ST.path || ST.sched) { toast('Nothing is playing'); return; }
  seAdd([{ path: ST.path, name: ST.title, sub: ST.folder }]);
};
$('#seYtAdd').onclick = async () => {
  const text = $('#seYt').value.trim();
  // a channel's live page: what the channel streams live at the scheduled time (it need not be live now)
  const live = liveLinkOf(text);
  if (live) {
    const b = $('#seYtAdd'); b.disabled = true; b.textContent = 'Reading…';
    const r = await q('ytLiveCheck', { url: live }, true);
    b.disabled = false; b.textContent = 'Add';
    if (!r.ok) { toast(r.error || 'Could not read that link', true); return; }
    const who = r.channel || decodeURIComponent(live.replace(/^https:\/\/www\.youtube\.com\/(?:channel\/|c\/|user\/)?/, '').replace(/\/live$/, ''));
    seAdd([{ path: r.link, name: `${who} — live`, sub: 'YouTube live' }]);
    $('#seYt').value = '';
    toast(r.live ? `“${who}” is live now${r.title ? ` (“${r.title}”)` : ''} — give each time an end time (“until”)`
      : `Added “${who}” — not live now (${r.upcoming ? 'a live stream is coming' : r.note || 'not live'}); it plays what is live at the scheduled time. Give each time an end time (“until”)`);
    return;
  }
  if (!parseYouTube(text).length) { toast('That doesn’t look like a YouTube link', true); return; }
  const b = $('#seYtAdd'); b.disabled = true; b.textContent = 'Reading…';
  const r = await q('ytResolve', { text }, true);
  b.disabled = false; b.textContent = 'Add';
  if (!r.ok) { toast(r.error || 'Could not read that link', true); return; }
  const add = [];
  for (const row of r.items || []) for (const v of row.items || []) if (!v.unavailable && !v.upcoming) add.push({ path: 'https://www.youtube.com/watch?v=' + v.id, name: v.title, sub: 'YouTube' + (v.channel ? ' · ' + v.channel : '') + (v.live ? ' · LIVE' : '') });
  if (!add.length) { toast((r.items && r.items[0] && r.items[0].error) || 'Nothing to add from that link', true); return; }
  $('#seYt').value = '';
  seAdd(add);
};
$('#seYt').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#seYtAdd').click(); } });
$('#seSongs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'), row = e.target.closest('[data-i]'); if (!b || !row) return;
  const i = +row.dataset.i, s = seItem.songs;
  if (b.dataset.act === 'rm') s.splice(i, 1);
  if (b.dataset.act === 'up' && i > 0) [s[i - 1], s[i]] = [s[i], s[i - 1]];
  if (b.dataset.act === 'down' && i < s.length - 1) [s[i + 1], s[i]] = [s[i], s[i + 1]];
  renderEditor();
});
$('#seTimeAdd').onclick = () => {
  const t = $('#seTime').value, u = $('#seUntil').value;
  if (!/^\d{2}:\d{2}$/.test(t)) { toast('Choose a time', true); return; }
  if (u && u === t) { toast('The end time is the same as the start', true); return; }
  if (!seItem.times.includes(t)) seItem.times.push(t);
  seItem.ends = { ...(seItem.ends || {}) };
  if (u) seItem.ends[t] = u; else delete seItem.ends[t];
  $('#seUntil').value = '';
  renderEditor();
};
$('#seTimes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-t]'); if (!b) return;
  seItem.times = seItem.times.filter(t => t !== b.dataset.t);
  if (seItem.ends) delete seItem.ends[b.dataset.t];
  renderEditor();
});
$('#seRepeat').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]'); if (!b) return;
  seItem.ui = b.dataset.r;
  if (seItem.ui === 'days' && !seItem.days.length) seItem.days = [0, 1, 2, 3, 4, 5, 6];
  renderEditor();
});
$('#seDays').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]'); if (!b) return;
  const d = +b.dataset.d;
  seItem.days = seItem.days.includes(d) ? seItem.days.filter(x => x !== d) : [...seItem.days, d];
  renderEditor();
});
$('#seDate').addEventListener('change', (e) => { seItem.date = e.target.value; });
$('#seCard').addEventListener('change', (e) => { seItem.card = e.target.value; renderEditor(); });
$('#seVol').addEventListener('input', (e) => { seItem.volume = +e.target.value; $('#seVolNum').textContent = e.target.value; });
$('#seAfter').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) { seItem.after = b.dataset.a; renderEditor(); } });
$('#seCancel').onclick = () => showSchedList();
$('#seSave').onclick = async () => {
  const it = seItem; if (!it) return;
  const item = {
    id: it.id, name: $('#seName').value.trim(), songs: it.songs.map(s => ({ path: s.path, name: s.name, ...(s.from ? { from: s.from } : {}) })), times: it.times,
    ends: Object.fromEntries(Object.entries(it.ends || {}).filter(([t]) => it.times.includes(t))),
    repeat: it.ui === 'today' ? 'date' : it.ui, date: it.ui === 'today' ? (SCHED ? SCHED.today : '') : $('#seDate').value,
    days: it.days, card: it.card || 'main', after: it.after || 'resume', volume: it.volume ?? 80, enabled: $('#seEnabled').checked,
  };
  const r = await q('scheduleSave', { item });
  if (r.ok) { showSchedList(); loadSchedules(); }
};

// ================= THE TIMELINE: what plays when (the Pi works it out from its queue, waits, set times and schedules) =================
// A: its own window (the button beside the Scheduler) · B: the start time on each queue row · C: a bar of the next hour
// under the player · D: a panel beside the queue (a tab on the right edge opens it, the arrow on its divider folds it away).
// Each can be switched off (Settings › Show / hide). Rows: { kind: song | wait | folder | sched | schedSong | side | at | back | stop | end | skip,
// at, end (ms), len (s), est, name, sub, id (queue entry), current, cont, late, part, text, cutAt }.
let TL = null, tlAt = 0;
const tlSigs = { w: '', s: '' };
const tlWinOpen = () => !$('#timelineModal').hidden;
const tlSideShown = () => isShown('tlSide') && !!S.layout.tlSide && !stacked;
const tlWanted = () => tlWinOpen() || tlSideShown() || isShown('tlBar');
const tlLoad = loader(async () => {
  if (!tlWanted()) return;
  const r = await q('timeline', {}, true);
  if (!r || r.ok === false) { if (!TL) tlGone(); return; }
  TL = r; tlAt = performance.now();
  tlRender(true);
});
const tlSoon = debounce(() => tlLoad(), 300);
function tlGone() {   // an older Pi without the Timeline
  const msg = '<div class="empty">This Pi can’t work out the Timeline yet — update the Pi.</div>';
  for (const s of ['#tlsList', '#tlwList']) $(s).innerHTML = msg;
}
const tlIcons = { at: 'clock', wait: 'hourglass', song: 'note', schedSong: 'clock', sched: 'clock', side: 'speaker', folder: 'folderOpen', back: 'refresh', stop: 'stop', end: 'dot', skip: 'next' };
function tlRowsHtml() {
  const rows = (TL.rows || []).map(x => {
    const len = x.len > 0 ? `${x.est ? '~' : ''}${fmtTime(x.len)}${x.part ? ' ✂' : ''}` : '';
    const cut = x.text ? `<div class="tl-cutnote">${svg('clock')} ${esc(x.text)}</div>` : '';
    const playable = x.id && !x.cont && ['song', 'folder', 'at', 'schedSong'].includes(x.kind);
    return `<div class="tl-row k-${esc(x.kind)}${x.current ? ' cur' : ''}${x.cont ? ' cont' : ''}${x.skipped ? ' skipped' : ''}"${playable ? ` data-id="${x.id}" title="Double-click to play it now"` : ''}>
      <span class="tl-time">${esc(clockFmt(x.at))}</span><span class="tl-ic">${svg(tlIcons[x.kind] || 'dot')}</span>
      <div class="tl-t"><div>${esc(x.name)}${x.late ? ' <span class="sub">(late)</span>' : ''}</div>${x.sub ? `<div class="sub">${esc(x.sub)}</div>` : ''}${cut}</div>
      <span class="tl-len">${len}</span></div>`;
  }).join('') || '<div class="empty">Nothing in the queue, and no schedule in the next hours.</div>';
  const notes = (TL.notes || []).map(n => `<div>${esc(n)}</div>`).join('');
  return { rows, notes };
}
// "Playing X · ends 2:50:17 PM (0:27 left)" — moves on by itself between two readings
function tlClockHtml() {
  const now = `<b>${esc(tlClockS(srvNow()))}</b><span class="sub">now</span>`;
  const w = ST && ST.wait && ST.wait.until > srvNow() ? ST.wait : null;       // (silence between two songs: the next one starts at its end)
  if (w) return [now, `Waiting · <b>${esc(w.next || 'the next song')}</b> plays at ${esc(tlClockS(w.until))} (in ${fmtTime(Math.ceil((w.until - srvNow()) / 1000))})`];
  const p = TL && TL.playing;
  if (!p) return [now, TL && TL.ended ? 'The queue has played to its end' : 'Nothing playing'];
  const left = p.live ? 0 : Math.max(0, (p.left || 0) - (p.paused ? 0 : (performance.now() - tlAt) / 1000));
  const ends = p.paused ? srvNow() + left * 1000 : p.endsAt;
  return [now, `${p.paused ? 'Paused' : 'Playing'} <b>${esc(p.name || '')}</b>${p.live ? ' · live' : ` · ends ${esc(tlClockS(ends))} (${fmtTime(left)} left${p.est ? ', about' : ''})`}`];
}
const TL_IDS = { w: { now: '#tlwNow', cur: '#tlwCur', notes: '#tlwNotes', list: '#tlwList' }, s: { now: '#tlsNow', cur: '#tlsCur', notes: '#tlsNotes', list: '#tlsList' } };
function tlPaintClock(which) {
  const ids = TL_IDS[which], [n, c] = tlClockHtml();
  $(ids.now).innerHTML = n; $(ids.cur).innerHTML = c;
}
function tlPaintList(which, force) {
  const ids = TL_IDS[which];
  tlPaintClock(which);
  const { rows, notes } = tlRowsHtml(), sig = rows + notes;
  if (!force && sig === tlSigs[which]) return;
  tlSigs[which] = sig;
  const list = $(ids.list), top = list.scrollTop;
  list.innerHTML = rows; list.scrollTop = top;
  $(ids.notes).innerHTML = notes; $(ids.notes).hidden = !notes;
}
// C: the next hour as coloured blocks, with marks for now, +15, +30, +45 and +1 hour
function renderTlBar() {
  const bar = $('#tlBar'); if (!bar || !TL) return;
  const from = TL.now, span = 3600000, to = from + span;
  const pct = (ms) => (Math.min(Math.max(ms, from), to) - from) / span * 100;
  let alt = 0;
  const blocks = (TL.rows || []).filter(x => x.end > from && x.at < to && x.end > x.at && x.kind !== 'skip' && x.kind !== 'wait').map(x => {
    const kid = x.id && Q.find(y => y.id === x.id);
    const cls = x.kind === 'at' ? 'b-timed' : x.kind === 'sched' || x.kind === 'schedSong' ? 'b-sched' : x.kind === 'side' ? 'b-side'
      : x.kind === 'folder' || (kid && kid.ffg) || /^from “/.test(x.sub || '') ? 'b-folder' : `b-song${(alt++ % 2) + 1}`;
    const tip = `${clockFmt(x.at)}–${clockFmt(x.end)}  ${x.name}${x.sub ? ' — ' + x.sub : ''}${x.est ? ' (about)' : ''}`;
    return `<i class="${cls}${x.current ? ' b-cur' : ''}" style="left:${pct(x.at).toFixed(2)}%;width:${Math.max(0.3, pct(x.end) - pct(x.at)).toFixed(2)}%" title="${esc(tip)}"></i>`;
  }).join('');
  const marks = [0, 15, 30, 45, 60].map(m => `<span style="left:${m / 60 * 100}%">${m ? esc(clockFmt(from + m * 60000)) : 'now'}</span>`).join('');
  const html = `<div class="tl-track">${blocks}</div><div class="tl-marks">${marks}</div>`;
  if (bar._html !== html) { bar._html = html; bar.innerHTML = html; }
}
function tlRender(force) {
  if (!TL) return;
  if (isShown('tlBar')) renderTlBar();
  if (tlWinOpen()) tlPaintList('w', force);
  if (tlSideShown()) tlPaintList('s', force);
}
setInterval(() => { if (!document.hidden && connected && tlWanted()) tlLoad(); }, 5000);
setInterval(() => { if (document.hidden || !TL) return; if (tlWinOpen()) tlPaintClock('w'); if (tlSideShown()) tlPaintClock('s'); }, 1000);
$('#tlBar').addEventListener('click', () => openTimeline());
$('#tlBtn').onclick = () => openTimeline();
function openTimeline() { tlSigs.w = ''; openModal('#timelineModal'); if (TL) tlRender(true); tlLoad(); }
$('#tlwSched').onclick = () => openScheduler();
$('#tlsSched').onclick = () => openScheduler();
$('#tlsWin').onclick = () => openTimeline();
for (const sel of ['#tlsList', '#tlwList']) $(sel).addEventListener('dblclick', (e) => {
  const r = e.target.closest('[data-id]'); if (!r) return;
  const i = Q.findIndex(x => x.id === +r.dataset.id);
  if (i >= 0) playFromQueue(i); else q('playAt', { id: +r.dataset.id }, true);
});
// D: the panel on the right (stacked / phone-size layouts have no room for it)
function applyTlSide() {
  const app = $('#app'), can = isShown('tlSide') && !stacked;
  app.classList.toggle('tl-side-on', can && !!S.layout.tlSide);
  app.classList.toggle('tl-side-off', can && !S.layout.tlSide);
  $('#tlSide').style.flexBasis = `${clamp(+S.layout.tlW || 340, 220, 700)}px`;
  const cb = $('#pTimeline'); if (cb) cb.checked = !!S.layout.tlSide && isShown('tlSide');
  const on = tlSideShown();
  if (on && !applyTlSide.was) { tlSigs.s = ''; tlSoon(); }
  applyTlSide.was = on;
}
function setTlSide(on) { S.layout.tlSide = !!on; applyTlSide(); fitControls(); save(); }
$('#tlArrow').onclick = (e) => { e.stopPropagation(); setTlSide(false); };
$('#tlArrow').addEventListener('dblclick', (e) => e.stopPropagation());
$('#tlTab').onclick = () => setTlSide(true);
$('#pTimeline').addEventListener('change', (e) => {
  const on = e.target.checked;
  if (on && S.show.tlSide === false) { delete S.show.tlSide; applyShow(); }         // (it was hidden in Show / hide: shown again)
  setTlSide(on);
});
// B: the start times in the queue come with the queue; the Pi works them out from its clock, so they are read again now and then
async function refreshQueueTimes() {
  if (!isShown('tlQueue') || !Q.length || Q.length > 1500) return;
  const r = await q('queue', {}, true); if (!r || !r.ok) return;
  const items = r.items || [];
  const struct = (t) => JSON.stringify([t.id, t.cut, t.waitAfter, t.stopAfter, t.at, t.cutEff, t.kind, t.finfo, t.ffg, t.ffEntry, t.skipped, t.pf && [t.pf.for, t.pf.until, t.pf.on]]);
  if (items.length !== Q.length || items.some((x, k) => struct(x) !== struct(Q[k]))) { loadQueue(); return; }
  let redraw = false;
  items.forEach((x, k) => {
    const t = Q[k], f = (ms) => (ms ? clockFmt(ms) : '');
    if (f(t.waitFrom) !== f(x.waitFrom) || f(t.waitTo) !== f(x.waitTo) || JSON.stringify(t.cutBy || null) !== JSON.stringify(x.cutBy || null)) redraw = true;
    Object.assign(t, { start: x.start, end: x.end, waitFrom: x.waitFrom, waitTo: x.waitTo, cutBy: x.cutBy, pf: x.pf });
  });
  qLoaded.at = performance.now();
  if (redraw) { renderQueueRows(); return; }
  qList.querySelectorAll('.row.q').forEach(row => {
    const t = Q[+row.dataset.i], el = row.querySelector('.qtime'); if (!t || !el) return;
    const ms = t.at && t.at.ms ? t.at.ms : t.start;
    el.textContent = ms ? clockFmt(ms) : '';
  });
}
const qTimesSoon = debounce(refreshQueueTimes, 700);
setInterval(() => { if (!document.hidden && connected) refreshQueueTimes(); }, 20000);

// ================= THE CLOCK IN THE TOP BAR, 12-hour / 24-hour =================
function tickClock() {
  const el = $('#tbClock');
  if (el && !document.hidden) el.textContent = ST.now ? clockFmt(srvNow(), true) : '--:--:--';
  setTimeout(tickClock, 1000 - (srvNow() % 1000) + 5);
}
// 12-hour applies to every time text: the queue, the Timeline, Coming up, the strips, the logs
function clockRedraw() {
  $('#app').classList.toggle('clock12', is12());
  const sel = $('#clock12Sel'); if (sel) sel.value = is12() ? '1' : '0';
  const el = $('#tbClock'); if (el && ST.now) el.textContent = clockFmt(srvNow(), true);
  renderQueueRows(); soonSig = null; renderSoon(); tlSigs.w = tlSigs.s = ''; tlRender(true);
  if (!$('#schedLogView').hidden) renderSchedLog();
  if (!$('#timingModal').hidden) tmShow();
  if (!$('#atModal').hidden) atShow();
}
function setClock12(on) {
  const was = !!ST.clock12;
  ST.clock12 = !!on; clockRedraw();
  q('clock12', { on: !!on }).then((r) => { if (r && r.ok === false) { ST.clock12 = was; clockRedraw(); } });      // (the Pi did not take it: back as it was)
}
$('#clock12Sel').addEventListener('change', (e) => setClock12(e.target.value === '1'));
$('#tbClockBox').addEventListener('contextmenu', (e) => {
  const h = clockParts(srvNow()).h;
  showMenu(e, [
    { label: 'Clock', icon: 'clock', disabled: true },
    '-',
    { label: `24-hour  (${String(h).padStart(2, '0')}:00)`, icon: is12() ? 'dot' : 'check', hl: !is12(), action: () => setClock12(false) },
    { label: `12-hour, AM / PM  (${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'})`, icon: is12() ? 'check' : 'dot', hl: is12(), action: () => setClock12(true) },
    '-',
    { label: 'Check again (internet time)', icon: 'refresh', action: () => $('#clockSync').click() },
    { label: 'Hide the clock', icon: 'x', action: () => hidePart('clock') },
  ]);
});
// ⟳: the Pi checks its clock with internet time, and this page reads it again
$('#clockSync').onclick = async () => {
  const b = $('#clockSync'); if (b.classList.contains('busy')) return;
  b.classList.add('busy');
  const r = await q('timeSync', {}, { quiet: true });
  await loadSystem();
  b.classList.remove('busy');
  const c = SYS && SYS.clock;
  if (r.ok === false) toast(r.error || 'Could not check the clock', true);
  else if (c && c.available && !c.synced) toast('The Pi’s clock is not synchronized — is the internet connected? Settings › This Pi can set it from this device.');
  else if (!r.msg) toast('The Pi’s clock is checked with internet time');
  else toast(r.msg);
};

// ================= THE FADE-OUT TIME beside the Fade button =================
// It shows the time the Fade button fades for: the default (Settings › Playback › Fade-out length) in yellow; another time
// chosen here is used by the button until it is changed back.
function fadeTimes() {
  const l = Array.isArray(ST.fadeLens) ? ST.fadeLens.map(x => +(x && typeof x === 'object' ? x.value : x)).filter(v => v > 0) : [];
  return l.length ? l : [1, 2, 3, 5, 8, 10, 15, 20, 30];
}
function renderFadeLen() {
  const b = $('#fadeLenBtn'); if (!b) return;
  const v = fadeNowSecs(), def = v === (+ST.fadeLen || 3);
  b.textContent = `${v}s`;
  b.classList.toggle('def', def);
  b.title = `Fade-out: ${v} s${def ? ' (the default)' : ` — the default is ${+ST.fadeLen || 3} s`} — click to choose`;
  $('#fadeBtn').title = `Fade out and stop (${v} s)`;
}
$('#fadeLenBtn').onclick = (e) => {
  const v = fadeNowSecs(), def = +ST.fadeLen || 3;
  const pick = (s) => { ST.fadeNow = s; renderFadeLen(); q('fadeNow', { secs: s }, { okMsg: `Fade-out: ${s} s${s === def ? ' (the default)' : ''}` }); };
  showMenu(e, [
    { label: 'Fade-out time', icon: 'fade', disabled: true },
    '-',
    ...fadeTimes().map(s => ({ label: `${s} s${s === def ? '  — default' : ''}`, icon: s === v ? 'check' : 'dot', hl: s === def, action: () => pick(s) })),
    v !== def && '-',
    v !== def && { label: `Make ${v} s the default`, icon: 'gear', action: () => { setMode('fadeLen', v, `Default fade-out: ${v} s`); q('fadeNow', { secs: v }, true); } },
  ]);
};

// ================= Settings › Playback › Long songs =================
function showLongCut() {
  const r = ST.longCut; if (!r) return;
  const sig = JSON.stringify(r); if (sig === showLongCut.sig) return;
  showLongCut.sig = sig;
  const on = $('#longCutOn'), pl = $('#longCutPlay'), ov = $('#longCutOver');
  if (document.activeElement !== on) on.checked = !!r.on;
  if (document.activeElement !== pl) pl.value = String(r.play || 3);
  if (document.activeElement !== ov) ov.value = String(r.over || 10);
  $('#longCutNote').textContent = `${r.on ? 'On' : 'Off — every song plays to its end. When it is on'}: a song longer than ${r.over || 10} min plays only its first ${r.play || 3} min, then fades out and the next song plays. A song’s own choice (right-click › Play only part…) and a folder’s option come first; live streams and scheduled songs are not cut.`;
}
const sendLongCut = debounce(() => {
  const play = clamp(Math.round(+$('#longCutPlay').value) || 3, 1, 600), over = clamp(Math.round(+$('#longCutOver').value) || 10, 1, 600);
  const r = { on: $('#longCutOn').checked, play, over };
  ST.longCut = r; showLongCut.sig = ''; showLongCut();
  q('longCut', r, true).then(() => loadQueue());
}, 250);
for (const id of ['longCutOn', 'longCutPlay', 'longCutOver']) $('#' + id).addEventListener('change', sendLongCut);

// ---- what a new state changes in all of this ----
let qWaitSig = '', tlTrig = '';
function timingOnState(prev) {
  if (is12() !== $('#app').classList.contains('clock12')) clockRedraw();
  renderFadeLen();
  showLongCut();
  const wsig = ST.wait ? `${ST.wait.forId}|${ST.wait.until}` : '';
  if (wsig !== qWaitSig) { qWaitSig = wsig; renderQueueRows(); }       // (a wait starts or ends: its strip)
  const trig = [wsig, ST.playing, ST.currentId, ST.queueEnded, ST.qv, ST.schv, ST.loop, ST.shuffle, ST.stopEach, ST.sleep].join('|');
  if (trig !== tlTrig) { tlTrig = trig; tlSoon(); if (!/^\|?$/.test(tlTrig) && prev.currentId !== undefined) qTimesSoon(); }
}

// ================= STARTUP =================
(function init() {
  hydrateIcons();
  applyTheme(S.theme);
  setTextSize(S.textSize);
  applyZoom(false);
  applyShow();
  applyPanels();
  applyLayout();
  tickClock();
  renderFolders(); renderResults(); renderQueue(); showNowPlaying(); showVolume();
  $('#mediaFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mf]'); if (!b) return;
    S.mediaFilter = b.dataset.mf; renderResults(); save();
  });
  if (!KEY) { keyGone(); return; }
  setConn(false);
  connect();
  loadOptions();
  loadSystem();   // for the "Update to …" button in the top bar
  loadFolderDefaults();
})();
