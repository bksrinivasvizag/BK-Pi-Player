/* Settings: the sections (fold open one at a time), Library folders, Phone & tablet, Pendrives & NAS, Network, Wi-Fi, Region, This Pi.
   (Settings › TV screen is in tv.js, YouTube in youtube.js.) Most of it is the audio player's page, with videos instead of songs. */
'use strict';
let SET = {};        // the remote key and the links (made from the Pi's addresses)
// Every screen's Settings lists only what that screen needs, most relevant first (the Slideshow's order: the screen, the pictures'
// timing, the music, the times, then where the pictures come from and how to reach the Pi). Home lists everything.
// "What this Pi does" is the first section on every screen (and on the audio player's page) until the user arranges them.
// "Show all settings" (the note, last in the window) brings back the rest.
const SS_SETTINGS = ['What this Pi does', 'Screen (HDMI)', 'Slideshow playback', 'Background music', 'Scheduler', 'Storage', 'Start screen',
  'Phone, tablet and Companion', 'Network (the Pi\'s address)', 'This Pi'];
// the same layout for the other TV screens: the screen, what is its own, the times and the storage, the start screen, the Pi itself
const tvScope = (label, own) => ({ label, names: ['What this Pi does', 'Screen (HDMI)', ...own, 'Scheduler', 'Storage', 'Start screen',
  'Phone, tablet and Companion', 'Network (the Pi\'s address)', 'This Pi'] });
const SET_SCOPES = {
  slideshow: { label: 'Slideshow', names: SS_SETTINGS },
  pictures: tvScope('Pictures', ['Pictures']),
  videos: tvScope('Videos (loop)', ['Videos (loop)']),
  youtube: tvScope('YouTube link', ['YouTube']),
  player: { label: 'Video player', names: ['What this Pi does', 'Display', 'Show / hide', 'Playback', 'YouTube', 'Screen (HDMI)', 'Scheduler', 'Storage',
    'Phone, tablet and Companion', 'Network (the Pi\'s address)', 'This Pi', 'Keyboard shortcuts'] },
};                       // (Home has none: everything is there)
const onSlideshowScreen = () => { try { return ROUTE === 'slideshow'; } catch { return false; } };   // (ROUTE is made by modes.js, loaded later)
const setScope = () => { try { return SET_SCOPES[ROUTE] || null; } catch { return null; } };
// ---- Settings: each section folds open / closed with its arrow — one at a time, easier to read ----
// (the sections are made here from the headings, so the window's markup stays plain)
(function foldSettings() {
  const body = $('#settingsModal .dlg-body');
  let inner = null;
  for (const el of [...body.children]) {
    if (el.tagName === 'H4') {
      const name = el.textContent.trim();
      const sec = document.createElement('section');
      sec.className = 'set-sec'; sec.dataset.sec = name;
      sec.innerHTML = `<button type="button" class="set-sec-head" aria-expanded="false" title="Show / hide ${esc(name)}"><span>${esc(name)}</span><i class="chev" aria-hidden="true">${svg('chev')}</i></button><div class="set-sec-body"></div>`;
      body.insertBefore(sec, el); el.remove();
      inner = sec.querySelector('.set-sec-body');
      continue;
    }
    if (inner) inner.appendChild(el);
  }
  body.addEventListener('click', (e) => {
    const h = e.target.closest('.set-sec-head'); if (!h) return;
    const sec = h.parentElement;
    openSetSec(sec.classList.contains('open') ? null : sec.dataset.sec);
  });
})();
// Every section has a handle (⋮⋮) to drag it where the user wants it — on every screen; web/set-order.js (shared with the audio player's page)
// keeps one order for both pages on the Pi. Until the user has arranged them, each screen's sections are in that screen's order, and only
// the ones it needs are shown (SET_SCOPES).
SetOrder.init({
  modal: '#settingsModal', bar: '#setCtxBar', ask: (name, args) => q(name, args, true),
  scope: setScope,
  onChange: () => applyProfileUi(),      // ("Show all settings" / "Only the … settings": the Slideshow's Storage tabs follow)
});
// The Settings window can be moved by its title bar (as in the audio player): drag it where it is out of the way; double-click the bar to bring it
// back to the middle. A phone shows it as a sheet from the bottom: not movable there.
(function movableSettings() {
  const d = $('#settingsModal .dialog'), hdr = d && d.querySelector('.dlg-hdr');
  if (!hdr) return;
  let ox = 0, oy = 0;                                    // how far it was moved from the middle
  const put = (x, y) => {
    const r = d.getBoundingClientRect(), bx = r.left - ox, by = r.top - oy;      // where it sits when not moved
    ox = Math.min(Math.max(x, 120 - r.width - bx), innerWidth - 120 - bx);       // (the title bar stays inside the window)
    oy = Math.min(Math.max(y, 4 - by), innerHeight - 44 - by);
    d.style.translate = `${ox}px ${oy}px`;
  };
  const home = () => { ox = oy = 0; d.style.translate = ''; };
  hdr.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input') || innerWidth <= 600) return;
    e.preventDefault();
    const sx = e.clientX - ox, sy = e.clientY - oy;
    hdr.setPointerCapture(e.pointerId);
    const move = (ev) => put(ev.clientX - sx, ev.clientY - sy);
    const end = () => { hdr.removeEventListener('pointermove', move); hdr.removeEventListener('pointerup', end); hdr.removeEventListener('pointercancel', end); };
    hdr.addEventListener('pointermove', move); hdr.addEventListener('pointerup', end); hdr.addEventListener('pointercancel', end);
  });
  hdr.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) home(); });
  window.addEventListener('resize', () => { if (innerWidth <= 600) home(); else if (ox || oy) put(ox, oy); });
})();
// open one section (and close the others); null closes them all
function openSetSec(name) {
  let opened = null;
  document.querySelectorAll('#settingsModal .set-sec').forEach(s => {
    const on = s.dataset.sec === name;
    s.classList.toggle('open', on);
    s.querySelector('.set-sec-head').setAttribute('aria-expanded', String(on));
    if (on) opened = s;
  });
  if (opened) setTimeout(() => opened.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30);
}
function openSettings(section = null) {
  SetOrder.reveal(section);            // (only what this screen needs — a section asked for by name is always there)
  openSetSec(section);                // opens with every section folded (or the one asked for)
  openModal('#settingsModal');
  loadStorage(); loadSystem(); loadNet(); loadWifi(); loadRegion(); loadTv(); openYtSettings(); loadProfile(); SetOrder.load(); applyProfileUi();
  renderLibFolders(); showRemote();
  if (typeof loadSchedSettings === 'function') loadSchedSettings();   // Settings › Playback and › Scheduler (sched.js)
  if (TV) renderTv();
}
$('#settingsBtn').onclick = () => { if ($('#settingsModal').hidden) openSettings(); else closeModal($('#settingsModal')); };
$('#themeSelect').addEventListener('change', (e) => applyTheme(e.target.value));
$('#themeCards').addEventListener('click', (e) => { const b = e.target.closest('[data-theme]'); if (b) applyTheme(b.dataset.theme); });
if (isMac) {
  document.querySelectorAll('.mod').forEach(m => m.textContent = '⌘');
  document.querySelectorAll('[title]').forEach(el => { el.title = modKeys(el.title); });
} else document.querySelectorAll('.mac-only').forEach(m => m.remove());

// ================= SETTINGS › LIBRARY FOLDERS =================
function renderLibFolders() {
  const box = $('#libFoldersBox'); if (!box) return;
  box.innerHTML = LBF.length ? LBF.map((f, i) => `
    <div class="pi-item ${f.missing ? 'bad' : ''}"><i data-icon="folder">${svg('folder')}</i>
      <div class="t"><div>${esc(f.name)}</div>
        <div class="sub">${esc(f.root)}</div>
        <div class="sub">${f.missing ? '<span class="err">Not found — is the pendrive or NAS connected?</span>' : f.scanning ? 'Reading the folder…' : items(f.count) + (f.enabled ? '' : ' · hidden from the library')}</div></div>
      <div class="btns">
        <label class="check lf-show"><input type="checkbox" data-lf="toggle" data-i="${i}"${f.enabled ? ' checked' : ''}> Show</label>
        <button type="button" data-lf="rescan" data-i="${i}" title="Look for new videos and pictures in this folder">Rescan</button>
        <button type="button" data-lf="remove" data-i="${i}" class="danger" title="Take it out of the library (the files are not deleted)">Remove</button>
      </div></div>`).join('')
    : '<div class="sub">No folders in the library yet — add one below.</div>';
}
$('#libFoldersBox').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-lf]'); if (!b) return;
  const f = LBF[+b.dataset.i]; if (!f) return;
  if (b.dataset.lf === 'rescan') { await q('rescan', { root: f.root }, { okMsg: `Rescanning “${f.name}”…` }); loadLibrary(); }
  if (b.dataset.lf === 'remove') {
    if (!(await confirmBox({ message: `Take “${f.name}” out of the library?`, ok: 'Remove', danger: true, detail: 'The files are not deleted — only this list changes.' }))) return;
    await q('folderRemove', { root: f.root }, true); loadLibrary();
  }
});
$('#libFoldersBox').addEventListener('change', async (e) => {
  const c = e.target.closest('input[data-lf="toggle"]'); if (!c) return;
  const f = LBF[+c.dataset.i]; if (!f) return;
  f.enabled = c.checked;
  await q('folderEnable', { root: f.root, enabled: c.checked }, true);
  loadLibrary();
});
$('#libAddBtn').onclick = async () => {
  addLibraryFolder(await pickFolder({ title: 'Add a folder to the library', ok: 'Add this folder',
    note: 'Choose a folder on the Pi, a pendrive or a NAS. Its videos and pictures (and those in its subfolders) appear in the library.' }));
};
$('#libRescanBtn').onclick = async () => { await q('rescan', {}, { okMsg: 'Rescanning all library folders…' }); loadLibrary(); };
$('#libUploadBtn').onclick = () => $('#uploadBtn').click();


