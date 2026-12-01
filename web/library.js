/* Library: the videos and pictures of the library folders as picture tiles (filter, search, folders, add to the queue),
   and uploading files from this computer. */
'use strict';
let LBF = [];            // the library folders: [{ root, name, count, enabled, missing, scanning }]
// what the tiles show: the folders (root '') · a folder (root, key) · search results (search)
const LB = { root: '', key: '', search: '', crumbs: [], subs: [], songs: [], total: 0, loading: false };
let lbSelMode = false;
const lbSel = new Set();      // chosen files (paths)
let lbShown = 90;             // tiles drawn (more with "Show more")
const PAGE_TILES = 90;
const inLibrary = (p) => LBF.some(f => f.root === p);

// ---- reading the Pi ----
const loadLibrary = loader(async () => {
  seen.lv = ST.lv;
  const r = await q('folders', {}, true);
  if (!r.ok) return;
  LBF = r.items || [];
  await refreshView(true);
  if (typeof renderLibFolders === 'function') renderLibFolders();
  if (typeof STO !== 'undefined' && STO && !$('#settingsModal').hidden) renderStorage();   // its "Add to library" buttons
});
async function refreshView(quiet) {
  if (LB.search) { await runSearch(LB.search, true); return; }
  if (LB.root) {
    const r = await q('browse', { root: LB.root, key: LB.key }, true);
    if (!r.ok) { LB.root = ''; LB.key = ''; LB.crumbs = []; LB.subs = []; LB.songs = []; if (!quiet) toast(r.error || 'That folder is gone', true); }
    else { LB.crumbs = r.crumbs || []; LB.subs = r.subs || []; LB.songs = r.songs || []; }
  }
  renderLibrary();
}
async function openFolder(root, key = '') {
  LB.root = root; LB.key = key; LB.search = ''; $('#searchInput').value = ''; lbShown = PAGE_TILES;
  LB.loading = true; renderLibrary();
  const r = await q('browse', { root, key }, true);
  LB.loading = false;
  if (!r.ok) { toast(r.error || 'Could not open that folder', true); LB.root = ''; LB.key = ''; renderLibrary(); return; }
  LB.crumbs = r.crumbs || []; LB.subs = r.subs || []; LB.songs = r.songs || [];
  renderLibrary();
  $('#tiles').scrollTop = 0;
}
function goRoot() { LB.root = ''; LB.key = ''; LB.search = ''; LB.subs = []; LB.songs = []; $('#searchInput').value = ''; lbShown = PAGE_TILES; renderLibrary(); }
let searchSeq = 0;
async function runSearch(text, quiet) {
  text = String(text || '').trim();
  const my = ++searchSeq;
  if (!text) { LB.search = ''; await refreshView(true); return; }
  LB.search = text; lbShown = PAGE_TILES; LB.loading = true;
  if (!quiet) renderLibrary();
  const r = await q('search', { q: text, limit: 300 }, true);
  if (my !== searchSeq) return;
  LB.loading = false;
  LB.songs = r.ok ? r.items || [] : []; LB.total = r.ok ? r.total || 0 : 0; LB.subs = [];
  renderLibrary();
}
const searchSoon = debounce((v) => runSearch(v), 280);
$('#searchInput').addEventListener('input', (e) => { $('#searchBox').classList.toggle('active', !!e.target.value.trim()); searchSoon(e.target.value); });
$('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); clearSearch(); } });
function clearSearch() { $('#searchInput').value = ''; $('#searchBox').classList.remove('active'); searchSeq++; LB.search = ''; refreshView(true); }
$('#searchClear').onclick = () => { clearSearch(); $('#searchInput').focus(); };

// ---- drawing the tiles ----
const visibleSongs = () => LB.songs.filter(t => S.mediaFilter === 'all' || (S.mediaFilter === 'videos' ? t.kind === 'video' : t.kind === 'picture'));
function mediaTile(t, i) {
  const sel = lbSel.has(t.path);
  const dur = t.kind === 'video' && t.dur > 0 ? `<span class="tdur">${fmtTime(t.dur)}</span>` : '';
  const mark = lbSelMode ? `<span class="tchk${sel ? ' on' : ''}" aria-hidden="true">${sel ? icon('check') : ''}</span>` : '';
  return `<button type="button" class="tile media${sel ? ' sel' : ''}" data-i="${i}" ${lbSelMode ? `aria-pressed="${sel}"` : ''} title="${esc(t.name)}">
    ${thumbBox(thumbUrl(t.path), t.kind, dur + `<span class="tkind" aria-hidden="true">${icon(t.kind === 'video' ? 'playSmall' : 'picture')}</span>`)}${mark}
    <span class="tname">${esc(t.name)}</span></button>`;
}
function folderTile(name, count, data, missing, scanning) {
  return `<div class="tile folder${missing ? ' missing' : ''}" role="group">
    <button type="button" class="tile-open" data-act="open" ${data} title="${esc(name)}">
      <span class="thumb k-folder">${icon('folder')}</span>
      <span class="tname">${esc(name)}</span>
      <span class="tsub">${missing ? 'Not found' : scanning ? 'Reading…' : items(count)}</span>
    </button>
    <button type="button" class="tile-add icon-btn" data-act="addfolder" ${data} title="Add this folder’s videos and pictures to the queue" aria-label="Add the folder “${esc(name)}” to the queue">${icon('plus')}</button>
  </div>`;
}
function renderLibrary() {
  const grid = $('#tiles');
  $$('#mediaFilter button').forEach(b => { const on = b.dataset.mf === S.mediaFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  // where we are
  let crumbs = '';
  if (LB.search) crumbs = `<button type="button" data-act="root">Library</button><span class="sep">›</span><span class="here">Search “${esc(LB.search)}”</span>`;
  else if (LB.root) crumbs = `<button type="button" data-act="root">Library</button>` + LB.crumbs.map((c, i) => `<span class="sep">›</span>` +
    (i === LB.crumbs.length - 1 ? `<span class="here">${esc(c)}</span>` : `<button type="button" data-crumb="${i}">${esc(c)}</button>`)).join('');
  else crumbs = `<span class="here">Library</span>`;
  $('#crumbs').innerHTML = crumbs;
  const songs = visibleSongs();
  const folders = !LB.root && !LB.search ? LBF.filter(f => f.enabled) : LB.subs;
  const many = songs.length + folders.length;
  $('#libCount').textContent = LB.search ? `${LB.total > LB.songs.length ? `${LB.songs.length} of ${LB.total}` : songs.length} found` : LB.root && songs.length ? items(songs.length) : '';
  // buttons
  const canAdd = songs.length > 0;
  const ab = $('#addAllBtn');
  ab.hidden = !canAdd;
  ab.querySelector('span').textContent = LB.search ? `Add all ${songs.length} found` : `Add all ${songs.length} here`;
  $('#libSelectBtn').classList.toggle('on', lbSelMode); $('#libSelectBtn').setAttribute('aria-pressed', String(lbSelMode));
  $('#libSelectBtn').hidden = !songs.length;
  const sb = $('#lSelBar'); sb.hidden = !lbSelMode;
  $('#lSelN').textContent = lbSel.size ? `${lbSel.size} selected` : 'Tap to select';
  $$('button[data-sa]', sb).forEach(b => { if (!['done', 'all'].includes(b.dataset.sa)) b.disabled = !lbSel.size; });
  // tiles
  if (LB.loading && !many) { grid.innerHTML = `<div class="empty">Reading…</div>`; return; }
  let html = '';
  const fShown = folders.slice(0, lbShown);
  html += fShown.map(f => f.root ? folderTile(f.name, f.count, `data-root="${esc(f.root)}" data-key=""`, f.missing, f.scanning) : folderTile(f.name, f.count, `data-root="${esc(LB.root)}" data-key="${esc(f.key)}"`)).join('');
  const room = Math.max(0, lbShown - fShown.length);
  html += songs.slice(0, room).map((t, i) => mediaTile(t, i)).join('');
  if (many > lbShown) html += `<button type="button" class="more-tiles" data-act="more">Show more (${many - lbShown} more)</button>`;
  if (!many) {
    html = !LBF.length && !LB.search ? `<div class="empty"><b>No folders yet.</b><br>Add a folder on the Pi, a pendrive or a NAS to see its videos and pictures here.<br><button type="button" class="primary" data-act="addlib">Add a folder</button></div>`
      : LB.search ? `<div class="empty">Nothing found for “${esc(LB.search)}”${S.mediaFilter !== 'all' ? ` (only ${S.mediaFilter} are shown)` : ''}.</div>`
      : LB.root ? `<div class="empty">${LB.songs.length ? `No ${S.mediaFilter} in this folder.<br>Try the <b>All</b> filter.` : 'This folder has no videos or pictures.'}</div>`
      : `<div class="empty">All library folders are switched off.<br>Switch one on in Settings › Library folders.</div>`;
  }
  grid.innerHTML = html;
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
  if (r.ok === false) toast(r.error === 'Nothing to add' ? 'Nothing directly in this folder — open it to add its subfolders' : r.error || 'Could not add', true);
}
const HOW = { end: 'end', next: 'next', now: 'now' };
function tileMenu(btn, t) {
  showMenu(btn, [
    { label: 'Play now', icon: 'play', action: () => addPaths([t.path], HOW.now) },
    { label: 'Play next', icon: 'playNext', action: () => addPaths([t.path], HOW.next) },
    { label: 'Add to the queue', icon: 'plus', action: () => addPaths([t.path], HOW.end) },
    '-',
    { label: 'Select several…', icon: 'selectAll', action: () => { lbSelMode = true; lbSel.add(t.path); renderLibrary(); } },
  ], t.name);
}
function folderMenu(btn, root, key) {
  showMenu(btn, [
    { label: 'Add the folder to the queue', icon: 'plus', action: () => addWholeFolder(root, key, 'end') },
    { label: 'Add it after the current video', icon: 'playNext', action: () => addWholeFolder(root, key, 'next') },
    { label: 'Open the folder', icon: 'folderOpen', action: () => openFolder(root, key) },
  ], 'Folder');
}
$('#tiles').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-act], .tile.media'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'open') { openFolder(b.dataset.root, b.dataset.key || ''); return; }
  if (act === 'addfolder') { folderMenu(b, b.dataset.root, b.dataset.key || ''); return; }
  if (act === 'more') { lbShown += PAGE_TILES * 2; renderLibrary(); return; }
  if (act === 'addlib') { openSettings('Library folders'); return; }
  const t = visibleSongs()[+b.dataset.i]; if (!t) return;
  if (lbSelMode) { if (lbSel.has(t.path)) lbSel.delete(t.path); else lbSel.add(t.path); renderLibrary(); return; }
  tileMenu(b, t);
});
$('#crumbs').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'root') { if (LB.search) clearSearch(); goRoot(); return; }
  if (b.dataset.crumb !== undefined) {
    const i = +b.dataset.crumb, parts = LB.key.split('/').filter(Boolean);
    openFolder(LB.root, parts.slice(0, i).join('/'));      // crumb 0 is the library folder itself (key '')
  }
});
$('#mediaFilter').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-mf]'); if (!b) return;
  S.mediaFilter = b.dataset.mf; lbShown = PAGE_TILES; save(); renderLibrary();
});
$('#addAllBtn').onclick = (e) => {
  const songs = visibleSongs();
  if (!songs.length) return;
  showMenu(e.currentTarget, [
    { label: 'Add to the end of the queue', icon: 'plus', action: () => (!LB.search && S.mediaFilter === 'all' ? addWholeFolder(LB.root, LB.key, 'end') : addPaths(songs.map(t => t.path), 'end')) },
    { label: 'Add after the current video', icon: 'playNext', action: () => (!LB.search && S.mediaFilter === 'all' ? addWholeFolder(LB.root, LB.key, 'next') : addPaths(songs.map(t => t.path), 'next')) },
    { label: 'Play them now', icon: 'play', action: () => addPaths(songs.map(t => t.path), 'now') },
  ], `${items(songs.length)}`);
};
$('#libSelectBtn').onclick = () => { lbSelMode = !lbSelMode; if (!lbSelMode) lbSel.clear(); renderLibrary(); };
$('#lSelBar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sa]'); if (!b) return;
  const a = b.dataset.sa, paths = [...lbSel];
  if (a === 'done') { lbSelMode = false; lbSel.clear(); renderLibrary(); return; }
  if (a === 'all') { visibleSongs().forEach(t => lbSel.add(t.path)); renderLibrary(); return; }
  if (!paths.length) return;
  addPaths(paths, a === 'now' ? 'now' : a === 'next' ? 'next' : 'end');
  lbSelMode = false; lbSel.clear(); renderLibrary();
});

