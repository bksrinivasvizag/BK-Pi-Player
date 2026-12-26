// ================= SCHEDULE CALENDAR: every schedule and planned recording, by week or by month =================
// Scheduler › Calendar. It shows what the Scheduler, the recording schedules, Recorders 1–3 and the songs of the queue
// with a set time will do (and, for the days before, what was planned). Nothing is kept here but the view (Week or
// Month, in this browser): a double-click opens the same editors as the Scheduler does, and Skip is the same as in
// “Coming up”.
// The days and the times are the Pi's (its clock and its time zone), not this device's. A moment is counted here as
// the Pi's date and time read as if they were UTC (“wall” milliseconds) — so every day is 24 hours long on this page.
'use strict';

ICONS.calendar = '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01" stroke-width="2.4"/>';

const CAL_KINDS = { sched: 'Schedule', side: 'Schedule on another sound card', rec: 'Recording', timed: 'Song with a set time' };
const CAL_HOUR = 44, CAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CAL_LS = 'bkap-pi-cal-view';        // the last view (week | month), kept in this browser
// day: the day shown (0: today, when it is opened first) · back: an editor was opened from here (Save / Cancel comes back)
// skips: what was skipped / put back here since the page was opened ('id date time' → true | false) — see calSkipped
// rack: Recorders 1–3 that are in use, as the Pi gave them when the calendar was opened ([{ n, name, settings }])
const cal = { kind: 'week', day: 0, show: 'all', list: [], scrolled: false, back: false, schv: null, skips: new Map(), rack: [], ticks: 0 };
try { if (localStorage.getItem(CAL_LS) === 'month') cal.kind = 'month'; } catch {}

// the window (made here: the page's own file has only the Scheduler's Calendar button)
$('#schedModal').insertAdjacentHTML('afterend', `<div class="modal" id="calModal" hidden>
    <div class="dialog cal-dialog">
      <div class="dlg-hdr"><span>Schedule calendar</span><button class="icon-btn" data-close title="Close">${icon('x')}</button></div>
      <div class="dlg-body cal-body">
        <div class="cal-bar">
          <button id="calPrev" title="Earlier">‹</button><button id="calToday">Today</button><button id="calNext" title="Later">›</button>
          <b id="calTitle"></b>
          <span id="calOff" class="cal-off" hidden>The Scheduler is off: nothing starts</span>
          <span class="spacer"></span>
          <input type="date" id="calGo" title="Go to a day" aria-label="Go to a day">
          <select id="calShow" title="What is shown" aria-label="What is shown"></select>
          <span class="seg se-seg" id="calKind"><button type="button" data-k="week">Week</button><button type="button" data-k="month">Month</button></span>
          <button id="calNew" class="primary">${icon('plus')}<span>New schedule</span></button>
        </div>
        <div id="calGrid"></div>
      </div>
    </div>
  </div>`);
$('#calModal').addEventListener('click', (e) => { if (e.target === $('#calModal') || e.target.closest('[data-close]')) closeModal($('#calModal')); });

const calOpen = () => !$('#calModal').hidden;
const calPad = (n) => String(n).padStart(2, '0');
// a moment (ms) → the Pi's date and time as wall milliseconds · now, by the Pi's clock
const calWall = (ms) => { const c = clockParts(ms); return Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s); };
const calNow = () => calWall(srvNow());
// (all of these: wall milliseconds in, wall milliseconds or words out)
const calDay = (w, n = 0) => { const d = new Date(w); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n); };
const calMonday = (w) => calDay(w, -((new Date(w).getUTCDay() + 6) % 7));
const calYmd = (w) => new Date(w).toISOString().slice(0, 10);
const calHm = (w) => new Date(w).toISOString().slice(11, 16);
const calOfYmd = (date) => Date.parse(`${date}T00:00:00Z`);                 // 'YYYY-MM-DD' → the start of that day (NaN: no date)
const calAt = (day, t) => day + (+t.slice(0, 2) * 60 + +t.slice(3, 5)) * 60000;
const calSchedName = (it) => it.name || (it.songs && it.songs[0] && it.songs[0].name) || 'Schedule';
const calMainCard = (card) => !card || card === 'main' || !!(DEV && card === DEV.out);