// ================= SETTINGS › PHONE, TABLET AND COMPANION =================
// ================= SETTINGS › PHONE, TABLET AND COMPANION =================
// The page links (this page, the phone remote), the QR code and the remote key. Changing the key stops every
// old link and QR code (Companion and Stream Deck buttons too) — this page goes on with the new key by itself.
const qrCache = new Map();
async function qrSvg(text) {
  if (!qrCache.has(text)) { const r = await q('qr', { text }, true); if (!r.ok || !r.svg) return ''; qrCache.set(text, r.svg); }
  return qrCache.get(text);
}
function remoteUrls() {
  const r = SET.remote || {};
  const key = KEY;
  let urls = (Array.isArray(r.urls) ? r.urls : []).map((u) => {
    const url = typeof u === 'string' ? u : (u && u.url) || '';
    let host = ''; try { host = new URL(url).host; } catch {}
    return url ? { url, name: (u && u.name) || host, host } : null;
  }).filter(Boolean);
  if (!urls.length) urls = [{ url: `${location.origin}/?k=${encodeURIComponent(key)}`, name: location.host, host: location.host }];
  return { key, urls };
}
const withPath = (url, path) => { try { const u = new URL(url); u.pathname = path; return u.href; } catch { return url; } };
let remoteBigQR = false, remoteQRFor = 'phone';
async function showRemote() {
  const { key, urls } = remoteUrls();
  if ($('#remoteKeyEditRow').hidden) $('#remoteKey').textContent = key;
  const net = urls.find(u => u.url === S.remoteNet || u.host === S.remoteNet) || urls[0];
  const page = net.url, phone = withPath(page, '/phone/');
  let apiNext = withPath(page, '/api/next');
  const host = (() => { try { return new URL(page).hostname; } catch { return location.hostname; } })();
  const qrText = remoteQRFor === 'phone' ? phone : page;
  const svgText = await qrSvg(qrText);
  $('#remoteLinks').innerHTML = `
    <div class="rl rq-title"><b>Phone / tablet on the same network</b></div>
    <div class="rq-card${remoteBigQR ? ' big' : ''}">
      <button class="rq-qr" data-rq="size" title="${remoteBigQR ? 'Click for a smaller QR code' : 'Click for a bigger QR code'}">${svgText || ''}</button>
      <div class="rq-side">
        <div class="rq-hint">Scan with the phone’s camera</div>
        <span class="seg yt-seg rq-seg"><button data-rq="for-phone" class="${remoteQRFor === 'phone' ? 'on' : ''}">Phone remote</button><button data-rq="for-page" class="${remoteQRFor === 'page' ? 'on' : ''}">Full page</button></span>
        <code>${esc(qrText)}</code>
        ${urls.length > 1
          ? `<label class="rq-net">Network <select id="remoteNet">${urls.map(u => `<option value="${esc(u.url)}"${u === net ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`
          : `<div class="rq-net">Address: ${esc(net.host || net.name)}</div>`}
        <div class="rq-btns"><button data-rq="copy">Copy link</button><button data-rq="size">${remoteBigQR ? 'Smaller QR' : 'Bigger QR'}</button></div>
      </div>
    </div>
    <div class="rq-links">
      <div class="rq-link"><b>This page (PC, tablet)</b><a href="${esc(page)}" target="_blank" rel="noopener">${esc(page)}</a></div>
      <div class="rq-link"><b>Phone remote</b><a href="${esc(phone)}" target="_blank" rel="noopener">${esc(phone)}</a></div>
      <div class="rq-link"><b>Companion (Stream Deck)</b>Companion runs on this Pi too: open <a href="http://${esc(host)}:8000/" target="_blank" rel="noopener">http://${esc(host)}:8000</a>,
        use a “Generic HTTP” button (Companion has no BK (Pi) Player module — only simple web commands). Example, with the remote key in the address:<code>${esc(apiNext)}</code>
        <span class="sub">Replace <i>next</i> with playpause, prev, stop, black, volup, voldown, mute, loop, shuffle, stopafter, tvblank, tvauto or queue.</span></div>
    </div>`;
}
$('#remoteInfo').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-rq]'); if (!b) return;
  const a = b.dataset.rq;
  if (a === 'size') { remoteBigQR = !remoteBigQR; showRemote(); }
  if (a === 'for-phone' || a === 'for-page') { remoteQRFor = a.slice(4); showRemote(); }
  if (a === 'copy') {
    const { urls } = remoteUrls();
    const net = urls.find(u => u.url === S.remoteNet || u.host === S.remoteNet) || urls[0];
    const link = remoteQRFor === 'phone' ? withPath(net.url, '/phone/') : net.url;
    toast((await copyText(link)) ? 'Link copied — paste it on the phone, or scan the QR code' : 'Couldn’t copy — select the link and copy it');
  }
});
$('#remoteInfo').addEventListener('change', (e) => { if (e.target.id === 'remoteNet') { S.remoteNet = e.target.value; save(); showRemote(); } });
// ---- your own remote key ----
const KEY_NOTE = '4 to 20 letters or numbers. Saving a new key stops all old links and QR codes (Companion and Stream Deck buttons too) — scan the new QR code on each phone.';
function keyEditing(on) {
  $('#remoteKeyView').hidden = on; $('#remoteKeyEditRow').hidden = !on;
  const note = $('#remoteKeyNote'); note.hidden = !on; note.textContent = KEY_NOTE; note.classList.remove('warn');
  if (on) { const i = $('#remoteKeyInput'); i.value = SET.remote?.key || KEY; setTimeout(() => { i.focus(); i.select(); }, 30); }
}
async function changeKey(params) {
  const r = await q('remoteKey', params, true);
  if (!r.ok || !r.key) return r;
  rememberKey(r.key);                     // this page goes on with the new key
  SET.remote = { ...(SET.remote || {}), key: r.key, urls: r.urls || SET.remote?.urls || [] };
  qrCache.clear();
  connect();
  showRemote();
  return r;
}
async function saveKey() {
  const v = $('#remoteKeyInput').value.trim(), note = $('#remoteKeyNote');
  const bad = (msg) => { note.textContent = msg; note.classList.add('warn'); $('#remoteKeyInput').focus(); };
  if (!/^[A-Za-z0-9]{4,20}$/.test(v)) return bad('Use 4 to 20 letters or numbers (no spaces or other signs).');
  if (v === (SET.remote?.key || KEY)) { keyEditing(false); return; }
  const r = await changeKey({ key: v });
  if (!r.ok) return bad(r.error || 'Couldn’t change the key');
  keyEditing(false);
  toast('Remote key saved — scan the new QR code on each phone');
}
$('#remoteKeyEdit').onclick = () => keyEditing(true);
$('#remoteKeyCancel').onclick = () => keyEditing(false);
$('#remoteKeySave').onclick = saveKey;
$('#remoteKeyInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveKey(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keyEditing(false); }   // don't close Settings
});
$('#remoteNewKey').onclick = async () => {
  const sure = await confirmBox({ message: 'Make a new random remote key?', ok: 'New key',
    detail: 'All old links and QR codes stop working (Companion and Stream Deck buttons too). This page goes on with the new key; scan the new QR code on each phone.' });
  if (!sure) return;
  const r = await changeKey({ newKey: true });
  if (r.ok) toast('New remote key — scan the new QR code on each phone');
  else toast(r.error || 'Couldn’t change the key', true);
};
// the "key changed" page: try a key typed by hand
async function tryKey() {
  const v = $('#kgKey').value.trim(); if (!v) return;
  const r = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': v } }).catch(() => null);
  if (!r) { toast('Not connected to the Pi', true); return; }
  if (r.status === 403) { toast('That key doesn’t work', true); $('#kgKey').select(); return; }
  rememberKey(v);
  location.reload();
}
$('#kgTry').onclick = tryKey;
$('#kgKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryKey(); });

// ================= SETTINGS › PENDRIVES AND NAS, THIS PI =================
let STO = null;
// ================= SETTINGS › PENDRIVES AND NAS =================
const loadStorage = loader(async () => {
  seen.sv = ST.sv;
  const r = await q('storage', {}, true);
  if (!r.ok) { if (!STO) for (const id of ['storageLocal', 'storageDrives', 'storageNas']) document.getElementById(id).textContent = 'Couldn’t read storage on the Pi.'; return; }
  STO = r;
  renderStorage();
});
const spaceText = (free, size) => (size ? `${fmtBytes(free)} free of ${fmtBytes(size)}` : free ? `${fmtBytes(free)} free` : '');
function renderStorage() {
  const r = STO || {};
  const libBtn = (p) => p && feat('video') && !inLibrary(p) ? `<button data-st="lib" data-p="${esc(p)}" title="Add this place to the library">Add to library</button>` : '';
  const nasParts = [];
  $('#storageLocal').replaceChildren();
  if (r.music) {
    $('#storageLocal').innerHTML = `<div class="pi-item"><i data-icon="video">${svg('video')}</i><div class="t"><div>Pi videos folder</div>
      <div class="sub">${esc(r.music.path || '')}${r.music.size || r.music.free ? ' · ' + spaceText(r.music.free, r.music.size) : ''}</div></div>
      <div class="btns">${libBtn(r.music.path)}</div></div>`;
  }
  const drives = r.drives || [];
  $('#storageDrives').innerHTML = drives.length ? drives.map(d => `<div class="pi-item"><i data-icon="usb">${svg('usb')}</i><div class="t"><div>${esc(d.label || d.name || folderName(d.path))}</div>
      <div class="sub">${esc(d.path || '')}${d.fs ? ' · ' + esc(d.fs) : ''}${d.size || d.free ? ' · ' + spaceText(d.free, d.size) : ''}</div></div>
      <div class="btns">${libBtn(d.path)}<button data-st="eject" data-p="${esc(d.path)}" data-n="${esc(d.label || d.name || '')}" title="Stop using it, so it can be unplugged safely">${icon('eject')} Safely remove</button></div></div>`).join('')
    : `<div class="sub">No pendrive connected. Plug one into the Pi — it shows up here by itself.</div>`;
  const nas = r.nas || [];
  nasParts.push(nas.length ? nas.map(n => `<div class="pi-item ${n.connected ? '' : 'bad'}"><i data-icon="nas">${svg('nas')}</i><div class="t"><div>${esc(n.name || n.share || n.host)}</div>
      <div class="sub">${esc(n.type === 'nfs' ? `${n.host}:${n.share}` : `//${n.host}/${n.share}`)} · ${String(n.type || 'smb').toUpperCase()}${n.guest ? ' · guest' : n.user ? ' · ' + esc(n.user) : ''}</div>
      <div class="sub">${n.connected ? '<span class="ok">Connected</span>' + (n.path ? ' · ' + esc(n.path) : '') : `<span class="err">Not connected${n.error ? ': ' + esc(n.error) : ''}</span>`}</div></div>
      <div class="btns">${n.connected ? libBtn(n.path) : `<button data-st="retry" data-id="${esc(n.id)}">Retry</button>`}<button data-st="nasrm" data-id="${esc(n.id)}" data-n="${esc(n.name || n.host)}">Remove</button></div></div>`).join('')
    : `<div class="sub">No NAS added yet — add one below.</div>`);
  if (r.pending && r.pending.count) {
    nasParts.push(`<div class="pi-warn">${r.pending.count} file${r.pending.count === 1 ? '' : 's'}${r.pending.bytes ? ` (${fmtBytes(r.pending.bytes)})` : ''} waiting on the Pi to move to the NAS — they move by themselves when the NAS can be reached.</div>`);
  }
  $('#storageNas').innerHTML = nasParts.join('');
}
$('#storageMenu').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-st]'); if (!b) return;
  const a = b.dataset.st;
  if (a === 'lib') { await addLibraryFolder(b.dataset.p); renderStorage(); }
  if (a === 'eject') { b.disabled = true; const r = await q('driveEject', { path: b.dataset.p }, { okMsg: `“${b.dataset.n || 'The pendrive'}” can be unplugged now` }); b.disabled = false; if (r.ok) loadStorage(); }
  if (a === 'retry') { b.disabled = true; await q('nasRetry', { id: b.dataset.id }, { okMsg: 'Trying to connect again…' }); loadStorage(); }
  if (a === 'nasrm') {
    const sure = await confirmBox({ message: `Disconnect and forget “${b.dataset.n}”?`, ok: 'Remove', danger: true,
      detail: 'Its folders leave the library and its saved password is deleted from the Pi. The files on the NAS are not touched.' });
    if (!sure) return;
    const r = await q('nasRemove', { id: b.dataset.id }, { okMsg: `“${b.dataset.n}” removed` });
    if (r.ok) loadStorage();
  }
});
// ---- add a NAS ----
let nasType = 'smb';
function syncNasForm() {
  $('#nasForm').classList.toggle('nfs', nasType === 'nfs');
  $('#nasForm').classList.toggle('guest', $('#nasGuest').checked);
  $('#nasUser').disabled = $('#nasPass').disabled = $('#nasGuest').checked;
  $('#nasType').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === nasType));
}
$('#nasType').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { nasType = b.dataset.v; syncNasForm(); } });
$('#nasGuest').addEventListener('change', syncNasForm);
$('#nasFind').onclick = async () => {
  const b = $('#nasFind'); b.disabled = true; $('#nasFindNote').textContent = 'Looking…';
  const r = await q('nasDiscover', {}, true);
  b.disabled = false;
  const items = r.ok ? (r.items || []) : [];
  $('#nasFindNote').textContent = !r.ok ? (r.error || 'Couldn’t look on the network') : items.length ? `Found ${items.length} — click one` : 'Nothing found — type the address below';
  $('#nasFound').hidden = !items.length;
  $('#nasFound').innerHTML = items.map((it, i) => `<button data-i="${i}" title="${esc(it.host)}">${esc(it.name || it.host)}${it.name && it.name !== it.host ? `<small>${esc(it.host)}</small>` : ''}</button>`).join('');
  $('#nasFound').onclick = (e) => {
    const x = e.target.closest('[data-i]'); if (!x) return;
    const it = items[+x.dataset.i];
    $('#nasHost').value = it.host;
    if (it.kind === 'nfs') { nasType = 'nfs'; syncNasForm(); } else if (it.kind === 'smb') { nasType = 'smb'; syncNasForm(); }
    if (!$('#nasName').value) $('#nasName').value = it.name || '';
    $('#nasShare').focus();
  };
};
$('#nasListShares').onclick = async () => {
  const host = $('#nasHost').value.trim();
  if (!host) { toast('Type the address of the NAS first'); $('#nasHost').focus(); return; }
  const guest = $('#nasGuest').checked;
  const p = { host, guest };
  if (!guest && nasType === 'smb') { p.user = $('#nasUser').value.trim(); p.password = $('#nasPass').value; }
  const b = $('#nasListShares'); b.disabled = true;
  const r = await q('nasShares', p, true);
  b.disabled = false;
  const items = r.ok ? (r.items || []) : [];
  if (!r.ok) toast(r.error || 'Couldn’t ask the NAS for its shares', true);
  else if (!items.length) toast('The NAS shows no shares — type the share name');
  $('#nasShareList').hidden = !items.length;
  $('#nasShareList').innerHTML = items.map((s, i) => `<button data-i="${i}" title="${esc(s.comment || '')}">${esc(s.name)}${s.comment ? `<small>${esc(s.comment)}</small>` : ''}</button>`).join('');
  $('#nasShareList').onclick = (e) => { const x = e.target.closest('[data-i]'); if (x) { $('#nasShare').value = items[+x.dataset.i].name; } };
};
$('#nasAddBtn').onclick = async () => {
  const host = $('#nasHost').value.trim(), share = $('#nasShare').value.trim().replace(/^[\\/]+/, '');
  if (!host) { toast('Type the address of the NAS'); $('#nasHost').focus(); return; }
  if (!share) { toast('Type the name of the share (or press “List shares”)'); $('#nasShare').focus(); return; }
  const guest = $('#nasGuest').checked;
  const p = { type: nasType, host, share, name: $('#nasName').value.trim() || undefined, addToLibrary: $('#nasLib').checked };
  if (nasType === 'smb') {
    p.guest = guest;
    if (!guest) { p.user = $('#nasUser').value.trim(); p.password = $('#nasPass').value; }
  }
  const b = $('#nasAddBtn'); b.disabled = true; b.textContent = 'Connecting…';
  const r = await q('nasAdd', p, { okMsg: `Connected to ${share} on ${host}` });
  b.disabled = false; b.textContent = 'Connect';
  $('#nasPass').value = '';                       // never kept in the page
  if (r.ok) {
    ['#nasHost', '#nasShare', '#nasUser', '#nasName'].forEach(s => { $(s).value = ''; });
    $('#nasFound').hidden = $('#nasShareList').hidden = true;
    $('#nasFindNote').textContent = '';
    loadStorage(); loadLibrary();
  }
};
syncNasForm();

// ================= SETTINGS › THIS PI =================
let SYS = null;
async function loadSystem() {
  const r = await q('system', {}, true);
  if (!r.ok) { if (!SYS) $('#piBox').innerHTML = `<div class="sub">Couldn’t read the Pi’s details.</div>`; return; }
  SYS = r;
  // the Pi's own addresses: the links and the QR code of Settings › Phone and tablet are made from them
  if (Array.isArray(r.urls) && String(r.urls) !== String(SET.remote?.urls)) { SET.remote = { ...(SET.remote || {}), urls: r.urls }; showRemote(); }
  renderSystem();
}
function upTime(s) {
  s = +s || 0; const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} day${d === 1 ? '' : 's'} ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
function renderSystem() {
  const r = SYS || {}, u = r.update || {};
  const facts = [
    ['Version', `BK (Pi) Player ${esc(r.version || '')}${u.available && u.latest ? ` — <b>${esc(u.latest)} is available</b>` : u.checked ? ' — the newest version' : ''}`],
    ['Name', `<span class="pi-name"><input id="piName" maxlength="40" spellcheck="false" value="${esc(r.playerName || '')}" placeholder="${esc(r.hostname || '')}" aria-label="This player’s name" title="This player’s own name — at the top of the page, in the browser tab and on the audio player"><button type="button" id="piNameSave">Save</button></span>
      <span class="sub pi-name-note">Empty: the Pi’s network name${r.hostname ? ` (${esc(r.hostname)})` : ''}. Shown at the top of the page, in the browser tab and on the audio player — to tell the players on one network apart.</span>`],
    ['Address', esc((r.ips || []).join(', '))],
    r.temp !== undefined && r.temp !== null && ['Temperature', `${esc(Math.round(+r.temp))} °C${+r.temp >= 80 ? ' — <span class="err">very hot</span>' : ''}`],
    r.memory && ['Memory', spaceText(r.memory.free, r.memory.total)],
    r.disk && ['Memory card', spaceText(r.disk.free, r.disk.size)],
    r.uptime && ['Running for', upTime(r.uptime)],
    ...clockFacts(r.clock),
    (r.mpv || r.node) && ['Programs', [r.mpv && 'mpv ' + esc(r.mpv), r.node && 'Node.js ' + esc(r.node)].filter(Boolean).join(' · ')],
  ].filter(Boolean);
  $('#piBox').innerHTML = `<div class="pi-facts">${facts.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;
  tickPiClock();
  // no internet time: the clock can be set from this device
  $('#piTimeSet').hidden = !(r.clock && r.clock.available && !r.clock.synced);
  $('#piInstallBtn').hidden = !u.available;
  $('#piInstallBtn').textContent = u.latest ? `Install ${u.latest}` : 'Install update';
  const pill = $('#updateBtn');
  pill.hidden = !u.available;
  pill.textContent = u.latest ? `Update to ${u.latest}` : 'Update available';
  pill.title = `BK (Pi) Player ${u.latest || ''} is out for the Pi. Click to install it (the player restarts).`;
  $('#piAutoChk').checked = u.auto !== false;
  $('#piAutoNote').textContent = autoUpdateText(u);
}
// the line under "Update automatically": the last look, what it did, or what went wrong
function autoUpdateText(u) {
  const when = (t) => {
    const d = new Date(t), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
    const day = d.toDateString() === now.toDateString() ? 'today' : d.toDateString() === y.toDateString() ? 'yesterday' : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
    return `${day} at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  };
  if (u.auto === false) return 'Updates only when you press “Check for updates”';
  if (u.autoError) return `The last automatic update didn’t work: ${u.autoError}`;
  if (u.available) return `${u.latest} is ready — it installs by itself when nothing is playing`;
  const l = u.autoLast, bits = [u.checked ? `Last checked ${when(u.checked)} — the newest version` : 'Not checked yet — it checks a few minutes after the Pi starts, then every day'];
  if (l && l.ok) bits.push(`it updated itself to ${l.to} ${when(l.at)}`);
  return bits.join(' · ');
}
$('#piAutoChk').addEventListener('change', async (e) => {
  const r = await q('updateAuto', { on: e.target.checked }, true);
  if (!r.ok) { e.target.checked = !e.target.checked; toast(r.error || 'Couldn’t save', true); return; }
  toast(r.msg); loadSystem();
});
// ---- the Pi's date and time: shown live (the Pi's clock and time zone, not this computer's) ----
let piClockOff = 0, piClockTz = '', piClockTimer = null;
function clockFacts(c) {
  if (!c) return [];
  piClockOff = c.now - Date.now(); piClockTz = c.tz || '';
  const out = [['Date and time', `<span id="piClock" class="pi-clock"></span>${c.tz ? ` <span class="sub">${esc(c.tz)}<span id="piClockOff"></span></span>` : ''}`]];
  if (!c.available) return out;
  const last = c.lastSync ? new Date(c.lastSync).toLocaleString([], { timeZone: tzOk(c.tz), dateStyle: 'medium', timeStyle: 'short' }) : '';
  out.push(['Time sync', !c.ntp ? '<span class="err">Internet time is off</span> — press Sync time now'
    : c.synced ? `<span class="se-where pi">Synchronized</span> with internet time${c.server ? ` · ${esc(c.server)}` : ''}${last ? ` · last ${esc(last)}` : ''}`
    : c.manual ? '<span class="se-where wait">Set by hand</span> from a phone / computer (no internet time) — internet time takes over when the internet comes'
    : '<span class="se-where wait">Not synchronized</span> — is the internet connected? No internet: Set the time from this device'] );
  if (c.rtc && c.battery == null) {
    const chip = /ds1307|ds3231/i.test(c.rtcName || '') ? 'DS3231 / DS1307 (I2C)' : c.rtcName || 'Hardware clock';
    out.push(['Hardware clock', `${esc(chip)} - ${c.rtcOk ? 'time is set' : 'time unavailable or unset'}. Battery voltage unavailable.`]);
  } else if (c.rtc) out.push(['Clock battery', c.battery >= 1.5
    ? `${esc(c.battery.toFixed(2))} V — keeps the time while the Pi is off`
    : 'none — after a power cut the time comes from the internet']);
  return out;
}
function tzOk(tz) { try { if (tz) { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } } catch {} return undefined; }
// ---- this Pi's own name (This Pi › Name), shared with the audio player ----
async function savePlayerName() {
  const i = $('#piName'); if (!i) return;
  const r = await q('playerName', { name: i.value });
  if (r.ok) { ST.name = r.name; if (typeof showName === 'function') showName(); loadSystem(); }
}
$('#piBox').addEventListener('click', (e) => { if (e.target.closest('#piNameSave')) savePlayerName(); });
$('#piBox').addEventListener('keydown', (e) => { if (e.target.id === 'piName' && e.key === 'Enter') { e.preventDefault(); savePlayerName(); } });
$('#piBox').addEventListener('input', (e) => { if (e.target.id === 'piName') $('#piNameSave')?.classList.toggle('primary', e.target.value.trim() !== ((SYS && SYS.playerName) || '')); });

function tickPiClock() {
  clearInterval(piClockTimer);
  const show = () => {
    const el = $('#piClock'); if (!el) { clearInterval(piClockTimer); return; }
    if ($('#settingsModal').hidden) return;
    const d = new Date(Date.now() + piClockOff), tz = tzOk(piClockTz);
    el.textContent = d.toLocaleString([], { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const off = $('#piClockOff');
    if (off && tz) { try { const p = new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(d).find(x => x.type === 'timeZoneName'); off.textContent = p ? ` (${p.value.replace('GMT', 'UTC')})` : ''; } catch {} }
  };
  show(); piClockTimer = setInterval(show, 1000);
}
$('#piTimeCheck').onclick = async () => { await loadSystem(); toast('Read the Pi\'s date and time again'); };
// ---- no internet time: the Pi doesn't know today's date — set its clock from this computer / phone ----
// (a bar at the top while the Pi waits for the time; "Later" hides it on this page)
let clockLater = false, clockBarTimer = null;
const devTime = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
async function setPiTime(btn) {
  if (btn) btn.disabled = true;
  const r = await q('timeSet', { now: Date.now() });
  if (btn) btn.disabled = false;
  if (r.ok && !$('#settingsModal').hidden) loadSystem();
  if (r.ok && typeof loadPiClock === 'function') loadPiClock();
  return r;
}
function clockBar() {
  const bar = $('#clockBar'), show = !!ST.clockWait && !clockLater;
  bar.hidden = !show;
  if (!show) { clearInterval(clockBarTimer); clockBarTimer = null; return; }
  if (!bar.firstChild) {
    bar.innerHTML = `<span><b>The Pi doesn’t know today’s date</b> (no internet time) — the TV’s picture of the day needs it.</span>
      <span>This device: <b class="cb-time"></b></span><button class="cb-set">Set the Pi’s clock to this</button><button class="cb-later">Later</button>`;
  }
  const paint = () => { const t = bar.querySelector('.cb-time'); if (t) t.textContent = devTime(); };
  paint();
  if (!clockBarTimer) clockBarTimer = setInterval(paint, 5000);
}
$('#clockBar').addEventListener('click', (e) => {
  if (e.target.closest('.cb-later')) { clockLater = true; clockBar(); return; }
  const b = e.target.closest('.cb-set'); if (b) setPiTime(b);
});
// ---- the first remote key: every new player starts with the same one, so anyone on the network could use this player ----
// (the Pi says so with each state — keyFirst — until the key is changed; ✕ hides the strip for this visit only: nothing is
// kept, it is back the next time the page is loaded). The strip sits under the top bar on every screen, Home too.
const KEY_SECTION = 'Phone, tablet and Companion';          // (Settings: where the remote key is changed)
let keyBarOff = false;
function keyBar() {
  const bar = $('#keyBar'), show = !!ST.keyFirst && !keyBarOff;
  if (bar.hidden !== !show) bar.hidden = !show;
  if (show && !bar.firstChild) {
    bar.innerHTML = `<span><b>This player still has the remote key every new player starts with</b> — anyone on this network can use it. Change it in Settings › ${esc(KEY_SECTION)}.</span>
      <button type="button" class="kb-go">Change the remote key…</button><button type="button" class="kb-x" title="Hide this until the page is opened again" aria-label="Hide this">${icon('x')}</button>`;
  }
}
$('#keyBar').addEventListener('click', (e) => {
  if (e.target.closest('.kb-x')) { keyBarOff = true; keyBar(); return; }
  if (e.target.closest('.kb-go')) openSettings(KEY_SECTION);
});
$('#piTimeSet').onclick = () => setPiTime($('#piTimeSet'));
$('#piTimeSync').onclick = async () => {
  const b = $('#piTimeSync'); b.disabled = true; b.textContent = 'Syncing…';
  await q('timeSync', {});
  b.disabled = false; b.textContent = 'Sync time now';
  loadSystem();
};
$('#piCheckBtn').onclick = async () => {
  const b = $('#piCheckBtn'); b.disabled = true; b.textContent = 'Checking…';
  const r = await q('updateCheck', {}, true);
  b.disabled = false; b.textContent = 'Check for updates';
  if (!r.ok) { toast(`Couldn’t check for updates: ${r.error || 'failed'}`, true); return; }
  await loadSystem();
  const u = SYS?.update || {};
  if (!r.msg) toast(u.available ? `BK (Pi) Player ${u.latest || ''} is available` : 'This is the newest version');
  else toast(r.msg);
};
async function installUpdate() {
  const u = SYS?.update || {};
  const sure = await confirmBox({ message: `Install BK (Pi) Player ${u.latest || 'update'} on the Pi?`, ok: 'Install',
    detail: 'The player restarts and what is playing on the TV stops for a moment. Your queue, library and settings are kept. This page reconnects by itself.' });
  if (!sure) return;
  q('updateInstall', {}, { okMsg: 'Installing the update — the player restarts' });
}
$('#piInstallBtn').onclick = installUpdate;
$('#updateBtn').onclick = installUpdate;
$('#piRestartBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Restart the player?', ok: 'Restart', detail: 'What is playing on the TV stops for a moment; the queue and settings are kept. This page reconnects by itself.' }))) return;
  q('restartPlayer', {}, { okMsg: 'Restarting the player…' });
};
$('#piRebootBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Reboot the Pi?', ok: 'Reboot', danger: true, detail: 'The TV goes to the start screen and the Pi starts again — that takes about a minute. This page reconnects by itself.' }))) return;
  q('reboot', {}, { okMsg: 'The Pi is restarting…' });
};
$('#piShutdownBtn').onclick = async () => {
  if (!(await confirmBox({ message: 'Shut down the Pi?', ok: 'Shut down', danger: true,
    detail: 'The TV goes dark and the Pi switches off. To start it again, unplug its power and plug it back in. Wait until its green light stops blinking before you unplug it.' }))) return;
  q('shutdown', {}, { okMsg: 'The Pi is shutting down…' });
};

// ---- Settings › Network: the Pi's address — automatic (DHCP) or fixed (static) ----
// After Apply the Pi changes its address 3 s later; this page then opens at the new address, and that page
// tells the Pi to keep it. If nobody reaches the new address, the Pi goes back by itself after 3 minutes.
// One card per connection (cable, Wi-Fi): its address, router and DNS, Fixed / Automatic; "Change…" opens the form in it.
let NET = null, netSel = '', netMode = null, netKeepTried = false, netEdit = '';
const NET_SIZES = [[24, '/24 — 255.255.255.0 (most networks)'], [23, '/23 — 255.255.254.0'], [22, '/22 — 255.255.252.0'],
  [16, '/16 — 255.255.0.0'], [25, '/25 — 255.255.255.128'], [8, '/8 — 255.0.0.0']];
const NET_IC = {
  cable: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="3" width="12" height="9" rx="1.5"/><path d="M9.5 3v3M14.5 3v3M12 12v4"/><path d="M8 21v-2.5a4 4 0 0 1 8 0V21"/></svg>',
  wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.7 16a5 5 0 0 1 6.6 0"/><circle cx="12" cy="19.5" r="1.1" fill="currentColor"/></svg>',
};
const netIc = (k) => `<span class="net-ic">${NET_IC[k]}</span>`;
async function loadNet() {
  const r = await q('net', {}, true);
  if (!r.ok) return;
  NET = r; renderNet();
}
const netLabel = (k) => (k.kind === 'wifi' ? `Wi-Fi “${k.name.replace(/^netplan-wlan\d+-/, '')}”` : 'Cable') + ` (${k.device}) — ${k.now.address || 'no address'}`;
function renderNet() {
  const box = $('#netBox'); if (!box || !NET) return;
  if (!NET.available) { box.innerHTML = `<div class="sub">${esc(NET.why || 'Not available here')}</div>`; return; }
  if (!NET.conns.length) { box.innerHTML = '<div class="sub">No cable or Wi-Fi connection is up.</div>'; return; }
  if (!NET.conns.some(c => c.uuid === netSel)) { netSel = NET.conns[0].uuid; netMode = null; }
  if (netEdit && !NET.conns.some(c => c.uuid === netEdit)) netEdit = '';
  const p = NET.pending;
  // the connection to see / change (cable, a second cable, Wi-Fi), then its card
  const sel = NET.conns.find(c => c.uuid === netSel);
  box.innerHTML = (p ? `<div class="net-pending">${icon('clock')}<span>Trying the new address${p.address ? ' ' + esc(p.address) : ''}: it goes back by itself in about ${Math.max(1, Math.ceil(p.left / 60))} min, unless the page is opened at the new address.</span></div>` : '') +
    `<label class="net-conn">Connection <select id="netConn">${NET.conns.map(c => `<option value="${esc(c.uuid)}"${c === sel ? ' selected' : ''}>${esc(netLabel(c))}</option>`).join('')}</select></label>` +
    netCard(sel);
}
$('#netBox').addEventListener('change', (e) => {
  if (e.target.id !== 'netConn') return;
  netSel = e.target.value; if (netEdit) netEdit = netSel; netMode = null; renderNet();
});
function netCard(c) {
  const fixed = c.method === 'manual', editing = netEdit === c.uuid;
  const title = c.kind === 'wifi' ? `Wi-Fi “${esc(c.name.replace(/^netplan-wlan\d+-/, ''))}”` : 'Cable';
  return `<div class="net-card${editing ? ' editing' : ''}">
    <div class="net-card-h">${netIc(c.kind === 'wifi' ? 'wifi' : 'cable')}<b>${title}</b><span class="net-dev">${esc(c.device)}</span>
      <span class="net-badge${fixed ? ' fixed' : ''}">${fixed ? 'Fixed address' : 'Automatic'}</span></div>
    <div class="net-card-b">
      <div class="net-card-t"><div class="net-addr">${c.now.address ? `${esc(c.now.address)}<small> /${c.now.prefix}</small>` : '<span class="net-none">no address</span>'}</div>
        <div class="net-sub">router ${esc(c.now.gateway || '—')} · DNS ${esc(c.now.dns.join(', ') || '—')}</div></div>
      ${editing ? '' : `<button type="button" data-netedit="${esc(c.uuid)}">Change…</button>`}
    </div>
    ${editing ? netForm(c) : ''}
  </div>`;
}
function netForm(c) {
  const mode = netMode || c.method;
  const saved = c.saved.addresses.split(',')[0].trim();
  const pre = c.method === 'manual' && saved
    ? { address: saved.split('/')[0], prefix: +saved.split('/')[1] || 24, gateway: c.saved.gateway, dns: c.saved.dns.split(',').map(s => s.trim()).filter(Boolean).join(', ') }
    : { address: c.now.address, prefix: c.now.prefix || 24, gateway: c.now.gateway, dns: c.now.dns.join(', ') };
  const sizes = NET_SIZES.some(s => s[0] === pre.prefix) ? NET_SIZES : [[pre.prefix, `/${pre.prefix}`], ...NET_SIZES];
  return `<div class="net-edit">
    <span class="seg yt-seg" id="netMode"><button data-m="auto" class="${mode === 'auto' ? 'on' : ''}">Automatic (DHCP)</button><button data-m="manual" class="${mode === 'manual' ? 'on' : ''}">Fixed address (static)</button></span>
    <div class="net-fields" id="netFields"${mode === 'manual' ? '' : ' hidden'}>
      <div class="net-grid">
        <label>Address<input id="netAddr" type="text" inputmode="decimal" value="${esc(pre.address)}" placeholder="e.g. 192.168.1.50" spellcheck="false" autocomplete="off"></label>
        <label>Network size<select id="netPrefix">${sizes.map(([n, l]) => `<option value="${n}"${n === pre.prefix ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Router (gateway)<input id="netGw" type="text" inputmode="decimal" value="${esc(pre.gateway)}" placeholder="e.g. 192.168.1.1" spellcheck="false" autocomplete="off"></label>
        <label>DNS<input id="netDns" type="text" value="${esc(pre.dns)}" placeholder="the router, or 8.8.8.8" spellcheck="false" autocomplete="off"></label>
      </div>
      <div class="net-hint">Pick an address outside the range the router hands out (or reserve it in the router).</div>
    </div>
    <div class="net-hint" id="netAutoHint"${mode === 'manual' ? ' hidden' : ''}>The router gives the address. If it changes, the TV screen shows the new one.</div>
    <div class="net-actions"><span class="net-hint">Not reachable at the new address within 3 minutes: the Pi goes back by itself.</span>
      <button type="button" id="netCancel">Cancel</button><button type="button" id="netApply" class="primary">Apply</button></div>
  </div>`;
}
$('#netBox').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-netedit]');
  if (ed) { netEdit = netSel = ed.dataset.netedit; netMode = null; renderNet(); setTimeout(() => $('#netBox .net-edit')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30); return; }
  if (e.target.closest('#netCancel')) { netEdit = ''; netMode = null; renderNet(); return; }
  const m = e.target.closest('#netMode [data-m]');
  if (m) {
    netMode = m.dataset.m;
    $('#netMode').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === m));
    $('#netFields').hidden = netMode !== 'manual';
    $('#netAutoHint').hidden = netMode === 'manual';
    return;
  }
  if (!e.target.closest('#netApply') || !NET) return;
  const c = NET.conns.find(k => k.uuid === netSel); if (!c) return;
  const mode = netMode || c.method;
  const body = mode === 'manual'
    ? { uuid: c.uuid, method: 'manual', address: $('#netAddr').value.trim(), prefix: +$('#netPrefix').value, gateway: $('#netGw').value.trim(), dns: $('#netDns').value }
    : { uuid: c.uuid, method: 'auto' };
  if (mode === 'auto' && c.method === 'auto') { toast('It is already automatic (DHCP)'); return; }
  if (mode === 'manual' && c.method === 'manual' && body.address === c.now.address && body.gateway === c.now.gateway && body.prefix === c.now.prefix
    && body.dns.split(/[\s,;]+/).filter(Boolean).join() === c.now.dns.join()) { toast('Nothing changed'); return; }
  const sure = await confirmBox({
    message: mode === 'manual' ? `Give the Pi the fixed address ${body.address}?` : 'Let the router give the Pi its address (automatic)?',
    detail: mode === 'manual'
      ? `${netLabel(c)}. The connection drops for a moment, then this page opens at ${body.address}. If the Pi can't be reached there, it goes back to the old settings by itself after 3 minutes.`
      : `${netLabel(c)}. The connection drops for a moment. This page waits for the Pi at ${c.now.address}; if the router gives it a new address, the TV screen shows the new one (and the router’s list of devices has it). If the router gives no address, the Pi goes back to the old settings by itself after 3 minutes.`,
    ok: 'Apply',
  });
  if (!sure) return;
  const r = await q('netSet', body);
  if (!r.ok) return;
  // wait until the Pi answers at the new address, then open the page there (it keeps the new settings);
  // never answering: say so — the Pi goes back by itself
  const url = r.goTo + '?k=' + encodeURIComponent(KEY), old = location.href;
  const started = Date.now();
  const show = (txt) => { $('#netBox').innerHTML = `<div class="net-pending">${icon('clock')}<span>${txt}</span></div>`; };
  const probe = () => fetch(r.goTo + 'icon.png?t=' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(2500) }).then(() => true, () => false);
  const step = async () => {
    const s = Math.round((Date.now() - started) / 1000);
    if (s > 4 && await probe()) { show(`The Pi answers at <a href="${esc(url)}">${esc(r.goTo)}</a> — opening it…`); setTimeout(() => { location.href = url; }, 800); return; }
    // automatic: no answer at the old address — the router has probably given the Pi a new one (kept by itself);
    // this page goes on waiting in case it comes back (no address from the router: the old settings come back)
    if (mode === 'auto' && s >= 40) {
      if (s >= 240) { show(`The Pi did not come back at <b>${esc(r.goTo)}</b>. Find its new address on the TV screen or in the router’s list of devices, and open <b>http://NEW-ADDRESS:${esc(location.port || 80)}/</b>.`); return; }
      show(`The Pi has not come back at <a href="${esc(url)}">${esc(r.goTo)}</a> (${s} s) — the router has probably given it a new address.<br>The TV screen shows the new address for a minute (when the TV screen is on), or look in the router’s list of devices. This page keeps waiting here.`);
      setTimeout(step, 3000);
      return;
    }
    if (s >= 150) {
      show(`The Pi did not answer at <b>${esc(r.goTo)}</b>. It goes back to its old settings by itself within a minute — then open <a href="${esc(old)}">the old address</a> again.<br>Is that address free, and in the router's network?`);
      return;
    }
    show(`Changing the Pi's address… waiting for it to answer at <a href="${esc(url)}">${esc(r.goTo)}</a> (${s} s).<br>If it never does, the Pi goes back to its old settings by itself after 3 minutes.`);
    setTimeout(step, 2000);
  };
  step();
});
// this page was opened at the Pi's new address: keep the new settings
function netKeepCheck() {
  const p = ST.netPending;
  if (!p || netKeepTried) return;
  if (p.method !== 'auto' && location.hostname !== p.address) return;
  netKeepTried = true;
  setTimeout(async () => {
    const r = await q('netKeep', { host: location.hostname }, true);
    if (r.ok && r.kept) { toast(r.msg); if (!$('#settingsModal').hidden) loadNet(); }
    else netKeepTried = false;                       // too early (the change hasn't happened yet): next state
  }, 2500);
}

