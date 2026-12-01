/* The five modes of the TV screen: Home (big tiles), the mode bar, the screens (#player, #pictures, #videos, #youtube, #slideshow),
   the "TV is off" strip and the "the TV is in another mode now" bar. Picking a mode switches the TV at once and opens its screen. */
'use strict';
Object.assign(ICONS, {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-6h4v6"/>',
  slides: '<rect x="6" y="3.5" width="15" height="11" rx="2"/><path d="M3 8v10a2 2 0 0 0 2 2h12"/><circle cx="11" cy="8" r="1.4" fill="currentColor"/><path d="M21 12l-4-3.5L9 14.5"/>',
  player: '<rect x="2.5" y="4.5" width="19" height="12.5" rx="2.5"/><path d="M10 8.5v4.5l4-2.25z" fill="currentColor"/><path d="M8 20.5h8"/>',
  loopvideo: '<rect x="2.5" y="5" width="12" height="11" rx="2.2"/><path d="M14.5 9.2 20 6.5v8l-5.5-2.7z"/><path d="M5 19.5h9M12 17.5l2 2-2 2" stroke-width="1.8"/>',
});
const MODES = [
  { id: 'queue', route: 'player', label: 'Player', short: 'Player', icon: 'player', blurb: 'Videos, pictures and YouTube links in a queue' },
  { id: 'pictures', route: 'pictures', label: 'Pictures', short: 'Pictures', icon: 'picture' },
  { id: 'videos', route: 'videos', label: 'Videos (loop)', short: 'Videos', icon: 'loopvideo' },
  { id: 'youtube', route: 'youtube', label: 'YouTube link', short: 'YouTube', icon: 'yt' },
  { id: 'slideshow', route: 'slideshow', label: 'Slideshow', short: 'Slideshow', icon: 'slides' },
];
const modeById = (id) => MODES.find(m => m.id === id) || null;
const modeByRoute = (r) => MODES.find(m => m.route === r) || null;
let ROUTE = 'home';
const modeScreen = () => ROUTE !== 'home' && ROUTE !== 'player';

