/* BK (Pi) Player: Settings, the sections in the order you arranged — shared by the video player's page and the audio player's page
   (the server hands this one file to both: /set-order.js).
   Every section heading has a handle (⋮⋮): drag it to put the section where you want it (Alt+↑ / Alt+↓ on a focused heading does the same).
   One list for both pages, kept on the Pi (settingsOrder / settingsOrderSet): every device shows it. The sections a page does not
   have keep their place in the list, so the other page's arrangement is not lost. "Reset order" goes back to each page's own order.

   By default a screen shows only the sections that belong to it (the page says which: `scope`); "Show all settings", in the note that
   goes last in the window, brings back the rest — for this time Settings is open.

   The page calls  SetOrder.init({ modal, ask, bar?, scope?, onChange? })  once its sections exist,  SetOrder.reveal(section?)  and
   SetOrder.load()  when Settings opens and  SetOrder.apply()  whenever the sections it hides change.
   SetOrder.find(true / false): a setting is being looked for (the audio page's "Find a setting…") — every section may show meanwhile,
   in the order it has now; false puts back what the screen shows.
     modal     selector of the Settings window (its .dlg-body holds the .set-sec sections)
     ask       function (name, args) → the answer of /api/q/<name> (quiet: no error toast)
     bar       selector of an existing bar element for the notes, which goes last in the window (without it the bar is made here)
     scope     function → { label, names } — what the screen needs now, in the order wanted while nothing was arranged — or null (everything)
     onChange  function called after "Show all settings" / "Only the … settings" was pressed (the default: apply()) */
