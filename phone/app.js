// BK (Pi) Player on the Raspberry Pi — phone / tablet remote (served at /phone/)
// The Pi pushes its state live (/api/events: state, toast, yt); lists and actions go through POST /api/q/NAME.
// One column, top to bottom: NOW · UP NEXT · ADD (library, YouTube) · TV SCREEN · footer.
(() => {
  'use strict';
  // the key from the link / QR code; remembered in this browser (shared with the full page at /), so the page also opens without it
  const KEY_LS = 'bkap-pi-key';
  const K = (() => {
    let k = new URLSearchParams(location.search).get('k') || '';
    // ('bkvp-pi-key': the name the full page at / keeps it under)
    try { if (k) localStorage.setItem(KEY_LS, k); else k = localStorage.getItem(KEY_LS) || localStorage.getItem('bkvp-pi-key') || ''; } catch {}
    return k;
  })();
  const KQ = encodeURIComponent(K);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };

  // ---------------- icons ----------------
  const ICON = {
    play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z" fill="currentColor" stroke="none"/>',
    prev: '<path d="M18 5v14L8 12z" fill="currentColor" stroke="none"/><path d="M6 5v14"/>',
    next: '<path d="M6 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M18 5v14"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
    black: '<rect x="3" y="4" width="18" height="13" rx="2" fill="currentColor" stroke="none"/><path d="M8 21h8"/>',
    shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
    repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
    repeat1: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M10.6 10.2 12.4 9v6.2" stroke-width="2.4"/>',
    stopAfter: '<path d="M5 5v14l9-7z" fill="currentColor" stroke="none"/><rect x="16" y="5" width="3" height="14" rx="1" fill="currentColor" stroke="none"/>',
    back10: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/><text x="13" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
    fwd10: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/><text x="11" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
    vol: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M17 9l5 6M22 9l-5 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    playNext: '<path d="M4 6h10M4 12h10M4 18h6"/><path d="M15 15l5 3-5 3z" fill="currentColor" stroke="none"/>',
    bottom: '<path d="M5 20h14M12 4v12M7 11l5 5 5-5"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    video: '<rect x="3" y="5" width="15" height="14" rx="2"/><path d="M18 10l4-2v8l-4-2z"/>',
    picture: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
    yt: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/>',
    home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-6h4v6"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    slides: '<rect x="6" y="3.5" width="15" height="11" rx="2"/><path d="M3 8v10a2 2 0 0 0 2 2h12"/><circle cx="11" cy="8" r="1.4" fill="currentColor"/><path d="M21 12l-4-3.5L9 14.5"/>',
    player: '<rect x="2.5" y="4.5" width="19" height="12.5" rx="2.5"/><path d="M10 8.5v4.5l4-2.25z" fill="currentColor"/><path d="M8 20.5h8"/>',
    loopvideo: '<rect x="2.5" y="5" width="12" height="11" rx="2.2"/><path d="M14.5 9.2 20 6.5v8l-5.5-2.7z"/><path d="M5 19.5h9M12 17.5l2 2-2 2" stroke-width="1.8"/>',
    audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    tv: '<rect x="2.5" y="6" width="19" height="13" rx="2"/><path d="M8.5 2.5 12 6l3.5-3.5M8 22h8"/>',
  };
  const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n] || ''}</svg>`;

  // ---------------- look: the player's four themes ----------------
  const THEMES = { midnight: '#0b0d12', studio: '#111111', serene: '#e8eefc', 'serene-dark': '#161a2b' };
  const THEME_LS = 'bkvp-phone-theme';
  function applyTheme(t) {
    if (!THEMES[t]) t = 'midnight';
    document.body.className = document.body.className.split(/\s+/).filter((c) => c && !c.startsWith('theme-')).concat('theme-' + t).join(' ');
    $('#theme').value = t;
    const m = $('meta[name=theme-color]'); if (m) m.content = THEMES[t];
  }
  (() => {
    let t = store.get(THEME_LS);
    if (!THEMES[t]) { try { t = JSON.parse(store.get('bkvp-pi-page-v1') || '{}').theme; } catch { t = ''; } }   // the full page's choice
    if (!THEMES[t]) { try { t = JSON.parse(store.get('bkap-pi-page-v1') || '{}').theme; } catch { t = ''; } }   // (the audio player's page)
    applyTheme(t);
    $('#theme').addEventListener('change', (e) => { store.set(THEME_LS, e.target.value); applyTheme(e.target.value); });
  })();

  // ---------------- talking to the player ----------------
  let toastTimer, lastToast = '', lastToastAt = 0;
  function toast(msg, bad) {
    if (!msg) return;
    // the same message in the answer and in the Pi's live messages is shown once
    if (msg === lastToast && Date.now() - lastToastAt < 1800) return;
    lastToast = msg; lastToastAt = Date.now();
    const t = $('#toast');
    t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }
  // the operator lock (the audio player's: its full page, Settings › Operator lock): while it is on, the Pi refuses what
  // changes Settings or the Scheduler — here: the TV's mode, its YouTube link and quality — with 403 { locked: true }. The PIN
  // is asked, then the request is sent again with the unlock token (header x-bk-unlock; it lasts two minutes after its last
  // use). Kept for this tab only, under the audio pages' name: one unlock serves them all.
  const UNLOCK_SS = 'bkap-pi-unlock';
  let unlock = ''; try { unlock = sessionStorage.getItem(UNLOCK_SS) || ''; } catch {}
  const setUnlock = (t) => { unlock = String(t || ''); try { if (unlock) sessionStorage.setItem(UNLOCK_SS, unlock); else sessionStorage.removeItem(UNLOCK_SS); } catch {} };
  async function q(name, params = {}, quiet = false, pinned = false) {
    try {
      const r = await fetch(`/api/q/${name}?k=${KQ}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(unlock ? { 'x-bk-unlock': unlock } : {}) }, body: JSON.stringify(params) });
      if (r.status === 403) {
        let lj = null; try { lj = await r.json(); } catch {}
        if (lj && lj.locked) {                       // (locked, not a wrong key)
          setUnlock('');
          if (!pinned && name !== 'lockUnlock' && await askPin()) return q(name, params, quiet, true);
          if (!quiet) toast(lj.error || 'Locked — enter the PIN', true);
          return { ok: false, locked: true, error: lj.error || 'Locked — enter the PIN' };
        }
        keyGone(); return { ok: false };
      }
      const j = await r.json();
      if (!quiet) { if (j.msg) toast(j.msg, j.ok === false); else if (j.ok === false && j.error) toast(j.error, true); }
      return j;
    } catch {
      if (!quiet) toast('Not connected to BK (Pi) Player on the Pi', true);
      return { ok: false, error: 'Not connected to BK (Pi) Player on the Pi' };
    }
  }
  const cmd = (name, arg) => q('cmd', { name, arg }, true);
  // the PIN, asked in the action sheet (checked on the Pi: lockUnlock → the unlock token) → true: the right PIN was typed
  let pinWait = null;
  function askPin() {
    if (pinWait) return pinWait.promise;
    let resolve; const promise = new Promise((res) => { resolve = res; });
    sheet('Operator lock', [{ html: `<div class="pin-form"><input id="pinIn" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="PIN" aria-label="PIN"><button type="button" class="btn primary" id="pinGo">Unlock</button></div><div class="sheet-sub pin-note" id="pinNote" role="alert"></div>` }],
      'This is locked on the player. Type the PIN to go on.');
    pinWait = { resolve, promise };
    setTimeout(() => $('#pinIn')?.focus(), 60);
    return promise;
  }
  function pinDone(ok) { const p = pinWait; pinWait = null; closeSheet(); if (p) p.resolve(!!ok); }
  async function pinTry() {
    const pin = ($('#pinIn')?.value || '').trim(); if (!pin) return;
    const r = await q('lockUnlock', { pin }, true);
    if (!pinWait) return;                            // (the sheet was closed meanwhile)
    if (r && r.ok) { setUnlock(r.token); pinDone(true); return; }      // (ok without a token: the lock was turned off meanwhile)
    $('#pinIn').value = ''; $('#pinNote').textContent = (r && r.error) || 'Wrong PIN.'; $('#pinIn').focus();
  }
  document.addEventListener('click', (e) => { if (e.target.closest('#pinGo')) pinTry(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'pinIn') { e.preventDefault(); pinTry(); } });
  function keyGone() { $('#gone').hidden = false; try { es && es.close(); } catch {} setTimeout(() => $('#keyIn')?.focus(), 50); }
  const thumbUrl = (p) => `/api/thumb?k=${KQ}&path=${encodeURIComponent(p)}`;
  const ytPic = (id) => (/^[\w-]{11}$/.test(String(id || '')) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '');
  const ytId = (link) => (/[?&]v=([\w-]{11})/.exec(String(link || '')) || /youtu\.be\/([\w-]{11})/.exec(String(link || '')) || [])[1] || '';
  // a small picture with an icon behind it (the icon stays when the picture cannot be loaded)
  const thumb = (url, icon, len) => `<span class="thumb">${ic(icon)}${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">` : ''}${len ? `<span class="len">${fmt(len)}</span>` : ''}</span>`;
  document.addEventListener('error', (e) => { const i = e.target; if (i && i.tagName === 'IMG' && i.closest('.thumb')) i.remove(); }, true);   // icon fallback (404)

  // ---------------- live state ----------------
  let st = {}, stAt = 0, es = null, connected = false, ROUTE = 'home';
  const seen = { qv: -1, lv: -1, tvSig: '', prof: '' };
  function setConn(ok) {
    connected = ok;
    const c = $('#conn');
    c.classList.toggle('off', !ok); c.title = ok ? 'Connected' : 'Not connected'; c.setAttribute('aria-label', c.title);
    $('#banner').hidden = ok;
    if (!ok) renderNow();
  }
  // a page left (the audio player's remote opened, Back), or put in the background, lets go of its live updates and takes
  // them again when it is shown: a phone keeps only 6 connections to one server — the pages kept for the Back button
  // holding theirs made the next page wait for a free one after 2–3 switches (it looked frozen)
  let livePaused = false, pollTimer = 0;
  function pauseLive() { if (livePaused) return; livePaused = true; const s = es; es = null; try { s && s.close(); } catch {} }
  function resumeLive() { if (!livePaused) return; livePaused = false; connect(); }
  window.addEventListener('pagehide', pauseLive);
  window.addEventListener('pageshow', (e) => { if (e.persisted) resumeLive(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseLive(); else resumeLive(); });
  function connect() {
    if (livePaused || $('#gone').hidden === false) return;
    if (!window.EventSource) { poll(); if (!pollTimer) pollTimer = setInterval(poll, 1000); return; }
    try { es && es.close(); } catch {}
    const src = es = new EventSource(`/api/events?k=${KQ}`);
    src.addEventListener('state', (e) => { try { onState(JSON.parse(e.data)); } catch {} setConn(true); });
    // messages from the Pi ("Added 3 items…"), also for what other pages do
    src.addEventListener('toast', (e) => { try { const t = JSON.parse(e.data); toast(t.msg, !!t.error); } catch {} });
    src.addEventListener('yt', (e) => { try { onYtJob(JSON.parse(e.data)); } catch {} });
    src.onopen = () => setConn(true);
    src.onerror = () => {
      if (es !== src) return;
      setConn(false);
      if (src.readyState === 2) {              // closed for good (e.g. the player restarted): check the key, try again
        fetch(`/api/status?k=${KQ}`).then((r) => { if (r.status === 403) keyGone(); else setTimeout(connect, 2000); }, () => setTimeout(connect, 3000));
      }
    };
  }
  async function poll() {   // old browsers without live updates
    try { const r = await fetch(`/api/status?k=${KQ}`); if (r.status === 403) return keyGone(); onState(await r.json()); setConn(true); } catch { setConn(false); }
  }
  // ---- what this Pi does (Settings › What this Pi does, in the full page): the server says which tiles / parts are on ----
  const ALL_TILES = ['audio', 'video', 'pictures', 'videos', 'youtube', 'slideshow'];
  let gotState = false;
  const tileIds = () => (Array.isArray(st.tiles) ? st.tiles.map((t) => t.id) : ALL_TILES);
  const tileOn = (id) => tileIds().includes(id);
  const feat = () => st.features || { audio: true, video: true, display: true, youtube: true };
  const hasTv = () => feat().video || feat().display;
  const profSig = () => [st.profile, tileIds().join(','), st.direct || '', JSON.stringify(feat())].join('|');
  function onState(s) {
    st = s || {}; stAt = performance.now(); gotState = true;
    if (profSig() !== seen.prof) { seen.prof = profSig(); applyProfile(); }      // first state, or the profile changed
    const t = st.tv || {}, sig = [t.on, t.mode, t.mute, t.v, t.link].join('|');
    if (sig !== seen.tvSig) { seen.tvSig = sig; if (hasTv()) loadTvInfo(); }
    if (feat().video && st.q && st.q.qv !== seen.qv) loadQueue(); else markCurrent();
    if (st.lv !== undefined && st.lv !== seen.lv) { const first = seen.lv < 0; seen.lv = st.lv; if (!first && feat().video) libReload(); }
    renderNow(); renderModes(); clockBanner(); keyBanner();
  }
  const playerTitle = () => (st.name ? `${st.name} — ` : '') + 'BK (Pi) Player';
  const Q = () => st.q || {};
  const curItem = () => (Q().curId && queue.items.find((e) => e.id === Q().curId)) || null;
  const livePos = () => {
    const s = Q(), d = s.dur || 0, run = s.playing && !s.paused && !s.black && s.kind === 'video';
    const p = (s.pos || 0) + (run ? ((performance.now() - stAt) / 1000) * (s.speed || 1) : 0);
    return d ? Math.min(p, d) : p;
  };
  const setRange = (el, frac) => { frac = Math.max(0, Math.min(1, frac || 0)); el.value = String(Math.round(frac * 1000)); el.style.setProperty('--p', (frac * 100).toFixed(2) + '%'); };

  // ---------------- 1. NOW ----------------
  const MODE_WORDS = { pictures: 'pictures', videos: 'a video loop', youtube: 'a YouTube link', slideshow: 'the slideshow', queue: 'the queue' };
  const KIND_WORDS = { video: 'Video', picture: 'Picture', url: 'YouTube' };
  let dragSeek = false, dragVol = false, picKey = '';
  const tvInfo = { volume: 100, mute: false, ytLinks: [], ytLink: '', mode: '' };
  const isMuted = () => (st.tv && st.tv.mute !== undefined ? !!st.tv.mute : !!tvInfo.mute);
  function setPic(el, url) { if (el.dataset.u === url) return; el.dataset.u = url; el.style.backgroundImage = url ? `url("${url}")` : 'none'; }
  // what the TV shows when it is not the queue: the picture, as the full page shows it
  function tvPicUrl(t) {
    if (!t || !t.on) return '';
    const v = t.v;
    if (t.slideshow && t.first) return `/api/tvimg?k=${KQ}&name=${encodeURIComponent(t.first)}&slide=1&v=${v}`;
    if (t.youtube) return ytPic(ytId(t.link));
    if (t.what === 'start' && !t.video) return `/api/tvimg?k=${KQ}&start=1&v=${v}`;
    if (t.name && t.what !== 'blank' && t.what !== 'queue') return `/api/tvimg?k=${KQ}&name=${encodeURIComponent(t.name)}${t.video ? '&video=1' : t.slide ? '&slide=1' : '&prev=1'}&v=${v}`;   // (a slideshow picture shown by hand is in the slideshow's folder)
    return '';
  }
  function itemPic(it) {
    if (!it) return '';
    if (it.yt) return ytPic(it.yt);
    return it.kind === 'url' || it.wait ? '' : thumbUrl(it.path);
  }
  function renderNow() {
    const s = Q(), t = st.tv || null, active = !!s.active, it = curItem();
    let state = '', title = '', sub = '', pic = '', icon = 'tv';
    if (!st.q) { title = connected ? 'Nothing playing' : 'Connecting…'; }
    else if (active) {
      if (!s.curId) { state = 'Stopped'; title = 'Nothing in the queue'; sub = 'Add videos or pictures below'; }
      else {
        state = s.black ? 'Black' : !s.playing ? 'Stopped' : s.paused ? 'Paused' : 'Playing';
        title = it ? it.name : '…';
        const pos = s.index >= 0 ? `${s.index + 1} of ${s.count}` : '';
        sub = [it ? KIND_WORDS[it.kind] : '', pos, !s.playing ? 'press play to start' : ''].filter(Boolean).join(' · ');
        pic = itemPic(it); icon = it && it.kind === 'picture' ? 'picture' : 'video';
      }
    } else {
      state = 'TV screen';
      title = t && !t.on ? 'The TV screen is off' : `The TV is showing ${MODE_WORDS[t && t.mode] || 'its own screen'}`;
      sub = t && t.on && t.name ? t.name : '';
      pic = tvPicUrl(t);
    }
    $('#npState').textContent = state;
    $('#npTitle').textContent = title;
    $('#npSub').textContent = sub;
    setPic($('#npPic'), pic);
    const err = t && t.on && t.error ? t.error : '';
    $('#npErr').hidden = !err; $('#npErr').textContent = err;
    // the buttons
    const running = !!s.playing && !s.paused && !s.black;
    const bp = $('#bPlay');
    bp.innerHTML = ic(running ? 'pause' : 'play'); bp.setAttribute('aria-label', running ? 'Pause' : 'Play');
    const black = $('#bBlack'); black.classList.toggle('on', !!s.black); black.setAttribute('aria-pressed', String(!!s.black)); black.disabled = !s.playing;
    const loop = s.loop || 'off', lb = $('#bLoop');
    lb.querySelector('.ico').innerHTML = ic(loop === 'one' ? 'repeat1' : 'repeat');
    $('#bLoopT').textContent = `Loop ${loop}`; lb.classList.toggle('on', loop !== 'off'); lb.setAttribute('aria-label', `Loop: ${loop}. Tap to change`);
    for (const [id, on] of [['bShuffle', s.shuffle], ['bStopAfter', s.stopAfter]]) { const b = $('#' + id); b.classList.toggle('on', !!on); b.setAttribute('aria-pressed', String(!!on)); }
    if (s.speed && document.activeElement !== $('#speed')) $('#speed').value = String(s.speed);
    // the TV's sound
    const muted = isMuted(), vol = Math.round((st.tv && Number.isFinite(st.tv.volume) ? st.tv.volume : tvInfo.volume) ?? 100);   // (the live state has it: set on another page, it shows here at once)
    if (!dragVol) { $('#vol').value = String(vol); $('#vol').style.setProperty('--p', (muted ? 0 : vol) + '%'); $('#volNum').textContent = muted ? 'off' : String(vol); }
    $('#bMute').innerHTML = ic(muted || vol === 0 ? 'mute' : 'vol');
    $('#bMute').setAttribute('aria-pressed', String(muted)); $('#bMute').setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    const sn = t && t.on ? (t.sound === false ? 'No sound: choose the TV’s sound card in Settings' : t.soundNote || '') : '';
    $('#soundNote').hidden = !sn; $('#soundNote').textContent = sn;
    if (ROUTE === 'player') document.title = playerTitle();
    tick();
  }
  function tick() {
    const s = Q(), d = s.dur || 0, vid = s.active && s.playing && !s.black && s.kind === 'video';
    const seek = $('#seek');
    seek.disabled = !(vid && d > 0);
    if (seek.disabled) dragSeek = false;      // (switched off while it was dragged — the video ended: no "change" comes, and it would stay held)
    const p = vid ? livePos() : 0;
    if (!dragSeek) { setRange(seek, d && vid ? p / d : 0); $('#tCur').textContent = fmt(p); }
    $('#tLeft').textContent = vid && d ? '−' + fmt(d - p) : '';
  }
  setInterval(tick, 250);
  $('#bPlay').innerHTML = ic('play'); $('#bPrev').innerHTML = ic('prev'); $('#bNext').innerHTML = ic('next');
  $('#bBack').innerHTML = ic('back10'); $('#bFwd').innerHTML = ic('fwd10');
  $('#bStop').querySelector('.ico').innerHTML = ic('stop'); $('#bBlack').querySelector('.ico').innerHTML = ic('black');
  $('#bShuffle').querySelector('.ico').innerHTML = ic('shuffle'); $('#bStopAfter').querySelector('.ico').innerHTML = ic('stopAfter');
  $('#bLoop').querySelector('.ico').innerHTML = ic('repeat'); $('#bMute').innerHTML = ic('vol');
  // play / next / previous put the queue on the TV: they ask first when something else is on it
  const PUTS_QUEUE = ['playpause', 'next', 'prev'];
  $$('[data-cmd]').forEach((b) => b.addEventListener('click', async () => {
    const a = b.dataset.arg;
    if (PUTS_QUEUE.includes(b.dataset.cmd) && !(await ensureMode('queue'))) return;
    cmd(b.dataset.cmd, a !== undefined ? Number(a) : undefined);
  }));
  $('#bLoop').addEventListener('click', () => q('option', { k: 'loop', v: { off: 'all', all: 'one', one: 'off' }[Q().loop || 'off'] }, true));
  $('#bShuffle').addEventListener('click', () => q('option', { k: 'shuffle', v: !Q().shuffle }, true));
  $('#bStopAfter').addEventListener('click', () => q('option', { k: 'stopAfter', v: !Q().stopAfter }, true));
  $('#speed').addEventListener('change', (e) => q('speed', { x: +e.target.value }));
  const seekEl = $('#seek');
  seekEl.addEventListener('input', () => { dragSeek = true; const f = seekEl.value / 1000; seekEl.style.setProperty('--p', f * 100 + '%'); $('#tCur').textContent = fmt(f * (Q().dur || 0)); });
  seekEl.addEventListener('change', () => {
    const s = (seekEl.value / 1000) * (Q().dur || 0);
    dragSeek = false;
    if (Q().dur) { q('seek', { s }, true); if (st.q) { st.q.pos = s; stAt = performance.now(); } }
  });
  const sendVol = debounce((v) => { q('volume', { v }, true); setTimeout(() => { dragVol = false; }, 500); }, 120);
  $('#vol').addEventListener('input', (e) => {
    dragVol = true; const v = +e.target.value;
    tvInfo.volume = v; if (st.tv && st.tv.volume !== undefined) st.tv.volume = v;
    e.target.style.setProperty('--p', v + '%'); $('#volNum').textContent = String(v);
    if (isMuted() && v > 0) { tvInfo.mute = false; if (st.tv) st.tv.mute = false; q('volume', { v, mute: false }, true); }
    sendVol(v);       // (always: it also ends the hold — one tap on a muted slider left the slider held, it no longer followed the volume)
  });
  $('#bMute').addEventListener('click', () => { const m = !isMuted(); tvInfo.mute = m; if (st.tv && st.tv.mute !== undefined) st.tv.mute = m; renderNow(); q('volume', { mute: m }, true); });

  // the TV's own settings (volume, mute, today's picture, the lists, the YouTube links played before…): the `tv` request
  let tvLoading = false, tvAgain = false;
  async function loadTvInfo() {
    if (tvLoading) { tvAgain = true; return; }
    tvLoading = true;
    try {
      const r = await q('tv', {}, true);
      if (r.ok) {
        Object.assign(tvInfo, r, { volume: r.volume ?? 100, mute: !!r.mute, ytLinks: r.ytLinks || [], ytLink: r.ytLink || '', mode: r.mode || '', loaded: true });
        if (!dragVol) renderNow();
        renderModes();
      }
    } finally { tvLoading = false; if (tvAgain) { tvAgain = false; loadTvInfo(); } }
  }
  setInterval(() => { if (!document.hidden) loadTvInfo(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadTvInfo(); if (es && es.readyState === 2) connect(); } });

  // ---------------- sheet ----------------
  let sheetActions = [];
  function sheet(title, actions, sub) {
    $('#sheetTitle').innerHTML = esc(title) + (sub ? `<div class="sheet-sub">${esc(sub)}</div>` : '');
    sheetActions = actions.filter(Boolean);
    // (an action with html: put in as it is — the PIN's box)
    $('#sheetBody').innerHTML = sheetActions.map((a, i) => a.html ? a.html : `<button type="button" class="sheet-btn${a.danger ? ' danger' : ''}" data-i="${i}">${a.icon ? ic(a.icon) : ''}<span>${esc(a.label)}</span></button>`).join('');
    $('#sheet').hidden = false;
    const f = $('#sheetBody button'); if (f) f.focus();
  }
  const closeSheet = () => {
    $('#sheet').hidden = true;
    if (pinWait) { const p = pinWait; pinWait = null; p.resolve(false); }      // (the PIN sheet closed without the PIN)
  };
  $('#sheet').addEventListener('click', (e) => {
    if (e.target === $('#sheet') || e.target.closest('[data-close]')) return closeSheet();
    const b = e.target.closest('[data-i]'); if (!b) return;
    const a = sheetActions[+b.dataset.i];
    if (a && a.run) { closeSheet(); a.run(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

  // ---------------- 2. UP NEXT ----------------
  let queue = { items: [], index: -1 }, qShow = 50, qSig = '';
  let qLoading = false, qDirty = false;
  async function loadQueue() {
    if (qLoading) { qDirty = true; return; }
    qLoading = true;
    try {
      const r = await q('queue', {}, true);
      if (r.ok) { queue = r; seen.qv = r.qv; renderQueue(); renderNow(); }
    } finally {
      qLoading = false;
      if (qDirty) { qDirty = false; if (st.q && st.q.qv !== seen.qv) loadQueue(); }
    }
  }
  // a YouTube video streamed from YouTube; its quality on the TV is one setting for all (Settings › YouTube)
  const isYtStream = (e) => !!e && e.kind === 'url' && (!!e.yt || /youtu/i.test(e.path || ''));
  const YT_STREAM_Q = [[1080, 'up to 1080p (Full HD)'], [720, 'up to 720p'], [480, 'up to 480p']];
  function itemSub(e) {
    const bits = [KIND_WORDS[e.kind] || ''];
    if (e.id === Q().curId && isYtStream(e) && Q().lines > 0) bits.push(`${Q().lines}p`);      // the picture the TV gets now
    if (e.wait) bits.push(`saving ${e.pct || 0}%`);
    else if (e.dur) bits.push(fmt(e.dur));
    if (e.start > 0) bits.push(`from ${fmt(e.start)}`);
    return bits.filter(Boolean).join(' · ');
  }
  function renderQueue() {
    const items = queue.items || [];
    $('#qCount').textContent = plural(items.length, 'item');
    $('#qClear').hidden = !items.length;
    const cur = items.findIndex((e) => e.id === Q().curId);
    const n = Math.min(items.length, Math.max(qShow, cur + 10));
    const sig = `${Q().curId}|${Q().lines || 0}|${n}|` + items.slice(0, n).map((e) => `${e.id}~${e.name}~${e.wait ? 1 : 0}~${e.dur}~${e.start}`).join('|');
    if (sig === qSig) { updateProgress(); return; }          // only a download's progress changed: no repaint (keeps taps and scrolling steady)
    qSig = sig;
    $('#qList').innerHTML = items.length ? items.slice(0, n).map((e, i) => `<div class="row${e.id === Q().curId ? ' cur' : ''}${e.wait ? ' wait' : ''}" data-id="${esc(e.id)}" data-i="${i}">
        <button type="button" class="main" data-act="play" aria-label="Play ${esc(e.name)}">${thumb(itemPic(e), e.kind === 'picture' ? 'picture' : e.kind === 'url' ? 'yt' : 'video')}
          <span class="t"><span class="name">${esc(e.name)}</span><span class="sub" data-sub>${esc(itemSub(e))}</span>${e.wait ? `<progress max="100" value="${e.pct || 0}" data-yt="${esc(e.yt || '')}" aria-label="Download progress"></progress>` : ''}</span></button>
        <button type="button" class="iconbtn plain" data-act="menu" aria-label="More for ${esc(e.name)}">${ic('more')}</button>
        <button type="button" class="iconbtn plain" data-act="remove" aria-label="Remove ${esc(e.name)} from the queue">${ic('x')}</button></div>`).join('')
      : '<div class="empty">The queue is empty.<br>Add videos or pictures from the library, or a YouTube link, below.</div>';
    $('#qMore').hidden = n >= items.length;
    $('#qMore').textContent = `Show more (${items.length - n} left)`;
  }
  function updateProgress() {
    for (const e of queue.items) if (e.wait) {
      const row = $(`#qList .row[data-id="${CSS.escape(e.id)}"]`); if (!row) continue;
      const p = row.querySelector('progress'); if (p) p.value = e.pct || 0;
      const s = row.querySelector('[data-sub]'); if (s) s.textContent = itemSub(e);
    }
  }
  // a download's progress between queue reloads (the Pi's live "yt" messages)
  function onYtJob(j) {
    if (!j || !j.id) return;
    for (const e of queue.items) if (e.wait && e.yt === j.id && j.pct !== undefined) e.pct = j.pct;
    updateProgress();
  }
  function markCurrent() {
    const id = Q().curId;
    for (const r of $$('#qList .row')) r.classList.toggle('cur', r.dataset.id === id);
  }
  const playItem = async (id) => { if (await ensureMode('queue')) q('play', { id }); };
  $('#qList').addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const act = e.target.closest('[data-act]'); if (!act) return;
    const i = +row.dataset.i, it = queue.items[i]; if (!it) return;
    if (act.dataset.act === 'play') playItem(it.id);
    else if (act.dataset.act === 'remove') q('remove', { ids: [it.id] });
    else queueMenu(it, i);
  });
  function queueMenu(it, i) {
    const cur = queue.items.findIndex((e) => e.id === Q().curId);
    const isCur = it.id === Q().curId;
    sheet(it.name, [
      { label: 'Play now', icon: 'play', run: () => playItem(it.id) },
      !isCur && i !== cur + 1 && { label: 'Play next', icon: 'playNext', run: () => q('move', { ids: [it.id], to: cur + 1 }, true) },
      i !== queue.items.length - 1 && { label: 'Move to the end', icon: 'bottom', run: () => q('move', { ids: [it.id], to: queue.items.length }, true) },
      ...(isYtStream(it) ? YT_STREAM_Q.map(([v, t]) => ({ label: `YouTube quality: ${t}${+Q().ytq === v ? ' ✓' : ''}`, icon: 'yt', run: () => q('tvSet', { ytQuality: v }) })) : []),
      { label: 'Remove from the queue', icon: 'trash', danger: true, run: () => q('remove', { ids: [it.id] }) },
    ], itemSub(it));
  }
  $('#qMore').addEventListener('click', () => { qShow += 50; renderQueue(); });
  $('#qClear').addEventListener('click', () => sheet('Clear the whole queue?', [{ label: 'Clear the queue', icon: 'trash', danger: true, run: () => q('clear') }], 'Whatever is playing on the TV stops.'));

  // ---------------- 3. ADD ----------------
  $('#addTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    $$('#addTabs button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); });
    $('#tabLib').hidden = b.dataset.tab !== 'lib'; $('#tabYt').hidden = b.dataset.tab !== 'yt';
    if (b.dataset.tab === 'lib') libRender();
  });

  // ---- 3b. library
  const lib = { root: null, key: '', q: '', kind: 'all', items: [], subs: [], crumbs: [], show: 60, tok: 0 };
  const kindOk = (t) => lib.kind === 'all' || t.kind === lib.kind;
  const libReload = debounce(() => { if (!$('#tabLib').hidden) libRender(); }, 600);
  async function libRender() {
    const tok = ++lib.tok;
    $('#libX').hidden = !lib.q;
    $('#libCrumbs').innerHTML = ''; $('#libActions').innerHTML = ''; $('#libFolders').innerHTML = ''; $('#libGrid').innerHTML = ''; $('#libEmpty').hidden = true; $('#libMore').hidden = true;
    const empty = (msg) => { $('#libEmpty').hidden = false; $('#libEmpty').textContent = msg; };
    if (lib.q) {
      const r = await q('search', { q: lib.q, limit: 300 }, true);
      if (tok !== lib.tok) return;
      if (!r.ok) return empty(r.error || 'The search did not work');
      lib.items = r.items; lib.subs = [];
      $('#libActions').innerHTML = r.items.length ? `<span class="muted">${r.total} found${r.total > r.items.length ? ` (first ${r.items.length})` : ''}</span><span class="grow"></span><button type="button" class="btn small" data-la="add">Add these</button>` : '';
      return libShowItems(`Nothing found for “${lib.q}”.`);
    }
    if (!lib.root) {
      const r = await q('folders', {}, true);
      if (tok !== lib.tok) return;
      if (!r.ok) return empty(r.error || 'The library did not answer');
      lib.items = [];
      if (!r.items.length) return empty('The library has no folders yet. Add them in the full page (Settings › Library).');
      $('#libFolders').innerHTML = r.items.map((f) => folderRow(f.root, '', f.name, f.missing ? 'not available' : f.scanning ? 'reading…' : plural(f.count, 'file') + (f.enabled ? '' : ' · not in search'), f.missing)).join('');
      return;
    }
    const r = await q('browse', { root: lib.root, key: lib.key }, true);
    if (tok !== lib.tok) return;
    if (!r.ok) { lib.root = null; lib.key = ''; return libRender(); }
    lib.items = r.songs; lib.subs = r.subs || []; lib.crumbs = r.crumbs || [];
    $('#libCrumbs').innerHTML = `<button type="button" data-crumb="">All folders</button>` + lib.crumbs.map((c, i) => `<span aria-hidden="true">›</span><button type="button" data-crumb="${i}">${esc(c)}</button>`).join('');
    $('#libActions').innerHTML = `<button type="button" class="btn small" data-fa="end">${ic('plus')}Add folder</button><button type="button" class="btn small" data-fa="next">${ic('playNext')}Play folder next</button>`;
    $('#libFolders').innerHTML = lib.subs.map((s) => folderRow(lib.root, s.key, s.name, plural(s.count, 'file'))).join('');
    libShowItems('', !lib.subs.length ? 'This folder is empty.' : '');
  }
  function folderRow(root, key, name, sub, off) {
    return `<div class="row"><button type="button" class="main" data-root="${esc(root)}" data-key="${esc(key)}" aria-label="Open folder ${esc(name)}"><span class="folder-ico">${ic('folder')}</span><span class="t"><span class="name">${esc(name)}</span><span class="sub">${esc(sub)}</span></span></button></div>`;
  }
  function libShowItems(emptySearch, emptyFolder) {
    const items = lib.items.filter(kindOk);
    const n = Math.min(items.length, lib.show);
    $('#libGrid').innerHTML = items.slice(0, n).map((t) => `<button type="button" class="tile" data-p="${esc(t.path)}" aria-label="${esc(t.name)}">${thumb(thumbUrl(t.path), t.kind === 'picture' ? 'picture' : 'video', t.kind === 'video' ? t.dur : 0)}<span class="tname">${esc(t.name)}</span></button>`).join('');
    $('#libMore').hidden = n >= items.length; $('#libMore').textContent = `Show more (${items.length - n} left)`;
    if (!items.length && !(lib.subs && lib.subs.length)) {
      const msg = lib.items.length ? `No ${lib.kind === 'video' ? 'videos' : 'pictures'} here.` : (emptySearch || emptyFolder);
      if (msg) { $('#libEmpty').hidden = false; $('#libEmpty').textContent = msg; }
    }
  }
  const libSearch = debounce(() => { lib.q = $('#libQ').value.trim(); lib.show = 60; libRender(); }, 300);
  $('#libQ').addEventListener('input', libSearch);
  $('#libQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#libQ').blur(); } });
  $('#libX').innerHTML = ic('x');
  $('#libX').addEventListener('click', () => { $('#libQ').value = ''; lib.q = ''; libRender(); });
  $('#libKind').addEventListener('click', (e) => {
    const b = e.target.closest('[data-k]'); if (!b) return;
    lib.kind = b.dataset.k; lib.show = 60;
    $$('#libKind button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    libShowItems('', '');
  });
  $('#libMore').addEventListener('click', () => { lib.show += 60; libShowItems('', ''); });
  $('#libFolders').addEventListener('click', (e) => { const b = e.target.closest('[data-root]'); if (!b) return; lib.root = b.dataset.root; lib.key = b.dataset.key; lib.show = 60; libRender(); window.scrollTo({ top: $('#add').offsetTop - 60 }); });
  $('#libCrumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-crumb]'); if (!b) return;
    if (b.dataset.crumb === '') { lib.root = null; lib.key = ''; }
    else lib.key = lib.key.split('/').filter(Boolean).slice(0, +b.dataset.crumb).join('/');
    lib.show = 60; libRender();
  });
  $('#libActions').addEventListener('click', async (e) => {
    const la = e.target.closest('[data-la]'), fa = e.target.closest('[data-fa]'), b = la || fa;
    if (!b || b.disabled) return;
    b.disabled = true;                          // (a second tap while the first is on its way added everything twice)
    if (la) await q('add', { paths: lib.items.filter(kindOk).map((t) => t.path), how: 'end' });
    if (fa) await q('addFolder', { root: lib.root, key: lib.key, how: fa.dataset.fa });
    b.disabled = false;
  });
  $('#libGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]'); if (!b) return;
    const t = lib.items.find((x) => x.path === b.dataset.p); if (!t) return;
    sheet(t.name, [
      { label: 'Play now', icon: 'play', run: async () => { if (await ensureMode('queue')) q('add', { paths: [t.path], how: 'now' }); } },
      { label: 'Play next', icon: 'playNext', run: () => q('add', { paths: [t.path], how: 'next' }) },
      { label: 'Add to the queue', icon: 'plus', run: () => q('add', { paths: [t.path], how: 'end' }) },
    ], [t.kind === 'video' ? 'Video' : 'Picture', t.dur ? fmt(t.dur) : '', t.rel].filter(Boolean).join(' · '));
  });

  // ---- 3a. YouTube: paste links → a list (picture, title, length) → Stream | Download → add
  let ytRows = [];
  const ytCan = (r) => !r.unavailable && !r.live && !r.upcoming;
  function ytError(msg) { $('#ytErr').hidden = !msg; $('#ytErr').textContent = msg || ''; }
  $('#ytFind').addEventListener('click', async () => {
    const text = $('#ytText').value.trim();
    ytError('');
    if (!text) { ytError('Paste a YouTube link first.'); return; }
    const b = $('#ytFind'); b.disabled = true; b.textContent = 'Reading the links…';
    const r = await q('ytResolve', { text }, true);
    b.disabled = false; b.textContent = 'Find the videos';
    if (!r.ok) { const m = r.error || 'Could not read the link'; ytRows = []; ytRender(); ytError(m); toast(m, true); return; }
    ytRows = r.items.map((i) => ({ ...i, mode: 'stream', sel: !i.unavailable && !i.upcoming }));
    $('#ytPlaylist').textContent = r.playlist ? `Playlist: ${r.playlist}` : plural(ytRows.length, 'video');
    ytRender();
  });
  function ytRender() {
    $('#ytResult').hidden = !ytRows.length; $('#ytHint').hidden = !!ytRows.length;
    $('#ytList').innerHTML = ytRows.map((r, i) => `<div class="yt-row${r.unavailable ? ' off' : ''}" data-i="${i}">
      <label class="pick"><input type="checkbox" data-sel${r.sel ? ' checked' : ''}${r.unavailable ? ' disabled' : ''} aria-label="Add ${esc(r.title || 'this video')}"></label>
      ${thumb(ytPic(r.id), 'yt', r.duration)}
      <div class="t"><div class="name">${esc(r.title || 'YouTube video')}</div>
        <div class="sub">${esc([r.channel, r.live ? 'live now' : '', r.upcoming ? 'not started yet' : '', r.unavailable ? 'not available' : ''].filter(Boolean).join(' · '))}</div>
        <div class="seg" role="group" aria-label="How to add"><button type="button" data-m="stream" class="${r.mode === 'stream' ? 'on' : ''}" aria-pressed="${r.mode === 'stream'}">Stream</button><button type="button" data-m="download" class="${r.mode === 'download' ? 'on' : ''}" aria-pressed="${r.mode === 'download'}"${ytCan(r) ? '' : ' disabled'}>Download</button></div></div></div>`).join('');
    ytCount();
  }
  function ytCount() {
    const n = ytRows.filter((r) => r.sel).length;
    $('#ytAddEnd').textContent = n ? `Add ${n} at the end` : 'Add at the end';
    $('#ytAddNext').textContent = n ? `Add ${n} after the current` : 'Add after the current';
    $('#ytAddEnd').disabled = $('#ytAddNext').disabled = !n;
    $('#ytAll').textContent = n === ytRows.filter((r) => !r.unavailable).length ? 'Select none' : 'Select all';
    const dl = ytRows.some((r) => r.sel && r.mode === 'download');
    $('#ytQWrap').hidden = !dl;
    const all = ytRows.filter((r) => r.sel);
    $$('#ytAllMode button').forEach((b) => b.classList.toggle('on', all.length > 0 && all.every((r) => r.mode === b.dataset.m)));
  }
  $('#ytList').addEventListener('click', (e) => {
    const row = e.target.closest('.yt-row'); if (!row) return;
    const r = ytRows[+row.dataset.i]; if (!r) return;
    const m = e.target.closest('[data-m]');
    if (m && !m.disabled) { r.mode = m.dataset.m; $$('.seg button', row).forEach((x) => { x.classList.toggle('on', x === m); x.setAttribute('aria-pressed', String(x === m)); }); ytCount(); }
  });
  $('#ytList').addEventListener('change', (e) => {
    const c = e.target.closest('[data-sel]'); if (!c) return;
    const r = ytRows[+c.closest('.yt-row').dataset.i]; if (r) { r.sel = c.checked; ytCount(); }
  });
  $('#ytAll').addEventListener('click', () => {
    const on = $('#ytAll').textContent === 'Select all';
    ytRows.forEach((r) => { r.sel = on && !r.unavailable; });
    ytRender();
  });
  $('#ytAllMode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return;
    ytRows.forEach((r) => { if (r.sel && (b.dataset.m === 'stream' || ytCan(r))) r.mode = b.dataset.m; });
    ytRender();
  });
  async function ytAdd(where) {
    const quality = $('#ytQuality').value;
    const rows = ytRows.filter((r) => r.sel).map((r) => ({ id: r.id, title: r.title, duration: r.duration, mode: r.mode, ...(r.mode === 'download' && quality ? { quality } : {}) }));
    if (!rows.length) return;
    $('#ytAddEnd').disabled = $('#ytAddNext').disabled = true;
    const r = await q('ytAdd', { rows, where });
    if (r.ok) { ytRows = []; $('#ytText').value = ''; ytError(''); ytRender(); } else ytCount();
  }
  $('#ytAddEnd').addEventListener('click', () => ytAdd('end'));
  $('#ytAddNext').addEventListener('click', () => ytAdd('next'));

  // ---------------- the five modes: Home, the mode bar, the screens (#player #pictures #videos #youtube #slideshow) ----------------
  // Same behaviour as the full page (web/modes.js): picking a mode switches the TV at once ONLY when nothing is on it;
  // otherwise one question (the guard) decides: switch · just look (the screen opens, the TV is not touched) · cancel.
  const MODES = [
    { id: 'queue', route: 'player', label: 'Video player', short: 'Video', icon: 'player', blurb: 'Videos, pictures and YouTube links in a queue' },
    { id: 'pictures', route: 'pictures', label: 'Pictures', short: 'Pictures', icon: 'picture' },
    { id: 'videos', route: 'videos', label: 'Videos (loop)', short: 'Videos', icon: 'loopvideo' },
    { id: 'youtube', route: 'youtube', label: 'YouTube link', short: 'YouTube', icon: 'yt' },
    { id: 'slideshow', route: 'slideshow', label: 'Slideshow', short: 'Slideshow', icon: 'slides' },
  ];
  const modeById = (id) => MODES.find((m) => m.id === id) || null;
  const modeByRoute = (r) => MODES.find((m) => m.route === r) || null;
  // the profile's tiles: the Video player is the tile 'video' (TV mode 'queue'); the others have their own ids
  const modeOn = (m) => tileOn(m.id === 'queue' ? 'video' : m.id);
  const visibleModes = () => MODES.filter(modeOn);
  // the Audio player is not a TV mode: it is its own phone remote (no TV change, no question)
  const AUDIO_URL = () => `/audio/phone/?k=${KQ}`;
  function openAudio(replace) { nlog('open the audio player'); if (replace) location.replace(AUDIO_URL()); else location.assign(AUDIO_URL()); }
  const audioSt = { loaded: false, text: 'Reading…', playing: false };
  async function loadAudioStatus() {
    if (!tileOn('audio')) return;
    let text = 'Not available', playing = false;
    try {
      const r = await fetch(`/audio/api/status?k=${KQ}`);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || j.ok === false) text = r.status === 503 || (j && /switched off/i.test(j.error || '')) ? 'Switched off' : (j && j.error) || 'Not available';
      else {
        playing = !!j.playing;
        const n = +j.queue || 0;
        text = j.title ? `${playing ? 'Playing' : 'Paused'} · ${j.title}` : n ? `${plural(n, 'song')} in the queue` : 'Nothing playing';
      }
    } catch { text = 'Not reachable'; }
    audioSt.loaded = true; audioSt.text = text; audioSt.playing = playing;
    homeSig = ''; renderHome();
  }
  setInterval(() => { if (ROUTE === 'home' && !document.hidden && tileOn('audio')) loadAudioStatus(); }, 5000);
  const items = (n) => plural(n, 'item');
  const modeScreen = () => ROUTE !== 'home' && ROUTE !== 'player';

  // ---- diagnostics: what the page did (clicks, screen changes, reloads) — the footer shows it ----
  const NAVLOG = [];
  const t0 = performance.now();
  function renderNavLog() { const el = $('#navLog'); if (el) { el.textContent = NAVLOG.join(String.fromCharCode(10)); el.scrollTop = el.scrollHeight; } }
  function nlog(what) {
    NAVLOG.push(`${((performance.now() - t0) / 1000).toFixed(2)}s  ${what}`);
    if (NAVLOG.length > 60) NAVLOG.shift();
    renderNavLog();
  }
  const describe = (el) => { const b = el && el.closest ? el.closest('button,a,summary,[data-mode],input,select,label') : null; const x = b || el; if (!x || !x.tagName) return '?'; return x.tagName.toLowerCase() + (x.id ? '#' + x.id : '') + (x.dataset && x.dataset.mode ? '[mode=' + x.dataset.mode + ']' : '') + ' "' + String(x.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 22) + '"'; };
  document.addEventListener('click', (e) => nlog('click ' + describe(e.target) + (e.isTrusted ? '' : ' (script)')), true);
  window.addEventListener('hashchange', (e) => nlog('hashchange ' + String(e.oldURL).split('#')[1] + ' → ' + String(e.newURL).split('#')[1]));
  window.addEventListener('popstate', () => nlog('popstate ' + location.hash));
  window.addEventListener('pagehide', () => nlog('pagehide'));
  window.addEventListener('pageshow', (e) => nlog('pageshow' + (e.persisted ? ' (from the back-forward cache)' : '')));
  document.addEventListener('visibilitychange', () => nlog('visibility ' + document.visibilityState));
  window.addEventListener('error', (e) => nlog('ERROR ' + String(e.message).slice(0, 80)));
  window.addEventListener('unhandledrejection', (e) => nlog('REJECTED ' + String(e.reason && e.reason.message || e.reason).slice(0, 80)));
  try { const nav = performance.getEntriesByType('navigation')[0]; nlog('page loaded (' + (nav ? nav.type : '?') + ') ' + (navigator.userAgent.match(/(iPad|iPhone|Android|Windows|Macintosh)/) || ['?'])[0]); } catch {}

  // ---- routes (the address' #part: the back button works) ----
  // (a screen the profile has switched off is not a route; under "Video player" only, the one screen is the Video player)
  const routeFromHash = () => {
    const h = location.hash.replace(/^#/, ''), m = modeByRoute(h);
    if (gotState && st.direct === 'video' && tileOn('video')) return 'player';
    return m && (!gotState || modeOn(m)) ? h : 'home';
  };
  const noBar = () => gotState && st.direct === 'video';
  // the full page of the screen that is open here (the top bar's monitor icon and the footer link): "/#pictures"
  const setFullHref = () => { const h = '/?k=' + KQ + (ROUTE && ROUTE !== 'home' ? '#' + ROUTE : ''); $('#fullIcon').href = h; $('#fullLink').href = h; };
  const go = (route) => { nlog('go(' + route + ')'); if (location.hash === '#' + route) showRoute(); else location.hash = route; };
  let extDismissed = '';
  // Stay put (seen on an iPad: a mode screen opened and was back on Home within a second, with no tap on Home): a jump to
  // Home that nobody asked for — no tap on the Home button, and the screen opened less than 3 seconds ago — is ignored.
  let enteredAt = 0, homeTapAt = 0;
  const NAV_KEY = 'bkv-nav';
  // Every entry of the browser's history that was shown here carries a mark ({ bk: 1 }). An ignored jump that landed on a
  // marked entry came by the Back button (or a swipe back): the page goes forward again and the entry stays as it is — written
  // over with this screen, as before, Home was gone from the history and the next Back left the page.
  // Back pressed by a person is followed: it comes later than the jump on the iPad (that one: within a second), so a jump by
  // the Back button is ignored only in the first 1.2 seconds, any other for 3.
  function showRoute(force) {
    const next = routeFromHash();
    const byBack = !!(history.state && history.state.bk);
    if (!force && next === 'home' && ROUTE !== 'home' && Date.now() - enteredAt < (byBack ? 1200 : 3000) && Date.now() - homeTapAt > 3000) {
      nlog('ignored a jump to Home (nobody tapped Home) — staying on ' + ROUTE);
      try { if (byBack) history.forward(); else history.replaceState(null, '', location.pathname + location.search + '#' + ROUTE); } catch {}
      return;
    }
    if (next !== ROUTE) enteredAt = Date.now();
    ROUTE = next;
    setFullHref();
    try { sessionStorage.setItem(NAV_KEY, JSON.stringify({ r: ROUTE, at: Date.now() })); } catch {}
    nlog('showRoute → ' + ROUTE);
    const m = modeByRoute(ROUTE);
    $('#homeView').hidden = ROUTE !== 'home';
    $('#playerView').hidden = ROUTE !== 'player';
    $('#modeView').hidden = !modeScreen();
    $('#modeBar').hidden = ROUTE === 'home' || noBar();
    $$('.mode-panel').forEach((p) => { p.hidden = !(modeScreen() && m && p.dataset.mode === m.id); });
    // the app's name on every screen, the Video player's too (no song name in the tab of the Video player screen)
    const br = $('.top .brand'); if (br) br.textContent = 'BK (Pi) Player';
    document.title = ROUTE === 'player' ? playerTitle() : m ? `${m.label} — BK (Pi) Player` : 'BK (Pi) Player';
    try { history.replaceState({ bk: 1 }, '', location.pathname + location.search + '#' + ROUTE); } catch {}      // (the address says the screen; the entry is marked)
    extDismissed = '';
    document.documentElement.style.setProperty('--toph', $('.top').offsetHeight + 'px');
    renderModeBar(); renderModes();
    window.scrollTo(0, 0);
    if (ROUTE === 'player') { renderNow(); renderQueue(); }
    if (ROUTE !== 'player' && hasTv()) loadTvInfo();
    if (ROUTE === 'home' && tileOn('audio')) loadAudioStatus();
  }
  window.addEventListener('hashchange', () => showRoute());
  // the profile (first state, or changed while the page is open): the parts that are off disappear, "direct" opens straight in
  let libLoaded = false;
  // "?choose=pictures": a mode tapped in the audio player's phone remote (its mode bar, phone/audio-bar.js) — the same as
  // tapping it in this page's mode bar (it asks before the TV changes); once, then taken out of the address
  let chooseDone = false;
  function chooseFromLink() {
    if (chooseDone) return; chooseDone = true;
    const c = new URLSearchParams(location.search).get('choose'); if (!c) return;
    try { const u = new URL(location.href); u.searchParams.delete('choose'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch {}
    const m = modeById(c); if (!m || !modeOn(m)) return;
    Promise.resolve(hasTv() ? loadTvInfo() : null).catch(() => {}).then(() => chooseMode(c));
  }
  function applyProfile() {
    nlog(`profile ${st.profile || '?'} · tiles ${tileIds().join(',')} · direct ${st.direct || '-'}`);
    if (st.direct === 'audio') { openAudio(true); return; }
    const f = feat();
    // the Video player's Add box: the YouTube window only with the YouTube feature
    $('#addTabs [data-tab="yt"]').hidden = !f.youtube; $('#addTabs').hidden = !f.youtube;
    if (!f.youtube) { $('#tabYt').hidden = true; $('#tabLib').hidden = false; }
    homeSig = '';
    showRoute(true);
    chooseFromLink();
    if (f.video && !libLoaded) { libLoaded = true; libRender(); }
    if (hasTv()) loadTvInfo();
    renderModes();
  }

  // ---- never take the TV from what it shows without asking ----
  // "something is on the TV": a queue item (also a picture), a picture / video of the Pictures / Videos modes, a YouTube link, a slideshow.
  // Not content: the default screen, the start screen, a black screen, TV off, a stopped queue.
  function tvBusy() {
    const tv = st.tv; if (!tv || !tv.on || !tv.shown) return null;
    const w = tv.what, n = tv.name || '';
    const slides = (tvInfo.slides || []).length;
    if (tv.mode === 'queue' && w === 'queue') return `Video player — ${n || 'the queue'}`;
    if (tv.mode === 'pictures' && (w === 'today' || w === 'image') && !tv.video) return `Pictures — ${n || 'a picture'}`;
    if (tv.mode === 'videos' && tv.video && w !== 'blank') return `Videos (loop) — ${n || 'a video'}`;
    if (tv.mode === 'youtube' && tv.youtube) return `YouTube — ${tvInfo.ytTitle || n || (tv.link || '').replace(/^https?:\/\/(www\.)?/, '') || 'a link'}`;
    if (tv.mode === 'slideshow' && tv.slideshow) return `Slideshow — ${slides ? plural(slides, 'picture') : 'running'}`;
    return null;
  }
  // the dialog: a bottom sheet with a focus trap (Esc, ✕ and a tap outside = Cancel)
  let guardDone = null, guardFrom = null;
  function guardClose(ans) {
    if (!guardDone) return;
    nlog('guard answer: ' + ans);
    const done = guardDone; guardDone = null;
    $('#guard').hidden = true;
    try { if (guardFrom && guardFrom.isConnected) guardFrom.focus(); } catch {}
    done(ans);
  }
  function tvAsk({ busy, target, look }) {
    guardClose('cancel');
    return new Promise((resolve) => {
      guardDone = resolve; guardFrom = document.activeElement;
      $('#guardWhat').textContent = busy;
      $('#guardQ').textContent = `Switch the TV to ${target}?`;
      $('#guardLook').hidden = !look;
      $('#guard').hidden = false;
      setTimeout(() => ($('#guardLook').hidden ? $('#guardCancel') : $('#guardLook')).focus(), 50);   // (the safe answer has the focus)
    });
  }
  $('#guardX').innerHTML = ic('x');
  $('#guardSwitch').addEventListener('click', () => guardClose('switch'));
  $('#guardLook').addEventListener('click', () => guardClose('look'));
  $('#guardCancel').addEventListener('click', () => guardClose('cancel'));
  $('#guardX').addEventListener('click', () => guardClose('cancel'));
  $('#guard').addEventListener('click', (e) => { if (e.target === $('#guard')) guardClose('cancel'); });
  document.addEventListener('keydown', (e) => {
    if ($('#guard').hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); guardClose('cancel'); return; }
    if (e.key !== 'Tab') return;
    const bs = $$('#guard button').filter((b) => !b.hidden);
    const i = bs.indexOf(document.activeElement);
    e.preventDefault();
    bs[(i + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus();
  });
  // → 'same' (the TV is in that mode) · 'switch' (nothing is on the TV, or the user agreed) · 'look' · 'cancel'
  async function guardTv(id, { look = false } = {}) {
    const tv = st.tv;
    if (id && tv && tv.on && tv.mode === id) return 'same';
    const busy = tvBusy();
    if (!busy) return 'switch';
    return tvAsk({ busy, target: modeById(id).label, look });
  }
  // the TV changes to a mode (extra: more settings sent with it, e.g. the YouTube link)
  async function switchTv(id, extra = {}) {
    const r = id === 'queue' && !Object.keys(extra).length ? await q('useQueue', {}, true) : await q('tvSet', { enabled: true, mode: id, ...extra }, true);
    if (r.ok === false && r.error) toast(r.error, true);
    loadTvInfo();
    return r;
  }
  // before anything that puts this mode on the TV: true when the TV is (now) in the mode, false when the user said no
  async function ensureMode(id) {
    const a = await guardTv(id);
    if (a === 'cancel') return false;
    if (a === 'switch') { const r = await switchTv(id); if (r.ok === false) return false; }
    return true;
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
    const cur = modeByRoute(ROUTE), live = st.tv && st.tv.on ? st.tv.mode : '';
    $('#modeBar').innerHTML = `<button type="button" class="home-btn" data-home="1" aria-label="Home: choose another mode">${ic('home')}<span>Home</span></button>` +
      (tileOn('audio') ? `<button type="button" data-audio="1" class="${audioSt.playing ? 'live' : ''}" aria-label="Audio player (opens its own remote)">${ic('audio')}<span>Audio</span></button>` : '') +
      visibleModes().map((m) => `<button type="button" data-mode="${m.id}" class="${cur && cur.id === m.id ? 'on' : ''}${live === m.id ? ' live' : ''}"${cur && cur.id === m.id ? ' aria-current="page"' : ''} aria-label="${esc(m.label)}${live === m.id ? ' (on the TV)' : ''}">${ic(m.icon)}<span>${esc(m.short)}</span></button>`).join('');
    const on = $('#modeBar button.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
  }
  $('#modeBar').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.home) { homeTapAt = Date.now(); go('home'); return; }
    if (b.dataset.audio) { openAudio(); return; }
    const cur = modeByRoute(ROUTE);
    if (cur && cur.id === b.dataset.mode) { ensureMode(cur.id); return; }
    chooseMode(b.dataset.mode);
  });

  // ---- the TV is off · the TV is in another mode · something is on the TV and this screen only looks ----
  function renderChrome() {
    const tv = st.tv;
    $('#offBar').hidden = !(tv && !tv.on && hasTv());
    const cur = modeByRoute(ROUTE), bar = $('#extBar');
    const key = cur && tv ? ROUTE + '|' + tv.mode : '';
    const differs = !!(cur && tv && tv.on && tv.mode !== cur.id && modeById(tv.mode));
    const busy = differs ? tvBusy() : null;
    $('#browseBar').hidden = !busy;                                   // (state-driven: it goes when the TV stops or changes)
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
    if (!$('#modeBar').hidden) {                                      // which mode the TV is in: a dot on its tab
      const live = tv && tv.on ? tv.mode : '';
      $$('#modeBar [data-mode]').forEach((b) => b.classList.toggle('live', b.dataset.mode === live));
    }
  }
  $('#offBtn').addEventListener('click', async () => { const r = await q('tvSet', { enabled: true }, true); if (r.ok === false) toast(r.error || 'Could not turn the TV screen on', true); loadTvInfo(); });
  $('#extSwitch').addEventListener('click', () => ensureMode($('#extBar').dataset.cur));
  $('#browseBack').addEventListener('click', () => { const m = modeById(st.tv && st.tv.mode); if (m) go(m.route); });
  $('#extOpen').addEventListener('click', () => go($('#extBar').dataset.other));
  $('#extX').innerHTML = ic('x');
  $('#extX').addEventListener('click', () => { extDismissed = $('#extBar').dataset.key; renderChrome(); });

  // ---- Home: five big tiles, each with one live line ----
  function modeStatus(id) {
    const s = st.q || {}, t = tvInfo;
    if (id === 'queue') {
      const cur = s.playing && s.active ? curItem() : null;
      return `Queue · ${items(s.count || 0)}${cur ? ' · playing ' + cur.name : ''}`;
    }
    if (!t.loaded) return 'Reading…';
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
    if (id === 'slideshow') { const n = (t.slides || []).length; return `${plural(n, 'picture')}${t.slideMusic ? ' · ♪ ' + t.slideMusic : ''}`; }
    return '';
  }
  let homeSig = '';
  function renderHome() {
    if (ROUTE !== 'home') return;
    const tv = st.tv, live = tv && tv.on ? tv.mode : '';
    const AUDIO = { id: 'audio', label: 'Audio player', icon: 'audio', blurb: 'Songs, playlists and music from YouTube' };
    const tile = (m) => {
      const isAudio = m.id === 'audio', active = isAudio ? audioSt.playing : live === m.id;
      return `<button type="button" class="mode-tile" ${isAudio ? 'data-audio="1"' : `data-mode="${m.id}"`}${active ? ' aria-label="' + esc(m.label) + ' (active)"' : ''}>
        ${active ? '<span class="badge">Active</span>' : ''}
        <span class="mt-ic">${ic(m.icon)}</span>
        <span class="mt-t"><span class="mt-name">${esc(m.label)}</span>${m.blurb ? `<span class="mt-blurb">${esc(m.blurb)}</span>` : ''}<span class="mt-status">${esc(isAudio ? audioSt.text : modeStatus(m.id))}</span></span>
      </button>`;
    };
    // the two players side by side on top, then the TV's display modes (a tile left alone spans the row)
    const players = [tileOn('audio') ? AUDIO : null, tileOn('video') ? MODES[0] : null].filter(Boolean);
    const display = MODES.slice(1).filter(modeOn);
    const grid = (list) => (list.length ? `<div class="tile-grid">${list.map(tile).join('')}</div>` : '');
    const html = gotState ? grid(players) + grid(display) : '<div class="empty">Reading…</div>';
    if (html === homeSig) return;
    homeSig = html;
    $('#homeTiles').innerHTML = html;
  }
  $('#homeTiles').addEventListener('click', (e) => {
    if (e.target.closest('[data-audio]')) { openAudio(); return; }
    const b = e.target.closest('[data-mode]'); if (b) chooseMode(b.dataset.mode);
  });

  // ---- Pictures · Videos (loop) · YouTube link · Slideshow: the phone-sized controls of each ----
  const panelSig = {};
  function renderModes() {
    renderChrome();
    renderHome();
    if (modeScreen()) renderPanel(modeByRoute(ROUTE));
  }
  function renderPanel(m) {
    const p = $(`.mode-panel[data-mode="${m.id}"]`); if (!p) return;
    const r = (k) => p.querySelector(`[data-r="${k}"]`);
    const t = st.tv, live = !!(t && t.on && t.mode === m.id), vids = m.id === 'videos';
    r('live').hidden = !live;
    let title, sub, err = '', pic = '';
    if (live) {
      const words = { start: 'Start screen', today: vids ? 'Today’s video' : 'Today’s picture', default: t.video ? 'Default video' : t.held ? 'Default picture' : 'Default screen',
        image: vids ? 'A chosen video' : 'A chosen picture', youtube: t.opening ? 'Opening the YouTube link…' : 'YouTube link', slides: 'Slideshow', blank: 'Black screen', none: 'Default screen' };
      title = (words[t.what] || t.what || '') + (t.what === 'start' && t.left ? ` (${t.left} s more)` : '') + (t.held && t.what !== 'start' ? ' — until midnight' : '');
      sub = [t.name && t.what !== 'start' ? t.name : '', t.video ? 'plays in a loop' : '', t.music ? `♪ ${t.music}` : '', t.note || ''].filter(Boolean).join(' · ');
      err = t.error || ''; pic = tvPicUrl(t);
    } else {
      title = modeStatus(m.id);
      sub = !t ? '' : !t.on ? 'The TV screen is off' : `Not on the TV now — the TV is in ${(modeById(t.mode) || { label: 'another' }).label} mode`;
    }
    r('title').textContent = title; r('sub').textContent = sub;
    r('err').hidden = !err; r('err').textContent = err;
    setPic(r('pic'), pic);
    const mute = r('mute'); mute.textContent = isMuted() ? 'Sound on' : 'Mute'; mute.classList.toggle('on', isMuted()); mute.disabled = !!(t && t.on && live && t.sound === false);
    // the pictures / videos of a mode, below its card: tap one to show it on the TV now (until midnight); the one on the TV now is marked
    // (marked without drawing the tiles again: the slideshow moves on every few seconds)
    const paintTiles = (list, tile, onTv) => {
      const sig = list.map((f) => f.name + f.mtime + (f.hidden ? 'h' : '')).join('|');
      if (panelSig[m.id] !== sig) {
        panelSig[m.id] = sig;
        r('list').innerHTML = list.map(tile).join('');
        r('listn').textContent = `(${list.length})`; r('listempty').hidden = !!list.length;
      }
      r('list').querySelectorAll('.tile').forEach((b) => b.classList.toggle('chosen', !!onTv && b.dataset.name === onTv));
    };
    if (m.id === 'pictures' || vids) {
      const onTv = live && ['today', 'image', 'default'].includes(t.what) && !!t.video === vids ? t.name : '';
      paintTiles((vids ? tvInfo.videos : tvInfo.files) || [], (f) => `<button type="button" class="tile" data-name="${esc(f.name)}" aria-label="Show ${esc(f.name)} on the TV">${thumb(`/api/tvimg?k=${KQ}&name=${encodeURIComponent(f.name)}${vids ? '&video=1' : '&prev=1'}&v=${f.mtime}`, vids ? 'video' : 'picture')}<span class="tname">${esc(f.name)}</span></button>`, onTv);
    } else if (m.id === 'youtube') {
      const links = tvInfo.ytLinks || [];
      const sig = links.map((l) => l.link + '|' + l.title).join('~') + '|' + tvInfo.ytLink;
      if (panelSig.youtube !== sig) {
        panelSig.youtube = sig;
        r('list').innerHTML = links.map((l, i) => `<button type="button" class="link-row${l.link === tvInfo.ytLink ? ' on' : ''}" data-link="${i}">${thumb(ytPic(ytId(l.link)), 'yt')}<span class="name">${esc(l.title || (/playlist/.test(l.link) ? 'YouTube playlist' : 'YouTube video'))}</span></button>`).join('');
        r('listn').textContent = `(${links.length})`; r('listempty').hidden = !!links.length;
      }
    } else if (m.id === 'slideshow') {
      const n = (tvInfo.slides || []).length;
      const next = p.querySelector('[data-tv="next"]'); next.disabled = !(live && t.slideshow);
      r('info').textContent = `${plural(n, 'picture')}${tvInfo.slideSecs ? ` · each for ${tvInfo.slideSecs} s` : ''} · ${tvInfo.slideOrder === 'shuffle' ? 'shuffled' : 'in order of the names'}${tvInfo.slideMusic ? ` · ♪ ${tvInfo.slideMusic}` : ''}. Pictures and music are added in the full page (Settings › TV screen).`;
      paintTiles(tvInfo.slides || [], (f) => `<button type="button" class="tile${f.hidden ? ' dim' : ''}" data-name="${esc(f.name)}" aria-label="Show ${esc(f.name)} on the TV${f.hidden ? ' (hidden from the slideshow)' : ''}">${thumb(`/api/tvimg?k=${KQ}&name=${encodeURIComponent(f.name)}&slide=1&v=${f.mtime}`, 'picture')}<span class="tname">${esc(f.name)}</span></button>`,
        live ? (t.slideshow ? t.first : t.slide ? t.name : '') : '');
    }
  }
  // whatever would put the mode on the TV asks first when something else is on it
  async function tvAct(id, params) {
    if (!(await ensureMode(id))) return;
    const r = await q('tvShow', params);
    loadTvInfo();
    return r;
  }
  $('#modeView').addEventListener('click', (e) => {
    const b = e.target.closest('button'); const p = b && b.closest('.mode-panel'); if (!b || !p || b.disabled) return;
    const id = p.dataset.mode;
    if (b.dataset.tv) tvAct(id, { what: b.dataset.tv });
    else if (b.dataset.name !== undefined) tvAct(id, { what: id === 'videos' ? 'video' : id === 'slideshow' ? 'slide' : 'image', name: b.dataset.name });
    else if (b.dataset.link !== undefined) { const l = (tvInfo.ytLinks || [])[+b.dataset.link]; if (l) tvAct('youtube', { what: 'link', name: l.link }); }
  });
  // YouTube: a link pasted on this phone plays on the TV
  $('#ytSetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    let link = $('#ytSetLink').value.trim();
    if (!link) { toast('Paste a YouTube link first', true); return; }
    if (!/^https?:\/\//i.test(link)) link = 'https://' + link;
    const a = await guardTv('youtube');
    if (a === 'cancel') return;
    const r = await q('tvSet', { enabled: true, mode: 'youtube', ytLink: link });
    if (r.ok) $('#ytSetLink').value = '';
    loadTvInfo();
  });

  // ---- start: on Home — except when the page was reloaded within a few seconds of opening a screen (then back to that screen) ----
  let startRoute = 'home';
  try {
    const nav = JSON.parse(sessionStorage.getItem(NAV_KEY) || 'null');
    if (nav && nav.r && nav.r !== 'home' && modeByRoute(nav.r) && Date.now() - nav.at < 8000) { startRoute = nav.r; nlog('page reloaded: back to ' + nav.r); }
  } catch {}
  // the full page's phone icon opens this remote on the same screen: "?r=pictures" — used once, then taken out of the address
  // (a plain reload still starts on Home, as before)
  try {
    const u = new URL(location.href), r = u.searchParams.get('r');
    if (r !== null) { u.searchParams.delete('r'); history.replaceState(null, '', u.pathname + u.search); }
    if (r && modeByRoute(r)) { startRoute = r; nlog('opened on ' + r + ' (from the full page)'); }
  } catch {}
  history.replaceState(null, '', location.pathname + location.search + '#' + startRoute);

  // ---------------- no internet time: set the Pi's clock from this phone ----------------
  let clockLater = false, clockTimer = null;
  const phoneTime = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  function clockBanner() {
    const show = !!st.clockWait && !clockLater;
    $('#clockBanner').hidden = !show;
    if (!show) { clearInterval(clockTimer); clockTimer = null; return; }
    if (clockTimer) return;
    const paint = () => { $('#clockNow').textContent = phoneTime(); };
    paint(); clockTimer = setInterval(paint, 5000);
  }
  $('#clockSet').addEventListener('click', async () => { const b = $('#clockSet'); b.disabled = true; await q('timeSet', { now: Date.now() }); b.disabled = false; });
  $('#clockLater').addEventListener('click', () => { clockLater = true; clockBanner(); });

  // ---------------- the first remote key: every new player starts with the same one ----------------
  // (the Pi says so — keyFirst — until it is changed; it is changed on the full page, Settings › Phone, tablet and Companion:
  // the link opens it there. ✕ hides the strip for this visit only: nothing is kept)
  let keyBannerOff = false;
  function keyBanner() { const b = $('#keyBanner'), show = !!st.keyFirst && !keyBannerOff; if (b.hidden !== !show) b.hidden = !show; }
  $('#keyBannerGo').href = '/?k=' + KQ + '#remote-key';
  $('#keyBannerX').addEventListener('click', () => { keyBannerOff = true; keyBanner(); });

  // ---------------- the remote key, typed (a link or QR code without it) ----------------
  $('#keyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const k = $('#keyIn').value.trim(); if (!k) return;
    let ok = false;
    try { ok = (await fetch(`/api/status?k=${encodeURIComponent(k)}`)).status === 200; } catch {}
    if (!ok) { $('#keyBad').hidden = false; $('#keyIn').select(); return; }
    store.set(KEY_LS, k);
    location.replace(location.pathname + '?k=' + encodeURIComponent(k));
  });

  // ---------------- footer ----------------
  $('#fullIcon').innerHTML = ic('monitor');
  setFullHref();
  $('#piAddr').textContent = location.host;
  async function loadSystem() {
    const r = await q('system', {}, true);
    if (!r.ok) return;
    const ip = (r.ips && r.ips[0]) || '', port = location.port ? ':' + location.port : '';
    $('#piAddr').textContent = ip ? `${r.hostname ? r.hostname + ' · ' : ''}${ip}${port}` : (r.hostname ? `${r.hostname} · ${location.host}` : location.host);
    $('#piVer').textContent = r.version ? `BK (Pi) Player ${r.version}` : '';
  }

  // ---------------- go ----------------
  showRoute();
  if (!K) keyGone(); else { connect(); loadSystem(); }       // (the library, the TV's lists… load once the profile is known: applyProfile)
})();
