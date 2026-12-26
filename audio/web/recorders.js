// ================= RECORDERS 1, 2 AND 3 =================
// Three recorders beside the Recorder. Each has its own name, sound input, volume, format, folder and times at which it
// records by itself; all of them, and the Recorder, can record at the same time — each from a sound input of its own.
// The Pi does all of it (server/audio/rec-rack.js): it records, knows when each one is due and what is wrong, and gives
// the words under each name. This page only draws: “REC 1 2 3” in the top bar (red: recording, orange: something is
// wrong), the window with a row for each, one recorder's settings, and the two ticks in Settings › Recording.
// Only Recorder 1 is there at first; 2 and 3 are turned on in Settings › Recording.
'use strict';

var RACK = null;                                 // rackInfo: { units, inputs, outLabel, note, sourceNote, splitList, silenceList, … }
var rk = null;                                   // one recorder's settings while they are edited: { n, c }
var rackBusy = new Set();                        // the recorders whose Record / Stop is on its way to the Pi
var rackFilesOpen = null;                        // the last recordings shown under a row: { n, folder, files }
var rackDrawn = '', rackSig = '', rackBtnSig = '', rackShownLv = [0, 0, 0], rackTestLv = 0, rackPolling = false;
const RACK_KBPS = [64, 96, 128, 192, 256, 320];
const rackList = () => (Array.isArray(ST.rack) ? ST.rack : []);        // (status.rack: what each one is doing now)
const rackUnit = (n) => (RACK && Array.isArray(RACK.units) && RACK.units.find(u => u.n === n)) || null;
const rackNameOf = (u) => (u && u.name) || `Recorder ${(u ? u.n : 0) + 1}`;
const rackFileOf = (f) => String(f || '').split(/[\\/]/).pop();
const rackFmt = (c) => (c.format === 'mp3' ? `MP3 ${c.kbps || 192}${c.mono ? ' mono' : ''}` : `${String(c.format || 'mp3').toUpperCase()}${c.mono ? ' mono' : ''}`);
// why the Pi did not do it, in words (q() answers 'offline' when the Pi can't be reached)
const rackWhy = (r, none) => (r && r.error === 'offline' ? 'Not connected to the Pi — try again in a moment' : (r && r.error) || none);
// how long it has been recording: the whole recording, over all its files (it counts on between two states of the Pi)
function rackSecs(u) {
  if (!u || !u.on) return 0;
  return Math.max(+u.allSecs || 0, +u.secs || 0) + Math.max(0, u.secsAt ? (srvNow() - u.secsAt) / 1000 : 0);
}
async function rackLoad() {
  const r = await q('rackInfo', {}, true);
  RACK = r && r.ok !== false && Array.isArray(r.units) ? r : null;
  return RACK;
}

// ---------------- “REC 1 2 3” in the top bar ----------------
// → what the button shows: red = it records, orange = something is wrong (also: it records, but no sound comes in)
function rackBtnParts(list) {
  const used = list.filter(u => u.use);
  return { hidden: !list.length,                 // (a Pi without these recorders: no button)
    marks: [0, 1, 2].map((n) => { const u = list[n]; return { hidden: !(u && u.use), cls: !u ? '' : [u.on ? 'on' : '', u.bad ? 'bad' : ''].filter(Boolean).join(' ') }; }),
    any: used.some(u => u.on || u.bad),
    title: `${used.length > 1 ? `Recorders ${used.map(u => u.n + 1).join(', ')} — each with its` : 'Recorder 1 — with its'} own sound card, format, folder and times\n`
      + used.map(u => `${u.n + 1} · ${rackNameOf(u)}: ${u.state || (u.on ? 'Records' : 'Ready')}`).join('\n') };
}
function rackBtnShow() {
  const p = rackBtnParts(rackList()), sig = JSON.stringify(p);
  if (sig === rackBtnSig) return;
  rackBtnSig = sig;
  const b = $('#rackBtn');
  b.hidden = p.hidden; b.classList.toggle('any', p.any); b.title = p.title;
  $$('#rackBtn b').forEach((el, n) => { el.hidden = p.marks[n].hidden; el.className = p.marks[n].cls; });
}