// how long a schedule plays at one of its times: until its end time — “ends at”: as long as its songs play (the Pi
// says) — else the lengths of its songs (4 minutes for one whose length this page does not know: then it is “about”)
function calLen(it, t) {
  const mins = (x) => +x.slice(0, 2) * 60 + +x.slice(3, 5);
  const fin = (it.finish || []).includes(t), e = !fin && it.ends && it.ends[t];
  if (e) { let d = mins(e) - mins(t); if (d <= 0) d += 1440; return { m: d, sure: true }; }
  if (fin && it.runSecs > 0) return { m: it.runSecs / 60, sure: true };
  let secs = 0, sure = true;
  for (const s of it.songs || []) { const d = durations.get(s.path); if (d > 0) secs += d; else { secs += 240; sure = false; } }
  return { m: Math.max(1, secs / 60), sure };
}
// is this time skipped? The Pi's list carries each schedule's skipped times (skips: ['YYYY-MM-DD HH:MM']).
// (a Pi whose list does not: “Coming up” knows the next hour, and what was skipped here is remembered until the page is closed)
function calSkipped(it, date, t) {
  if (Array.isArray(it.skips)) return it.skips.includes(`${date} ${t}`);
  const key = `${it.id} ${date} ${t}`, s = (Array.isArray(ST.soon) ? ST.soon : []).find(x => soonKey(x) === key);
  return s ? !!s.skipped : cal.skips.get(key) === true;
}
// a recording schedule: is this day one of its days · one of its times on a day: when it starts, when it stops by itself (0: it doesn't)
const calRecDay = (it, day) => it.repeat === 'daily' ? true : it.repeat === 'date' ? calYmd(day) === it.date : (it.days || []).includes(new Date(day).getUTCDay());
function calRecOcc(e, day) {
  const start = calAt(day, e.t);
  if (e.stop === 'minutes') return { start, end: start + e.minutes * 60000 };
  if (e.stop === 'time' && e.until) return { start, end: calAt(calDay(day, e.until <= e.t ? 1 : 0), e.until) };
  return { start, end: 0 };
}
// Recorders 1–3 (the Pi's rackInfo): the ones in use, and each one's times in the shape of a recording schedule
const calRackItem = (u) => ({ id: `rack${u.n}`, name: u.name, enabled: !!u.settings.enabled, repeat: u.settings.repeat, date: u.settings.date, days: u.settings.days || [],
  times: (u.settings.times || []).map(e => ({ t: e.t, stop: e.until ? 'time' : 'manual', minutes: 60, until: e.until || '' })) });
async function calRackLoad() {
  const r = await q('rackInfo', {}, true);         // (a Pi without them: nothing)
  cal.rack = r && r.ok && Array.isArray(r.units) ? r.units.filter(u => u && u.settings && u.settings.use).map(u => ({ n: +u.n, name: u.name || `Recorder ${+u.n + 1}`, settings: u.settings })) : [];
}

