// ================= LEVEL METERS and the WAVEFORM on the time bar =================
// Both are parts of the page that can be shown or hidden (Settings › Show / hide › Player), and both are hidden until
// they are switched on in this browser. Hidden, they cost nothing: the Pi is asked nothing, reads no file and measures
// no sound. The Pi does the work (server/audio/waves.js, levels.js); this page only draws.
'use strict';

// ---- level meters: how loud the music is, left and right ----
// The Pi's sound engine measures the sound before the volume (a low volume does not make the meters small). This page
// asks five times a second while the music plays; paused, muted, or the page not on screen, they rest — then it only
// tells the Pi now and then that it still shows them.
var lvl = { timer: null, slow: null, busy: false, now: [0, 0], hold: [0, 0], holdAt: [0, 0], els: null, note: '' };
const LVL_MS = 200, LVL_REST_MS = 5000, LVL_LOW = -48;             // five times a second; the left end is −48 dB
const LVL_TITLE = 'How loud the music is — left and right (before the volume)';
const lvlShown = () => isShown('lvl') && !document.hidden && connected;
const lvlAwake = () => lvlShown() && !!ST.playing && !ST.muted && !ST.phone;
function lvlSync() {
  const run = lvlAwake(), rest = !run && lvlShown();
  if (run && !lvl.timer) { lvl.timer = setInterval(lvlTick, LVL_MS); lvlTick(); }
  else if (!run && lvl.timer) { clearInterval(lvl.timer); lvl.timer = null; lvl.now = [0, 0]; lvl.hold = [0, 0]; lvlDraw(); }
  if (rest && !lvl.slow) { lvl.slow = setInterval(lvlKeep, LVL_REST_MS); lvlKeep(); }
  else if (!rest && lvl.slow) { clearInterval(lvl.slow); lvl.slow = null; }
  if (!lvlShown()) lvlNote(null);
}
async function lvlTick() {
  if (!lvlAwake()) { lvlSync(); return; }              // (the connection to the Pi went away: they rest until it is back)
  if (lvl.busy) return;                                // (the Pi has not answered the last one yet: none is piled up)
  lvl.busy = true;
  let r = null; try { r = await q('levels', {}, true); } catch {} finally { lvl.busy = false; }
  if (!lvl.timer) return;                              // (paused meanwhile: they rest)
  lvlNote(r);
  const t = performance.now();
  for (let c = 0; c < 2; c++) {
    const db = r && r.on ? (c ? r.r : r.l) : null;
    const w = typeof db === 'number' ? clamp((db - LVL_LOW) / -LVL_LOW, 0, 1) : 0;
    lvl.now[c] = Math.max(w, lvl.now[c] - 0.18);        // (up at once, down slowly)
    if (w >= lvl.hold[c]) { lvl.hold[c] = w; lvl.holdAt[c] = t; } else if (t - lvl.holdAt[c] > 1200) lvl.hold[c] = Math.max(w, lvl.hold[c] - 0.09);      // (the loudest moment stays a little)
  }
  lvlDraw();
}
// paused or muted: nothing is measured — the Pi only hears that this page shows the meters (it keeps them ready)
async function lvlKeep() { if (!lvlShown() || lvlAwake()) { lvlSync(); return; } let r = null; try { r = await q('levels', { rest: true }, true); } catch {} if (lvl.slow) lvlNote(r); }
// what the Pi says about them, as the bars' tooltip (they are grey while they can't move)
function lvlNote(r) {
  const note = !r || r.ok === false ? '' : r.error ? r.error
    : r.wait ? 'They begin with the next song, or when the music is paused once — nothing in the sound is changed while a song plays' : '';
  if (note === lvl.note) return;
  lvl.note = note;
  const box = $('#lvl'); box.title = note ? `${LVL_TITLE}\n${note}` : LVL_TITLE; box.classList.toggle('lvl-wait', !!note);
}
function lvlDraw() {
  if (!lvl.els) lvl.els = [...$('#lvl').querySelectorAll('.lvl-b')].map(b => [b.children[0], b.children[1]]);
  lvl.els.forEach(([bar, hold], c) => {
    bar.style.transform = `translateX(${(lvl.now[c] * 100).toFixed(1)}%)`;      // (a cover moves over the colours: nothing is painted again)
    hold.style.transform = `translateX(${(lvl.hold[c] * 100).toFixed(1)}%)`; hold.style.opacity = lvl.hold[c] > 0.01 ? 1 : 0;
  });
}

