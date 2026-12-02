// BK (Pi) Player: the mode bar of the phone remote (Home · Audio · Pictures · Videos · Slideshow …), added to the audio
// player's own phone remote (/audio/phone/, see server/audio-mount.js), so a phone stays in phone view: Home and the TV
// modes open the phone remote (/phone/), which asks before it changes the TV, as its own mode bar does.
// It goes INSIDE the audio remote's top bar (a second row), before its app.js runs: that page measures the top bar
// (--toph) to fit its screens, so the bar's height is counted. The buttons follow the profile (Settings › What this Pi does).
(function () {
  'use strict';
  var top = document.querySelector('header.top');
  if (!top || document.getElementById('bkModeBar')) return;
  var k = '';
  try { k = new URLSearchParams(location.search).get('k') || localStorage.getItem('bkap-pi-key') || ''; } catch (e) {}
  var KQ = encodeURIComponent(k);
  var ICON = {
    home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-6h4v6"/>',
    audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    player: '<rect x="2.5" y="4.5" width="19" height="12.5" rx="2.5"/><path d="M10 8.5v4.5l4-2.25z" fill="currentColor"/><path d="M8 20.5h8"/>',
    picture: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
    loopvideo: '<rect x="2.5" y="5" width="12" height="11" rx="2.2"/><path d="M14.5 9.2 20 6.5v8l-5.5-2.7z"/><path d="M5 19.5h9M12 17.5l2 2-2 2" stroke-width="1.8"/>',
    yt: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/>',
    slides: '<rect x="6" y="3.5" width="15" height="11" rx="2"/><path d="M3 8v10a2 2 0 0 0 2 2h12"/><circle cx="11" cy="8" r="1.4" fill="currentColor"/><path d="M21 12l-4-3.5L9 14.5"/>',
  };
  // the same modes as the phone remote (the Video player is the tile 'video', TV mode 'queue')
  var MODES = [
    { id: 'queue', tile: 'video', short: 'Video', label: 'Video player', icon: 'player' },
    { id: 'pictures', tile: 'pictures', short: 'Pictures', label: 'Pictures', icon: 'picture' },
    { id: 'videos', tile: 'videos', short: 'Videos', label: 'Videos (loop)', icon: 'loopvideo' },
    { id: 'youtube', tile: 'youtube', short: 'YouTube', label: 'YouTube link', icon: 'yt' },
    { id: 'slideshow', tile: 'slideshow', short: 'Slideshow', label: 'Slideshow', icon: 'slides' },
  ];
  var ic = function (n) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[n] + '</svg>'; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var phoneUrl = function (mode) { return '/phone/?k=' + KQ + (mode ? '&choose=' + encodeURIComponent(mode) : '') + '#home'; };

  var css = document.createElement('style');
  css.textContent =
    'header.top{flex-wrap:wrap}' +
    '#bkModeBar{flex:0 0 100%;order:9;display:flex;gap:6px;overflow-x:auto;margin:8px -14px -10px;padding:0 14px 8px;scrollbar-width:none}' +
    '#bkModeBar::-webkit-scrollbar{display:none}' +
    '#bkModeBar a{position:relative;flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;min-width:44px;padding:0 12px;border-radius:12px;' +
      'background:var(--chip);color:var(--text);font-weight:600;font-size:.85rem;white-space:nowrap;text-decoration:none}' +
    '#bkModeBar a svg{width:1.25em;height:1.25em}' +
    '#bkModeBar a.on{background:var(--accent);color:#fff}' +
    '#bkModeBar a.live::after{content:"";position:absolute;top:5px;right:5px;width:8px;height:8px;border-radius:50%;background:#3ccf7a;box-shadow:0 0 0 2px var(--bg)}';
  document.head.appendChild(css);

  var bar = document.createElement('nav');
  bar.id = 'bkModeBar'; bar.setAttribute('aria-label', 'Mode');
  top.appendChild(bar);

  var st = null, sig = null;
  function render() {
    var tiles = st && Array.isArray(st.tiles) ? st.tiles.map(function (t) { return t.id; }) : [];
    var live = st && st.tv && st.tv.on ? st.tv.mode : '';
    var s = tiles.join(',') + '|' + live;
    if (s === sig) return;                        // (unchanged: the bar keeps its place when it was swiped sideways)
    sig = s;
    bar.innerHTML =
      '<a href="' + esc(phoneUrl('')) + '" aria-label="Home: choose another mode">' + ic('home') + '<span>Home</span></a>' +
      '<a class="on" href="#" aria-current="page" aria-label="Audio player">' + ic('audio') + '<span>Audio</span></a>' +
      MODES.filter(function (m) { return tiles.indexOf(m.tile) >= 0; }).map(function (m) {
        return '<a href="' + esc(phoneUrl(m.id)) + '" class="' + (live === m.id ? 'live' : '') + '" aria-label="' + esc(m.label) + (live === m.id ? ' (on the TV)' : '') + '">' +
          ic(m.icon) + '<span>' + esc(m.short) + '</span></a>';
      }).join('');
  }
  bar.addEventListener('click', function (e) {
    var a = e.target.closest('a'); if (a && a.classList.contains('on')) e.preventDefault();   // (Audio: already here)
  });
  function load() {
    if (document.hidden) return;
    fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': k } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) { if (s && s.tiles) { st = s; render(); } })
      .catch(function () {});
  }
  render(); load();
  setInterval(load, 10000);
  document.addEventListener('visibilitychange', load);
})();
