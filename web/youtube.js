/* YouTube: the window for links (stream or download), and Settings › YouTube. */
'use strict';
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
    }
    if (it && !seenL.has(it.kind + it.id)) { seenL.add(it.kind + it.id); out.push(it); }
  }
  return out;
}

// ================= THE YOUTUBE WINDOW (like the desktop BK Video Player's) =================
// Paste or drop links anywhere on the page: they build up a list (picture, title, length; a playlist is one row).
// Each row is Stream (the TV's player plays the link — needs internet the whole time) or Download (saved as MP4 on
// the Pi, then it plays like any file). "Add N videos to the queue" puts them at the end or after the playing one.
const YT_LS = 'bkvp-yt-list';
const YT_QUALITIES = [['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p (Full HD)'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['best', 'The best available']];
// the YouTube quality on the TV (streams): the queue's YouTube videos and the TV's YouTube link — one setting (tvSet ytQuality)
const YT_STREAM_Q = [[1080, 'up to 1080p (Full HD)'], [720, 'up to 720p'], [480, 'up to 480p']];
const isYtStream = (e) => !!e && e.kind === 'url' && (!!e.yt || /youtu/i.test(e.path || ''));
function setStreamQuality(v) { return q('tvSet', { ytQuality: +v }); }
// (it may change elsewhere: the queue row's menu, the YouTube link's tab, another page)
function ytStreamSync() {
  const s = $('#ytStreamSet');
  if (s && ST.q && ST.q.ytq && document.activeElement !== s) setSelect(s, ST.q.ytq);
}
let YTT = null;                  // the tool: { installed, version, folder, quality }
const ytRows = [];               // { k, link, kind, id, state: loading | ok | error, items, playlist, live, error, mode }
let ytKey = 0;
(function restoreYt() {      // "Cancel" keeps the list for next time
  try {
    const l = JSON.parse(localStorage.getItem(YT_LS) || '[]');
    for (const r of Array.isArray(l) ? l : []) {
      if (!r || !r.link || !Array.isArray(r.items) || !r.items.length) continue;
      ytRows.push({ k: ++ytKey, link: String(r.link), kind: r.kind === 'list' ? 'list' : 'video', id: String(r.id || ''), state: 'ok', items: r.items.slice(0, 500), playlist: String(r.playlist || ''), live: !!r.live, mode: (r.mode === 'download' || r.mode === 'save') && !r.live ? r.mode : 'stream' });
    }
  } catch {}
})();
function persistYt() {
  try { localStorage.setItem(YT_LS, JSON.stringify(ytRows.filter(r => r.state === 'ok').map(r => ({ link: r.link, kind: r.kind, id: r.id, items: r.items.map(v => ({ id: v.id, title: v.title, duration: v.duration, channel: v.channel, live: v.live })), playlist: r.playlist, live: r.live, mode: r.mode })))); } catch {}
}
const loadYtTool = loader(async () => {
  const r = await q('ytTool', {}, true);
  if (!r.ok) return;
  YTT = r;
  setSelect($('#ytQuality2'), r.quality); setSelect($('#ytQualitySet'), r.quality); setSelect($('#ytStreamSet'), r.stream);
  $('#ytWhere').textContent = r.folder ? `Downloads are saved on the Pi in: ${r.folder}` : '';
  $('#ytFolderPath').textContent = r.folder || '';
  $('#ytToolInfo').textContent = r.installed ? (r.version ? 'version ' + r.version : 'ready') : 'is fetched the first time you add a YouTube link';
  showYtAuto(r);
});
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

function openYT(prefill) {
  if (prefill) ytAddLinks(prefill);
  setSelect($('#ytWhereSel'), S.ytWhere);
  loadYtTool();
  renderYtList();
  if ($('#ytModal').hidden) openModal('#ytModal');
  setTimeout(() => $('#ytInput').focus(), 80);
}
const closeYT = () => closeModal($('#ytModal'));

// a few links are read at a time (a long playlist takes a while)
const ytPool = []; let ytBusy = 0;
function ytRun(fn) { return new Promise((res) => { ytPool.push({ fn, res }); ytPump(); }); }
function ytPump() {
  while (ytBusy < 3 && ytPool.length) { const j = ytPool.shift(); ytBusy++; j.fn().then(j.res, j.res).finally(() => { ytBusy--; ytPump(); }); }
}
function ytResolveRow(row) {
  row.state = 'loading'; row.error = '';
  row.p = ytRun(() => q('ytResolve', { text: row.link }, true)).then((r) => {
    const items = r && r.ok ? (r.items || []).filter(v => v && v.id && !v.unavailable) : [];
    const playable = items.filter(v => !v.upcoming);
    if (!r || !r.ok) { row.state = 'error'; row.error = (r && r.error) || 'Could not read this link'; }
    else if (!items.length) { row.state = 'error'; row.error = 'This video is not available'; }
    else if (!playable.length) { row.state = 'error'; row.error = 'This live stream has not started yet'; }
    else {
      row.state = 'ok'; row.items = playable;
      row.playlist = row.kind === 'list' ? (r.playlist || 'YouTube playlist') : '';
      row.live = !row.playlist && playable.every(v => v.live);
      if (row.live) row.mode = 'stream';
    }
  }).catch(() => { row.state = 'error'; row.error = 'Could not read this link'; }).finally(() => { persistYt(); renderYtList(); });
}
function ytAddLinks(text) {
  const links = parseYouTube(text);
  let added = 0;
  for (const l of links) {
    if (ytRows.some(r => r.kind === l.kind && r.id === l.id)) continue;
    const link = l.kind === 'video' ? 'https://www.youtube.com/watch?v=' + l.id : 'https://www.youtube.com/playlist?list=' + l.id;
    const row = { k: ++ytKey, link, kind: l.kind, id: l.id, state: 'loading', items: [], mode: S.ytMode === 'download' || S.ytMode === 'save' ? S.ytMode : 'stream' };
    ytRows.push(row); added++;
    ytResolveRow(row);
  }
  if (links.length && !added) toast('Already in the list');
  else if (!links.length && String(text || '').trim()) toast('That doesn’t look like a YouTube link — a video, a Short, a live stream or a playlist', true);
  renderYtList();
  return added;
}
const ytVideosIn = (r) => (r.state === 'ok' ? r.items.length : r.state === 'loading' ? 1 : 0);
function renderYtList() {
  const el = $('#ytList');
  if (!ytRows.length) {
    el.innerHTML = `<div class="empty">Paste one or more YouTube links above and press <b>Add</b> — or paste or drop a link anywhere on the page.<br>Keep pasting to add more: videos, Shorts, live streams and whole playlists.</div>`;
  } else {
    el.innerHTML = ytRows.map((r) => {
      const first = r.items[0];
      const thumbId = r.kind === 'video' ? r.id : first && first.id;
      const title = r.state === 'ok' ? (r.playlist || (first && first.title) || r.link) : r.link.replace(/^https?:\/\/(www\.)?/, '');
      const sub = r.state === 'loading' ? 'Reading the link…' : r.state === 'error' ? r.error
        : r.playlist ? `Playlist · ${videosWord(r.items.length)}`
        : r.live ? `● LIVE · ${(first && first.channel) || 'YouTube'} · can only stream`
        : [(first && first.channel) || 'YouTube', first && first.duration ? fmtTime(first.duration) : ''].filter(Boolean).join(' · ');
      const modes = (r.live ? [['stream', 'Stream']] : [['stream', 'Stream'], ['download', 'Download'], ['save', 'Save only']])
        .map(([m, l]) => `<button type="button" data-m="${m}" class="${r.mode === m ? 'on' : ''}" aria-pressed="${r.mode === m}">${l}</button>`).join('');
      return `<div class="yt-row ${r.state}" data-k="${r.k}" title="${esc(r.link)}">
        <span class="thumb">${thumbId ? `<img src="https://i.ytimg.com/vi/${esc(thumbId)}/mqdefault.jpg" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}${r.playlist ? `<span class="tdur">☰ ${r.items.length}</span>` : ''}</span>
        <div class="t"><div>${esc(title)}</div><div class="sub">${esc(sub)}</div></div>
        ${r.state === 'ok' ? `<span class="seg yt-seg" role="group" aria-label="Stream or download">${modes}</span>` : r.state === 'error' ? '<button type="button" class="link-btn" data-act="retry">Try again</button>' : ''}
        <button type="button" class="icon-btn" data-act="rm" title="Remove from the list" aria-label="Remove from the list">${icon('x')}</button>
      </div>`;
    }).join('');
  }
  const ok = ytRows.filter(r => r.state === 'ok');
  const vids = ytRows.reduce((n, r) => n + ytVideosIn(r), 0);
  const loading = ytRows.some(r => r.state === 'loading');
  const nDl = ok.filter(r => r.mode === 'download').length, nSv = ok.filter(r => r.mode === 'save').length, nSt = ok.length - nDl - nSv;
  $('#ytCount').textContent = !ytRows.length ? 'No videos yet'
    : `${ytRows.length} link${ytRows.length === 1 ? '' : 's'} · ${videosWord(vids)}${loading ? ' (reading…)' : ''}` + (ok.length ? ` · ${nSt} stream, ${nDl} download` + (nSv ? `, ${nSv} save only` : '') : '');
  $$('#ytSetAll button').forEach(b => { const on = ok.length > 0 && ok.every(r => r.mode === b.dataset.m || (r.live && b.dataset.m === 'stream')); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const go = $('#ytGoBtn');
  const n = ok.reduce((c, r) => c + r.items.length, 0);
  go.disabled = !ok.length;
  const nQ = ok.filter(r => r.mode !== 'save').reduce((c, r) => c + r.items.length, 0), onlySave = ok.length > 0 && !nQ;
  const goTxt = onlySave ? `Save ${videosWord(n)} on the Pi` : nQ === n ? `Add ${videosWord(n)} to the queue` : `Add ${videosWord(nQ)}, save ${videosWord(n - nQ)}`;
  go.textContent = !ok.length ? 'Add to the queue' : loading ? `${goTxt} (still reading…)` : goTxt;
  $('#ytCancelBtn').textContent = ytRows.length ? 'Cancel' : 'Close';
}
async function ytAddAll() {
  if (!ytRows.some(r => r.state !== 'error')) { toast('Add a YouTube link first'); return; }
  const go = $('#ytGoBtn');
  if (ytRows.some(r => r.state === 'loading')) { go.textContent = 'Reading the links…'; go.disabled = true; await Promise.all(ytRows.map(r => r.p).filter(Boolean)); }
  const rows = ytRows.filter(r => r.state === 'ok');
  if (!rows.length) { renderYtList(); toast('None of those links could be read', true); return; }
  const where = $('#ytWhereSel').value === 'next' ? 'next' : 'end';
  const quality = $('#ytQuality2').value;
  const list = [];
  for (const r of rows) for (const v of r.items) {
    const dl = (r.mode === 'download' || r.mode === 'save') && !v.live;
    list.push({ id: v.id, title: v.title || 'YouTube video', duration: +v.duration || 0, mode: dl ? r.mode : 'stream', ...(dl ? { quality } : {}) });
  }
  go.disabled = true;
  const r = await q('ytAdd', { rows: list, where });
  if (!r.ok) { renderYtList(); return; }
  ytRows.length = 0; persistYt(); renderYtList(); closeYT();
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
$('#ytList').addEventListener('click', (e) => {
  const rowEl = e.target.closest('.yt-row'); if (!rowEl) return;
  const i = ytRows.findIndex(r => r.k === +rowEl.dataset.k); if (i < 0) return;
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'rm') { ytRows.splice(i, 1); persistYt(); renderYtList(); return; }
  if (b.dataset.act === 'retry') { ytResolveRow(ytRows[i]); renderYtList(); return; }
  if (b.dataset.m) { ytRows[i].mode = b.dataset.m; persistYt(); renderYtList(); }
});
$('#ytSetAll').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-m]'); if (!b) return;
  S.ytMode = b.dataset.m; save();
  ytRows.forEach(r => { r.mode = r.live ? 'stream' : S.ytMode; });     // a live stream can only be streamed
  persistYt(); renderYtList();
});
$('#ytClearList').onclick = () => { ytRows.length = 0; persistYt(); renderYtList(); };
$('#ytGoBtn').onclick = ytAddAll;
$('#ytWhereSel').addEventListener('change', (e) => { S.ytWhere = e.target.value; save(); });
$('#ytQuality2').addEventListener('change', (e) => { $('#ytQualitySet').value = e.target.value; q('ytQuality', { quality: e.target.value }, true); });
$('#ytModal').addEventListener('keydown', (e) => { if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); ytAddAll(); } });

// ================= SETTINGS › YOUTUBE: the tool, the folder, the quality, the downloads =================
let YTJOBS = [];     // { id, title, mode, state: waiting | saving | done | error | moving, pct, file, error }
let ytToolState = null;
async function loadYtJobs() {
  const r = await q('ytJobs', {}, true);
  if (!r.ok) return;
  YTJOBS = (r.items || []).map(j => ({ ...j }));
  ytToolState = r.tool || null;
  renderYtJobs();
}
function onYtEvent(ev) {
  if (!ev) return;
  if (ev.id === 'tool' || ev.kind === 'tool') { ytToolState = ev.state === 'done' || ev.done ? null : { pct: ev.pct || 0 }; renderYtJobs(); return; }
  if (!ev.id) return;
  let j = YTJOBS.find(x => x.id === ev.id && x.state !== 'done' && x.state !== 'error') || YTJOBS.find(x => x.id === ev.id);
  if (!j) { j = { id: ev.id }; YTJOBS.push(j); }
  Object.assign(j, ev);
  renderYtJobs();
}
function renderYtJobs() {
  const box = $('#ytJobsBox');
  const show = YTJOBS.length || ytToolState;
  box.hidden = !show;
  if (!show) return;
  const n = (st) => YTJOBS.filter(j => j.state === st).length;
  const active = n('waiting') + n('saving') + n('moving');
  $('#ytJobsTitle').textContent = 'Downloads · ' + ([active && `${active} in progress`, n('done') && `${n('done')} saved`, n('error') && `${n('error')} failed`].filter(Boolean).join(', ') || 'none');
  const rows = [];
  if (ytToolState) rows.push(`<div class="yt-job tool"><span class="ic">◌</span><div class="t"><div>Getting the YouTube tool (first time only)</div><div class="sub">${ytToolState.pct || 0}%</div></div><div class="bar"><i style="width:${ytToolState.pct || 0}%"></i></div></div>`);
  for (const j of YTJOBS.slice().reverse()) {
    const ic = { waiting: '…', saving: '◌', moving: '◌', done: '✓', error: '✕' }[j.state] || '…';
    const sub = j.state === 'waiting' ? 'Waiting…'
      : j.state === 'saving' ? `Downloading… ${j.pct || 0}%`
      : j.state === 'moving' ? 'Waiting to move to the NAS…'
      : j.state === 'done' ? `Saved — ${j.file ? String(j.file).split(/[\\/]/).pop() : ''}`
      : `Not saved: ${j.error || 'failed'}`;
    const cls = j.state === 'moving' ? 'saving' : j.state;
    rows.push(`<div class="yt-job ${esc(cls)}" title="${esc(j.file || '')}"><span class="ic">${ic}</span><div class="t"><div>${esc(j.title || 'YouTube video')}</div><div class="sub">${esc(sub)}</div></div><div class="bar"><i style="width:${+j.pct || 0}%"></i></div></div>`);
  }
  $('#ytJobs').innerHTML = rows.join('');
}
$('#ytClearDone').onclick = async () => {
  YTJOBS = YTJOBS.filter(j => j.state !== 'done' && j.state !== 'error'); renderYtJobs();
  await q('ytClearDone', {}, true);
};
$('#ytFolderChoose').onclick = async () => {
  const path = await pickFolder({ title: 'YouTube download folder', ok: 'Save downloads here', start: (YTT && YTT.folder) || '',
    note: 'Videos downloaded from YouTube are saved in this folder (on the Pi, a pendrive or a NAS). Add it to the library to see them as tiles.' });
  if (!path) return;
  const r = await q('ytFolder', { path });                 // (not quiet: a folder the Pi refuses is said)
  if (r.ok) loadYtTool();
};
$('#ytQualitySet').addEventListener('change', (e) => { $('#ytQuality2').value = e.target.value; q('ytQuality', { quality: e.target.value }, { okMsg: 'Download quality saved' }); });
$('#ytStreamSet').addEventListener('change', (e) => setStreamQuality(e.target.value));
$('#ytUpdateBtn').onclick = async () => {
  $('#ytToolInfo').textContent = 'updating…';
  const r = await q('ytUpdate', {}, true);
  if (!r.ok) toast(`Couldn’t update the YouTube tool: ${r.error || 'failed'}`, true);
  else toast(r.msg || 'YouTube tool is up to date');
  loadYtTool();
};
// ---- Settings › YouTube › Live channels: one list for both players (also the library's "YouTube live") ----
function renderYtChannels() {
  const el = $('#ytChList'); if (!el) return;
  const list = LIVE || [];
  el.innerHTML = LIVE === null ? '<div class="set-note flush">Reading…</div>' : list.length ? list.map((c, i) => `
    <div class="yt-ch" data-url="${esc(c.url)}">
      <i class="yt-ch-ic">${icon('yt')}</i>
      <div class="t"><div>${esc(c.name)}</div><div class="sub">${esc(c.url)}</div></div>
      <button type="button" class="icon-btn small" data-act="up" title="Move up" aria-label="Move up" ${i ? '' : 'disabled'}>${icon('up')}</button>
      <button type="button" class="icon-btn small" data-act="rename" title="Rename" aria-label="Rename">${icon('edit')}</button>
      <button type="button" class="icon-btn small" data-act="rm" title="Remove" aria-label="Remove">${icon('x')}</button>
    </div>`).join('') : '<div class="set-note flush">No live channels yet — paste a channel’s live page below.</div>';
}
$('#ytChForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#ytChUrl').value.trim(), name = $('#ytChName').value.trim();
  if (!url) { toast('Paste the channel’s live page (youtube.com/@name/live)', true); return; }
  const b = $('#ytChAdd'); b.disabled = true;
  const r = await q('ytChannelSave', { url, name });       // (not quiet: "already in the list", "not a live page" are said)
  b.disabled = false;
  if (r.ok) { $('#ytChUrl').value = ''; $('#ytChName').value = ''; loadLive(); }
});
$('#ytChList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'), row = e.target.closest('.yt-ch'); if (!b || !row) return;
  const url = row.dataset.url, c = (LIVE || []).find(x => x.url === url); if (!c) return;
  let r = null;
  if (b.dataset.act === 'up') r = await q('ytChannelMove', { url, to: 'up' });
  if (b.dataset.act === 'rm' && await confirmBox({ message: `Remove the live channel “${c.name}”?`, detail: 'It goes from both players.', ok: 'Remove', danger: true })) r = await q('ytChannelDelete', { url });
  if (b.dataset.act === 'rename') {
    const name = prompt('Name of this live channel', c.name); if (name === null || !name.trim() || name.trim() === c.name) return;
    r = await q('ytChannelSave', { url, name: name.trim(), old: url });
  }
  if (r && r.ok) loadLive();
});
// ---- Settings › YouTube › Audio player — saves (MP3): the audio player's settings, also while it is off ----
let YTA = null;
const loadYtAudio = loader(async () => {
  const r = await q('ytAudio', {}, true);
  if (!r.ok) return;
  YTA = r;
  $('#ytAudioFolderPath').textContent = r.folder || '';
  setSelect($('#ytAudioQualitySet'), r.quality);
  $('#ytAudioOff').hidden = r.running; $('#ytAudioMore').hidden = !r.running;
});
$('#ytAudioFolderChoose').onclick = async () => {
  const path = await pickFolder({ title: 'YouTube save folder (audio player)', ok: 'Save YouTube sound here', start: (YTA && YTA.folder) || '',
    note: 'The audio player saves the sound of YouTube links (MP3) in this folder — on the Pi, a pendrive or a NAS.' });
  if (!path) return;
  const r = await q('ytAudioFolder', { path });            // (not quiet: a folder the Pi refuses is said)
  if (r.ok) loadYtAudio();
};
$('#ytAudioQualitySet').addEventListener('change', (e) => q('ytAudioQuality', { quality: e.target.value }, { okMsg: 'Sound quality saved' }));
function openYtSettings() { loadYtTool(); loadYtJobs(); loadLive(); loadYtAudio(); renderYtChannels(); }