// ---- Settings › Network › Wi-Fi: on / off (with the country), search, join (also a hidden network), forget ----
let WIFI = null, WSCAN = null, wifiJoin = null, wifiBusy = '', wifiUpping = '', wifiSavedOpen = true, wifiFormFor = null;
const loadWifi = loader(async () => { const r = await q('wifi', {}, true); if (r.ok) { WIFI = r; renderWifi(); } window.loadHotspot?.(); });   // (the Phone hotspot card, web/hotspot.js, follows the Wi-Fi card)
// Wi-Fi changes by itself for a while (just turned on: it joins a saved network): read it again a few times
// (not while a network is being joined: its form — the password being typed — would be drawn again)
function wifiFollow() { for (const ms of [4000, 10000, 20000]) setTimeout(() => { if (!$('#settingsModal').hidden && !wifiBusy && !wifiJoin) loadWifi(); }, ms); }
const wifiSec = (s) => (!s ? 'open' : /WPA3|SAE/.test(s) && !/WPA2|WPA1|WPA /.test(s + ' ') ? 'sae' : 'wpa');
const wifiBars = (sig) => `<span class="wifi-bars" title="Signal ${sig}%">${[25, 50, 75].map((t, i) => `<i class="b${i}${sig >= t ? ' on' : ''}"></i>`).join('')}<i class="b3${sig >= 90 ? ' on' : ''}"></i></span>`;
const countryOpts = (list, sel) => list.map(c => `<option value="${c.code}"${c.code === sel ? ' selected' : ''}>${esc(c.name)} (${c.code})</option>`).join('');
// this page reaches the Pi over its Wi-Fi: changing Wi-Fi may cut it off
const pageOverWifi = () => !!(NET && NET.conns && NET.conns.some(c => c.kind === 'wifi' && c.now.address === location.hostname));
function renderWifi() {
  const w = WIFI, box = $('#wifiBox'); if (!w || !box) return;
  if (!w.available) { box.innerHTML = `<div class="sub">${esc(w.why || 'Not available here')}</div>`; return; }
  // the Wi-Fi card: on / off, the network it is on, search, join, saved networks
  const head = (on) => `<div class="net-card-h">${netIc('wifi')}<b>Wi-Fi networks</b><span class="net-badge${on ? ' fixed' : ''}">${on ? 'On' : 'Off'}</span></div>`;
  if (!w.radio) {
    box.innerHTML = `<div class="net-card">${head(false)}
      <div class="net-card-b wifi-off">
        <label class="net-country">Country <select id="wifiCountry">${w.country ? '' : '<option value="">Choose the country…</option>'}${countryOpts(w.countries || [], w.country || w.guess)}</select></label>
        <button id="wifiOn" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiBusy || 'Turn Wi-Fi on'}</button>
      </div>
      <div class="net-hint">Wi-Fi stays off until the country is set (each country has its own radio rules).</div></div>`;
    return;
  }
  const cur = w.current, nets = WSCAN && WSCAN.networks;
  const join = wifiJoin;
  const joinForm = join ? `
    <div class="wifi-join">
      <div class="set-row"><b>${join.hidden ? 'Add a hidden network' : `Join “${esc(join.ssid)}”`}</b></div>
      ${join.hidden ? `<label class="set-row">Network name (SSID) <input id="wifiSsid" type="text" maxlength="32" spellcheck="false" autocomplete="off" value="${esc(join.ssid || '')}"></label>
        <label class="set-row">Security <select id="wifiSecSel">${[['wpa', 'WPA / WPA2 Personal'], ['sae', 'WPA3 Personal'], ['open', 'None (open network)']].map(([v, l]) => `<option value="${v}"${v === join.security ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
      ${join.security !== 'open' ? `<label class="set-row">Password <input id="wifiPass" type="password" maxlength="64" autocomplete="new-password" spellcheck="false"></label>
        <label class="set-row check"><input type="checkbox" id="wifiShowPass"> Show the password</label>` : ''}
      <div class="set-row inline"><button id="wifiJoinGo" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiBusy || 'Connect'}</button><button id="wifiJoinCancel"${wifiBusy ? ' disabled' : ''}>Cancel</button></div>
      <div class="set-note">The password is sent to the Pi only and kept there in a file only the system can read; it is never shown or sent back to a page.${pageOverWifi() ? ' <b>This page reaches the Pi over Wi-Fi</b>: if the Pi changes network, open it again at its new address.' : ''}</div>
    </div>` : '';
  const list = !nets ? '' : !nets.length ? '<div class="sub">No Wi-Fi networks found.</div>' : nets.map((n, i) => `
    <div class="row wifi-row${n.current ? ' cur' : ''}">${wifiBars(n.signal)}<div class="t"><div>${esc(n.ssid)}${n.secure ? ' <span class="wifi-lock" title="Needs a password">🔒</span>' : ''}</div>
      <div class="sub">${n.current ? '<span class="se-where pi">connected</span> · ' : ''}${esc(n.security || 'open')} · ${n.band} · ${n.signal}%</div></div>
      ${n.current ? '' : `<button data-wjoin="${i}">Connect</button>`}</div>`).join('');
  const saved = (w.saved || []).map((s, i) => `<div class="row wifi-row${s.active ? ' cur' : ''}"><div class="t"><div>${esc(s.ssid)}${s.hidden ? ' <span class="sub">(hidden)</span>' : ''}</div>
      <div class="sub">${s.active ? '<span class="se-where pi">connected</span>' : 'saved — joins by itself when in reach'}</div></div>
      ${s.active ? '' : `<button data-wup="${i}" class="primary"${wifiBusy ? ' disabled' : ''}>${wifiUpping === s.uuid ? 'Connecting…' : 'Connect'}</button>`}
      <button data-wforget="${i}" class="danger"${wifiUpping === s.uuid ? ' disabled' : ''}>Forget</button></div>`).join('');
  // the join form drawn again (Wi-Fi was read again, a search ended, Connect pressed): what is typed in it stays, and the typing place
  const a0 = document.activeElement;
  const typed = join && join === wifiFormFor ? { ssid: $('#wifiSsid')?.value, pass: $('#wifiPass')?.value, show: !!$('#wifiShowPass')?.checked,
    at: a0 && ['wifiSsid', 'wifiPass'].includes(a0.id) ? a0.id : '', s: a0 && a0.selectionStart, e: a0 && a0.selectionEnd } : null;
  box.innerHTML = `<div class="net-card">${head(true)}
    <div class="net-card-b">
      <div class="net-card-t">${cur ? `<div class="net-addr wifi-now">${wifiBars(cur.signal)} ${esc(cur.ssid)}</div><div class="net-sub">connected · signal ${cur.signal}%</div>`
        : '<div class="net-addr"><span class="net-none">not connected</span></div>'}</div>
    </div>
    <div class="net-actions left">
      <button id="wifiScanBtn" class="primary"${wifiBusy === 'Looking…' ? ' disabled' : ''}>${wifiBusy === 'Looking…' ? 'Looking…' : 'Search for networks'}</button>
      <button id="wifiHiddenBtn">Add a hidden network…</button>
      <button id="wifiOffBtn" class="link-btn">Turn Wi-Fi off</button>
    </div>
    ${join && join.hidden ? joinForm : ''}
    ${list ? `<div class="wifi-list">${list}</div>` : ''}
    ${join && !join.hidden ? joinForm : ''}
    ${saved ? `<details class="bk-list"${wifiSavedOpen ? ' open' : ''}><summary>Saved Wi-Fi networks (${w.saved.length})</summary>${saved}</details>` : ''}</div>`;
  const det = box.querySelector('details'); if (det) det.addEventListener('toggle', () => { wifiSavedOpen = det.open; });
  wifiFormFor = join;
  if (typed) {
    if (typed.ssid !== undefined && $('#wifiSsid')) $('#wifiSsid').value = typed.ssid;
    if (typed.pass !== undefined && $('#wifiPass')) { $('#wifiPass').value = typed.pass; if (typed.show) { $('#wifiShowPass').checked = true; $('#wifiPass').type = 'text'; } }
  }
  const a = typed && typed.at && document.getElementById(typed.at);
  if (a) { a.focus(); try { a.setSelectionRange(typed.s, typed.e); } catch {} }
  else if (join) setTimeout(() => (($('#wifiSsid') && !$('#wifiSsid').value) ? $('#wifiSsid') : $('#wifiPass'))?.focus(), 30);
}
$('#wifiBox').addEventListener('change', (e) => {
  if (e.target.id === 'wifiShowPass') $('#wifiPass').type = e.target.checked ? 'text' : 'password';
  if (e.target.id === 'wifiSecSel' && wifiJoin) { wifiJoin.ssid = $('#wifiSsid').value; wifiJoin.security = e.target.value; renderWifi(); }
});
$('#wifiBox').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.id === 'wifiPass' || e.target.id === 'wifiSsid')) { e.preventDefault(); $('#wifiJoinGo')?.click(); } });
$('#wifiBox').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || !WIFI) return;
  if (b.id === 'wifiOn') {
    const country = $('#wifiCountry').value;
    if (!country) { toast('Choose the country first', true); return; }
    wifiBusy = 'Turning on…'; renderWifi();
    await q('wifiRadio', { on: true, country });
    wifiBusy = ''; await loadWifi(); loadRegion(); wifiFollow();
  } else if (b.id === 'wifiOffBtn') {
    if (!(await confirmBox({ message: 'Turn Wi-Fi off?', ok: 'Turn off', danger: pageOverWifi(),
      detail: pageOverWifi() ? 'This page reaches the Pi over Wi-Fi: it will lose the Pi. Use the cable address to open it again.' : 'The cable keeps working.' }))) return;
    await q('wifiRadio', { on: false }); WSCAN = null; wifiJoin = null; loadWifi();
  } else if (b.id === 'wifiScanBtn') {
    wifiBusy = 'Looking…'; renderWifi();
    const r = await q('wifiScan', {}, true);
    wifiBusy = '';
    if (r.ok) WSCAN = r; else toast(r.error || 'Could not look for networks', true);
    loadWifi();                                       // "Now:" and the saved networks, fresh as well
  } else if (b.dataset.wup !== undefined) {
    const s = WIFI.saved[+b.dataset.wup]; if (!s) return;
    if (pageOverWifi() && !(await confirmBox({ message: `Join “${s.ssid}”?`, ok: 'Connect',
      detail: 'This page reaches the Pi over Wi-Fi: if the Pi moves to another network, open it again at its new address (or use the cable address).' }))) return;
    wifiUpping = s.uuid; wifiBusy = 'Connecting…'; renderWifi();
    await q('wifiUp', { uuid: s.uuid, ssid: s.ssid });
    wifiUpping = ''; wifiBusy = '';
    WSCAN = null; await loadWifi(); loadNet();
  } else if (b.id === 'wifiHiddenBtn') { wifiJoin = { hidden: true, ssid: '', security: 'wpa' }; renderWifi(); }
  else if (b.dataset.wjoin !== undefined) {
    const n = WSCAN && WSCAN.networks[+b.dataset.wjoin]; if (!n) return;
    wifiJoin = { hidden: false, ssid: n.ssid, security: wifiSec(n.security) };
    renderWifi();
  } else if (b.id === 'wifiJoinCancel') { wifiJoin = null; renderWifi(); }
  else if (b.id === 'wifiJoinGo' && wifiJoin) {
    const ssid = wifiJoin.hidden ? $('#wifiSsid').value.trim() : wifiJoin.ssid;
    const security = wifiJoin.hidden ? $('#wifiSecSel').value : wifiJoin.security;
    const password = $('#wifiPass') ? $('#wifiPass').value : '';
    if (!ssid) { toast('Type the network name', true); return; }
    if (security !== 'open' && password.length < 8) { toast('A Wi-Fi password has at least 8 characters', true); return; }
    wifiBusy = 'Connecting… (up to a minute)'; wifiJoin.ssid = ssid; wifiJoin.security = security;
    renderWifi();
    const r = await q('wifiConnect', { ssid, security, password, hidden: !!wifiJoin.hidden });
    wifiBusy = '';
    if (r.ok) { wifiJoin = null; WSCAN = null; loadNet(); }
    await loadWifi();
  } else if (b.dataset.wforget !== undefined) {
    const s = WIFI.saved[+b.dataset.wforget]; if (!s) return;
    if (!(await confirmBox({ message: `Forget “${s.ssid}”?`, ok: 'Forget', danger: true,
      detail: (s.active && pageOverWifi() ? 'This page reaches the Pi over this network: it will lose the Pi. ' : '') + 'The Pi no longer joins it by itself; its password is deleted.' }))) return;
    await q('wifiForget', { uuid: s.uuid }); loadWifi(); loadNet();
  }
});