async function addLibraryFolder(path) {
  if (!path) return;
  if (inLibrary(path)) { toast(`“${folderName(path)}” is already in the library`); return; }
  const r = await q('folderAdd', { path }, { okMsg: `Added “${folderName(path)}” to the library` });
  if (r.ok) loadLibrary();
}

// ================= UPLOADING FILES FROM THIS COMPUTER TO THE PI =================
// "Upload" button, or drop files on the page: they go into a folder on the Pi (chosen in the folder picker; it must be in
// the library, the Pi's videos folder, a pendrive or a NAS). Only videos and pictures are accepted.
let upXhr = null, upStop = false;
function uploadOne(dir, file, onProgress) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest(); upXhr = x;
    x.open('POST', `/api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('X-Key', KEY);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      if (x.status === 403) { keyGone(); resolve({ ok: false, error: 'wrong key' }); return; }
      let j; try { j = JSON.parse(x.responseText); } catch { j = { ok: false, error: `The Pi answered with an error (${x.status})` }; }
      resolve(j && typeof j === 'object' ? j : { ok: false });
    };
    x.onerror = () => resolve({ ok: false, error: 'the connection to the Pi was lost' });
    x.onabort = () => resolve({ ok: false, error: 'stopped', stopped: true });
    x.send(file);
  });
}
const MEDIA_RE = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|mpg|mpeg|ts|m2ts|flv|3gp|jpe?g|png|webp|bmp|gif|tiff?|heic)$/i;
// → the uploaded files' places on the Pi
async function uploadFiles(files, { dir, keepDir = true } = {}) {
  files = [...files].filter(f => f && f.name);
  const skipped = files.filter(f => !MEDIA_RE.test(f.name) && !/^(video|image)\//.test(f.type));
  files = files.filter(f => !skipped.includes(f));
  if (!files.length) { toast(skipped.length ? 'Only videos and pictures can be uploaded (for folders: drop the files inside them)' : 'No files to upload', true); return []; }
  if (!dir) {
    dir = await pickFolder({ title: 'Upload to the Pi', ok: 'Upload here', start: S.uploadDir,
      note: `${items(files.length)} (${fmtBytes(files.reduce((n, f) => n + f.size, 0))}) from this computer. Choose the folder on the Pi, a pendrive or a NAS to keep them in — a folder that is in the library shows them here.` });
    if (!dir) return [];
  }
  if (keepDir) { S.uploadDir = dir; save(); }
  const box = $('#upBox'), total = files.reduce((n, f) => n + f.size, 0) || 1;
  let sent = 0;
  const done = [], failed = [];
  upStop = false;
  box.hidden = false;
  for (const [i, f] of files.entries()) {
    if (upStop) break;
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
  upXhr = null; box.hidden = true;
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
