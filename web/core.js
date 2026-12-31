/* BK (Pi) Player — the page in a browser (PC, tablet, phone).
   The pictures and videos play on the TV on the Pi's HDMI port (server/ + mpv). This page holds no player at all:
   every button sends a request to the Pi (see API.md) and everything shown comes from the Pi — the live state over
   /api/events, the lists over /api/q/*.
   Files: core.js (helpers, talking to the Pi, windows, folder picker) · player.js (the player card, the queue)
   · library.js (the picture tiles) · youtube.js · tv.js (Settings › TV screen) · settings.js (Settings) · main.js (start). */
'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMac = isIOS || /Mac/i.test(navigator.platform || '');
// iPhone / iPad zoom into small text boxes when they are tapped; this stops that (pinch-zoom still works there)
if (isIOS) { const m = document.querySelector('meta[name=viewport]'); if (m && !/maximum-scale/.test(m.content)) m.content += ', maximum-scale=1'; }

// ---------------- icons ----------------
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
  // the operator lock's padlock (as on the audio player's page)
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
const icon = (name) => `<i data-icon="${name}">${svg(name)}</i>`;
function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach(el => { if (!el.firstChild) el.innerHTML = svg(el.dataset.icon); });
}
function setIcon(btn, name) { const i = btn.querySelector('i[data-icon]'); if (!i || i.dataset.icon === name) return; i.dataset.icon = name; i.innerHTML = svg(name); }

// a few more for the video player
Object.assign(ICONS, {
  picture: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.7" fill="currentColor"/><path d="M21 16l-5.5-5.5L5 20"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  tv: '<rect x="2.5" y="5" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 18v3"/>',
  black: '<rect x="3" y="4" width="18" height="14" rx="2.5" fill="currentColor"/><path d="M8 21h8" />',
  selectAll: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12l3 3 5-6" stroke-width="2.4"/>',
  rewind: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>',
  sheet: '<path d="M4 6h16M4 12h16M4 18h10"/>',
});

// ---------------- helpers ----------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '0:00';
  s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
// "1:24", "1:02:03" or "84" → seconds (NaN: not a time)
function parseTime(text) {
  const t = String(text || '').trim().replace(',', '.');
  if (!t) return NaN;
  const parts = t.split(':');
  if (parts.length > 3 || parts.some(p => !/^\d+(\.\d+)?$/.test(p))) return NaN;
  return parts.reduce((n, p) => n * 60 + parseFloat(p), 0);
}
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
// shortcut names on a Mac: ⌘ instead of Ctrl
function modKeys(s) {
  if (!isMac) return String(s);
  return String(s).replace(/Ctrl\/⌘/g, '⌘').replace(/Ctrl ?\+ ?/g, '⌘').replace(/\bCtrl\b/g, '⌘');
}
function fmtBytes(n) {
  n = +n; if (!isFinite(n) || n < 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i && n < 10 ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
}
const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
const videosWord = (n) => `${n} video${n === 1 ? '' : 's'}`;
let toastTimer, lastToast = '', lastToastAt = 0;
// the same message from the answer and from the Pi's live messages is shown once
function toast(msg, bad) {
  msg = String(msg || '').trim(); if (!msg) return;
  if (msg === lastToast && Date.now() - lastToastAt < 1800) return;
  lastToast = msg; lastToastAt = Date.now();
  const t = $('#toast'); t.textContent = modKeys(msg); t.classList.toggle('bad', !!bad); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 4500 : 2600);
}
// a picture that can't be loaded (no thumbnail yet, YouTube offline): the picture hides, the icon behind it shows
document.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.classList.add('bad'); }, true);

