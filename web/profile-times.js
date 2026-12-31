/* Settings › What this Pi does › Timed changes: from a time until a time this Pi is something else, then the default again.
   One file for both pages (the video player's page and the audio player's page load it: /profile-times.js, with /profile-times.css).
   The page mounts it under its five cards — BkTimes.mount(box, host) — and calls BkTimes.render(answer) with every answer about
   what this Pi does (server/profile-times.js info()). host: post(name, body) → the answer · pin(title, text, ok) → the PIN or null ·
   confirm(title, text, ok) → true / false · say(text, bad) · changed(answer): the Pi may be something else now · reload() ·
   key(), token(): the remote key and the unlock token, for sending files · tvChanged(): the TV's own settings were changed here.
   Home (the video player's page) says above its tiles what runs now or is set for later: BkTimes.home(box, { open(), close() }) —
   Edit opens the time in Settings, and Settings closes again when it is saved or cancelled.
   Handlers: profileTimeLook (a time that is being set up: what is scheduled in it, the sound cards) · profileTimeSave · profileTimeDelete · profileTimeEnable · profileTimeBack · profileTimeDefault. */
(() => {
  'use strict';
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
  const REPEAT = [['today', 'Today only'], ['tomorrow', 'Tomorrow only'], ['daily', 'Every day'], ['days', 'Chosen days'], ['date', 'A date']];
  let box = null, host = null, P = null, readAt = 0, ed = null, busy = false, timer = null;      // ed: what is being edited — a time, or the default (ed.def)

  const labelOf = (id) => (P.labels && P.labels[id]) || id;
  const what = (label, show) => `<b>${E(label)}</b>${show ? ` — ${E(show)}` : ''}`;
  const after = () => (P.def ? what(P.def.label, P.def.showLabel) : `<b>${E(P.usualLabel)}</b>`);

  function list() {
    const n = P.timeNow, rows = P.times || [];
    const now = n ? `<div class="pt-now${n.aside ? ' aside' : ''}"><span>${n.aside ? `Set aside by hand until ${E(n.until)}: ${what(n.label, n.show)}` : `Now, until ${E(n.until)}: ${what(n.label, n.show)}. Then ${after()}.`}</span>${n.aside ? '<button type="button" data-pt="back">Use it again</button>' : ''}</div>` : '';
    const wait = P.clockWait ? '<div class="pt-warn">The Pi’s clock is not right yet (no internet time since it was switched on). The times wait for it.</div>' : '';
    return `<div class="pt-head"><b>Timed changes</b><span>From a time until a time this Pi is something else — for example the video player with YouTube from 16:30 until 21:30. Switched on in the middle of a time, the Pi comes on as that time says.</span></div>${now}${wait}`
      + (rows.length ? `<div class="pt-list">${rows.map(row).join('')}</div>` : '')
      + `<div class="pt-after"><span>When a time is over: ${after()}${P.def ? '' : ' <small>(what was chosen by hand)</small>'}</span><button type="button" data-pt="def">${P.def ? 'Change…' : 'Set a default…'}</button></div>`
      + '<div class="pt-btns"><button type="button" class="pt-add" data-pt="add">+ Add a time</button></div>';
  }
  const oneOf = (x) => `${x.at} ${x.name || x.what}${x.what === 'queue' ? ' (in the queue)' : ''}`, some = (l) => l.slice(0, 4).map(oneOf).join(', ') + (l.length > 4 ? ` and ${l.length - 4} more` : '');
  function songLines(t) {
    const m = t.missed || [], p = t.plays || [], ask = t.asked === false && m.some(x => x.what !== 'video');
    const plays = t.songs === 'all' && p.length + m.length ? `The music goes on, and these play: ${some(p)}` : p.length ? `These play in this time: ${some(p)}` : t.songs === 'scheduled' && t.asked ? 'Only scheduled songs play in this time (none right now)' : t.songs === 'all' ? 'The music goes on in this time' : '';
    return (plays ? `<small>${E(plays)}</small>` : '') + (m.length ? `<small class="pt-warn">Scheduled in this time, and will not play: ${E(some(m))}.${ask ? ' Tap Edit to choose whether they play.' : ''}</small>` : '');
  }
  function row(t) {
    const off = t.enabled === false, state = off ? 'off' : t.on ? (P.timeNow && P.timeNow.aside ? 'set aside' : 'on now') : t.over ? 'over' : t.next ? `next: ${t.next}` : '';
    const live = !off && !t.over;
    return `<div class="pt-row${off || t.over ? ' off' : ''}${t.on && !(P.timeNow && P.timeNow.aside) ? ' on' : ''}" data-id="${E(t.id)}">
      <input type="checkbox" data-pt="enable" aria-label="${E(t.span)} on / off" title="On / off"${off ? '' : ' checked'}>
      <div class="pt-t"><div><b>${E(t.span)}</b> · ${E(t.label)}</div>${t.showLabel ? `<div>${E(t.showLabel)}</div>` : ''}${t.soundLabel ? `<small>${E(t.soundLabel)}</small>` : ''}<small>${E(t.when)}${state ? ` · ${E(state)}` : ''}</small>
      ${live ? songLines(t) : ''}</div>
      <span class="pt-act"><button type="button" data-pt="edit">Edit</button><button type="button" data-pt="delete">Delete</button></span></div>`;
  }

  // ---- the editor: a time, or the default ----
  const showsOf = (p) => (P.shows && P.shows[p]) || [], shows = () => showsOf(ed.profile);
  const ORDER = ['play', 'queue', 'youtube', 'slideshow', 'pictures', 'videos'];
  // "On the TV" offers everything. What this Pi would have to be to show it: as chosen when that has it; else the choice that
  // keeps the most of it (the audio player stays when it can)
  function fit(p, show) {
    const has = (x) => showsOf(x).some(s => s.id === show);
    if (!show || has(p)) return p;
    return (/audio/.test(p) ? ['audio+display', 'audio+video', 'video+display'] : ['video', 'video+display']).find(has) || p;
  }
  const allShows = () => { const m = new Map(); for (const p of Object.keys(P.shows || {})) for (const s of showsOf(p)) m.set(s.id, s.label); return ORDER.filter(id => m.has(id)).map(id => ({ id, label: m.get(id) })); };
  const tomorrow = () => { const [y, m, d] = String(P.today).split('-').map(Number), t = new Date(y, m - 1, d + 1), p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`; };
  // where the things it shows come from, and a mode that is not ticked under its card
  const HINT = {
    play: 'The video queue plays by itself when the time begins.', queue: 'The video queue is ready. It plays when someone presses Play, or a video schedule comes.',
    youtube: 'It starts by itself, with its sound. Paste a link, or choose one of the live links saved on this Pi: it plays what that channel streams live then.',
    slideshow: 'It starts by itself when the time begins.',
    pictures: 'It shows the picture of the day, or the default picture.', videos: 'It plays the video of the day, or the default video, again and again.',
  };
  function hint() {
    if (!HINT[ed.show]) return '';
    const c = (((P.profiles || []).find(p => p.id === ed.profile) || {}).choices || []).find(x => x.id === ed.show), un = c && !c.on;
    return HINT[ed.show] + (!un ? '' : ed.def ? ` ${c.label} is not ticked under ${labelOf(ed.profile)} above: saving ticks it.`
      : ` ${c.label} is not ticked under ${labelOf(ed.profile)} above: it is used in this time only. To see it on Home before, tick it there.`);
  }
  // ---- what it shows then: its pictures, videos, queue and settings, set here — the TV stays in the mode it is in now ----
  // (they are the mode's own: the same each time it plays. Only the YouTube link belongs to one time)
  let C = {}, up = null;                                      // C: the TV's lists (tv), the video queue (q), what is typed; up: a file on its way
  const TVMODE = { slideshow: 'Slideshow', pictures: 'Pictures', videos: 'Videos (loop)' }, inQueue = () => ed && (ed.show === 'play' || ed.show === 'queue');
  const SECS = [3, 5, 8, 10, 15, 20, 30, 60, 120, 300], secsText = (s) => (s < 60 ? `${s} seconds` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} minute${s > 60 ? 's' : ''}`);
  const dmy = (d) => String(d).split('-').reverse().join('-');
  const dayOf = () => C.day || (ed.repeat === 'tomorrow' ? tomorrow() : ed.repeat === 'date' && ed.date ? ed.date : P.today);
  const thumb = (f, kind) => `<img src="/api/tvimg?k=${encodeURIComponent(host.key())}&name=${encodeURIComponent(f.name)}&${kind}=1&v=${Math.round(f.mtime || 0)}" alt="" loading="lazy">`;
  const btn = (a, l, x = '') => `<button type="button" data-ptc="${a}"${x}>${l}</button>`;
  function content() {
    if (!TVMODE[ed.show] && !inQueue()) return '';
    const t = C.tv, foot = `<div class="pt-up" role="status">${up ? `<span data-pt-up>${E(up.text)}</span> ${btn('stop', 'Stop')}` : E(C.msg || '')}</div>`;
    if (inQueue()) return queueHtml() + foot;
    if (!t) return `<div class="pt-note">${E(C.err || 'Reading…')}</div>`;
    const live = t.enabled && t.now && t.now.mode === ed.show, def = !live && t.enabled && ed.show === 'pictures' && t.now && t.now.what === 'default';
    const note = `<div class="pt-note">${live ? `The TV shows ${TVMODE[ed.show]} right now, so a change here is seen at once. It is` : def ? 'The TV shows the default picture right now, so a new default is seen at once. What you set here is' : 'The TV stays as it is now. What you set here is saved at once, and is'} the same each time ${TVMODE[ed.show]} plays.</div>`;
    return (ed.show === 'slideshow' ? slidesHtml(t) : dayHtml(t, ed.show === 'videos')) + note + foot;
  }
  function slidesHtml(t) {
    const all = t.slides || [], hidden = all.filter(f => f.hidden).length, opt = (v, l, on) => `<option value="${E(v)}"${on ? ' selected' : ''}>${E(l)}</option>`, music = t.musicFiles || [];
    const secs = SECS.includes(+t.slideSecs) ? SECS : [...SECS, +t.slideSecs].sort((a, b) => a - b);
    return `<div class="pt-ch"><b>Pictures: ${all.length - hidden}</b>${hidden ? `<small>${hidden} left out</small>` : ''}${btn('slides', '+ Add pictures…')}</div>`
      + (all.length ? `<div class="pt-pics">${all.slice(0, 200).map((f, i) => `<button type="button" data-ptc="hide" data-i="${i}" aria-pressed="${!f.hidden}" title="${E(f.name)} — ${f.hidden ? 'left out: tap to show it' : 'in the slideshow: tap to leave it out'}">${thumb(f, 'slide')}<span>${E(f.name)}</span></button>`).join('')}</div><small>Tap a picture to leave it out, or to take it in again.${all.length > 200 ? ` The first 200 of ${all.length} are here.` : ''}</small>`
        : '<div class="pt-warn">No pictures yet: the slideshow would be empty.</div>')
      + `<label class="pt-f">Each picture for <select data-ptf="slideSecs">${secs.map(s => opt(s, secsText(s), s === +t.slideSecs)).join('')}</select></label>
        <label class="pt-f">Order <select data-ptf="slideOrder">${opt('name', 'By name', t.slideOrder !== 'shuffle')}${opt('shuffle', 'Shuffled', t.slideOrder === 'shuffle')}</select></label>
        <div class="pt-f"><label class="pt-f pt-grow">Music <select data-ptf="slideMusic">${opt('', 'None', !t.slideMusic)}${music.map(f => opt(f.name, f.name, f.name === t.slideMusic)).join('')}</select></label>${btn('music', 'Add music…')}</div>`;
  }
  // the picture / the video of a day, and the default for the days without one
  function dayHtml(t, vid) {
    const d = dayOf(), files = (vid ? t.videos : t.files) || [], w = vid ? 'video' : 'picture', kind = vid ? 'video' : 'prev';
    const own = files.find(f => f.date === d) || (vid ? files.find(f => f.day === +d.slice(8)) : null), def = files.find(f => f.isDefault), it = own || def;
    return `<div class="pt-day">${it ? thumb(it, kind) : '<i></i>'}<div><label class="pt-f">On <input type="date" data-ptf="day" value="${E(d)}" min="${E(P.today)}"></label>
        <div>${it ? `<b>${E(it.name)}</b> ${own ? `<small>the ${w} of this day${own.day && !own.date ? ', every month' : ''}</small>` : `<small>the default ${w}: this day has none of its own</small>`}` : `<span class="pt-warn">No ${w} for this day and no default ${w}: the TV would stay empty.</span>`}</div>
        <div class="pt-btns">${btn('day', `Add a ${w} for ${E(dmy(d))}…`)}</div></div></div>
      <div class="pt-f"><label class="pt-f pt-grow">Default ${w} <select data-ptf="def">${def ? '' : '<option value="" selected>None yet</option>'}${files.map(f => `<option value="${E(f.name)}"${f.isDefault ? ' selected' : ''}>${E(f.name)}</option>`).join('')}</select></label>${btn('default', 'Add a new one…')}</div>`;
  }
  function queueHtml() {
    if (!C.q) return `<div class="pt-note">${E(C.err || 'Reading…')}</div>`;
    const it = C.q.items || [], have = new Set(it.map(x => x.path)), link = /^\s*(https?:\/\/|www\.|youtu)/i.test(C.find || '');
    return `<div class="pt-ch"><b>Video queue: ${it.length}</b>${btn('upq', '+ Videos from this computer…')}</div>`
      + (it.length ? `<div class="pt-q">${it.slice(0, 200).map((x, i) => `<div${i === C.q.index ? ' class="on"' : ''}><span>${i + 1}. ${E(x.name || x.path)}${i === C.q.index ? ' <small>starts with this one</small>' : ''}</span>${btn('unq', 'Remove', ` data-i="${i}" aria-label="Remove ${E(x.name || x.path)}"`)}</div>`).join('')}</div>`
        : ed.show === 'play' ? '<div class="pt-warn">The queue is empty: nothing would play.</div>' : '')
      + `<div class="pt-f"><input type="search" class="pt-grow" data-ptf="find" value="${E(C.find || '')}" placeholder="Find a video on the Pi, or paste a YouTube link" aria-label="Find a video on the Pi, or paste a YouTube link" autocomplete="off" spellcheck="false">${btn('find', link ? 'Add the link' : 'Find')}</div>`
      + (C.found ? `<div class="pt-q">${C.found.map((x, i) => `<div><span>${E(x.name)} <small>${E(x.rel || '')}</small></span>${btn('addq', have.has(x.path) ? 'Add again' : 'Add', ` data-i="${i}" aria-label="Add ${E(x.name)}"`)}</div>`).join('') || '<div><span>Nothing found.</span></div>'}</div>` : '')
      + '<div class="pt-note">New videos go to the end of the queue and nothing starts now. The TV stays as it is.</div>';
  }
  // only this part is drawn again: what is being typed above stays
  function drawC() {
    const el = ed && box.querySelector('[data-pt-content]'); if (!el) return;
    const a = document.activeElement, f = el.contains(a) && a.dataset.ptf, pics = el.querySelector('.pt-pics'), top = pics ? pics.scrollTop : 0;
    el.innerHTML = content();
    if (f) { const n = el.querySelector(`[data-ptf="${f}"]`); if (n) { n.focus(); if (n.type === 'search') n.setSelectionRange(n.value.length, n.value.length); } }
    const now = el.querySelector('.pt-pics'); if (now) now.scrollTop = top;
  }
  async function loadC() {
    const e = ed; if (!e || (!TVMODE[e.show] && !inQueue())) return;
    const qu = inQueue(), r = await host.post(qu ? 'queue' : 'tv', { prepare: true }).catch(() => null);
    if (ed !== e) return;
    if (r && r.ok) { C[qu ? 'q' : 'tv'] = r; C.err = ''; } else C.err = (r && r.error) || 'No answer from the Pi';
    drawC();
  }
  // one change: sent, then the lists are read again. → the answer
  async function setC(name, body, msg) {
    const r = await host.post(name, body).catch(() => null) || { ok: false, error: 'No answer from the Pi' };
    C.msg = r.ok === false ? r.error || 'Not changed' : msg === undefined ? 'Saved.' : msg;
    await loadC(); if (name !== 'add' && host.tvChanged) host.tvChanged();
    return r;
  }
  // files from this computer: how = { url(file) → where to, accept, many, max, done(answers) }
  function pickC(how) {
    if (up) return;
    const i = document.createElement('input'); i.type = 'file'; i.multiple = !!how.many; i.accept = how.accept; i.hidden = true; document.body.appendChild(i);
    i.addEventListener('change', () => { const l = [...i.files]; i.remove(); if (l.length) sendC(l, how); }); i.addEventListener('cancel', () => i.remove());
    i.click();
  }
  async function sendC(files, how) {
    up = { text: 'Sending…', stop: false }; C.msg = ''; drawC();
    const got = [], bad = [];
    // (what goes to the TV is a Setting: with the operator lock on, the PIN is asked before anything is sent)
    const g = how.free ? { ok: true } : await host.post('tvSet', {}).catch(() => null);
    if (!g || g.ok === false) { up = null; C.msg = (g && g.error) || 'No answer from the Pi'; return drawC(); }
    for (const [n, f] of files.entries()) {
      if (up.stop) break;
      if (f.size > how.max * 1024 ** 2) { bad.push(`${f.name}: too big (${how.max >= 1024 ? `${how.max / 1024} GB` : `${how.max} MB`} at most)`); continue; }
      const r = await new Promise((res) => {
        const x = new XMLHttpRequest(), t = host.token(); up.x = x;
        x.open('POST', how.url(f)); x.setRequestHeader('X-Key', host.key()); if (t) x.setRequestHeader('x-bk-unlock', t); x.setRequestHeader('Content-Type', 'application/octet-stream');
        x.upload.onprogress = (e) => { if (!e.lengthComputable || !up) return; up.text = `Sending ${f.name}${files.length > 1 ? ` (${n + 1} of ${files.length})` : ''}: ${Math.round(e.loaded / e.total * 100)}%`; const el = box.querySelector('[data-pt-up]'); if (el) el.textContent = up.text; };
        x.onload = () => { let j = null; try { j = JSON.parse(x.responseText); } catch {} res(j || { ok: false, error: `The Pi answered with an error (${x.status})` }); };
        x.onerror = () => res({ ok: false, error: 'the connection to the Pi was lost' }); x.onabort = () => res({ ok: false, stopped: true });
        x.send(f);
      });
      if (r.ok) got.push(r); else if (!r.stopped) bad.push(`${f.name}: ${r.error || 'not added'}`);
    }
    const stopped = up.stop; up = null;
    if (got.length && how.done) await how.done(got);
    C.msg = [got.length ? (got.length === 1 && got[0].msg) || `Added ${got.length} file${got.length === 1 ? '' : 's'}.` : '', stopped ? 'Stopped.' : '', ...bad].filter(Boolean).join(' ');
    if (!ed) host.say(C.msg, !!bad.length);
    if (host.tvChanged) host.tvChanged();
    await loadC(); drawC();
  }
  const IMG = 'image/jpeg,image/png,image/webp,image/bmp,image/gif,.jpg,.jpeg,.png,.webp,.bmp,.gif', VID = 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.avi,.ts', MUS = 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav';
  const tvUrl = (date, kind) => (f) => `/api/tvupload?name=${encodeURIComponent(f.name)}&date=${encodeURIComponent(date)}${kind ? `&kind=${kind}` : ''}`;
  async function clickC(b) {
    const a = b.dataset.ptc, i = +b.dataset.i, vid = ed.show === 'videos', t = C.tv || {};
    if (a === 'stop') { if (up) { up.stop = true; if (up.x) up.x.abort(); } return; }
    if (a === 'hide') { const f = (t.slides || [])[i]; if (f) await setC('tvSlideHide', { name: f.name, hidden: !f.hidden }, `${f.name} is ${f.hidden ? 'in the slideshow again' : 'left out'}.`); }
    else if (a === 'slides') pickC({ url: tvUrl('', 'slide'), accept: IMG, many: true, max: 60 });
    else if (a === 'music') pickC({ url: tvUrl('', 'music'), accept: MUS, max: 300 });
    else if (a === 'day' || a === 'default') pickC({ url: tvUrl(a === 'day' ? dayOf() : 'default', vid ? 'video' : ''), accept: vid ? VID : IMG, max: vid ? 2048 : 60 });
    else if (a === 'find') findC();
    else if (a === 'addq') { const x = (C.found || [])[i]; if (x) await setC('add', { paths: [x.path], how: 'end', prepare: true }, `Added ${x.name}.`); }
    else if (a === 'unq') { const x = C.q.items[i]; if (x) await setC('remove', { ids: [x.id], prepare: true }, `Removed ${x.name || 'it'}.`); }
    else if (a === 'upq') {
      const p = await host.post('localPaths', {}).catch(() => null), dir = p && p.paths && p.paths.video;
      if (!dir) { C.msg = 'No answer from the Pi'; return drawC(); }
      pickC({ free: true, url: (f) => `/api/upload?prepare=1&dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`, accept: VID, many: true, max: 4096,
        done: (l) => host.post('add', { paths: l.map(r => r.path), how: 'end', prepare: true }).catch(() => {}) });
    }
  }
  async function findC() {
    const s = String(C.find || '').trim(), e = ed; if (!s) return;
    if (/^(https?:\/\/|www\.|youtu)/i.test(s)) { const r = await setC('youtube', { text: s, how: 'end', prepare: true }, 'The YouTube link is in the queue.'); if (r.ok !== false) { C.find = ''; C.found = null; drawC(); } return; }
    const r = await host.post('search', { q: s, limit: 50, prepare: true }).catch(() => null); if (ed !== e) return;
    C.found = r && r.ok ? r.items : []; C.msg = r && r.ok ? '' : (r && r.error) || 'No answer from the Pi'; drawC();
  }
  function fieldC(el, e) {
    const f = el.dataset.ptf;
    if (f === 'find') { C.find = el.value; const b = box.querySelector('[data-ptc="find"]'); if (b) b.textContent = /^\s*(https?:\/\/|www\.|youtu)/i.test(C.find) ? 'Add the link' : 'Find'; return; }
    if (e.type !== 'change') return;
    if (f === 'day') { C.day = el.value; drawC(); }
    else if (f === 'def') { if (el.value) setC(ed.show === 'videos' ? 'tvVideoDefault' : 'tvDefault', { name: el.value }); }
    else setC('tvSet', { [f]: f === 'slideSecs' ? +el.value : el.value });
  }

  // ---- the audio player is off then: do its scheduled songs play? Asked here, with what is scheduled in this very time and
  // with the sound cards (the same one: the video is silent while a song plays; two: both are heard) ----
  let A = null, askNo = 0;                                    // the answer of profileTimeLook for the time as it is typed now
  const what4 = () => ({ from: ed.from, until: ed.until, profile: ed.profile, show: ed.show, repeat: ed.repeat === 'tomorrow' ? 'date' : ed.repeat, date: ed.repeat === 'tomorrow' ? tomorrow() : ed.date, days: ed.days, sound: ed.sound, soundName: ed.soundName });
  // a YouTube link is pasted, or chosen from the live links saved on this Pi (Settings › YouTube › Live channels, one list for
  // both players); the chosen one stands in the link's box, so what is saved is always what is seen there
  const linkKey = (s) => String(s || '').trim().replace(/^https?:\/\//i, '').replace(/^(www|m)\./i, '').replace(/\/$/, ''), savedNow = () => (P.live || []).find(l => linkKey(l.link) === linkKey(ed.link));
  function savedHtml() {
    const l = P.live || [], now = savedNow();
    if (!l.length) return '<label class="pt-f">From saved live links <select data-f="saved" disabled><option value="">None saved on this Pi yet</option></select></label><div class="pt-note">Save a channel’s live page (youtube.com/@name/live) in Settings › YouTube › Live channels, and it can be chosen here.</div>';
    return `<label class="pt-f">From saved live links <select data-f="saved"><option value="">Choose one…</option>${l.map((x, i) => `<option value="${i}"${x === now ? ' selected' : ''}>${E(x.title || x.link)}</option>`).join('')}</select></label>`;
  }
  function markSaved() { const n = box.querySelector('[data-f="saved"]'), l = savedNow(); if (n) n.value = l ? String(P.live.indexOf(l)) : ''; }
  function fromSaved(v) {
    const l = v === '' ? null : (P.live || [])[+v], n = box.querySelector('[data-f="link"]');
    if (l) { ed.link = l.link; ed.title = l.title || ''; ed.err = ''; if (n) n.value = l.link; }
    markSaved();
  }
  // where the sound of the video, YouTube or the slideshow's music comes from in this time: as usual, or from a card of its own
  function soundHtml() {
    const s = A && A.sound; if (!s || ed.def) return '';
    const opt = (v, l) => `<option value="${E(v)}"${v === ed.sound ? ' selected' : ''}>${E(l)}</option>`, l = s.list || [];
    return `<label class="pt-f">Sound from <select data-f="sound">${opt('', `The default sound card${s.usual ? ` — ${s.usual}` : ''}`)}${opt('tv', s.hdmi || 'The TV (through the HDMI cable)')}${l.map(c => opt(c.id, c.label)).join('')}${opt('default', 'System default')}${opt('off', 'No sound')}${!ed.sound || ['tv', 'default', 'off'].includes(ed.sound) || l.some(c => c.id === ed.sound) ? '' : opt(ed.sound, `${ed.soundName || ed.sound} — not connected`)}</select></label>`;
  }
  function soundNote() {
    const s = A && A.sound; if (!s || ed.def) return '';
    const own = ed.sound ? `For this time only. Afterwards the sound comes from the default sound card again${s.usual ? ` (${s.usual})` : ''}, the one chosen in Settings › TV.` : '', bad = s.muted && ed.sound !== 'off' ? 'The TV’s sound is muted right now, or its volume is 0. It stays so in this time too, until you change it in Settings › TV.' : '';
    return (bad ? `<div class="pt-warn">${E(bad)}</div>` : '') + (A.tvNote ? `<div class="pt-warn">${E(A.tvNote)}.</div>` : '') + (own ? `<div class="pt-note">${E(own)}</div>` : '');
  }
  function cardText() {
    const l = A.songs.filter(s => s.card), list = l.length ? l : A.card ? [A.card] : [], cards = (x) => [...new Set(x.map(s => s.card))].join(', ');
    if (!A.tv) return `The songs play on ${cards(list)}.${!A.sound || ed.sound === 'off' || (!ed.sound && A.sound.usual === 'no sound') ? ' The TV has no sound then.' : ''}`;
    const same = list.filter(s => s.same), other = list.filter(s => !s.same);
    if (!other.length) return `Same sound card as the TV (${A.tv}): while a song plays, the video goes on without its sound.`;
    if (!same.length) return `Another sound card: the songs play on ${cards(other)}, the TV’s sound comes from ${A.tv}. Both are heard at the same time.`;
    return `${same.map(oneOf).join(', ')}: same sound card as the TV (${A.tv}), so the video goes on without its sound while they play. ${other.map(oneOf).join(', ')}: on ${cards(other)}, heard together with the video.`;
  }
  function songsHtml() {
    if (!A || !A.off || ed.def) return '';
    const n = A.songs.length, now = ed.songs || (n ? '' : 'off'), mute = A.tv && A.card && A.card.same, queued = A.songs.some(s => s.what === 'queue');
    const one = (v, t, s) => `<label class="pt-opt"><input type="radio" name="ptsongs" data-f="songs" value="${v}"${now === v ? ' checked' : ''}><span><b>${t}</b><small>${E(s)}</small></span></label>`;
    return `<div role="radiogroup" aria-labelledby="ptsongsq"><div id="ptsongsq"><b>${n ? 'Should the scheduled songs play in this time?' : 'Should scheduled songs play in this time?'}</b><small>${E(n ? `Scheduled then: ${some(A.songs)}.` : 'Nothing is scheduled in it right now. This counts for what is added later.')}</small></div>`
      + one('off', 'No, they do not play', 'The audio player is off in this time. Its music goes on afterwards.')
      + one('scheduled', 'Yes, only the scheduled songs', `Each one plays at its time. The other music is paused, and goes on after this time.${queued ? ' A song in the queue with its own set time does not play.' : ''}`)
      + one('all', 'Yes, and the other music goes on too', mute ? 'The audio player goes on as always. The video has no sound while music plays.' : 'The audio player goes on as always.')
      + `<div class="pt-note">${E(cardText())}</div></div>`;
  }
  function drawA() {
    const sel = ed && box.querySelector('[data-pt-sound]'), sn = ed && box.querySelector('[data-pt-soundnote]');
    if (sel) { const h = soundHtml(), key = h.replace(/ selected/g, ''); if (sel.dataset.key !== key) { const f = sel.contains(document.activeElement); sel.innerHTML = h; sel.dataset.key = key; const n = f && sel.querySelector('select'); if (n) n.focus(); } }
    if (sn) sn.innerHTML = soundNote();
    const el = ed && box.querySelector('[data-pt-songs]'); if (!el) return;
    const a = document.activeElement, f = el.contains(a) && a.value;
    el.innerHTML = songsHtml();
    if (f) { const n = el.querySelector(`[value="${f}"]`); if (n) n.focus(); }
  }
  async function loadA() {
    const e = ed, no = ++askNo; if (!e || e.def) return;
    const r = await host.post('profileTimeLook', what4()).catch(() => null);
    if (ed !== e || no !== askNo || !r || !r.ok || !Array.isArray(r.songs)) return;
    A = r; if (Array.isArray(r.live) && JSON.stringify(r.live) !== JSON.stringify(P.live || [])) { P.live = r.live; const s = box.querySelector('[data-pt-saved]'); if (s) s.innerHTML = savedHtml(); }
    drawA();
  }

  function editor() {
    const d = ed.def, none = d && !ed.profile;
    const opt = (v, l, on) => `<option value="${E(v)}"${on ? ' selected' : ''}>${E(l)}</option>`;
    const prof = (d ? opt('', 'What was chosen by hand', none) : '') + (P.profiles || []).map(p => opt(p.id, p.label, p.id === ed.profile)).join('');
    // (what the chosen card can show comes first; the rest in groups that say what "This Pi is" becomes)
    const groups = new Map(); for (const s of allShows()) { const p = fit(ed.profile, s.id); groups.set(p, [...(groups.get(p) || []), s]); }
    const one = (s) => opt(s.id, s.label, s.id === ed.show), own = (groups.get(ed.profile) || []).map(one).join('');
    const rest = [...groups].filter(([p]) => p !== ed.profile).map(([p, l]) => `<optgroup label="This Pi is then ${E(labelOf(p))}">${l.map(one).join('')}</optgroup>`).join('');
    return `<div class="pt-ed"><div class="pt-head"><b>${d ? 'The default, when a time is over' : ed.id ? 'Change the time' : 'A new time'}</b>${d ? '<span>The Pi goes back to this after every timed change — also when it was off at that moment, or something else was chosen by hand meanwhile. It changes nothing right now.</span>' : ''}</div>`
      + (d ? '' : `<div class="pt-f pt-times"><label>From <input type="time" data-f="from" value="${E(ed.from)}"></label><label>until <input type="time" data-f="until" value="${E(ed.until)}"></label><small data-pt-next>${nextDay()}</small></div>`)
      + `<label class="pt-f">${d ? 'This Pi is then' : 'This Pi is'} <select data-f="profile">${prof}</select></label>`
      + (none ? '' : `<label class="pt-f">On the TV <select data-f="show">${opt('', ed.profile === 'audio' ? 'Nothing — no picture' : d ? 'As it was before the time' : 'As it was', !ed.show)}${own}${rest}</select></label>`)
      + (ed.moved ? `<div class="pt-moved" role="status">${E(ed.moved)}</div>` : '')
      + (ed.show === 'youtube' ? `<label class="pt-f">YouTube link <input type="url" data-f="link" value="${E(ed.link)}" placeholder="A video, a live stream, a playlist or a channel’s …/live page" spellcheck="false" autocomplete="off"></label><div class="pt-sn" data-pt-saved>${savedHtml()}</div>` : '')
      + (hint() ? `<div class="pt-note">${E(hint())}</div>` : '')
      + (d ? '' : `<div data-pt-sound>${soundHtml()}</div><div class="pt-sn" data-pt-soundnote>${soundNote()}</div>`)
      + `<div class="pt-c" data-pt-content>${content()}</div>`
      + (d ? '' : `<div class="pt-f pt-seg" role="group" aria-label="Which days">${REPEAT.map(([k, l]) => `<button type="button" data-ptr="${k}" aria-pressed="${ed.repeat === k}"${ed.repeat === k ? ' class="on"' : ''}>${l}</button>`).join('')}</div>`
        + (ed.repeat === 'days' ? `<div class="pt-f pt-seg pt-days" role="group" aria-label="Days">${DAYS.map(([n, l]) => `<button type="button" data-ptd="${n}" aria-pressed="${ed.days.includes(n)}"${ed.days.includes(n) ? ' class="on"' : ''}>${l}</button>`).join('')}</div>` : '')
        + (ed.repeat === 'date' ? `<label class="pt-f">Date <input type="date" data-f="date" value="${E(ed.date)}" min="${E(P.today)}"></label>` : '')
        + `<div class="pt-c pt-ask" data-pt-songs>${songsHtml()}</div>`)
      + `<div class="pt-err" role="alert">${E(ed.err || '')}</div><div class="pt-btns"><button type="button" data-pt="cancel">Cancel</button><button type="button" class="pt-main" data-pt="save"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button></div></div>`
      + (d ? '' : '<div class="pt-note">When the audio player goes off for a time, its music fades out and goes on from its place afterwards; a recording that runs then is ended and kept. Tap another card above while a time is on, and the time is set aside until its end.</div>');
  }
  const nextDay = () => (ed.from && ed.until && ed.until <= ed.from ? 'the next day' : '');
  function open(x) {
    const t = x || {};
    ed = { id: t.id, from: t.from || '16:30', until: t.until || '21:30', profile: t.profile || (P.usual === 'video+display' ? 'audio+display' : 'video+display'), show: t.show || '', link: t.link || '', title: t.title || '',
      repeat: t.repeat === 'date' ? (t.date === P.today ? 'today' : t.date === tomorrow() ? 'tomorrow' : 'date') : t.repeat || 'daily', date: t.date || tomorrow(), days: Array.isArray(t.days) && t.days.length ? [...t.days] : [1, 2, 3, 4, 5], songs: t.songs || '', sound: t.sound || '', soundName: t.soundName || '', enabled: t.enabled !== false };
    if (!x && (P.shows[ed.profile] || []).some(s => s.id === 'youtube')) ed.show = 'youtube';
    C = {}; A = null; draw(); loadC(); loadA();
  }
  function openDef() { const d = P.def || {}; ed = { def: true, profile: d.profile || P.usual, show: d.show || '', link: d.link || '', title: d.title || '' }; C = {}; A = null; draw(); loadC(); }
  function draw() { if (box && P) box.innerHTML = ed ? editor() : list(); drawHome(); }
  // Home: what runs now, and what comes next (two at most, the rest by a button); nothing when no time is set
  let homeEl = null, homeHost = null, homeHtml = '', fromHome = false;
  function homeRow(t) {
    const n = t.on && P.timeNow, aside = n && n.aside;
    return `<div class="pt-hr${aside ? ' aside' : ''}" data-id="${E(t.id)}"><div><b>${n ? (aside ? `Timed change set aside until ${E(n.until)}` : `Timed change running now, until ${E(n.until)}`) : `Timed change set: ${E(t.nextDay)} ${E(t.span)}`}</b>
      <span class="pt-hw">${E(t.label)}${t.showLabel ? ` — ${E(t.showLabel)}` : ''}</span><small>${E(t.when)}${t.soundLabel ? ` · ${E(t.soundLabel)}` : ''}${n ? ` · then ${after()}` : ''}</small>${songLines(t)}</div>
      <span class="pt-act">${aside ? '<button type="button" data-pt="back">Use it again</button>' : ''}<button type="button" data-pt="edit">Edit</button></span></div>`;
  }
  function drawHome() {
    if (!homeEl || !P) return;
    const l = (P.times || []).filter(t => t.enabled !== false && (t.on || t.nextAt)).sort((a, b) => !!b.on - !!a.on || a.nextAt - b.nextAt), more = l.length - 2;
    const h = !l.length ? '' : (P.clockWait ? '<div class="pt-warn">The Pi’s clock is not right yet (no internet time since it was switched on). The timed changes wait for it.</div>' : '') + l.slice(0, 2).map(homeRow).join('') + (more > 0 ? `<div class="pt-btns"><button type="button" data-pt="all">${more} more timed change${more > 1 ? 's' : ''}…</button></div>` : '');
    homeEl.hidden = !h; if (h === homeHtml) return;
    const a = document.activeElement, r = a && homeEl.contains(a) && a.closest('[data-id]');
    homeEl.innerHTML = homeHtml = h;
    const f = r && [...homeEl.querySelectorAll('[data-id]')].find(x => x.dataset.id === r.dataset.id), k = f && f.querySelector(`[data-pt="${a.dataset.pt}"]`); if (k) k.focus();
  }
  const leave = () => { if (fromHome) { fromHome = false; homeHost.close(); } };
  function onHome(e) {
    const b = e.target.closest('[data-pt]'), r = b && b.closest('[data-id]'), t = r && P && (P.times || []).find(x => x.id === r.dataset.id); if (!b) return;
    if (b.dataset.pt === 'back') return act('profileTimeBack', {});
    if (b.dataset.pt === 'all') { ed = null; draw(); homeHost.open(); return; }
    if (!t) return;
    homeHost.open(); open(t); fromHome = true;
    setTimeout(() => { const el = box.querySelector('.pt-ed'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); }, 60);
  }

  // the Pi's clock now, HH:MM (its answer, and the time since then)
  const piNow = () => { const m = Math.floor((P.secs + (Date.now() - readAt) / 1000) / 60) % 1440, p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(m / 60))}:${p(m % 60)}`; };
  // is the time on right now, by the Pi's clock → the change comes at once
  function atOnce(x) {
    if (x.enabled === false || !(P.secs >= 0) || P.clockWait) return false;
    const now = piNow(), over = x.until <= x.from, dow = new Date(`${P.today}T12:00`).getDay(), runs = (k) => {        // (k: 0 today, 1 it began yesterday)
      if (x.repeat === 'daily') return true;
      if (x.repeat === 'days') return x.days.includes((dow + 7 - k) % 7);
      return k === 0 && x.repeat !== 'tomorrow' && (x.repeat === 'today' || x.date === P.today);
    };
    return over ? (now >= x.from && runs(0)) || (now < x.until && runs(1)) : now >= x.from && now < x.until && runs(0);
  }
  async function send(name, body) {
    let pin;
    if (P.locked) { pin = await host.pin('What this Pi does is locked', 'Type the PIN to change it.', 'OK'); if (pin === null) return null; }
    let r = null;
    try { r = await host.post(name, pin === undefined ? body : { ...body, pin }); } catch { r = { ok: false, error: 'No answer from the Pi — is it switched on and on the network?' }; }
    return r || { ok: false, error: 'No answer from the Pi' };
  }
  function done(r) { const was = P.profile; P = r; readAt = Date.now(); if (r.msg) host.say(r.msg); draw(); host.changed(r, was); }
  async function save() {
    if (busy) return;
    const fail = (t) => { ed.err = t; draw(); };
    if (ed.show === 'youtube' && !ed.link.trim()) return fail('Paste a YouTube link, or choose one');
    const show = shows().some(s => s.id === ed.show) ? ed.show : '', body = ed.def ? { profile: ed.profile, show, link: show === 'youtube' ? ed.link.trim() : '', title: ed.title }
      : { ...what4(), id: ed.id, show, link: show === 'youtube' ? ed.link.trim() : '', title: ed.title, ...(ed.songs ? { songs: ed.songs } : {}), ask: true, enabled: ed.enabled };
    if (!ed.def && ed.enabled && A && A.off && A.songs.length && !ed.songs) { fail('Choose whether the scheduled songs play in this time'); return showA(); }
    const songs = A && A.off ? ed.songs : '';
    if (!ed.def && atOnce(body) && P.profile !== ed.profile && !(await host.confirm('This time is on now', `It is ${piNow()} on the Pi: it changes to ${labelOf(ed.profile)} at once, and ${songs === 'all' ? 'the music goes on' : songs === 'scheduled' ? 'the music is paused' : 'what plays now stops'}.`, 'Save'))) return;
    busy = true; ed.err = ''; draw();
    const r = await send(ed.def ? 'profileTimeDefault' : 'profileTimeSave', body);
    busy = false;
    if (!ed) return;
    if (!r) return draw();
    if (r.ok === false) { fail(r.error || 'Not saved'); if (r.ask) { await loadA(); showA(); } return; }
    ed = null; done(r); leave();
  }
  const showA = () => { const el = box.querySelector('[data-pt-songs]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }); };
  async function act(name, body) {
    if (busy) return; busy = true;
    const r = await send(name, body); busy = false;
    if (!r) return draw();
    if (r.ok === false) { host.say(r.error || 'Not changed', true); host.reload(); return; }
    done(r);
  }

  function onClick(e) {
    const b = e.target.closest('button,[data-pt]'); if (!b || !P) return;
    const a = b.dataset.pt, r = b.closest('.pt-row'), t = r && (P.times || []).find(x => x.id === r.dataset.id);
    if (ed) {
      if (b.dataset.ptc) clickC(b);
      else if (b.dataset.ptr) { ed.repeat = b.dataset.ptr; draw(); loadA(); } else if (b.dataset.ptd) { const d = +b.dataset.ptd; ed.days = ed.days.includes(d) ? ed.days.filter(x => x !== d) : [...ed.days, d]; draw(); loadA(); }
      else if (a === 'cancel') { ed = null; draw(); host.reload(); leave(); } else if (a === 'save') save();
      return;
    }
    fromHome = false;
    if (a === 'add') open(null); else if (a === 'def') openDef(); else if (a === 'back') act('profileTimeBack', {});
    else if (t && a === 'edit') open(t);
    else if (t && a === 'enable') act('profileTimeEnable', { id: t.id, enabled: b.checked });
    else if (t && a === 'delete') host.confirm('Delete this timed change?', `${t.span} ${t.label}, ${t.when}.${t.on ? ' It is on now: the Pi goes back at once.' : ''}`, 'Delete').then(y => { if (y) act('profileTimeDelete', { id: t.id }); });
  }
  function onField(e) {
    if (ed && e.target.dataset && e.target.dataset.ptf) return fieldC(e.target, e);
    const f = e.target.dataset && e.target.dataset.f; if (!f || !ed) return;
    if (f === 'saved') return fromSaved(e.target.value);
    ed[f] = e.target.value; ed.err = '';
    if (f === 'link') { const l = savedNow(); ed.title = l ? l.title : ''; markSaved(); }
    if (f === 'songs') { const er = box.querySelector('.pt-err'); if (er) er.textContent = ''; return; }
    if (f === 'sound') { const c = A && A.sound && A.sound.list.find(x => x.id === ed.sound); if (c) ed.soundName = c.label; if (e.type === 'change') loadA(); return; }
    if (f === 'from' || f === 'until' || f === 'date') loadA();
    if (f === 'from' || f === 'until') { const n = box.querySelector('[data-pt-next]'); if (n) n.textContent = nextDay(); }
    // (the profile, what the TV shows: other fields; drawn again only when a choice was made, not while typing)
    if (e.type === 'change' && (f === 'profile' || f === 'show')) {
      ed.moved = '';
      if (f === 'show') {
        const p = fit(ed.profile, ed.show), was = ed.profile;
        if (p !== was) { ed.profile = p; ed.moved = `“This Pi is” changed to ${labelOf(p)}, which has it.${/audio/.test(was) && !/audio/.test(p) ? ' The audio player is not part of it: below, choose whether its scheduled songs play.' : ''}`; }
      } else if (ed.show && !shows().some(s => s.id === ed.show)) { ed.moved = `${labelOf(ed.profile)} does not have ${(allShows().find(s => s.id === ed.show) || {}).label}. Choose again under “On the TV”.`; ed.show = ''; }
      C.msg = ''; draw(); const el = box.querySelector(`[data-f="${f}"]`); if (el) el.focus(); loadC(); loadA(); }
    if (e.type === 'change' && f === 'date' && !C.day) drawC();
  }
  window.BkTimes = {
    mount(el, h) {
      if (!el) return; box = el; host = h; box.classList.add('pt-box');
      box.addEventListener('click', onClick); box.addEventListener('input', onField); box.addEventListener('change', onField);
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ed && e.target.matches('input')) { e.preventDefault(); if (!e.target.dataset.ptf) save(); else if (e.target.dataset.ptf === 'find') findC(); } });
      clearInterval(timer);
      // ("on now" and "next" go with the clock: read again while the list is on the screen)
      timer = setInterval(() => { if (((box.offsetParent && !ed) || (homeEl && homeEl.offsetParent)) && !busy && !document.hidden && P && (P.times || []).length) host.reload(); }, 20000);
      draw();
    },
    home(el, h) { if (!el) return; homeEl = el; homeHost = h; el.classList.add('pt-box'); el.addEventListener('click', onHome); drawHome(); },
    // (a time that is being edited stays as it is)
    render(answer) { if (!answer || !Array.isArray(answer.times)) return; P = answer; readAt = Date.now(); if (ed) drawHome(); else draw(); },
  };
})();
