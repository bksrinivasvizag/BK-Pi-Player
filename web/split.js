/* The Video player's three blocks, as in the audio player: drag the bar between the library and the queue (sideways),
   and the bar between Library Folders and the list (up / down); fold a block away (its ▾), hide the library (◂ or Ctrl+B).
   The sizes belong to this browser (S.split). On a narrow window the blocks stand one under the other. */
'use strict';
(function () {
  const page = $('#page'), left = $('#leftBox'), folders = $('#foldersPane');
  const SP = Object.assign({ left: 0, folders: 0, foldC: false, resC: false, hidden: false }, S.split || {});
  const keep = () => { S.split = { ...SP }; save(); };
  const stacked = () => matchMedia('(max-width: 860px)').matches;
  function apply() {
    page.classList.toggle('lib-hidden', !!SP.hidden);
    left.style.flexBasis = !stacked() && SP.left ? SP.left + 'px' : '';
    folders.style.flexBasis = SP.folders ? SP.folders + 'px' : '';
    page.classList.toggle('fold-folders', !!SP.foldC);
    page.classList.toggle('fold-results', !!SP.resC);
    $$('[data-collapse]', page).forEach(b => {
      const c = b.dataset.collapse === 'folders' ? SP.foldC : SP.resC;
      b.setAttribute('aria-expanded', String(!c));
      b.title = (c ? 'Show ' : 'Fold away ') + (b.dataset.collapse === 'folders' ? 'the library folders' : 'the list');
    });
    $('#splitArrow').title = 'Hide the library panel (Ctrl+B)';
  }
  // drag: pointer events (mouse, pen and touch)
  function drag(el, axis, onMove) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch {}
      el.classList.add('drag');
      document.body.classList.add('resizing', axis === 'x' ? 'resizing-col' : 'resizing-row');
      const move = (ev) => onMove(ev);
      const up = () => {
        el.classList.remove('drag'); document.body.classList.remove('resizing', 'resizing-col', 'resizing-row');
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        keep();
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }
  drag($('#mainSplitter'), 'x', (ev) => {
    if (stacked()) return;
    const r = page.getBoundingClientRect();
    SP.left = Math.round(clamp(ev.clientX - r.left - 8, 260, r.width - 380));
    apply();
  });
  drag($('#leftSplitter'), 'y', (ev) => {
    const r = left.getBoundingClientRect();
    SP.folders = Math.round(clamp(ev.clientY - r.top, 90, r.height - 130));
    SP.foldC = false; SP.resC = false;
    apply();
  });
  // double-click a bar: back to the starting size
  $('#mainSplitter').addEventListener('dblclick', (e) => { if (e.target.closest('button')) return; SP.left = 0; apply(); keep(); });
  $('#leftSplitter').addEventListener('dblclick', () => { SP.folders = 0; apply(); keep(); });
  page.addEventListener('click', (e) => {
    const b = e.target.closest('[data-collapse]'); if (!b) return;
    if (b.dataset.collapse === 'folders') { SP.foldC = !SP.foldC; if (SP.foldC) SP.resC = false; }
    else { SP.resC = !SP.resC; if (SP.resC) SP.foldC = false; }
    apply(); keep();
  });
  const toggleLib = (on) => { SP.hidden = on === undefined ? !SP.hidden : on; apply(); keep(); };
  $('#splitArrow').onclick = () => toggleLib(true);
  $('#libTab').onclick = () => toggleLib(false);
  document.addEventListener('keydown', (e) => {
    if (ROUTE !== 'player' || !(isMac ? e.metaKey : e.ctrlKey) || e.altKey || (e.key !== 'b' && e.key !== 'B')) return;
    if (e.target.closest('input, textarea, select, [contenteditable]') || topModal()) return;
    e.preventDefault(); toggleLib();
  });
  matchMedia('(max-width: 860px)').addEventListener('change', apply);
  apply();
})();