// ---- routes (the address' #part: the back button works) ----
function routeFromHash() { const h = location.hash.replace(/^#/, ''); return modeByRoute(h) ? h : 'home'; }
function go(route) { if (location.hash === '#' + route) showRoute(); else location.hash = route; }
function showRoute() {
  ROUTE = routeFromHash();
  const m = modeByRoute(ROUTE);
  $('#homeView').hidden = ROUTE !== 'home';
  $('#page').hidden = ROUTE !== 'player';
  $('#modeView').hidden = !modeScreen();
  $('#modeBar').hidden = ROUTE === 'home';
  document.title = m ? `${m.label} — BK Video Player (PI)` : 'BK Video Player (PI)';
  extDismissed = '';
  hideMenu();
  renderModeBar(); renderChrome();
  if (modeScreen() && TV) drawTv(TV, $('#modeBox'), ROUTE);
  else if (modeScreen()) $('#modeBox').innerHTML = '<div class="sub">Reading…</div>';
  const v = ROUTE === 'home' ? $('#homeView') : ROUTE === 'player' ? $('#page') : $('#modeView');
  v.scrollTop = 0;
  if (ROUTE === 'player') { renderPlayer(); renderLibrary(); renderQueue(); }
}
window.addEventListener('hashchange', showRoute);
// ---- never take the TV from what it shows without asking ----
// "something is on the TV": a queue item (also a picture), a picture / video of the Pictures / Videos modes, a YouTube link, a slideshow.
// Not content: the default screen, the start screen, a black screen, TV off, a stopped queue.
function tvBusy() {
  const tv = ST.tv; if (!tv || !tv.on || !tv.shown) return null;
  const w = tv.what, n = tv.name || '';
  const slides = TV && TV.slides ? TV.slides.length : 0;
  if (tv.mode === 'queue' && w === 'queue') return `Player — ${n || 'the queue'}`;
  if (tv.mode === 'pictures' && (w === 'today' || w === 'image') && !tv.video) return `Pictures — ${n || 'a picture'}`;
  if (tv.mode === 'videos' && tv.video && w !== 'blank') return `Videos (loop) — ${n || 'a video'}`;
  if (tv.mode === 'youtube' && tv.youtube) return `YouTube — ${(TV && TV.ytTitle) || n || (tv.link || '').replace(/^https?:\/\/(www\.)?/, '') || 'a link'}`;
  if (tv.mode === 'slideshow' && tv.slideshow) return `Slideshow — ${slides ? slides + ' picture' + (slides === 1 ? '' : 's') : 'running'}`;
  return null;
}
// the one question: → 'switch' | 'look' | 'cancel'
function tvAsk({ busy, target, look }) {
  return new Promise((resolve) => {
    const m = $('#guardModal');
    closeModal(m);
    $('#guardWhat').textContent = busy;
    $('#guardQ').textContent = `Switch the TV to ${target}?`;
    $('#guardLook').hidden = !look;
    let ans = 'cancel';
    $('#guardSwitch').onclick = () => { ans = 'switch'; closeModal(m); };
    $('#guardLook').onclick = () => { ans = 'look'; closeModal(m); };
    modalHooks.set(m, () => resolve(ans));
    openModal(m);
    setTimeout(() => ($('#guardLook').hidden ? $('#guardCancel') : $('#guardLook')).focus(), 90);   // (the safe answer has the focus)
  });
}
// → 'same' (the TV is in that mode) · 'switch' (nothing is on the TV, or the user agreed) · 'look' · 'cancel'
async function guardTv(id, { look = false, label = '' } = {}) {
  const tv = ST.tv;
  if (id && tv && tv.on && tv.mode === id) return 'same';
  const busy = tvBusy();
  if (!busy) return 'switch';
  return tvAsk({ busy, target: label || modeById(id).label, look });
}
// before anything that puts this mode on the TV: true when the TV is (now) in the mode, false when the user said no
async function ensureMode(id) {
  const a = await guardTv(id);
  if (a === 'cancel') return false;
  if (a === 'switch') { const r = await switchTv(id); if (r.ok === false) return false; }
  return true;
}
// the TV changes to a mode, and its screen opens at once
async function switchTv(id) {
  const r = id === 'queue' ? await q('useQueue', {}, true) : await q('tvSet', { enabled: true, mode: id }, true);
  if (r.ok === false && r.error) toast(r.error, true);
  loadTv();
  return r;
}
async function chooseMode(id) {
  const m = modeById(id); if (!m) return;
  const a = await guardTv(id, { look: true });
  if (a === 'cancel') return;
  go(m.route);                                    // 'look': the screen opens, the TV is not touched
  if (a === 'switch') switchTv(id);
}

// ---- the mode bar ----
function renderModeBar() {
  const cur = modeByRoute(ROUTE), live = ST.tv && ST.tv.on ? ST.tv.mode : '';
  $('#modeBar').innerHTML = `<button type="button" class="home-btn" data-home="1" title="Home — choose another mode" aria-label="Home">${icon('home')}</button>` +
    MODES.map(m => `<button type="button" data-mode="${m.id}" class="${cur && cur.id === m.id ? 'on' : ''}${live === m.id ? ' live' : ''}"${cur && cur.id === m.id ? ' aria-current="page"' : ''} title="${esc(m.label)}">${icon(m.icon)}<span>${esc(m.short)}</span></button>`).join('');
  const on = $('#modeBar button.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
}
$('#modeBar').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.home) { go('home'); return; }
  const cur = modeByRoute(ROUTE);
  if (cur && cur.id === b.dataset.mode) { ensureMode(cur.id); return; }
  chooseMode(b.dataset.mode);
});