// ---- the waveform: the shape of the song, on the time bar ----
// The Pi reads the song once, behind the music, and keeps 600 numbers. A song whose shape is not there (yet) shows the
// plain bar; a video always does.
var wave = { want: '', data: null, obs: null };
// only for a song's own file: not YouTube, not a live stream, not a video (the Pi looks at the same, and at the song's length)
const wavePath = () => (isShown('wave') && ST.path && !ST.live && !/^[a-z][a-z0-9+.-]+:\/\//i.test(ST.path) && !isVideo(nowTrack()) ? ST.path : '');
// the Pi's answer (600 numbers as base64) → the numbers, or null
function waveBytes(s) {
  try { const t = atob(String(s || '')), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a.length ? a : null; } catch { return null; }
}
async function waveSync() {
  const p = wavePath();
  if (p === wave.want) return;
  if (p && document.hidden) return;                    // (nobody sees it: when the page is shown again)
  wave.want = p; wave.data = null; waveDraw();
  if (!p) return;
  await new Promise(r => setTimeout(r, 400));          // (the song itself starts first; quick Nexts ask nothing)
  if (wave.want !== p) return;
  const r = await q('wave', { path: p }, true);
  if (wave.want !== p) return;
  if (!r || r.ok === false) { wave.want = ''; return; }          // (no answer from the Pi: asked again with its next state)
  wave.data = waveBytes(r.wave); waveDraw();
}
// the page writes how far the song is (--p) on the bar itself: while a shape is drawn, its coloured half follows that
function waveFollow(on) {
  const bar = $('#seek'), box = $('#seekWrap');
  if (on && !wave.obs) {
    const copy = () => box.style.setProperty('--p', bar.style.getPropertyValue('--p') || '0%');
    wave.obs = new MutationObserver(copy); wave.obs.observe(bar, { attributes: true, attributeFilter: ['style'] }); copy();
  } else if (!on && wave.obs) { wave.obs.disconnect(); wave.obs = null; }
}
function waveDraw() {
  const box = $('#seekWrap'), has = !!wave.data;
  box.classList.toggle('wave', has); waveFollow(has);
  if (!has) { for (const id of ['#waveBase', '#waveDone']) { const c = $(id); c.width = 0; c.height = 0; } return; }
  const r = box.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
  if (W < 20 || H < 6) return;
  const css = getComputedStyle($('#app')), step = Math.max(2, Math.round(3 * dpr)), w = Math.max(1, step - Math.round(dpr)), n = Math.floor(W / step), d = wave.data;
  for (const [id, color] of [['#waveBase', css.getPropertyValue('--muted')], ['#waveDone', css.getPropertyValue('--accent')]]) {
    const c = $(id), g = c.getContext('2d'); c.width = W; c.height = H; g.fillStyle = color.trim() || '#888';
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * d.length / n), b = Math.max(a + 1, Math.floor((i + 1) * d.length / n));
      let m = 0; for (let k = a; k < b; k++) if (d[k] > m) m = d[k];
      const h = Math.max(Math.round(dpr), Math.round(m / 255 * H)); g.fillRect(i * step, Math.round((H - h) / 2), w, h);
    }
  }
}
if (window.ResizeObserver) new ResizeObserver(debounce(() => { if (wave.data) waveDraw(); }, 120)).observe($('#seekWrap'));

// (called with every state of the Pi: another song, playing or paused, muted, a page shown again)
function metersState() { lvlSync(); waveSync(); }
// (shown or hidden in Settings, another theme: the shape is drawn in the theme's colours)
function metersSync() {
  $('#lvl').classList.toggle('lvl-on', isShown('lvl'));
  $('#seekWrap').classList.toggle('wave-on', isShown('wave'));       // (switched on: the bar's box keeps the shape's height)
  metersState(); if (wave.data) requestAnimationFrame(waveDraw);
}
// (the page put in the background or shown again, the connection to the Pi lost: the meters rest at once)
document.addEventListener('visibilitychange', () => lvlSync());
metersSync();