// ================= THE REMOTE KEY & TALKING TO THE PI =================
// The key comes in the address (?k=KEY, from the QR code or the link); it is remembered in this browser, so the
// page also opens without it. It goes with every request (X-Key header; the live updates and the little
// pictures need it in the address). It is never put anywhere else.
const KEY_LS = 'bkvp-pi-key';
let KEY = '';
// ('bkap-pi-key': the name the phone remote and the audio player's pages keep it under — the same key)
try { KEY = new URLSearchParams(location.search).get('k') || localStorage.getItem(KEY_LS) || localStorage.getItem('bkap-pi-key') || ''; } catch { KEY = new URLSearchParams(location.search).get('k') || ''; }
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
// (with the operator lock on, what changes Settings or the Scheduler is refused with 403 { locked: true }: the PIN is
// asked, and the same request is sent again with the page's unlock token — opt.noPin: only say it is locked)
async function q(name, params = {}, opt = {}) {
  if (typeof opt === 'boolean') opt = { quiet: opt };
  let r;
  try {
    r = await fetch('/api/q/' + name, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Key': KEY, ...lockHeaders() }, body: JSON.stringify(params || {}) });
  } catch {
    if (!opt.quiet) toast('Not connected to the Pi — try again in a moment', true);
    return { ok: false, error: 'offline' };
  }
  if (r.status === 403) {
    let lj = null; try { lj = await r.json(); } catch {}
    if (lj && lj.locked) return lockedAnswer(name, params, opt, lj);
    keyGone(); return { ok: false, error: 'wrong key' };
  }
  lockLeft(r);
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

// ================= THE OPERATOR LOCK (the audio player's: its page, Settings › Operator lock) =================
// While it is on, the Pi refuses what changes Settings or the Scheduler here too, until the PIN was typed. The PIN is
// checked on the Pi; the right PIN gives this page an unlock token, sent with every request (header x-bk-unlock). It lasts
// two minutes after its last use — kept alive while Settings or a Scheduler window is open (lockKeep). The padlock in the
// top bar locks at once. Kept for this tab only (sessionStorage), under the audio page's name: one unlock serves both pages.
// The lock is turned on and off, and its PIN changed, on the audio player's page only.
const LOCK_SS = 'bkap-pi-unlock', LOCK_MS = 120000;
const LOCK = { on: false, token: '', until: 0 };
try { LOCK.token = sessionStorage.getItem(LOCK_SS) || ''; LOCK.until = LOCK.token ? Date.now() + LOCK_MS : 0; } catch {}
const lockHeaders = () => (LOCK.token ? { 'x-bk-unlock': LOCK.token } : {});
const lockIsOpen = () => !LOCK.on || (!!LOCK.token && Date.now() < LOCK.until);
// the Pi says with each answer how long this page's token is still good (a request that changes Settings or the Scheduler,
// and lockKeep while they are open, renew it; nothing else does) — the padlock follows it
function lockLeft(r) {
  const left = r && r.headers ? r.headers.get('x-bk-unlock-left') : null;
  if (left === null || !LOCK.token) return;
  const was = lockIsOpen();
  LOCK.until = Date.now() + Math.max(0, +left || 0);
  if (was !== lockIsOpen()) showLock();
}
function lockKeepToken(token) {
  LOCK.token = String(token || ''); LOCK.until = LOCK.token ? Date.now() + LOCK_MS : 0;
  try { if (LOCK.token) sessionStorage.setItem(LOCK_SS, LOCK.token); else sessionStorage.removeItem(LOCK_SS); } catch {}
}
// a locked request: the PIN is asked, then it is sent again (once)
async function lockedAnswer(name, params, opt, j) {
  const err = j.error || 'Locked — enter the PIN';
  lockKeepToken('');
  LOCK.on = true; showLock();
  if (opt.pinned || opt.noPin) { if (!opt.quiet) toast(err, true); return { ok: false, locked: true, error: err }; }
  if (!(await askPin('change'))) return { ok: false, locked: true, cancelled: true, error: err };
  return q(name, params, { ...opt, pinned: true });
}
// the PIN, asked in the page's question window → true: the right PIN was typed (or the lock was turned off meanwhile)
let pinAsk = null;          // the question while it is open (two locked requests at once: one question)
function askPin(what = 'change') {
  if (pinAsk) return pinAsk;
  const words = what === 'open' ? 'Changes in Settings and the Scheduler are locked. Type the PIN to open them.' : 'Changing this is locked. Type the PIN to go on.';
  pinAsk = (async () => {
    try {
      let note = '';
      for (;;) {
        const pin = await askBox({ title: 'Operator lock', message: note ? `${note} ${words}` : words, ok: 'Unlock', pin: true });
        if (pin === null) return false;                    // (closed without the PIN)
        if (!pin.trim()) continue;
        const r = await q('lockUnlock', { pin: pin.trim() }, { quiet: true, noPin: true });
        if (r && r.ok) { LOCK.on = !!r.token; lockKeepToken(r.token); showLock(); return true; }
        if (keyIsGone) return false;
        note = r && r.error === 'offline' ? 'Not connected to the Pi — try again in a moment.' : r && r.error ? `${r.error}.` : 'Wrong PIN.';
      }
    } finally { pinAsk = null; }
  })();
  return pinAsk;
}
// the padlock, pressed while open: this page is locked again at once
async function lockNow() {
  if (LOCK.token) await q('lockNow', {}, { quiet: true, noPin: true });
  lockKeepToken('');
  showLock(); toast('Locked — changes in Settings and the Scheduler ask for the PIN');
}
// the padlock in the top bar (only while the lock is on), and the line in Settings › What this Pi does
function showLock() {
  const b = $('#lockBtn'), on = LOCK.on, open = lockIsOpen();
  if (b) {
    b.hidden = !on;
    if (on) {
      setIcon(b, open ? 'unlock' : 'lock');
      b.title = open ? 'Operator lock: open now — click to lock' : 'Operator lock: changes in Settings and the Scheduler ask for the PIN — click to unlock';
      b.setAttribute('aria-label', b.title); b.classList.toggle('lock-open', open);
    }
  }
  const n = $('#opLockNote');
  if (n) { n.hidden = !ST.lock; $('#opLockNow').textContent = on ? 'on' : 'off'; }      // (no audio player on this Pi: no lock, no line)
}
async function lockRead() {
  const r = await q('lockState', {}, true);
  if (r && r.ok) { LOCK.on = !!r.on; if (r.open && LOCK.token) LOCK.until = Date.now() + (r.left || LOCK_MS); else if (!r.open && LOCK.token) lockKeepToken(''); }
  showLock();
}
$('#lockBtn').onclick = () => {
  if (lockIsOpen()) { lockNow(); return; }
  askPin('open').then(ok => { if (ok) toast('Unlocked — changes in Settings and the Scheduler go on without the PIN until two minutes after you close them'); });
};
// while Settings or a Scheduler window is open — or files for the TV screen are on their way to the Pi — the token stays
// alive (it ends two minutes after they close)
function lockInUse() {
  if (['#settingsModal', '#schedModal', '#tvSchedModal'].some(id => { const m = $(id); return m && !m.hidden; })) return true;
  return typeof upLots !== 'undefined' && upLots > 0;        // (uploads going on: library.js)
}
setInterval(() => {
  if (!LOCK.on || !LOCK.token || !connected || !lockInUse()) return;
  q('lockKeep', {}, { quiet: true, noPin: true }).then((r) => { if (r && r.ok && r.open === false) { lockKeepToken(''); showLock(); } });
}, 60000);
// the padlock follows the time: open → locked two minutes after the last use
setInterval(() => { if (LOCK.on && !!$('#lockBtn').classList.contains('lock-open') !== lockIsOpen()) showLock(); }, 5000);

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
function setSelect(sel, v) {
  if (!sel || v === undefined || v === null) return;
  v = String(v);
  if ([...sel.options].some(o => o.value === v)) sel.value = v;
}

// ================= WHAT THIS BROWSER REMEMBERS =================
// The theme and a few choices belong to this browser (every computer, tablet or phone can have its own).
// Everything about playing is on the Pi.
const PREF_LS = 'bkvp-pi-page-v1';
const S = {
  theme: 'midnight',
  mediaFilter: 'all',      // library tiles: all | videos | pictures
  uploadDir: '',           // the folder on the Pi files were last uploaded to
  remoteNet: '',           // Settings › Phone…: the address picked for the QR code
  ytWhere: 'end', ytMode: 'stream',
  uiZoom: 'auto', textSize: 1, show: {}, timeMode: 'left',
};
(function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREF_LS) || 'null'); } catch {}
  if (!p || typeof p !== 'object') return;
  if (typeof p.theme === 'string') S.theme = p.theme;
  if (['all', 'videos', 'pictures'].includes(p.mediaFilter)) S.mediaFilter = p.mediaFilter;
  if (typeof p.uploadDir === 'string') S.uploadDir = p.uploadDir;
  if (typeof p.remoteNet === 'string') S.remoteNet = p.remoteNet;
  if (['end', 'next'].includes(p.ytWhere)) S.ytWhere = p.ytWhere;
  if (['stream', 'download', 'save'].includes(p.ytMode)) S.ytMode = p.ytMode;
  if (typeof p.uiZoom === 'string') S.uiZoom = p.uiZoom;                      // Settings › Display
  if ([0.9, 1, 1.15, 1.3, 1.5].includes(+p.textSize)) S.textSize = +p.textSize;
  if (p.show && typeof p.show === 'object') S.show = p.show;                  // Settings › Show / hide (false: hidden)
  if (['left', 'both', 'total'].includes(p.timeMode)) S.timeMode = p.timeMode;  // Settings › Playback › Times
  if (p.libView && typeof p.libView === 'object') S.libView = p.libView;     // the Library's chosen folder / list
  if (p.split && typeof p.split === 'object') S.split = p.split;             // the Video player's block sizes (split.js)
})();
function saveNow() { try { localStorage.setItem(PREF_LS, JSON.stringify(S)); } catch {} }
const save = debounce(saveNow, 300);

