// ⓘ beside every option: a small ⓘ — the mouse over it, a click or a tap shows one or two sentences about the option.
// The words: help-words.js (one line per option). Which ⓘ gets which line: help-places.js. This file puts them in
// place, puts them back when the page draws a part again, and lists the ones that found no place on the page or no
// words (InfoHelp.missing): an option this page does not have simply has no ⓘ.
(function () {
  'use strict';
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5" stroke-width="2.2"/><circle cx="12" cy="7.6" r="1.4" fill="currentColor" stroke="none"/></svg>';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const zoom = () => (typeof currentZoom === 'function' && currentZoom()) || 1;      // (Settings › Display › Interface size)
  let open = null;                       // the box on screen: { box, btn, pinned, undo: [] }

  // one line each: "**Name** — what it does.", or a paragraph. (Text only: never read as HTML.)
  function fill(box, text) {
    for (const raw of String(text).split('\n')) {
      const line = raw.trim(); if (!line) continue;
      const el = document.createElement('div'), opt = /^\*\*(.+?)\*\*\s*(.*)$/.exec(line);
      el.className = 'info-line';
      if (opt) { const b = document.createElement('b'); b.textContent = opt[1]; el.append(b, ' ' + opt[2]); }
      else el.textContent = line;
      box.append(el);
    }
  }

  function close() {
    const p = open; if (!p) return;
    open = null;
    for (const f of p.undo) { try { f(); } catch {} }
    try { p.box.remove(); p.btn.classList.remove('on'); p.btn.setAttribute('aria-expanded', 'false'); } catch {}
  }

  // under the ⓘ, or above it when there is no room; never past the edge of the screen
  // (the box stands inside #app, which Interface size makes larger or smaller: a place on screen ÷ that size)
  function place(btn, box) {
    const z = zoom(), W = window.innerWidth, H = window.innerHeight, edge = 8, gap = 4, r = btn.getBoundingClientRect();
    box.style.maxWidth = Math.min(426, W - 2 * edge) / z + 'px';        // (400 px of words)
    box.style.maxHeight = (H - 2 * edge) / z + 'px';
    box.style.left = '0px'; box.style.top = '0px';
    const b = box.getBoundingClientRect();
    let top = r.bottom + gap;
    if (top + b.height > H - edge) top = Math.max(edge, r.top - gap - b.height);
    box.style.left = clamp(r.left, edge, Math.max(edge, W - b.width - edge)) / z + 'px';
    box.style.top = top / z + 'px';
  }

  function show(btn, text, pinned) {
    close();
    const box = document.createElement('div');
    box.className = 'info-pop'; box.setAttribute('role', 'tooltip');
    fill(box, text);
    (document.getElementById('app') || document.body).append(box);     // (inside #app: the theme's colours and the text size)
    const p = open = { box, btn, pinned, undo: [] };
    btn.classList.add('on'); btn.setAttribute('aria-expanded', 'true');
    const on = (type, fn) => { window.addEventListener(type, fn, true); p.undo.push(() => window.removeEventListener(type, fn, true)); };
    const inside = (t) => !!t && (box.contains(t) || btn.contains(t));
    on('pointerdown', (e) => {
      if (inside(e.target) || !open || !open.pinned) return;
      close();
      // a click on the dark surround of a window closes the help only, not the window under it
      if (e.target.classList && e.target.classList.contains('modal')) {
        const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, true), 800);
      }
    });
    on('keydown', (e) => {                                   // Esc closes the help first; a second Esc the window
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopImmediatePropagation(); close();
    });
    on('resize', () => place(btn, box));
    on('scroll', (e) => { if (!inside(e.target)) close(); });           // (the list under it moved: the ⓘ is somewhere else now)
    // the window was closed, or the page drew that part again: the help goes with it
    const watch = setInterval(() => { if (!btn.isConnected || !btn.getClientRects().length) close(); }, 150);
    p.undo.push(() => clearInterval(watch));
    place(btn, box);
  }

  // the small ⓘ. In the heading of a section (a button itself) it is not a button inside a button
  function small(at, words) {
    const inButton = !!at.closest('button');
    const b = document.createElement(inButton ? 'span' : 'button');
    if (inButton) { b.setAttribute('role', 'button'); b.tabIndex = 0; } else b.type = 'button';
    b.className = 'icon-btn info-i'; b.innerHTML = ICON;
    b.setAttribute('aria-label', 'What this does'); b.setAttribute('aria-expanded', 'false');
    b.title = '';                                            // (not the tooltip of the row it stands on)
    let soon = 0, gone = 0;
    const stop = () => { clearTimeout(soon); clearTimeout(gone); };
    const toggle = (e) => {
      e.preventDefault(); e.stopPropagation(); stop();       // (not a click on the row: a tick box stays as it is, a section does not fold)
      if (open && open.btn === b && open.pinned) close();
      else show(b, words(), true);
    };
    // the mouse over it: the words, for as long as it stays there (a finger has no “over”: a tap is a click)
    b.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch' || (open && open.btn === b)) return;
      stop();
      soon = setTimeout(() => {
        if (open && open.pinned) return;                     // (another box is kept open: leave it)
        show(b, words(), false);
        gone = setTimeout(() => { if (open && open.btn === b && !open.pinned) close(); }, 60000);
      }, 250);
    });
    b.addEventListener('pointerleave', () => { stop(); if (open && open.btn === b && !open.pinned) close(); });
    b.addEventListener('click', toggle);
    if (inButton) b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); });
    return b;
  }

  // ---- the words of an option: its line(s) in help-words.js ----
  function linesOf(key, names) {
    const [win, sec] = key.split('#'), h = (window.HELP_WORDS || {})[win]; if (!h) return [];
    let lines = String(h.text).split('\n').map(l => l.trim()).filter(Boolean);
    if (sec) { const a = lines.findIndex(l => l === '# ' + sec), b = lines.findIndex((l, k) => k > a && l.startsWith('# ')); lines = a < 0 ? [] : lines.slice(a + 1, b < 0 ? undefined : b); }
    return names.flatMap(n => (n ? lines.filter(l => l.replace(/\*\*/g, '').startsWith(n)).slice(0, 1) : lines));
  }
  // ---- where an ⓘ stands (help-places.js says how a place is written) ----
  function placeOf(where, heads) {
    const one = (sel) => { try { return document.querySelector(sel); } catch { return null; } };      // (a selector this browser does not know: no place)
    if (where.startsWith('sec:')) {
      const sec = [...document.querySelectorAll('#settingsModal .set-sec')].find(s => s.getAttribute('data-sec') === where.slice(4));
      return sec ? sec.querySelector('.set-sec-head > span') : null;
    }
    if (where.startsWith('=')) {
      const cut = where.indexOf('|'), sel = where.slice(1, cut), words = where.slice(cut + 1);
      if (!heads.has(sel)) { const box = one(sel); heads.set(sel, box ? [...box.querySelectorAll('h4, .tm-h, .show-group')] : []); }
      return heads.get(sel).find(e => e.textContent.trim() === words) || null;
    }
    if (where.startsWith('row:')) { const el = one(where.slice(4)); return el ? el.closest('label, .set-row, .tm-line') : null; }
    if (where.startsWith('dir:')) { const el = one(where.slice(4)), dir = el && el.closest('.pl-folder'); return dir ? dir.querySelector('.t > div') : null; }
    if (where.startsWith('h:')) {
      const el = one(where.slice(2)), box = el && el.closest('.dlg-body');
      for (let n = el; box && n && n !== box; n = n.parentElement) for (let p = n.previousElementSibling; p; p = p.previousElementSibling) if (p.matches('h4, .tm-h')) return p;
      return null;
    }
    return one(where);
  }
  // the places with their words, read once: [{ where, words, noWords }]
  let plan = null;
  function readPlan() {
    return (window.HELP_PLACES || []).map(([where, key, names]) => {
      const lines = linesOf(key, names), ok = lines.length > 0 && lines.length >= names.length;
      // (one option: its name is beside the ⓘ — only what it does)
      const words = !ok ? '' : lines.length === 1 ? lines[0].replace(/^\*\*.+?\*\*\s*—?\s*/, '').replace(/^./, c => c.toUpperCase()) : lines.join('\n');
      return { where, words, noWords: ok ? '' : `${where} · no words: ${key} › ${names.join(' | ')}` };
    });
  }
  // every ⓘ that is not in its place yet is put there → the ones that have no place on this page, or no words
  function addOptions() {
    if (!plan) plan = readPlan();
    const missing = [], heads = new Map();
    for (const p of plan) {
      const at = placeOf(p.where, heads);
      if (!at) missing.push(`${p.where} · no place`);
      if (p.noWords) missing.push(p.noWords);
      if (!at || p.noWords) continue;
      if ([...at.children].some(c => c.classList.contains('info-i'))) continue;      // (it has one already)
      at.append(small(at, () => p.words));
    }
    return missing;
  }

  const first = addOptions();
  if (first.length && window.console) console.warn('ⓘ help: no place on this page, or no words, for\n' + first.join('\n'));
  // the page draws some parts again (a heading's words, the Show / hide list): their ⓘ is put back at once.
  // Only when an ⓘ went with what the page took out, or the page put new parts in: a clock's digits are neither
  if (typeof MutationObserver === 'function') {
    const isEl = (n) => n.nodeType === 1, mine = (n) => n.classList.contains('info-i');
    const lost = (n) => isEl(n) && (mine(n) || !!n.querySelector('.info-i')), came = (n) => isEl(n) && !mine(n);
    const mo = new MutationObserver((changes) => {
      if (changes.some(c => [...c.removedNodes].some(lost) || [...c.addedNodes].some(came))) addOptions();
    });
    for (const m of document.querySelectorAll('.modal')) mo.observe(m, { childList: true, subtree: true });
  }
  window.InfoHelp = { close, place: addOptions, get missing() { return addOptions(); } };
})();
