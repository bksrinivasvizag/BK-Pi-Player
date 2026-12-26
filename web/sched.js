/* The parts that came from the audio player's page: Playlists, the Scheduler (videos at set times), the TV Scheduler,
   "Coming up — next hour" above the queue, the queue tools (⋯) and Undo, the sleep timer, Settings › Playback. */
'use strict';
const SCH_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const YT_LIVE_RE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/((?:@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+))\/live\/?(?:[?#].*)?$/i;
// a channel's live page (…/@name/live) → its plain address; else ''
function liveLinkOf(text) {
  let t = String(text || '').trim();
  if (t && !/^https?:/i.test(t)) t = 'https://' + t;
  const m = YT_LIVE_RE.exec(t);
  return m ? `https://www.youtube.com/${m[1]}/live` : '';
}
const ytIdOf = (p) => (/^https?:\/\/(?:www\.)?youtube\.com\/watch\?v=([\w-]{11})/.exec(String(p || '')) || [])[1] || '';
const slashes = (x) => String(x || '').replace(/\\/g, '/');
const baseName = (p) => slashes(p).split('/').pop().replace(/\.[^.]+$/, '');

// ================= PLAYLISTS =================
let PLS = null;
const loadPlaylists = loader(async () => { const r = await q('playlists', {}, true); if (r.ok) { PLS = r; renderPlaylists(); } });
function renderPlaylists() {
  const el = $('#plList');
  const n = Q.filter(e => !e.wait && !e.sched).length;
  $('#plSaveSub').textContent = n ? `— the ${items(n)} in the queue now` : '— the queue is empty';
  $('#plSaveBtn').disabled = !n;
  if (!PLS) { el.innerHTML = '<div class="empty">Loading…</div>'; return; }
  const list = PLS.items || [];
  el.innerHTML = list.length ? list.map(p => `
    <div class="row" data-name="${esc(p.name)}">
      <div class="t"><div>${esc(p.name)}</div><div class="sub">${items(+p.count || 0)}${p.first ? ' · ' + esc(p.first) + (p.count > 1 ? ' …' : '') : ''}</div></div>
      <button type="button" data-act="replace" title="The queue becomes this playlist">Load</button>
      <button type="button" data-act="end" title="Add to the end of the queue">Add</button>
      <button type="button" data-act="more" class="icon-btn small" title="More: play next, play now, rename" aria-label="More">${icon('more')}</button>
      <button type="button" data-act="delete" class="icon-btn small" title="Delete the playlist" aria-label="Delete">${icon('trash')}</button>
    </div>`).join('') : '<div class="empty">No saved playlists yet.<br>Type a name above and press <b>Save</b> to keep the queue as a playlist.</div>';
}
function openPlaylists(focusName) {
  openModal('#playlistModal');
  renderPlaylists(); loadPlaylists();
  if (focusName) setTimeout(() => $('#plName').focus(), 50);
}
$('#savePlBtn').onclick = () => openPlaylists(true);
$('#loadPlBtn').onclick = () => openPlaylists(false);
async function savePlaylist() {
  const name = $('#plName').value.trim();
  if (!name) { toast('Type a name for the playlist'); $('#plName').focus(); return; }
  if (PLS && (PLS.items || []).some(p => p.name.toLowerCase() === name.toLowerCase())
    && !(await confirmBox({ message: `Replace the playlist “${name}”?`, detail: 'It is saved again with the videos in the queue now.', ok: 'Replace' }))) return;
  const r = await q('playlistSave', { name }, { okMsg: `Saved playlist “${name}”` });
  if (r.ok) { $('#plName').value = ''; loadPlaylists(); }
}
$('#plSaveBtn').onclick = savePlaylist;
$('#plName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); savePlaylist(); } });
async function loadPl(name, how) {
  const words = { replace: 'Loaded', end: 'Added', next: 'Plays next:', now: 'Playing' };
  const r = await q('playlistLoad', { name, how }, { okMsg: `${words[how] || 'Added'} “${name}”` });
  if (r.ok) closeModal($('#playlistModal'));
}
$('#plList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-name]'), b = e.target.closest('[data-act]');
  if (!row || !b) return;
  const name = row.dataset.name, act = b.dataset.act;
  if (act === 'delete') {
    if (!(await confirmBox({ message: `Delete the playlist “${name}”?`, detail: 'The playlist is removed for good. The videos themselves are not touched.', ok: 'Delete', danger: true }))) return;
    const r = await q('playlistDelete', { name }, { okMsg: `Deleted “${name}”` });
    if (r.ok) loadPlaylists();
    return;
  }
  if (act === 'more') {
    showMenu(b, [
      { label: 'Play it next (after the playing video)', icon: 'down2', action: () => loadPl(name, 'next') },
      { label: 'Play it now', icon: 'playSmall', action: () => loadPl(name, 'now') },
      '-',
      { label: 'Rename…', icon: 'edit', action: async () => {
        const to = await askBox({ title: 'Rename the playlist', value: name, ok: 'Rename', placeholder: 'Playlist name' });
        if (to && to.trim() && to.trim() !== name) { const r = await q('playlistRename', { name, to: to.trim() }, { okMsg: `Renamed to “${to.trim()}”` }); if (r.ok) loadPlaylists(); }
      } },
    ], name);
    return;
  }
  loadPl(name, act);
});

// ================= QUEUE TOOLS (⋯) AND UNDO =================
const queueTool = (tool, okMsg) => () => { if (!Q.length) return toast('The queue is empty'); q('queueTool', { tool }, { okMsg }); };
$('#queueMoreBtn').onclick = (e) => {
  const cur = Q.findIndex(x => x.id === ST.q.curId);
  showMenu(e.currentTarget, [
    { label: 'Remove duplicates', icon: 'dedupe', disabled: !Q.length, action: queueTool('dedupe') },
    { label: 'Remove the played ones (before the playing video)', icon: 'x', disabled: cur <= 0, action: queueTool('removePlayed') },
    '-',
    { label: 'Shuffle the order (once)', icon: 'shuffleOnce', disabled: Q.length < 2, action: queueTool('shuffleOnce', 'Queue shuffled — the playing video stays first') },
    { label: 'Sort by name (A–Z)', icon: 'sortAZ', disabled: Q.length < 2, action: queueTool('sortName', 'Queue sorted by name') },
    { label: 'Sort by folder', icon: 'folder', disabled: Q.length < 2, action: queueTool('sortFolder', 'Queue sorted by folder') },
    { label: 'Reverse the order', icon: 'reverse', disabled: Q.length < 2, action: queueTool('reverse', 'Queue order reversed') },
    '-',
    { label: 'Save the queue as a playlist…', icon: 'save', disabled: !Q.length, action: () => openPlaylists(true) },
    { label: 'Playlists…', icon: 'list', action: () => openPlaylists(false) },
    { label: 'Add YouTube links…', icon: 'yt', action: () => $('#ytBtn').click() },
    '-',
    { label: 'Clear the queue', icon: 'trash', danger: true, disabled: !Q.length, action: () => $('#clearBtn').click() },
  ], 'Queue tools');
};
function queueUndo() { if (ST.q.undo) q('queueUndo', {}, { okMsg: 'Put back' }); }
$('#undoQueueBtn').onclick = queueUndo;
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
  const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (document.querySelector('.modal:not([hidden])') || !ST.q.undo) return;
  e.preventDefault(); queueUndo();
});