// ---- the TV is off · the TV is in another mode ----
let extDismissed = '';
function renderChrome() {
  const tv = ST.tv;
  $('#offBar').hidden = !(tv && !tv.on);
  // another mode than this screen's (never moves the page by itself)
  const cur = modeByRoute(ROUTE), bar = $('#extBar');
  const key = cur && tv ? ROUTE + '|' + tv.mode : '';
  const differs = !!(cur && tv && tv.on && tv.mode !== cur.id && modeById(tv.mode));
  const busy = differs ? tvBusy() : null;
  // something is on the TV and this screen is another mode: browsing only (state-driven: it goes when the TV stops or changes)
  $('#browseBar').hidden = !busy;
  if (busy) $('#browseText').innerHTML = `The TV is still showing <b>${esc(busy)}</b>`;
  const show = differs && !busy && extDismissed !== key;
  bar.hidden = !show;
  if (show) {
    const other = modeById(tv.mode);
    $('#extText').innerHTML = `The TV is in <b>${esc(other.label)}</b> mode now.`;
    $('#extSwitch').textContent = `Switch TV to ${cur.short}`;
    $('#extOpen').textContent = `Open ${other.short}`;
    bar.dataset.key = key; bar.dataset.other = other.route; bar.dataset.cur = cur.id;
  }
  if (!$('#modeBar').hidden) {            // which mode the TV is in: a dot on its tab
    const live = tv && tv.on ? tv.mode : '';
    $$('#modeBar [data-mode]').forEach(b => b.classList.toggle('live', b.dataset.mode === live));
  }
  if (ROUTE === 'home') renderHome();
}
$('#offBtn').onclick = async () => { const r = await q('tvSet', { enabled: true }, true); if (r.ok === false) toast(r.error || 'Could not turn the TV screen on', true); loadTv(); };
$('#extSwitch').onclick = () => ensureMode($('#extBar').dataset.cur);
$('#browseBack').onclick = () => { const m = modeById(ST.tv && ST.tv.mode); if (m) go(m.route); };
$('#extOpen').onclick = () => go($('#extBar').dataset.other);
$('#extX').onclick = () => { extDismissed = $('#extBar').dataset.key; renderChrome(); };

// ---- Home: five big tiles, each with one live line ----
function modeStatus(id) {
  const s = ST.q || {}, t = TV;
  if (id === 'queue') {
    const n = s.count || 0, cur = qPlaying() ? curItem() : null;
    return `Queue · ${items(n)}${cur ? ' · playing ' + cur.name : ''}`;
  }
  if (!t) return 'Reading…';
  if (id === 'pictures') {
    if (t.hold && t.hold.what === 'image' && t.hold.name) return `Showing ${t.hold.name} (until midnight)`;
    const today = (t.days || [])[0];
    if (today && today.name) return `Today: ${today.name}`;
    return t.defaultFile ? `Default picture: ${t.defaultFile}` : 'No pictures yet';
  }
  if (id === 'videos') {
    if (t.videoToday) return `Today: ${t.videoToday}`;
    return t.defaultVideoFile ? `Default video: ${t.defaultVideoFile}` : 'No videos yet';
  }
  if (id === 'youtube') return t.ytLink ? (t.ytTitle || t.ytLink.replace(/^https?:\/\/(www\.)?/, '')) : 'Not set';
  if (id === 'slideshow') { const n = (t.slides || []).length; return `${n} picture${n === 1 ? '' : 's'}${t.slideMusic ? ' · ♪ ' + t.slideMusic : ''}`; }
  return '';
}
let homeSig = '';
function renderHome() {
  if (ROUTE !== 'home') return;
  const tv = ST.tv, live = tv && tv.on ? tv.mode : '';
  const tile = (m, cls) => `<button type="button" class="mode-tile ${cls}${live === m.id ? ' active' : ''}" data-mode="${m.id}">
      ${live === m.id ? '<span class="badge">Active</span>' : ''}
      <span class="mt-ic">${icon(m.icon)}</span>
      <span class="mt-t"><span class="mt-name">${esc(m.label)}</span>${m.blurb ? `<span class="mt-blurb">${esc(m.blurb)}</span>` : ''}<span class="mt-status">${esc(modeStatus(m.id))}</span></span>
    </button>`;
  const html = tile(MODES[0], 'wide') + `<div class="tile-grid">${MODES.slice(1).map(m => tile(m, '')).join('')}</div>`;
  if (html === homeSig) return;
  homeSig = html;
  $('#homeTiles').innerHTML = html;
}
$('#homeTiles').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) chooseMode(b.dataset.mode); });

// ---- start: always on Home ----
history.replaceState(null, '', location.pathname + location.search + '#home');