(function () {
  'use strict';
  if (window.SetOrder) return;
  var o = null, custom = [], pageOrder = [], dragging = false, dragEnd = 0, bar = null, body = null, showAll = false, finding = false;

  var GRIP = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
  var CSS =
    '.set-ctx{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;margin:8px 0 0;padding:9px 12px;border:1px solid var(--border);border-radius:8px;background:var(--chip);color:var(--muted);font-size:calc(13px * var(--fs,1))}' +
    '.set-ctx[hidden]{display:none}.set-ctx b{color:inherit}' +
    '.set-ctx-btns{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px 14px;margin-left:auto}' +
    '.set-ctx .link-btn{color:var(--accent);font-weight:600;border:0;cursor:pointer}' +
    '#settingsModal .set-sec.ctx-off{display:none!important}' +
    '#settingsModal .set-sec{position:relative}' +
    '#settingsModal .set-grip{display:inline-flex;align-items:center;justify-content:center;flex:none;width:36px;height:36px;margin-left:auto;border-radius:8px;color:var(--muted);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}' +
    '#settingsModal .set-sec-head .chev{margin-left:0}' +
    '#settingsModal .set-grip:hover{background:var(--chip);color:var(--accent)}' +
    '#settingsModal .set-sec.dragging{background:var(--sel);box-shadow:0 6px 18px rgba(0,0,0,.4);z-index:3}' +
    '#settingsModal .set-sec.dragging .set-grip{cursor:grabbing;color:var(--accent)}';

  var secs = function () { return [].slice.call(body.querySelectorAll(':scope > .set-sec')); };
  // a section the page hides at the moment (the profile switches it off, the Slideshow screen does not need it …): whatever hides it
  var shown = function (s) { return getComputedStyle(s).display !== 'none'; };
  // what this screen needs (null: everything), and whether only that is shown now
  var scope = function () { var s = o && o.scope ? o.scope() : null; return s && s.names ? s : null; };
  var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  // the sections of this page, in the order the page itself lists them: found in the window before anything was moved (one that turns up later goes after the one above it)
  function discover() {
    var list = secs().map(function (s) { return s.dataset.sec; });
    list.forEach(function (n, i) {
      if (pageOrder.indexOf(n) >= 0) return;
      pageOrder.splice(i ? pageOrder.indexOf(list[i - 1]) + 1 : 0, 0, n);
    });
  }
  // the kept order, then this page's sections it does not name (new ones follow in the page's order)
  function full() {
    var l = custom.slice();
    pageOrder.forEach(function (n) { if (l.indexOf(n) < 0) l.push(n); });
    return l;
  }
  // the sections now shown, in the order they were just put in: they take the places the shown ones had in the whole list; the hidden ones
  // (and the other page's) stay where they were
  function merge(names) {
    var all = full(), slots = [];
    all.forEach(function (n, i) { if (names.indexOf(n) >= 0) slots.push(i); });
    slots.forEach(function (pos, k) { all[pos] = names[k]; });
    return all;
  }
  function keep() {
    discover();
    custom = merge(secs().filter(shown).map(function (s) { return s.dataset.sec; }));
    send('settingsOrderSet', { order: custom });
  }
  function send(name, args) { try { Promise.resolve(o.ask(name, args)).catch(function () {}); } catch (e) {} }

  function handles() {
    secs().forEach(function (s) {
      var h = s.querySelector('.set-sec-head');
      if (!h || h.querySelector('.set-grip')) return;
      var g = document.createElement('span'), n = s.dataset.sec;
      g.className = 'set-grip'; g.setAttribute('role', 'img'); g.setAttribute('aria-label', 'Drag ' + n + ' to move it');
      g.title = 'Drag to move this section — the order is kept on the Pi (Alt+↑ / Alt+↓ on the heading moves it too)';
      g.innerHTML = GRIP;
      h.insertBefore(g, h.querySelector('.chev'));
    });
  }
  function renderBar() {
    if (!bar) return;
    if (body.lastElementChild !== bar) body.appendChild(bar);       // (the note goes last, below the sections — also after a section was put after it)
    var sc = scope(), arranged = custom.length > 0, x = null;
    if (sc) x = showAll
      ? { text: 'Showing <b>all</b> settings.', buttons: '<button type="button" class="link-btn" data-setall="0">Only the ' + esc(sc.label) + ' settings</button>' }
      : { text: 'Showing the settings the <b>' + esc(sc.label) + '</b> needs.', buttons: '<button type="button" class="link-btn" data-setall="1">Show all settings</button>' };
    bar.hidden = !(x || arranged);
    if (bar.hidden) { bar.innerHTML = ''; return; }
    bar.innerHTML = '<span>' + (x && x.text ? x.text : 'Sections arranged by you.') + ' Drag a section by its handle to arrange them — the order is kept on the Pi.</span>' +
      '<span class="set-ctx-btns">' + (arranged ? '<button type="button" class="link-btn" data-setorder="reset" title="Back to the page’s own order">Reset order</button>' : '') + ((x && x.buttons) || '') + '</span>';
  }
  function apply() {
    if (!o) return;
    discover(); handles();
    var sc = scope(), flt = !!sc && !showAll && !finding;     // (while a setting is looked for: none is hidden here)
    secs().forEach(function (s) {          // (the sections this screen does not need are hidden — they keep their place in the order)
      var off = flt && sc.names.indexOf(s.dataset.sec) < 0;
      s.classList.toggle('ctx-off', off);
      if (off && s.classList.contains('open')) { s.classList.remove('open'); var h = s.querySelector('.set-sec-head'); if (h) h.setAttribute('aria-expanded', 'false'); }
    });
    if (!dragging) {                       // (not while a section is being dragged: the pointer is moving it)
      var want = custom.length ? full().filter(function (n) { return pageOrder.indexOf(n) >= 0; }) : (sc && !showAll ? sc.names : pageOrder);
      var map = {}; secs().forEach(function (s) { map[s.dataset.sec] = s; });
      var list = want.concat(pageOrder.filter(function (n) { return want.indexOf(n) < 0; })).map(function (n) { return map[n]; }).filter(Boolean);
      var cur = secs();
      if (list.some(function (s, i) { return cur[i] !== s; })) list.forEach(function (s) { body.appendChild(s); });
    }
    renderBar();
  }
  function load() {
    if (!o) return Promise.resolve();
    return Promise.resolve(o.ask('settingsOrder', {})).then(function (r) {
      if (r && r.ok && Array.isArray(r.order)) { custom = r.order.filter(function (n) { return typeof n === 'string'; }); if (!dragging) apply(); }
    }, function () {});
  }
  function reset() { custom = []; send('settingsOrderSet', { order: [] }); apply(); }
  function find(on) { on = !!on; if (on === finding) return; finding = on; apply(); }
  // Settings was opened (for this section, when one was asked for): only what the screen needs — a section asked for by name is always there
  function reveal(section) {
    var sc = scope();
    showAll = !!section && !!sc && sc.names.indexOf(section) < 0;
  }
  // move a section one place among those shown
  function move(sec, dir) {
    var vis = secs().filter(shown), i = vis.indexOf(sec), to = vis[i + dir];
    if (i < 0 || !to) return false;
    if (dir < 0) to.before(sec); else to.after(sec);
    keep(); apply();
    return true;
  }

  function init(opt) {
    if (o) return;
    o = opt;
    var modal = document.querySelector(o.modal); body = modal && modal.querySelector('.dlg-body');
    if (!body) { o = null; return; }
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    bar = o.bar ? document.querySelector(o.bar) : null;
    if (!bar) { bar = document.createElement('div'); bar.className = 'set-ctx'; bar.hidden = true; body.appendChild(bar); }
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-setorder="reset"]'), a = e.target.closest('[data-setall]');
      if (b) reset();
      else if (a) { showAll = a.dataset.setall === '1'; if (o.onChange) o.onChange(); else apply(); }
    });
    // the handle drags; it does not fold the section — nor does the click that ends a drag
    body.addEventListener('click', function (e) {
      if (e.target.closest('.set-sec-head') && (e.target.closest('.set-grip') || Date.now() - dragEnd < 400)) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    // Alt+↑ / Alt+↓ on a heading: the section moves one place
    body.addEventListener('keydown', function (e) {
      var h = e.target.closest && e.target.closest('.set-sec-head');
      if (!h || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      if (move(h.parentElement, e.key === 'ArrowUp' ? -1 : 1)) { h.focus(); h.parentElement.scrollIntoView({ block: 'nearest' }); }
    });
    // the handle drags a section (mouse, finger or pen); the others make room as it passes them
    body.addEventListener('pointerdown', function (e) {
      var g = e.target.closest('.set-grip'); if (!g || e.button > 0) return;
      e.preventDefault();
      var sec = g.closest('.set-sec'), id = e.pointerId;
      sec.classList.add('dragging'); dragging = true;
      // (the listeners are on the document, not on the handle: moving the section in the page must not end the drag)
      function onMove(ev) {
        if (ev.pointerId !== id) return;
        var r = body.getBoundingClientRect();                                           // near the window's edge: scroll it
        if (ev.clientY < r.top + 40) body.scrollTop -= 14; else if (ev.clientY > r.bottom - 40) body.scrollTop += 14;
        var others = secs().filter(function (s) { return s !== sec && shown(s); });
        var before = others.filter(function (s) { var b2 = s.getBoundingClientRect(); return ev.clientY < b2.top + b2.height / 2; })[0];
        if (before) { if (sec.nextElementSibling !== before) before.before(sec); }
        else if (others.length && others[others.length - 1].nextElementSibling !== sec) others[others.length - 1].after(sec);
      }
      function onEnd(ev) {
        if (ev && ev.pointerId !== id) return;
        document.removeEventListener('pointermove', onMove, true); document.removeEventListener('pointerup', onEnd, true); document.removeEventListener('pointercancel', onEnd, true);
        sec.classList.remove('dragging'); dragging = false; dragEnd = Date.now();
        keep(); apply();
      }
      document.addEventListener('pointermove', onMove, true); document.addEventListener('pointerup', onEnd, true); document.addEventListener('pointercancel', onEnd, true);
    });
    apply();
  }

  window.SetOrder = { init: init, load: load, apply: apply, reset: reset, reveal: reveal, find: find, all: function () { return showAll; }, arranged: function () { return custom.length > 0; }, dragging: function () { return dragging; } };
})();