// ================= SLEEP TIMER =================
$('#sleepSel').addEventListener('change', (e) => {
  const v = e.target.value;
  q('option', { k: 'sleep', v: v === 'end' ? 'end' : +v }, { okMsg: v === '0' ? 'Sleep timer: off' : v === 'end' ? 'Sleep timer: stops after this video' : `Sleep timer: ${$('#sleepSel').selectedOptions[0].textContent}` });
});
function showSleep() {
  const sl = ST.q.sleep, sel = $('#sleepSel');
  if (ST.q.sleepSetting !== undefined) {
    sel.value = String(ST.q.sleepSetting);
  } else if (document.activeElement !== sel) {
    if (sl === 'end') sel.value = 'end';
    else if (!sl) sel.value = '0';
    else if (sel.value === '0' || sel.value === 'end') {     // a timer set from another page: the nearest choice
      const m = (+sl || 0) / 60, mins = [...sel.options].map(o => +o.value).filter(v => v > 0).sort((a, b) => a - b);
      sel.value = String(mins.find(v => v >= m - 0.01) || mins[mins.length - 1]);
    }
  }
  $('#sleepMini').classList.toggle('on', !!sl);
  tickSleep();
}
function tickSleep() {
  const el = $('#sleepLeft'), sl = ST.q.sleep;
  if (!sl) { el.textContent = ''; return; }
  if (sl === 'end') { el.textContent = 'after video'; return; }
  el.textContent = fmtTime(Math.max(0, (+sl || 0) - (performance.now() - stAt) / 1000));
}
// "between videos": the seconds count down between the Pi's updates
function tickGap() {
  const g = +ST.q.gapLeft || 0; if (!g || !qPlaying()) return;
  const left = Math.max(1, Math.ceil(g - (performance.now() - stAt) / 1000));
  $('#nowSub').textContent = `Next video in ${left} s — press Play to start it now`;
}
setInterval(() => { tickSleep(); tickGap(); }, 1000);

// ================= SETTINGS › PLAYBACK =================
function showPlayback() {
  setSelect($('#timeMode'), S.timeMode || 'left');
  if (document.activeElement !== $('#gapSel')) setSelect($('#gapSel'), String(+ST.q.gap || 0));
  $('#placeLongChk').checked = ST.q.placeLong !== false;
  $('#bootLastChk').checked = !!(TV && TV.bootMode === 'last');
}
$('#timeMode').addEventListener('change', (e) => { S.timeMode = e.target.value; save(); if (typeof updateTime === 'function') updateTime(); });
$('#gapSel').addEventListener('change', (e) => { const v = +e.target.value; q('option', { k: 'gap', v }, { okMsg: v ? `Between videos: ${v} seconds of black` : 'Between videos: straight on' }); });
$('#placeLongChk').addEventListener('change', (e) => q('option', { k: 'placeLong', v: e.target.checked }, { okMsg: e.target.checked ? 'Long videos carry on where they were stopped' : 'Long videos start from the beginning' }));
$('#bootLastChk').addEventListener('change', async (e) => { await q('tvSet', { bootMode: e.target.checked ? 'last' : 'queue' }); loadTv(); });

// ================= SCHEDULER: VIDEOS AT SET TIMES =================
let SCHED = null, seItem = null, sePickDir = '';
const loadSchedules = loader(async () => { const r = await q('schedules', {}, true); if (r.ok) { SCHED = r; renderSchedules(); if (!$('#settingsModal').hidden) showSchedSum(); } });
function openScheduler() { showSchedList(); openModal('#schedModal'); loadSchedules(); }
$('#schedBtn').onclick = openScheduler;
function showSchedList() {
  $('#schedEditView').hidden = true; $('#schedListView').hidden = false;
  $('#schedTitle').textContent = 'Scheduler'; seItem = null;
}
function whenText(n) {
  if (!n) return '—';
  if (n.today) return 'today ' + n.time;
  const d = new Date(n.date + 'T00:00:00'), t = new Date(); t.setDate(t.getDate() + 1);
  const tomorrow = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  return (tomorrow ? 'tomorrow ' : SCH_DAYS[d.getDay()] + ' ') + n.time;
}
const schVids = (n) => `${n} video${n === 1 ? '' : 's'}`;
function renderSchedules() {
  const s = SCHED; if (!s) return;
  $('#schedOn').checked = !!s.on;
  $('#schedClock').textContent = s.clockWait ? 'Waiting for the Pi’s clock (internet or the clock module)…' : `Times use the Pi’s clock — now ${s.now}`;
  const el = $('#schedList');
  el.classList.toggle('all-off', !s.on);
  if (!s.items.length) {
    el.innerHTML = '<div class="empty">No schedules yet.<br>Press <b>Add schedule</b> to play videos at set times — every day, today only, on a date or on selected days.</div>';
    return;
  }
  el.innerHTML = s.items.map(it => {
    const next = it.done ? 'done' : !it.enabled ? 'off' : whenText(it.next);
    const n = (it.songs || []).length, gone = (it.songs || []).filter(x => x.where === 'gone').length;
    return `<div class="row sched-row ${it.enabled && !it.done ? '' : 'off'}" data-id="${esc(it.id)}">
      <input type="checkbox" class="sched-en" data-act="enable" title="This schedule on / off" ${it.enabled ? 'checked' : ''}>
      <div class="t"><div>${esc(it.name || (it.songs[0] && it.songs[0].name) || 'Schedule')}</div>
        <div class="sub">${esc(it.summary)} · ${schVids(n)}${gone ? ` · <span class="se-where gone">${gone} not found</span>` : ''}</div></div>
      <span class="sub sched-next">${esc(next)}</span>
      <button class="icon-btn small" data-act="run" title="Play it now (to try it)">${icon('playSmall')}</button>
      <button class="icon-btn small" data-act="edit" title="Edit">${icon('edit')}</button>
      <button class="icon-btn small" data-act="delete" title="Delete">${icon('trash')}</button>
    </div>`;
  }).join('');
}
$('#schedOn').addEventListener('change', (e) => q('schedulerOn', { on: e.target.checked }).then(loadSchedules));
$('#schedAddBtn').onclick = () => editSchedule(null);
$('#schedList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]'); if (!row || !SCHED) return;
  const id = row.dataset.id, it = SCHED.items.find(x => x.id === id); if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'enable') { await q('scheduleEnable', { id, enabled: e.target.checked }, true); loadSchedules(); return; }
  if (act === 'run') { if (queueOffTv() && !(await ensureMode('queue'))) return; q('scheduleRunNow', { id }); return; }
  if (act === 'delete') {
    if (await confirmBox({ message: `Delete the schedule “${it.name || 'Schedule'}”?`, detail: 'The videos themselves are not touched.', ok: 'Delete', danger: true })) { await q('scheduleDelete', { id }); loadSchedules(); }
    return;
  }
  editSchedule(it);
});