// ================= THEME =================
const THEME_BG = { midnight: '#0b0d12', studio: '#111111', serene: '#e8eefc', 'serene-dark': '#161a2b' };
function applyTheme(t) {
  if (!THEME_BG[t]) t = 'midnight';
  S.theme = t;
  const app = $('#app');
  [...app.classList].filter(c => c.startsWith('theme-')).forEach(c => app.classList.remove(c));
  app.classList.add('theme-' + t);
  $('#themeSelect').value = t;
  $$('#themeCards button').forEach(b => b.classList.toggle('on', b.dataset.theme === t));
  document.documentElement.style.background = document.body.style.background = THEME_BG[t];
  const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = THEME_BG[t];
  save();
}

// ================= WHAT THE PI SAYS =================
let ST = { q: {}, tv: null };   // the live state: { q, sv, lv, tv, clockWait, netPending }
let stAt = 0;                   // performance.now() when it came
const seen = { qv: null, lv: null, sv: null, hv: null };   // change counters already read (hv: Favourites / Recently / Most played)
let connected = false, es = null, reconnectTimer = null, startedAt = Date.now();

// ================= WINDOWS INSIDE THE PAGE (dialogs) =================
const modalHooks = new Map();   // modal → what to do when it closes
const modalFrom = new Map();    // modal → the element that had the focus (it gets it back)
function openModal(id) {
  const m = typeof id === 'string' ? $(id) : id;
  m.parentElement.appendChild(m);       // the newest one comes to the front
  modalFrom.set(m, document.activeElement);
  m.hidden = false;
  setTimeout(() => { const d = m.querySelector('.dialog'); if (d && !d.contains(document.activeElement)) (d.querySelector('.dlg-body input:not([type=hidden]):not([type=checkbox]), .dlg-body select, .dlg-body .primary, .dlg-body button') || d.querySelector('button') || d).focus?.(); }, 40);
}
function closeModal(m) {
  if (!m || m.hidden) return;
  m.hidden = true;
  const h = modalHooks.get(m); if (h) { modalHooks.delete(m); h(); }
  const f = modalFrom.get(m); modalFrom.delete(m);
  if (f && f.isConnected && f.focus) try { f.focus(); } catch {}
}
const topModal = () => [...document.querySelectorAll('.modal')].filter(m => !m.hidden).pop() || null;
document.querySelectorAll('.modal').forEach(m => {
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModal(m); });
});
// Tab stays inside the open window
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const m = topModal(); if (!m) return;
  const f = $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary', m).filter(x => x.offsetParent !== null);
  if (!f.length) return;
  if (!m.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); return; }
  if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
});