// ---- Settings › This Pi › Region: the time zone (the day and the times) and the country (Wi-Fi) ----
let REGION = null;
const loadRegion = loader(async () => { const r = await q('region', {}, true); if (r.ok) { REGION = r; renderRegion(); } });
function renderRegion() {
  const r = REGION, box = $('#regionBox'); if (!r || !box) return;
  if (!r.available) { box.innerHTML = ''; return; }
  const groups = new Map();
  for (const z of r.zones || []) { const g = z.includes('/') ? z.split('/')[0] : 'Other'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(z); }
  const zoneOpts = [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(z => `<option value="${esc(z)}"${z === r.timezone ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`).join('')}</optgroup>`).join('');
  box.innerHTML = `
    <div class="bk-part"><b>Region</b></div>
    <label class="set-row">Time zone <select id="regTz">${r.timezone && !(r.zones || []).includes(r.timezone) ? `<option selected>${esc(r.timezone)}</option>` : ''}${zoneOpts}</select></label>
    <label class="set-row">Country <select id="regCountry">${r.country ? '' : '<option value="">Not set</option>'}${countryOpts(r.countries || [], r.country)}</select></label>
    <div class="set-note">The time zone decides the day and the time on the Pi: the TV's picture of the day, the schedules and the backups go by it. The country sets the Wi-Fi radio rules (Wi-Fi stays off until it is set).</div>`;
}
$('#regionBox').addEventListener('change', async (e) => {
  // (the clock in the top bar, display.js, goes by the Pi's time zone: read again, or it shows the old zone for up to 5 minutes)
  if (e.target.id === 'regTz') { const r = await q('regionSet', { timezone: e.target.value }); if (r.ok) { loadSystem(); if (typeof loadPiClock === 'function') loadPiClock(); } loadRegion(); }
  else if (e.target.id === 'regCountry' && e.target.value) { await q('regionSet', { country: e.target.value }); loadRegion(); loadWifi(); }
});

