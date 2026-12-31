/* BK (Pi) Player: the shared mode bar, put on the audio player's page by the server (<script src="/chrome.js" data-page="audio">).
   ⌂ Home + a tab for each part the Pi's profile has on. Tapping a TV mode asks first when something is on the TV, then goes to the app.
   No libraries; own class names (bkc-); adds class "has-chrome" to <html> (chrome.css then moves the audio page under the bar). */
(function () {
  'use strict';
  var de = document.documentElement;
  if (de.classList.contains('has-chrome') || window.__bkChrome) return;
  window.__bkChrome = true;
  var me = document.currentScript, PAGE = (me && me.getAttribute('data-page')) || '';
  var KEY = '';
  try { KEY = new URLSearchParams(location.search).get('k') || localStorage.getItem('bkvp-pi-key') || localStorage.getItem('bkap-pi-key') || ''; } catch (e) { KEY = new URLSearchParams(location.search).get('k') || ''; }
  var THEMES = { midnight: 1, studio: 1, serene: 1, 'serene-dark': 1 };
  function theme() { try { var p = JSON.parse(localStorage.getItem('bkvp-pi-page-v1') || 'null'); if (p && THEMES[p.theme]) return p.theme; } catch (e) {} return 'midnight'; }
  var I = {
    home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-6h4v6"/>',
    audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="18" cy="16" r="3" fill="currentColor"/>',
    video: '<rect x="2.5" y="4.5" width="19" height="12.5" rx="2.5"/><path d="M10 8.5v4.5l4-2.25z" fill="currentColor"/><path d="M8 20.5h8"/>',
    pictures: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.7" fill="currentColor"/><path d="M21 16l-5.5-5.5L5 20"/>',
    videos: '<rect x="2.5" y="5" width="12" height="11" rx="2.2"/><path d="M14.5 9.2 20 6.5v8l-5.5-2.7z"/><path d="M5 19.5h9M12 17.5l2 2-2 2" stroke-width="1.8"/>',
    youtube: '<rect x="2" y="5" width="20" height="14" rx="4"/><path d="M10 9v6l5.2-3z" fill="currentColor" stroke="none"/>',
    slideshow: '<rect x="6" y="3.5" width="15" height="11" rx="2"/><path d="M3 8v10a2 2 0 0 0 2 2h12"/><circle cx="11" cy="8" r="1.4" fill="currentColor"/><path d="M21 12l-4-3.5L9 14.5"/>'
  };
  var SHORT = { audio: 'Audio', video: 'Video', pictures: 'Pictures', videos: 'Videos', youtube: 'YouTube', slideshow: 'Slideshow' };
  var LABEL = { audio: 'Audio player', video: 'Video player', pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'YouTube link', slideshow: 'Slideshow' };
  var st = null, sig = '', bar = null, note = '';
  function svg(n) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (I[n] || '') + '</svg>'; }
  var modeOf = function (tile) { return tile === 'video' ? 'queue' : tile; };
  var routeOf = function (tile) { return tile === 'video' ? 'player' : tile; };
  var appUrl = function (hash) { return '/' + (KEY ? '?k=' + encodeURIComponent(KEY) : '') + '#' + hash; };

  function api(path, opt) {
    opt = opt || {}; opt.cache = 'no-store'; opt.headers = Object.assign({ 'X-Key': KEY }, opt.headers || {});
    return fetch(path, opt).then(function (r) { return r.json(); });
  }
  // The operator lock (the audio player's: Settings › Operator lock): while it is on, the Pi refuses what changes Settings
  // with 403 { locked: true } until the PIN was typed. The page's unlock token goes with every request (header x-bk-unlock;
  // kept for this tab under the audio page's name). A locked answer: the PIN is asked, and the request is sent once more.
  var UNLOCK_SS = 'bkap-pi-unlock';
  function unlockToken() { try { return sessionStorage.getItem(UNLOCK_SS) || ''; } catch (e) { return ''; } }
  function post(name, body, pinned) {
    var h = { 'Content-Type': 'application/json', 'X-Key': KEY }, t = unlockToken();
    if (t) h['x-bk-unlock'] = t;
    return fetch('/api/q/' + name, { method: 'POST', cache: 'no-store', headers: h, body: JSON.stringify(body || {}) }).then(function (res) {
      return res.json().then(function (r) {
        if (res.status !== 403 || !r || !r.locked || pinned) return r;
        return opPin().then(function (ok) { return ok ? post(name, body, true) : r; });
      });
    });
  }
  // → true: the right PIN was typed. The audio page has its own PIN window (its padlock follows it); without it, a small one here.
  function opPin() {
    if (typeof window.askPin === 'function') return Promise.resolve(window.askPin('change')).then(function (ok) { return !!ok && !!unlockToken(); }, function () { return false; });
    return pinBox('Operator lock', 'Changing this is locked. Type the PIN to go on.', 'Unlock').then(function (pin) {
      if (pin === null) return false;
      return post('lockUnlock', { pin: pin }, true).then(function (r) {
        if (r && r.ok && r.token) { try { sessionStorage.setItem(UNLOCK_SS, r.token); } catch (e) {} return true; }
        if (r && r.ok) return true;                    // (the lock was turned off meanwhile)
        dialog('Operator lock', (r && r.error) || 'Wrong PIN', '', [['cancel', 'OK', 1]], 'cancel');
        return false;
      }, function () { return false; });
    });
  }

  // "something is on the TV" (the same rules as the app's own page)
  function busy(tv) {
    if (!tv || !tv.on || !tv.shown) return '';
    var w = tv.what, n = tv.name || '';
    if (tv.mode === 'queue' && w === 'queue') return 'Video player — ' + (n || 'the queue');
    if (tv.mode === 'pictures' && (w === 'today' || w === 'image') && !tv.video) return 'Pictures — ' + (n || 'a picture');
    if (tv.mode === 'videos' && tv.video && w !== 'blank') return 'Videos (loop) — ' + (n || 'a video');
    if (tv.mode === 'youtube' && tv.youtube) return 'YouTube — ' + (n || String(tv.link || '').replace(/^https?:\/\/(www\.)?/, '') || 'a link');
    if (tv.mode === 'slideshow' && tv.slideshow) return 'Slideshow — running';
    return '';
  }

  function render() {
    if (!bar) return;
    // what the profile switches off is hidden on the audio page too (chrome.css): no HDMI screen (Audio Player only) → no
    // "TV screen (HDMI)" / "Start screen" in its Settings; no YouTube feature (Audio Player + Display) → no TV YouTube-link tab
    var fb = document.getElementById('bkpi-home'); if (fb) fb.remove();     // (the server's fallback link: not needed, this script runs)
    var f = st && st.features;
    de.classList.toggle('bkc-nodisplay', !!(f && !f.display));
    de.classList.toggle('bkc-noyt', !!(f && !f.youtube));
    var tiles = st && st.tiles ? st.tiles.map(function (t) { return t.id; }) : ['audio'];
    var others = tiles.filter(function (t) { return t !== 'audio'; });
    // the audio player only: nothing to switch to — no bar (the profile is changed in Settings › What this Pi does, below)
    if (st && !others.length && st.profile) { bar.hidden = true; de.classList.remove('has-chrome'); sig = ''; return; }
    bar.hidden = false; de.classList.add('has-chrome');
    var key = JSON.stringify([tiles, st && st.tv && st.tv.on ? st.tv.mode : '', note, theme()]);
    if (key === sig) return;
    sig = key;
    bar.className = 'bkc-bar bkc-' + theme();
    var live = st && st.tv && st.tv.on ? st.tv.mode : '';
    var html = '<button type="button" class="bkc-home" data-home="1" title="Home" aria-label="Home">' + svg('home') + '</button>';
    tiles.forEach(function (t) {
      var on = t === 'audio' && PAGE === 'audio';
      html += '<button type="button" data-tile="' + t + '" class="' + (on ? 'on' : '') + (live === modeOf(t) && t !== 'audio' ? ' live' : '') + '"' + (on ? ' aria-current="page"' : '') + ' title="' + LABEL[t] + '">' + svg(t) + '<span>' + SHORT[t] + '</span></button>';
    });
    if (note) html += '<span class="bkc-note" role="alert"></span>';
    bar.innerHTML = html;
    var nt = bar.querySelector('.bkc-note'); if (nt) nt.textContent = note;
  }

  // "The TV is playing now": → 'switch' | 'look' | 'cancel'
  function ask(what, target) {
    return dialog('The TV is playing now', what, 'Switch the TV to ' + target + '?',
      [['switch', 'Switch and stop it', 1], ['look', 'Just look — keep playing'], ['cancel', 'Cancel']], 'look');
  }
  // a small question window: buttons [[answer, text, primary]], the safe answer has the focus; Esc / outside = 'cancel'
  function dialog(title, what, question, buttons, safe) {
    return new Promise(function (resolve) {
      var m = document.createElement('div'); m.className = 'bkc-modal bkc-' + theme();
      m.innerHTML = '<div class="bkc-dialog" role="dialog" aria-modal="true" aria-labelledby="bkcT"><h3 id="bkcT"></h3><p class="bkc-what"></p><p class="bkc-q"></p><div class="bkc-btns"></div></div>';
      m.querySelector('#bkcT').textContent = title;
      m.querySelector('.bkc-what').textContent = what; m.querySelector('.bkc-q').textContent = question;
      buttons.forEach(function (b) {
        var el = document.createElement('button'); el.type = 'button'; el.setAttribute('data-a', b[0]); el.textContent = b[1];
        if (b[2]) el.className = 'bkc-primary';
        m.querySelector('.bkc-btns').appendChild(el);
      });
      var prev = document.activeElement;
      function done(a) { document.removeEventListener('keydown', onKey, true); m.remove(); if (prev && prev.focus) try { prev.focus(); } catch (e) {} resolve(a); }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done('cancel'); return; }
        if (e.key === 'Tab') {
          var b = [].slice.call(m.querySelectorAll('button')), i = b.indexOf(document.activeElement);
          e.preventDefault(); b[(i + (e.shiftKey ? -1 : 1) + b.length) % b.length].focus();
        } else if (e.key.length === 1 || e.key === ' ') e.stopPropagation();       // (the audio page's keys stay quiet)
      }
      m.addEventListener('click', function (e) { var b = e.target.closest('[data-a]'); if (b) done(b.getAttribute('data-a')); else if (e.target === m) done('cancel'); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(m);
      m.querySelector('[data-a=' + safe + ']').focus();                             // (the safe answer has the focus)
    });
  }

  function say(t) { note = t; sig = ''; render(); setTimeout(function () { note = ''; sig = ''; render(); }, 4000); }
  function pick(tile) {
    var id = modeOf(tile), tv = st && st.tv, b = busy(tv);
    var same = !!(tv && tv.on && tv.mode === id);
    var go = same || !b ? Promise.resolve(same ? 'same' : 'switch') : ask(b, LABEL[tile]);
    go.then(function (a) {
      if (a === 'cancel') return;
      if (a !== 'switch') { location.href = appUrl(routeOf(tile)); return; }          // 'look' / same: the TV is not touched
      (id === 'queue' ? post('useQueue') : post('tvSet', { enabled: true, mode: id })).then(function (r) {
        if (r && r.ok === false) { say(r.error || 'Could not switch the TV'); return; }
        location.href = appUrl(routeOf(tile));
      }, function () { say('Not connected to the Pi'); });
    });
  }

  function poll() {
    if (!KEY) { render(); return; }
    api('/api/status').then(function (s) {
      // the audio player was switched off from another screen (Settings › What this Pi does): this page has nothing to
      // show any more ("Connection lost" for ever) — to the app: the Video player, or Home
      if (PAGE === 'audio' && s && s.features && s.features.audio === false) { location.replace(appUrl(s.direct === 'video' ? 'player' : 'home')); return; }
      if (s && s.ok !== false) { st = s; var j = JSON.stringify([s.tiles, s.tv && s.tv.on, s.tv && s.tv.mode]); if (j !== poll.last) { poll.last = j; sig = ''; } render(); } }, function () {});
  }

  // ---- Settings › What this Pi does, inside the audio page's own Settings (the profile: five cards) ----
  // The audio page folds its Settings into sections made from its headings; one more section of the same kind goes first.
  var PROF = null, profBox = null;
  function addProfileSection() {
    if (PAGE !== 'audio') return;
    var body = document.querySelector('#settingsModal .dlg-body');
    if (!body || body.querySelector('.set-sec[data-sec="What this Pi does"]')) return;
    var chev = body.querySelector('.set-sec-head .chev');
    var sec = document.createElement('section'); sec.className = 'set-sec'; sec.setAttribute('data-sec', 'What this Pi does');
    sec.innerHTML = '<button type="button" class="set-sec-head" aria-expanded="false" title="Show / hide What this Pi does"><span>What this Pi does</span>' +
      '<i class="chev" aria-hidden="true">' + (chev ? chev.innerHTML : '') + '</i></button><div class="set-sec-body">' +
      '<div class="set-note">Choose which parts of BK (Pi) Player run on this Pi. The audio player and the video player never run together.</div>' +
      '<div class="bkc-prof" role="radiogroup" aria-label="What this Pi does"><div class="sub">Reading…</div></div><div class="bkc-ptimes"></div></div>';
    body.insertBefore(sec, body.firstChild);
    profBox = sec.querySelector('.bkc-prof');
    profBox.addEventListener('click', function (e) {
      var k = e.target.closest('[data-plock]'); if (k) { lockAction(k.getAttribute('data-plock')); return; }
      var m = e.target.closest('[data-pmode]'); if (m) { toggleMode(m); return; }
      var c = e.target.closest('[data-profile]'); if (c) chooseProfile(c.getAttribute('data-profile'));
    });
    // Timed changes (profile-times.js, the same on the video player's page)
    if (window.BkTimes) window.BkTimes.mount(sec.querySelector('.bkc-ptimes'), {
      post: post, reload: loadProfile, pin: pinBox, key: function () { return KEY; }, token: unlockToken,
      tvChanged: function () { if (typeof window.loadTv === 'function') window.loadTv(); },
      say: function (t, bad) { if (typeof window.toast === 'function') window.toast(t, bad); else if (bad) failed(t); },
      confirm: function (title, text, ok) { return dialog(title, text, '', [['ok', ok, 1], ['cancel', 'Cancel']], 'cancel').then(function (a) { return a === 'ok'; }); },
      changed: function (r) {
        // (no audio player any more: this page is switched off — to the app)
        if (!(r.features && r.features.audio)) { location.href = appUrl(r.direct === 'video' ? 'player' : 'home'); return; }
        PROF = r; renderProfile(); poll();
      }
    });
    sec.querySelector('.set-sec-head').addEventListener('click', loadProfile);      // (read again each time it opens)
    var gear = document.getElementById('settingsBtn'); if (gear) gear.addEventListener('click', loadProfile);
    loadProfile();
  }
  function loadProfile() { post('profile').then(function (r) { if (r && r.ok) { PROF = r; renderProfile(); } }, function () {}); }
  function renderProfile() {
    if (!profBox || !PROF) return;
    if (window.BkTimes) window.BkTimes.render(PROF);
    profBox.innerHTML = '';
    (PROF.profiles || []).forEach(function (p) {
      var on = p.id === PROF.profile;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'bkc-pcard' + (on ? ' on' : '');
      b.setAttribute('data-profile', p.id); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on));
      var t = document.createElement('b'); t.textContent = p.label;
      var s = document.createElement('small'); s.textContent = p.summary || '';
      b.appendChild(t); b.appendChild(s); profBox.appendChild(b);
      // a "+ Display" card: its display modes as chips (lit = used, grey = not used; tap to change)
      if (p.choices && p.choices.length) {
        var row = document.createElement('div'); row.className = 'bkc-pchips'; row.setAttribute('role', 'group');
        row.setAttribute('aria-label', p.label + ': the modes used on the TV');
        var lb = document.createElement('span'); lb.textContent = 'Use on the TV:'; row.appendChild(lb);
        p.choices.forEach(function (c) {
          var ch = document.createElement('button'); ch.type = 'button'; ch.className = 'bkc-pchip' + (c.on ? ' on' : '');
          ch.setAttribute('aria-pressed', String(!!c.on)); ch.setAttribute('data-pmode', c.id); ch.setAttribute('data-pfor', p.id);
          ch.textContent = (c.on ? '✓ ' : '') + c.label; row.appendChild(ch);
        });
        profBox.appendChild(row);
      }
    });
    // the lock of this section (a PIN for every change)
    var l = document.createElement('div'); l.className = 'bkc-plock';
    var lt = document.createElement('span');
    lt.textContent = PROF.locked ? '🔒 Locked with a PIN — changing what this Pi does needs the PIN' : '🔓 Not locked — anyone with the page can change what this Pi does';
    l.appendChild(lt);
    (PROF.locked ? [['change', 'Change the PIN…'], ['off', 'Remove the lock…']] : [['on', 'Lock with a PIN…']]).forEach(function (x) {
      var bt = document.createElement('button'); bt.type = 'button'; bt.setAttribute('data-plock', x[0]); bt.textContent = x[1]; l.appendChild(bt);
    });
    profBox.appendChild(l);
  }
  function chooseProfile(id) {
    if (!PROF || id === PROF.profile) return;
    var p = (PROF.profiles || []).filter(function (x) { return x.id === id; })[0]; if (!p) return;
    // locked: the PIN first
    if (PROF.locked) {
      pinBox('What this Pi does is locked', 'Type the PIN to switch to ' + p.label + '.', 'Switch').then(function (pin) { if (pin !== null) switchTo(id, p, pin); });
      return;
    }
    switchTo(id, p);
  }
  function switchTo(id, p, pin) {
    // something is playing (a song here, or something on the TV): ask first
    Promise.all([api('/audio/api/status').catch(function () { return null; }), api('/api/status').catch(function () { return null; })]).then(function (a) {
      var song = a[0] && a[0].playing ? 'Audio player — ' + (a[0].title || 'a song') : '';
      var tvb = a[1] ? busy(a[1].tv) : '';
      var what = song || tvb;
      var go = what ? dialog('Something is playing', what + ' will stop.', 'Switch to ' + p.label + '?', [['switch', 'Switch', 1], ['cancel', 'Cancel']], 'cancel') : Promise.resolve('switch');
      return go.then(function (ans) {
        if (ans !== 'switch') return;
        // at once: "Switching…" (stopping the audio player takes a moment, and its page loses its connection meanwhile —
        // without this it looked as if nothing happened)
        var wait = working('Switching to ' + p.label + '…');
        return post('profileSet', pin !== undefined ? { profile: id, pin: pin } : { profile: id }).then(function (r) {
          if (!r || r.ok === false) { wait.remove(); failed((r && r.error) || 'The Pi did not switch'); if (r && r.needPin) loadProfile(); return; }
          // no audio player in the new profile: this page is switched off — to the app (Home, or its one screen)
          if (!(r.features && r.features.audio)) { location.href = appUrl(r.direct === 'video' ? 'player' : 'home'); return; }
          wait.remove(); PROF = r; renderProfile(); poll();
        }, function () { wait.remove(); failed('No answer from the Pi — is it switched on and on the network?'); });
      });
    }, function () { failed('Not connected to the Pi'); });
  }
  // a display mode chip: switched on / off for that profile (at least one stays on); the PIN when the section is locked
  function toggleMode(chip) {
    if (!PROF) return;
    var pid = chip.getAttribute('data-pfor'), id = chip.getAttribute('data-pmode');
    var p = (PROF.profiles || []).filter(function (x) { return x.id === pid; })[0]; if (!p) return;
    var now = (p.choices || []).filter(function (c) { return c.on; }).map(function (c) { return c.id; });
    var off = now.indexOf(id) >= 0;
    var next = off ? now.filter(function (x) { return x !== id; }) : now.concat([id]);
    var c = (p.choices || []).filter(function (x) { return x.id === id; })[0], label = c ? c.label : id;
    if (!next.length) { failed('Keep at least one mode for the TV'); return; }
    var send = function (pin) {
      chip.disabled = true;
      post('profileModes', pin !== undefined ? { profile: pid, tiles: next, pin: pin } : { profile: pid, tiles: next }).then(function (r) {
        chip.disabled = false;
        if (!r || r.ok === false) { failed((r && r.error) || 'Not changed'); if (r && r.needPin) loadProfile(); return; }
        PROF = r; renderProfile(); poll();
      }, function () { chip.disabled = false; failed('Not connected to the Pi'); });
    };
    if (PROF.locked) { pinBox('What this Pi does is locked', 'Type the PIN to switch ' + label + (off ? ' off.' : ' on.'), off ? 'Switch off' : 'Switch on').then(function (pin) { if (pin !== null) send(pin); }); return; }
    send();
  }
  // a PIN (4 to 8 digits, shown as dots) → the PIN typed, or null (Cancel / Esc)
  function pinBox(title, text, okLabel) {
    return new Promise(function (resolve) {
      var m = document.createElement('div'); m.className = 'bkc-modal bkc-' + theme();
      m.innerHTML = '<div class="bkc-dialog" role="dialog" aria-modal="true" aria-labelledby="bkcPT"><h3 id="bkcPT"></h3><p class="bkc-what"></p>' +
        '<input class="bkc-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" aria-label="PIN">' +
        '<div class="bkc-btns"><button type="button" data-a="cancel">Cancel</button><button type="button" data-a="ok" class="bkc-primary"></button></div></div>';
      m.querySelector('#bkcPT').textContent = title; m.querySelector('.bkc-what').textContent = text;
      m.querySelector('[data-a="ok"]').textContent = okLabel || 'OK';
      var inp = m.querySelector('.bkc-pin'), prev = document.activeElement;
      function done(v) { document.removeEventListener('keydown', onKey, true); m.remove(); if (prev && prev.focus) try { prev.focus(); } catch (e) {} resolve(v); }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); return; }
        if (e.key === 'Enter' && e.target === inp) { e.preventDefault(); e.stopPropagation(); done(inp.value); return; }
        e.stopPropagation();                  // (the audio page's keys stay quiet while the PIN is typed)
      }
      m.addEventListener('click', function (e) { var b = e.target.closest('[data-a]'); if (b) done(b.getAttribute('data-a') === 'ok' ? inp.value : null); else if (e.target === m) done(null); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(m);
      setTimeout(function () { inp.focus(); }, 30);
    });
  }
  function newPin(title) {
    return pinBox(title, '4 to 8 digits. Keep it safe — forgotten, it is removed on the Pi with: bk-player unlock', 'Next').then(function (a) {
      if (a === null) return null;
      if (!/^\d{4,8}$/.test(a)) { failed('The PIN is 4 to 8 digits'); return null; }
      return pinBox(title, 'Type the same PIN again.', 'Save').then(function (b) {
        if (b === null) return null;
        if (a !== b) { failed('The two PINs are not the same — nothing changed'); return null; }
        return a;
      });
    });
  }
  function lockAction(a) {
    var go;
    if (a === 'on') go = newPin('Lock What this Pi does').then(function (pin) { return pin && post('modeLockSet', { pin: pin }); });
    else if (a === 'change') go = pinBox('Change the PIN', 'The PIN now:', 'Next').then(function (old) {
      return old === null ? null : newPin('Change the PIN').then(function (pin) { return pin && post('modeLockSet', { pin: pin, old: old }); });
    });
    else go = pinBox('Remove the lock', 'Type the PIN — then anyone with the page can change what this Pi does.', 'Remove the lock').then(function (pin) {
      return pin === null ? null : post('modeLockOff', { pin: pin });
    });
    go.then(function (r) {
      if (!r) return;
      if (r.ok === false) { dialog('Not changed', r.error || 'Not changed', '', [['cancel', 'OK', 1]], 'cancel'); return; }
      PROF = r; renderProfile();
    }, function () { failed('Not connected to the Pi'); });
  }
  // a small window that says what is happening (no buttons) — removed by the caller
  function working(text) {
    var m = document.createElement('div'); m.className = 'bkc-modal bkc-' + theme();
    m.innerHTML = '<div class="bkc-dialog" role="status" aria-live="polite"><h3 class="bkc-working"></h3><p class="bkc-q">The page opens by itself in a moment.</p></div>';
    m.querySelector('h3').textContent = text;
    document.body.appendChild(m);
    return m;
  }
  // an error that must be seen (the bar may be hidden, Audio Player only): a window with OK
  function failed(text) { dialog('Could not switch', text, '', [['cancel', 'OK', 1]], 'cancel'); }

  // ---- Settings › YouTube: ONE section for both players (the same as in the video player's Settings) ----
  // The audio page has Live channels, its own save folder / quality and the yt-dlp tool; this adds the part headings,
  // the Video player's downloads (folder + quality, /api/q/ytFolder | ytQuality) and the legal note.
  var VS = [['1080', 'Up to 1080p (Full HD)'], ['720', 'Up to 720p — for a slower internet'], ['480', 'Up to 480p — for a slow internet']];   // streams on the TV (tvSet ytQuality)
  var VQ = [['2160', '2160p (4K)'], ['1440', '1440p'], ['1080', '1080p (Full HD)'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['best', 'The best available']];
  function part(title, sub) {
    var d = document.createElement('div'); d.className = 'bkc-ytpart'; d.textContent = title;
    if (sub) { var s = document.createElement('span'); s.className = 'sub'; s.textContent = ' — ' + sub; d.appendChild(s); }
    return d;
  }
  function tell(msg, bad) { if (typeof window.toast === 'function') window.toast(msg, bad); else say(msg); }
  var ytVid = null;
  function addYtSection() {
    if (PAGE !== 'audio') return;
    var list = document.getElementById('ytChList'), folderP = document.getElementById('ytFolderPath'), tool = document.getElementById('ytToolInfo');
    if (!list || !folderP || !tool || document.getElementById('bkcYtVideo')) return;
    var sec = list.parentNode;
    var intro = sec.querySelector('.yt-ch-head') ? sec.querySelector('.yt-ch-head').previousElementSibling : null;
    if (intro && intro.classList.contains('set-note')) intro.insertAdjacentText('afterbegin', 'One section for both players. ');
    var head = sec.querySelector('.yt-ch-head');
    if (head) head.replaceWith(part('Live channels', 'one list for both players'));
    // the Video player's part, after the Add row
    var add = sec.querySelector('.yt-ch-add');
    var v = document.createElement('div'); v.id = 'bkcYtVideo';
    v.appendChild(part('Video player', 'on the TV and downloads (MP4)'));
    v.insertAdjacentHTML('beforeend', '<label class="set-row">Streaming quality on the TV <select id="bkcYtVStream">' + VS.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<div class="set-note">YouTube videos played straight from YouTube: the video player’s queue and the TV’s YouTube link (one setting for both). Less quality uses less internet.</div>' +
      '<div class="pl-folder"><i data-icon="folder"></i><div class="t"><div>Download folder on the Pi</div><div class="sub" id="bkcYtVFolder">…</div></div></div>' +
      '<div class="set-row inline"><button type="button" id="bkcYtVChoose" title="A folder on the Pi, a pendrive or a NAS">Choose folder…</button></div>' +
      '<label class="set-row">Download quality <select id="bkcYtVQuality">' + VQ.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<div class="set-note" id="bkcYtVOff" hidden>Used when the Pi is a video player.</div>');
    var ico = sec.querySelector('.pl-folder i[data-icon="folder"]'); if (ico && ico.innerHTML) v.querySelector('i[data-icon]').innerHTML = ico.innerHTML;
    (add || list).insertAdjacentElement('afterend', v);
    // the Audio player's own part: its heading before its save folder
    var aFolder = folderP.closest('.pl-folder'); if (aFolder) aFolder.parentNode.insertBefore(part('Audio player', 'saves (MP3)'), aFolder);
    // the yt-dlp tool: one for both
    var toolRow = tool.closest('.set-row');
    if (toolRow) {
      toolRow.parentNode.insertBefore(part('Both players'), toolRow);
      var legal = document.createElement('div'); legal.className = 'set-note bkc-legal';
      legal.textContent = 'Download only your own videos, or videos you have permission to download. Downloading may be against the rules of the video’s owner or of YouTube.';
      (document.getElementById('ytChecked') || toolRow).insertAdjacentElement('afterend', legal);   // (under the tool, its switch and its last check)
    }
    v.querySelector('#bkcYtVChoose').addEventListener('click', function () {
      if (typeof window.pickFolder !== 'function') return;
      window.pickFolder({ title: 'YouTube download folder (video player)', ok: 'Save downloads here', start: (ytVid && ytVid.folder) || '',
        note: 'The video player saves YouTube videos (MP4) in this folder — on the Pi, a pendrive or a NAS.' }).then(function (p) {
        if (!p) return;
        post('ytFolder', { path: p }).then(function (r) { if (r && r.ok === false) tell(r.error || 'Could not save the folder', true); else { tell('YouTube videos will be saved in ' + p); loadYtVideo(); } }, function () { tell('Not connected to the Pi', true); });
      });
    });
    v.querySelector('#bkcYtVStream').addEventListener('change', function (e) {
      post('tvSet', { ytQuality: +e.target.value }).then(function (r) { tell(r && r.ok ? (r.msg || 'Quality saved') : ((r && r.error) || 'Could not save'), !(r && r.ok)); }, function () {});
    });
    v.querySelector('#bkcYtVQuality').addEventListener('change', function (e) {
      post('ytQuality', { quality: e.target.value }).then(function (r) { tell(r && r.ok ? (r.msg || 'Quality saved') : ((r && r.error) || 'Could not save'), !(r && r.ok)); }, function () {});
    });
    var gear = document.getElementById('settingsBtn'); if (gear) gear.addEventListener('click', loadYtVideo);
    loadYtVideo();
  }
  function loadYtVideo() {
    post('ytTool').then(function (r) {
      if (!r || r.ok === false) return;
      ytVid = r;
      var f = document.getElementById('bkcYtVFolder'); if (f) f.textContent = r.folder || '';
      var s = document.getElementById('bkcYtVQuality'); if (s && r.quality) s.value = r.quality;
      var vs = document.getElementById('bkcYtVStream'); if (vs && r.stream) vs.value = String(r.stream);
      var off = document.getElementById('bkcYtVOff'); if (off) off.hidden = !(st && st.features && !st.features.video);      // (not known yet: not said)
    }, function () {});
  }

  function start() {
    de.classList.add('has-chrome');
    bar = document.createElement('nav'); bar.setAttribute('aria-label', 'BK (Pi) Player'); bar.className = 'bkc-bar bkc-' + theme();
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.getAttribute('data-home')) { location.href = appUrl('home'); return; }
      if (b.getAttribute('data-settings')) { location.href = appUrl('settings'); return; }
      var t = b.getAttribute('data-tile');
      if (t === 'audio') return;                                                      // (this page)
      pick(t);
    });
    document.body.appendChild(bar);
    addProfileSection(); addYtSection();
    render(); poll();
    setInterval(function () { if (!document.hidden) poll(); }, 5000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
