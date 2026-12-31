/* Settings › What this Pi does › Timed changes: from a time until a time this Pi is something else, then the default again.
   One file for both pages (the video player's page and the audio player's page load it: /profile-times.js, with /profile-times.css).
   The page mounts it under its five cards — BkTimes.mount(box, host) — and calls BkTimes.render(answer) with every answer about
   what this Pi does (server/profile-times.js info()). host: post(name, body) → the answer · pin(title, text, ok) → the PIN or null ·
   confirm(title, text, ok) → true / false · say(text, bad) · changed(answer): the Pi may be something else now · reload().
   Handlers: profileTimeSave · profileTimeDelete · profileTimeEnable · profileTimeBack · profileTimeDefault. */
(() => {
  'use strict';
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
  const REPEAT = [['today', 'Today only'], ['daily', 'Every day'], ['days', 'Chosen days'], ['date', 'A date']];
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
  function row(t) {
    const off = t.enabled === false, state = off ? 'off' : t.on ? (P.timeNow && P.timeNow.aside ? 'set aside' : 'on now') : t.over ? 'over' : t.next ? `next: ${t.next}` : '';
    const m = t.missed || [], some = m.slice(0, 4).map(x => `${x.at} ${x.name || x.what}`).join(', ');
    return `<div class="pt-row${off || t.over ? ' off' : ''}${t.on && !(P.timeNow && P.timeNow.aside) ? ' on' : ''}" data-id="${E(t.id)}">
      <input type="checkbox" data-pt="enable" aria-label="${E(t.span)} on / off" title="On / off"${off ? '' : ' checked'}>
      <div class="pt-t"><div><b>${E(t.span)}</b> · ${E(t.label)}</div>${t.showLabel ? `<div>${E(t.showLabel)}</div>` : ''}<small>${E(t.when)}${state ? ` · ${E(state)}` : ''}</small>
      ${m.length && !off && !t.over ? `<small class="pt-warn">Scheduled in this time, and will not play: ${E(some)}${m.length > 4 ? ` and ${m.length - 4} more` : ''}</small>` : ''}</div>
      <span class="pt-act"><button type="button" data-pt="edit">Edit</button><button type="button" data-pt="delete">Delete</button></span></div>`;
  }

  // ---- the editor: a time, or the default ----
  const shows = () => (P.shows && P.shows[ed.profile]) || [];
  function editor() {
    const d = ed.def, none = d && !ed.profile, s = shows();
    const opt = (v, l, on) => `<option value="${E(v)}"${on ? ' selected' : ''}>${E(l)}</option>`;
    const prof = (d ? opt('', 'What was chosen by hand', none) : '') + (P.profiles || []).map(p => opt(p.id, p.label, p.id === ed.profile)).join('');
    const links = [...(P.live || []).map(l => ({ ...l, live: 1 })), ...(P.links || []).filter(l => !(P.live || []).some(x => x.link === l.link))];
    return `<div class="pt-ed"><div class="pt-head"><b>${d ? 'The default, when a time is over' : ed.id ? 'Change the time' : 'A new time'}</b>${d ? '<span>The Pi goes back to this after every timed change — also when it was off at that moment, or something else was chosen by hand meanwhile. It changes nothing right now.</span>' : ''}</div>`
      + (d ? '' : `<div class="pt-f pt-times"><label>From <input type="time" data-f="from" value="${E(ed.from)}"></label><label>until <input type="time" data-f="until" value="${E(ed.until)}"></label><small data-pt-next>${nextDay()}</small></div>`)
      + `<label class="pt-f">${d ? 'This Pi is then' : 'This Pi is'} <select data-f="profile">${prof}</select></label>`
      + (s.length ? `<label class="pt-f">On the TV <select data-f="show">${opt('', d ? 'As it was before the time' : 'As it was', !ed.show)}${s.map(x => opt(x.id, x.label, x.id === ed.show)).join('')}</select></label>` : '')
      + (ed.show === 'youtube' && s.length ? `<label class="pt-f">YouTube link <input type="url" data-f="link" value="${E(ed.link)}" placeholder="A video, a live stream, a playlist or a channel’s …/live page" spellcheck="false" autocomplete="off"></label>
        ${links.length ? `<div class="pt-links">${links.map((l, i) => `<button type="button" data-ptlink="${i}"${l.link === ed.link ? ' class="on"' : ''} title="${E(l.link)}">${l.live ? '● ' : ''}${E(l.title || l.link.replace(/^https?:\/\/(www\.)?/, ''))}</button>`).join('')}</div>` : ''}` : '')
      + (d ? '' : `<div class="pt-f pt-seg" role="group" aria-label="Which days">${REPEAT.map(([k, l]) => `<button type="button" data-ptr="${k}" aria-pressed="${ed.repeat === k}"${ed.repeat === k ? ' class="on"' : ''}>${l}</button>`).join('')}</div>`
        + (ed.repeat === 'days' ? `<div class="pt-f pt-seg pt-days" role="group" aria-label="Days">${DAYS.map(([n, l]) => `<button type="button" data-ptd="${n}" aria-pressed="${ed.days.includes(n)}"${ed.days.includes(n) ? ' class="on"' : ''}>${l}</button>`).join('')}</div>` : '')
        + (ed.repeat === 'date' ? `<label class="pt-f">Date <input type="date" data-f="date" value="${E(ed.date)}" min="${E(P.today)}"></label>` : ''))
      + `<div class="pt-err" role="alert">${E(ed.err || '')}</div><div class="pt-btns"><button type="button" data-pt="cancel">Cancel</button><button type="button" class="pt-main" data-pt="save"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button></div></div>`
      + (d ? '' : '<div class="pt-note">When the audio player goes off for a time, its music fades out and goes on from its place afterwards; a recording that runs then is ended and kept. Tap another card above while a time is on, and the time is set aside until its end.</div>');
  }
  const nextDay = () => (ed.from && ed.until && ed.until <= ed.from ? 'the next day' : '');
  function open(x) {
    const t = x || {};
    ed = { id: t.id, from: t.from || '16:30', until: t.until || '21:30', profile: t.profile || (P.usual === 'video+display' ? 'audio+display' : 'video+display'), show: t.show || '', link: t.link || '', title: t.title || '',
      repeat: t.repeat === 'date' ? (t.date === P.today ? 'today' : 'date') : t.repeat || 'daily', date: t.date || P.today, days: Array.isArray(t.days) && t.days.length ? [...t.days] : [1, 2, 3, 4, 5], enabled: t.enabled !== false };
    if (!x && (P.shows[ed.profile] || []).some(s => s.id === 'youtube')) ed.show = 'youtube';
    draw();
  }
  function openDef() { const d = P.def || {}; ed = { def: true, profile: d.profile || P.usual, show: d.show || '', link: d.link || '', title: d.title || '' }; draw(); }
  function draw() { if (box && P) box.innerHTML = ed ? editor() : list(); }

  // the Pi's clock now, HH:MM (its answer, and the time since then)
  const piNow = () => { const m = Math.floor((P.secs + (Date.now() - readAt) / 1000) / 60) % 1440, p = (n) => String(n).padStart(2, '0'); return `${p(Math.floor(m / 60))}:${p(m % 60)}`; };
  // is the time on right now, by the Pi's clock → the change comes at once
  function atOnce(x) {
    if (x.enabled === false || !(P.secs >= 0) || P.clockWait) return false;
    const now = piNow(), over = x.until <= x.from, dow = new Date(`${P.today}T12:00`).getDay(), runs = (k) => {        // (k: 0 today, 1 it began yesterday)
      if (x.repeat === 'daily') return true;
      if (x.repeat === 'days') return x.days.includes((dow + 7 - k) % 7);
      return k === 0 && (x.repeat === 'today' || x.date === P.today);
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
    if (ed.show === 'youtube' && shows().length && !ed.link.trim()) return fail('Paste a YouTube link, or choose one');
    const show = shows().some(s => s.id === ed.show) ? ed.show : '', body = ed.def ? { profile: ed.profile, show, link: show === 'youtube' ? ed.link.trim() : '', title: ed.title }
      : { id: ed.id, from: ed.from, until: ed.until, profile: ed.profile, show, link: show === 'youtube' ? ed.link.trim() : '', title: ed.title, repeat: ed.repeat, date: ed.date, days: ed.days, enabled: ed.enabled };
    if (!ed.def && atOnce(body) && P.profile !== ed.profile && !(await host.confirm('This time is on now', `It is ${piNow()} on the Pi: it changes to ${labelOf(ed.profile)} at once, and what plays now stops.`, 'Save'))) return;
    busy = true; ed.err = ''; draw();
    const r = await send(ed.def ? 'profileTimeDefault' : 'profileTimeSave', body);
    busy = false;
    if (!ed) return;
    if (!r) return draw();
    if (r.ok === false) return fail(r.error || 'Not saved');
    ed = null; done(r);
  }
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
      if (b.dataset.ptr) { ed.repeat = b.dataset.ptr; draw(); } else if (b.dataset.ptd) { const d = +b.dataset.ptd; ed.days = ed.days.includes(d) ? ed.days.filter(x => x !== d) : [...ed.days, d]; draw(); }
      else if (b.dataset.ptlink) {
        const all = [...(P.live || []), ...(P.links || []).filter(l => !(P.live || []).some(x => x.link === l.link))], l = all[+b.dataset.ptlink];
        if (l) { ed.link = l.link; ed.title = l.title || ''; draw(); }
      } else if (a === 'cancel') { ed = null; draw(); host.reload(); } else if (a === 'save') save();
      return;
    }
    if (a === 'add') open(null); else if (a === 'def') openDef(); else if (a === 'back') act('profileTimeBack', {});
    else if (t && a === 'edit') open(t);
    else if (t && a === 'enable') act('profileTimeEnable', { id: t.id, enabled: b.checked });
    else if (t && a === 'delete') host.confirm('Delete this timed change?', `${t.span} ${t.label}, ${t.when}.${t.on ? ' It is on now: the Pi goes back at once.' : ''}`, 'Delete').then(y => { if (y) act('profileTimeDelete', { id: t.id }); });
  }
  function onField(e) {
    const f = e.target.dataset && e.target.dataset.f; if (!f || !ed) return;
    ed[f] = e.target.value; ed.err = '';
    if (f === 'link') ed.title = '';
    if (f === 'from' || f === 'until') { const n = box.querySelector('[data-pt-next]'); if (n) n.textContent = nextDay(); }
    // (the profile, what the TV shows: other fields; drawn again only when a choice was made, not while typing)
    if (e.type === 'change' && (f === 'profile' || f === 'show')) { if (!shows().some(s => s.id === ed.show)) ed.show = ''; draw(); const el = box.querySelector(`[data-f="${f}"]`); if (el) el.focus(); }
  }
  window.BkTimes = {
    mount(el, h) {
      if (!el) return; box = el; host = h; box.classList.add('pt-box');
      box.addEventListener('click', onClick); box.addEventListener('input', onField); box.addEventListener('change', onField);
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ed && e.target.matches('input')) { e.preventDefault(); save(); } });
      clearInterval(timer);
      // ("on now" and "next" go with the clock: read again while the list is on the screen)
      timer = setInterval(() => { if (box.offsetParent && !ed && !busy && !document.hidden && P && (P.times || []).length) host.reload(); }, 20000);
      draw();
    },
    // (a time that is being edited stays as it is)
    render(answer) { if (!answer || !Array.isArray(answer.times)) return; P = answer; readAt = Date.now(); if (!ed) draw(); },
  };
})();
