/* The player card (what the TV shows now, seek, transport, volume, play modes) and "Up next" (the queue). */
'use strict';

// ================= PICTURES OF ITEMS =================
const KIND_ICON = { video: 'video', picture: 'picture', url: 'yt' };
const thumbUrl = (path) => `/api/thumb?k=${encodeURIComponent(KEY)}&path=${encodeURIComponent(path)}`;
// a small picture of a queue item / a library file; none (the icon shows): a stream link, a file still downloading
function itemThumbSrc(it) {
  if (it.yt) return `https://i.ytimg.com/vi/${encodeURIComponent(it.yt)}/mqdefault.jpg`;
  if (it.kind === 'url' || it.wait || !it.path) return '';
  return thumbUrl(it.path);
}
// the icon sits behind the picture: a picture that is not there (yet) hides itself and the icon shows
function thumbBox(src, kind, extra = '') {
  return `<span class="thumb k-${esc(kind)}">${icon(KIND_ICON[kind] || 'video')}${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">` : ''}${extra}</span>`;
}

// ================= THE PLAYER CARD =================
let Q = [];            // the queue: [{ id, kind, name, path, ext, start, dur, wait, pct, yt }]
let QIDX = -1;         // the index of the item playing (or the one that plays next)
const curItem = () => Q.find(e => e.id === ST.q.curId) || null;
// the queue is on the TV (a TV tab owns the screen: the queue waits)
const qPlaying = () => !!ST.q.playing && ST.q.active !== false;
const MODE_LABEL = { pictures: 'Pictures (picture of the day)', videos: 'Videos (loop)', youtube: 'a YouTube link', slideshow: 'the Slideshow' };
let nowArt = '';       // the picture beside the title, as it was drawn last

function renderPlayer() {
  const s = ST.q || {}, tv = ST.tv, cur = curItem();
  const playing = qPlaying(), paused = !!s.paused, black = !!s.black;
  let title, sub = '', label = 'On the TV', err = '';
  if (!tv) { title = connected ? 'Reading the TV…' : 'Connecting to the Pi…'; }
  else if (!tv.on) { title = 'The TV screen is off'; sub = 'Turn it on to play the queue on the TV'; label = 'TV'; }
  else if (!s.active) { title = `The TV shows ${MODE_LABEL[tv.mode] || 'something else'}`; sub = 'The queue is waiting'; label = 'TV'; }
  else if (playing && cur) {
    title = cur.name;
    sub = s.gapLeft > 0 ? `Next video in ${s.gapLeft} s — press Play to start it now` : black ? 'Black screen — the TV is dark' : paused ? 'Paused' : cur.kind === 'picture' ? `Picture · shows for ${s.picSecs || 10} s` : 'Playing on the TV';
  } else { title = 'Nothing playing'; sub = Q.length ? 'Press play to start the queue' : 'Add videos or pictures from the library'; }
  if (tv && tv.error) err = tv.error;
  $('#nowLabel').textContent = label;
  $('#nowTitle').textContent = title; $('#nowTitle').title = title;
  $('#nowSub').textContent = sub;
  $('#nowSub').classList.toggle('gap-note', playing && s.gapLeft > 0);
  $('#nowErr').textContent = err; $('#nowErr').hidden = !err;
  const nowOn = !!(s.active && playing && cur);
  // (drawn again only when it changes: the state comes about once a second, and a picture the Pi could not make was asked for each time)
  const art = nowOn ? thumbBox(itemThumbSrc(cur), cur.kind) : `<span class="thumb k-tv">${icon('tv')}</span>`;
  if (art !== nowArt) { nowArt = art; $('#nowThumb').innerHTML = art; }
  $('#player').classList.toggle('is-playing', nowOn && !paused && !black);
  // ♡ Favourite: the item playing
  const fb = $('#favBtn'), fav = !!(nowOn && s.fav);
  fb.disabled = !nowOn; fb.classList.toggle('on', fav); fb.setAttribute('aria-pressed', String(fav));
  setIcon(fb, fav ? 'heartFill' : 'heart'); fb.title = fav ? 'Remove from Favourites (F)' : 'Add to Favourites (F)';
  // the dot at the top: the TV (green: showing, amber: waiting, red: a problem, grey: off)
  const dot = $('#tvDot');
  const st = !tv ? 'unknown' : !tv.on ? 'off' : tv.error ? 'bad' : tv.shown ? 'ok' : 'wait';
  dot.dataset.st = st;
  const tip = { unknown: 'TV: not known yet', off: 'TV screen: off', bad: 'TV problem: ' + err, ok: 'TV: showing', wait: 'TV: waiting for the picture' }[st];
  dot.title = tip; $('#tvDotText').textContent = { unknown: 'TV', off: 'TV off', bad: 'TV problem', ok: 'TV', wait: 'TV…' }[st];
  dot.setAttribute('aria-label', tip);
  // buttons
  const showPause = playing && !paused && !black;
  $('#playBtn').innerHTML = icon(showPause ? 'pause' : 'play');
  $('#playBtn').title = showPause ? 'Pause (Space)' : 'Play (Space)'; $('#playBtn').setAttribute('aria-label', showPause ? 'Pause' : 'Play');
  $('#stopBtn').disabled = !playing;
  $('#prevBtn').disabled = $('#nextBtn').disabled = !Q.length;
  // seek: only a video from the Pi can be moved around
  const seekable = playing && !black && s.kind === 'video' && s.dur > 0;
  $('#seek').disabled = !seekable;
  if (!seekable) seeking = false;      // (switched off while it was dragged — the video ended: no "change" comes, and it would stay held)
  $('#blackBtn').classList.toggle('on', black); $('#blackBtn').setAttribute('aria-pressed', String(black));
  setSelect($('#speedSel'), s.speed);
  $('#speedSel').disabled = !(s.kind === 'video' || s.kind === 'url') && playing;
  // play modes
  const loop = s.loop || 'off';
  for (const [id, v] of [['loopAllBtn', 'all'], ['loopOneBtn', 'one']]) { $('#' + id).classList.toggle('on', loop === v); $('#' + id).setAttribute('aria-pressed', String(loop === v)); }
  for (const [id, k] of [['shuffleBtn', 'shuffle'], ['stopAfterBtn', 'stopAfter'], ['removePlayedBtn', 'removePlayed'], ['clearAtEndBtn', 'clearAtEnd']]) {
    $('#' + id).classList.toggle('on', !!s[k]); $('#' + id).setAttribute('aria-pressed', String(!!s[k]));
  }
  if (document.activeElement !== $('#picSecs') && s.picSecs) $('#picSecs').value = s.picSecs;
  updateTime();
  renderVolume();
}
// the position moves between the Pi's updates (about one a second)
function updateTime() {
  const s = ST.q || {};
  const seekEl = $('#seek');
  const on = qPlaying(), video = on && s.kind === 'video' && s.dur > 0;
  let pos = +s.pos || 0;
  if (on && !s.paused && !s.black && s.kind !== 'picture') pos += Math.max(0, (performance.now() - stAt) / 1000) * (s.speed || 1);
  if (video) pos = Math.min(pos, s.dur);
  if (seeking) pos = seekEl.value / 1000 * (s.dur || 0);
  $('#curTime').textContent = on ? fmtTime(pos) : '0:00';
  const tm = S.timeMode || 'left';
  if (video && tm === 'left') $('#durTime').textContent = '−' + fmtTime(Math.max(0, s.dur - pos));
  else if (video && tm === 'both') { $('#curTime').textContent = `${fmtTime(pos)} / ${fmtTime(s.dur)}`; $('#durTime').textContent = '−' + fmtTime(Math.max(0, s.dur - pos)); }
  else $('#durTime').textContent = video ? fmtTime(s.dur) : on && s.kind === 'url' && s.dur > 0 ? fmtTime(s.dur) : on && s.kind === 'picture' ? `${s.picSecs || 10} s` : '0:00';
  if (!seeking) { const p = video ? clamp(pos / s.dur * 1000, 0, 1000) : 0; seekEl.value = p; seekEl.style.setProperty('--p', p / 10 + '%'); }
  seekEl.setAttribute('aria-valuetext', `${$('#curTime').textContent} of ${$('#durTime').textContent}`);
}
let seeking = false;
$('#seek').addEventListener('input', (e) => { seeking = true; e.target.style.setProperty('--p', e.target.value / 10 + '%'); updateTime(); });
$('#seek').addEventListener('change', (e) => {
  const s = ST.q || {}, to = e.target.value / 1000 * (s.dur || 0);
  seeking = false;
  if (!(s.dur > 0)) return;
  ST.q.pos = to; stAt = performance.now();
  q('seek', { s: to }, true);
});
$('#seek').addEventListener('keydown', (e) => {      // ← → jump 10 seconds (not the range's own tiny step)
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); jump(e.key === 'ArrowRight' ? 10 : -10); }
});
function jump(d) { if (qPlaying() && ST.q.kind === 'video') cmd('jump', d); }

// transport
const queueOffTv = () => !!ST.tv && (!ST.tv.on || ST.q.active === false);
const needQueue = () => { if (!Q.length) { toast('The queue is empty — add videos or pictures first'); return true; } return false; };
$('#playBtn').onclick = async () => {
  if (!qPlaying() && needQueue()) return;
  if (queueOffTv()) {                                           // the TV is in another mode (or off): ask, then play from the queue
    const was = !!ST.q.playing;
    if (!(await ensureMode('queue'))) return;
    if (was) return;                                            // it carries on by itself
  }
  cmd('playpause');
};
$('#prevBtn').onclick = async () => { if (needQueue()) return; if (queueOffTv() && !(await ensureMode('queue'))) return; cmd('prev'); };
$('#nextBtn').onclick = async () => { if (needQueue()) return; if (queueOffTv() && !(await ensureMode('queue'))) return; cmd('next'); };
$('#stopBtn').onclick = () => cmd('stop');
$('#blackBtn').onclick = () => { if (!qPlaying()) { toast('Nothing is playing'); return; } cmd('black'); };
$('#speedSel').addEventListener('change', (e) => q('speed', { x: +e.target.value }, true));
$('#loopAllBtn').onclick = () => q('option', { k: 'loop', v: ST.q.loop === 'all' ? 'off' : 'all' }, true);
$('#loopOneBtn').onclick = () => q('option', { k: 'loop', v: ST.q.loop === 'one' ? 'off' : 'one' }, true);
for (const [id, k] of [['shuffleBtn', 'shuffle'], ['stopAfterBtn', 'stopAfter'], ['removePlayedBtn', 'removePlayed'], ['clearAtEndBtn', 'clearAtEnd']]) {
  $('#' + id).onclick = () => q('option', { k, v: !ST.q[k] }, true);
}
$('#picSecs').addEventListener('change', async (e) => {
  const n = Math.round(+e.target.value);
  const r = await q('option', { k: 'picSecs', v: n });
  if (!r.ok) e.target.value = ST.q.picSecs || 10;
});
$('#picSecs').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

// volume and mute: the TV's (HDMI) sound
// (the live state has it: a volume set on another page, the phone or Companion shows here at once)
function tvVolume() { return ST.tv && Number.isFinite(ST.tv.volume) ? ST.tv.volume : TV && Number.isFinite(+TV.volume) ? +TV.volume : 100; }
function tvMuted() { return ST.tv && ST.tv.mute !== undefined ? !!ST.tv.mute : !!(TV && TV.mute); }
function renderVolume() {
  const vol = $('#volume');
  // held only while it is dragged (a slider that was clicked keeps the focus: it never followed the volume again)
  const v = volDrag ? +vol.value : tvVolume(), mute = tvMuted();
  if (!volDrag) { vol.value = v; vol.style.setProperty('--p', v + '%'); }
  $('#volN').textContent = mute ? 'Muted' : v + '%';
  const mb = $('#muteBtn'); setIcon(mb, mute || v === 0 ? 'mute' : v < 50 ? 'volLow' : 'vol');
  mb.classList.toggle('on', mute); mb.setAttribute('aria-pressed', String(mute));
  mb.title = mute ? 'Sound is off — click to switch it on (M)' : 'Mute (M)';
  const off = !!(TV && TV.sound === 'off');
  vol.disabled = off; $('#volume').title = off ? 'The TV sound is set to “No sound” (Settings › TV screen)' : 'TV volume';
  if (off) volDrag = false;
}
let volDrag = false, volSent = 0;
const sendVolume = throttle((v) => q('volume', { v }, true), 120);
$('#volume').addEventListener('input', (e) => {
  volDrag = true; volSent++; const v = +e.target.value;
  e.target.style.setProperty('--p', v + '%'); $('#volN').textContent = v + '%';
  if (TV) TV.volume = v;
  sendVolume(v);
});
// let go: held until the Pi has taken it (a state sent a moment earlier still has the volume of a step before)
$('#volume').addEventListener('change', async (e) => {
  const v = +e.target.value, n = ++volSent;
  const r = await q('volume', { v }, true);
  if (n !== volSent) return;                                    // (moved again meanwhile)
  volDrag = false;
  if (r.ok !== false && ST.tv && ST.tv.volume !== undefined) ST.tv.volume = v;
  renderVolume();
});
function toggleMute() {
  const on = !tvMuted();
  if (TV) TV.mute = on;
  if (ST.tv) ST.tv.mute = on;
  renderVolume();
  q('volume', { mute: on }, true);
}
$('#muteBtn').onclick = toggleMute;

// ================= UP NEXT (the queue) =================
let qSelMode = false;
const qSel = new Set();
let qSig = '';
const loadQueue = loader(async () => {
  const r = await q('queue', {}, true);
  if (!r.ok) return;
  seen.qv = r.qv;
  Q = Array.isArray(r.items) ? r.items : []; QIDX = r.index;
  for (const id of [...qSel]) if (!Q.some(e => e.id === id)) qSel.delete(id);
  renderQueue();
  renderPlayer();
});
const itemLen = (e) => (e.kind === 'picture' ? (ST.q.picSecs || 10) : e.dur || 0);
function itemSub(e) {
  const isCur = ST.q.curId === e.id && qPlaying();
  const parts = [];
  if (isCur) parts.push(`<b class="now-mark">${ST.q.black ? 'Black' : ST.q.paused ? 'Paused' : 'Playing'}</b>`);
  if (e.sched) parts.push(`${icon('clock')} Scheduled · ${esc(e.sched.name || 'Schedule')} · ${esc(e.sched.time || '')}`);
  parts.push(e.kind === 'picture' ? 'Picture' : e.yt ? (e.wait ? 'YouTube download' : 'YouTube') : e.kind === 'url' ? 'Stream' : esc(e.ext || 'Video'));
  // the playing YouTube video: the picture the TV gets now (YouTube may send less than the quality asked for)
  if (isCur && isYtStream(e) && ST.q.lines > 0 && !ST.q.black) parts.push(`<span class="qlines" title="The picture the TV gets from YouTube now — the quality on the TV is up to ${+ST.q.ytq || 1080}p (right-click to change it)">${+ST.q.lines}p</span>`);
  const len = itemLen(e);
  if (len > 0 && !e.wait) parts.push(e.kind === 'picture' ? `${len} s` : fmtTime(len));
  if (e.kind === 'video' && e.start > 0 && !e.wait) parts.push(`<span class="startchip" data-act="start" role="button" title="Starts from ${fmtTime(e.start)} — click to change">from ${fmtTime(e.start)}</span>`);
  return parts.join(' · ');
}
function queueRow(e, i) {
  const cur = ST.q.curId === e.id, sel = qSel.has(e.id);
  const bar = e.wait ? `<span class="qbar" role="progressbar" aria-valuenow="${+e.pct || 0}" aria-valuemin="0" aria-valuemax="100"><i style="width:${+e.pct || 0}%"></i></span>` : '';
  return `<div class="qrow${cur ? ' cur' : ''}${sel ? ' sel' : ''}${e.wait ? ' wait' : ''}${e.sched ? ' sched' : ''}" data-id="${esc(e.id)}" data-i="${i}">
    ${qSelMode ? `<span class="qchk${sel ? ' on' : ''}" aria-hidden="true">${sel ? icon('check') : ''}</span>` : ''}
    <button class="grip" type="button" title="Drag to move" aria-label="Drag to move">${icon('grip')}</button>
    <button class="qmain" type="button" data-act="play" ${qSelMode ? `aria-pressed="${sel}"` : ''} title="${esc(e.wait ? `Downloading ${+e.pct || 0}%` : qSelMode ? 'Select' : 'Play')}">
      ${thumbBox(itemThumbSrc(e), e.kind, e.wait ? `<span class="tdur">${+e.pct || 0}%</span>` : '')}
      <span class="t"><span class="qname">${esc(e.name)}</span><span class="sub">${itemSub(e)}</span>${bar}</span>
    </button>
    <button class="icon-btn qmore" type="button" data-act="more" title="More" aria-label="More">${icon('more')}</button>
    <button class="icon-btn qx" type="button" data-act="remove" title="Remove from the queue" aria-label="Remove">${icon('x')}</button>
  </div>`;
}
function renderQueue() {
  const el = $('#queueList');
  const sig = JSON.stringify([Q, ST.q.curId, ST.q.playing, ST.q.active, ST.q.paused, ST.q.black, ST.q.picSecs, ST.q.lines, ST.q.ytq, qSelMode, [...qSel]]);
  updateQueueHead();
  if (sig === qSig) return;
  qSig = sig;
  if (qDrag) return;
  const keep = el.scrollTop;
  el.innerHTML = Q.length ? Q.map(queueRow).join('') : `<div class="empty">The queue is empty.<br>Tap a video or a picture in the <b>Library</b> to add it,<br>or press the <b>YouTube</b> button to add links.</div>`;
  el.scrollTop = keep;
  const wasCur = el.dataset.cur !== (ST.q.curId || '');
  el.dataset.cur = ST.q.curId || '';
  if (wasCur) scrollCurrentIntoView();
  const sb = $('#qSelBar');
  sb.hidden = !qSelMode;
  $('#qSelN').textContent = qSel.size ? `${qSel.size} selected` : 'Tap to select';
  $$('button[data-sa]', sb).forEach(b => { if (b.dataset.sa !== 'done') b.disabled = !qSel.size; });
  $('#qSelectBtn').classList.toggle('on', qSelMode);
}
function renderQueueState() { renderQueue(); }   // the playing item or the play state changed
function scrollCurrentIntoView() {
  const el = $('#queueList'), row = el.querySelector('.qrow.cur');
  if (!row || el.scrollHeight <= el.clientHeight + 2) return;      // (a short list: the page scrolls, not the list)
  el.scrollTop = Math.max(0, row.offsetTop - el.offsetTop - (el.clientHeight - row.offsetHeight) / 2);
}
function updateQueueHead() {
  const n = Q.length, total = Q.reduce((t, e) => t + itemLen(e), 0);
  const waiting = Q.filter(e => e.wait).length;
  $('#queueTitle').textContent = 'Queue';
  $('#queueCount').textContent = n ? `· ${items(n)}${total ? ' · ' + (total >= 3600 ? fmtTime(total) : Math.max(1, Math.round(total / 60)) + ' min') : ''}` : '';
  $('#clearBtn').disabled = !n;
  $('#qSelectBtn').disabled = !n;
  const yb = $('#ytBtn'); if (waiting) yb.dataset.busy = String(waiting); else delete yb.dataset.busy;
  $('#ytBtn').title = modKeys('Add from YouTube (Ctrl+Y) — or just paste or drop a link anywhere');
}
const qById = (id) => Q.find(e => e.id === id);
const qIds = () => Q.filter(e => qSel.has(e.id)).map(e => e.id);

async function playItem(id) {
  const e = qById(id); if (!e) return;
  if (e.wait) { toast(`“${e.name}” is still downloading (${+e.pct || 0}%)`, true); return; }
  if (ST.q.curId === id && qPlaying()) { cmd('playpause'); return; }
  if (queueOffTv() && !(await ensureMode('queue'))) return;
  await q('play', { id }, true).then(r => { if (r.ok === false && r.error) toast(r.error, true); });
}
function toggleSel(id) { if (qSel.has(id)) qSel.delete(id); else qSel.add(id); qSig = ''; renderQueue(); }
async function startFrom(e) {
  const v = await askBox({ title: 'Start from', message: `“${e.name}” starts from this point when its turn comes. Type minutes and seconds, like 1:24 (0 = from the beginning).`,
    value: e.start > 0 ? fmtTime(e.start) : '', placeholder: '0:00', ok: 'Save' });
  if (v === null) return;
  const s = v.trim() === '' ? 0 : parseTime(v);
  if (!isFinite(s)) { toast('Type a time like 1:24', true); return; }
  q('setStart', { id: e.id, s }, { okMsg: s > 0 ? `“${e.name}” will start from ${fmtTime(s)}` : 'It starts from the beginning' });
}
function queueRowMenu(btn, e) {   // (not rowMenu: that name is the library's, library.js, which loads later)
  const i = Q.indexOf(e), ci = Q.findIndex(x => x.id === ST.q.curId);
  const isCur = ST.q.curId === e.id && qPlaying();
  showMenu(btn, [
    !e.wait && { label: isCur ? 'Pause / play' : 'Play now', icon: 'play', action: () => playItem(e.id) },
    ci >= 0 && e.id !== ST.q.curId && i !== ci + 1 && { label: 'Play next', icon: 'playNext', action: () => q('move', { ids: [e.id], to: ci + 1 }, true) },
    e.kind === 'video' && !e.wait && { label: e.start > 0 ? `Start point: ${fmtTime(e.start)}…` : 'Start from…', icon: 'clock', action: () => startFrom(e) },
    isCur && e.kind === 'video' && ST.q.pos > 1 && { label: `Start from here (${fmtTime(ST.q.pos)})`, icon: 'rewind', action: () => q('setStart', { id: e.id, s: Math.floor(ST.q.pos) }, { okMsg: `It will start from ${fmtTime(Math.floor(ST.q.pos))}` }) },
    e.kind === 'video' && e.start > 0 && { label: 'Start from the beginning', icon: 'refresh', action: () => q('setStart', { id: e.id, s: 0 }, true) },
    i > 0 && { label: 'Move to the top', icon: 'top', action: () => q('move', { ids: [e.id], to: 0 }, true) },
    i < Q.length - 1 && { label: 'Move to the bottom', icon: 'bottom', action: () => q('move', { ids: [e.id], to: Q.length }, true) },
    e.yt && { label: 'Open on YouTube', icon: 'yt', action: () => window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(e.yt)}`, '_blank', 'noopener') },
    // the YouTube quality on the TV: one for all YouTube videos (Settings › YouTube); the playing one opens again in it
    ...(isYtStream(e) ? ['-', ...YT_STREAM_Q.map(([v, t]) => ({ label: `YouTube quality: ${t}`, icon: +ST.q.ytq === v ? 'check' : 'dot', action: () => setStreamQuality(v) }))] : []),
    '-',
    { label: 'Remove from the queue', icon: 'x', danger: true, action: () => q('remove', { ids: [e.id] }, true) },
  ], e.name);
}
$('#queueList').addEventListener('click', (ev) => {
  const row = ev.target.closest('.qrow'); if (!row) return;
  const id = row.dataset.id, e = qById(id); if (!e) return;
  const act = ev.target.closest('[data-act]')?.dataset.act;
  if (ev.target.closest('.grip')) return;
  if (act === 'more') { queueRowMenu(ev.target.closest('button'), e); return; }
  if (act === 'remove') { q('remove', { ids: [id] }, true); return; }
  if (act === 'start') { ev.stopPropagation(); startFrom(e); return; }
  if (qSelMode) { toggleSel(id); return; }
  playItem(id);
});
// right-click a row: its menu, as ⋯ (a YouTube video's has the quality on the TV)
$('#queueList').addEventListener('contextmenu', (ev) => {
  const row = ev.target.closest('.qrow'); if (!row) return;
  const e = qById(row.dataset.id); if (!e) return;
  ev.preventDefault();
  queueRowMenu(row.querySelector('.qmore') || row, e);
});
$('#queueList').addEventListener('keydown', (ev) => {
  const row = ev.target.closest('.qrow'); if (!row || ev.target.closest('.grip')) return;
  if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); q('remove', { ids: qSelMode && qSel.size ? qIds() : [row.dataset.id] }, true); }
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    const rows = $$('.qrow .qmain', $('#queueList')), i = rows.indexOf(ev.target.closest('.qmain'));
    if (i >= 0) { ev.preventDefault(); rows[clamp(i + (ev.key === 'ArrowDown' ? 1 : -1), 0, rows.length - 1)].focus(); }
  }
});
$('#clearBtn').onclick = async () => {
  if (!Q.length) return;
  if (!(await confirmBox({ message: `Clear the queue (${items(Q.length)})?`, ok: 'Clear', danger: true, detail: 'The files stay in the library. What is playing on the TV stops.' }))) return;
  qSel.clear(); q('clear', {}, true);
};
$('#qSelectBtn').onclick = () => { qSelMode = !qSelMode; if (!qSelMode) qSel.clear(); qSig = ''; renderQueue(); };
$('#qSelBar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sa]'); if (!b) return;
  const a = b.dataset.sa, ids = qIds();
  if (a === 'done') { qSelMode = false; qSel.clear(); qSig = ''; renderQueue(); return; }
  if (a === 'all') { Q.forEach(x => qSel.add(x.id)); qSig = ''; renderQueue(); return; }
  if (!ids.length) return;
  if (a === 'remove') { q('remove', { ids }, true); qSel.clear(); }
  if (a === 'top') q('move', { ids, to: 0 }, true);
  if (a === 'bottom') q('move', { ids, to: Q.length }, true);
  if (a === 'next') {
    const ci = Q.findIndex(x => x.id === ST.q.curId);
    q('move', { ids: ids.filter(id => id !== ST.q.curId), to: ci >= 0 ? ci + 1 : 0 }, true);
  }
});

