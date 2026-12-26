/* Library — the same as the audio player: "Library Folders" (Favourites, Recently played, Most played, YouTube videos,
   YouTube live, then the library folders as a tree) and the list below it (what the chosen one holds, or a search);
   adding to the queue (double-click, Enter, +, the menu, or drag rows onto the queue), and uploading files from this computer. */
'use strict';
let LBF = [];            // the library folders: [{ root, name, count, enabled, missing, scanning }]
let lbReady = false;     // the Pi has said which folders there are (until then the lists say Reading…)
// what the list shows: view { kind: 'coll', name } | { kind: 'folder', root, key, name } | { kind: 'live' } — or a search on top of it
const LB = { view: null, search: '', songs: [], total: 0, loading: false };
let lbSelMode = false;        // (kept for the keyboard / Esc: true while something is selected)
const lbSel = new Set();      // chosen files (paths)
let lbAnchor = -1;            // the last row clicked (Shift-click selects from it to the one clicked now)
let lbShown = 300;            // rows drawn (more with "Show more")
const PAGE_ROWS = 300;
const inLibrary = (p) => LBF.some(f => f.root === p);
const HOW = { end: 'end', next: 'next', now: 'now' };
const COLLS = [['favs', 'Favourites', 'heart'], ['recent', 'Recently played', 'clock'], ['most', 'Most played', 'chart'], ['yt', 'YouTube videos', 'download'], ['live', 'YouTube live', 'yt']];
const COLL_LABEL = Object.fromEntries(COLLS.map(c => [c[0], c[1]]));
let CC = {};                  // how many each list has { favs, recent, most, yt, live }
const TREE = { open: new Set(), subs: new Map() };   // the folder tree: open "root|key", sub-folders of "root|key"
const tkey = (root, key) => root + '|' + (key || '');
(function restoreView() { const v = S.libView; if (v && typeof v === 'object' && ['coll', 'folder', 'live'].includes(v.kind)) LB.view = v; })();
function setView(v) { LB.view = v; S.libView = v; save(); }

// ---- YouTube live: the live channels — ONE list with the audio player ----
let LIVE = null;              // [{ url (the channel's live page), name }]
const liveView = () => LB.view && LB.view.kind === 'live' && !LB.search;
const loadLive = loader(async () => {
  const r = await q('ytChannels', {}, true);
  if (!r.ok) return;
  LIVE = r.items || []; CC.live = LIVE.length;
  renderFolders(); if (liveView()) renderResults();
  if (typeof renderYtChannels === 'function') renderYtChannels();
  if (typeof TV !== 'undefined' && TV && typeof renderTv === 'function') renderTv();     // (the YouTube tab's live channel buttons)
});
function liveMenu(btn, c) {
  const it = [{ path: c.url, name: c.name }];
  showMenu(btn, [
    { label: 'Play now', icon: 'play', action: () => addPaths(it, HOW.now) },
    { label: 'Play next', icon: 'playNext', action: () => addPaths(it, HOW.next) },
    { label: 'Add to the queue', icon: 'plus', action: () => addPaths(it, HOW.end) },
    '-',
    { label: 'Live channels in Settings…', icon: 'gear', action: () => openSettings('YouTube') },
    { label: 'Remove from the list', icon: 'x', action: async () => { const r = await q('ytChannelDelete', { url: c.url }); if (r.ok) loadLive(); } },
  ], c.name);
}