// ---------------- the window: a row for each recorder ----------------
function rackInputWords(c) {
  const o = ((RACK && RACK.inputs) || []).find(d => d.id === c.input);
  return o ? o.label : c.input ? `${c.inputName || c.input} — not connected` : 'No sound input chosen';
}
function rackRowHtml(u) {
  const unit = rackUnit(u.n), c = unit && unit.settings, words = u.state || (u.on ? 'Records' : 'Ready'), busy = rackBusy.has(u.n) || !!u.starting;
  const fmt = c ? `${rackInputWords(c)} · ${rackFmt(c)}${c.split ? ` · ${recSplitWords(c.split)}` : ''}` : '';
  const where = c ? `${rackInputWords(c)}\n${rackFmt(c)}\n${unit.folder || ''}${unit.free ? ` — ${sizeWords(unit.free)} free` : ''}` : '';
  const f = rackFilesOpen && rackFilesOpen.n === u.n ? rackFilesOpen : null;
  return `<div class="rack-row${u.on ? ' on' : ''}" data-n="${u.n}">
      <span class="rack-no">${u.n + 1}</span>
      <div class="t"><div class="rack-name">${esc(rackNameOf(u))}</div><div class="sub rack-state${u.bad ? ' bad' : ''}" title="${esc(words)}">${esc(words)}</div><div class="sub rack-fmt" title="${esc(where)}">${esc(fmt)}</div></div>
      <span class="rack-clock" id="rackClock${u.n}"${u.on && u.file ? ` title="${esc(`${u.part > 1 ? `File ${u.part}: ` : ''}${rackFileOf(u.file)}`)}"` : ''}>${hmsOf(rackSecs(u))}</span>
      ${u.on ? `<button data-act="rec" title="Stop this recorder and save its file"${busy ? ' disabled' : ''}>${svg('stop')}<span>Stop</span></button>`
    : `<button data-act="rec" class="rack-go" title="Start this recorder now"${busy ? ' disabled' : ''}>${svg('rec')}<span>Record</span></button>`}
      <button class="icon-btn small" data-act="files" title="Its last recordings — copy one to this computer">${icon('folderOpen')}</button>
      <button class="icon-btn small" data-act="set" title="Its settings: sound card, format, folder and times">${icon('gear')}</button>
      <div class="rec-bar rack-lv" title="How loud the sound is (while it records)"><i id="rackLv${u.n}"></i></div>${f ? rackFilesHtml(f) : ''}
    </div>`;
}
function rackFilesHtml(f) {
  const files = (f.files || []).slice(0, 8);
  return `<div class="rack-files"><div class="sub">${esc(f.folder || '')}</div>${files.length ? files.map(x => `<div class="rack-file"><span class="n" title="${esc(x.name)}">${esc(x.name)}</span><span class="sub">${x.recording ? 'recording now' : esc(sizeWords(x.size))}</span>${
    x.recording ? '' : `<button data-rackdl="${esc(x.name)}" title="Copy the recording to this computer">${svg('download')}<span>Download</span></button>`}</div>`).join('')
    : `<div class="sub">${f.error ? esc(f.error) : 'No recordings in this folder yet.'}</div>`}</div>`;
}
// the rows are drawn again only when something in them is different; the times and the meters move in between
function rackListDraw() {
  if ($('#rackModal').hidden || $('#rackListView').hidden) return;
  const l = rackList(), html = l.filter(u => u.use).map(rackRowHtml).join('');
  if (html !== rackDrawn) { rackDrawn = html; $('#rackList').innerHTML = html; }
  $('#rackMore').hidden = !l.length || l.every(u => u.use);
  rackClocks();
}
function rackClocks() {
  for (const u of rackList()) if (u.use && u.on) { const t = hmsOf(rackSecs(u)), el = $('#rackClock' + u.n); if (el && el.textContent !== t) el.textContent = t; }
}
function rackListShow() {
  rk = null; rackTestLv = 0;
  $('#rackListView').hidden = false; $('#rackEditView').hidden = true; $('#rackTitle').textContent = 'Recorders';
  rackDrawn = ''; rackListDraw();
}
function openRack() {
  openModal('#rackModal'); rackListShow();           // (the rows at once, from the Pi's state; input and format when its answer is in)
  rackLoad().then(() => rackListDraw());
  rackPoll();
}
// Record / Stop, its last recordings, its settings
async function rackClick(e) {
  const dl = e.target.closest('[data-rackdl]'), row = e.target.closest('.rack-row'), b = e.target.closest('[data-act]');
  if (!row) return;
  const n = +row.dataset.n, u = rackList()[n]; if (!u) return;
  if (dl) {
    const a = document.createElement('a');
    a.href = '/api/recording?name=' + encodeURIComponent(dl.dataset.rackdl) + '&rack=' + n + '&k=' + encodeURIComponent(KEY);
    a.download = dl.dataset.rackdl;
    document.body.appendChild(a); a.click(); a.remove();
    return;
  }
  if (!b) return;
  if (b.dataset.act === 'files') { if (rackFilesOpen && rackFilesOpen.n === n) { rackFilesOpen = null; rackListDraw(); } else rackFilesLoad(n); return; }
  if (b.dataset.act === 'set') return rackEdit(n);
  if (rackBusy.has(n)) return;
  if (u.on) {
    const part = u.part > 1 ? ` (file ${u.part})` : '';
    if (!(await confirmBox({ message: `Stop “${rackNameOf(u)}” and save its recording?`, detail: `${rackFileOf(u.file)}${part} — ${hmsOf(rackSecs(u))} recorded.${u.planned ? ' It was started by its times: it does not start again for this one.' : ''}`, ok: 'Stop and save' }))) return;
    if (!(rackList()[n] || {}).on) return;                   // (it ended by itself meanwhile)
  }
  rackBusy.add(n); rackListDraw();
  try { await q(u.on ? 'rackStop' : 'rackStart', { n }); } finally { rackBusy.delete(n); rackListDraw(); }       // (what it says is shown; the row follows the Pi's next state)
}
async function rackFilesLoad(n) {
  const r = await q('rackFiles', { n }, true);
  rackFilesOpen = r && r.ok !== false && Array.isArray(r.files) ? { n, folder: r.folder || '', files: r.files } : { n, folder: '', files: [], error: rackWhy(r, 'The Pi did not answer') };
  rackListDraw();
}
// the meters: −60 … 0 dB. A row's moves while it records; the editor's shows the chosen input (the Pi listens to it
// while this is asked — it stops by itself three seconds after the last time)
const rackPos = (p) => (p > 0.001 ? Math.max(0, Math.min(1, (20 * Math.log10(p) + 60) / 60)) : 0);
function rackBar(el, pos, clip) { if (!el) return; el.style.width = (pos * 100).toFixed(1) + '%'; el.className = pos > 0.98 || clip ? 'clip' : pos > 0.85 ? 'hot' : ''; }
async function rackPollOnce() {
  const asks = connected && !document.hidden;
  if (rk) {
    const me = rk, note = $('#rkSourceState');
    const r = asks && me.c.input ? await q('rackLevels', { n: me.n, input: me.c.input, gain: me.c.gain }, true) : null;
    if (rk !== me) return;
    const ok = r && r.ok !== false, p = ok ? Math.max(+r.l || 0, +r.r || 0) : 0;
    rackTestLv = Math.max(rackPos(p), rackTestLv - 0.12); rackBar($('#rkLevel'), rackTestLv, ok && r.clip);
    const words = !me.c.input ? 'Choose the sound input it records from' : !ok ? '' : r.error ? r.error : 'The bar moves when sound comes in';       // (no answer: the page says elsewhere that the Pi is away)
    if (note.textContent !== words) { note.textContent = words; note.classList.toggle('bad', !me.c.input || !!(ok && r.error)); }
    return;
  }
  for (const u of rackList()) {
    if (!u.use) continue;
    const r = asks && u.on ? await q('rackLevels', { n: u.n }, true) : null, ok = r && r.ok !== false;
    rackShownLv[u.n] = Math.max(ok ? rackPos(Math.max(+r.l || 0, +r.r || 0)) : 0, rackShownLv[u.n] - 0.12);
    rackBar($('#rackLv' + u.n), rackShownLv[u.n], ok && r.clip);
  }
  rackClocks();
}
// (only while the window is open: with it closed the Pi is asked nothing)
async function rackPoll() {
  if (rackPolling) return;
  rackPolling = true;
  try {
    while (!$('#rackModal').hidden && !keyIsGone) { await rackPollOnce(); await new Promise(res => setTimeout(res, 200)); }
  } finally { rackPolling = false; }
}

