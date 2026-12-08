/* Settings › Network › Phone hotspot — the Pi's own Wi-Fi network: a phone joins it and opens the player, no router needed.
   One file for both pages (the video player's page and the audio player's page load it: /hotspot.js, with /hotspot.css); it uses what
   both pages have: $, q, esc, toast, confirmBox, copyText, qrSvg, loader, KEY — and, when the page has them, netIc and pageOverWifi.
   The page's Wi-Fi code calls loadHotspot() after it reads Wi-Fi; the markup is <div id="hotspotBox"></div> below the Wi-Fi card.
   Handlers (server/system.js): hotspot · hotspotSet {ssid, password, start, adapter} · hotspotStart · hotspotOn · hotspotOff. With a second
   Wi-Fi adapter the card offers the choice of adapter (the hotspot on its own adapter lets the Pi's normal Wi-Fi stay on). The password is kept on the Pi (and shown
   here, behind "Show", and as a join QR code — it is made to be shared with the phones). */
(() => {
  'use strict';
  const box = () => document.getElementById('hotspotBox');
  let HS = null, edit = false, busy = '', showPass = false, draft = null, seq = 0;

  // letters and numbers that are not mixed up when read aloud (no 0 O 1 l I)
  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
  const rnd = (n) => { const a = new Uint32Array(n); crypto.getRandomValues(a); return [...a].map(v => ALPHA[v % ALPHA.length]).join(''); };
  const bytes = (s) => new TextEncoder().encode(s).length;
  // the text of a "join this Wi-Fi" QR code (phones' cameras read it): WIFI:T:WPA;S:name;P:password;;  — \ ; , : " are escaped
  const wq = (s) => String(s).replace(/([\\;,:"])/g, '\\$1');
  const joinText = (h) => `WIFI:T:WPA;S:${wq(h.ssid)};P:${wq(h.password)};H:false;;`;
  const linkOf = (h) => `http://${h.address}:${h.port}/phone/?k=${encodeURIComponent(KEY)}`;
  const mask = (s) => '•'.repeat(Math.min(12, (s || '').length));
  const overHotspot = () => !!HS && !!HS.on && location.hostname === HS.address;
  const overWifi = () => { try { return typeof pageOverWifi === 'function' && pageOverWifi(); } catch { return false; } };
  const START = [['off', 'Only when I turn it on'], ['on', 'At every start of the Pi'], ['fallback', 'At start, when no saved Wi-Fi network is in reach']];
  const startNote = { off: '', on: 'The Pi makes it by itself at every start.', fallback: 'The Pi makes it by itself when no saved Wi-Fi network is in reach.' };
  // ---- the Wi-Fi adapters: with a second (USB) one the hotspot has an adapter of its own and the Pi's normal Wi-Fi stays on ----
  const adapters = () => (HS && HS.adapters) || [];
  const adLabel = (a) => `${a.dev} — ${a.usb ? 'USB adapter' : 'the Pi’s own Wi-Fi'}${a.ap ? '' : ' — cannot make a hotspot'}${a.ssid ? ` — on “${a.ssid}”` : ''}`;
  // the adapter to show chosen: the saved one; else (first time) a USB adapter that can make a hotspot; else the one the hotspot is on now
  const chosenAdapter = () => {
    const list = adapters();
    if (HS.adapter && list.some(a => a.mac === HS.adapter)) return HS.adapter;
    if (!HS.configured) { const a = list.find(x => x.usb && x.ap) || list.find(x => x.ap); if (a) return a.mac; }
    return (list.find(a => a.dev === HS.device) || list[0] || {}).mac || '';
  };
  const adapterRow = (dis) => {
    if (adapters().length < 2 && !HS.adapterMissing) return '';
    const cur = HS.adapterMissing ? '' : chosenAdapter();       // (its adapter is gone: "Not plugged in" is what the list shows until another is chosen)
    const opts = adapters().map(a => `<option value="${esc(a.mac)}"${a.mac === cur ? ' selected' : ''}${a.ap ? '' : ' disabled'}>${esc(adLabel(a))}</option>`);
    if (HS.adapterMissing) opts.unshift(`<option value="${esc(HS.adapter)}" selected disabled>Not plugged in (${esc(HS.adapter)})</option>`);
    const hint = HS.adapterMissing ? '<div class="set-note"><b>The hotspot’s Wi-Fi adapter is not plugged in.</b> Plug it in, or choose another adapter.</div>'
      : HS.separate ? '' : '<div class="set-note">A second Wi-Fi adapter is plugged in. Give the hotspot an adapter of its own, and the Pi’s normal Wi-Fi stays on while the hotspot is on.</div>';
    return `<label class="set-row">Wi-Fi adapter <select id="hsAdapter"${dis}>${opts.join('')}</select></label>${hint}`;
  };

  async function render() {
    const el = box(); if (!el || !HS) return;
    const my = ++seq;
    const ic = typeof netIc === 'function' ? netIc('wifi') : '';
    const head = (on) => `<div class="net-card-h">${ic}<b>Phone hotspot</b><span class="net-badge${on ? ' fixed' : ''}">${on ? 'On' : 'Off'}</span></div>`;
    const card = (inner, on) => `<div class="net-card hs-card">${head(on)}${inner}</div>`;
    if (!HS.available) { el.innerHTML = card(`<div class="net-hint">${esc(HS.why || 'Not available here')}</div>`, false); return; }
    const normal = adapters().find(a => a.dev === HS.normal), normalSsid = normal && normal.ssid;
    // (the name and password form, with two adapters: whichever is chosen, the hotspot gets one and the normal Wi-Fi the other)
    const choosing = (!HS.configured || edit) && adapters().length >= 2 && !HS.adapterMissing;
    const radioText = HS.separate
      ? `It runs on its own Wi-Fi adapter (${esc(HS.device)}), so the Pi’s normal Wi-Fi${normalSsid ? ` (“${esc(normalSsid)}”)` : ''} stays on.`
      : choosing ? 'It runs on the Wi-Fi adapter chosen below, and the Pi’s normal Wi-Fi uses the other one, so both are on at once.'
      : `It uses the Pi’s one Wi-Fi radio, so the Pi’s normal Wi-Fi is off while it is on. ${HS.cable ? 'The cable keeps working.' : '<b>This Pi has no cable</b>: YouTube, updates and a NAS on Wi-Fi wait until the hotspot is off.'}`;
    const intro = `<div class="net-hint">The Pi makes its own Wi-Fi network: a phone joins it and opens the player — no router needed. ${radioText}</div>`;
    if (!HS.radio) { el.innerHTML = card(`${intro}<div class="net-hint"><b>Turn Wi-Fi on first</b> (the Wi-Fi card above) — the hotspot uses it.</div>`, false); return; }
    if (!HS.country) { el.innerHTML = card(`${intro}<div class="net-hint"><b>Choose the Wi-Fi country first</b> (Settings › This Pi › Region) — each country has its own radio rules.</div>`, false); return; }
    const dis = busy ? ' disabled' : '';
    const startSel = `<label class="set-row">Starts <select id="hsStart"${dis}>${START.map(([v, l]) => `<option value="${v}"${v === HS.start ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    // ---- the name and the password (first time, or "Name and password…") ----
    if (!HS.configured || edit) {
      // (a Wi-Fi read while the form is being typed in must not wipe it)
      if (el.querySelector('.hs-form') && el.contains(document.activeElement)) return;
      if (!draft) draft = { ssid: HS.ssid || `BK-Player-${rnd(4)}`, password: HS.password || rnd(10) };
      el.innerHTML = card(`${intro}
        <div class="hs-form">
          <label class="set-row">Name <input id="hsSsid" type="text" maxlength="32" spellcheck="false" autocomplete="off" value="${esc(draft.ssid)}"></label>
          <label class="set-row">Password <input id="hsPass" type="${showPass ? 'text' : 'password'}" maxlength="63" spellcheck="false" autocomplete="new-password" value="${esc(draft.password)}"><button type="button" id="hsGen" title="Make a new password">New</button></label>
          <label class="set-row check"><input type="checkbox" id="hsShowForm"${showPass ? ' checked' : ''}> Show the password</label>
          ${adapterRow(dis)}
          <div class="set-note">8 to 63 letters, numbers or signs. It is kept on the Pi, and shown here (behind “Show”) and as a join QR code, so you can give it to the phones.</div>
          <div class="net-actions left"><button type="button" id="hsSave" class="primary"${dis}>${busy || 'Save'}</button>${HS.configured ? `<button type="button" id="hsCancel"${dis}>Cancel</button>` : ''}</div>
        </div>`, HS.on);
      return;
    }
    // ---- saved: off → "Turn on"; on → join steps ----
    if (!HS.on) {
      el.innerHTML = card(`${intro}
        <div class="net-card-t"><div class="net-addr">${esc(HS.ssid)}</div><div class="net-sub">${esc(startNote[HS.start] || 'Off — turn it on when you need it')}</div></div>
        ${startSel}
        ${adapterRow(dis)}
        <div class="net-actions left"><button type="button" id="hsOn" class="primary"${dis || (HS.adapterMissing ? ' disabled' : '')}>${busy || 'Turn on'}</button><button type="button" id="hsEdit"${dis}>Name and password…</button></div>`, false);
      return;
    }
    const join = linkOf(HS);
    const [s1, s2] = await Promise.all([qrSvg(joinText(HS)), qrSvg(join)]);
    if (my !== seq) return;                                  // (a newer picture is on its way)
    const n = HS.clients;
    el.innerHTML = card(`
      <div class="net-card-t"><div class="net-addr">${esc(HS.ssid)}</div><div class="net-sub">on${HS.separate ? ` · ${esc(HS.device)}` : ''} · ${n === null || n === undefined ? 'phones can join it' : `${n} phone${n === 1 ? '' : 's'} joined`}</div></div>
      <div class="hs-steps">
        <div class="hs-step"><b>1 · Join the Pi’s Wi-Fi</b>
          <div class="hs-qr">${s1 || ''}</div>
          <div class="sub">Scan with the phone’s camera, or pick “${esc(HS.ssid)}” in its Wi-Fi list.</div>
          <div class="hs-pass">Password <code id="hsPassShown">${esc(showPass ? HS.password : mask(HS.password))}</code><button type="button" id="hsShow" class="link-btn">${showPass ? 'Hide' : 'Show'}</button></div>
        </div>
        <div class="hs-step"><b>2 · Open the player</b>
          <div class="hs-qr">${s2 || ''}</div>
          <code>${esc(join)}</code>
          <button type="button" id="hsCopy">Copy link</button>
        </div>
      </div>
      <div class="set-note">${HS.separate ? 'The Pi’s normal Wi-Fi is on too, so a phone on this Wi-Fi may be able to use the Pi’s internet connection.' : 'A phone on this Wi-Fi has no internet.'} If it asks to stay connected, say yes — the player itself runs on the Pi.</div>
      ${startSel}
      ${adapterRow(dis)}
      <div class="net-actions left"><button type="button" id="hsOff" class="danger"${dis}>${busy || 'Turn off'}</button><button type="button" id="hsEdit"${dis}>Name and password…</button></div>`, true);
  }

  window.loadHotspot = loader(async () => {
    const r = await q('hotspot', {}, true);
    if (r && r.ok) { HS = r; await render(); }
  });
  // a few more looks after turning it on / off (the radio takes a moment, and the phones join later)
  const follow = () => { for (const ms of [3000, 8000, 15000]) setTimeout(() => { if (!busy && !edit) window.loadHotspot(); }, ms); };
  const settingsOpen = () => { const m = document.getElementById('settingsModal'); return !!m && !m.hidden; };
  setInterval(() => { if (HS && HS.on && !busy && !edit && !document.hidden && settingsOpen()) window.loadHotspot(); }, 8000);

  const el0 = box();
  if (!el0) return;
  el0.addEventListener('change', async (e) => {
    if (e.target.id === 'hsShowForm') { showPass = e.target.checked; const p = document.getElementById('hsPass'); if (p) p.type = showPass ? 'text' : 'password'; }
    if (e.target.id === 'hsStart' && HS) { await q('hotspotStart', { start: e.target.value }); window.loadHotspot(); }
    // another adapter for a saved hotspot (while the name and password are being edited it is saved with them): it is made again on that adapter
    if (e.target.id === 'hsAdapter' && HS && HS.configured && !edit) {
      if (HS.on && !(await confirmBox({ message: 'Move the hotspot to this adapter?', ok: 'Move',
        detail: 'The phones that joined drop for a moment and join again.' }))) { window.loadHotspot(); return; }
      busy = 'Saving…'; render();
      await q('hotspotSet', { ssid: HS.ssid, password: HS.password, start: HS.start || 'off', adapter: e.target.value });
      busy = '';
      await window.loadHotspot(); if (HS.on) follow();
    }
  });
  el0.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b || !HS) return;
    if (b.id === 'hsGen') { const p = document.getElementById('hsPass'); if (p) { p.value = rnd(10); p.type = 'text'; showPass = true; const c = document.getElementById('hsShowForm'); if (c) c.checked = true; } }
    else if (b.id === 'hsEdit') { edit = true; draft = { ssid: HS.ssid, password: HS.password }; showPass = false; render(); }
    else if (b.id === 'hsCancel') { edit = false; draft = null; render(); }
    else if (b.id === 'hsShow') { showPass = !showPass; const s = document.getElementById('hsPassShown'); if (s) s.textContent = showPass ? HS.password : mask(HS.password); b.textContent = showPass ? 'Hide' : 'Show'; }
    else if (b.id === 'hsCopy') toast((await copyText(linkOf(HS))) ? 'Link copied — paste it on the phone, or scan the QR code' : 'Couldn’t copy — select the link and copy it');
    else if (b.id === 'hsSave') {
      const ssid = document.getElementById('hsSsid').value.trim(), password = document.getElementById('hsPass').value;
      if (!ssid) { toast('Type the hotspot name', true); return; }
      if (bytes(ssid) > 32) { toast('The hotspot name has 32 characters at most', true); return; }
      if (!/^[\x20-\x7e]{8,63}$/.test(password)) { toast('The password has 8 to 63 letters, numbers or signs (no accents)', true); return; }
      const pick = document.getElementById('hsAdapter');
      if (pick && HS.adapterMissing && pick.value === HS.adapter) { toast('Choose a Wi-Fi adapter that is plugged in', true); return; }
      draft = { ssid, password };
      busy = 'Saving…'; render();
      const r = await q('hotspotSet', { ssid, password, start: HS.start || 'off', adapter: pick ? pick.value : '' });
      busy = '';
      if (r.ok) { edit = false; draft = null; showPass = false; }
      await window.loadHotspot(); render();
    } else if (b.id === 'hsOn') {
      // (on an adapter of its own nothing else goes off: no question)
      const wifiNote = overWifi() ? ' This page reaches the Pi over Wi-Fi: it will lose the Pi. Join the hotspot with a phone, or open the page at the cable address.' : '';
      if (!HS.separate && !(await confirmBox({ message: 'Turn the hotspot on?', ok: 'Turn on', danger: overWifi(),
        detail: `The Pi’s normal Wi-Fi goes off while the hotspot is on. ${HS.cable ? 'The cable keeps working.' : 'This Pi has no cable: YouTube, updates and a NAS on Wi-Fi wait until you turn it off (or restart the Pi).'}${wifiNote}` }))) return;
      busy = 'Starting… (up to a minute)'; render();
      await q('hotspotOn', {});
      busy = '';
      await window.loadHotspot(); follow();
    } else if (b.id === 'hsOff') {
      if (overHotspot() && !(await confirmBox({ message: 'Turn the hotspot off?', ok: 'Turn off', danger: true,
        detail: 'This page is open over the hotspot: it will lose the Pi. Put the phone back on its normal Wi-Fi, then open the player at the Pi’s usual address.' }))) return;
      busy = 'Turning off…'; render();
      await q('hotspotOff', {});
      busy = '';
      await window.loadHotspot(); follow();
    }
  });
})();