// ---- reading the Pi ----
const loadLibrary = loader(async () => {
  seen.lv = ST.lv;
  const r = await q('folders', {}, true);
  if (!r.ok) return;
  LBF = r.items || []; lbReady = true;
  for (const k of [...TREE.subs.keys()]) if (!LBF.some(f => k.startsWith(f.root + '|'))) TREE.subs.delete(k);
  if (!LB.view) setView(LBF.find(f => f.enabled) ? { kind: 'folder', root: LBF.find(f => f.enabled).root, key: '', name: LBF.find(f => f.enabled).name } : { kind: 'coll', name: 'favs' });
  await Promise.all([...TREE.open].map(k => { const [root, key] = k.split('|'); return loadSubs(root, key); }));
  await refreshView(true);
  loadLive(); loadColls();
  if (typeof renderLibFolders === 'function') renderLibFolders();
  if (typeof STO !== 'undefined' && STO && !$('#settingsModal').hidden) renderStorage();   // its "Add to library" buttons
});
// the lists' numbers (Favourites …), and the list shown when it is one of them
const loadColls = loader(async () => {
  seen.hv = ST.q && ST.q.hv;
  const r = await q('collCounts', {}, true);
  if (!r.ok) return;
  CC = { ...CC, favs: r.favs, recent: r.recent, most: r.most, yt: r.yt, live: r.live };
  renderFolders();
  if (LB.view && LB.view.kind === 'coll' && !LB.search) refreshView(true);
});
async function loadSubs(root, key) {
  const r = await q('browse', { root, key }, true);
  if (r.ok) TREE.subs.set(tkey(root, key), r.subs || []); else { TREE.subs.delete(tkey(root, key)); TREE.open.delete(tkey(root, key)); }
}
let viewSeq = 0;
async function refreshView(quiet) {
  if (LB.search) { await runSearch(LB.search, true); return; }
  const v = LB.view, my = ++viewSeq;
  if (!v) { LB.songs = []; renderLibrary(); return; }
  if (!quiet) { LB.loading = true; LB.songs = []; renderResults(); }
  let r = { ok: true, items: [] };
  if (v.kind === 'folder') { const b = await q('browse', { root: v.root, key: v.key || '', deep: true }, true); r = b.ok ? { ok: true, items: b.songs || [] } : b; }
  else if (v.kind === 'coll') r = await q('coll', { name: v.name }, true);
  if (my !== viewSeq) return;
  LB.loading = false;
  if (!r.ok) { if (!quiet) toast(r.error || 'That folder is gone', true); LB.songs = []; if (v.kind === 'folder') setView(null); }
  else LB.songs = r.items || [];
  renderLibrary();
}
function openView(v) {
  setView(v); LB.search = ''; $('#searchInput').value = ''; $('#searchBox').classList.remove('active');
  lbSel.clear(); lbSelMode = false; lbAnchor = -1; lbShown = PAGE_ROWS;
  renderFolders();
  if (v.kind === 'live') { renderResults(); loadLive(); } else refreshView(false);
  $('#resultsList').scrollTop = 0;
}
let searchSeq = 0;
async function runSearch(text, quiet) {
  text = String(text || '').trim();
  const my = ++searchSeq;
  if (!text) { LB.search = ''; await refreshView(true); return; }
  LB.search = text; lbShown = PAGE_ROWS; LB.loading = true;
  if (!quiet) renderResults();
  const r = await q('search', { q: text, limit: 500 }, true);
  if (my !== searchSeq) return;
  LB.loading = false;
  LB.songs = r.ok ? r.items || [] : []; LB.total = r.ok ? r.total || 0 : 0;
  lbSel.clear(); lbSelMode = false;
  renderLibrary();
}
const searchSoon = debounce((v) => runSearch(v), 280);
$('#searchInput').addEventListener('input', (e) => { $('#searchBox').classList.toggle('active', !!e.target.value.trim()); searchSoon(e.target.value); });
$('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); clearSearch(); } });
function clearSearch() { $('#searchInput').value = ''; $('#searchBox').classList.remove('active'); searchSeq++; LB.search = ''; lbSel.clear(); lbSelMode = false; refreshView(true); }
$('#searchClear').onclick = () => { clearSearch(); $('#searchInput').focus(); };

// ---- drawing: the Library Folders list ----
function renderLibrary() { renderFolders(); renderResults(); }
function renderFolders() {
  const el = $('#folderList'); if (!el) return;
  const v = LB.view || {};
  const on = (id) => !LB.search && (id === 'live' ? v.kind === 'live' : v.kind === 'coll' && v.name === id);
  let h = COLLS.map(([id, label, ic]) => `<div class="vrow coll${on(id) ? ' scoped' : ''}" data-coll="${id}" tabindex="0" role="button" title="${esc(label)}">
      <i class="ficon coll-ic">${icon(ic)}</i><div class="t"><div>${esc(label)}</div></div><span class="count">${CC[id] === undefined ? '' : CC[id]}</span></div>`).join('');
  h += '<div class="coll-sep" role="separator"></div>';
  if (!lbReady) h += '<div class="empty">Reading…</div>';
  else if (!LBF.length) h += `<div class="empty">No folders yet.<br>Click <b>Add</b> to choose a folder on the Pi, a pendrive or a NAS.</div>`;
  else h += LBF.map(f => folderRow(f.root, '', f.name, f.count, 0, f)).join('');
  el.innerHTML = h;
}
function folderRow(root, key, name, count, depth, f) {
  const k = tkey(root, key), open = TREE.open.has(k), subs = TREE.subs.get(k);
  const v = LB.view || {}, scoped = !LB.search && v.kind === 'folder' && v.root === root && (v.key || '') === key;
  const leaf = subs && !subs.length;
  const st = f ? (f.missing ? 'Not found' : f.scanning ? 'Reading…' : '') : '';
  let h = `<div class="vrow folder${depth ? ' subf' : ''}${scoped ? ' scoped' : ''}${f && !f.enabled ? ' off' : ''}${f && f.missing ? ' missing' : ''}" data-root="${esc(root)}" data-key="${esc(key)}" tabindex="0" role="button" style="--depth:${depth}" title="${esc(name)}">
      <span class="tw${leaf ? ' none' : ''}${open ? ' open' : ''}" data-act="tw" aria-label="${open ? 'Close' : 'Open'} the sub-folders">${leaf ? '' : icon('chev')}</span>
      <i class="ficon">${icon(open ? 'folderOpen' : 'folder')}</i><div class="t"><div>${esc(name)}</div>${st ? `<div class="sub">${st}</div>` : ''}</div>
      <span class="count">${count}</span>
      <span class="acts"><button type="button" class="icon-btn" data-act="fadd" title="Add this folder to the queue" aria-label="Add the folder to the queue">${icon('plus')}</button><button type="button" class="icon-btn" data-act="fmore" title="More" aria-label="More">${icon('more')}</button></span></div>`;
  if (open && subs) h += subs.map(s => folderRow(root, s.key, s.name, s.count, depth + 1, null)).join('');
  return h;
}
async function toggleTree(root, key) {
  const k = tkey(root, key);
  if (TREE.open.has(k)) { TREE.open.delete(k); renderFolders(); return; }
  TREE.open.add(k);
  if (!TREE.subs.has(k)) await loadSubs(root, key);
  renderFolders();
}
function folderMenu(btn, root, key) {
  const f = !key && LBF.find(x => x.root === root);
  showMenu(btn, [
    { label: 'Add the folder to the queue', icon: 'plus', action: () => addWholeFolder(root, key, 'end') },
    { label: 'Add it after the current video', icon: 'playNext', action: () => addWholeFolder(root, key, 'next') },
    { label: 'Show its videos and pictures', icon: 'folderOpen', action: () => openView({ kind: 'folder', root, key, name: key ? key.split('/').pop() : folderName(root) }) },
    ...(f ? ['-',
      { label: 'Rescan the folder', icon: 'refresh', action: async () => { await q('rescan', { root }, true); } },
      { label: f.enabled ? 'Leave it out of search' : 'Search it again', icon: 'search', action: async () => { await q('folderEnable', { root, enabled: !f.enabled }, true); loadLibrary(); } },
      { label: 'Remove from the library', icon: 'x', danger: true, action: async () => { if (await confirmBox({ message: `Remove “${f.name}” from the library?`, detail: 'The files stay on the Pi.', ok: 'Remove', danger: true })) { await q('folderRemove', { root }, true); if (LB.view && LB.view.root === root) setView(null); loadLibrary(); } } }] : []),
  ], key ? key.split('/').pop() : folderName(root));
}
$('#folderList').addEventListener('click', (e) => {
  const c = e.target.closest('[data-coll]');
  if (c) { openView(c.dataset.coll === 'live' ? { kind: 'live' } : { kind: 'coll', name: c.dataset.coll }); return; }
  const row = e.target.closest('.vrow.folder'); if (!row) return;
  const root = row.dataset.root, key = row.dataset.key || '';
  const a = e.target.closest('[data-act]'), act = a && a.dataset.act;
  if (act === 'tw') { if (!a.classList.contains('none')) toggleTree(root, key); return; }
  if (act === 'fadd') { addWholeFolder(root, key, 'end'); return; }
  if (act === 'fmore') { folderMenu(a, root, key); return; }
  openView({ kind: 'folder', root, key, name: key ? key.split('/').pop() : folderName(root) });
});
$('#folderList').addEventListener('dblclick', (e) => { const row = e.target.closest('.vrow.folder'); if (row && !e.target.closest('[data-act]')) toggleTree(row.dataset.root, row.dataset.key || ''); });
$('#folderList').addEventListener('contextmenu', (e) => { const row = e.target.closest('.vrow.folder'); if (!row) return; e.preventDefault(); folderMenu(row, row.dataset.root, row.dataset.key || ''); });
$('#folderList').addEventListener('keydown', (e) => {
  const row = e.target.closest('.vrow'); if (!row || e.target !== row) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
  else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && row.classList.contains('folder')) { const open = TREE.open.has(tkey(row.dataset.root, row.dataset.key)); if (open === (e.key === 'ArrowLeft')) { e.preventDefault(); toggleTree(row.dataset.root, row.dataset.key || ''); } }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const rows = $$('.vrow', $('#folderList')), i = rows.indexOf(row); (rows[i + (e.key === 'ArrowDown' ? 1 : -1)] || row).focus(); }
});
$('#addFolderBtn').onclick = async () => addLibraryFolder(await pickFolder({ title: 'Add a folder to the library', ok: 'Add this folder', note: 'Its videos and pictures show in the library. A folder on the Pi, a pendrive or a NAS.' }));
$('#rescanBtn').onclick = async () => { await q('rescan', {}, { okMsg: 'Rescanning all library folders…' }); };