// ---------------- one recorder's settings ----------------
const RACK_EDIT_HTML = `
  <div class="set-note warn" id="rkRunning" hidden>It is recording now. The name, input, format and folder count from its next recording; the volume and the end of its time at once.</div>
  <label class="set-row">Name <input id="rkName" type="text" maxlength="60" autocomplete="off" spellcheck="false"></label>
  <h4>Record from</h4>
  <div class="set-row"><select id="rkSource" aria-label="Record from" title="The sound inputs of the Pi’s other sound cards (the card the player plays on is left out)"></select><button id="rkRefresh" title="Look for sound inputs again (after plugging a USB sound card in)">Refresh</button></div>
  <div class="rk-level"><div class="rec-bar"><i id="rkLevel"></i></div><span class="sub" id="rkSourceState"></span></div>
  <div class="rec-vol"><span>Volume</span><input type="range" id="rkGain" class="range" min="0" max="200" step="1" value="100" aria-label="Recording volume" title="Double-click: back to 100 %"><b id="rkGainNum">100%</b></div>
  <div class="set-note" id="rkSourceNote"></div>
  <h4>File</h4>
  <div class="set-row inline"><label class="rk-f">Format <select id="rkFormat"><option value="mp3">MP3 — small</option><option value="wav">WAV — nothing lost</option><option value="flac">FLAC — nothing lost, smaller</option></select></label>
    <label class="rk-f" id="rkKbpsRow">Quality <select id="rkKbps">${RACK_KBPS.map(k => `<option value="${k}">${k} kbps</option>`).join('')}</select></label>
    <label class="set-row check rk-f"><input type="checkbox" id="rkMono"> Mono</label></div>
  <label class="set-row">New file <select id="rkSplit"><option value="0">One file for the whole recording</option><option value="15">Every 15 minutes</option><option value="30">Every 30 minutes</option><option value="60">Every hour, on the hour</option><option value="120">Every 2 hours</option><option value="240">Every 4 hours</option></select></label>
  <div class="pl-folder">${icon('folder')}<div class="t"><div>Saved in</div><div class="sub" id="rkFolder"></div></div><button id="rkChoose" title="A folder on the Pi, a pendrive or a NAS">Choose…</button></div>
  <div class="set-note" id="rkFile"></div>
  <h4>Times</h4>
  <label class="set-row check"><input type="checkbox" id="rkOn"> Record by itself at these times</label>
  <div id="rkWhen" hidden>
    <div class="rk-times" id="rkTimes"></div>
    <button id="rkAdd">${icon('plus')} Add a time</button>
    <div class="rk-days"><span class="seg se-seg" id="rkRepeat"><button type="button" data-r="daily">Every day</button><button type="button" data-r="days">Chosen days</button><button type="button" data-r="date">One date</button></span></div>
    <div class="se-days" id="rkDays" hidden><button type="button" data-d="1">Mon</button><button type="button" data-d="2">Tue</button><button type="button" data-d="3">Wed</button><button type="button" data-d="4">Thu</button><button type="button" data-d="5">Fri</button><button type="button" data-d="6">Sat</button><button type="button" data-d="0">Sun</button></div>
    <div class="set-row" id="rkDateRow" hidden><input id="rkDate" type="date"></div>
    <div class="set-note">These times use the Pi’s clock. They do not follow “Scheduler on”.</div>
  </div>
  <label class="set-row rk-warn">Warn when no sound comes in <select id="rkSilence"><option value="0">Never</option><option value="30">After 30 seconds</option><option value="60">After a minute</option><option value="120">After 2 minutes</option><option value="300">After 5 minutes</option></select></label>
  <div class="set-note warn" id="rkProblem" hidden></div>
  <div class="yt-actions"><button id="rkCancel">Cancel</button><button id="rkSave" class="primary">Save</button></div>`;