// ---- are you sure? ----
// the heading: the app's name, "BK (Pi) Player", on every screen
function confirmBox({ message, detail = '', ok = 'OK', cancel = 'Cancel', danger = false, title = 'BK (Pi) Player' }) {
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
    setTimeout(() => okBtn.focus(), 60);
  });
}
// ---- a question with one text box (a start point) → the text, or null ----
// (pin: a PIN — dots, the number keys on a phone, 8 digits at most)
function askBox({ title, message = '', value = '', ok = 'OK', placeholder = '', pin = false }) {
  return new Promise((resolve) => {
    const m = $('#askModal');
    closeModal(m);
    $('#askTitle').textContent = title;
    $('#askMsg').textContent = message; $('#askMsg').hidden = !message;
    const inp = $('#askInput'); inp.value = value; inp.placeholder = placeholder;
    inp.type = pin ? 'password' : 'text'; inp.inputMode = pin ? 'numeric' : ''; inp.maxLength = pin ? 8 : 524288;
    $('#askOk').textContent = ok;
    let answer = null;
    const done = () => { answer = inp.value; closeModal(m); };
    $('#askOk').onclick = done;
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } };
    modalHooks.set(m, () => resolve(answer));
    openModal(m);
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
  });
}

// ================= MENUS (tap a tile or a row; on a phone they come up from the bottom) =================
const ctxEl = $('#ctxMenu'), ctxBack = $('#ctxBack');
let ctxItems = [], menuFrom = null;
function hideMenu() { if (ctxEl.hidden) return; ctxEl.hidden = true; ctxBack.hidden = true; if (menuFrom && menuFrom.isConnected) try { menuFrom.focus({ preventScroll: true }); } catch {} menuFrom = null; }
function showMenu(anchor, list, title) {
  ctxItems = list.filter(Boolean);
  ctxEl.innerHTML = (title ? `<div class="ctx-title">${esc(title)}</div>` : '') + ctxItems.map((it, k) => it === '-' ? '<div class="ctx-sep"></div>' :
    `<button type="button" data-k="${k}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}>${icon(it.icon || 'dot')}<span>${esc(modKeys(it.label))}</span></button>`).join('');
  menuFrom = anchor && anchor.focus ? anchor : null;
  ctxBack.hidden = false; ctxEl.hidden = false;
  ctxEl.style.left = '0px'; ctxEl.style.top = '0px';
  if (!matchMedia('(max-width: 600px)').matches && anchor && anchor.getBoundingClientRect) {
    const a = anchor.getBoundingClientRect(), r = ctxEl.getBoundingClientRect();
    const below = a.bottom + 4 + r.height <= innerHeight - 6;
    ctxEl.style.left = Math.max(6, Math.min(a.left, innerWidth - r.width - 6)) + 'px';
    ctxEl.style.top = Math.max(6, below ? a.bottom + 4 : a.top - r.height - 4) + 'px';
  } else { ctxEl.style.left = ''; ctxEl.style.top = ''; }
  (ctxEl.querySelector('button:not(:disabled)'))?.focus();
}
ctxEl.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-k]'); if (!b) return;
  const it = ctxItems[+b.dataset.k]; hideMenu(); it.action();
});
ctxBack.addEventListener('click', hideMenu);
ctxEl.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const b = $$('button:not(:disabled)', ctxEl), i = b.indexOf(document.activeElement);
  if (!b.length) return;
  e.preventDefault(); b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length].focus();
});
window.addEventListener('resize', hideMenu);
window.addEventListener('blur', hideMenu);

