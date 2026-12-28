// BK Audio Player on the Raspberry Pi — phone / tablet remote (the desktop app's remote-ui, served at /phone/)
// The Pi pushes its state live (/api/events); lists and actions go through /api/q/NAME (see API.md).
// What this page shows can be chosen in Customize (⚙), saved on this phone / tablet only.
(() => {
  'use strict';
  // the key from the link / QR code; remembered in this browser (shared with the full page at /), so the page also opens without it
  const KEY_LS = 'bkap-pi-key';
  const K = (() => {
    let k = new URLSearchParams(location.search).get('k') || '';
    try { if (k) localStorage.setItem(KEY_LS, k); else k = localStorage.getItem(KEY_LS) || ''; } catch {}
    return k;
  })();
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

  // ---------------- icons ----------------
  const ICON = {
    play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z" fill="currentColor" stroke="none"/>',
    prev: '<path d="M18 5v14L8 12z" fill="currentColor" stroke="none"/><path d="M6 5v14"/>',
    next: '<path d="M6 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M18 5v14"/>',
    // the same icons as in the player
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
    fade: '<path d="M3 6h3l4 4 4 4h7"/><path d="M17 10l4 4-4 4"/>',
    shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
    repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
    repeat1: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M10.6 10.2 12.4 9v6.2" stroke-width="2.4"/>',
    stopEach: '<path d="M5 5v14l9-7z" fill="currentColor" stroke="none"/><rect x="16" y="5" width="3" height="14" rx="1" fill="currentColor" stroke="none"/>',
    clearEnd: '<path d="M3 6h13M3 11h10M3 16h6"/><path d="M14.5 14.5l6 6M20.5 14.5l-6 6"/>',
    removePlayed: '<path d="M3 6h13M3 11h13M3 16h8"/><path d="M14.5 17.5h6.5"/>',
    back10: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/><text x="13" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
    fwd10: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/><text x="11" y="15.6" text-anchor="middle" font-size="7.5" font-weight="700" font-family="Arial, sans-serif" fill="currentColor" stroke="none">10</text>',
    vol: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M17 9l5 6M22 9l-5 6"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>',
    save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
    yt: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/>',
    cue: '<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z" fill="currentColor"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    heart: '<path d="M12 20s-7-4.4-9.2-9A5 5 0 0 1 12 6a5 5 0 0 1 9.2 5c-2.2 4.6-9.2 9-9.2 9z"/>',
    heartFill: '<path d="M12 20s-7-4.4-9.2-9A5 5 0 0 1 12 6a5 5 0 0 1 9.2 5c-2.2 4.6-9.2 9-9.2 9z" fill="currentColor"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    playNext: '<path d="M4 6h10M4 12h10M4 18h6"/><path d="M15 15l5 3-5 3z" fill="currentColor" stroke="none"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    top: '<path d="M5 4h14M12 20V8M7 13l5-5 5 5"/>', bottom: '<path d="M5 20h14M12 4v12M7 11l5 5 5-5"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    toMain: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" stroke="none"/><path d="M16 12h6M19 9l3 3-3 3"/>',
    load: '<path d="M4 4h16v16H4z"/><path d="M8 12h8M12 8l4 4-4 4"/>',
    append: '<path d="M4 6h12M4 12h12M4 18h8"/><path d="M18 15v6M15 18h6"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    tv: '<rect x="2.5" y="6" width="19" height="13" rx="2"/><path d="M8.5 2.5 12 6l3.5-3.5M8 22h8"/>',
    bt: '<path d="M7 7l10 10-5 5V2l5 5L7 17"/>',
    // 1.3.0: the announcement button, Stop at a time, the Recorder, the operator lock (the full page's icons)
    announce: '<path d="M3 10.5v3a1 1 0 0 0 1 1h2.5l6.5 4.5V5L6.5 9.5H4a1 1 0 0 0-1 1z" fill="currentColor" stroke="none"/><path d="M16.5 9a4 4 0 0 1 0 6"/><path d="M19.5 6.5a8 8 0 0 1 0 11"/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2"/><path d="M9.5 2.5h5"/>',
    rec: '<circle cx="12" cy="12" r="6.5" fill="currentColor" stroke="none"/>',
    marker: '<path d="M6 3h12v18l-6-4.5L6 21z"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
  };
  const FULL_URL = '/audio/?k=' + encodeURIComponent(K);   // the audio player's full page (desktop design) — the phone icon of its toolbar comes here
  const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n] || ''}</svg>`;

  // ---------------- what this remote shows (Customize, saved on this device) ----------------
  const SECTIONS = [['now', 'Now playing', 'play'], ['queue', 'Queue', 'list'], ['library', 'Library', 'search'], ['playlists', 'Playlists', 'save'],
    ['youtube', 'YouTube', 'yt'], ['cue', 'Pre-listen', 'cue'], ['sound', 'Sound', 'sliders'], ['timer', 'Timer', 'clock'], ['tv', 'TV screen', 'tv']];
  const NOW_OPTS = [['jump', '−10 s / +10 s buttons'], ['stopfade', 'Stop and Fade out'], ['loopAll', 'Loop all'], ['loopOne', 'Loop one'], ['shuffle', 'Shuffle'],
    ['stopEach', 'Stop after each song'], ['removePlayed', 'Remove played'], ['clearEnd', 'Clear at end'], ['volume', 'Volume'], ['speed', 'Speed'],
    ['next', 'Next song name'], ['cueMini', 'Pre-listen bar']];
  // side: where the player sits in landscape / on a tablet; combo: portrait shows the player and the queue together;
  // dock: in that view the player sits at the bottom (default) or on top
  const FULL = () => ({ sections: Object.fromEntries(SECTIONS.slice(1).map((s) => [s[0], true])), now: Object.fromEntries(NOW_OPTS.map((o) => [o[0], true])), theme: 'dark', text: 1, names: false, side: 'right', combo: true, dock: 'bottom' });
  const LOOK = ['theme', 'text', 'names', 'side', 'combo', 'dock'];   // kept when a preset is chosen
  const SIMPLE = { sections: { queue: true, library: false, playlists: false, youtube: false, cue: false, sound: false, timer: false, tv: false },
    now: { jump: false, stopfade: true, loopAll: false, loopOne: false, shuffle: true, stopEach: false, removePlayed: false, clearEnd: false, volume: true, speed: false, next: true, cueMini: false } };
  const PKEY = 'bkap-remote-prefs-v1';
  let prefs = (() => {
    const base = FULL();
    try {
      const p = JSON.parse(localStorage.getItem(PKEY) || 'null');
      if (p) return { ...base, ...p, sections: { ...base.sections, ...(p.sections || {}) }, now: { ...base.now, ...(p.now || {}) } };
    } catch {}
    return base;
  })();
  const savePrefs = () => { try { localStorage.setItem(PKEY, JSON.stringify(prefs)); } catch {} };
  function applyPrefs() {
    document.body.classList.toggle('light', prefs.theme === 'light');
    document.body.classList.toggle('names', !!prefs.names);
    document.body.classList.toggle('player-left', prefs.side === 'left');
    document.body.classList.toggle('combo', !!prefs.combo);
    document.body.classList.toggle('dock-top', prefs.dock === 'top');
    updateCompact();
    document.documentElement.style.setProperty('--fs', String(prefs.text || 1));
    for (const [k] of NOW_OPTS) document.body.classList.toggle('hide-' + k, !prefs.now[k]);
    $('meta[name=theme-color]').content = prefs.theme === 'light' ? '#f3f4f8' : '#0f1117';
    buildNav();
  }

  // ---------------- talking to the player ----------------
  let toastTimer, lastToast = '', lastToastAt = 0;
  function toast(msg, bad) {
    if (!msg) return;
    // the same message in the answer and in the Pi's live messages is shown once
    if (msg === lastToast && Date.now() - lastToastAt < 1800) return;
    lastToast = msg; lastToastAt = Date.now();
    const t = $('#toast');
    t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }
  // the operator lock (Settings › Operator lock in the full page): a locked request asks for the PIN, then it is sent again
  // with the unlock token (header x-bk-unlock; it lasts two minutes after its last use). Kept for this tab only.
  const UNLOCK_SS = 'bkap-pi-unlock';
  let unlock = ''; try { unlock = sessionStorage.getItem(UNLOCK_SS) || ''; } catch {}
  const setUnlock = (t) => { unlock = String(t || ''); try { if (unlock) sessionStorage.setItem(UNLOCK_SS, unlock); else sessionStorage.removeItem(UNLOCK_SS); } catch {} };
  async function q(name, params = {}, quiet = false, pinned = false) {
    try {
      const r = await fetch(`/api/q/${name}?k=${encodeURIComponent(K)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(unlock ? { 'x-bk-unlock': unlock } : {}) }, body: JSON.stringify(params) });
      if (r.status === 403) {
        let lj = null; try { lj = await r.json(); } catch {}
        if (lj && lj.locked) {
          setUnlock('');
          if (!pinned && name !== 'lockUnlock' && await askPin()) return q(name, params, quiet, true);
          if (!quiet) toast(lj.error || 'Locked — enter the PIN', true);
          return { ok: false, locked: true, error: lj.error };
        }
        keyGone(); return { ok: false };
      }
      const j = await r.json();
      if (!quiet) { if (j.msg) toast(j.msg, j.ok === false); else if (j.ok === false && j.error) toast(j.error, true); }
      return j;
    } catch {
      if (!quiet) toast('Not connected to BK Audio Player on the Pi', true);
      return { ok: false };
    }
  }
  const cmd = (name, arg) => q('cmd', { name, arg }, true);
  // the PIN, asked in the action sheet (checked on the Pi: lockUnlock → the unlock token)
  let pinWait = null;
  function askPin() {
    if (pinWait) return pinWait.promise;
    let resolve; const promise = new Promise((res) => { resolve = res; });
    sheet('Operator lock', [{ html: `<div class="inline-form pin-form"><input id="pinIn" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="PIN" aria-label="PIN"><button class="btn primary" id="pinGo">Unlock</button></div><div class="sheet-sub pin-note" id="pinNote"></div>` }],
      'This is locked on the player. Type the PIN to go on.');
    pinWait = { resolve, promise };
    setTimeout(() => $('#pinIn')?.focus(), 60);
    return promise;
  }
  function pinDone(ok) { const p = pinWait; pinWait = null; closeSheet(); if (p) p.resolve(!!ok); }
  async function pinTry() {
    const pin = ($('#pinIn')?.value || '').trim(); if (!pin) return;
    const r = await q('lockUnlock', { pin }, true);
    if (!r || !r.ok || !r.token) { $('#pinIn').value = ''; $('#pinNote').textContent = (r && r.error) || 'Wrong PIN.'; $('#pinIn').focus(); return; }
    setUnlock(r.token);
    pinDone(true);
  }
  document.addEventListener('click', (e) => { if (e.target.closest('#pinGo')) pinTry(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'pinIn') { e.preventDefault(); pinTry(); } });
  function keyGone() { $('#gone').hidden = false; try { es && es.close(); } catch {} setTimeout(() => $('#keyIn')?.focus(), 50); }

  // ---------------- live state ----------------
  let st = {}, stAt = 0, es = null, connected = false;
  const seen = { qv: -1, dv: -1, pv: -1 };
  function setConn(ok) {
    connected = ok;
    $('#conn').classList.toggle('off', !ok);
    $('#conn').title = ok ? 'Connected' : 'Not connected';
    $('#banner').hidden = ok;
  }
  // a page left, or put in the background, lets go of its live updates and takes them again when it is shown: a phone
  // keeps only 6 connections to one server — the pages kept for the Back button holding theirs made the next page wait
  // for a free one (it looked frozen)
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
    const src = es = new EventSource(`/api/events?k=${encodeURIComponent(K)}`);
    src.addEventListener('state', (e) => { try { onState(JSON.parse(e.data)); } catch {} setConn(true); });
    // messages from the Pi ("Loop all: on", "Added 3 songs…"), also for what other pages do
    src.addEventListener('toast', (e) => { try { const t = JSON.parse(e.data); toast(t.msg, !!t.error); } catch {} });
    src.onopen = () => setConn(true);
    src.onerror = () => {
      if (es !== src) return;
      setConn(false);
      if (src.readyState === 2) {              // closed for good (e.g. the player restarted): check the key, try again
        fetch(`/api/status?k=${encodeURIComponent(K)}`).then((r) => { if (r.status === 403) keyGone(); else setTimeout(connect, 2000); }, () => setTimeout(connect, 3000));
      }
    };
  }
  async function poll() {   // old browsers without live updates
    try { const r = await fetch(`/api/status?k=${encodeURIComponent(K)}`); if (r.status === 403) return keyGone(); onState(await r.json()); setConn(true); } catch { setConn(false); }
  }
  function onState(s) {
    const prev = st;
    st = s || {}; stAt = performance.now();
    // which player this phone controls: its own name (Settings › This Pi › Name) in the top bar and the tab
    if (st.name !== prev.name) { const pn = $('#pName'); if (pn) { pn.textContent = st.name || ''; pn.hidden = !st.name; } }
    // pre-listen turned on / off on the player: its tab, menu entry and sound card row follow
    if ((st.cueOn === false) !== (prev.cueOn === false)) { document.body.classList.toggle('cue-off', st.cueOn === false); buildNav(); }
    // the TV screen turned on / off (Settings › TV screen in the full page): its tab follows
    if (tvOn() !== !!(prev.tv && prev.tv.on)) buildNav();
    renderTv();
    clockBanner();
    keyBanner();
    renderNow();
    renderCue();
    renderTimer();
    renderExtras();
    if (queueShown() && st.qv !== seen.qv) loadQueue();
    else if (queueShown()) markCurrent();
    if (view === 'sound' && (st.dv !== seen.dv || st.out !== prev.out || st.cueCard !== prev.cueCard || st.cueMissing !== prev.cueMissing || st.leveling !== prev.leveling || st.transition !== prev.transition || st.fadeLen !== prev.fadeLen)) loadSound();
    if (view === 'playlists' && st.pv !== seen.pv) loadPlaylists();
  }
  const livePos = () => {
    if (!st.duration) return st.position || 0;
    const p = (st.position || 0) + (st.playing ? ((performance.now() - stAt) / 1000) * (st.speed || 1) : 0);
    return Math.min(p, st.duration);
  };
  const liveCuePos = () => {
    const c = st.cue; if (!c) return 0;
    const p = (c.position || 0) + (c.playing ? ((performance.now() - stAt) / 1000) * (c.speed || 1) : 0);
    return c.duration ? Math.min(p, c.duration) : p;
  };
  const setRange = (el, frac) => { el.value = String(Math.round(frac * 1000)); el.style.setProperty('--p', (frac * 100).toFixed(2) + '%'); };

  // ---------------- now playing ----------------
  let dragSeek = false, dragVol = false, dragCueSeek = false, dragCueVol = false, lastFit = '';
  function renderNow() {
    renderNowParts();
    // a longer title / the pre-listen bar can change the player's height: check it still fits its box
    const fit = `${st.title || ''}|${!!st.cue}|${st.next || ''}|${st.phone ? st.phone.name : ''}`;
    if (fit !== lastFit) { lastFit = fit; if (wide()) updateCompact(); }
  }
  function renderNowParts() {
    // a phone plays through the Pi (Bluetooth): it is what plays now; the song waits
    const ph = st.phone;
    $('#btNow').hidden = !ph;
    const after = !ph ? '' : ph.after === 'stop' ? ' and stays stopped when the phone disconnects' : !ph.resume ? ''
      : ph.after === 'next' ? '; the next song plays when the phone disconnects' : ' and goes on when the phone disconnects';
    if (ph) $('#btNowText').innerHTML = `<b>Bluetooth: “${esc(ph.name)}”</b> is playing through the Pi. The music is paused${after}.`;
    $('#title').textContent = ph ? ph.name : st.title || (connected ? 'Nothing playing' : 'Connecting…');
    $('#sub').textContent = ph ? `Playing from a phone over Bluetooth${st.title ? ` — paused: ${st.title}` : ''}`
      : st.folder || (st.queue ? `${st.queue} song${st.queue === 1 ? '' : 's'} in the queue` : (st.title === undefined ? '' : 'The queue is empty'));
    $('#pp').innerHTML = ic(st.playing ? 'pause' : 'play');
    const on = { loopAll: st.loop === 'all', loopOne: st.loop === 'one', shuffle: !!st.shuffle, stopEach: !!st.stopEach, removePlayed: !!st.removePlayed, clearEnd: !!st.clearEnd };
    for (const b of $$('[data-t]')) b.classList.toggle('on', !!on[b.dataset.t]);
    if (!dragVol) { $('#vol').value = st.volume ?? 80; $('#vol').style.setProperty('--p', (st.muted ? 0 : st.volume ?? 80) + '%'); $('#volNum').textContent = st.muted ? 'off' : (st.volume ?? '') + ''; }
    // (scheduled songs play at their schedule's own volume: the slider is theirs meanwhile — amber — yours is back after them)
    $('#volNum').classList.toggle('vol-sched', !!st.volSched);
    $('#volNum').title = st.volSched ? `Scheduled songs: their own volume. Yours (${st.volOwn ?? ''}%) is back after them.` : '';
    $('#mute').innerHTML = ic(st.muted || st.volume === 0 ? 'mute' : 'vol');
    if (st.speed && $('#speed').options.length) $('#speed').value = String(st.speed);
    // (silent before a song with a set time — the song above is that one: until when · music fills the silence: the song above
    // is the folder's, and Next plays another one of it)
    const hold = st.wait && st.wait.kind === 'hold' ? st.wait : null, gm = st.gapMus;
    $('#next').textContent = gm ? `Music from “${gm.folder}”${hold && hold.hm ? ` until ${hm12(hold.hm)}` : ''} — then ${(st.wait && st.wait.next) || 'the next song'}` : hold ? `Silence until ${hold.hm ? hm12(hold.hm) : 'its set time'} — press Play to start it now` : st.next ? `Next: ${st.next}` : '';
    $('#cueMini').hidden = !st.cue;
    if (st.cue) $('#cueMiniName').textContent = 'Pre-listen: ' + st.cue.name;
    // which player (its own name: Settings › This Pi) — not the song (it shows on the page)
    document.title = st.name ? `${st.name} — BK Audio Player remote` : 'BK Audio Player — remote';
    tick();
  }
  function tick() {
    const d = st.duration || 0, p = livePos();
    if (!dragSeek) { setRange($('#seek'), d ? p / d : 0); $('#cur').textContent = fmt(p); }
    $('#left').textContent = d ? '−' + fmt(d - p) : '';
    if (st.cue) {
      const c = st.cue, cp = liveCuePos();
      $('#cueMiniT').textContent = `${fmt(cp)} / ${fmt(c.duration)}`;
      if (!dragCueSeek) { setRange($('#cueSeek'), c.duration ? cp / c.duration : 0); $('#cueCur').textContent = fmt(cp); }
      $('#cueDur').textContent = fmt(c.duration);
    }
    if (st.sleep && typeof st.sleep === 'number') {
      const left = Math.max(0, st.sleep - (performance.now() - stAt) / 1000);
      $('#tLeft').textContent = 'Stops in ' + fmt(left);
    }
  }
  setInterval(tick, 250);

  // ---------------- 1.3.0: the announcement button, the next "Stop at" time, the recording (its time, Marker, Stop) ----------------
  const hmOfMs = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const srvMs = () => (typeof st.now === 'number' && st.now > 1e12 ? st.now + (performance.now() - stAt) : Date.now());
  // (a recording in parts — “New file”: secs is the time in the file being written, allSecs the whole recording's: that is shown)
  function recSecsNow(r) { return (r.allSecs > r.secs ? +r.allSecs : +r.secs || 0) + (r.paused ? 0 : Math.max(0, r.secsAt ? (srvMs() - r.secsAt) / 1000 : (performance.now() - stAt) / 1000)); }
  function renderExtras() {
    const ann = st.ann && st.ann.on ? st.ann : null, sa = st.stopAt && st.stopAt.time ? st.stopAt : null, rec = st.rec && st.rec.on ? st.rec : null;
    $('#extras').hidden = !ann && !sa;
    const a = $('#annBtn');
    a.hidden = !ann;
    if (ann) {
      a.classList.toggle('on', !!ann.active); a.setAttribute('aria-pressed', String(!!ann.active));
      a.querySelector('.lbl').textContent = ann.active ? `Announcement — music at ${ann.level || 20}%` : 'Announcement';
    }
    const c = $('#stopAtChip');
    c.hidden = !sa;
    if (sa) {
      const left = Math.ceil(((+sa.at || 0) - srvMs()) / 1000);
      c.innerHTML = `${ic('timer')}<span>Stops at <b>${esc(hm12(sa.time))}</b>${sa.daily ? ' every day' : ''}${left > 0 && left <= 60 ? ` · ${left}s` : sa.more > 0 ? ` +${sa.more}` : ''}</span>`;
      c.classList.toggle('soon', left > 0 && left <= 60);
      c.title = `The music ${sa.kind === 'start' ? 'starts to fade out' : 'is silent'} at ${hm12(sa.time)} and stops — change it in the full page (the button above the heart)`;
    }
    const rn = $('#recNow');
    rn.hidden = !rec;
    if (rec) {
      rn.classList.toggle('paused', !!rec.paused);
      $('#recT').textContent = (rec.quiet ? 'No sound comes in · ' : rec.paused ? 'Paused · ' : 'Recording · ') + fmt(recSecsNow(rec));
      const left = rec.stopAt && rec.stopAt.at ? (rec.stopAt.at - srvMs()) / 1000 : null;
      $('#recLeft').hidden = !(left !== null && left > 0 && left <= 1800);
      if (left !== null && left > 0 && left <= 1800) $('#recLeft').textContent = '■ ' + fmt(left);
      rn.title = `${rec.file || ''}${rec.marks ? ` · ${rec.marks} marker${rec.marks === 1 ? '' : 's'}` : ''}`;
    }
  }
  setInterval(() => { if ((st.rec && st.rec.on) || st.stopAt) renderExtras(); }, 1000);
  $('#annBtn').insertAdjacentHTML('afterbegin', ic('announce'));
  $('#annBtn').addEventListener('click', () => { if (st.ann && st.ann.on) { st.ann = { ...st.ann, active: !st.ann.active }; renderExtras(); q('announce', { on: st.ann.active }); } });
  $('#recMark').insertAdjacentHTML('afterbegin', ic('marker'));
  $('#recStop').insertAdjacentHTML('afterbegin', ic('stop'));
  $('#recMark').addEventListener('click', () => q('recMark', {}));
  $('#recStop').addEventListener('click', () => {
    const r = st.rec && st.rec.on ? st.rec : null; if (!r) return;
    sheet('Stop the recording and save it?', [{ label: 'Stop and save', icon: 'stop', danger: true, run: () => q('recStop', {}) }, { label: 'Keep recording', icon: 'rec', run: () => {} }],
      `${r.file || ''} · ${fmt(recSecsNow(r))} recorded. It keeps recording until you choose.`);
  });
  $$('[data-p]').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.a;
    cmd(b.dataset.p, a !== undefined ? Number(a) : undefined);
    if (b.dataset.p === 'playpause') { st.playing = !st.playing; st.position = livePos(); stAt = performance.now(); renderNow(); }
  }));
  $('#pp').innerHTML = ic('play');
  $('[data-p="prev"]').innerHTML = ic('prev'); $('[data-p="next"]').innerHTML = ic('next');
  $('[data-p="jump"][data-a="-10"]').innerHTML = ic('back10');
  $('[data-p="jump"][data-a="10"]').innerHTML = ic('fwd10');
  $$('[data-ico]').forEach((b) => b.insertAdjacentHTML('afterbegin', ic(b.dataset.ico)));   // icon buttons (names only with "Show button names")
  $$('.i-cue').forEach((e) => { e.innerHTML = ic('cue'); });
  $$('[data-t]').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.t;
    if (t === 'loopAll') q('set', { what: 'loop', value: st.loop === 'all' ? 'off' : 'all' });
    else if (t === 'loopOne') q('set', { what: 'loop', value: st.loop === 'one' ? 'off' : 'one' });
    else q('set', { what: t, value: !st[t] });
  }));
  const seek = $('#seek');
  seek.addEventListener('input', () => { dragSeek = true; const f = seek.value / 1000; seek.style.setProperty('--p', f * 100 + '%'); $('#cur').textContent = fmt(f * (st.duration || 0)); });
  seek.addEventListener('change', () => {
    const s = (seek.value / 1000) * (st.duration || 0);
    dragSeek = false;
    if (st.duration) { cmd('seek', s); st.position = s; stAt = performance.now(); }
  });
  const vol = $('#vol');
  const sendVol = debounce((v) => { cmd('volume', v); setTimeout(() => { dragVol = false; }, 400); }, 120);
  vol.addEventListener('input', () => { dragVol = true; vol.style.setProperty('--p', vol.value + '%'); $('#volNum').textContent = vol.value; sendVol(+vol.value); });
  $('#mute').addEventListener('click', () => cmd('mute'));
  $('#speed').addEventListener('change', (e) => q('set', { what: 'speed', value: e.target.value }));
  $('#cueMini').addEventListener('click', () => show(prefs.sections.cue ? 'cue' : 'now'));
  $('.i-bt').innerHTML = ic('bt');
  $('#btBack').addEventListener('click', () => q('btBack'));

  // ---------------- navigation ----------------
  let view = 'now';
  const wide = () => matchMedia('(min-width: 740px)').matches;
  // (pre-listen turned off on the player: its tab goes; the TV screen's tab only while it is turned on)
  const tvOn = () => !!(st.tv && st.tv.on);
  const enabled = () => SECTIONS.filter(([id]) => id === 'now' || (prefs.sections[id] && !(id === 'cue' && st.cueOn === false) && !(id === 'tv' && !tvOn())));
  const comboNow = () => view === 'now' && !wide() && !!prefs.combo;     // portrait Now screen with the queue on it
  const queueShown = () => view === 'queue' || comboNow();
  // compact player: with the queue on the same screen, or a short landscape screen (phone held sideways);
  // the top bar / menu bar heights let the docked player sit exactly between them
  function updateCompact() {
    const b = document.body.classList, top = $('.top'), nav = $('#bottom');
    if (top) document.documentElement.style.setProperty('--toph', top.offsetHeight + 'px');
    if (nav && nav.offsetHeight) document.documentElement.style.setProperty('--navh', nav.offsetHeight + 'px');
    if (wide()) {
      // tablet / sideways: the player box is as tall as the screen; the smaller player only when the normal one doesn't fit
      const now = $('.view.now'), over = () => now.scrollHeight > now.clientHeight + 1;
      b.remove('compact-player', 'tight');
      if (over()) b.add('compact-player');
      if (over()) b.add('tight');
    } else {
      b.toggle('compact-player', !!prefs.combo);
      b.toggle('tight', comboNow());
    }
  }
  addEventListener('resize', updateCompact);

  // a scroll bar that always shows beside a list that scrolls inside its box (tablet / sideways);
  // drag it, or tap above / below it for a page up / down
  function addScrollbar(list) {
    const bar = document.createElement('div'); bar.className = 'vbar'; bar.hidden = true;
    const thumb = document.createElement('div'); thumb.className = 'vthumb'; bar.appendChild(thumb);
    list.after(bar);
    const update = () => {
      const sh = list.scrollHeight, ch = list.clientHeight;
      if (!wide() || !list.offsetParent || sh <= ch + 1) { bar.hidden = true; return; }
      bar.hidden = false;
      bar.style.top = list.offsetTop + 'px'; bar.style.height = ch + 'px';
      const th = Math.max(36, (ch * ch) / sh);
      thumb.style.height = th + 'px';
      thumb.style.transform = `translateY(${(list.scrollTop / (sh - ch)) * (ch - th)}px)`;
    };
    list.addEventListener('scroll', update, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(update).observe(list);
    new MutationObserver(update).observe(list, { childList: true });
    addEventListener('resize', update);
    thumb.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      try { thumb.setPointerCapture(e.pointerId); } catch {}
      thumb.classList.add('drag');
      const y0 = e.clientY, s0 = list.scrollTop, k = (list.scrollHeight - list.clientHeight) / Math.max(1, list.clientHeight - thumb.offsetHeight);
      const move = (ev) => { list.scrollTop = s0 + (ev.clientY - y0) * k; };
      const up = () => { thumb.classList.remove('drag'); thumb.removeEventListener('pointermove', move); thumb.removeEventListener('pointerup', up); thumb.removeEventListener('pointercancel', up); };
      thumb.addEventListener('pointermove', move); thumb.addEventListener('pointerup', up); thumb.addEventListener('pointercancel', up);
    });
    bar.addEventListener('pointerdown', (e) => {
      if (e.target !== bar) return;
      const r = thumb.getBoundingClientRect();
      list.scrollBy({ top: (e.clientY < r.top ? -1 : 1) * list.clientHeight * 0.9, behavior: 'smooth' });
    });
  }
  $$('.panes .view > .list').forEach(addScrollbar);
  function buildNav() {
    const en = enabled();
    $('#tabs').innerHTML = en.filter((s) => s[0] !== 'now').map(([id, l, i]) => `<button data-go="${id}" title="${l}" aria-label="${l}">${ic(i)}<span>${l}</span></button>`).join('');
    const main = en.length > 5 ? en.slice(0, 4) : en, rest = en.length > 5 ? en.slice(4) : [];
    $('#bottom').innerHTML = main.map(([id, l, i]) => `<button data-go="${id}" title="${l}" aria-label="${l}">${ic(i)}<span>${l === 'Now playing' ? 'Now' : l}</span></button>`).join('') +
      (rest.length ? `<button data-go="more" title="More" aria-label="More">${ic('grid')}<span>More</span></button>` : '');
    $('#moreGrid').innerHTML = rest.map(([id, l, i]) => `<button data-go="${id}" class="tile">${ic(i)}<span>${l}</span></button>`).join('') +
      `<button class="tile" data-cust>${ic('gear')}<span>Customize</span></button>` +
      `<a class="tile" href="${esc(FULL_URL)}">${ic('monitor')}<span>Full page</span></a>`;
    if (!en.some((s) => s[0] === view) && view !== 'more') view = 'now';
    show(view);
  }
  function show(v) {
    if (wide() && (v === 'now' || v === 'more')) v = enabled().find((s) => s[0] !== 'now')?.[0] || 'now';
    view = v;
    document.body.classList.toggle('on-now', v === 'now');
    $$('.view').forEach((el) => el.classList.toggle('active', el.dataset.view === v));
    const inMore = !wide() && !$('#bottom').querySelector(`[data-go="${v}"]`) && v !== 'now';
    $$('[data-go]').forEach((b) => b.classList.toggle('on', b.dataset.go === v || (inMore && b.dataset.go === 'more')));
    if (!wide()) window.scrollTo({ top: 0 });
    updateCompact();
    if (queueShown()) loadQueue();
    if (v === 'library') libRender();
    if (v === 'playlists') loadPlaylists();
    if (v === 'sound') loadSound();
    if (v === 'timer') loadTimer();
    if (v === 'cue') loadCue();
    if (v === 'tv') renderTv();
  }
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-go]'); if (g) { show(g.dataset.go); return; }
    if (e.target.closest('[data-cust]')) openCustomize();
  });
  matchMedia('(min-width: 740px)').addEventListener?.('change', () => show(view));

  // ---------------- action sheet ----------------
  let sheetActions = [];
  function sheet(title, actions, sub) {
    $('#sheetTitle').innerHTML = esc(title) + (sub ? `<div class="sheet-sub">${esc(sub)}</div>` : '');
    sheetActions = actions.filter(Boolean);
    $('#sheetBody').innerHTML = sheetActions.map((a, i) => a.html ? a.html : `<button class="sheet-btn${a.danger ? ' danger' : ''}" data-i="${i}">${a.icon ? ic(a.icon) : ''}<span>${esc(a.label)}</span></button>`).join('');
    $('#sheet').hidden = false;
  }
  const closeSheet = () => {
    $('#sheet').hidden = true;
    if (pinWait) { const p = pinWait; pinWait = null; p.resolve(false); }      // (the PIN sheet closed without the PIN)
  };
  $('#sheet').addEventListener('click', (e) => {
    if (e.target === $('#sheet') || e.target.closest('[data-close]')) return closeSheet();
    const b = e.target.closest('[data-i]'); if (!b) return;
    const a = sheetActions[+b.dataset.i];
    if (a && a.run) { if (!a.keep) closeSheet(); a.run(); }
  });
  function confirmSheet(title, label, run, danger) {
    sheet(title, [{ label, icon: danger ? 'trash' : 'load', danger, run }]);
  }

  // add to a playlist: choose one of the saved playlists, or type a new name
  async function choosePlaylist(paths) {
    const r = await q('playlists', {}, true);
    const items = (r.items || []);
    sheet('Add to playlist', [
      ...items.map((p) => ({ label: `${p.name}  (${p.count})`, icon: 'save', run: () => q('playlistAdd', { name: p.name, paths }) })),
      { html: `<div class="inline-form" style="margin-top:6px"><input id="newPl" placeholder="New playlist name" autocomplete="off"><button class="btn primary" id="newPlGo">Add</button></div>` },
    ], items.length ? '' : 'No saved playlists yet: type a name to make one');
    const go = () => { const n = $('#newPl').value.trim(); if (!n) return toast('Type a name for the playlist', true); closeSheet(); q('playlistAdd', { name: n, paths }); };
    $('#newPlGo').onclick = go;
    $('#newPl').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
  // a folder in the queue (one entry: some of its songs play in turn) and the timing of an entry (set on the full page): shown, not edited here
  const isFolder = (t) => !!t && t.kind === 'folder';
  const hm12 = (hm) => { if (!st.clock12 || !/^\d\d:\d\d/.test(hm || '')) return hm || ''; const h = +hm.slice(0, 2); return `${h % 12 || 12}:${hm.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`; };
  const hms12 = (t) => { if (!st.clock12 || !/^\d\d:\d\d:\d\d/.test(t || '')) return t || ''; const h = +t.slice(0, 2); return `${h % 12 || 12}:${t.slice(3, 8)} ${h < 12 ? 'AM' : 'PM'}`; };
  function timingExtra(t) {
    const out = [];
    if (t.endAt && t.endAt.hm) out.push('ends ' + hm12(t.endAt.hm) + (t.endAt.hms ? ', starts ' + hms12(t.endAt.hms) : ''));      // (“End at a time…”: when it ends, and the start the Pi worked out)
    else if (t.at && t.at.hm) out.push('at ' + hm12(t.at.hm));
    if (t.at && (t.hold || t.holdMus)) out.push((t.holdMus ? `music from “${t.holdMus}” before it` : 'silence before it') + (t.holdSecs > 0 && !t.holdIdle ? ' ' + fmt(t.holdSecs) : ''));      // (the songs below it wait for it)
    if (isFolder(t) && t.pf && (t.pf.for || t.pf.until)) out.push(t.pf.until ? 'until ' + hm12(t.pf.until) : 'for ' + fmt(t.pf.for));
    else if (!isFolder(t) && t.cutEff && t.cutEff.secs) out.push('first ' + fmt(t.cutEff.secs));
    if (t.waitNext) out.push('wait for the next set time');
    else if (t.waitUntil) out.push('wait until ' + hm12(t.waitUntil));
    else if (t.waitAfter > 0) out.push('wait ' + fmt(t.waitAfter));
    if (t.waitMus) out.push(`music from “${t.waitMus}” in the wait`);
    if (t.stopAfter) out.push('stops after');
    if (t.fill) out.push('default folder — the queue has ended');      // (Settings › Playback › default folder, on the full page)
    return out.join(' · ');
  }
  // “End at a time…” for one song of the queue: the Pi works out when it has to start (setEndAt — with preview it only
  // says when that would be: the note under the time). Until then the queue passes the song over.
  function endAtSheet(t) {
    sheet('End at a time', [{ html: `<div class="inline-form"><input id="endAtIn" type="time" step="60" value="${esc((t.endAt && t.endAt.hm) || '')}" aria-label="The time it ends at"><button class="btn primary" id="endAtGo">Set</button></div><div class="sheet-sub" id="endAtNote"></div>` }], t.name);
    let asked = null;
    const say = (words, bad) => { const n = $('#endAtNote'); n.textContent = words; n.classList.toggle('bad', !!bad); };
    const look = async () => {
      const hm = $('#endAtIn').value.slice(0, 5);
      if (!/^\d\d:\d\d$/.test(hm)) { asked = null; say('Choose the time the song should end — the Pi works out when it has to start.'); return; }
      asked = hm; say('Reading the length of the song…');
      const r = await q('setEndAt', { id: t.id, time: hm, preview: true }, true);
      if (asked !== hm) return;                       // (another time was chosen meanwhile)
      say(r.ok ? r.note || '' : r.error || 'Not connected to the Pi, or this Pi can’t do this yet', !r.ok);
    };
    $('#endAtIn').oninput = look;
    $('#endAtGo').onclick = async () => {
      const hm = $('#endAtIn').value.slice(0, 5); if (!/^\d\d:\d\d$/.test(hm)) return toast('Choose the time', true);
      const r = await q('setEndAt', { id: t.id, time: hm });       // (the Pi says it: “Name” ends at 07:00 — it starts at 06:55:12)
      if (r.ok) closeSheet();
    };
    look();
  }
  // the silence before a set time, and the wait after a song: music from the default folder in it, or silent (another folder:
  // on the full page)
  const hasWait = (t) => t.waitAfter > 0 || !!t.waitUntil || !!t.waitNext;
  function gapActions(t) {
    const f = st.fill || {}, out = [], wall = t.gapFill !== undefined ? t.gapFill : f.gaps ? '*' : '';
    if (t.at && !t.ffg && !t.pass && f.folder && wall !== '*') out.push({ label: `Music before it — from “${f.name}”`, icon: 'vol', run: () => q('gapFill', { id: t.id, kind: 'wall', with: '*' }) });
    if (t.at && !t.ffg && !t.pass && wall) out.push({ label: 'No music before it — silence', icon: 'x', run: () => q('gapFill', { id: t.id, kind: 'wall', with: '' }) });
    if (hasWait(t) && f.folder && t.waitFill !== '*') out.push({ label: `Music in the wait after it — from “${f.name}”`, icon: 'vol', run: () => q('gapFill', { id: t.id, kind: 'wait', with: '*' }) });
    if (hasWait(t) && t.waitFill) out.push({ label: 'No music in the wait after it', icon: 'x', run: () => q('gapFill', { id: t.id, kind: 'wait', with: '' }) });
    if (t.at && t.pass) out.push({ label: 'Keep its place — the songs below play after it', icon: 'list', run: () => q('atFill', { id: t.id, on: false }) });
    return out;
  }
  function songActions(t, where) {
    const path = t.path;
    if (isFolder(t)) {       // (nothing to pre-listen, favourite or put in a playlist: the full page has its options)
      sheet(t.name, [
        { label: 'Play now', icon: 'play', run: () => q('playAt', { id: t.id }, true) },
        { label: 'Play next', icon: 'playNext', run: () => q('nextAt', { id: t.id }) },
        { label: 'Move to the top', icon: 'top', run: () => q('moveAt', { id: t.id, to: 'top' }, true) },
        { label: 'Move to the bottom', icon: 'bottom', run: () => q('moveAt', { id: t.id, to: 'bottom' }, true) },
        t.hold && { label: 'No silence before it — fill with songs', icon: 'list', run: () => q('atFill', { id: t.id }) },
      ...gapActions(t),
        { label: 'Remove from the queue', icon: 'trash', danger: true, run: () => q('removeAt', { id: t.id }) },
      ], 'Folder — some of its songs play in turn');
      return;
    }
    const base = [
      { label: 'Play now', icon: 'play', run: () => where === 'queue' ? q('playAt', { id: t.id }, true) : q('add', { paths: [path], how: 'play' }) },
      { label: 'Play next', icon: 'playNext', run: () => where === 'queue' ? q('nextAt', { id: t.id }) : q('add', { paths: [path], how: 'next' }) },
      where !== 'queue' && { label: 'Add to the queue', icon: 'plus', run: () => q('add', { paths: [path], how: 'add' }) },
      prefs.sections.cue && st.cueOn !== false && { label: 'Pre-listen', icon: 'cue', run: async () => { const r = await q('cue', where === 'queue' ? { act: 'start', id: t.id } : { act: 'start', path }); if (r.ok) show('cue'); } },
    ];
    const queueOnly = where === 'queue' ? [
      { label: 'Move up', icon: 'up', run: () => q('moveAt', { id: t.id, to: 'up' }, true) },
      { label: 'Move down', icon: 'down', run: () => q('moveAt', { id: t.id, to: 'down' }, true) },
      { label: 'Move to the top', icon: 'top', run: () => q('moveAt', { id: t.id, to: 'top' }, true) },
      { label: 'Move to the bottom', icon: 'bottom', run: () => q('moveAt', { id: t.id, to: 'bottom' }, true) },
      // (one song that has an end: not a live stream, not a scheduled song, not a song of a folder's turn)
      !t.live && !t.sched && !t.ffg && { label: t.endAt && t.endAt.hm ? `Ends at ${hm12(t.endAt.hm)} — change…` : 'End at a time…', icon: 'timer', run: () => endAtSheet(t) },
      t.hold && { label: 'No silence before it — fill with songs', icon: 'list', run: () => q('atFill', { id: t.id }) },
      ...gapActions(t),
      t.at && !t.sched && { label: 'Cancel the set time', icon: 'x', run: () => q('playAt', { ids: [t.id], time: '' }) },
    ] : [];
    const tail = [
      prefs.sections.playlists && { label: 'Add to playlist…', icon: 'save', run: () => choosePlaylist([path]) },
      !t.yt && { label: t.fav ? 'Remove from favourites' : 'Add to favourites', icon: t.fav ? 'heartFill' : 'heart', run: async () => { await q('fav', { path }); t.fav = !t.fav; if (view === 'library') libRender(); } },
      where === 'queue' && { label: 'Remove from the queue', icon: 'trash', danger: true, run: () => q('removeAt', { id: t.id }) },
    ];
    sheet(t.name, [...base, ...queueOnly, ...tail], t.sub);
  }
  function songRow(t, i, cur) {
    const fold = isFolder(t), tm = timingExtra(t);
    return `<div class="row${cur ? ' cur' : ''}${t.ffg ? ' kid' : ''}" data-i="${i}" data-n="${t.num ?? i + 1}"${fold ? ' data-fold="1"' : ''}${t.id ? ` data-id="${t.id}"` : ''}>
      <span class="num">${fold ? ic('folder') : cur && st.playing && !st.gapMus ? ic('vol') : (t.num ?? i + 1)}</span>
      <div class="t"><div class="name">${esc(t.name)}</div><div class="sub">${fold ? `Folder${t.finfo && t.finfo.total ? ` · ${t.finfo.played} of ${t.finfo.total} played` : ''}` : esc(t.sub)}${t.extra ? ' · ' + esc(t.extra) : ''}${tm ? ' · ' + esc(tm) : ''}</div></div>
      ${t.fav && !fold ? `<span class="dur" style="color:#ff5c9a">${ic('heartFill')}</span>` : ''}<span class="dur">${t.dur ? fmt(t.dur) : ''}</span>
      <button class="dots" aria-label="More">${ic('more')}</button></div>`;
  }

  // ---------------- queue ----------------
  let queue = { items: [] }, qShow = 300;
  async function loadQueue() {
    const r = await q('queue', {}, true);
    if (!r.ok) return;
    queue = r; seen.qv = r.version;
    renderQueue();
  }
  function renderQueue() {
    const items = queue.items || [];
    const nf = items.filter(isFolder).length, ns = items.length - nf;
    $('#qCount').textContent = `${ns} song${ns === 1 ? '' : 's'}${nf ? ` + ${nf} folder${nf === 1 ? '' : 's'}` : ''}`;
    const cur = items.findIndex((t) => t.id === st.currentId);
    const n = Math.min(items.length, Math.max(qShow, cur + 40));
    $('#qList').innerHTML = items.length ? (() => { let c = 0; return items.slice(0, n).map((t, i) => songRow(t.ffg ? { ...t, num: '' } : { ...t, num: ++c }, i, i === cur)).join(''); })() : '<div class="empty">The queue is empty.<br>Add songs from the Library or YouTube.</div>';
    $('#qMore').hidden = n >= items.length;
    $('#qMore').textContent = `Show more (${items.length - n} left)`;
  }
  function markCurrent() {
    const rows = $$('#qList .row');
    for (const r of rows) {
      const cur = +r.dataset.id === st.currentId;
      // (the number the row was drawn with: a folder keeps its icon, the songs a folder picked have none)
      if (cur !== r.classList.contains('cur')) { r.classList.toggle('cur', cur); r.querySelector('.num').innerHTML = r.dataset.fold ? ic('folder') : cur && st.playing && !st.gapMus ? ic('vol') : r.dataset.n; }
    }
  }
  $('#qList').addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const t = queue.items[+row.dataset.i]; if (t) songActions(t, 'queue');
  });
  $('#qMore').addEventListener('click', () => { qShow += 300; renderQueue(); });
  $('#qFind').addEventListener('click', () => { const r = $('#qList .row.cur'); if (r) r.scrollIntoView({ block: 'center', behavior: 'smooth' }); else toast('Nothing is playing'); });
  $('#qClear').addEventListener('click', () => confirmSheet('Clear the queue? (the song that is playing stays)', 'Clear the queue', () => q('clearQueue'), true));

  // ---------------- library ----------------
  const lib = { mode: 'folders', root: null, key: '', q: '', items: [] };
  const libList = $('#libList');
  async function libRender() {
    $('#libX').hidden = !lib.q;
    $$('#libSeg button').forEach((b) => b.classList.toggle('on', !lib.q && b.dataset.c === lib.mode));
    $('#libCrumbs').innerHTML = ''; $('#libActions').innerHTML = '';
    if (lib.q) {
      const r = await q('search', { q: lib.q, limit: 300 }, true);
      if (!r.ok) return;
      lib.items = r.items;
      $('#libActions').innerHTML = r.items.length ? `<span class="muted" style="align-self:center">${r.total} found${r.total > r.items.length ? ` (first ${r.items.length} shown)` : ''}</span><button class="btn small" data-la="add">Add these ${r.items.length}</button>` : '';
      libList.innerHTML = r.items.length ? r.items.map((t, i) => songRow({ ...t, num: '' }, i)).join('') : '<div class="empty">No songs found.</div>';
      return;
    }
    if (lib.mode === 'folders') {
      if (!lib.root) {
        const r = await q('folders', {}, true);
        if (!r.ok) return;
        libList.innerHTML = r.items.length ? r.items.map((f) => `<div class="row${f.enabled ? '' : ' off'}" data-root="${esc(f.root)}"><span class="ico">${ic('folder')}</span>
          <div class="t"><div class="name">${esc(f.name)}</div><div class="sub">${f.missing ? 'not available' : f.scanning ? 'reading…' : `${f.count} songs`}${f.enabled ? '' : ' · not in search'}</div></div>
          <button class="dots" data-fmenu aria-label="More">${ic('more')}</button></div>`).join('') : '<div class="empty">No library folders yet. Add them in BK Audio Player.</div>';
        return;
      }
      const r = await q('browse', { root: lib.root, key: lib.key }, true);
      if (!r.ok) { lib.root = null; return libRender(); }
      $('#libCrumbs').innerHTML = `<button data-crumb="">All folders</button>` + r.crumbs.map((c, i) => `<span>›</span><button data-crumb="${i}">${esc(c)}</button>`).join('');
      $('#libActions').innerHTML = `<button class="btn small" data-fa="add">${ic('plus')}Add this folder</button><button class="btn small" data-fa="next">Play folder next</button><button class="btn small" data-fa="play">Play folder now</button>`;
      lib.items = r.songs;
      libList.innerHTML = r.subs.map((s) => `<div class="row" data-key="${esc(s.key)}"><span class="ico">${ic('folder')}</span><div class="t"><div class="name">${esc(s.name)}</div><div class="sub">${s.count} songs</div></div><button class="dots" data-fmenu aria-label="More">${ic('more')}</button></div>`).join('') +
        r.songs.map((t, i) => songRow({ ...t, num: '' }, i)).join('') || '<div class="empty">This folder is empty.</div>';
      lib.crumbKeys = r.crumbs.map((c, i) => r.key.split('/').slice(0, i).join('/'));
      return;
    }
    const r = await q('coll', { which: lib.mode }, true);
    if (!r.ok) return;
    lib.items = r.items;
    $('#libActions').innerHTML = r.items.length ? `<button class="btn small" data-la="add">Add all ${r.items.length}</button>` : '';
    libList.innerHTML = r.items.length ? r.items.map((t, i) => songRow({ ...t, num: '' }, i)).join('') : `<div class="empty">${{ fav: 'No favourites yet.', recent: 'Nothing played yet.', most: 'No play counts yet.', live: 'No YouTube live channels yet — add them on the full page: Settings › YouTube.' }[lib.mode]}</div>`;
  }
  const libSearch = debounce(() => { lib.q = $('#libQ').value.trim(); libRender(); }, 300);
  $('#libQ').addEventListener('input', libSearch);
  $('#libQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#libQ').blur(); } });
  $('#libX').innerHTML = ic('x');
  $('#libX').addEventListener('click', () => { $('#libQ').value = ''; lib.q = ''; libRender(); });
  $('#libSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (!b) return; $('#libQ').value = ''; lib.q = ''; lib.mode = b.dataset.c; if (lib.mode === 'folders') { lib.root = null; lib.key = ''; } libRender(); });
  function folderMenu(root, key, name) {
    sheet(name, [
      { label: 'Open', icon: 'folder', run: () => { lib.root = root; lib.key = key; libRender(); } },
      { label: 'Add this folder to the queue', icon: 'plus', run: () => q('addFolder', { root, key, how: 'add' }) },
      { label: 'Play this folder next', icon: 'playNext', run: () => q('addFolder', { root, key, how: 'next' }) },
      { label: 'Play this folder now', icon: 'play', run: () => q('addFolder', { root, key, how: 'play' }) },
    ], 'Includes the folders inside it');
  }
  libList.addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const menu = !!e.target.closest('[data-fmenu]');
    if (row.dataset.root !== undefined) {
      const name = row.querySelector('.name').textContent;
      if (menu) return folderMenu(row.dataset.root, '', name);
      lib.root = row.dataset.root; lib.key = ''; return libRender();
    }
    if (row.dataset.key !== undefined) {
      const name = row.querySelector('.name').textContent;
      if (menu) return folderMenu(lib.root, row.dataset.key, name);
      lib.key = row.dataset.key; return libRender();
    }
    const t = lib.items[+row.dataset.i]; if (t) songActions(t, 'library');
  });
  $('#libCrumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-crumb]'); if (!b) return;
    if (b.dataset.crumb === '') { lib.root = null; lib.key = ''; } else lib.key = lib.crumbKeys[+b.dataset.crumb] || '';
    libRender();
  });
  $('#libActions').addEventListener('click', (e) => {
    const la = e.target.closest('[data-la]'), fa = e.target.closest('[data-fa]');
    if (la) q('add', { paths: lib.items.map((t) => t.path), how: 'add' });
    if (fa) q('addFolder', { root: lib.root, key: lib.key, how: fa.dataset.fa });
  });

  // ---------------- playlists ----------------
  let pls = [];
  async function loadPlaylists() {
    const r = await q('playlists', {}, true);
    if (!r.ok) return;
    pls = r.items || []; seen.pv = st.pv;
    $('#plList').innerHTML = pls.length ? pls.map((p, i) => `<div class="row" data-i="${i}"><span class="ico">${ic('save')}</span>
      <div class="t"><div class="name">${esc(p.name)}</div><div class="sub">${p.count} song${p.count === 1 ? '' : 's'}</div></div>
      <button class="rbtn" data-pl="append">Append</button><button class="rbtn" data-pl="load">Load</button></div>`).join('') : r.offline && r.note ? `<div class="empty">${esc(r.note)}</div>` : '<div class="empty">No saved playlists yet.<br>Save the queue above to make one.</div>';      // (offline: the playlist folder is not connected)
  }
  $('#plList').addEventListener('click', (e) => {
    const row = e.target.closest('.row'); if (!row) return;
    const p = pls[+row.dataset.i]; if (!p) return;
    const b = e.target.closest('[data-pl]');
    const load = () => confirmSheet(`Replace the queue with “${p.name}”?`, `Load “${p.name}”`, () => q('playlistLoad', { name: p.name, replace: true }));
    if (b && b.dataset.pl === 'append') return q('playlistLoad', { name: p.name, replace: false });
    if (b && b.dataset.pl === 'load') return load();
    sheet(p.name, [
      { label: 'Append to the queue', icon: 'append', run: () => q('playlistLoad', { name: p.name, replace: false }) },
      { label: 'Load (replace the queue)', icon: 'load', run: load },
      { label: 'Add the playing song to it', icon: 'plus', run: () => q('playlistAdd', { name: p.name }) },
    ], `${p.count} songs`);
  });
  const savePl = async () => {
    const name = $('#plName').value.trim();
    if (!name) return toast('Type a name for the playlist', true);
    const r = await q('playlistSave', { name });
    if (r.ok) { $('#plName').value = ''; loadPlaylists(); }
  };
  $('#plSave').addEventListener('click', savePl);
  $('#plName').addEventListener('keydown', (e) => { if (e.key === 'Enter') savePl(); });

  // ---------------- YouTube ----------------
  const segValue = (id) => $(`#${id} .on`)?.dataset.v;
  for (const id of ['ytMode', 'ytWhere']) $('#' + id).addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; $$(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b)); });
  $('#ytAdd').addEventListener('click', async () => {
    const text = $('#ytText').value.trim();
    if (!text) return toast('Paste a YouTube link first', true);
    const b = $('#ytAdd'); b.disabled = true; b.textContent = 'Reading the links…';
    const r = await q('youtube', { text, mode: segValue('ytMode'), where: segValue('ytWhere') });
    b.disabled = false; b.textContent = 'Add to the queue';
    if (r.ok) $('#ytText').value = '';
  });

  // ---------------- pre-listen ----------------
  let cueOpts = false;
  async function loadCue() { await loadOptions(); renderCue(); }
  function renderCue() {
    const card = $('#cueCard');
    card.classList.toggle('missing', !!st.cueMissing);
    $('#cueCardName').textContent = (st.cueCard || 'System default') + (st.cueMissing ? ' — not connected' : '');
    const c = st.cue;
    $('#cueNone').hidden = !!c; $('#cueBox').hidden = !c;
    if (!c) return;
    $('#cueTitle').textContent = c.name;
    $('#cuePlay').classList.toggle('on', c.playing); $('#cuePause').classList.toggle('on', !c.playing);
    if (!dragCueVol) { $('#cueVol').value = c.volume; $('#cueVol').style.setProperty('--p', c.volume + '%'); $('#cueVolNum').textContent = c.volume; }
    if ($('#cueSpeed').options.length) $('#cueSpeed').value = String(c.speed || 1);
  }
  $('#cueBox').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) q('cue', { act: b.dataset.c }, !['toMain', 'next'].includes(b.dataset.c)); });
  $('#cueNextBtn').addEventListener('click', () => q('cue', { act: 'next' }));
  $('#cueCardChange').addEventListener('click', () => show(prefs.sections.sound ? 'sound' : view));
  [['back', 'back10'], ['play', 'play'], ['pause', 'pause'], ['stop', 'stop'], ['fwd', 'fwd10'], ['next', 'next']].forEach(([a, i]) => { $(`#cueBox [data-c="${a}"]`).innerHTML = ic(i); });
  const cueSeek = $('#cueSeek');
  cueSeek.addEventListener('input', () => { dragCueSeek = true; const f = cueSeek.value / 1000; cueSeek.style.setProperty('--p', f * 100 + '%'); $('#cueCur').textContent = fmt(f * (st.cue?.duration || 0)); });
  cueSeek.addEventListener('change', () => { dragCueSeek = false; if (st.cue?.duration) q('cue', { act: 'seek', v: (cueSeek.value / 1000) * st.cue.duration }, true); });
  const sendCueVol = debounce((v) => { q('cue', { act: 'volume', v }, true); setTimeout(() => { dragCueVol = false; }, 400); }, 120);
  $('#cueVol').addEventListener('input', (e) => { dragCueVol = true; e.target.style.setProperty('--p', e.target.value + '%'); $('#cueVolNum').textContent = e.target.value; sendCueVol(+e.target.value); });
  $('#cueSpeed').addEventListener('change', (e) => q('cue', { act: 'speed', v: e.target.value }, true));

  // ---------------- sound ----------------
  let options = null;
  async function loadOptions() {
    if (options) return options;
    const r = await q('options', {}, true);
    if (!r.ok) return null;
    options = r;
    const fill = (sel, list, val) => { sel.innerHTML = list.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join(''); if (val !== undefined) sel.value = String(val); };
    fill($('#speed'), r.speeds, st.speed); fill($('#cueSpeed'), r.speeds, st.cue?.speed || 1);
    fill($('#sTrans'), r.transitions, st.transition); fill($('#sFade'), r.fadeLens, st.fadeLen);
    fill($('#tSleep'), r.sleeps.filter((o) => o.value !== 'end'), '0');
    renderNow();
    return r;
  }
  async function loadSound() {
    await loadOptions();
    const r = await q('devices', {}, true);
    if (!r.ok) return;
    seen.dv = st.dv;
    const opt = (sel, which, cur, missing, name) => {
      let html = r.list.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
      if (missing) html += `<option value="${esc(cur)}">${esc(name || 'Saved sound card')} — not connected</option>`;
      sel.innerHTML = html; sel.value = cur;
      sel.style.color = which === 'cue' ? '#e5534b' : ''; sel.style.borderColor = missing ? 'var(--danger)' : '';
    };
    opt($('#sOut'), 'out', r.out, r.outMissing, r.outName);
    opt($('#sCue'), 'cue', r.cue, r.cueMissing, r.cueName);
    $('#sLevel').checked = !!st.leveling;
    if (options) { $('#sTrans').value = st.transition; $('#sFade').value = String(st.fadeLen); }
  }
  $('#sOut').addEventListener('change', (e) => q('setDevice', { which: 'out', id: e.target.value }).then(loadSound));
  $('#sCue').addEventListener('change', (e) => q('setDevice', { which: 'cue', id: e.target.value }).then(loadSound));
  // a change the Pi did not take (the operator lock's PIN not typed, not connected): the controls go back to what the Pi has
  const soundBack = (r) => { if (r && r.ok) return; $('#sLevel').checked = !!st.leveling; if (options) { $('#sTrans').value = st.transition; $('#sFade').value = String(st.fadeLen); } };
  $('#sLevel').addEventListener('change', (e) => q('set', { what: 'leveling', value: e.target.checked }).then(soundBack));
  $('#sTrans').addEventListener('change', (e) => q('set', { what: 'transition', value: e.target.value }).then(soundBack));
  $('#sFade').addEventListener('change', (e) => q('set', { what: 'fadeLen', value: e.target.value }).then(soundBack));

  // ---------------- sleep timer ----------------
  async function loadTimer() { await loadOptions(); renderTimer(); }
  function renderTimer() {
    const s = st.sleep;
    if (!s) $('#tLeft').textContent = 'Off';
    else if (s === 'end') $('#tLeft').textContent = 'After this song';
    $('#tEnd').classList.toggle('on', s === 'end');
    if (!s && $('#tSleep').options.length) $('#tSleep').value = '0';
  }
  $('#tSleep').addEventListener('change', (e) => q('set', { what: 'sleep', value: e.target.value }));
  $('#tEnd').addEventListener('click', () => q('set', { what: 'sleep', value: st.sleep === 'end' ? '0' : 'end' }));
  $('#tOff').addEventListener('click', () => q('set', { what: 'sleep', value: '0' }));

  // ---------------- TV screen (the picture on the TV at the Pi's HDMI port) ----------------
  // st.tv: { on, mode: pictures|videos|youtube, what: start|today|default|image|blank|none|youtube, name, held, shown,
  //          error, note, left, v, video, youtube, link, mute, sound, autoMuted, soundNote }
  let tvPickOpen = false, tvPics = [], tvPicsV = -1, tvImgKey = '', tvPickMode = '';
  const tvImg = (q) => `/api/tvimg?k=${encodeURIComponent(K)}&${q}`;
  const ytPic = (link) => { const id = (/[?&]v=([\w-]{11})/.exec(String(link || '')) || [])[1]; return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : ''; };
  // the buttons' words for pictures / videos / YouTube
  const TV_WORDS = {
    pictures: { auto: 'Picture of the day', default: 'Default picture', custom: 'Custom picture…', pick: 'Choose a picture', hint: 'A choice lasts until midnight; then the picture of the day shows again. The start screen (QR codes, address) shows for its time.' },
    videos: { auto: 'Video of the day', default: 'Default video', custom: 'Custom video…', pick: 'Choose a video', hint: 'A choice lasts until midnight; then the video of the day plays again (in a loop).' },
    youtube: { auto: 'YouTube link', default: 'Default picture', custom: 'Other link…', pick: 'Choose a link', hint: 'A choice lasts until midnight; then the YouTube link plays again.' },
    slideshow: { auto: 'Slideshow', default: 'Default picture', custom: 'Next picture ›', pick: '', hint: 'A choice lasts until midnight; then the slideshow plays again (with its background music).' },
  };
  function tvMode(t) {
    if (t.what === 'start') return 'start';
    if (!t.held) return 'auto';
    return t.what === 'image' ? 'custom' : t.what === 'none' ? 'default' : t.what;
  }
  function renderTv() {
    const t = st.tv;
    if (!t || !t.on) return;
    const m = TV_WORDS[t.mode] ? t.mode : 'pictures', w = TV_WORDS[m];
    const words = { start: 'Start screen', today: m === 'videos' ? 'Today’s video' : 'Today’s picture', default: t.video ? 'Default video' : t.held ? 'Default picture' : 'Default screen',
      image: m === 'videos' ? (t.sched && !t.held ? 'The scheduled video' : 'A chosen video') : (t.sched && !t.held ? 'The scheduled picture' : 'A chosen picture'),
      youtube: t.opening ? 'Opening the YouTube link…' : 'YouTube link', slides: 'Slideshow',
      blank: 'Black screen', none: 'Default screen (no default picture)', off: 'Off' };
    $('#tvTitle').textContent = (words[t.what] || t.what || '') + (t.what === 'start' && t.left ? ` (${t.left} s more)` : '') + (t.held && t.what !== 'start' ? ` — until ${t.holdUntil || 'midnight'}` : '');
    // the TV Scheduler: a time of its own on now (the tab's screen instead), or one set aside by hand (back to it)
    const base = { pictures: 'the picture of the day', videos: 'the video of the day', youtube: 'the YouTube link', slideshow: 'the slideshow' }[t.base] || 'the normal screen';
    $('#tvSched').hidden = !t.sched && !t.skipped;
    if (t.sched) { $('#tvSchedText').textContent = `TV Scheduler: ${t.sched.label} ${t.sched.from}–${t.sched.until}`; $('#tvSchedBtn').textContent = `Show ${base} now`; $('#tvSchedBtn').dataset.what = 'skip'; }
    else if (t.skipped) { $('#tvSchedText').textContent = `The TV Scheduler’s ${t.skipped.label} is set aside until ${t.skipped.until}`; $('#tvSchedBtn').textContent = 'Back to the TV Scheduler'; $('#tvSchedBtn').dataset.what = 'sched'; }
    $('#tvSub').textContent = [t.name && t.what !== 'start' ? t.name : '', t.video ? 'plays in a loop' : '', t.music ? `♪ ${t.music}` : '', t.note || ''].filter(Boolean).join(' · ');
    $('#tvErr').hidden = !t.error; $('#tvErr').textContent = t.error || '';
    // the picture on the TV (a small copy); a video's picture; YouTube's own; the start screen as it was made; black
    const key = t.slideshow && t.first ? `name=${encodeURIComponent(t.first)}&slide=1&v=${t.v}` : t.youtube ? `yt:${ytPic(t.link)}` : t.what === 'start' && !t.video ? `start=1&v=${t.v}` : t.name && t.what !== 'blank' ? `name=${encodeURIComponent(t.name)}${t.video ? '&video=1' : t.slide ? '&slide=1' : '&prev=1'}&v=${t.v}` : '';
    if (key !== tvImgKey) {
      tvImgKey = key;
      const url = key.startsWith('yt:') ? key.slice(3) : key ? tvImg(key) : '';
      $('#tvPic').style.backgroundImage = url ? `url("${url}")` : 'none';
    }
    // the words of the buttons follow the mode
    // (a TV Scheduler time of one picture / video / the default picture / black: "auto" is that scheduled screen)
    const fixed = t.sched && ['picture', 'video', 'default', 'black'].includes(t.sched.show);
    for (const k of ['auto', 'default', 'custom']) { const b = $(`#tvBtns [data-tv="${k}"]`); if (b) b.textContent = k === 'auto' && fixed ? 'The scheduled screen' : w[k]; }
    $('#tvHint').textContent = t.choiceUntil ? `A choice lasts until ${t.choiceUntil} — the next TV Scheduler change.` : w.hint;
    $('#tvPickTitle').textContent = w.pick;
    $('#tvAdd').hidden = m === 'youtube'; $('#tvYtAdd').hidden = m !== 'youtube';
    const mode = tvMode(t);
    $$('#tvBtns [data-tv]').forEach((b) => b.classList.toggle('on', b.dataset.tv === mode || (b.dataset.tv === 'custom' && tvPickOpen && m !== 'slideshow')));
    if (m === 'slideshow' && tvPickOpen) { tvPickOpen = false; $('#tvPick').hidden = true; }
    // the sound (videos, YouTube): mute; muted by itself while the music plays on the same card
    const sound = m !== 'pictures';
    $('#tvSound').hidden = !sound;
    if (sound) {
      $('#tvMute').textContent = t.mute ? '🔇 Muted' : '🔊 Sound on';
      $('#tvMute').classList.toggle('on', !!t.mute);
      $('#tvMute').disabled = t.sound === false;
      $('#tvSoundNote').textContent = t.sound === false ? 'No sound (Settings › TV screen › Sound card)' : t.soundNote || '';
    }
    if (tvPickOpen && (t.v !== tvPicsV || m !== tvPickMode)) loadTvPics();
  }
  async function loadTvPics() {
    const r = await q('tv', {}, true);
    if (!r.ok) return;
    // (what shows now: during a TV Scheduler time its kind, not the tab's)
    const t = st.tv || {}, m = TV_WORDS[t.mode] ? t.mode : TV_WORDS[r.mode] ? r.mode : 'pictures';
    tvPickMode = m; tvPicsV = t.v !== undefined ? t.v : -1;
    if (m === 'youtube') {
      tvPics = (r.ytLinks || []).map(l => ({ link: l.link, name: l.title || (/playlist/.test(l.link) ? 'YouTube playlist' : 'YouTube video') }));
      $('#tvGrid').innerHTML = tvPics.length ? tvPics.map((f, i) => `<button data-pic="${i}" class="${f.link === r.ytLink ? 'on' : ''}">${ytPic(f.link) ? `<img src="${esc(ytPic(f.link))}" alt="" loading="lazy">` : '<i class="yt-mark">YouTube</i>'}<span>${esc(f.name)}</span></button>`).join('')
        : '<div class="empty">No links yet.<br>Paste one above.</div>';
      return;
    }
    const vids = m === 'videos';
    tvPics = (vids ? r.videos : r.files) || [];
    const chosen = t.held && t.what === 'image' ? t.name : '';
    $('#tvGrid').innerHTML = tvPics.length ? tvPics.map((f, i) => `<button data-pic="${i}" class="${f.name === chosen ? 'on' : ''}"><img src="${esc(tvImg(`name=${encodeURIComponent(f.name)}${vids ? '&video=1' : '&prev=1'}&v=${f.mtime}`))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span>${esc(f.name)}</span></button>`).join('')
      : `<div class="empty">No ${vids ? 'videos' : 'pictures'} on the Pi yet.<br>Add one from this phone.</div>`;
  }
  $('#tvBtns').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-tv]'); if (!b) return;
    // the slideshow: that button is "Next picture"
    if (b.dataset.tv === 'custom' && st.tv && st.tv.mode === 'slideshow') { q('tvShow', { what: 'next' }); return; }
    if (b.dataset.tv === 'custom') { tvPickOpen = !tvPickOpen; $('#tvPick').hidden = !tvPickOpen; if (tvPickOpen) loadTvPics(); renderTv(); return; }
    tvPickOpen = false; $('#tvPick').hidden = true;
    await q('tvShow', { what: b.dataset.tv });
  });
  $('#tvMute').addEventListener('click', () => q('tvShow', { what: 'mute' }));
  $('#tvSchedBtn').addEventListener('click', (e) => { const w = e.currentTarget.dataset.what; if (w) q('tvShow', { what: w }); });
  $('#tvGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pic]'); if (!b) return;
    const f = tvPics[+b.dataset.pic]; if (!f) return;
    if (tvPickMode === 'youtube') q('tvShow', { what: 'link', name: f.link });
    else q('tvShow', { what: tvPickMode === 'videos' ? 'video' : 'image', name: f.name });
  });
  // YouTube: a link pasted on this phone plays on the TV at once
  const ytPlay = async () => {
    const link = $('#tvYtLink').value.trim();
    if (!link) { toast('Paste a YouTube link first', true); return; }
    const r = await q('tvShow', { what: 'link', name: link });
    if (r && r.ok) { $('#tvYtLink').value = ''; loadTvPics(); }
  };
  $('#tvYtPlay').addEventListener('click', ytPlay);
  $('#tvYtLink').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ytPlay(); } });
  // a picture / video from this phone: kept on the Pi with its own name, and on the TV at once (until midnight)
  $('#tvAdd').addEventListener('click', () => {
    const vids = st.tv && st.tv.mode === 'videos';
    $('#tvFile').accept = vids ? 'video/*' : 'image/*';
    $('#tvFile').value = ''; $('#tvFile').click();
  });
  $('#tvFile').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const vids = st.tv && st.tv.mode === 'videos';
    const b = $('#tvAdd'); b.disabled = true; b.textContent = 'Sending…';
    let r;
    try {
      const send = () => fetch(`/api/tvupload?k=${encodeURIComponent(K)}&name=${encodeURIComponent(f.name || (vids ? 'video.mp4' : 'picture.jpg'))}&date=custom&show=1${vids ? '&kind=video' : ''}`, { method: 'POST', headers: unlock ? { 'x-bk-unlock': unlock } : {}, body: f });
      let res = await send();
      // the operator lock (a picture for the TV screen is Settings): the PIN, then once more — only a 403 without "locked" is a wrong key
      for (let tries = 0; res.status === 403; tries++) {
        let lj = null; try { lj = await res.json(); } catch {}
        if (!(lj && lj.locked)) { keyGone(); return; }
        setUnlock('');
        if (tries || !(await askPin())) { toast(lj.error || 'Locked — enter the PIN', true); return; }
        res = await send();
      }
      r = await res.json();
    } catch { r = { ok: false, error: 'Not connected to BK Audio Player on the Pi' }; }
    finally { b.disabled = false; b.textContent = 'Add from this phone…'; }      // (on every way out: never left on "Sending…")
    toast(r.ok ? r.msg : r.error || 'Not added', !r.ok);
    if (r.ok) loadTvPics();
  });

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
  $('#keyBannerGo').href = FULL_URL + '#remote-key';
  $('#keyBannerX').addEventListener('click', () => { keyBannerOff = true; keyBanner(); });

  // ---------------- the remote key, typed (a link or QR code without it) ----------------
  $('#keyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const k = $('#keyIn').value.trim(); if (!k) return;
    let ok = false;
    try { ok = (await fetch(`/api/status?k=${encodeURIComponent(k)}`)).status === 200; } catch {}
    if (!ok) { $('#keyBad').hidden = false; $('#keyIn').select(); return; }
    try { localStorage.setItem(KEY_LS, k); } catch {}
    location.replace(location.pathname + '?k=' + encodeURIComponent(k));
  });

  // ---------------- Customize ----------------
  function openCustomize() {
    const box = $('#custBox');
    const check = (group, key, label) => `<label><input type="checkbox" data-g="${group}" data-k="${key}"${prefs[group][key] ? ' checked' : ''}>${esc(label)}</label>`;
    box.innerHTML = `<h3>Customize this remote</h3>
      <div class="note">Choose what this phone / tablet shows. Saved on this device only.</div>
      <div class="cust-row" style="margin-top:10px"><button class="btn" data-preset="full">Everything</button><button class="btn" data-preset="simple">Simple</button></div>
      <h4>Sections</h4><div class="cust-grid">${SECTIONS.slice(1).map(([id, l]) => check('sections', id, l)).join('')}</div>
      <h4>Now playing</h4><div class="cust-grid">${NOW_OPTS.map(([k, l]) => check('now', k, l)).join('')}</div>
      <h4>Layout</h4>
      <div class="note">Phone held upright</div>
      <div class="cust-row"><div class="seg" style="flex:1;margin-top:0" data-pref="combo"><button data-v="1"${prefs.combo ? ' class="on"' : ''}>Player + queue</button><button data-v="0"${!prefs.combo ? ' class="on"' : ''}>Player only</button></div></div>
      ${prefs.combo ? `<div class="cust-row" style="margin-top:8px"><div class="seg" style="flex:1;margin-top:0" data-pref="dock"><button data-v="bottom"${prefs.dock !== 'top' ? ' class="on"' : ''}>Player at bottom</button><button data-v="top"${prefs.dock === 'top' ? ' class="on"' : ''}>Player on top</button></div></div>` : ''}
      <div class="note" style="margin-top:8px">Phone sideways / tablet</div>
      <div class="cust-row"><div class="seg" style="flex:1;margin-top:0" data-pref="side"><button data-v="right"${prefs.side !== 'left' ? ' class="on"' : ''}>Player on right</button><button data-v="left"${prefs.side === 'left' ? ' class="on"' : ''}>Player on left</button></div></div>
      <h4>Look</h4>
      <div class="cust-row"><div class="seg" style="flex:1;margin-top:0" data-pref="theme"><button data-v="dark"${prefs.theme !== 'light' ? ' class="on"' : ''}>Dark</button><button data-v="light"${prefs.theme === 'light' ? ' class="on"' : ''}>Light</button></div></div>
      <div class="cust-row" style="margin-top:8px"><div class="seg" style="flex:1;margin-top:0" data-pref="names"><button data-v="0"${!prefs.names ? ' class="on"' : ''}>Icons only</button><button data-v="1"${prefs.names ? ' class="on"' : ''}>Show button names</button></div></div>
      <div class="cust-row" style="margin-top:8px"><div class="seg" style="flex:1;margin-top:0" data-pref="text">${[[1, 'Normal text'], [1.15, 'Large'], [1.3, 'Extra large']].map(([v, l]) => `<button data-v="${v}"${+prefs.text === v ? ' class="on"' : ''}>${l}</button>`).join('')}</div></div>
      <div class="note" style="margin-top:14px"><a href="${esc(FULL_URL)}" class="full-a">Open the full page</a> — the same window as on a computer (library, playlists, settings of the Pi).</div>
      ${st.version ? `<div class="note" style="margin-top:8px">BK Audio Player ${esc(st.version)}${st.name ? ` — ${esc(st.name)}` : ''}${st.hostname && st.hostname !== st.name ? ` (on ${esc(st.hostname)})` : ''}</div>` : ''}
      <button class="sheet-cancel" data-close>Done</button>`;
    $('#cust').hidden = false;
  }
  $('#cust').addEventListener('click', (e) => {
    if (e.target === $('#cust') || e.target.closest('[data-close]')) { $('#cust').hidden = true; return; }
    const p = e.target.closest('[data-preset]');
    if (p) {
      const f = FULL();
      const look = Object.fromEntries(LOOK.map((k) => [k, prefs[k]]));
      prefs = p.dataset.preset === 'full' ? { ...f, ...look } : { ...f, ...SIMPLE, ...look };
      savePrefs(); applyPrefs(); openCustomize(); return;
    }
    const seg = e.target.closest('[data-pref] [data-v]');
    if (seg) {
      const k = seg.closest('[data-pref]').dataset.pref;
      prefs[k] = k === 'text' ? +seg.dataset.v : (k === 'names' || k === 'combo') ? seg.dataset.v === '1' : seg.dataset.v;
      savePrefs(); applyPrefs(); openCustomize();
    }
  });
  $('#cust').addEventListener('change', (e) => {
    const c = e.target.closest('input[data-g]'); if (!c) return;
    prefs[c.dataset.g][c.dataset.k] = c.checked;
    savePrefs(); applyPrefs();
  });
  $('#custBtn').innerHTML = ic('gear');
  $('#fullLink').innerHTML = ic('monitor');
  $('#fullLink').href = FULL_URL;
  $('#custBtn').addEventListener('click', openCustomize);

  // ---------------- start ----------------
  applyPrefs();
  setConn(false);
  if (!K) keyGone();            // a link / QR code without the key (Settings › TV screen › QR codes without the key)
  else { connect(); loadOptions(); }
})();