const RK_HM = /^([01]\d|2[0-3]):[0-5]\d$/;
// how long a row records: '1 h', '1 h 30 min', 'until you press Stop', '…, until the next day'
function rackSpanWords(e) {
  if (!RK_HM.test(e.t)) return '';
  if (!RK_HM.test(e.until) || e.until === e.t) return 'until you press Stop';
  const m = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5); let d = m(e.until) - m(e.t); const next = d <= 0; if (next) d += 1440;
  return `${d >= 60 ? Math.floor(d / 60) + ' h ' : ''}${d % 60 ? d % 60 + ' min' : ''}`.trim() + (next ? ', until the next day' : '');
}
const rackTimesHtml = (times) => times.map((e, i) => `<div class="rk-time" data-i="${i}"><label>from <input type="time" step="60" data-k="t" value="${esc(e.t)}"></label><label>to <input type="time" step="60" data-k="until" value="${esc(e.until)}" title="Empty: it records until you press Stop"></label><span class="sub" id="rkSpan${i}">${esc(rackSpanWords(e))}</span><button class="icon-btn small" data-act="del" title="Take this time out">${icon('x')}</button></div>`).join('');
// the inputs to choose from: the Pi's list, each with the others that have chosen it (usedBy: [{ n, name }], n −1: the
// Recorder); one that is not connected now stays in the list, so it is not lost by a look
function rackInputOptions(inputs, c, unit) {
  const opts = inputs.map((d) => {
    const more = (d.usedBy || []).filter(x => x && (!unit || x.n !== unit.n)).map(x => (x.n === -1 ? 'the Recorder' : `“${x.name}”`));
    const too = !more.length ? '' : ` — ${more.length > 1 ? `${more.slice(0, -1).join(', ')} and ${more[more.length - 1]} record` : `${more[0]} records`} from it too`;
    return `<option value="${esc(d.id)}">${esc(d.label + too)}</option>`;
  });
  if (c.input && !inputs.some(d => d.id === c.input)) opts.unshift(`<option value="${esc(c.input)}">${esc(c.inputName || c.input)} — not connected</option>`);
  if (!c.input) opts.unshift(`<option value="">${inputs.length ? 'Choose a sound input…' : 'No sound input found'}</option>`);
  return opts.join('');
}
// “Recorder 1 2026-12-26 07-00-00.mp3 — one hour is about 86 MB”: the Pi's example, with the name and format as they are now
function rackFileWords(unit, c, typed) {
  const name = String(typed || '').trim() || `Recorder ${unit.n + 1}`, s = unit.settings || {};
  const stamp = /(\d{4}-\d\d-\d\d \d\d-\d\d-\d\d)\.[a-z0-9]+$/i.exec(String(unit.fileExample || ''));
  const same = c.format === s.format && c.kbps === s.kbps && !!c.mono === !!s.mono;
  const per = same && unit.perHour ? unit.perHour : c.format === 'mp3' ? c.kbps * 125 * 3600 : 48000 * 2 * (c.mono ? 1 : 2) * 3600 * (c.format === 'flac' ? 0.6 : 1);
  const free = (c.folder || '') === (s.folder || '') && unit.free ? ` · ${sizeWords(unit.free)} free in its folder${unit.free < ((RACK && RACK.minFree) || 524288000) ? ' — too little: it would not start' : ''}` : '';
  return `${name} ${stamp ? stamp[1] : 'YYYY-MM-DD HH-MM-SS'}.${c.format} — one hour is about ${sizeWords(per)}${free}`;
}
async function rackEdit(n) {
  if (!rackUnit(n) && !(await rackLoad())) return toast('The Pi did not answer — try again in a moment', true);
  const unit = rackUnit(n); if (!unit) return;
  rk = { n, c: JSON.parse(JSON.stringify(unit.settings || {})) };
  const c = rk.c;
  c.times = Array.isArray(c.times) ? c.times.map(e => ({ t: String(e.t || ''), until: String(e.until || '') })) : []; c.days = Array.isArray(c.days) ? c.days : [];
  rackTestLv = 0;
  $('#rackListView').hidden = true; $('#rackEditView').hidden = false; $('#rackTitle').textContent = `Recorder ${n + 1}`;
  for (const [sel, list] of [['#rkSplit', RACK.splitList], ['#rkSilence', RACK.silenceList]]) if (Array.isArray(list) && list.length) $(sel).innerHTML = list.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
  if (Array.isArray(RACK.kbpsList) && RACK.kbpsList.length) $('#rkKbps').innerHTML = RACK.kbpsList.map(k => `<option value="${esc(k)}">${esc(k)} kbps</option>`).join('');
  $('#rkName').value = c.name || ''; $('#rkName').placeholder = `Recorder ${n + 1}`; $('#rkFormat').value = c.format || 'mp3'; $('#rkKbps').value = String(c.kbps || 192); $('#rkMono').checked = !!c.mono;
  $('#rkGain').value = String(c.gain ?? 100); $('#rkSplit').value = String(c.split || 0); $('#rkSilence').value = String(c.silence ?? 60); $('#rkOn').checked = !!c.enabled; $('#rkDate').value = c.date || '';
  $('#rkProblem').hidden = true; $('#rkSourceState').textContent = '';
  rackEditInputs(); rackEditShow();
  openModal('#rackModal'); rackPoll();
}
function rackEditInputs() {
  if (!rk || !RACK) return;
  const inputs = RACK.inputs || [], sel = $('#rkSource'), note = $('#rkSourceNote');
  sel.innerHTML = rackInputOptions(inputs, rk.c, rackUnit(rk.n)); sel.value = rk.c.input || '';
  note.textContent = !inputs.length ? `${RACK.note || 'A Raspberry Pi has no sound input of its own: connect a USB sound card with a microphone or line input — another card than the one the player plays on.'} Then press Refresh.`
    : `${RACK.sourceNote || ''}${RACK.outLabel ? ` The player plays on “${RACK.outLabel}” — that card is never recorded from.` : ''}`.trim();
  note.classList.toggle('warn', !inputs.length); note.hidden = !note.textContent;
}
function rackEditShow() {
  if (!rk) return;
  const c = rk.c, unit = rackUnit(rk.n) || { n: rk.n, settings: {} }, u = rackList()[rk.n];
  $('#rkTimes').innerHTML = rackTimesHtml(c.times);
  rackEditNotes();
  $$('#rkRepeat button').forEach(b => b.classList.toggle('on', b.dataset.r === (c.repeat || 'daily')));
  $('#rkDays').hidden = c.repeat !== 'days'; $$('#rkDays button').forEach(b => b.classList.toggle('on', c.days.includes(+b.dataset.d)));
  $('#rkDateRow').hidden = c.repeat !== 'date';
  $('#rkWhen').hidden = !c.enabled;
  $('#rkFolder').textContent = c.folder || (!(unit.settings || {}).folder && unit.folder) || (RACK && RACK.defaultFolder) || '';
  $('#rkRunning').hidden = !(u && u.on);
}
function rackEditNotes() {
  const c = rk.c, unit = rackUnit(rk.n) || { n: rk.n, settings: {} };
  $('#rkKbpsRow').hidden = c.format !== 'mp3';
  $('#rkGainNum').textContent = (c.gain ?? 100) + '%'; $('#rkGain').style.setProperty('--p', ((c.gain ?? 100) / 2) + '%');
  $('#rkFile').textContent = rackFileWords(unit, c, $('#rkName').value);
}
// a new row: an hour that begins where the last one ends (the first: the next full hour by the Pi's clock)
function rackAddTime() {
  const last = rk.c.times[rk.c.times.length - 1], from = last && RK_HM.test(last.until) ? last.until : `${String((clockParts(srvNow()).h + 1) % 24).padStart(2, '0')}:00`;
  rk.c.times.push({ t: from, until: `${String((+from.slice(0, 2) + 1) % 24).padStart(2, '0')}${from.slice(2)}` });
}
// Save: the Pi looks at everything (two times that run into each other, a date that is over, the input, the folder)
// and answers with the editor's words when something is wrong
async function rackSaveNow() {
  if (!rk) return;
  const me = rk, say = (w) => { $('#rkProblem').textContent = w; $('#rkProblem').hidden = !w; if (w) $('#rkProblem').scrollIntoView({ block: 'nearest' }); };
  const item = { ...me.c, name: $('#rkName').value }; delete item.use;
  $('#rkSave').disabled = true;
  let r; try { r = await q('rackSave', { n: me.n, item }, true); } finally { $('#rkSave').disabled = false; }
  if (rk !== me) return;
  if (!r || r.ok === false) return say(r && r.cancelled ? '' : rackWhy(r, 'The Pi did not answer — nothing was saved'));
  if (r.unit && RACK) RACK.units = RACK.units.map(x => (x.n === me.n ? r.unit : x));
  toast([r.msg || `Recorder ${me.n + 1}: saved`, r.note].filter(Boolean).join('. '));
  rackListShow();
  rackLoad().then(() => rackListDraw());           // (which inputs the others have chosen, the room on its drive)
}
// the editor is put into the window once; what is in it is filled in by rackEdit
function rackEditWire() {
  $('#rackEditView').innerHTML = RACK_EDIT_HTML;
  const on = (sel, type, f) => $(sel).addEventListener(type, (e) => (rk ? f(e) : undefined));
  on('#rkName', 'input', rackEditNotes);
  on('#rkSource', 'change', (e) => { const o = ((RACK && RACK.inputs) || []).find(d => d.id === e.target.value); rk.c.input = e.target.value; rk.c.inputName = o ? o.label : rk.c.inputName || ''; rackTestLv = 0; });
  on('#rkRefresh', 'click', async () => { const me = rk; await rackLoad(); if (rk === me) rackEditInputs(); });
  on('#rkGain', 'input', (e) => { rk.c.gain = +e.target.value; rackEditNotes(); });
  on('#rkGain', 'dblclick', (e) => { e.target.value = '100'; rk.c.gain = 100; rackEditNotes(); });
  on('#rkFormat', 'change', (e) => { rk.c.format = e.target.value; rackEditNotes(); });
  on('#rkKbps', 'change', (e) => { rk.c.kbps = +e.target.value; rackEditNotes(); });
  on('#rkMono', 'change', (e) => { rk.c.mono = e.target.checked; rackEditNotes(); });
  on('#rkChoose', 'click', async () => {
    const me = rk, p = await pickFolder({ title: `Recorder ${me.n + 1}: the folder for its recordings`, ok: 'Save recordings here', note: 'In the music folder the recordings show in the library too.', start: $('#rkFolder').textContent || '' });
    const f = p && (typeof p === 'string' ? p : p.path || ''); if (f && rk === me) { rk.c.folder = f; rackEditShow(); }
  });
  on('#rkOn', 'change', (e) => { rk.c.enabled = e.target.checked; if (rk.c.enabled && !rk.c.times.length) rackAddTime(); rackEditShow(); });
  on('#rkTimes', 'input', (e) => {
    const row = e.target.closest('.rk-time'), k = e.target.dataset.k; if (!row || !k) return;
    const t = rk.c.times[+row.dataset.i]; t[k] = e.target.value; $('#rkSpan' + row.dataset.i).textContent = rackSpanWords(t); $('#rkProblem').hidden = true;
  });
  on('#rkTimes', 'click', (e) => { if (!e.target.closest('[data-act="del"]')) return; rk.c.times.splice(+e.target.closest('.rk-time').dataset.i, 1); rackEditShow(); });
  on('#rkAdd', 'click', () => { rackAddTime(); rackEditShow(); });
  on('#rkRepeat', 'click', (e) => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    rk.c.repeat = b.dataset.r;
    if (rk.c.repeat === 'days' && !rk.c.days.length) rk.c.days = [1, 2, 3, 4, 5];
    if (rk.c.repeat === 'date' && !rk.c.date) { const p = clockParts(srvNow()); $('#rkDate').value = rk.c.date = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; }
    rackEditShow();
  });
  on('#rkDays', 'click', (e) => { const b = e.target.closest('[data-d]'); if (!b) return; const d = +b.dataset.d; rk.c.days = rk.c.days.includes(d) ? rk.c.days.filter(x => x !== d) : [...rk.c.days, d].sort(); rackEditShow(); });
  on('#rkDate', 'change', (e) => { rk.c.date = e.target.value; });
  on('#rkSplit', 'change', (e) => { rk.c.split = +e.target.value; });
  on('#rkSilence', 'change', (e) => { rk.c.silence = +e.target.value; });
  on('#rkCancel', 'click', () => rackListShow());
  on('#rkSave', 'click', rackSaveNow);
}