// ================= LIVE CONNECTION TO THE PI =================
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
let appVersion = '';
// what the profile has on (everything, until the Pi has said)
const feat = (k) => !ST.features || ST.features[k] !== false;
function onState(s) {
  if (!s || typeof s !== 'object') return;
  const prev = ST;
  ST = { ...s, q: s.q || {}, tv: s.tv || null }; stAt = performance.now();
  if (profSig(ST) !== profSeen) { profSeen = profSig(ST); profileChanged(); }
  if (ST.timesV !== prev.timesV && typeof loadProfile === 'function') loadProfile();      // the timed changes on Home and in Settings
  if (ST.name !== prev.name && typeof showName === 'function') showName();
  // the operator lock was turned on / off (on the audio player's page), or the profile got / lost it: the padlock follows
  if (!!(ST.lock && ST.lock.on) !== LOCK.on || !ST.lock !== !prev.lock) { LOCK.on = !!(ST.lock && ST.lock.on); if (!LOCK.on) lockKeepToken(''); showLock(); }
  keyBar();
  if (ST.q.qv !== seen.qv && feat('video')) loadQueue();
  if (ST.lv !== seen.lv && feat('video')) loadLibrary();
  else if (ST.q.hv !== undefined && ST.q.hv !== seen.hv && feat('video')) loadColls();
  if (ST.sv !== seen.sv) { if (!$('#settingsModal').hidden) loadStorage(); else seen.sv = ST.sv; }
  renderPlayer(prev.q || {});
  renderQueueState(prev.q || {});
  renderChrome();
  clockBar();
  netKeepCheck();
  tvState();
  if (typeof ytStreamSync === 'function') ytStreamSync();
  if (typeof piClockState === 'function') piClockState();  // the Pi's clock in the top bar (display.js)  // Settings › YouTube › Streaming quality on the TV (youtube.js)
  if (typeof schedState === 'function') schedState();     // Scheduler, Coming up, sleep timer, Undo (sched.js)
  if (typeof renderPd === 'function') renderPd();         // a new pendrive (library.js)
}
// the clock: moves the progress bar and the times between the Pi's updates
setInterval(() => { if (connected && ST.q.playing) updateTime(); }, 250);


