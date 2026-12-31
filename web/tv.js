/* Settings › TV screen: copied from the audio player's page (the four tabs: Pictures, Videos (loop), YouTube link, Slideshow; the start screen),
   plus the fifth choice: Play from the queue (the video player). */
'use strict';
// ---- Settings › TV screen: a picture by the date on the Pi's HDMI port ----
let TV = null, tvSeen = '', tvUpDate = '', tvTextDraft = null, tvKeepOwn = false;
let tvSecsOwn = false, tvVidDaySel = 0, tvUpKind = '', tvYtDraft = null, tvSlideOwn = false;
let tvDateSel = '';       // the date chosen for "Add a picture for this date…": kept while the tab is drawn again
const KEEP_PRESETS = [0, 7, 30, 90, 365];
const START_PRESETS = [30, 60, 120, 300];
const SLIDE_PRESETS = [3, 5, 8, 10, 15, 20, 30, 60];
// a slideshow picture's small copy
function tvSlideThumb(name, mtime, cls = '') {
  return `<span class="tv-thumb ${cls}"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}&slide=1&v=${Math.round(mtime || 0)}" alt="" loading="lazy"></span>`;
}
// a video's small picture (made by the Pi from a second in; none without ffmpeg)
function tvVidThumb(name, mtime, cls = '') {
  return `<span class="tv-thumb vid ${cls}"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}&video=1&v=${Math.round(mtime || 0)}" alt="" loading="lazy"></span>`;
}
// a YouTube link's picture (YouTube's own, for a video); a playlist / a channel: the YouTube mark
function tvYtThumb(link, cls = '') {
  const id = (/[?&]v=([\w-]{11})/.exec(String(link || '')) || [])[1];
  return id ? `<span class="tv-thumb vid ${cls}"><img src="https://i.ytimg.com/vi/${id}/mqdefault.jpg" alt="" loading="lazy"></span>`
    : `<span class="tv-thumb yt ${cls}"><span>${/playlist/.test(String(link)) ? 'Playlist' : link ? 'Live' : ''}</span></span>`;
}
// the start screen preview's address changes when something on it changes (the Pi makes it again)
function tvStartV(t, def) {
  const s = JSON.stringify([t.startText, t.startQr, t.startPath, t.rotate, t.fit, def ? def.name + def.mtime : '']);
  let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
const loadTv = loader(async () => { if (!(feat('video') || feat('display'))) return; const r = await q('tv', {}, true); if (r.ok) { TV = r; renderVolume(); renderTv(); } });
const tvSrc = (name, mtime, prev = true) => `/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}${prev ? '&prev=1' : ''}&v=${Math.round(mtime || 0)}`;
const tvDay = (date, long) => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' }); };
const tvDmy = (date) => date.split('-').reverse().join('-');
function tvThumb(name, mtime, cls = '') {
  return name ? `<span class="tv-thumb ${cls}"><img src="${tvSrc(name, mtime)}" alt="" loading="lazy"></span>` : `<span class="tv-thumb ${cls} black"></span>`;
}
// the YouTube tab: the live channels of Settings › YouTube (one list with the audio player) — one press plays one
const liveKey = (u) => String(u || '').replace(/^https?:\/\/(www\.|m\.)?/i, '').replace(/\/+$/, '').toLowerCase();
function tvLiveRow(t) {
  const list = typeof LIVE !== 'undefined' && Array.isArray(LIVE) ? LIVE : [];
  const on = liveKey(t.ytLink);
  const btns = list.map((c, i) => `<button type="button" class="tv-live${liveKey(c.url) === on ? ' on' : ''}" data-tvlive="${i}" title="${liveKey(c.url) === on ? 'On the TV now' : 'Play what this channel streams live on the TV'}">${icon('yt')}<span>${esc(c.name)}</span></button>`).join('');
  return `<div class="set-row tv-live-row"><span class="tv-live-lbl">Live channels:</span>${btns || '<span class="sub">none yet</span>'}<button type="button" class="link-btn" id="tvLiveAdd" title="Add or remove live channels (Settings › YouTube)">+ Add</button></div>`;
}
function renderTv() {
  const t = TV; if (!t) return;
  // typing in a box while the TV changes: the box keeps the typing place
  const a0 = document.activeElement;
  const typing = a0 && ['tvStartText', 'tvYtLink', 'tvStartSecsOwn', 'tvKeepDays', 'tvKeepDaysV', 'tvSlideSecsOwn', 'tvDate'].includes(a0.id) ? { id: a0.id, value: a0.value, s: a0.selectionStart, e: a0.selectionEnd } : null;
  if (!$('#settingsModal').hidden) {
    drawTvStart(t, $('#tvStartBox'));                               // Settings › Start screen
    tvStartSection(t.enabled);
    drawTvSlideSettings(t);                                         // Settings › Screen (HDMI), Slideshow playback, Background music
  }
  if (modeScreen()) drawTv(t, $('#modeBox'), ROUTE);              // the mode's own screen (Pictures, Videos, YouTube link, Slideshow)
  // the Video player's screen has the same Screen panel (the screen settings are no longer in Settings)
  const ps = $('#playerScreenBox'); if (ps && ROUTE === 'player') ps.innerHTML = tvScreenPanel(t);
  if (typeof renderHome === 'function') renderHome();
  if (typeof tvSchedRedraw === 'function') tvSchedRedraw();       // the TV Scheduler window (sched.js), when open
  const a = typing && document.getElementById(typing.id);
  if (a) { a.value = typing.value; a.focus(); try { a.setSelectionRange(typing.s, typing.e); } catch {} }
}
function drawTv(t, box, view = 'common') {
  if (view === 'slideshow') return drawSlideshow(t, box);          // its own screen: the TV panel and the Pictures panel
  if (view === 'pictures' || view === 'videos') return drawMedia(t, box, view);   // the same two panels, with a strip of days
  box.closest('.mode-card')?.classList.remove('ss-card');
  const n = t.now || {}, files = t.files || [], videos = t.videos || [];
  // enabled: the switch at the top; the tabs choose what the TV shows (one is always chosen)
  const common = view === 'common', queueMode = false;
  const vids = view === 'videos', yt = view === 'youtube', sl = view === 'slideshow';
  const here = t.enabled && t.mode === view;                          // the TV is in this mode now
  const modeName = { pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'YouTube link', slideshow: 'Slideshow' }[view] || '';
  const fileOf = (name) => files.find(f => f.name === name);
  const vidOf = (name) => videos.find(f => f.name === name);
  const opt = (list, v) => list.map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  // the switch: disabled — nothing plays on the HDMI port and the TV's own player does not run (a Pi for audio only)
  const power = `<label class="check tv-power"><input type="checkbox" id="tvOn"${t.enabled ? ' checked' : ''}> <span><b>Enable the TV screen</b> (HDMI)</span></label>`;
  box.classList.remove('portrait', 'fill', 'stretch');
  if (common && !t.enabled) {
    box.innerHTML = power + '<div class="set-note">Disabled: nothing plays on the HDMI port, and the TV screen’s own player program does not run — no memory or processor time is used. Nothing can play on the TV meanwhile.</div>';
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

  // ---- now on the TV, and the choices until midnight
  const kind = vids ? 'video' : yt ? 'YouTube link' : sl ? 'slideshow' : 'picture';
  const slides = t.slides || [];
  const what = { start: `Start screen${n.left ? ` (${n.left} s more)` : ''}`, today: `Today’s ${kind}`,
    default: vids && n.video ? `The default video${n.held ? ' (until midnight)' : n.note ? ` — ${n.note}` : ''}` : n.held ? 'The default screen (until midnight)' : n.note ? `The default screen — ${n.note}` : 'The default screen',
    image: sl ? 'A chosen slideshow picture (until midnight)' : `A chosen ${kind} (until midnight)`, blank: 'Black screen (until midnight)',
    youtube: n.opening ? 'Opening the YouTube link…' : 'The YouTube link', slides: 'The slideshow',
    none: `The default screen, without a default picture${n.note ? ` — ${n.note}` : ''}` }[n.what] || '';
  const slideOf = (name) => slides.find(f => f.name === name);
  const nowThumb = n.slideshow && n.first ? tvSlideThumb(n.first, (slideOf(n.first) || {}).mtime, 'big') : n.slide && n.name ? tvSlideThumb(n.name, (slideOf(n.name) || {}).mtime, 'big') : n.youtube ? tvYtThumb(n.link, 'big') : n.video && n.name ? tvVidThumb(n.name, (vidOf(n.name) || {}).mtime, 'big') : (n.shown || n.error) && n.name && fileOf(n.name) ? tvThumb(n.name, fileOf(n.name).mtime, 'big') : tvThumb('', 0, 'big');
  const holdKind = !t.hold ? 'auto' : t.hold.what === 'image' || t.hold.what === 'video' ? 'custom' : t.hold.what;
  const seg = (vids ? [['auto', 'Video of the day'], ['default', 'Default video'], ['blank', 'Black screen'], ['custom', 'Custom video…']]
    : yt ? [['auto', 'The YouTube link'], ['default', 'Default picture'], ['blank', 'Black screen']]
    : sl ? [['auto', 'Slideshow'], ['default', 'Default picture'], ['next', 'Next picture ›']]       // (no black screen in the slideshow)
    : [['auto', 'Picture of the day'], ['default', 'Default picture'], ['blank', 'Black screen'], ['custom', 'Custom picture…']])
    .map(([k, l]) => `<button data-tvshow="${k}"${holdKind === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('');
  // the sound (videos, YouTube): mute at hand; muted by itself while the player uses the same sound card
  const soundLine = vids || yt || sl || queueMode ? `<div class="set-row inline tv-sound-now"><button id="tvMute" class="${t.mute ? 'on' : ''}" title="${t.mute ? 'Muted — click for sound' : 'Click to mute the TV’s sound'}">${t.mute ? '🔇 Muted' : '🔊 Sound on'}</button>
        <span class="sub">${t.sound === 'off' ? 'No sound (Sound card: no sound)' : n.autoMuted ? `<span class="tv-auto">${esc(n.soundNote || 'Muted while the music plays on the same sound card')}</span>` : n.soundNote ? esc(n.soundNote) : t.mute ? '' : `Volume ${t.volume}%`}</span></div>` : '';
  const nowBlock = `
    <div class="tv-now">
      ${nowThumb}
      <div class="t">
        <div class="sub">Now on the TV</div>
        <div><b>${esc(what)}</b></div>
        ${n.name ? `<div class="sub">${esc(n.name)}${n.video ? ' · plays in a loop' : ''}</div>` : ''}
        ${n.error ? `<div class="tv-err tv-problem"><b>The TV player has a problem.</b> ${esc(n.error)} <span class="sub">It tries again by itself.</span></div>` : ''}
        ${ST.clockWait && !yt && !sl ? `<div class="set-row inline"><button id="tvClockSet" class="primary" title="No internet: set the Pi’s clock to the time of this computer / phone (${esc(devTime())})">Set the Pi’s clock to this device’s time</button></div>` : ''}
        <div class="seg yt-seg tv-seg">${seg}</div>
        ${n.slideshow && n.music ? `<div class="sub">♪ ${esc(n.music)}${t.slideLoop ? ' · again and again' : ''}</div>` : ''}
        <div class="sub">A choice here lasts until midnight; then ${yt ? 'the YouTube link plays' : sl ? 'the slideshow plays' : `the ${kind} of the day ${vids ? 'plays' : 'shows'}`} again.</div>
        ${soundLine}
      </div>
    </div>`;
  const notHere = `<div class="tv-now"><div class="t"><div><b>The TV is not in ${esc(modeName)} mode right now</b></div><div class="sub">${t.enabled ? 'You can still prepare everything here.' : 'The TV screen is off.'}</div><div class="set-row inline"><button class="primary" data-tvmode="${view}">Switch the TV to ${esc(modeName)}</button></div></div></div>`;

  // ---- the screen (both kinds)
  const screenBlock = `
    <label class="set-row">HDMI port <select id="tvPort">${opt(ports, t.port)}</select></label>
    <label class="set-row">Picture size <select id="tvFit">${opt([['fit', 'Fit — the whole picture, black bars where it doesn’t fill the screen'], ['fill', 'Fill the screen — the edges are cut off'], ['stretch', 'Stretch to the screen']], t.fit)}</select></label>
    <div class="set-row">Screen <span class="seg yt-seg tv-orient"><button data-tvorient="h"${vertical ? '' : ' class="on"'} title="A TV standing normally (wide)">Horizontal</button><button data-tvorient="v"${vertical ? ' class="on"' : ''} title="A TV turned on its side (tall)">Vertical</button></span></div>
    <div class="set-row">Way up <span class="seg yt-seg tv-orient">${(vertical
      ? [[90, 'Top on the right', 'The top of the picture shows on the right side of the screen'], [270, 'Top on the left', 'The top of the picture shows on the left side of the screen']]
      : [[0, 'Normal', 'The TV stands the usual way'], [180, 'Upside down', 'The TV hangs upside down (from the ceiling)']])
      .map(([r, l, tip]) => `<button data-tvrot="${r}" title="${esc(tip)}"${+t.rotate === r ? ' class="on"' : ''}>${esc(l)}</button>`).join('')}</span></div>
    ${vertical ? `<div class="set-note">“Top on the right / left” is where the top of the picture shows on the screen. Turn the TV on its side, then choose the one where the picture stands upright. Videos and pictures made upright (1080 × 1920) fill a vertical TV.</div>` : ''}`;

  // ---- the sound of videos and YouTube: the card, mute, the volume
  let soundBlock = '';
  if (common) {
    const cards = [['tv', t.tvSound || 'The TV (through the HDMI cable)'], ['off', 'No sound'], ...(t.soundCards || []).map(d => [d.id, d.label]), ['default', 'System default']];
    if (!cards.some(([k]) => k === t.sound)) cards.push([t.sound, `${t.soundName || t.sound} — not connected`]);
    const sn = t.soundNow || {};
    soundBlock = `
    <div class="bk-part"><b>Sound</b> — of the videos, the YouTube link and the slideshow music</div>
    <label class="set-row">Sound card <select id="tvSound">${opt(cards, t.sound)}</select></label>
    <div class="set-row tv-vol">Volume <input type="range" id="tvVol" min="0" max="100" step="1" value="${+t.volume}"${t.sound === 'off' ? ' disabled' : ''}> <span id="tvVolN">${+t.volume}%</span>
      <button id="tvMute2" class="${t.mute ? 'on' : ''}"${t.sound === 'off' ? ' disabled' : ''}>${t.mute ? '🔇 Muted' : 'Mute'}</button></div>
    ${sn.note ? `<div class="set-note ${sn.auto ? 'tv-auto' : ''}">${esc(sn.note)}</div>` : ''}
    ${t.soundTimed ? `<div class="set-note tv-auto">A timed change is on until ${esc(t.soundTimed.until)}, with its own sound: ${esc((cards.find(([k]) => k === t.soundTimed.sound) || [])[1] || t.soundTimed.soundName || t.soundTimed.sound)}. The sound card chosen here counts again after it.</div>` : ''}
    <div class="set-note">The TV’s sound plays through this sound card. “The TV (through the HDMI cable)” is the screen’s own speakers.</div>`;
  }
  let lib = '';
  if (common) {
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
    ${tvLiveRow(t)}
    <div class="set-row tv-def">On the TV: ${t.ytLink ? `<b>${esc(t.ytTitle || (n.youtube && n.name) || 'YouTube')}</b> <span class="sub">${esc(t.ytLink.replace(/^https:\/\/(www\.)?/, ''))}</span>` : '<span class="sub">no link yet — paste one above</span>'}</div>
    ${t.ytFail ? `<div class="set-row inline"><span class="tv-err">${esc(t.ytFail)} — tried again every minute</span><button id="tvYtRetry">Try again now</button></div>` : ''}
    <label class="set-row">Quality <select id="tvYtQuality">${opt([[1080, 'Up to 1080p (Full HD)'], [720, 'Up to 720p — for a slower internet'], [480, 'Up to 480p — for a slow internet']], t.ytQuality)}</select></label>
    <div class="set-note">Links like <b>youtube.com/watch?v=…</b>, youtu.be/…, a live stream, a playlist (youtube.com/playlist?list=…), or a channel’s live page (<b>youtube.com/@channel/live</b> — whatever it streams live). Needs the internet; the Pi gets the video with the same free tool as YouTube songs. If the internet goes away or a live stream ends, the TV shows the default screen and tries again by itself.</div>
    <details class="bk-list tv-list"${links ? ' open' : ' hidden'}><summary>Links played on the TV (${(t.ytLinks || []).length})</summary>${links}</details>`;
  }
  // the YouTube link first (it is short); the pictures / videos after the settings
  // (the start screen has its own section: Settings › Start screen)
  if (common) {
    box.innerHTML = power + screenBlock + soundBlock + `<div class="sub tv-stats" id="tvStats" title="How the TV’s own player is doing (every 5 seconds while this section is open)">${esc(tvStatsText(tvStatsLast))}</div>`;
    return;
  }
  box.innerHTML = tvScreenPanel(t) + (typeof tsCard === 'function' ? tsCard(view) : '') + (here ? nowBlock : notHere) + lib;
}
// ================= the Slideshow's own screen: the TV panel and the Pictures panel (as on the BK Pi Slideshow page) =================
// Everything that is a setting is in Settings: Screen (HDMI), Slideshow playback and Background music (drawTvSlideSettings).
const tvOpt = (list, v) => list.map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
// the TV's sound at hand: mute, and the volume (or why it is muted)
const ssSoundLine = (t, n) => `<div class="ss-line"><button type="button" id="tvMute" class="chip${t.mute ? ' on' : ''}" title="${t.mute ? 'Muted — click for sound' : 'Click to mute the TV’s sound'}">${t.mute ? '🔇 Muted' : '🔊 Sound on'}</button>
      <span class="sub">${t.sound === 'off' ? 'No sound (Sound card: no sound)' : n.autoMuted ? `<span class="tv-auto">${esc(n.soundNote || 'Muted while the music plays on the same sound card')}</span>` : n.soundNote ? esc(n.soundNote) : t.mute ? '' : `Volume ${t.volume}%`}</span></div>`;
const ssImg = (name, mtime) => `<img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(name)}&slide=1&v=${Math.round(mtime || 0)}" alt="" loading="lazy">`;
function drawSlideshow(t, box) {
  const n = t.now || {}, slides = t.slides || [];
  const here = t.enabled && t.mode === 'slideshow';
  const hiddenN = slides.filter(f => f.hidden).length;
  const vertical = +t.rotate === 90 || +t.rotate === 270;
  box.classList.remove('portrait', 'fill', 'stretch');
  box.closest('.mode-card')?.classList.add('ss-card');
  const slideAt = (name) => slides.find(f => f.name === name);
  const shown = n.slideshow ? n.first : n.slide ? n.name : '';
  const hu = n.held ? ` (until ${n.holdUntil || 'midnight'})` : '';
  const title = { slides: n.paused ? 'The slideshow — paused' : 'The slideshow', image: n.sched ? 'The scheduled picture' : `A chosen slideshow picture${hu}`,
    blank: `Black screen${hu}`, default: n.held ? `The default screen${hu}` : n.note ? `The default screen — ${n.note}` : 'The default screen',
    none: `The default screen${n.note ? ` — ${n.note}` : ''}`, start: `Start screen${n.left ? ` (${n.left} s more)` : ''}` }[n.what] || '';
  const live = here && n.slideshow && n.shown;
  const chips = [['auto', 'Slideshow', n.what === 'slides'], ['prev', '‹ Previous'], ['pause', n.paused ? 'Play' : 'Pause'], ['next', 'Next ›']]
    .map(([k, l, on]) => `<button type="button" class="chip${on ? ' on' : ''}" data-tvshow="${k}"${k !== 'auto' && !live ? ' disabled' : ''}>${esc(l)}</button>`).join('');
  const soundLine = ssSoundLine(t, n);
  const problems = (n.error ? `<div class="tv-err tv-problem"><b>The TV player has a problem.</b> ${esc(n.error)} <span class="sub">It tries again by itself.</span></div>` : '')
    + (t.musicErr ? `<div class="tv-err tv-problem"><b>The slideshow music has a problem.</b> ${esc(t.musicErr)}</div>` : '');
  const sched = typeof tsCard === 'function' ? tsCard('slideshow') : '';
  const tvBody = here ? `
      <div class="ss-frame${vertical ? ' vertical' : ''}" style="--sizing:${t.fit === 'fill' ? 'cover' : t.fit === 'stretch' ? 'fill' : 'contain'}">${shown ? ssImg(shown, (slideAt(shown) || {}).mtime) : `<span>${esc(n.note || 'Waiting for playback')}</span>`}</div>
      <div class="sub ss-label">Now on the TV</div>
      <div class="ss-title">${esc(title)}</div>
      ${n.name ? `<div class="sub">${esc(n.name)}</div>` : ''}
      ${problems}
      <div class="ss-chips">${chips}</div>
      ${soundLine}
      ${n.slideshow && n.music ? `<div class="sub ss-line">♪ ${esc(n.music)}${t.slideLoop ? ' · again and again' : ''}</div>` : ''}
      ${sched}
      <p class="ss-hint">A choice here lasts until ${esc(n.choiceUntil || 'midnight')}, then the slideshow plays again.</p>`
    : `<div class="ss-title">The TV is not in Slideshow mode right now</div>
      <div class="sub">${t.enabled ? 'You can still prepare everything here.' : 'The TV screen is off.'}</div>
      <div class="ss-line"><button type="button" class="primary" data-tvmode="slideshow">Switch the TV to Slideshow</button></div>${sched}`;
  const rows = slides.map((f, i) => `<div class="ss-row${f.hidden ? ' is-hidden' : ''}"><span class="ss-thumb">${ssImg(f.name, f.mtime)}</span>
      <div class="t"><div class="name">${esc(f.name)}</div><div class="sub">${f.hidden ? '<span class="se-where wait">hidden</span> ' : ''}${i + 1} of ${slides.length}${f.scheduled ? ` · ${f.scheduled} TV Scheduler time${f.scheduled === 1 ? '' : 's'}` : ''}</div></div>
      <div class="ss-btns">
        <button type="button" data-tvslidenow="${i}" title="Show this picture on the TV until midnight${f.hidden ? ' (it stays hidden from the slideshow)' : ''}">Show<span class="more"> now</span></button>
        <button type="button" data-tvat="slide:${i}" title="Show this picture on the TV at a set time (TV Scheduler)">Schedule</button>
        <button type="button" data-tvslidehide="${i}" title="${f.hidden ? 'Put this picture back in the slideshow' : 'Leave this picture out of the slideshow — it stays in the list, and can still be shown'}">${f.hidden ? 'Unhide' : 'Hide'}</button>
        <button type="button" data-tvslidedel="${i}" class="danger" title="${f.scheduled ? 'It has a TV Scheduler time — delete that time first' : 'Delete this picture from the slideshow'}">Delete</button></div></div>`).join('');
  const hasNas = !!(t.nasPull || {}).slides;
  box.innerHTML = `<div class="ss-layout">
    <section class="ss-panel ss-tv" aria-label="Now on the TV"><div class="ss-hdr"><span>TV screen</span></div><div class="ss-body">${tvBody}</div></section>
    <section class="ss-panel" aria-label="Pictures"><div class="ss-hdr"><span>Pictures (${slides.length})</span><span class="grow"></span>
      ${hasNas ? '<button type="button" class="text-btn" id="tvSsNas" data-kind="slides" title="Copy what is new in the NAS folder now (the folder is chosen below)">Update from NAS…</button>' : ''}
      <button type="button" class="text-btn" id="tvAddSlides" title="Choose pictures on this computer — several at once">+ Add pictures</button></div>
      ${hasNas ? `<details class="ss-nas"${ssNasOpen ? ' open' : ''}><summary>${icon('folderOpen')}<b>From the NAS</b>${tvNasShort((t.nasPull || {}).slides)}<i class="chev" aria-hidden="true">${svg('chev')}</i></summary>${tvNasBox('slides', t, true)}</details>` : ''}
      <div class="ss-list">${rows || '<div class="ss-empty">No pictures yet. Add pictures to start playback.</div>'}</div>
      <div class="ss-note"><div class="sub">${slides.length - hiddenN} in the slideshow${hiddenN ? ` · ${hiddenN} hidden` : ''} · ${t.slideOrder === 'shuffle' ? 'shuffled' : 'in the order of their names (1, 2, … 10)'}</div>
        <div class="sub">JPG, PNG, WebP, BMP or GIF. A picture with the same name replaces its previous copy. Sized for the TV (1920 × 1080) they upload and change faster.</div>
        <div class="sub"><b>Show now</b> puts one picture on the TV until midnight · <b>Hide</b> leaves one out of the slideshow without deleting it · a picture with a TV Scheduler time cannot be deleted until that time is deleted. The time each picture shows, the order and the music are in <b>Settings</b>.</div></div>
    </section></div>`;
}
// ================= Pictures and Videos (loop): the same two panels as the Slideshow — the TV panel, and the list with a strip of days =================
// What is a setting (the default, a picture for a date, removing old ones, the file names) is in Settings › Pictures / Videos (loop) (mediaSettingsHtml).
const mediaImg = (f, vid) => `<img src="/api/tvimg?k=${encodeURIComponent(KEY)}&name=${encodeURIComponent(f.name)}&${vid ? 'video=1' : 'prev=1'}&v=${Math.round(f.mtime || 0)}" alt="" loading="lazy">`;
function drawMedia(t, box, view) {
  const vids = view === 'videos', word = vids ? 'video' : 'picture', modeName = vids ? 'Videos (loop)' : 'Pictures';
  const n = t.now || {}, items = (vids ? t.videos : t.files) || [];
  const here = t.enabled && t.mode === view;
  const vertical = +t.rotate === 90 || +t.rotate === 270;
  box.classList.remove('portrait', 'fill', 'stretch');
  box.closest('.mode-card')?.classList.add('ss-card');
  const itemOf = (name) => items.find(f => f.name === name);
  const def = itemOf(vids ? t.defaultVideoFile : t.defaultFile);
  const todayDay = +String(t.today || '').slice(8, 10);
  const shown = vids ? (n.video && n.name ? n.name : '') : ((n.shown || n.error) && n.name ? n.name : '');
  const hu = n.held ? ` (until ${n.holdUntil || 'midnight'})` : '';
  const title = { start: `Start screen${n.left ? ` (${n.left} s more)` : ''}`, today: `Today’s ${word}`,
    default: vids && n.video ? `The default video${n.held ? hu : n.note ? ` — ${n.note}` : ''}` : n.held ? `The default screen${hu}` : n.note ? `The default screen — ${n.note}` : 'The default screen',
    image: n.sched ? `The scheduled ${word}` : `A chosen ${word}${hu}`, blank: `Black screen${hu}`,
    none: `The default screen${n.note ? ` — ${n.note}` : ''}` }[n.what] || '';
  const holdKind = !t.hold ? 'auto' : t.hold.what === 'image' || t.hold.what === 'video' ? 'custom' : t.hold.what;
  const chips = (vids ? [['auto', 'Video of the day'], ['default', 'Default video'], ['blank', 'Black screen']] : [['auto', 'Picture of the day'], ['default', 'Default picture'], ['blank', 'Black screen']])
    .map(([k, l]) => `<button type="button" class="chip${holdKind === k ? ' on' : ''}" data-tvshow="${k}">${esc(l)}</button>`).join('')
    + `<button type="button" class="chip${holdKind === 'custom' ? ' on' : ''}" id="${vids ? 'tvAddCustomV' : 'tvAddCustom'}" title="Choose a ${word} on this computer — it shows on the TV until midnight">Other ${word}…</button>`;
  const problems = n.error ? `<div class="tv-err tv-problem"><b>The TV player has a problem.</b> ${esc(n.error)} <span class="sub">It tries again by itself.</span></div>` : '';
  const clock = ST.clockWait ? `<div class="ss-line"><button type="button" id="tvClockSet" class="primary" title="No internet: set the Pi’s clock to the time of this computer / phone (${esc(devTime())})">Set the Pi’s clock to this device’s time</button></div>` : '';
  const sched = typeof tsCard === 'function' ? tsCard(view) : '';
  const tvBody = here ? `
      <div class="ss-frame${vertical ? ' vertical' : ''}" style="--sizing:${t.fit === 'fill' ? 'cover' : t.fit === 'stretch' ? 'fill' : 'contain'}">${shown && itemOf(shown) ? mediaImg(itemOf(shown), vids) : `<span>${esc(n.note || 'Waiting for playback')}</span>`}</div>
      <div class="sub ss-label">Now on the TV</div>
      <div class="ss-title">${esc(title)}</div>
      ${n.name ? `<div class="sub">${esc(n.name)}${n.video ? ' · plays in a loop' : ''}</div>` : ''}
      ${problems}${clock}
      <div class="ss-chips">${chips}</div>
      ${vids ? ssSoundLine(t, n) : ''}
      ${sched}
      <p class="ss-hint">A choice here lasts until ${esc(n.choiceUntil || 'midnight')}, then the ${word} of the day ${vids ? 'plays' : 'shows'} again.</p>`
    : `<div class="ss-title">The TV is not in ${esc(modeName)} mode right now</div>
      <div class="sub">${t.enabled ? 'You can still prepare everything here.' : 'The TV screen is off.'}</div>
      <div class="ss-line"><button type="button" class="primary" data-tvmode="${view}">Switch the TV to ${esc(modeName)}</button></div>${clock}${sched}`;
  // the strip: the next two weeks (a picture for each date) / day 1 to 31 of every month (a video for each day) — a click adds or changes that day's
  const strip = vids ? (t.videoDays || []).map((d) => {
    const f = d.name ? itemOf(d.name) : null;
    return `<button type="button" class="tv-day${d.day === todayDay ? ' today' : ''}" data-tvvday="${d.day}" title="${esc(f ? `Day ${d.day} of every month: ${d.name} — click to change it` : `Day ${d.day}: no video yet (${def ? 'the default video plays' : 'nothing plays'}) — click to add one`)}">
        <span class="tv-dl">${d.day === todayDay ? 'Today · ' : ''}Day ${d.day}</span>
        ${f ? tvVidThumb(f.name, f.mtime) : def ? tvVidThumb(def.name, def.mtime, 'dim') : tvThumb('')}
        <span class="tv-dn">${f ? esc(f.name) : def ? 'default video' : '—'}</span></button>`;
  }).join('') : (t.days || []).map((d, i) => {
    const f = d.name ? itemOf(d.name) : null;
    return `<button type="button" class="tv-day${i === 0 ? ' today' : ''}" data-tvday="${d.date}" title="${esc(f ? `${tvDay(d.date, true)}: ${d.name} — click to change it` : `${tvDay(d.date, true)}: no picture yet (${def ? 'the default picture shows' : 'black screen'}) — click to add one`)}">
        <span class="tv-dl">${i === 0 ? 'Today' : esc(tvDay(d.date))}</span>
        ${f ? tvThumb(f.name, f.mtime) : def ? tvThumb(def.name, def.mtime, 'dim') : tvThumb('')}
        <span class="tv-dn">${f ? esc(f.name) : def ? 'default picture' : 'black'}</span></button>`;
  }).join('');
  const show = vids ? 'tvvid' : 'tvimg', mkDef = vids ? 'tvvdef' : 'tvdef', del = vids ? 'tvvdel' : 'tvdel';
  const rows = items.map((f, i) => {
    const k = f.isDefault ? `<span class="se-where pi">default ${word}</span>`
      : f.date ? (f.date === t.today ? '<span class="se-where pi">today</span> ' : f.date < t.today ? '<span class="se-where yt">past day</span> ' : '') + esc(tvDay(f.date, true)) + (vids ? ' only' : '')
      : f.day ? `${f.day === todayDay ? '<span class="se-where pi">today</span> ' : ''}day ${f.day} of every month`
      : `<span class="se-where wait">custom ${word}</span>`;
    return `<div class="ss-row"><span class="ss-thumb">${mediaImg(f, vids)}</span>
      <div class="t"><div class="name">${esc(f.name)}</div><div class="sub">${k} · ${fmtBytes(f.size)}</div></div>
      <div class="ss-btns">
        <button type="button" data-${show}="${i}" title="${vids ? 'Play this video on the TV (in a loop) until midnight' : 'Show this picture on the TV until midnight'}">Show<span class="more"> now</span></button>
        <button type="button" data-tvat="${vids ? 'vid' : 'img'}:${i}" title="Show this ${word} on the TV at a set time (TV Scheduler)">Schedule</button>
        ${f.isDefault ? '' : `<button type="button" data-${mkDef}="${i}" title="Use this ${word} on days without their own ${word}">Default</button>`}
        <button type="button" data-${del}="${i}" class="danger" title="Delete this ${word} from the Pi">Delete</button></div></div>`;
  }).join('');
  const nasKind = vids ? 'videos' : 'pictures', hasNas = !!(t.nasPull || {})[nasKind];
  box.innerHTML = `<div class="ss-layout">
    <section class="ss-panel ss-tv" aria-label="Now on the TV"><div class="ss-hdr"><span>TV screen</span></div><div class="ss-body">${tvBody}</div></section>
    <section class="ss-panel" aria-label="${vids ? 'Videos' : 'Pictures'}"><div class="ss-hdr"><span>${vids ? 'Videos' : 'Pictures'} (${items.length})</span><span class="grow"></span>
      ${hasNas ? `<button type="button" class="text-btn" id="tvSsNas" data-kind="${nasKind}" title="Copy what is new in the NAS folder now (the folder is chosen below)">Update from NAS…</button>` : ''}
      <button type="button" class="text-btn" id="${vids ? 'tvAddVidMany' : 'tvAddMany'}" title="${vids ? 'Videos already named after their day, e.g. 1.mp4 … 31.mp4 — several at once' : 'Pictures already named after their date, e.g. 27-11-2026.jpg — several at once'}">+ Add ${word}s</button></div>
      ${hasNas ? `<details class="ss-nas"${ssNasOpen ? ' open' : ''}><summary>${icon('folderOpen')}<b>From the NAS</b>${tvNasShort(t.nasPull[nasKind])}<i class="chev" aria-hidden="true">${svg('chev')}</i></summary>${tvNasBox(nasKind, t, true)}</details>` : ''}
      <div class="ss-days-hd sub">${vids ? `Day 1 to 31 of every month — click a day to add or change its video${t.videoToday ? ` · today: <b>${esc(t.videoToday)}</b>` : ''}` : 'The next two weeks — click a day to add or change its picture'}</div>
      <div class="ss-days${vids ? ' vdays' : ''}">${strip}</div>
      <div class="ss-list">${rows || `<div class="ss-empty">No ${word}s yet. Add ${word}s named by ${vids ? 'day (1.mp4 … 31.mp4) or date' : 'date (27-11-2026.jpg)'}, or choose a default ${word} in Settings.</div>`}</div>
      <div class="ss-note"><div class="sub">${items.length} ${word}${items.length === 1 ? '' : 's'} on the Pi · ${def ? `default ${word}: ${esc(def.name)}` : `no default ${word} yet`}</div>
        <div class="sub"><b>Show now</b> puts one on the TV until midnight · <b>Default</b> is shown on days without their own ${word}. The default, a ${word} for another date, removing old ones and the file names are in <b>Settings › ${vids ? 'Videos (loop)' : 'Pictures'}</b>.</div></div>
    </section></div>`;
}
// ---- Settings › Pictures and › Videos (loop): the default, a file for one date / day, removing old ones, the file names
function tvKeepRowHtml(t, vids) {
  const sfx = vids ? 'V' : '', keepOwn = tvKeepOwn || !KEEP_PRESETS.includes(+t.keepDays);     // a number of days of one's own
  return `<div class="set-row tv-keep">Remove ${vids ? 'videos made for one date' : 'pictures'} of past days <select id="tvKeep${sfx}">${tvOpt([[0, 'Never — keep them all'], [7, 'After 7 days'], [30, 'After 30 days'], [90, 'After 90 days'], [365, 'After a year'], ['custom', 'After … days (choose)']], keepOwn ? 'custom' : t.keepDays)}</select>
      ${keepOwn ? `<span class="tv-keep-own">after <input type="number" id="tvKeepDays${sfx}" min="1" max="3650" step="1" value="${+t.keepDays || 60}"> days <button type="button" id="tvKeepSave${sfx}"${tvKeepOwn && !KEEP_PRESETS.includes(+t.keepDays) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>`;
}
function mediaSettingsHtml(t, vids) {
  const items = (vids ? t.videos : t.files) || [];
  const def = items.find(f => f.name === (vids ? t.defaultVideoFile : t.defaultFile));
  const todayDay = +String(t.today || '').slice(8, 10);
  if (vids) return `
    <div class="sub">Kept on the Pi’s SD card (${esc(t.videoFolder || '')}), each played in a loop without a break</div>
    <div class="set-row tv-def">Default video: ${def ? `<b>${esc(def.name)}</b>` : '<span class="sub">none yet — days without their own video show the default screen</span>'}</div>
    <div class="set-row inline tv-add"><button type="button" id="tvAddVidDef" title="The video for days without their own video">Set the default video…</button></div>
    <div class="set-row inline tv-add">
      <select id="tvVidDay" class="bk-time">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${i + 1 === (tvVidDaySel || todayDay) ? ' selected' : ''}>Day ${i + 1}</option>`).join('')}</select>
      <button type="button" id="tvAddVidDay" title="Choose a video on this computer for this day of every month">Add the video for this day…</button></div>
    ${tvKeepRowHtml(t, true)}
    <div class="set-note">Names like <b>1.mp4 … 31.mp4</b> (that day of every month; also “27 Murli.mp4”). A video named after a full date, like 27-11-2026.mp4, plays on that day only — before the one for the day. Days without a video play the default video (<b>video.mp4</b> or the one you choose). MP4, MOV, MKV or WebM; a new video for a day replaces that day’s video. <b>+ Add videos</b> on the page takes several at once, already named by day.</div>`;
  return `
    <div class="sub">Kept on the Pi’s SD card (${esc(t.folder || '')})</div>
    <div class="set-row tv-def">Default picture: ${def ? `<b>${esc(def.name)}</b>` : '<span class="sub">none yet — days without their own picture show a black screen</span>'}</div>
    <div class="set-row inline tv-add"><button type="button" id="tvAddDef" title="The picture for days without their own picture">Set the default picture…</button></div>
    <div class="set-row inline tv-add">
      <input type="date" id="tvDate" class="bk-time" value="${esc(tvDateSel || (tvUpDate && /^\d{4}-/.test(tvUpDate) ? tvUpDate : t.today))}">
      <button type="button" id="tvAddDay" title="Choose a picture on this computer for the date on the left">Add a picture for this date…</button></div>
    ${tvKeepRowHtml(t, false)}
    <div class="set-note">Names like <b>27-11-2026.jpg</b>, 27-11-26.jpg or 2026-11-27.jpg (JPG, PNG, WebP, BMP or GIF). A new picture for a day replaces that day’s picture. The default picture is <b>image.jpg</b> (or the one you choose). <b>+ Add pictures</b> on the page takes several at once, already named by date.</div>`;
}
// ---- Settings › Screen (HDMI), Slideshow playback, Background music ----
function slidePlayHtml(t) {
  const secsOwn = tvSlideOwn || !SLIDE_PRESETS.includes(+t.slideSecs);
  const secsLabel = (s) => (s < 60 ? `${s} second${s === 1 ? '' : 's'}` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} minute${s > 60 ? 's' : ''}`);
  return `
    <div class="set-row tv-keep">Change the picture every <select id="tvSlideSecs">${tvOpt([...SLIDE_PRESETS.map(s => [s, secsLabel(s)]), ['custom', 'Seconds of my own…']], secsOwn ? 'custom' : t.slideSecs)}</select>
      ${secsOwn ? `<span class="tv-keep-own"><input type="number" id="tvSlideSecsOwn" min="1" max="3600" step="1" value="${+t.slideSecs || 10}"> seconds <button type="button" id="tvSlideSecsSave"${tvSlideOwn && !SLIDE_PRESETS.includes(+t.slideSecs) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>
    <div class="set-row">Order <span class="seg yt-seg tv-orient">${[['name', 'By name'], ['shuffle', 'Shuffle']].map(([k, l]) => `<button type="button" data-tvslideorder="${k}"${(t.slideOrder || 'name') === k ? ' class="on"' : ''}>${l}</button>`).join('')}</span></div>
    <div class="set-note">The pictures change without a black gap. Their folder: ${esc(t.slideFolder || '')}. The Pi starts straight into the slideshow every time it is switched on (no start screen). Upright pictures fill a vertical TV (Screen (HDMI) › Vertical).</div>`;
}
function slideMusicHtml(t) {
  const musics = t.musicFiles || [];
  const mrows = musics.map((f, i) => `<div class="row tv-row${f.name === t.slideMusic ? ' on' : ''}"><span class="tv-thumb tv-music">♪</span><div class="t"><div>${esc(f.name)}</div><div class="sub">${f.name === t.slideMusic ? '<span class="se-where pi">chosen</span> ' : ''}${fmtBytes(f.size)}</div></div>
      ${f.name === t.slideMusic ? '' : `<button type="button" data-tvmusicuse="${i}" title="The background music of the slideshow">Use</button>`}<button type="button" data-tvmusicdel="${i}" class="danger" title="Delete this music file from the Pi">Delete</button></div>`).join('');
  return `
    <div class="sub">Plays while the slideshow is on the TV (${esc(t.musicFolder || '')})</div>
    <label class="set-row">Music <select id="tvSlideMusic">${tvOpt([['', musics.length ? 'None — no music' : 'None — add a music file'], ...musics.map(f => [f.name, f.name])], t.slideMusic || '')}</select></label>
    <div class="set-row inline tv-add">
      <button type="button" id="tvAddMusic" title="An MP3 (or M4A, OGG, FLAC, WAV) from this computer">Add music…</button>
      <label class="check"><input type="checkbox" id="tvSlideLoop"${t.slideLoop !== false ? ' checked' : ''}> Loop the music without a break</label>
    </div>
    ${t.musicErr ? `<div class="tv-err tv-problem"><b>The slideshow music has a problem.</b> ${esc(t.musicErr)}</div>` : ''}
    <div class="set-note">With <b>Loop</b>, the music starts again at once when it ends — the end joins the start without a pause (an MP3 made from a looping track loops seamlessly). Without it, the music plays once. Sound card, volume and mute: under <b>Screen (HDMI)</b>.</div>
    <details class="bk-list tv-list"${musics.length ? '' : ' hidden'}><summary>Music files (${musics.length})</summary>${mrows}</details>`;
}
function drawTvSlideSettings(t) {
  const screen = $('#tvScreenSetBox'); if (screen) drawTv(t, screen, 'common');
  const head = document.querySelector('#settingsModal .set-sec[data-sec="Screen (HDMI)"] .set-sec-head span');
  if (head) { let s = head.querySelector('small'); if (!s) { s = document.createElement('small'); head.appendChild(s); } s.textContent = tvScreenSummary(t); }
  const play = $('#tvSlidePlayBox'); if (play) play.innerHTML = slidePlayHtml(t);
  const mus = $('#tvSlideMusicBox'); if (mus) mus.innerHTML = slideMusicHtml(t);
  const pic = $('#tvPicSetBox'); if (pic) pic.innerHTML = mediaSettingsHtml(t, false);
  const vid = $('#tvVidSetBox'); if (vid) vid.innerHTML = mediaSettingsHtml(t, true);
  // (a profile without a mode has no section for it)
  const modes = t.modes || (typeof ST !== 'undefined' && ST.tvModes) || ['slideshow', 'pictures', 'videos'];
  for (const [name, mode] of [['Slideshow playback', 'slideshow'], ['Background music', 'slideshow'], ['Pictures', 'pictures'], ['Videos (loop)', 'videos']]) {
    const sec = document.querySelector(`#settingsModal .set-sec[data-sec="${name}"]`);
    if (!sec) continue;
    sec.hidden = !modes.includes(mode);
    if (sec.hidden && sec.classList.contains('open')) openSetSec(null);
  }
}
// ---- the Screen panel at the top of every TV mode's screen (and the Video player's): switch the TV screen on / off, the HDMI
// port, the picture size, horizontal / vertical, the sound card, volume and mute — folded, with the current choice in one line
let tvScreenOpen = false;
function tvScreenSummary(t) {
  if (!t.enabled) return 'The TV screen is off — nothing plays on the HDMI port';
  const r = +t.rotate, vertical = r === 90 || r === 270;
  const port = t.port === 'auto' ? 'HDMI: automatic' : ((t.ports || []).find(p => p.id === t.port) || { label: t.port }).label;
  const fit = { fit: 'Fit', fill: 'Fill', stretch: 'Stretch' }[t.fit] || 'Fit';
  const sound = t.sound === 'off' ? 'no sound' : t.mute ? 'muted' : `sound ${+t.volume}%`;
  return [vertical ? `Vertical (top on the ${r === 90 ? 'right' : 'left'})` : r === 180 ? 'Horizontal, upside down' : 'Horizontal', fit, port, sound].join(' · ');
}
function tvScreenPanel(t) {
  const tmp = document.createElement('div');
  drawTv(t, tmp, 'common');                                         // (the controls, as they were in Settings)
  // folded: a button row (the TV icon, "Screen settings", the current choice, "Change ▾"); open: "Close ▴"
  return `<details class="tv-screen-panel"${tvScreenOpen ? ' open' : ''}><summary>
      <span class="tvs-ic">${icon('tv')}</span>
      <span class="tvs-t"><b>Screen settings</b><span class="sub">${esc(tvScreenSummary(t))}</span></span>
      <span class="tvs-btn"><span class="tvs-change">Change</span><span class="tvs-close">Close</span>${icon('chev')}</span></summary>
    <div class="tv-screen-body">${tmp.innerHTML}</div></details>`;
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
  // only while a Screen panel is open (on a mode's screen or the Video player's)
  if (!document.querySelector('.tv-screen-panel[open]') || !TV || !TV.enabled) { tvStatsLast = null; return; }
  const r = await q('tvStats', {}, true);
  tvStatsLast = r && r.ok ? r : null;
  const el = $('#tvStats'); if (el) el.textContent = tvStatsText(tvStatsLast);
}
setInterval(tvStatsPoll, 5000);
$('#settingsModal').addEventListener('click', (e) => { if (e.target.closest('.set-sec-head')) setTimeout(tvStatsPoll, 300); });
// Settings › Start screen shows only while the TV screen is enabled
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
  // when the Pi is switched on: the last played mode, or always one mode (the ones this profile has)
  const BOOT = { queue: 'Video player', pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'YouTube link', slideshow: 'Slideshow' };
  const bootModes = (t.modes || ST.tvModes || Object.keys(BOOT)).filter(m => BOOT[m]);
  const boot = t.bootMode || 'last';
  box.innerHTML = `
    ${t.enabled ? '' : '<div class="set-note tv-auto">The TV screen is off — turn it on under <b>TV screen</b>. These settings are kept for when it is on.</div>'}
    <label class="set-row">When the Pi is switched on <select id="tvBootMode">${opt([['last', 'Last played mode — what was on before'], ...bootModes.map(m => [m, `Default mode: ${BOOT[m]}`])], boot)}</select></label>
    <div class="set-note">${boot === 'last' ? 'The TV comes back to the mode it had. In the <b>Video player</b> the video that was playing plays on from where it was, after the start screen.' : `The TV always starts in <b>${esc(BOOT[boot] || boot)}</b>, after the start screen — whatever was on before.`}</div>
    <div class="set-row tv-keep"><label class="check"><input type="checkbox" id="tvStartOn"${t.startOn ? ' checked' : ''}> Show it for</label>
      <select id="tvStartSecs">${opt([...START_PRESETS.map(s => [s, secsLabel(s)]), ['custom', 'Seconds of my own…']], secsOwn ? 'custom' : t.startSecs)}</select>
      ${secsOwn ? `<span class="tv-keep-own"><input type="number" id="tvStartSecsOwn" min="5" max="900" step="1" value="${+t.startSecs || 60}"> seconds <button id="tvStartSecsSave"${tvSecsOwn && !START_PRESETS.includes(+t.startSecs) ? '' : ' class="primary"'}>Save</button></span>` : ''}</div>
    <div class="set-row tv-shows">Shows <span class="seg yt-seg tv-seg">${[['screen', 'The default picture with text and QR codes'], ['video', 'The default video'], ['black', 'Black screen']]
      .map(([k, l]) => `<button data-tvstartshow="${k}"${shows === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('')}</span></div>
    ${shows === 'video' && !dvid ? '<div class="set-note">There is no default video yet — until there is, the start screen shows the default picture with the text and QR codes. Add one under <b>TV screen › Videos (loop)</b>.</div>' : ''}
    ${shows === 'screen' || (shows === 'video' && !dvid) ? `
    <label class="set-row">QR codes <select id="tvStartQr">${opt([['key', 'With the remote key — scan and control (first setup, a private hall)'], ['nokey', 'Without the key — the phone asks for the key (a TV the public sees)'], ['off', 'None — no QR codes or address on the TV']], t.startQr === true ? 'key' : t.startQr === false ? 'off' : t.startQr)}</select></label>
    <div class="set-note">The QR codes open the phone remote and the full page, with the Pi’s address under them. <b>With the remote key</b> anyone who scans them can control the player — right for the first setup. On a TV the public sees, choose <b>Without the key</b> (only people who know the key can control it) or <b>None</b>.</div>
    <label class="set-row check"><input type="checkbox" id="tvStartPath"${t.startPath ? ' checked' : ''}> Where the videos and the pictures are kept on the Pi (${esc(t.musicDir ? t.musicDir + ', ' : '')}${esc(t.folder)})</label>
    <div class="tv-start">
      <div class="tv-start-edit">
        <label class="sub" for="tvStartText">Text (up to four lines — English, हिन्दी or తెలుగు)</label>
        <textarea id="tvStartText" rows="4" maxlength="300" spellcheck="false" placeholder="e.g. Om Shanti — welcome">${esc(tvTextDraft !== null ? tvTextDraft : t.startText || '')}</textarea>
        ${t.startErr ? `<div class="tv-err">${esc(t.startErr)}</div>` : ''}
      </div>
      <span class="tv-thumb tv-start-prev${vertical ? ' tall' : ''}" title="The start screen, as the TV shows it"><img src="/api/tvimg?k=${encodeURIComponent(KEY)}&start=1&v=${tvStartV(t, def)}" alt=""></span>
    </div>
    <div class="tv-start-btns">
      <button id="tvStartSave"${tvTextDraft !== null && tvTextDraft !== (t.startText || '') ? ' class="primary"' : ''}>Save the text</button>
      <button id="tvStartBg" title="The background is the default picture">Change the background…</button>
      <button id="tvStartShow"${t.enabled ? '' : ' disabled title="The TV screen is off"'}>Show it on the TV now</button>
    </div>` : `<div class="tv-start-btns"><button id="tvStartShow"${t.enabled ? '' : ' disabled title="The TV screen is off"'}>Show it on the TV now</button></div>`}`;
}
// kind 'video': into the videos folder (date: 'day:N' — that day of every month · 'default' · 'custom' · '' named by day)
// Sent like the Library's uploads (library.js): the box shows how far it is, ✕ stops it, one lot at a time — and a file
// the Pi would refuse for its size is said before it is sent (the Pi's limits: a video 2 GB, music 300 MB, a picture 60 MB).
const TV_UP_MAX = { video: [2 * 1024 ** 3, '2 GB'], music: [300 * 1024 ** 2, '300 MB'], picture: [60 * 1024 ** 2, '60 MB'] };
async function tvUpload(files, date, kind = '') {
  let added = 0, last = null;
  // for a TV Scheduler time (its one picture / video): kept on the Pi, not shown now — chosen in the editor (sched.js)
  const forTs = typeof tsUpWait !== 'undefined' && !!tsUpWait; if (forTs) tsUpWait = '';
  // the operator lock: what goes to the TV screen is a Setting — the PIN is asked first, not after the file was sent
  if (!lockIsOpen() && !(await askPin('change'))) return;
  const word = kind === 'video' ? 'video' : kind === 'music' ? 'music file' : 'picture';
  const [max, maxText] = TV_UP_MAX[kind === 'video' || kind === 'music' ? kind : 'picture'];
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let sent = 0;
  const upDone = await upTurn();
  try {
    $('#upBox').hidden = false;
    for (const [i, f] of files.entries()) {
      if (upStop || keyIsGone) break;
      let r;
      if (f.size > max) r = { ok: false, error: `That ${word} is too big (${maxText} at most)` };
      else {
        $('#upTitle').textContent = files.length > 1 ? `Sending ${word} ${i + 1} of ${files.length} to the Pi` : `Sending the ${word} to the Pi`;
        $('#upFile').textContent = f.name;
        const show = (frac) => {
          const p = Math.round(((sent + frac * f.size) / total) * 100);
          $('#upPct').textContent = p + '%'; $('#upBar').style.width = p + '%';
          $('#upBarWrap').setAttribute('aria-valuenow', String(p));
        };
        show(0);
        // a custom picture / video goes on the TV at once (until midnight)
        const url = `/api/tvupload?name=${encodeURIComponent(f.name)}&date=${encodeURIComponent(date || '')}${date === 'custom' && !forTs ? '&show=1' : ''}${kind ? `&kind=${kind}` : ''}`;
        r = await uploadOne('', f, show, url);
        if (r.locked && await askPin('change')) r = await uploadOne('', f, show, url);      // (locked after all — the two minutes were over: once more)
        if (r.offline) r.error = 'Not connected to the Pi — try again in a moment';
      }
      sent += f.size;
      if (r.ok) { added++; last = r; } else if (!r.stopped && !keyIsGone) toast(files.length > 1 ? `${f.name}: ${r.error || 'not added'}` : r.error || 'Not added', true);
    }
  } finally { upDone(); }
  if (keyIsGone) return;
  if (upStop && !added) toast('Upload stopped');
  if (added === 1 && last) toast(last.msg);
  else if (added > 1) toast(`Added ${added} of ${files.length} ${word}s`);
  if (forTs && last && typeof tsItem !== 'undefined' && tsItem) tsItem.file = last.name;
  loadTv();
}
function tvPick(date, many, kind = '') {
  tvUpDate = date; tvUpKind = kind; if (typeof tsUpWait !== 'undefined') tsUpWait = '';       // (the TV Scheduler sets tsUpWait after this)
  const i = $('#tvFiles'); i.multiple = !!many; i.value = '';
  i.accept = kind === 'video' ? 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.avi,.ts'
    : kind === 'music' ? 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav'
    : 'image/jpeg,image/png,image/webp,image/bmp,image/gif,.jpg,.jpeg,.png,.webp,.bmp,.gif';
  i.click();
}
$('#tvFiles').addEventListener('change', (e) => { const files = [...(e.target.files || [])]; if (files.length) tvUpload(files, tvUpDate, tvUpKind); });
async function tvSet(x) { await q('tvSet', x); loadTv(); }
// the same controls in Settings › TV screen and Settings › Start screen
const tvListen = (ev, fn) => ['#tvStartBox', '#modeBox', '#playerScreenBox', '#tvScreenSetBox', '#tvSlidePlayBox', '#tvSlideMusicBox', '#tvPicSetBox', '#tvVidSetBox'].forEach((s) => { const el = $(s); if (el) el.addEventListener(ev, fn); });
tvListen('change', (e) => {
  const id = e.target.id;
  if (id === 'tvOn') tvSet({ enabled: e.target.checked });
  else if (id === 'tvPort') tvSet({ port: e.target.value });
  else if (id === 'tvSound') tvSet({ sound: e.target.value });
  else if (id === 'tvVol') tvSet({ volume: +e.target.value });
  else if (id === 'tvYtQuality') tvSet({ ytQuality: +e.target.value });
  else if (id === 'tvVidDay') tvVidDaySel = +e.target.value;
  else if (id === 'tvDate') tvDateSel = e.target.value;
  else if (id === 'tvSlideSecs') {
    if (e.target.value === 'custom') { tvSlideOwn = true; renderTv(); setTimeout(() => $('#tvSlideSecsOwn')?.select(), 30); }
    else { tvSlideOwn = false; tvSet({ slideSecs: +e.target.value }); }
  }
  else if (id === 'tvSlideMusic') tvSet({ slideMusic: e.target.value });
  else if (id === 'tvSlideLoop') tvSet({ slideLoop: e.target.checked });
  else if (id === 'tvFit') tvSet({ fit: e.target.value });
  else if (id === 'tvKeep' || id === 'tvKeepV') {
    if (e.target.value === 'custom') { tvKeepOwn = true; renderTv(); setTimeout(() => $(`#${id === 'tvKeepV' ? 'tvKeepDaysV' : 'tvKeepDays'}`)?.select(), 30); }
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
  const enter = { tvKeepDays: '#tvKeepSave', tvKeepDaysV: '#tvKeepSaveV', tvStartSecsOwn: '#tvStartSecsSave', tvYtLink: '#tvYtPlay', tvSlideSecsOwn: '#tvSlideSecsSave' }[e.target.id];
  if (e.key === 'Enter' && enter) { e.preventDefault(); $(enter)?.click(); }
});
// the start screen text / the YouTube link: kept while it is typed (the box is drawn again when the TV changes)
tvListen('input', (e) => {
  if (e.target.id === 'tvVol') { document.querySelectorAll('#tvVolN').forEach((s) => { s.textContent = `${e.target.value}%`; }); return; }
  if (e.target.id === 'tvYtLink') { tvYtDraft = e.target.value; return; }
  if (e.target.id === 'tvDate') { tvDateSel = e.target.value; return; }
  if (e.target.id !== 'tvStartText') return;
  tvTextDraft = e.target.value;
  const b = $('#tvStartSave'); if (b) b.classList.toggle('primary', tvTextDraft !== (TV && TV.startText || ''));
});
tvListen('click', async (e) => {
  // the Screen panel folded open / closed: remembered (the screen is drawn again when the TV changes)
  const sm = e.target.closest('.tv-screen-panel > summary');
  if (sm) { tvScreenOpen = !sm.parentElement.open; setTimeout(tvStatsPoll, 300); return; }
  const b = e.target.closest('button'); if (!b || !TV) return;
  // whatever would put this mode (or the start screen) on the TV asks first when something else is on it (modes.js: ensureMode)
  if (b.closest('#modeBox') && modeScreen()) {
    const d = b.dataset;
    const puts = !!d.tvmode || (d.tvshow && d.tvshow !== 'custom') || d.tvimg !== undefined || d.tvvid !== undefined || d.tvytplay !== undefined || d.tvlive !== undefined || d.tvslidenow !== undefined
      || ['tvYtPlay', 'tvYtRetry', 'tvAddCustom', 'tvAddCustomV'].includes(b.id);
    if (puts && !(await ensureMode(modeByRoute(ROUTE).id))) return;
  }
  if (b.id === 'tvStartShow') {
    const busy = tvBusy();
    if (busy && (await tvAsk({ busy, target: 'the start screen', look: false })) !== 'switch') return;
  }
  const f = (k) => TV.files[+b.dataset[k]];
  const v = (k) => (TV.videos || [])[+b.dataset[k]];
  const l = (k) => (TV.ytLinks || [])[+b.dataset[k]];
  // the tabs: what the TV shows (the switch above turns the TV screen on / off)
  if (b.dataset.tvmode) {
    if (b.dataset.tvmode !== (TV.mode || 'pictures')) tvSet({ mode: b.dataset.tvmode });
    return;
  }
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
  // the Pictures panel's "Update from NAS…": the NAS folder is updated now; with no folder yet, the folder is chosen
  if (b.id === 'tvSsNas') {
    const kind = b.dataset.kind || 'slides';
    if ((((TV || {}).nasPull || {})[kind] || {}).path) { await q('tvNasUpdate', { kind }); loadTv(); }
    else {
      const d = document.querySelector('#modeBox details.ss-nas'); if (d) { d.open = true; ssNasOpen = true; }   // (the drop-down opens with the chooser)
      document.querySelector(`#modeBox [data-tvnas="${kind}"] [data-tvnasact="pick"]`)?.click();
    }
    return;
  }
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
  if (b.dataset.tvlive !== undefined) {
    const c = (LIVE || [])[+b.dataset.tvlive]; if (!c) return;
    const r = await q('tvSet', { ytLink: c.url }, true);
    if (r.ok) toast(`TV: “${c.name}” — what the channel streams live`); else toast(r.error || 'Couldn’t play it', true);
    loadTv(); return;
  }
  if (b.id === 'tvLiveAdd') { openSettings('YouTube'); return; }
  if (b.id === 'tvYtRetry') { await q('tvShow', { what: 'auto' }); loadTv(); return; }
  if (b.dataset.tvytplay !== undefined && l('tvytplay')) { await q('tvSet', { ytLink: l('tvytplay').link }); loadTv(); return; }
  if (b.dataset.tvytdel !== undefined && l('tvytdel')) { tvSet({ ytForget: l('tvytdel').link }); return; }
  // videos
  if (b.id === 'tvAddVidDay') { tvPick(`day:${+$('#tvVidDay').value}`, false, 'video'); return; }
  if (b.id === 'tvAddVidDef') { tvPick('default', false, 'video'); return; }
  if (b.id === 'tvAddVidMany') { tvPick('', true, 'video'); return; }
  if (b.id === 'tvAddCustomV') { tvPick('custom', false, 'video'); return; }
  if (b.dataset.tvvday) { tvVidDaySel = +b.dataset.tvvday; tvPick(`day:${b.dataset.tvvday}`, false, 'video'); return; }
  if (b.dataset.tvvid !== undefined && v('tvvid')) { await q('tvShow', { what: 'video', name: v('tvvid').name }); loadTv(); return; }
  if (b.dataset.tvvdef !== undefined && v('tvvdef')) { await q('tvVideoDefault', { name: v('tvvdef').name }); loadTv(); return; }
  if (b.dataset.tvvdel !== undefined && v('tvvdel')) {
    const x = v('tvvdel');
    if (!(await confirmBox({ message: `Delete “${x.name}” from the Pi?`, ok: 'Delete', danger: true, detail: x.day ? `It is the video for day ${x.day} of every month.` : x.date ? `It is the video for ${tvDay(x.date, true)}.` : '' }))) return;
    await q('tvVideoDelete', { name: x.name }); loadTv(); return;
  }
  if (b.dataset.tvshow) { await q('tvShow', { what: b.dataset.tvshow }); loadTv(); }
  else if (b.id === 'tvClockSet') { await setPiTime(b); loadTv(); }
  else if (b.id === 'tvKeepSave' || b.id === 'tvKeepSaveV') {
    const n = Number($(b.id === 'tvKeepSaveV' ? '#tvKeepDaysV' : '#tvKeepDays').value);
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
  else if (b.dataset.tvimg !== undefined && f('tvimg')) { await q('tvShow', { what: 'image', name: f('tvimg').name }); loadTv(); }
  else if (b.dataset.tvdef !== undefined && f('tvdef')) { await q('tvDefault', { name: f('tvdef').name }); loadTv(); }
  else if (b.dataset.tvdel !== undefined && f('tvdel')) {
    const x = f('tvdel');
    if (!(await confirmBox({ message: `Delete “${x.name}” from the Pi?`, ok: 'Delete', danger: true, detail: x.date ? `It is the picture for ${tvDay(x.date, true)}.` : '' }))) return;
    await q('tvDelete', { name: x.name }); loadTv();
  }
});
// the TV screen changed (from another page, Companion, midnight, a TV plugged in): the open Settings follow
let tvVolTimer = 0;
function tvState() {
  // the volume comes with every step of a slider being dragged (here, on another page, on the phone): the Screen panel shows it at
  // once, and the TV is read again only when it has stopped moving — not once a step
  const v = ST.tv ? ST.tv.volume : undefined;
  if (TV && Number.isFinite(v) && v !== TV.volume) {
    TV.volume = v;
    if (!(document.activeElement && document.activeElement.id === 'tvVol')) {          // (not the one being dragged)
      document.querySelectorAll('#tvVol').forEach((el) => { el.value = v; });
      document.querySelectorAll('#tvVolN').forEach((el) => { el.textContent = `${v}%`; });
    }
    clearTimeout(tvVolTimer); tvVolTimer = setTimeout(loadTv, 800);
  }
  const s = JSON.stringify(ST.tv ? { ...ST.tv, left: undefined, volume: undefined, clockWait: !!ST.clockWait } : null);     // (not every second of the start screen)
  if (s === tvSeen) return;
  tvSeen = s;
  loadTv();
}

// ---- "From the NAS" in Pictures, Videos (loop) and Slideshow: new files from a NAS folder, by hand and at power-on
// (server/tvnas.js — in the background; the TV keeps showing)
const TV_NAS_WORD = { pictures: ['picture', 'pictures'], videos: ['video', 'videos'], slides: ['picture', 'slideshow pictures'] };
function tvNasWhen(ms) {
  const d = new Date(ms), t = new Date(), pad = (x) => String(x).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === t.toDateString() ? `today ${hm}` : `${pad(d.getDate())}-${pad(d.getMonth() + 1)} ${hm}`;
}
// the Slideshow screen's "From the NAS" drop-down: open or closed is kept while the page is drawn again
let ssNasOpen = false;
document.getElementById('modeBox').addEventListener('toggle', (e) => { if (e.target.matches && e.target.matches('details.ss-nas')) ssNasOpen = e.target.open; }, true);
// the drop-down's one line, as it is when closed: where it stands (the folder and the buttons are inside)
function tvNasShort(o) {
  o = o || {};
  const L = o.last;
  let text, bad = false;
  if (!o.path) text = 'No NAS folder yet';
  else if (o.running) text = 'Updating…';
  else if (L && L.error) { text = 'Last update failed'; bad = true; }
  else if (L) {
    const parts = [L.added && `${L.added} new`, L.changed && `${L.changed} changed`, L.removed && `${L.removed} deleted`, L.failed && `${L.failed} could not be copied`].filter(Boolean);
    text = `Updated ${tvNasWhen(L.at)} · ${parts.length ? parts.join(', ') : 'nothing new'}`;
    bad = !!L.failed;
  } else text = 'Not updated yet';
  return `<span class="sub ss-nas-sum${bad ? ' tv-err' : ''}">${text}</span>`;
}
function tvNasBox(kind, t, flat) {
  const o = (t.nasPull || {})[kind];
  if (!o) return '';
  const w = TV_NAS_WORD[kind], L = o.last;
  let last = '';
  if (o.running) last = 'Updating from the NAS… the TV keeps showing';
  else if (L && L.error) last = `Last update: ${tvNasWhen(L.at)}, ${esc(L.how)} — <span class="tv-err">${esc(L.error)}</span>`;
  else if (L) {
    const parts = [L.added && `${L.added} new`, L.changed && `${L.changed} changed`, L.removed && `${L.removed} deleted`, L.failed && `<span class="tv-err">${L.failed} could not be copied</span>`].filter(Boolean);
    last = `Last update: ${tvNasWhen(L.at)}, ${esc(L.how)} · ${parts.length ? parts.join(', ') : 'nothing new'}`;
  }
  return `<div class="tv-nas${flat ? ' flat' : ''}" data-tvnas="${kind}">
    ${flat ? '' : `<div class="tv-nas-hd">${icon('folderOpen')}<b>From the NAS</b><span class="sub">new ${w[1]}</span></div>`}
    <div class="set-row inline tv-add">${o.path ? `<span class="tv-nas-path" title="${esc(o.path)}">${esc(o.path)}</span>` : '<span class="sub tv-nas-path">No NAS folder yet — choose one to fill this tab from the NAS</span>'}
      <button type="button" data-tvnasact="pick">${o.path ? 'Change folder…' : 'Choose NAS folder…'}</button>
      ${o.path ? `<button type="button" class="text-btn" data-tvnasact="clear" title="Stop taking files from this NAS folder (nothing is deleted)">Remove</button>
      <button type="button" class="primary" data-tvnasact="now" title="Copy what is new or changed now — in the background">${icon('refresh')} ${o.running ? 'Updating…' : 'Update now'}</button>` : ''}</div>
    ${o.path ? `<label class="check tv-nas-boot"><input type="checkbox" data-tvnasact="boot"${o.boot ? ' checked' : ''}> Also when the Pi starts (it waits up to 5 minutes for the NAS)</label>` : ''}
    ${last ? `<div class="sub tv-nas-last">${last}</div>` : ''}
    ${o.path ? `<div class="set-note">New and changed files are copied in the background — the TV keeps showing. This tab matches the NAS folder: a file deleted there is deleted here too, and one added here that is not in the NAS folder is deleted at the next update.</div>` : ''}
  </div>`;
}
tvListen('click', async (e) => {
  const b = e.target.closest('[data-tvnasact]'); if (!b || b.type === 'checkbox') return;
  const kind = b.closest('[data-tvnas]').dataset.tvnas, o = ((TV || {}).nasPull || {})[kind] || {};
  const act = b.dataset.tvnasact;
  if (act === 'now') { await q('tvNasUpdate', { kind }); loadTv(); return; }
  if (act === 'clear') { await q('tvNasSet', { kind, path: '' }); loadTv(); return; }
  if (act === 'pick') {
    const p = await pickFolder({ title: `NAS folder for new ${TV_NAS_WORD[kind][1]}`, ok: 'Take new files from here', start: o.path || '',
      note: 'A folder on a NAS share (Settings › Storage › NAS). Its files are copied to this tab, and the tab follows it: a file deleted there is deleted here too.' });
    if (!p) return;
    // the tab will match the NAS folder: files here that are not in it are deleted — asked before anything is copied or deleted
    const mine = kind === 'videos' ? (TV || {}).videoCount : kind === 'slides' ? ((TV || {}).slides || []).length : (TV || {}).count;
    if (mine > 0 && !(await confirmBox({ message: `Take new ${TV_NAS_WORD[kind][1]} from this NAS folder?`, ok: 'Yes, match the NAS folder', danger: true,
      detail: `Folder: ${p}. This tab will match that folder: the ${mine} ${TV_NAS_WORD[kind][mine === 1 ? 0 : 1]} on the Pi now will be deleted at the first update unless ${mine === 1 ? 'it is' : 'they are'} in that folder too. Only files directly in the NAS folder count, not the folders inside it.` }))) return;
    const r = await q('tvNasSet', { kind, path: p });
    if (r.ok) { await q('tvNasUpdate', { kind }, true); }
    loadTv();
  }
});
tvListen('change', async (e) => {
  const c = e.target.closest('input[data-tvnasact="boot"]'); if (!c) return;
  await q('tvNasSet', { kind: c.closest('[data-tvnas]').dataset.tvnas, boot: c.checked }); loadTv();
});