// everything that starts on the days from … to (both included): { kind, id, name, start, end, sure, t, date, skipped, off }
function calEvents(from, to) {
  const out = [], want = (id, kind) => cal.show === 'all' || cal.show === id || cal.show === kind;
  const days = []; for (let d = calDay(from); d <= to; d = calDay(d, 1)) days.push(d);
  for (const it of (SCHED && SCHED.items) || []) {
    if (!want(it.id, 'songs') || (it.enabled === false && cal.show !== it.id)) continue;
    const kind = calMainCard(it.card) ? 'sched' : 'side';
    for (const day of days) {
      const date = calYmd(day);
      if (!(it.repeat === 'daily' || (it.repeat === 'date' ? it.date === date : (it.days || []).includes(new Date(day).getUTCDay())))) continue;
      for (const t of it.times || []) {
        const L = calLen(it, t), fin = (it.finish || []).includes(t), at = calAt(day, t);
        const start = fin ? at - L.m * 60000 : at;
        out.push({ kind, id: it.id, name: calSchedName(it), start, end: start + L.m * 60000, sure: L.sure, t, date, fin, skipped: calSkipped(it, date, t), off: it.enabled === false || SCHED.on === false, it });
      }
    }
  }
  // the recording schedules — and Recorders 1–3 with their own times (those do not follow “Scheduler on”)
  const recs = ((RS && RS.items) || []).map(it => ({ it, id: it.id, name: it.name || 'Scheduled recording', off: RS.on === false }));
  for (const u of cal.rack) recs.push({ it: calRackItem(u), id: `rack${u.n}`, rack: u.n, name: u.name });
  for (const r of recs) {
    if (!want(r.id, 'recs') || (!r.it.enabled && cal.show !== r.id)) continue;
    for (const day of days) if (calRecDay(r.it, day)) for (const e of r.it.times || []) {
      const o = calRecOcc(e, day);
      out.push({ kind: 'rec', id: r.id, rack: r.rack, name: r.name, start: o.start, end: o.end || o.start + 3600000, sure: !!o.end, t: e.t, date: calYmd(day), off: !!r.off || !r.it.enabled, it: r.it });
    }
  }
  // (a song of a folder's turn has no time of its own)
  if (cal.show === 'all' || cal.show === 'songs') for (const t of Q) if (t.at && t.at.ms && !t.ffg) {
    const start = calWall(t.at.ms);
    if (start < from || start >= calDay(to, 1)) continue;
    const secs = t.dur || durations.get(t.path) || 0;
    out.push({ kind: 'timed', id: '', name: t.name || 'A song of the queue', start, end: start + (secs || 240) * 1000, sure: secs > 0, t: calHm(start), date: calYmd(start), track: t });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}
function calTip(e) {
  const span = e.kind === 'rec' && !e.sure ? `${hmShow(calHm(e.start))}, until it is stopped` : `${hmShow(calHm(e.start))} – ${e.sure ? '' : 'about '}${hmShow(calHm(e.end))}`;
  return `${e.name}\n${span}${e.fin ? ' (it ends at its time)' : ''}\n${CAL_KINDS[e.kind]}${e.rack !== undefined ? ` — recorder ${e.rack + 1}` : ''}${e.skipped ? '\nSkipped: it does not start this time' : ''}${e.off ? '\nIt is off: it does not start' : ''}${e.track ? '' : '\nDouble-click to change it'}`;
}
const calCls = (e, now) => `cal-ev k-${e.kind}${e.end < now ? ' over' : ''}${e.skipped ? ' skipped' : ''}${e.off ? ' off' : ''}`;

function calRender() {
  if (!calOpen()) return;
  const now = calNow(), today = calYmd(now);
  cal.sched = SCHED; cal.recs = RS; cal.queue = Q; cal.h12 = is12();        // (what is drawn: the tick below draws again when one of them is new)
  $('#calKind').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === cal.kind));
  if (document.activeElement !== $('#calGo')) $('#calGo').value = calYmd(cal.day);
  const items = (SCHED && SCHED.items) || [];
  // which are shown
  const opt = (v, w) => `<option value="${esc(v)}">${esc(w)}</option>`;
  const names = items.map(it => [it.id, calSchedName(it) + (it.enabled === false ? ' (off)' : '')]);
  const recs = [...((RS && RS.items) || []).map(it => [it.id, (it.name || 'Scheduled recording') + (it.enabled ? '' : ' (off)')]), ...cal.rack.filter(u => (u.settings.times || []).length).map(u => [`rack${u.n}`, u.name])];
  if (!['all', 'songs', 'recs'].includes(cal.show) && ![...names, ...recs].some(x => x[0] === cal.show)) cal.show = 'all';      // (the one that was shown is gone)
  const shows = opt('all', 'Everything') + opt('songs', 'Songs only') + opt('recs', 'Recordings only')
    + (names.length ? `<optgroup label="Only this schedule">${names.map(x => opt(...x)).join('')}</optgroup>` : '') + (recs.length ? `<optgroup label="Only this recording">${recs.map(x => opt(...x)).join('')}</optgroup>` : '');
  if (shows !== cal.shows) { cal.shows = shows; $('#calShow').innerHTML = shows; }        // (not written again while it is the same: an open list stays open)
  $('#calShow').value = cal.show;
  const wait = !!(SCHED && SCHED.on !== false && SCHED.clockWait);
  $('#calOff').hidden = !SCHED || (SCHED.on !== false && !wait);
  $('#calOff').textContent = wait ? 'The Pi’s clock is not set yet: nothing starts until it is right' : 'The Scheduler is off: nothing starts';
  const g = $('#calGrid');
  if (cal.kind === 'week') {
    const a = calMonday(cal.day), b = calDay(a, 6), A = new Date(a), B = new Date(b);
    $('#calTitle').textContent = A.getUTCMonth() === B.getUTCMonth() ? `${A.getUTCDate()} – ${B.getUTCDate()} ${CAL_MONTHS[B.getUTCMonth()]} ${B.getUTCFullYear()}`
      : `${A.getUTCDate()} ${CAL_MONTHS[A.getUTCMonth()].slice(0, 3)} – ${B.getUTCDate()} ${CAL_MONTHS[B.getUTCMonth()].slice(0, 3)} ${B.getUTCFullYear()}`;
    const evs = cal.list = calEvents(calDay(a, -1), b);
    const y = (ms) => ms / 3600000 * CAL_HOUR;
    let heads = '<span></span>', cols = `<div class="cal-hours">${Array.from({ length: 24 }, (_x, h) => `<span style="top:${h * CAL_HOUR}px">${h ? esc(hmShow(`${calPad(h)}:00`)) : ''}</span>`).join('')}</div>`;
    for (let i = 0; i < 7; i++) {
      const d0 = calDay(a, i), d1 = calDay(d0, 1), date = calYmd(d0), D = new Date(d0);
      heads += `<button type="button" class="cal-dh${date === today ? ' today' : ''}" data-date="${date}" title="This day in the month">${DAYS[D.getUTCDay()]} <b>${D.getUTCDate()}</b></button>`;
      // (blocks that meet lie side by side)
      const day = evs.map((e, k) => ({ e, k, a: Math.max(e.start, d0), b: Math.min(e.end, d1) })).filter(x => x.b > x.a);
      let group = [], until = 0; const lanes = [];
      const close = () => { for (const x of group) x.n = lanes.length; group = []; lanes.length = 0; };
      for (const x of day) {
        const end = Math.max(x.b, x.a + 16 / CAL_HOUR * 3600000);               // (as tall as it is drawn)
        if (x.a >= until) close();
        let l = lanes.findIndex(v => v <= x.a); if (l < 0) l = lanes.length;
        lanes[l] = end; x.l = l; group.push(x); until = Math.max(until, end);
      }
      close();
      cols += `<div class="cal-col${date === today ? ' today' : ''}" data-date="${date}">` + day.map(x => {
        const h = Math.max(15, y(x.b - x.a) - 1), w = 100 / x.n;
        return `<div class="${calCls(x.e, now)}${h < 30 ? ' one' : ''}" data-k="${x.k}" title="${esc(calTip(x.e))}" style="top:${y(x.a - d0)}px;height:${h}px;left:${x.l * w}%;width:calc(${w}% - 2px)"><b>${esc(hmShow(calHm(x.e.start)))}</b> <span>${esc(x.e.name)}</span></div>`;
      }).join('') + (date === today ? `<i class="cal-now" style="top:${y(now - d0)}px"></i>` : '') + '</div>';
    }
    const old = g.querySelector('.cal-scroll'), top = old ? old.scrollTop : 0;
    g.innerHTML = `<div class="cal-week"><div class="cal-heads">${heads}</div><div class="cal-scroll"><div class="cal-cols" style="height:${24 * CAL_HOUR}px">${cols}</div></div></div>`;
    const sc = g.querySelector('.cal-scroll');
    if (cal.scrolled) sc.scrollTop = top;
    else {      // (at first: a little before now — in another week, before the first of its times)
      const inWeek = now >= a && now < calDay(b, 1), first = Math.min(...evs.filter(e => e.start >= a).map(e => { const d = new Date(e.start); return d.getUTCHours() + d.getUTCMinutes() / 60; }), 7);
      sc.scrollTop = Math.max(0, (inWeek ? new Date(now).getUTCHours() - 1.5 : first - .5) * CAL_HOUR); cal.scrolled = true;
    }
  } else {
    const C = new Date(cal.day), m = Date.UTC(C.getUTCFullYear(), C.getUTCMonth(), 1), M = new Date(m), a = calMonday(m);
    const rows = Math.ceil(((M.getUTCDay() + 6) % 7 + new Date(Date.UTC(M.getUTCFullYear(), M.getUTCMonth() + 1, 0)).getUTCDate()) / 7);
    $('#calTitle').textContent = `${CAL_MONTHS[M.getUTCMonth()]} ${M.getUTCFullYear()}`;
    const evs = cal.list = calEvents(a, calDay(a, rows * 7 - 1)), room = Math.max(1, Math.floor(((g.clientHeight - 24) / rows - 22) / 17));
    const by = new Map(); evs.forEach((e, k) => { (by.get(e.date) || by.set(e.date, []).get(e.date)).push([e, k]); });
    let cells = '';
    for (let i = 0; i < rows * 7; i++) {
      const d = calDay(a, i), date = calYmd(d), D = new Date(d);
      // (a schedule with many times on a day is one line: 06:00 ×16)
      const lines = new Map();
      for (const [e, k] of by.get(date) || []) { const id = e.id || `t${k}`, l = lines.get(id); if (l) { l.n++; if (l.e.skipped && !e.skipped) { l.e = e; l.k = k; } if (e.end > l.last) l.last = e.end; } else lines.set(id, { e, k, n: 1, last: e.end }); }
      const all = [...lines.values()], few = all.length > room ? all.slice(0, Math.max(0, room - 1)) : all;
      cells += `<div class="cal-cell${D.getUTCMonth() === M.getUTCMonth() ? '' : ' out'}${date === today ? ' today' : ''}" data-date="${date}"><button type="button" class="cal-dn" title="This week">${D.getUTCDate()}</button>`
        + few.map(l => `<div class="${calCls({ ...l.e, end: l.last }, now)} line" data-k="${l.k}" title="${esc(calTip(l.e))}${l.n > 1 ? `\n${l.n} times on this day` : ''}"><b>${esc(hmShow(calHm(l.e.start)))}${l.n > 1 ? ` ×${l.n}` : ''}</b> <span>${esc(l.e.name)}</span></div>`).join('')
        + (all.length > few.length ? `<button type="button" class="cal-more" title="Show the week">+${all.length - few.length} more</button>` : '') + '</div>';
    }
    g.innerHTML = `<div class="cal-month"><div class="cal-mh">${[1, 2, 3, 4, 5, 6, 0].map(d => `<span>${DAYS[d]}</span>`).join('')}</div><div class="cal-cells" style="grid-template-rows:repeat(${rows},minmax(0,1fr))">${cells}</div></div>`;
  }
}
// the schedules and the recording schedules are read again (the Scheduler's own lists), then drawn
async function calLoad(first) {
  cal.schv = ST.schv;
  if (first) calRackLoad().then(calRender, () => {});         // (Recorders 1–3 are asked for when it opens: drawn when they have come)
  await Promise.all([loadSchedules(), loadRecScheds()]);
  if (first) cal.scrolled = false;
  calRender();
}
// (the operator lock: the PIN first, as with the Scheduler)
function openCalendar(passed) {
  if (passed !== true && !lockIsOpen()) { lockGate('open').then(ok => { if (ok) openCalendar(true); }); return; }
  closeModal($('#schedModal'));
  if (!cal.day) cal.day = calDay(calNow());
  openModal('#calModal'); cal.scrolled = false;
  calRender();
  calLoad(true);
}
function calMove(n) {
  const d = new Date(cal.day);
  cal.day = cal.kind === 'week' ? calDay(cal.day, n * 7) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
  cal.scrolled = cal.kind === 'week' && cal.scrolled; calRender();
}
function calKind(k, day) {
  cal.kind = k === 'month' ? 'month' : 'week'; if (day) cal.day = day; cal.scrolled = false;
  try { localStorage.setItem(CAL_LS, cal.kind); } catch {}
  calRender();
}