// ---- drawing: the list (what the chosen folder / list holds, or a search) ----
const visibleSongs = () => LB.songs.filter(t => S.mediaFilter === 'all' || (S.mediaFilter === 'videos' ? t.kind === 'video' || t.kind === 'url' : t.kind === 'picture'));
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 86400 * 30 ? `${Math.floor(s / 86400)} day${s < 172800 ? '' : 's'} ago` : new Date(ms).toLocaleDateString();
}
function viewTitle() {
  const v = LB.view || {};
  if (LB.search) return 'Search';
  if (v.kind === 'live') return 'YouTube live';
  if (v.kind === 'coll') return COLL_LABEL[v.name] || 'List';
  if (v.kind === 'folder') return v.name || folderName(v.root);
  return 'Videos';
}
function resRow(t, i) {
  const sel = lbSel.has(t.path), v = LB.view || {};
  const sub = LB.search ? (t.rel || t.ext || '') : v.kind === 'coll' && v.name === 'recent' && t.at ? `${t.ext || ''} · played ${ago(t.at)}` : v.kind === 'coll' && v.name === 'most' && t.n ? `${t.ext || ''} · played ${t.n} time${t.n === 1 ? '' : 's'}` : (t.ext || (t.kind === 'url' ? 'Link' : ''));
  const dur = t.kind === 'video' && t.dur > 0 ? fmtTime(t.dur) : t.kind === 'picture' ? '' : '';
  return `<div class="vrow res${sel ? ' sel' : ''}" data-i="${i}" tabindex="0" draggable="true" title="${esc(t.name)}">
    <span class="rthumb">${thumbBox(itemThumbSrc(t), t.kind)}</span>
    <div class="t"><div>${esc(t.name)}</div><div class="sub">${esc(sub)}</div></div>
    ${dur ? `<span class="dur">${dur}</span>` : ''}
    <span class="acts"><button type="button" class="icon-btn" data-act="add" title="Add to the queue" aria-label="Add to the queue">${icon('plus')}</button><button type="button" class="icon-btn" data-act="more" title="More" aria-label="More">${icon('more')}</button></span></div>`;
}
function renderResults() {
  const el = $('#resultsList'); if (!el) return;
  $$('#mediaFilter button').forEach(b => { const on = b.dataset.mf === S.mediaFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const ab = $('#addAllBtn'), sb = $('#lSelBar');
  if (liveView()) {
    $('#resultsTitle').textContent = `YouTube live (${LIVE ? LIVE.length : 0})`;
    ab.disabled = true; sb.hidden = true;
    el.innerHTML = `<form class="vrow live-add" id="liveForm" autocomplete="off"><i class="ficon coll-ic">${icon('yt')}</i>
        <input id="liveUrl" type="text" inputmode="url" spellcheck="false" placeholder="Add a channel’s live page: youtube.com/@name/live" aria-label="The channel’s live page (youtube.com/@name/live or youtube.com/channel/UC…/live)">
        <button type="submit" class="text-btn">${icon('plus')}<span>Add</span></button></form>` +
      (LIVE === null ? '<div class="empty">Reading…</div>' : LIVE.length ? LIVE.map((c, i) => `<div class="vrow res live" data-livei="${i}" tabindex="0" title="${esc(c.name)} — plays what the channel streams live">
        <span class="rthumb"><span class="thumb k-live">${icon('yt')}<span class="tkind live-badge">LIVE</span></span></span>
        <div class="t"><div>${esc(c.name)}</div><div class="sub">${esc(c.url.replace(/^https?:\/\/(www\.)?/, ''))}</div></div>
        <span class="acts"><button type="button" class="icon-btn" data-act="add" title="Add to the queue" aria-label="Add to the queue">${icon('plus')}</button><button type="button" class="icon-btn" data-act="more" title="More" aria-label="More">${icon('more')}</button></span></div>`).join('')
        : '<div class="empty">No live channels yet. Paste a channel’s live page above — the list is shared with the audio player.</div>');
    return;
  }
  const songs = visibleSongs();
  $('#resultsTitle').textContent = `${viewTitle()} (${LB.search && LB.total > LB.songs.length ? `${songs.length} of ${LB.total}` : songs.length})`;
  ab.disabled = !songs.length;
  sb.hidden = lbSel.size < 2;
  $('#lSelN').textContent = `${lbSel.size} selected`;
  if (!lbReady || (LB.loading && !songs.length)) { el.innerHTML = '<div class="empty">Reading…</div>'; return; }
  if (!songs.length) {
    const v = LB.view || {};
    el.innerHTML = `<div class="empty">${LB.search ? `Nothing found for “${esc(LB.search)}”${S.mediaFilter !== 'all' ? ` (only ${S.mediaFilter} are shown)` : ''}.`
      : !v.kind ? (LBF.length ? 'Choose a folder or a list above.' : 'Add a folder to see its videos and pictures here.')
      : v.kind === 'coll' ? ({ favs: 'No favourites yet.<br>Press ♡ under the player, or right-click a video → Add to Favourites.', recent: 'Nothing played yet.', most: 'Nothing played yet.', yt: 'No YouTube videos downloaded yet.<br>Add a link with the YouTube button above the queue and choose <b>Download</b>.' }[v.name] || 'Empty.')
      : LB.songs.length ? `No ${S.mediaFilter} here. Try <b>All</b>.` : 'This folder has no videos or pictures.'}</div>`;
    return;
  }
  el.innerHTML = songs.slice(0, lbShown).map(resRow).join('') + (songs.length > lbShown ? `<button type="button" class="more" data-act="showmore">Show more (${songs.length - lbShown} more)</button>` : '');
}

// ---- adding to the queue ----
async function addPaths(paths, how) {
  if (!paths.length) return;
  if (how === 'now' && queueOffTv() && !(await ensureMode('queue'))) return;      // playing now takes the TV
  const r = await q('add', { paths, how }, true);
  if (r.ok === false) toast(r.error || 'Could not add', true);
  else if (r.msg && !connected) toast(r.msg);
}
async function addWholeFolder(root, key, how) {
  const r = await q('addFolder', { root, key, how }, true);
  if (r.ok === false) toast(r.error === 'Nothing to add' ? 'Nothing directly in this folder — open it to add its sub-folders' : r.error || 'Could not add', true);
}
const pathsOf = (list) => list.map(t => (t.kind === 'url' ? { path: t.path, name: t.name } : t.path));
function rowMenu(btn, t) {
  const sel = lbSel.size > 1 && lbSel.has(t.path) ? visibleSongs().filter(x => lbSel.has(x.path)) : [t];
  const v = LB.view || {}, many = sel.length > 1;
  const fav = (on) => Promise.all(sel.map(x => q('fav', { path: x.path, name: x.name, kind: x.kind, on }, true))).then(() => toast(on ? (many ? `Added ${items(sel.length)} to Favourites` : `Added “${t.name}” to Favourites`) : 'Removed from Favourites'));
  showMenu(btn, [
    { label: 'Play now', icon: 'play', action: () => addPaths(pathsOf(sel), HOW.now) },
    { label: 'Play next', icon: 'playNext', action: () => addPaths(pathsOf(sel), HOW.next) },
    { label: 'Add to the queue', icon: 'plus', action: () => addPaths(pathsOf(sel), HOW.end) },
    '-',
    v.kind === 'coll' && v.name === 'favs' && !LB.search ? { label: 'Remove from Favourites', icon: 'heart', action: () => fav(false) } : { label: 'Add to Favourites', icon: 'heart', action: () => fav(true) },
    v.kind === 'coll' && ['recent', 'most'].includes(v.name) && !LB.search ? { label: `Remove from ${COLL_LABEL[v.name]}`, icon: 'x', action: async () => { await q('collForget', { name: v.name, paths: sel.map(x => x.path) }, true); } } : null,
    v.kind === 'coll' && ['recent', 'most'].includes(v.name) && !LB.search ? { label: `Empty ${COLL_LABEL[v.name]}`, icon: 'trash', danger: true, action: async () => { if (await confirmBox({ message: `Empty ${COLL_LABEL[v.name]}?`, ok: 'Empty', danger: true })) await q('collForget', { name: v.name }, true); } } : null,
    { label: 'Select all', icon: 'selectAll', action: () => { visibleSongs().forEach(x => lbSel.add(x.path)); lbSelMode = true; renderResults(); } },
  ], many ? `${items(sel.length)} selected` : t.name);
}
function selectRow(idx, ev) {
  const songs = visibleSongs(), t = songs[idx]; if (!t) return;
  // as in the audio player: a click chooses one; Ctrl / ⌘-click adds or takes away one; Shift-click everything from the last one clicked
  if (ev.shiftKey && lbAnchor >= 0) {
    const [a, z] = lbAnchor < idx ? [lbAnchor, idx] : [idx, lbAnchor];
    if (!(ev.ctrlKey || ev.metaKey)) lbSel.clear();
    songs.slice(a, z + 1).forEach(x => lbSel.add(x.path));
  } else if (ev.ctrlKey || ev.metaKey) { if (lbSel.has(t.path)) lbSel.delete(t.path); else lbSel.add(t.path); lbAnchor = idx; }
  else { lbSel.clear(); lbSel.add(t.path); lbAnchor = idx; }
  lbSelMode = lbSel.size > 0;
  renderResults();
  const row = $(`#resultsList .vrow[data-i="${idx}"]`); if (row) row.focus({ preventScroll: true });
}
$('#resultsList').addEventListener('click', (ev) => {
  const lv = ev.target.closest('[data-livei]');
  if (lv) { const c = (LIVE || [])[+lv.dataset.livei]; if (!c) return; const a = ev.target.closest('[data-act]'); if (a && a.dataset.act === 'add') addPaths([{ path: c.url, name: c.name }], HOW.end); else liveMenu(a || lv, c); return; }
  if (ev.target.closest('.live-add')) return;
  const more = ev.target.closest('[data-act="showmore"]'); if (more) { lbShown += PAGE_ROWS; renderResults(); return; }
  const row = ev.target.closest('.vrow.res'); if (!row) return;
  const idx = +row.dataset.i, t = visibleSongs()[idx]; if (!t) return;
  const a = ev.target.closest('[data-act]');
  if (a && a.dataset.act === 'add') { addPaths(pathsOf(lbSel.size > 1 && lbSel.has(t.path) ? visibleSongs().filter(x => lbSel.has(x.path)) : [t]), HOW.end); return; }
  if (a && a.dataset.act === 'more') { rowMenu(a, t); return; }
  selectRow(idx, ev);
});
$('#resultsList').addEventListener('dblclick', (ev) => {
  if (ev.target.closest('[data-act], .live-add')) return;
  const lv = ev.target.closest('[data-livei]'); if (lv) { const c = (LIVE || [])[+lv.dataset.livei]; if (c) addPaths([{ path: c.url, name: c.name }], HOW.end); return; }
  const row = ev.target.closest('.vrow.res'); if (!row) return;
  const t = visibleSongs()[+row.dataset.i]; if (t) addPaths(pathsOf([t]), HOW.end);
});
$('#resultsList').addEventListener('contextmenu', (ev) => {
  const lv = ev.target.closest('[data-livei]'); if (lv) { ev.preventDefault(); const c = (LIVE || [])[+lv.dataset.livei]; if (c) liveMenu(lv, c); return; }
  const row = ev.target.closest('.vrow.res'); if (!row) return;
  ev.preventDefault();
  const idx = +row.dataset.i, t = visibleSongs()[idx]; if (!t) return;
  if (!lbSel.has(t.path)) { lbSel.clear(); lbSel.add(t.path); lbAnchor = idx; lbSelMode = true; renderResults(); }
  rowMenu($(`#resultsList .vrow[data-i="${idx}"]`) || row, t);
});
// a live channel added from here: into the one list (the audio player sees it too)
$('#resultsList').addEventListener('submit', async (ev) => {
  if (!ev.target.closest('.live-add')) return;
  ev.preventDefault();
  const inp = $('#liveUrl'); const url = (inp && inp.value || '').trim(); if (!url) { inp && inp.focus(); return; }
  const r = await q('ytChannelSave', { url });
  if (r.ok) { inp.value = ''; loadLive(); }
  else toast(r.error || 'Could not add that channel', true);
});
// drag rows onto the queue (the chosen ones, or the one dragged)
$('#resultsList').addEventListener('dragstart', (ev) => {
  const row = ev.target.closest('.vrow.res[data-i]'); if (!row) return;
  const t = visibleSongs()[+row.dataset.i]; if (!t) return;
  const list = lbSel.has(t.path) && lbSel.size > 1 ? visibleSongs().filter(x => lbSel.has(x.path)) : [t];
  ev.dataTransfer.setData('application/x-bk-paths', JSON.stringify(pathsOf(list)));
  ev.dataTransfer.effectAllowed = 'copy';
});
const qDropOk = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('application/x-bk-paths');
$('#queue').addEventListener('dragover', (e) => { if (!qDropOk(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('#rightBox').classList.add('drop-zone'); });
$('#queue').addEventListener('dragleave', (e) => { if (!$('#queue').contains(e.relatedTarget)) $('#rightBox').classList.remove('drop-zone'); });
$('#queue').addEventListener('drop', (e) => {
  $('#rightBox').classList.remove('drop-zone');
  if (!qDropOk(e)) return;
  e.preventDefault(); e.stopPropagation();
  let paths = []; try { paths = JSON.parse(e.dataTransfer.getData('application/x-bk-paths')) || []; } catch {}
  addPaths(paths, HOW.end);
});
// the keyboard, as in the audio player (the Video player's screen, nothing typed in a box): Ctrl / ⌘ + A — select all
// in the list; Enter — add the chosen ones to the queue; Esc — choose none; ↑ ↓ — move in the list
document.addEventListener('keydown', (e) => {
  if (typeof ROUTE !== 'undefined' && ROUTE !== 'player') return;
  const tg = e.target instanceof Element ? e.target : document.body;
  if (liveView() || tg.closest('input, textarea, select, [contenteditable]') || !$('#settingsModal').hidden || document.querySelector('.modal:not([hidden])') || !ctxEl.hidden) return;
  const inList = !!tg.closest('#resultsList');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && (inList || !tg.closest('#queue'))) {
    const songs = visibleSongs(); if (!songs.length) return;
    e.preventDefault(); lbSelMode = true; songs.forEach(x => lbSel.add(x.path)); renderResults(); return;
  }
  if (inList && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault(); const songs = visibleSongs(), at = Math.max(0, lbAnchor), to = clamp(at + (e.key === 'ArrowDown' ? 1 : -1), 0, songs.length - 1);
    selectRow(lbAnchor < 0 ? 0 : to, { shiftKey: false, ctrlKey: false, metaKey: false }); const r = $(`#resultsList .vrow[data-i="${lbAnchor}"]`); if (r) r.scrollIntoView({ block: 'nearest' }); return;
  }
  if (!lbSel.size) return;
  if (e.key === 'Enter' && (inList || tg === document.body)) { e.preventDefault(); addPaths(pathsOf(visibleSongs().filter(x => lbSel.has(x.path))), 'end'); lbSelMode = false; lbSel.clear(); renderResults(); }
  else if (e.key === 'Escape') { e.preventDefault(); lbSelMode = false; lbSel.clear(); renderResults(); }
});
$('#mediaFilter').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-mf]'); if (!b) return;
  S.mediaFilter = b.dataset.mf; lbShown = PAGE_ROWS; lbSel.clear(); save(); renderResults();
});
$('#addAllBtn').onclick = (e) => {
  const songs = visibleSongs();
  if (!songs.length) return;
  const v = LB.view || {}, whole = !LB.search && S.mediaFilter === 'all' && v.kind === 'folder' && songs.length >= 3000;
  showMenu(e.currentTarget, [
    { label: 'Add to the end of the queue', icon: 'plus', action: () => (whole ? addWholeFolder(v.root, v.key, 'end') : addPaths(pathsOf(songs), 'end')) },
    { label: 'Add after the current video', icon: 'playNext', action: () => (whole ? addWholeFolder(v.root, v.key, 'next') : addPaths(pathsOf(songs), 'next')) },
    { label: 'Play them now', icon: 'play', action: () => addPaths(pathsOf(songs), 'now') },
  ], `${items(songs.length)}`);
};
$('#lSelBar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sa]'); if (!b) return;
  const a = b.dataset.sa, list = visibleSongs().filter(x => lbSel.has(x.path));
  if (a !== 'done' && list.length) addPaths(pathsOf(list), a === 'now' ? 'now' : a === 'next' ? 'next' : 'end');
  lbSelMode = false; lbSel.clear(); renderResults();
});
// ♡ under the player: the item playing
$('#favBtn').onclick = async () => { const r = await q('fav', {}, true); if (r.ok) toast(r.msg); };