// ================= SETTINGS › WHAT THIS PI DOES (the profiles the Pi offers) =================
let PROF = null;     // the profile answer: { profile, label, profiles:[{ id, label, summary, features… }] }
const loadProfile = loader(async () => { const r = await q('profile', {}, true); if (r.ok) { PROF = r; renderProfile(); } });
function renderProfile() {
  const box = $('#profileBox'); if (!box || !PROF) return;
  // each "+ Display" card has its display modes as chips under it: a lit chip is used, a grey one is not (tap to change)
  box.innerHTML = (PROF.profiles || []).map(p => `<div class="prof-item${p.id === PROF.profile ? ' on' : ''}"><button type="button" role="radio" aria-checked="${p.id === PROF.profile}" class="prof-card${p.id === PROF.profile ? ' on' : ''}" data-profile="${esc(p.id)}">
      <span class="prof-dot" aria-hidden="true"></span><span class="t"><b>${esc(p.label)}</b><small>${esc(p.summary)}</small></span></button>` +
    ((p.choices || []).length ? `<div class="prof-chips" role="group" aria-label="${esc(p.label)}: the modes used on the TV"><span class="prof-chips-l">Use on the TV:</span>` +
      p.choices.map(c => `<button type="button" class="prof-chip${c.on ? ' on' : ''}" aria-pressed="${c.on}" data-pmode="${esc(c.id)}" data-pfor="${esc(p.id)}">${c.on ? '✓ ' : ''}${esc(c.label)}</button>`).join('') + '</div>' : '') +
    '</div>').join('');
  box.classList.toggle('locked', !!PROF.locked);
  if (window.BkTimes) BkTimes.render(PROF);            // Timed changes (profile-times.js, the same on the audio player's page)
  // the lock of this section: a PIN (4 to 8 digits) is asked for every change of what this Pi does
  const lb = $('#profLockBox');
  if (lb) lb.innerHTML = PROF.locked
    ? `<span class="prof-lock-t">🔒 <b>Locked with a PIN</b> — changing what this Pi does needs the PIN</span>
       <span class="prof-lock-btns"><button type="button" data-plock="change">Change the PIN…</button><button type="button" data-plock="off">Remove the lock…</button></span>`
    : `<span class="prof-lock-t">🔓 Not locked — anyone with the page can change what this Pi does</span>
       <span class="prof-lock-btns"><button type="button" data-plock="on">Lock with a PIN…</button></span>`;
}
window.addEventListener('DOMContentLoaded', () => {
  if (window.BkTimes) BkTimes.mount($('#profTimes'), {
    post: (name, body) => q(name, body, true), say: (t, bad) => toast(t, bad), reload: () => loadProfile(),
    pin: (title, message, ok) => askBox({ title, message, ok, pin: true }),
    confirm: (title, detail, ok) => confirmBox({ message: title, detail, ok, danger: ok === 'Delete' }),
    changed: (r) => { PROF = r; renderProfile(); return profileFollow(); },
    key: () => KEY, token: () => LOCK.token || '', tvChanged: () => loadTv(),
  });
  // on Home, above the tiles: what runs now or is set for later; Edit opens the time here, and goes back to Home afterwards
  if (window.BkTimes) BkTimes.home($('#homeTimes'), { open: () => openSettings('What this Pi does'), close: () => closeModal($('#settingsModal')) });
});
// a new PIN, typed twice → the PIN, or null
async function newPin(title) {
  const a = await askBox({ title, message: '4 to 8 digits. Keep it safe — forgotten, it is removed on the Pi with: bk-player unlock', ok: 'Next', pin: true });
  if (a === null) return null;
  if (!/^\d{4,8}$/.test(a)) { toast('The PIN is 4 to 8 digits', true); return null; }
  const b = await askBox({ title, message: 'Type the same PIN again.', ok: 'Save', pin: true });
  if (b === null) return null;
  if (a !== b) { toast('The two PINs are not the same — nothing changed', true); return null; }
  return a;
}
$('#profLockBox').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-plock]'); if (!b) return;
  const a = b.dataset.plock;
  let r = null;
  if (a === 'on') { const pin = await newPin('Lock What this Pi does'); if (pin) r = await q('modeLockSet', { pin }, true); }
  else if (a === 'change') {
    const old = await askBox({ title: 'Change the PIN', message: 'The PIN now:', ok: 'Next', pin: true }); if (old === null) return;
    const pin = await newPin('Change the PIN'); if (pin) r = await q('modeLockSet', { pin, old }, true);
  } else if (a === 'off') {
    const pin = await askBox({ title: 'Remove the lock', message: 'Type the PIN — then anyone with the page can change what this Pi does.', ok: 'Remove the lock', pin: true });
    if (pin !== null) r = await q('modeLockOff', { pin }, true);
  }
  if (!r) return;
  if (r.ok === false) { toast(r.error || 'Not changed', true); return; }
  if (r.msg) toast(r.msg);
  PROF = r; renderProfile();
});
// what the profile switches off is hidden: nowhere does the video player / the YouTube link / the TV appear when it is off
function applyProfileUi() {
  const v = feat('video'), d = feat('display'), y = feat('youtube');
  const off = { 'TV screen — common': !(v || d), 'Start screen': !(v || d), 'Screen (HDMI)': !(v || d), 'Slideshow playback': !(v || d), 'Background music': !(v || d), 'Pictures': !(v || d), 'Videos (loop)': !(v || d), 'YouTube': !y, 'Keyboard shortcuts': !v, 'Playback': !v, 'Scheduler': !(v || d) };
  const ss = onSlideshowScreen() && !SetOrder.all();     // the Slideshow screen: only what the slideshow needs
  $('#storageLibrarySection').hidden = !v;
  $$('#settingsModal .vsched-part').forEach(el => { el.hidden = !v || ss; });      // (the video player's Scheduler; the TV Scheduler stays)
  $$('#settingsModal .set-sec').forEach(s => s.classList.toggle('prof-off', !!off[s.dataset.sec]));
  SetOrder.apply();                   // the sections this screen needs (ctx-off), in the order kept on the Pi, the handles, and the note at the end
  $('#settingsModal').classList.toggle('ss-ctx', ss);     // (CSS: Storage › Local save paths lists only the slideshow's two folders)
  $('#tab-library').hidden = ss;                          // Storage: the video Library's folders are not the slideshow's
  if (ss && $('#tab-library').getAttribute('aria-selected') === 'true') $('#tab-paths').click();
  const sec = document.querySelector('#settingsModal .set-sec.open'); if (sec && (sec.classList.contains('prof-off') || sec.classList.contains('ctx-off'))) openSetSec(null);
  const yb = $('#ytBtn'); if (yb) yb.hidden = !y;
  $('#tvDot').hidden = !(v || d);
  if (typeof STO !== 'undefined' && STO && !$('#settingsModal').hidden) renderStorage();
}
// (the back button while Settings is open: another screen, another list)
window.addEventListener('hashchange', () => setTimeout(() => { if (!$('#settingsModal').hidden) applyProfileUi(); }, 0));
// a display mode chip: switched on / off for that profile (at least one stays on); the PIN when the section is locked
async function toggleProfileMode(chip) {
  const pid = chip.dataset.pfor, id = chip.dataset.pmode;
  const p = (PROF.profiles || []).find(x => x.id === pid); if (!p) return;
  const now = (p.choices || []).filter(c => c.on).map(c => c.id);
  const off = now.includes(id), next = off ? now.filter(x => x !== id) : [...now, id];
  if (!next.length) { toast('Keep at least one mode for the TV', true); return; }
  const c = (p.choices || []).find(x => x.id === id), label = c ? c.label : id;
  let pin;
  if (PROF.locked) {
    pin = await askBox({ title: 'What this Pi does is locked', message: `Type the PIN to switch ${label} ${off ? 'off' : 'on'}.`, ok: off ? 'Switch off' : 'Switch on', pin: true });
    if (pin === null) return;
  }
  // the profile in use, and the TV shows that mode now: it changes to another mode — ask first
  const busy = off && pid === PROF.profile && ST.tv && ST.tv.on && ST.tv.mode === id ? tvBusy() : '';
  if (busy && !(await confirmBox({ message: `The TV is showing ${busy}.`, detail: `Switch ${label} off? The TV changes to another mode.`, ok: `Switch ${label} off` }))) return;
  chip.disabled = true;
  const r = await q('profileModes', { profile: pid, tiles: next, ...(pin !== undefined ? { pin } : {}) }, true);
  chip.disabled = false;
  if (r.ok === false) { toast(r.error || 'Not changed', true); if (r.needPin) loadProfile(); return; }
  if (r.msg) toast(r.msg);
  PROF = r; renderProfile();
  if (pid === PROF.profile) await profileFollow();
}
// after a change of the profile or its modes: the new tiles and features (profileChanged), and the lists read again
async function profileFollow() {
  const s = await fetch('/api/status', { cache: 'no-store', headers: { 'X-Key': KEY } }).then(x => x.json()).catch(() => null);
  if (s && s.profile) { ST = { ...ST, ...s, q: s.q || ST.q, tv: s.tv || ST.tv }; profSeen = profSig(ST); profileChanged(); }
  loadStorage(); loadSystem();
}
$('#profileBox').addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-pmode]'); if (chip && PROF) { toggleProfileMode(chip); return; }
  const b = e.target.closest('[data-profile]'); if (!b || !PROF) return;
  const id = b.dataset.profile, p = (PROF.profiles || []).find(x => x.id === id);
  if (!p || id === PROF.profile) return;
  const busy = tvBusy() || (AUD.playing ? `Audio — ${AUD.title || 'a song'}` : '');
  let pin;
  if (PROF.locked) {
    pin = await askBox({ title: 'What this Pi does is locked', message: `Type the PIN to switch to ${p.label}.`, ok: 'Switch', pin: true });
    if (pin === null) return;
  }
  if (busy && !(await profileAsk(p.label, busy))) return;
  b.disabled = true;
  const r = await q('profileSet', { profile: id, ...(pin !== undefined ? { pin } : {}) }, true);
  b.disabled = false;
  if (r.ok === false) { toast(r.error || 'Could not switch', true); if (r.needPin) loadProfile(); return; }
  if (r.msg) toast(r.msg);
  PROF = r; renderProfile();
  await profileFollow();         // everything follows: the new tiles and features, and the lists are read again
});
