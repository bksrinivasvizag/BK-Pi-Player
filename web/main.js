/* Start: the keyboard, pasting and dropping links and files anywhere on the page, and opening the connection to the Pi. */
'use strict';

// ================= KEYBOARD =================
// (only on the Player screen) Space play / pause · ← → seek 10 s · N next · P previous · B black · M mute · Ctrl+Y YouTube · / search · Esc closes
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const ctrl = isMac ? e.metaKey : e.ctrlKey;
  const t = e.target;
  if (e.key === 'Escape') {
    if (!ctxEl.hidden) { hideMenu(); e.preventDefault(); return; }
    const m = topModal();
    if (m) { closeModal(m); e.preventDefault(); return; }
    if (qSelMode) { qSelMode = false; qSel.clear(); qSig = ''; renderQueue(); return; }
    if (lbSelMode) { lbSelMode = false; lbSel.clear(); renderLibrary(); return; }
    return;
  }
  if (!$('#keyGone').hidden) return;
  if (ROUTE !== 'player') return;                 // the transport keys and Ctrl+Y belong to the Player screen
  if (ctrl && !e.altKey && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); if ($('#ytModal').hidden) openYT(); else closeYT(); return; }
  if (ctrl || e.altKey || topModal() || !ctxEl.hidden) return;
  const typing = t.closest?.('input:not([type=range]):not([type=checkbox]):not([type=button]), textarea, select, [contenteditable]');
  if (typing) return;
  const onControl = t.closest?.('button, a[href], summary, input[type=checkbox]');
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === ' ') { if (onControl) return; e.preventDefault(); $('#playBtn').onclick(); }
  else if (k === 'ArrowRight' || k === 'ArrowLeft') { if (t.closest?.('input[type=range]') || onControl && t.closest('.qrow, .tile')) return; e.preventDefault(); jump(k === 'ArrowRight' ? 10 : -10); }
  else if (k === 'n') { e.preventDefault(); $('#nextBtn').onclick(); }
  else if (k === 'p') { e.preventDefault(); $('#prevBtn').onclick(); }
  else if (k === 'b') { e.preventDefault(); $('#blackBtn').click(); }
  else if (k === 'm') { e.preventDefault(); toggleMute(); }
  else if (k === 'f') { e.preventDefault(); if (!$('#favBtn').disabled) $('#favBtn').click(); }
  else if (k === '/') { e.preventDefault(); $('#searchInput').focus(); }
});

// ================= PASTE OR DROP A LINK (or files) ANYWHERE =================
// Ctrl+V anywhere on the page (not while typing in a box): a YouTube link opens the YouTube window
document.addEventListener('paste', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const txt = e.clipboardData?.getData('text') || '';
  if (!parseYouTube(txt).length) return;
  if (ROUTE === 'youtube') {                       // on the YouTube link screen a pasted link is the TV's link
    e.preventDefault();
    const link = (txt.match(/(?:https?:\/\/)?(?:[\w-]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s"'<>]+/i) || [txt])[0];
    ensureMode('youtube').then((ok) => { if (ok) q('tvSet', { enabled: true, mode: 'youtube', ytLink: /^https?:/i.test(link) ? link : 'https://' + link }).then(() => loadTv()); });
    return;
  }
  if (ROUTE !== 'player') return;
  e.preventDefault();
  if (!$('#ytModal').hidden) ytAddLinks(txt); else openYT(txt);
});
let dragDepth = 0;
const droppable = (e) => { if (ROUTE !== 'player') return false; const t = e.dataTransfer && e.dataTransfer.types ? [...e.dataTransfer.types] : []; return t.includes('Files') || t.includes('text/uri-list') || t.includes('text/plain') || t.includes('text/x-moz-url'); };
document.addEventListener('dragenter', (e) => { if (!droppable(e) || qDrag) return; dragDepth++; $('#app').classList.add('dropping'); });
document.addEventListener('dragleave', (e) => { if (!droppable(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#app').classList.remove('dropping'); });
document.addEventListener('dragover', (e) => { if (droppable(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
document.addEventListener('drop', (e) => {
  dragDepth = 0; $('#app').classList.remove('dropping');
  if (!droppable(e)) return;
  e.preventDefault();
  const files = [...(e.dataTransfer.files || [])];
  if (files.length) { uploadFiles(files); return; }
  const txt = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/x-moz-url') || e.dataTransfer.getData('text/plain') || '';
  if (parseYouTube(txt).length) { if (!$('#ytModal').hidden) ytAddLinks(txt); else openYT(txt); }
  else if (txt.trim()) toast('That is not a YouTube link — drop a video, a Short, a live stream or a playlist link', true);
});

// ================= START =================
async function boot() {
  hydrateIcons();
  applyTheme(S.theme);
  // the profile first (the audio player only opens its own page; the video player only has its own screen)
  if (KEY) {
    try {
      const r = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': KEY } });
      if (r.status === 403) { keyGone(); } else { const s = await r.json(); if (s && s.profile) { ST = { ...s, q: s.q || {}, tv: s.tv || null }; profSeen = profSig(ST); } }
    } catch {}
  }
  // (except "#settings": the audio page's "What this Pi does" button — Settings opens here, to change the profile back)
  const wantSettings = location.hash === '#settings';
  // ("#remote-key": the phone remote's strip about the first remote key — Settings opens where the key is changed)
  const wantKey = location.hash === '#remote-key';
  if (directTo() === 'audio' && !wantSettings) { location.replace(audioUrl() + (wantKey ? '#remote-key' : '')); return; }
  renderLibrary();
  renderQueue();
  renderYtList();
  renderPlayer();
  if (typeof applyProfileUi === 'function') applyProfileUi();
  showRoute();
  if ((wantSettings || wantKey) && KEY) {
    openSettings(wantKey ? KEY_SECTION : 'What this Pi does');
    try { history.replaceState(null, '', location.pathname + location.search + '#home'); } catch {}   // (used once, at the start)
  }
  keyBar();
  if (!KEY) { $('#keyGone').hidden = false; setTimeout(() => $('#kgKey')?.focus(), 50); }
  else { connect(); loadTv(); pollAudio(true); lockRead(); }      // (lockRead: the operator lock's padlock — core.js)
}
boot();
// back from the background: the TV's volume may have been changed on another page
document.addEventListener('visibilitychange', () => { if (!document.hidden && !keyIsGone) loadTv(); });