async function addLibraryFolder(path) {
  if (!path) return;
  if (inLibrary(path)) { toast(`“${folderName(path)}” is already in the library`); return; }
  const r = await q('folderAdd', { path }, { okMsg: `Added “${folderName(path)}” to the library` });
  if (r.ok) { setView({ kind: 'folder', root: path, key: '', name: folderName(path) }); loadLibrary(); }
}

// ================= UPLOADING FILES FROM THIS COMPUTER TO THE PI =================
// "Upload" button, or drop files on the page: they go into a folder on the Pi (chosen in the folder picker; it must be in
// the library, the Pi's videos folder, a pendrive or a NAS). Only videos and pictures are accepted.
let upXhr = null, upStop = false;
// url: where it is sent — left out: into the folder dir (the TV tabs, tv.js, send theirs to /api/tvupload)
function uploadOne(dir, file, onProgress, url) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest(); upXhr = x;
    x.open('POST', url || `/api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('X-Key', KEY);
    if (LOCK.token) x.setRequestHeader('x-bk-unlock', LOCK.token);     // (the operator lock: what goes to the TV screen is a Setting — core.js)
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      if (x.status === 403) {
        let lj = null; try { lj = JSON.parse(x.responseText); } catch {}
        // locked (not a wrong key): the one who sent it asks for the PIN and sends it again (tv.js)
        if (lj && lj.locked) { lockKeepToken(''); LOCK.on = true; showLock(); resolve({ ok: false, locked: true, error: lj.error || 'Locked — enter the PIN' }); return; }
        keyGone(); resolve({ ok: false, error: 'wrong key' }); return;
      }
      let j; try { j = JSON.parse(x.responseText); } catch { j = { ok: false, error: `The Pi answered with an error (${x.status})` }; }
      resolve(j && typeof j === 'object' ? j : { ok: false });
    };
    x.onerror = () => resolve({ ok: false, error: 'the connection to the Pi was lost', offline: true });
    x.onabort = () => resolve({ ok: false, error: 'stopped', stopped: true });
    x.send(file);
  });
}
// One lot at a time: files dropped while others are still going wait for their turn (there is one box and one ✕ — two
// lots at once shared them: ✕ stopped only the newer lot, and the box closed when the first lot ended).
// → a function to call when the lot is over. ✕ also stops the lots that wait.
let upLast = Promise.resolve(), upLots = 0;
function upTurn() {
  let over; const before = upLast; upLast = new Promise((r) => { over = r; });
  if (!upLots++) upStop = false;
  return before.then(() => () => { upLots--; upXhr = null; $('#upBox').hidden = true; over(); });
}
// the files the Pi takes: its own lists (server/media.js — VIDEO_EXT and IMAGE_EXT), by the name's ending
const MEDIA_RE = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|flv|mpg|mpeg|ts|mts|m2ts|vob|3gp|ogv|jpe?g|png|webp|bmp|gif|avif|tiff?)$/i;
const UP_MAX = 4 * 1024 ** 3;        // one file: 4 GB at most (the Pi's limit)
// → the uploaded files' places on the Pi
async function uploadFiles(files, { dir, keepDir = true } = {}) {
  files = [...files].filter(f => f && f.name);
  const skipped = files.filter(f => !MEDIA_RE.test(f.name));
  files = files.filter(f => !skipped.includes(f));
  if (!files.length) { toast(skipped.length ? 'Only videos and pictures can be uploaded (for folders: drop the files inside them)' : 'No files to upload', true); return []; }
  if (!dir) {
    dir = await pickFolder({ title: 'Upload to the Pi', ok: 'Upload here', start: await window.playerUploadStart('video', S.uploadDir),
      note: `${items(files.length)} (${fmtBytes(files.reduce((n, f) => n + f.size, 0))}) from this computer. Choose the folder on the Pi, a pendrive or a NAS to keep them in — a folder that is in the library shows them here.` });
    if (!dir) return [];
  }
  if (keepDir) { S.uploadDir = dir; save(); }
  const box = $('#upBox'), total = files.reduce((n, f) => n + f.size, 0) || 1;
  let sent = 0;
  const done = [], failed = [];
  const upDone = await upTurn();
  try {
    box.hidden = false;
    for (const [i, f] of files.entries()) {
      if (upStop) break;
      if (f.size > UP_MAX) { sent += f.size; failed.push(`${f.name}: too big (4 GB at most)`); continue; }      // (said before it is sent)
      $('#upTitle').textContent = `Uploading ${i + 1} of ${files.length} to ${folderName(dir)}`;
      $('#upFile').textContent = f.name;
      const show = (frac) => {
        const p = Math.round(((sent + frac * f.size) / total) * 100);
        $('#upPct').textContent = p + '%'; $('#upBar').style.width = p + '%';
        $('#upBarWrap').setAttribute('aria-valuenow', String(p));
      };
      show(0);
      const r = await uploadOne(dir, f, show);
      sent += f.size;
      if (r.ok) done.push(r.path || dir.replace(/\/+$/, '') + '/' + f.name);
      else if (!r.stopped) failed.push(`${f.name}: ${r.error || 'failed'}`);
      if (keyIsGone) break;
    }
  } finally { upDone(); }                   // (whatever happened: the next lot gets its turn)
  const where = folderName(dir);
  if (done.length) toast(`Uploaded ${items(done.length)} to ${where}` + (failed.length ? ` — ${failed.length} failed (${failed[0]})` : '') + (skipped.length ? ` · ${skipped.length} skipped` : ''), failed.length > 0);
  else if (failed.length) toast(`Couldn’t upload: ${failed[0]}`, true);
  else if (upStop) toast('Upload stopped');
  if (done.length) loadLibrary();
  return done;
}
$('#upCancel').onclick = () => { upStop = true; try { upXhr && upXhr.abort(); } catch {} };
$('#uploadBtn').onclick = () => { $('#upFiles').value = ''; $('#upFiles').click(); };
$('#upFiles').addEventListener('change', (e) => { const files = [...(e.target.files || [])]; if (files.length) uploadFiles(files); });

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
    <div class="t"><b>Pendrive “${esc(d.label)}” plugged in</b><span class="sub">${d.more ? d.count + '+' : d.count} ${d.count === 1 ? 'video or picture' : 'videos and pictures'} — add it to the Library?</span></div>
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