// ---------------- Settings › Recording: Recorder 2 and Recorder 3 on or off (their settings are kept) ----------------
function rackUseShow() {
  const l = rackList();
  $('#rackUseBox').hidden = !l.length;
  for (const n of [1, 2]) { const el = $(`#rackUse${n + 1}`); if (!el.dataset.busy) el.checked = !!(l[n] && l[n].use); }
}
async function rackUseSet(n, el) {
  const use = !!el.checked;
  el.dataset.busy = '1';
  let r; try { r = await q('rackUse', { n, use }, true); } finally { delete el.dataset.busy; }
  if (!r || r.ok === false) { el.checked = !use; if (!(r && r.cancelled)) toast(rackWhy(r, 'The Pi did not answer'), true); rackUseShow(); return; }
  toast(`${r.msg || `Recorder ${n + 1}: ${use ? 'on' : 'off'}`}${use ? ' — open it with “REC” in the top bar' : ''}`);
  if (rackFilesOpen && rackFilesOpen.n === n && !use) rackFilesOpen = null;
}

// ---------------- with every state from the Pi ----------------
function rackShow() {
  rackBtnShow(); rackUseShow();
  const sig = rackList().map(u => `${u.use ? 1 : 0}${u.on ? 1 : 0}${u.file || ''}`).join('|'), changed = !!rackSig && sig !== rackSig;
  rackSig = sig;
  if ($('#rackModal').hidden) return;
  // one started or ended (by its times, or from another page): its room, its last file and the others' inputs are asked for again
  if (changed) { setTimeout(() => { if (!$('#rackModal').hidden) rackLoad().then(() => { rackListDraw(); if (rackFilesOpen && $('#rackEditView').hidden) rackFilesLoad(rackFilesOpen.n); }); }, 300); }
  if (rk) $('#rkRunning').hidden = !(rackList()[rk.n] || {}).on;
  rackListDraw();
}
function initRack() {
  rackEditWire();
  $('#rackBtn').onclick = () => { if ($('#rackModal').hidden) openRack(); else closeModal($('#rackModal')); };
  $('#rackList').addEventListener('click', rackClick);
  $('#rackMore').onclick = () => { closeModal($('#rackModal')); openSettings('Recording'); };
  $('#rackSetOpen').onclick = () => { closeModal($('#settingsModal')); openRack(); };
  for (const n of [1, 2]) $(`#rackUse${n + 1}`).addEventListener('change', (e) => rackUseSet(n, e.target));
  rackShow();
}
initRack();