// ---- drag to move: hold the grip (mouse or finger) and move over another row ----
let qDrag = null;
function dragTarget(y) {
  const rows = $$('.qrow', $('#queueList')).filter(r => !qDrag.ids.includes(r.dataset.id));
  for (const r of rows) {
    const b = r.getBoundingClientRect();
    if (y < b.top + b.height / 2) return { row: r, after: false };
  }
  return rows.length ? { row: rows[rows.length - 1], after: true } : null;
}
function dragMark() {
  $$('.qrow.drop-before, .qrow.drop-after', $('#queueList')).forEach(r => r.classList.remove('drop-before', 'drop-after'));
  const t = qDrag && qDrag.t; if (t) t.row.classList.add(t.after ? 'drop-after' : 'drop-before');
}
$('#queueList').addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.grip'); if (!g || (e.button !== undefined && e.button !== 0)) return;
  const row = g.closest('.qrow'), id = row.dataset.id;
  e.preventDefault();
  const ids = qSelMode && qSel.has(id) ? qIds() : [id];
  qDrag = { id, ids, g, t: null, y: e.clientY, timer: 0 };
  try { g.setPointerCapture(e.pointerId); } catch {}
  ids.forEach(i => $('#queueList').querySelector(`.qrow[data-id="${CSS.escape(i)}"]`)?.classList.add('dragging'));
  document.body.classList.add('dragging-rows');
  // near the top or bottom of the window: scroll
  qDrag.timer = setInterval(() => {
    if (!qDrag) return;
    const list = $('#queueList'), lr = list.getBoundingClientRect(), y = qDrag.y;
    if (list.scrollHeight > list.clientHeight + 2) { if (y < lr.top + 36) list.scrollTop -= 14; else if (y > lr.bottom - 36) list.scrollTop += 14; }
    else if (y < 70) window.scrollBy(0, -14); else if (y > innerHeight - 70) window.scrollBy(0, 14);
    qDrag.t = dragTarget(y); dragMark();
  }, 40);
});
$('#queueList').addEventListener('pointermove', (e) => { if (!qDrag) return; qDrag.y = e.clientY; qDrag.t = dragTarget(e.clientY); dragMark(); });
function endDrag(commit) {
  if (!qDrag) return;
  const d = qDrag; qDrag = null;
  clearInterval(d.timer);
  document.body.classList.remove('dragging-rows');
  $$('.qrow.dragging, .qrow.drop-before, .qrow.drop-after', $('#queueList')).forEach(r => r.classList.remove('dragging', 'drop-before', 'drop-after'));
  if (commit && d.t) {
    const to = Q.findIndex(x => x.id === d.t.row.dataset.id) + (d.t.after ? 1 : 0);
    q('move', { ids: d.ids, to }, true);
  }
  qSig = ''; renderQueue();
}
$('#queueList').addEventListener('pointerup', () => endDrag(true));
$('#queueList').addEventListener('pointercancel', () => endDrag(false));
$('#queueList').addEventListener('lostpointercapture', () => endDrag(false));