// ---- change, add: the Scheduler's own editors; Save or Cancel there comes back to the calendar ----
function calToEditor() { closeModal($('#calModal')); showSchedList(); openModal('#schedModal'); loadDevices(); }
function calEdit(e) {
  if (e.track) { toast(`“${e.name}” is a song of the queue: right-click it there to change its time`); return; }
  if (e.rack !== undefined) {         // (one of Recorders 1–3: its own window, where the page has it)
    if (typeof openRack === 'function' && typeof rackEdit === 'function') { closeModal($('#calModal')); openRack(); rackEdit(e.rack); }
    else toast(`“${e.name}” is one of Recorders 1–3: its times are changed in its own window`);
    return;
  }
  const it = ((e.kind === 'rec' ? RS && RS.items : SCHED && SCHED.items) || []).find(x => x.id === e.id);
  if (!it) return;
  calToEditor();
  if (e.kind === 'rec') editRecSched(it); else editSchedule(it);
  cal.back = true;
}
function calNew(date, t, rec) {
  const now = calNow(), today = (rec ? RS && RS.today : SCHED && SCHED.today) || calYmd(now);
  if (date && (date < calYmd(now) || (t && calAt(calOfYmd(date), t) < now))) { toast('That time is over — choose one that is still to come'); return; }
  calToEditor();
  if (rec) {
    editRecSched(null);
    if (date && rsItem) { rsItem.ui = date === today ? 'today' : 'date'; rsItem.date = date; $('#rsDate').value = date; if (t) rsItem.times = [{ t, stop: 'minutes', minutes: 60, until: '' }]; rsRender(); }
  } else {
    editSchedule(null);
    if (date && seItem) { seItem.ui = date === today ? 'today' : 'date'; seItem.date = date; $('#seDate').value = date; if (t) { seItem.times = [t]; $('#seTime').value = t; } renderEditor(); }
  }
  cal.back = true;
}
// the Scheduler's list is shown again (Save or Cancel in an editor): one opened from the calendar comes back to it.
// (Called by the page's showSchedList. The Scheduler opened by its own button shows its list before its window: nothing then.)
function calBackNow() {
  const back = cal.back; cal.back = false;
  if (!back || $('#schedModal').hidden) return false;
  openCalendar(true);
  return true;
}
// Skip this time · all its times that day · play it after all: the same as Coming up › Skip (the Pi writes it in the schedule log)
async function calSkip(e, skip, day) {
  const r = await q('soonSkip', { key: `${e.id} ${e.date} ${e.t}`, skip, ...(day ? { day: true } : {}) });
  if (!r || !r.ok) return;
  for (const t of day ? e.it.times || [] : [e.t]) cal.skips.set(`${e.id} ${e.date} ${t}`, !!skip);
  calLoad();
}
// where the mouse is: { date, t } — in the week to the quarter of an hour
function calPlace(ev) {
  const col = ev.target.closest('.cal-col'), cell = ev.target.closest('.cal-cell');
  if (cell) return { date: cell.dataset.date, t: '' };
  if (!col) return null;
  const r = col.getBoundingClientRect();           // (its height is the 24 hours, whatever the page's zoom)
  const n = clamp(Math.floor((ev.clientY - r.top) / (r.height || 24 * CAL_HOUR) * 96), 0, 95);
  return { date: col.dataset.date, t: `${calPad(Math.floor(n / 4))}:${calPad(n % 4 * 15)}` };
}
const calOf = (ev) => { const b = ev.target.closest('.cal-ev'); return b ? cal.list[+b.dataset.k] : null; };
$('#calGrid').addEventListener('dblclick', (ev) => {
  const e = calOf(ev); if (e) { calEdit(e); return; }
  if (ev.target.closest('button')) return;
  const p = calPlace(ev); if (p) calNew(p.date, p.t);
});
$('#calGrid').addEventListener('click', (ev) => {
  const day = (el) => calOfYmd(el.closest('[data-date]').dataset.date);
  if (ev.target.closest('.cal-dn,.cal-more')) calKind('week', day(ev.target));
  else if (ev.target.closest('.cal-dh')) calKind('month', day(ev.target));
});
$('#calGrid').addEventListener('contextmenu', (ev) => {
  const e = calOf(ev), p = calPlace(ev);
  if (!e && !p) return;
  const items = [];
  if (e) {
    items.push({ label: e.track ? 'A song of the queue' : 'Edit…', icon: 'edit', disabled: !!e.track, action: () => calEdit(e) });
    if (e.kind === 'sched' || e.kind === 'side') {
      items.push({ label: 'Play it now', icon: 'playSmall', action: () => q('scheduleRunNow', { id: e.id }) });
      if (e.end > calNow() && !e.off) items.push('-', ...(e.skipped
        ? [{ label: `Play it at ${hmShow(e.t)} after all`, icon: 'refresh', action: () => calSkip(e, false) }]
        : [{ label: e.fin ? `Skip this time (only the one that ends at ${hmShow(e.t)})` : `Skip this time (${hmShow(e.t)} only)`, icon: 'next', action: () => calSkip(e, true) },
          e.it.times.length > 1 && { label: 'Skip all its times on this day', icon: 'x', action: () => calSkip(e, true, true) }]));
    }
    if (e.id) items.push('-', cal.show === e.id ? { label: 'Show everything again', icon: 'list', action: () => { cal.show = 'all'; calRender(); } } : { label: 'Show only this one', icon: 'list', action: () => { cal.show = e.id; calRender(); } });
  } else {
    const at = `${p.t ? ` at ${hmShow(p.t)}` : ''}`;
    items.push({ label: `New schedule${at}…`, icon: 'plus', action: () => calNew(p.date, p.t) }, RS && { label: `New recording${at}…`, icon: 'rec', action: () => calNew(p.date, p.t, true) });
    if (cal.show !== 'all') items.push('-', { label: 'Show everything again', icon: 'list', action: () => { cal.show = 'all'; calRender(); } });
  }
  showMenu(ev, items);
});
$('#calPrev').onclick = () => calMove(-1);
$('#calNext').onclick = () => calMove(1);
$('#calToday').onclick = () => { cal.day = calDay(calNow()); cal.scrolled = false; calRender(); };
$('#calNew').onclick = () => calNew('', '');
$('#calGo').addEventListener('change', (e) => { const d = calOfYmd(e.target.value); if (!isNaN(d)) { cal.day = d; cal.scrolled = false; calRender(); } });
$('#calShow').addEventListener('change', (e) => { cal.show = e.target.value; calRender(); });
$('#calKind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) calKind(b.dataset.k); });
// the Scheduler's Calendar button (its picture is drawn here: the page drew its pictures before this file came)
if ($('#schedCalBtn')) {
  $('#schedCalBtn').onclick = () => openCalendar();
  const ci = $('#schedCalBtn').querySelector('i[data-icon]'); if (ci) ci.innerHTML = svg('calendar');
}
// once a second while it is open: schedules, recordings or the queue changed → drawn again; every half minute the line for “now”
setInterval(() => {
  if (!calOpen()) return;
  if (LOCK.on && !lockIsOpen()) { closeModal($('#calModal')); return; }       // (locked meanwhile: it closes, as Settings and the Scheduler do)
  if (document.visibilityState !== 'visible') return;
  if (ST.schv !== cal.schv) { calLoad(); return; }
  if (++cal.ticks % 30 === 0 || SCHED !== cal.sched || RS !== cal.recs || Q !== cal.queue || is12() !== cal.h12) calRender();
}, 1000);
// the operator lock: the unlock stays alive while the calendar is open (as with Settings and the Scheduler)
setInterval(() => {
  if (!calOpen() || !LOCK.on || !LOCK.token || !connected) return;
  q('lockKeep', {}, { quiet: true, noPin: true }).then((r) => { if (r && r.ok && r.open === false) { lockKeepToken(''); showLock(); } });
}, 60000);
window.addEventListener('resize', debounce(() => { if (calOpen()) calRender(); }, 80));