// ================= CHOOSE A FOLDER ON THE PI =================
// Places (the Pi's videos folder, pendrives, NAS) → click into subfolders → "New folder" → "Use this folder"
let pick = null;   // { resolve, path, parent, places }
const placeIcon = (k) => (k === 'usb' ? 'usb' : k === 'nas' ? 'nas' : 'video');
// files: choose files instead of a folder (click them to tick them) → resolves with [{ path, name }]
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
  $('#pickPlaces').innerHTML = pick.places.map((p, i) => `<button data-pi="${i}" class="${p === owner ? 'on' : ''}" title="${esc(p.path)}">${icon(placeIcon(p.kind))}<span>${esc(p.kind === 'music' ? 'Videos on the Pi' : p.name)}</span></button>`).join('');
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
      <span class="ficon pick-tick">${icon(me.chosen.has(f.path) ? 'check' : 'video')}</span><div class="t"><div>${esc(f.name)}</div></div>
    </div>`).join('')
    : `<div class="empty">${me.files ? 'No videos, pictures or folders here.' : 'No folders inside — this one can be used as it is.'}</div>`;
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
  f.querySelector('.pick-tick').innerHTML = icon(on ? 'check' : 'video');
  pickShowChosen();
});
$('#pickUp').onclick = () => { if (pick?.parent) pickGo(pick.parent); };
$('#pickOk').onclick = () => {
  if (!pick || !pick.path) { toast('Choose a place first'); return; }
  if (pick.files && !pick.chosen.size) { toast('Click the files to choose them'); return; }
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