// ---- what plays from a schedule now (above the queue), and the clock button lit while it plays ----
let schedNowSig = null, soonSig = null;
function schedShowNow() {
  const s = ST.q.sched, sig = JSON.stringify(s || null);
  $('#schedBtn').classList.toggle('on', !!s);
  if (sig === schedNowSig) return;
  schedNowSig = sig;
  const box = $('#schedNowBox');
  box.hidden = !s;
  if (s) box.innerHTML = `${icon('clock')}<span>Playing the scheduled “${esc(s.name || 'Schedule')}” (${esc(s.time || '')})</span><button type="button" id="schedStopBtn" class="text-btn">Stop</button>`;
}
$('#schedNowBox').addEventListener('click', (e) => { if (e.target.closest('#schedStopBtn')) q('schedStop'); });
// coming up within the hour: the time and the videos, in amber above the queue (the Pi works it out by its clock)
const soonWhen = (m) => (m <= 0 ? 'now' : m < 60 ? `in ${m} min` : 'in 1 hour');
function renderSoon() {
  const list = Array.isArray(ST.q.soon) ? ST.q.soon : [];
  const sig = JSON.stringify(list);
  if (sig === soonSig) return;
  soonSig = sig;
  const el = $('#schedSoon');
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="soon-hdr">${icon('clock')}<span>Coming up — next hour</span></div>` + list.map(s => {
    const shown = (s.songs || []).slice(0, 3);
    const txt = shown.join(' · ') + (s.count > shown.length ? ` + ${s.count - shown.length} more` : '');
    const after = { resume: 'then back to the video', next: 'then the next in the queue', stop: 'then stop' }[s.after] || '';
    return `<div class="row soon-row" data-sid="${esc(s.id)}" title="Open this schedule">
      <span class="soon-time"><b>${esc(s.time)}${s.until ? `–${esc(s.until)}` : ''}</b><small>${esc(soonWhen(s.mins))}</small></span>
      <div class="t"><div>${esc(txt || s.name || 'Scheduled videos')}</div>
        <div class="sub">${esc(s.name || 'Schedule')} · ${schVids(s.count)} · plays on the TV${after ? ', ' + esc(after) : ''}</div></div>
    </div>`;
  }).join('');
}
$('#schedSoon').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-sid]'); if (!row) return;
  openScheduler();
  const r = await q('schedules', {}, true); if (!r.ok) return;
  SCHED = r; renderSchedules();
  const it = SCHED.items.find(x => x.id === row.dataset.sid);
  if (it) editSchedule(it);
});

// ---- one schedule ----
function editSchedule(it) {
  seItem = it ? JSON.parse(JSON.stringify(it)) : { name: '', songs: [], times: [], ends: {}, repeat: 'daily', date: '', days: [], after: 'resume', enabled: true };
  if (!seItem.ends) seItem.ends = {};
  if (!Array.isArray(seItem.days)) seItem.days = [];
  seItem.ui = seItem.repeat === 'date' && SCHED && seItem.date === SCHED.today ? 'today' : seItem.repeat || 'daily';
  if (!seItem.date && SCHED) seItem.date = SCHED.today;
  $('#schedTitle').textContent = it ? 'Edit schedule' : 'New schedule';
  $('#schedListView').hidden = true; $('#schedEditView').hidden = false;
  $('#seName').value = seItem.name || '';
  $('#seEnabled').checked = seItem.enabled !== false;
  $('#seSearch').value = ''; $('#seResults').hidden = true; $('#seYt').value = ''; $('#seUntil').value = '';
  $('#seDate').value = seItem.date || '';
  fillSchedPlaylists(); fillSchedLiveChannels(); renderEditor();
  setTimeout(() => $('#seName').focus(), 30);
}
// where a scheduled video plays from: [badge class, badge text, more]
function seWhere(s) {
  const roots = (SCHED && SCHED.roots) || {};
  const under = (p, root) => { if (!root) return false; p = slashes(p); root = slashes(root).replace(/\/+$/, ''); return p === root || p.startsWith(root + '/'); };
  if (liveLinkOf(s.path)) return ['yt', 'YouTube live', '· what the channel streams live at the time — needs the internet'];
  if (ytIdOf(s.path)) return ['yt', 'YouTube', '· streamed, needs the internet'];
  if (s.where === 'gone') return ['gone', 'Not found', '· ' + s.path];
  if (under(s.path, roots.nas)) return ['wait', 'On the NAS', '· the NAS must be on at that time'];
  if (under(s.path, roots.media)) return ['wait', 'On a pendrive', '· the pendrive must be in at that time'];
  return ['pi', 'On the Pi', s.sub ? '· ' + s.sub : ''];
}
function renderEditor() {
  const it = seItem; if (!it) return;
  $('#seSongs').innerHTML = it.songs.length ? it.songs.map((s, i) => { const w = seWhere(s); return `<div class="row se-song" data-i="${i}">
      <span class="num">${i + 1}</span>
      <div class="t"><div>${w[0] === 'yt' ? `<i class="mmark yt">${svg('yt')}</i>` : ''}${esc(s.name || baseName(s.path))}</div><div class="sub"><span class="se-where ${w[0]}">${esc(w[1])}</span>${w[2] ? ' ' + esc(w[2]) : ''}</div></div>
      <button class="icon-btn small" data-act="up" title="Play it earlier" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
      <button class="icon-btn small" data-act="down" title="Play it later" ${i === it.songs.length - 1 ? 'disabled' : ''}>${icon('down2')}</button>
      <button class="icon-btn small" data-act="rm" title="Take it out">${icon('x')}</button>
    </div>`; }).join('') : '<div class="empty small">No videos yet — search the library below, add a file, a playlist, the playing video or a YouTube link.</div>';
  it.times.sort();
  const ends = it.ends || {}, hasLive = it.songs.some(s => liveLinkOf(s.path));
  $('#seTimes').innerHTML = it.times.length ? it.times.map(t => `<span class="se-chip${hasLive && !ends[t] ? ' warn' : ''}" title="${ends[t] ? `From ${esc(t)} until ${esc(ends[t])}` : hasLive ? 'A YouTube live needs an end time: take this time out and add it again with “until”' : ''}">${esc(t)}${ends[t] ? ` – ${esc(ends[t])}` : ''}<button type="button" data-t="${esc(t)}" title="Take this time out">${icon('x')}</button></span>`).join('')
    : '<span class="sub">No time yet — choose one below and press “Add this time”.</span>';
  $$('#seRepeat button').forEach(b => b.classList.toggle('on', b.dataset.r === it.ui));
  $('#seDateRow').hidden = it.ui !== 'date';
  $('#seDays').hidden = it.ui !== 'days';
  $$('#seDays button').forEach(b => b.classList.toggle('on', it.days.includes(+b.dataset.d)));
  $$('#seAfter button').forEach(b => b.classList.toggle('on', b.dataset.a === (it.after || 'resume')));
}
function seAdd(list) {
  let n = 0;
  for (const s of list) { if (s && s.path) { seItem.songs.push({ path: s.path, name: s.name || '', sub: s.sub || '' }); n++; } }
  renderEditor();
  if (n) toast(n === 1 ? `Added “${list.find(s => s && s.path).name || 'video'}”` : `Added ${schVids(n)}`);
}
// the YouTube live channels of Settings › YouTube
function fillSchedLiveChannels() {
  const sel = $('#seLiveCh'), list = Array.isArray(LIVE) ? LIVE : [];
  sel.hidden = !list.length;
  sel.innerHTML = '<option value="">Add a YouTube live channel…</option>' + list.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join('');
}
$('#seLiveCh').addEventListener('change', (e) => {
  const v = e.target.value; e.target.value = ''; if (v === '' || !seItem) return;
  const c = (LIVE || [])[+v]; if (!c) return;
  seAdd([{ path: liveLinkOf(c.url) || c.url, name: `${c.name} — live`, sub: 'YouTube live' }]);
  toast(`Added “${c.name}” — it plays what the channel streams live at the scheduled time. Give each time an end time (“until”)`);
});
async function fillSchedPlaylists() {
  const sel = $('#sePlaylist');
  const r = PLS || await q('playlists', {}, true);
  const list = (r && r.items) || [];
  sel.innerHTML = '<option value="">Add a playlist…</option>' + list.map(p => `<option value="${esc(p.name)}">${esc(p.name)} (${p.count})</option>`).join('');
}
$('#sePlaylist').addEventListener('change', async (e) => {
  const name = e.target.value; e.target.value = ''; if (!name || !seItem) return;
  const r = await q('playlistItems', { name });
  if (r.ok) seAdd((r.items || []).map(x => ({ path: x.path, name: x.name, sub: 'from the playlist “' + name + '”' })));
});
// search the library on the Pi — the best matches first
const seSearch = debounce(async () => {
  const term = $('#seSearch').value.trim(), box = $('#seResults');
  if (!term) { box.hidden = true; box.innerHTML = ''; return; }
  const r = await q('search', { q: term, limit: 40 }, true);
  if (term !== $('#seSearch').value.trim()) return;               // typed on meanwhile
  const list = r.ok ? (r.items || []) : [];
  box.hidden = false; box._list = list;
  box.innerHTML = list.length ? list.map((t, i) => `<div class="row se-res" data-i="${i}" title="Add it"><span class="plus">${icon('plus')}</span><div class="t"><div>${esc(t.name)}</div><div class="sub">${esc([t.kind === 'picture' ? 'Picture' : t.dur ? fmtTime(t.dur) : (t.ext || '').toUpperCase(), t.rel].filter(Boolean).join(' · '))}</div></div></div>`).join('')
    + (r.total > list.length ? `<div class="sub se-more">${r.total - list.length} more — type more of the name</div>` : '')
    : '<div class="sub se-more">No video matches</div>';
}, 200);
$('#seSearch').addEventListener('input', seSearch);
$('#seResults').addEventListener('click', (e) => {
  const row = e.target.closest('.se-res'); if (!row || !seItem) return;
  const t = ($('#seResults')._list || [])[+row.dataset.i];
  if (t) seAdd([{ path: t.path, name: t.name, sub: t.rel || '' }]);
});
$('#sePlaying').onclick = () => {
  const cur = curItem();
  if (!cur || !qPlaying() || ST.q.sched || cur.wait) { toast('Nothing is playing'); return; }
  seAdd([{ path: cur.path, name: cur.name, sub: '' }]);
};
$('#seFilePi').onclick = async () => {
  const it = seItem;
  const list = await pickFolder({ title: 'Add videos to the schedule', ok: 'Add to the schedule', files: true, start: sePickDir,
    note: 'Open a folder and click the videos to choose them. Videos on a NAS or a pendrive must be there at the scheduled time.' });
  if (!list || !list.length || !seItem || seItem !== it) return;
  sePickDir = list[0].path.replace(/[\\/][^\\/]*$/, '');
  seAdd(list.map(f => ({ path: f.path, name: f.name.replace(/\.[^.]+$/, ''), sub: '' })));
};
$('#seYtAdd').onclick = async () => {
  const text = $('#seYt').value.trim(); if (!text || !seItem) return;
  const live = liveLinkOf(text);
  if (live) {          // a channel's live page: what the channel streams live at the scheduled time (it need not be live now)
    const who = decodeURIComponent(live.replace(/^https:\/\/www\.youtube\.com\/(?:channel\/|c\/|user\/)?/, '').replace(/\/live$/, ''));
    seAdd([{ path: live, name: `${who} — live`, sub: 'YouTube live' }]);
    $('#seYt').value = '';
    toast(`Added “${who}” — it plays what the channel streams live at the scheduled time. Give each time an end time (“until”)`);
    return;
  }
  if (!parseYouTube(text).length) { toast('That doesn’t look like a YouTube link', true); return; }
  const b = $('#seYtAdd'); b.disabled = true; b.textContent = 'Reading…';
  const r = await q('ytResolve', { text }, true);
  b.disabled = false; b.textContent = 'Add';
  if (!r.ok) { toast(r.error || 'Could not read that link', true); return; }
  const add = (r.items || []).filter(v => v && v.id && !v.unavailable && !v.upcoming)
    .map(v => ({ path: 'https://www.youtube.com/watch?v=' + v.id, name: v.title || 'YouTube video', sub: 'YouTube' + (v.channel ? ' · ' + v.channel : '') }));
  if (!add.length) { toast('Nothing to add from that link', true); return; }
  $('#seYt').value = '';
  seAdd(add);
};
$('#seYt').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#seYtAdd').click(); } });
$('#seSongs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'), row = e.target.closest('[data-i]'); if (!b || !row || !seItem) return;
  const i = +row.dataset.i, s = seItem.songs;
  if (b.dataset.act === 'rm') s.splice(i, 1);
  if (b.dataset.act === 'up' && i > 0) [s[i - 1], s[i]] = [s[i], s[i - 1]];
  if (b.dataset.act === 'down' && i < s.length - 1) [s[i + 1], s[i]] = [s[i], s[i + 1]];
  renderEditor();
});
$('#seTimeAdd').onclick = () => {
  const t = $('#seTime').value, u = $('#seUntil').value;
  if (!/^\d{2}:\d{2}$/.test(t)) { toast('Choose a time', true); return; }
  if (u && u === t) { toast('The end time is the same as the start', true); return; }
  if (!seItem.times.includes(t)) seItem.times.push(t);
  seItem.ends = { ...(seItem.ends || {}) };
  if (u) seItem.ends[t] = u; else delete seItem.ends[t];
  $('#seUntil').value = '';
  renderEditor();
};
$('#seTimes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-t]'); if (!b || !seItem) return;
  seItem.times = seItem.times.filter(t => t !== b.dataset.t);
  if (seItem.ends) delete seItem.ends[b.dataset.t];
  renderEditor();
});
$('#seRepeat').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]'); if (!b || !seItem) return;
  seItem.ui = b.dataset.r;
  if (seItem.ui === 'days' && !seItem.days.length) seItem.days = [0, 1, 2, 3, 4, 5, 6];
  renderEditor();
});
$('#seDays').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]'); if (!b || !seItem) return;
  const d = +b.dataset.d;
  seItem.days = seItem.days.includes(d) ? seItem.days.filter(x => x !== d) : [...seItem.days, d];
  renderEditor();
});
$('#seDate').addEventListener('change', (e) => { if (seItem) seItem.date = e.target.value; });
$('#seAfter').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && seItem) { seItem.after = b.dataset.a; renderEditor(); } });
$('#seCancel').onclick = () => showSchedList();
$('#seSave').onclick = async () => {
  const it = seItem; if (!it) return;
  const item = {
    id: it.id, name: $('#seName').value.trim(), songs: it.songs.map(s => ({ path: s.path, name: s.name })), times: it.times,
    ends: Object.fromEntries(Object.entries(it.ends || {}).filter(([t]) => it.times.includes(t))),
    repeat: it.ui === 'today' ? 'date' : it.ui, date: it.ui === 'today' ? (SCHED ? SCHED.today : '') : $('#seDate').value,
    days: it.days, card: 'main', after: it.after || 'resume', enabled: $('#seEnabled').checked,
  };
  const r = await q('scheduleSave', { item });
  if (r.ok) { showSchedList(); loadSchedules(); }
};

// ---- Settings › Scheduler ----
function showSchedSum() {
  const r = SCHED; if (!r) return;
  $('#setSchedOn').checked = !!r.on;
  const list = r.items || [];
  const next = list.filter(i => i.enabled && i.next && !i.done).sort((a, b) => (a.next.date + a.next.time).localeCompare(b.next.date + b.next.time))[0];
  $('#setSchedSum').innerHTML = !list.length ? 'No schedules yet.'
    : `${list.length} schedule${list.length === 1 ? '' : 's'}` + (!r.on ? ' · <b>all off</b>'
      : next ? ` · next: <b>${esc(whenText(next.next))}</b> “${esc(next.name || (next.songs[0] && next.songs[0].name) || 'Schedule')}”` : '');
}
function loadSchedSettings() { if (feat('video')) { loadSchedules(); showPlayback(); } if (feat('video') || feat('display')) loadTvSched(); }
$('#setSchedOn').addEventListener('change', async (e) => { await q('schedulerOn', { on: e.target.checked }); loadSchedules(); });
$('#setSchedOpen').onclick = () => { closeModal($('#settingsModal')); openScheduler(); };
$('#setSchedAdd').onclick = async () => {
  closeModal($('#settingsModal'));
  openScheduler();
  const r = await q('schedules', {}, true);
  if (r.ok) { SCHED = r; renderSchedules(); }
  editSchedule(null);
};
$('#setTvSchedOpen').onclick = () => { closeModal($('#settingsModal')); openTvScheduler(); };

// ================= THE TV SCHEDULER: the TV's own times (one list with the audio page) =================
var TSCH = null, tsItem = null, tsUpWait = '', tsFromLoad = false;
const TS_SHOWS = [['pictures', 'Pictures (by the date)'], ['videos', 'Videos (loop)'], ['youtube', 'YouTube link'], ['slideshow', 'Slideshow'],
  ['picture', 'One picture'], ['video', 'One video'], ['default', 'Default picture'], ['black', 'Black screen']];
const TV_NORMAL = { pictures: 'the picture of the day', videos: 'the video of the day', youtube: 'the YouTube link', slideshow: 'the slideshow', queue: 'the queue' };
const loadTvSched = loader(async () => {
  const r = await q('tvSchedules', {}, true);
  if (!r.ok) return;
  TSCH = r; renderTvSched();
  const on = (r.items || []).filter(i => i.enabled !== false && !i.over).length;
  $('#setTvSchedSum').textContent = !(r.items || []).length ? 'No TV times yet' : `${items(r.items.length).replace('item', 'time')}${!r.on ? ' · all off' : on ? '' : ' · none on'}`;
  // the card on the TV tab (tsFromLoad: drawing the tab must not ask for this list again — with the window open it went round without end)
  if (typeof modeScreen === 'function' && modeScreen() && TV) { tsFromLoad = true; try { renderTv(); } finally { tsFromLoad = false; } }
});
// ---- the card under Screen settings on every TV tab (Pictures, Videos (loop), YouTube link, Slideshow) ----
let tsCardKey = '';
function tsCard(view) {
  // read again when a TV time changed (the Pi's TV Scheduler version) and once a minute (the "next" moves on)
  const key = `${ST.tv && ST.tv.sv}|${Math.floor(Date.now() / 60000)}`;
  if (key !== tsCardKey) { tsCardKey = key; loadTvSched(); }
  const s = TSCH;
  let sum = 'Show a picture, a video, the slideshow… on the TV at set times', it = null, act = '';
  const nm = (i) => `${esc(i.label)}${i.name && i.name !== i.file && !i.label.includes(i.name) ? ` “${esc(i.name)}”` : ''}`;
  if (s && s.items.length) {
    const cur = s.current ? s.items.find(i => i.id === s.current.id) : null;
    // the next one coming (a skipped showing counts: it shows "Undo skip")
    const at = (i) => { const n = i.skip || i.next; return n ? n.date + n.time : '~'; };
    const next = s.items.filter(i => i.enabled !== false && !i.over && !i.now && (i.skip || i.next)).sort((a, b) => at(a).localeCompare(at(b)))[0];
    if (!s.on) {
      sum = `${items(s.items.length).replace('item', 'time')} · all off`;
      act = '<button type="button" data-tscard="on" title="Switch the TV Scheduler on again">Turn on</button>';
    } else if (cur && !s.current.skipped) {
      it = cur; sum = `On the TV now: <b>${nm(cur)}</b> until ${esc(s.current.until)}`;
      act = `<button type="button" class="danger" data-tscard="stop" title="Stop it now, turn it off…">${icon('stop')} Stop ▾</button>`;
    } else if (cur) {
      it = cur; sum = `Stopped until ${esc(s.current.until)}: ${nm(cur)} — back on at the next time`;
      act = '<button type="button" data-tscard="back" title="Show it on the TV again now">Back to it</button>';
    } else if (next && next.skip) {
      it = next; sum = `Skipped: <b>${esc(whenText(next.skip))}</b> · ${nm(next)}${next.next ? ` — then ${esc(whenText(next.next))}` : ''}`;
      act = `<button type="button" data-tscard="unskip" data-id="${esc(next.id)}" title="Show it at ${esc(whenText(next.skip))} after all">Undo skip</button>`;
    } else if (next) {
      it = next; sum = `Next: <b>${esc(whenText(next.next))}</b> · ${nm(next)}`;
      act = `<button type="button" data-tscard="skip" data-id="${esc(next.id)}" title="Leave out only this showing — the TV time comes back the next time">Skip</button>`;
    } else sum = `${items(s.items.length).replace('item', 'time')} · none coming`;
  }
  const add = { pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'the YouTube link', slideshow: 'the Slideshow' }[view] || '';
  const on = s && s.on && s.current && !s.current.skipped;
  return `<div class="ts-card${on ? ' on-now' : ''}">${it ? tsThumb(it) : `<span class="ts-card-ic">${icon('clock')}</span>`}
    <div class="t"><b>TV Scheduler</b><span class="sub">${sum}</span></div>
    ${act}<button type="button" data-tscard="add" title="A new TV time that shows ${esc(add)}">Add TV time</button>
    <button type="button" class="primary" data-tscard="open">Open</button></div>`;
}
// the card's Skip / Undo skip / Stop ▾ / Back to it / Turn on
async function tsCardAct(b) {
  const a = b.dataset.tscard, s = TSCH, cur = s && s.current;
  const done = () => { loadTvSched(); loadTv(); };
  if (a === 'skip' || a === 'unskip') { await q('tvSchedSkip', { id: b.dataset.id, on: a === 'skip' }); return done(); }
  if (a === 'back') { await q('tvShow', { what: 'sched' }); return done(); }
  if (a === 'on') { await q('tvSchedOn', { on: true }); return done(); }
  if (a === 'stop' && cur) {
    showMenu(b, [
      { label: `Stop now — back on at the next time`, icon: 'stop', action: async () => { await q('tvShow', { what: 'skip' }); done(); } },
      { label: 'Turn this TV time off', icon: 'clock', action: async () => { await q('tvSchedEnable', { id: cur.id, enabled: false }); done(); } },
      { label: 'Turn all TV times off', icon: 'x', danger: true, action: async () => { await q('tvSchedOn', { on: false }); done(); } },
    ], `${cur.label} · until ${cur.until}`);
  }
}
// a new TV time with something already chosen (the card's "Add TV time", a row's "Show at a time…")
async function newTvTime(pre) {
  const r = await q('tvSchedules', {}, true);
  if (r.ok) TSCH = r;
  openModal('#tvSchedModal'); loadTv();
  const d = new Date(), h = (d.getHours() + 1) % 24, pad = (x) => String(x).padStart(2, '0');
  editTvTime({ name: '', from: `${pad(h)}:00`, until: `${pad((h + 1) % 24)}:00`, repeat: 'daily', date: TSCH ? TSCH.today : '', days: [], enabled: true, ...pre });
  setTimeout(() => $('#tsFrom').focus(), 50);
}
$('#modeBox').addEventListener('click', (e) => {
  const c = e.target.closest('[data-tscard]');
  if (c) {
    if (c.dataset.tscard === 'open') { openTvScheduler(); return; }
    if (c.dataset.tscard !== 'add') { tsCardAct(c); return; }
    const t = TV || {}, view = ROUTE;
    newTvTime(view === 'youtube' ? { show: 'youtube', link: t.ytLink || '', title: t.ytTitle || '' } : { show: ['pictures', 'videos', 'slideshow'].includes(view) ? view : 'pictures' });
    return;
  }
  const b = e.target.closest('[data-tvat]'); if (!b || !TV) return;
  const [kind, i] = b.dataset.tvat.split(':');
  const f = ((kind === 'vid' ? TV.videos : kind === 'slide' ? TV.slides : TV.files) || [])[+i]; if (!f) return;
  newTvTime({ show: kind === 'vid' ? 'video' : 'picture', file: f.name, src: kind === 'slide' ? 'slide' : '', name: f.name.replace(/\.[^.]+$/, '') });
});
setInterval(() => { if (typeof modeScreen === 'function' && modeScreen() && TV && document.visibilityState === 'visible') renderTv(); }, 60000);
function openTvScheduler() { showTsList(); openModal('#tvSchedModal'); loadTvSched(); loadTv(); }
function showTsList() { $('#tsEditView').hidden = true; $('#tsListView').hidden = false; $('#tsTitle').textContent = 'TV Scheduler'; tsItem = null; }
// TV changes (a file added, a time switched by the Pi): the window follows
function tvSchedRedraw() { if ($('#tvSchedModal').hidden) return; if (tsItem) tsRenderMore(); else if (!tsFromLoad) loadTvSched(); }
function tsThumb(it) {
  const t = TV || {};
  const one = (list, name, fn) => { const f = (list || []).find(x => x.name === name); return f ? fn(f.name, f.mtime) : tvThumb('', 0); };
  if (it.show === 'picture' && it.src === 'slide') return one(t.slides, it.file, tvSlideThumb);
  if (it.show === 'picture') return one(t.files, it.file, tvThumb);
  if (it.show === 'video') return one(t.videos, it.file, tvVidThumb);
  if (it.show === 'youtube') return tvYtThumb(it.link);
  if (it.show === 'slideshow') { const f = (t.slides || [])[0]; return f ? tvSlideThumb(f.name, f.mtime) : tvThumb('', 0); }
  if (it.show === 'default') return one(t.files, t.defaultFile, tvThumb);
  if (it.show === 'videos') return one(t.videos, t.videoToday, tvVidThumb);
  if (it.show === 'pictures') { const d = (t.days || [])[0]; return d && d.name ? one(t.files, d.name, tvThumb) : tvThumb('', 0); }
  return tvThumb('', 0);
}
function renderTvSched() {
  const s = TSCH; if (!s) return;
  $('#tsOn').checked = !!s.on;
  $('#tsClock').textContent = `Times use the Pi’s clock — now ${s.now}`;
  $('#tsList').classList.toggle('all-off', !s.on);
  $('#tsNormal').innerHTML = `Between these times the TV shows the tab chosen on the start screen — now <b>${esc(TV_NORMAL[s.normal] || 'the pictures')}</b>. A choice by hand (a tab, the default picture, a black screen…) lasts until the next change here.`
    + (s.enabled ? '' : ' <span class="tv-err">The TV screen is disabled — nothing shows until it is enabled.</span>');
  const c = s.current, box = $('#tsNowBox');
  box.hidden = !c;
  if (c) box.innerHTML = `${icon('clock')}<span>${c.skipped ? `Set aside by hand until ${esc(c.until)}: ${esc(c.label)}` : `On the TV now: <b>${esc(c.label)}</b> until ${esc(c.until)}`}</span>`
    + `<button type="button" id="tsNowBtn" class="text-btn">${c.skipped ? 'Back to it' : `Show ${esc(TV_NORMAL[s.normal] || 'the tab chosen')} now`}</button>`;
  const el = $('#tsList');
  if (!s.items.length) {
    el.innerHTML = '<div class="empty">No TV times yet.<br>Press <b>Add TV time</b> to show something else on the TV at set times — for example the pictures 07:00–08:00 every day.</div>';
    return;
  }
  el.innerHTML = s.items.map(it => {
    const next = it.now ? (it.skipped ? 'set aside' : 'on now') : it.over ? 'over' : it.enabled === false ? 'off' : (it.next ? whenText(it.next) : '—') + (it.skip ? ` (skips ${whenText(it.skip)})` : '');
    return `<div class="row sched-row${it.enabled !== false && !it.over ? '' : ' off'}${it.now && !it.skipped ? ' on-now' : ''}" data-id="${esc(it.id)}">
      <input type="checkbox" class="sched-en" data-act="enable" title="This TV time on / off" ${it.enabled !== false ? 'checked' : ''}>
      ${tsThumb(it)}
      <div class="t"><div>${esc(it.from)}–${esc(it.until)} · ${esc(it.label)}</div>
        <div class="sub">${it.name ? esc(it.name) + ' · ' : ''}${esc(it.when)}${it.missing ? ' · <span class="se-where gone">the file is not on the Pi</span>' : ''}</div></div>
      <span class="sub sched-next">${esc(next)}</span>
      <button class="icon-btn small" data-act="edit" title="Edit">${icon('edit')}</button>
      <button class="icon-btn small" data-act="delete" title="Delete">${icon('trash')}</button>
    </div>`;
  }).join('');
}
$('#tsOn').addEventListener('change', (e) => q('tvSchedOn', { on: e.target.checked }).then(() => { loadTvSched(); loadTv(); }));
$('#tsAddBtn').onclick = () => editTvTime(null);
$('#tsNowBox').addEventListener('click', async (e) => {
  if (!e.target.closest('#tsNowBtn') || !TSCH || !TSCH.current) return;
  await q('tvShow', { what: TSCH.current.skipped ? 'sched' : 'skip' });
  loadTvSched(); loadTv();
});
$('#tsList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]'); if (!row || !TSCH) return;
  const id = row.dataset.id, it = TSCH.items.find(x => x.id === id); if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'enable') { await q('tvSchedEnable', { id, enabled: e.target.checked }); loadTvSched(); loadTv(); return; }
  if (act === 'delete') {
    if (await confirmBox({ message: `Delete the TV time ${it.from}–${it.until} “${it.name || it.label}”?`, detail: 'The pictures and videos themselves are not touched.', ok: 'Delete', danger: true })) { await q('tvSchedDelete', { id }); loadTvSched(); loadTv(); }
    return;
  }
  editTvTime(it);
});
function editTvTime(it) {
  const today = TSCH ? TSCH.today : '';
  tsItem = it ? JSON.parse(JSON.stringify(it)) : { name: '', from: '07:00', until: '08:00', show: 'pictures', repeat: 'daily', date: today, days: [], enabled: true };
  if (!Array.isArray(tsItem.days)) tsItem.days = [];
  if (!tsItem.date) tsItem.date = today;
  tsItem.ui = tsItem.repeat === 'date' && tsItem.date === today ? 'today' : tsItem.repeat || 'daily';
  $('#tsTitle').textContent = it && it.id ? 'Edit TV time' : 'New TV time';
  $('#tsListView').hidden = true; $('#tsEditView').hidden = false;
  $('#tsName').value = tsItem.name || '';
  $('#tsFrom').value = tsItem.from; $('#tsUntil').value = tsItem.until;
  $('#tsDate').value = tsItem.date || '';
  $('#tsEnabled').checked = tsItem.enabled !== false;
  renderTsEditor();
}
function renderTsEditor() {
  const it = tsItem; if (!it) return;
  // (the YouTube link only where this Pi has YouTube, or a time that already shows one)
  // (no "Black screen" to choose any more — a TV time that already shows it keeps it, and the button stays while that time is edited)
  $('#tsShow').innerHTML = TS_SHOWS.filter(([k]) => (k !== 'youtube' || (ST.tvModes || []).includes('youtube') || it.show === 'youtube') && (k !== 'black' || it.show === 'black')).map(([k, l]) => `<button type="button" data-show="${k}"${it.show === k ? ' class="on"' : ''}>${esc(l)}</button>`).join('');
  tsRenderMore();
  $$('#tsRepeat button').forEach(b => b.classList.toggle('on', b.dataset.r === it.ui));
  $('#tsDateRow').hidden = it.ui !== 'date';
  $('#tsDays').hidden = it.ui !== 'days';
  $$('#tsDays button').forEach(b => b.classList.toggle('on', it.days.includes(+b.dataset.d)));
}
const tsFiles = (it) => (it.show === 'video' ? TV && TV.videos : it.src === 'slide' ? TV && TV.slides : TV && TV.files) || [];
function tsRenderMore() {
  const it = tsItem, el = $('#tsMore'); if (!it || !el) return;
  const t = TV || {};
  const a0 = document.activeElement, typing = a0 && a0.id === 'tsYt' ? { s: a0.selectionStart, e: a0.selectionEnd } : null;
  el.classList.toggle('portrait', +t.rotate === 90 || +t.rotate === 270);
  if (it.show === 'picture' || it.show === 'video') {
    const vid = it.show === 'video', slide = !vid && it.src === 'slide', list = tsFiles(it);
    const srcSeg = vid ? '' : `<div class="seg yt-seg ts-src"><button type="button" data-tssrc=""${slide ? '' : ' class="on"'}>TV pictures</button><button type="button" data-tssrc="slide"${slide ? ' class="on"' : ''}>Slideshow pictures</button></div>`;
    el.innerHTML = `${srcSeg}<div class="sub">${vid ? 'Click a video from <b>Videos (loop)</b> — it plays again and again, without a break, at this time' : `Click the picture to show at this time — from ${slide ? 'the slideshow’s pictures' : 'the TV’s pictures'}`} — or add one from this computer.</div>
      ${list.length ? `<div class="tv-days tv-pick-grid">${list.map((f, i) => `<button type="button" class="tv-day${f.name === it.file ? ' today' : ''}" data-tsfile="${i}" title="${esc(f.name)}">${vid ? tvVidThumb(f.name, f.mtime) : slide ? tvSlideThumb(f.name, f.mtime) : tvThumb(f.name, f.mtime)}<span class="tv-dn">${esc(f.name)}</span></button>`).join('')}</div>`
        : `<div class="sub ts-none">${vid ? 'No loop videos on the Pi yet.' : slide ? 'No slideshow pictures yet.' : 'No pictures on the Pi yet.'}</div>`}
      <div class="set-row inline"><button type="button" id="tsAddFile">${vid ? 'Add a video from this computer…' : slide ? 'Add a slideshow picture from this computer…' : 'Add a picture from this computer…'}</button>${it.file ? `<span class="sub">Chosen: <b>${esc(it.file)}</b></span>` : ''}</div>`;
  } else if (it.show === 'youtube') {
    const links = t.ytLinks || [], live = Array.isArray(LIVE) ? LIVE : [];
    el.innerHTML = `<div class="set-row inline"><input id="tsYt" type="text" placeholder="Paste a YouTube link — a video, a live stream, a playlist or a channel’s …/live page" spellcheck="false" autocomplete="off" value="${esc(it.link || '')}"></div>
      ${live.length ? `<div class="sub">Live channels:</div><div class="tv-live-row">${live.map((c, i) => `<button type="button" class="tv-live${liveKey(c.url) === liveKey(it.link) ? ' on' : ''}" data-tslive="${i}">${icon('yt')}<span>${esc(c.name)}</span></button>`).join('')}</div>` : ''}
      ${links.length ? `<div class="sub">Or one played before:</div><div class="ts-links">${links.map((l, i) => `<button type="button" data-tslink="${i}"${l.link === it.link ? ' class="on"' : ''} title="${esc(l.link)}">${tvYtThumb(l.link)}<span>${esc(l.title || l.link)}</span></button>`).join('')}</div>` : ''}`;
    const inp = $('#tsYt');
    if (typing && inp) { inp.focus(); try { inp.setSelectionRange(typing.s, typing.e); } catch {} }
  } else {
    el.innerHTML = `<div class="set-note">${esc({
      pictures: 'The picture of the day (named after the date, e.g. 27-11-2026.jpg) — else the default picture.',
      videos: 'The video of the day from Videos (loop) (1.mp4 … 31.mp4, or 27-11-2026.mp4), in a loop — else the default video.',
      slideshow: 'The slideshow’s pictures with its background music.',
      default: 'The default picture with the text and QR codes (the default screen).',
      black: 'Nothing on the screen — for the night, or a class without pictures.',
    }[it.show] || '')}</div>`;
  }
}
$('#tsShow').addEventListener('click', (e) => { const b = e.target.closest('[data-show]'); if (!b || !tsItem) return; tsItem.show = b.dataset.show; renderTsEditor(); });
$('#tsMore').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !tsItem || !TV) return;
  if (b.dataset.tsfile !== undefined) { const f = tsFiles(tsItem)[+b.dataset.tsfile]; if (f) { tsItem.file = f.name; tsRenderMore(); } }
  else if (b.dataset.tssrc !== undefined) {
    if ((tsItem.src || '') !== b.dataset.tssrc) { tsItem.src = b.dataset.tssrc; if (!tsFiles(tsItem).some(f => f.name === tsItem.file)) tsItem.file = ''; }
    tsRenderMore();
  } else if (b.dataset.tslink !== undefined) { const l = (TV.ytLinks || [])[+b.dataset.tslink]; if (l) { tsItem.link = l.link; tsItem.title = l.title || ''; tsRenderMore(); } }
  else if (b.dataset.tslive !== undefined) { const c = (LIVE || [])[+b.dataset.tslive]; if (c) { tsItem.link = c.url; tsItem.title = c.name + ' — live'; tsRenderMore(); } }
  else if (b.id === 'tsAddFile') {
    if (tsItem.show === 'video') tvPick('custom', false, 'video');
    else if (tsItem.src === 'slide') tvPick('', false, 'slide');
    else tvPick('custom', false);
    tsUpWait = tsItem.show;
  }
});
$('#tsMore').addEventListener('input', (e) => { if (e.target.id === 'tsYt' && tsItem) { tsItem.link = e.target.value; tsItem.title = ''; } });
$('#tsRepeat').addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b || !tsItem) return; tsItem.ui = b.dataset.r; if (tsItem.ui === 'days' && !tsItem.days.length) tsItem.days = [0, 1, 2, 3, 4, 5, 6]; renderTsEditor(); });
$('#tsDays').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]'); if (!b || !tsItem) return;
  const d = +b.dataset.d;
  tsItem.days = tsItem.days.includes(d) ? tsItem.days.filter(x => x !== d) : [...tsItem.days, d];
  renderTsEditor();
});
$('#tsCancel').onclick = () => { showTsList(); loadTvSched(); };
$('#tsSave').onclick = async () => {
  const it = tsItem; if (!it) return;
  const from = $('#tsFrom').value, until = $('#tsUntil').value;
  if (!/^\d{2}:\d{2}$/.test(from) || !/^\d{2}:\d{2}$/.test(until)) { toast('Choose the start time and the end time', true); return; }
  if (it.show === 'youtube' && !String(it.link || '').trim()) { toast('Paste a YouTube link, or choose one', true); $('#tsYt')?.focus(); return; }
  const x = {
    id: it.id, name: $('#tsName').value.trim(), from, until, show: it.show,
    file: it.show === 'picture' || it.show === 'video' ? it.file || '' : '', src: it.show === 'picture' ? it.src || '' : '',
    link: it.show === 'youtube' ? String(it.link || '').trim() : '', title: it.title || '',
    repeat: it.ui === 'today' ? 'date' : it.ui, date: it.ui === 'today' ? (TSCH ? TSCH.today : '') : $('#tsDate').value, days: it.days, enabled: $('#tsEnabled').checked,
  };
  const r = await q('tvSchedSave', x);
  if (r.ok) { showTsList(); loadTvSched(); loadTv(); }
};

// ================= FOLLOWING THE PI'S STATE (core.js calls this with every update) =================
let schvSeen = null;
function schedState() {
  schedShowNow(); renderSoon(); showSleep();
  const u = $('#undoQueueBtn'); u.hidden = !ST.q.undo;
  if (!$('#playlistModal').hidden) renderPlaylists();
  if (!$('#settingsModal').hidden) showPlayback();
  // a schedule changed (saved from another page, or one played): the open window follows
  if (ST.q.schv !== schvSeen) { const first = schvSeen === null; schvSeen = ST.q.schv; if (!first && (!$('#schedModal').hidden && !seItem || !$('#settingsModal').hidden)) loadSchedules(); }
}
