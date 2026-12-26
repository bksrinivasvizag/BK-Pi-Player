/* Settings › Display (interface size, text size) and Settings › Show / hide — kept in this browser, like the theme.
   The same as the audio player's page, with the video player's parts. */
'use strict';
const ZOOMS = [0.75, 0.8, 0.85, 0.9, 1, 1.1, 1.25, 1.5];
const TEXT_SIZES = [0.9, 1, 1.15, 1.3, 1.5];
const currentZoom = () => (S.uiZoom === 'auto' ? 1 : clamp(+S.uiZoom || 1, 0.5, 2));
function applyZoom(notify) {
  const z = currentZoom();
  $('#app').style.setProperty('--zoom', z);
  $('#uiZoom').value = String(S.uiZoom);
  if (notify) toast(`Interface size: ${Math.round(z * 100)}%${S.uiZoom === 'auto' ? ' (auto)' : ''}`);
  window.dispatchEvent(new Event('resize'));          // (the splitters and lists measure again)
}
function stepZoom(dir) {
  const z = currentZoom();
  const nz = dir > 0 ? ZOOMS.find(v => v > z + 0.001) : [...ZOOMS].reverse().find(v => v < z - 0.001);
  if (nz) { S.uiZoom = String(nz); applyZoom(true); save(); }
}
$('#uiZoom').addEventListener('change', (e) => { S.uiZoom = e.target.value; applyZoom(true); save(); });
function setTextSize(v, notify) {
  S.textSize = TEXT_SIZES.includes(+v) ? +v : 1;
  $('#app').style.setProperty('--fs', S.textSize);
  $('#textSize').value = String(S.textSize);
  window.dispatchEvent(new Event('resize'));
  if (notify) { toast(`Text size: ${$('#textSize').selectedOptions[0]?.textContent || S.textSize}`); save(); }
}
function stepText(dir) {
  const i = TEXT_SIZES.indexOf(S.textSize);
  const j = clamp((i < 0 ? 1 : i) + dir, 0, TEXT_SIZES.length - 1);
  if (TEXT_SIZES[j] !== S.textSize) setTextSize(TEXT_SIZES[j], true);
}
$('#textSize').addEventListener('change', (e) => setTextSize(e.target.value, true));
$('#textSmaller').onclick = () => stepText(-1);
$('#textBigger').onclick = () => stepText(1);

// every part of the window that can be hidden: [key, label]; app.css hides "#app.hide-<key> …"
const SHOW_ITEMS = [
  ['Library list', [['favs', 'Favourites'], ['recent', 'Recently played'], ['most', 'Most played'], ['yt', 'YouTube videos'], ['live', 'YouTube live'],
                    ['addAll', '“Add all” button'], ['rescan', 'Rescan button'], ['upload', 'Upload button']]],
  ['Queue', [['ytBtn', 'YouTube button'], ['schedBtn', 'Scheduler button'], ['queueTools', 'Save / playlists / clear buttons'], ['queueMore', 'Queue tools (⋯) button']]],
  ['Player', [['favBtn', 'Favourite (♡) button'], ['times', 'Time counters'], ['shuffle', 'Shuffle'], ['loopAll', 'Loop all'], ['loopOne', 'Loop one'], ['stop', 'Stop'],
              ['stopAfter', 'Stop after each'], ['clearAtEnd', 'Clear at end'], ['removePlayed', 'Remove played'], ['black', 'Black screen'], ['volume', 'Volume'],
              ['speed', 'Speed'], ['picSecs', 'Seconds for each picture'], ['sleep', 'Sleep timer']]],
  ['Panel divider', [['splitArrow', 'Arrow between the library and the queue']]],
  ['Top bar', [['clock', 'Clock'], ['tvDot', 'TV light'], ['themePick', 'Theme picker']]],
];
const isShown = (k) => !S.show || S.show[k] !== false;
function buildShowChecks() {
  $('#showChecks').innerHTML = SHOW_ITEMS.map(([group, items]) =>
    `<div class="show-group">${esc(group)}</div>` +
    items.map(([k, label]) => `<label><input type="checkbox" data-show="${k}" ${isShown(k) ? 'checked' : ''}> ${esc(label)}</label>`).join('')).join('');
}
function applyShow() {
  const app = $('#app');
  for (const [, items] of SHOW_ITEMS) for (const [k] of items) app.classList.toggle('hide-' + k, !isShown(k));
  $('#showChecks').querySelectorAll('input[data-show]').forEach(cb => { cb.checked = isShown(cb.dataset.show); });
  window.dispatchEvent(new Event('resize'));
}
$('#showChecks').addEventListener('change', (e) => {
  const k = e.target.dataset.show; if (!k) return;
  S.show = S.show || {};
  if (e.target.checked) delete S.show[k]; else S.show[k] = false;
  applyShow(); save();
});
$('#showAllBtn').onclick = () => { S.show = {}; applyShow(); save(); toast('Everything is shown again'); };
// right-click a control → "Hide"
const HIDE_TARGETS = [['.theme-pick', 'themePick'], ['#tvDot', 'tvDot'], ['#addAllBtn', 'addAll'], ['#rescanBtn', 'rescan'], ['#uploadBtn', 'upload'],
  ['#ytBtn', 'ytBtn'], ['#schedBtn', 'schedBtn'], ['.queue-pane .q-tools', 'queueTools'], ['#queueMoreBtn', 'queueMore'],
  ['#favBtn', 'favBtn'], ['.time', 'times'], ['#shuffleBtn', 'shuffle'], ['#loopAllBtn', 'loopAll'], ['#loopOneBtn', 'loopOne'], ['#stopBtn', 'stop'],
  ['#stopAfterBtn', 'stopAfter'], ['#clearAtEndBtn', 'clearAtEnd'], ['#removePlayedBtn', 'removePlayed'], ['#blackBtn', 'black'], ['.vol-g', 'volume'],
  ['#speedMini', 'speed'], ['.mode-secs', 'picSecs'], ['#sleepMini', 'sleep'], ['#splitArrow', 'splitArrow']];
const showLabel = (k) => SHOW_ITEMS.flatMap(g => g[1]).find(([kk]) => kk === k)?.[1] || k;
function hidePart(k) {
  S.show = S.show || {}; S.show[k] = false; applyShow(); save();
  toast(`“${showLabel(k)}” hidden — bring it back in Settings › Show / hide`);
}
// ================= THE PI'S CLOCK IN THE TOP BAR (as on the audio page) =================
// The Pi's own time, in its time zone, with seconds: asked from the Pi, then counted on here (asked again every 5 minutes,
// when the page shows again, and after ⟳). Click or right-click: 24-hour / 12-hour (one setting with the audio player), check
// again with internet time, hide (Settings › Show / hide › Top bar brings it back).
let tbClockOff = null, tbClockTz = '', tbClockAsked = 0, tbClockFmt = null, tbClockFmtTz = '';
async function loadPiClock() {
  tbClockAsked = Date.now();
  const t0 = Date.now(), r = await q('clock', {}, true), t1 = Date.now();
  if (!r || r.ok === false || !(+r.now > 0)) return null;
  tbClockOff = +r.now - Math.round((t0 + t1) / 2); tbClockTz = r.tz || '';
  paintPiClock();
  return r;
}
function piClockParts() {           // → { h, mi, s } in the Pi's time zone, or null (not known yet)
  if (tbClockOff === null) return null;
  const d = new Date(Date.now() + tbClockOff), tz = tzOk(tbClockTz);
  if (!tz) return { h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
  if (!tbClockFmt || tbClockFmtTz !== tz) { tbClockFmtTz = tz; tbClockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }); }
  const p = Object.fromEntries(tbClockFmt.formatToParts(d).map(x => [x.type, x.value]));
  return { h: (+p.hour || 0) % 24, mi: +p.minute || 0, s: +p.second || 0 };
}
function piClockText() {
  const c = piClockParts(); if (!c) return '--:--:--';
  const m = String(c.mi).padStart(2, '0'), x = ':' + String(c.s).padStart(2, '0');
  return ST.clock12 ? `${c.h % 12 || 12}:${m}${x} ${c.h < 12 ? 'AM' : 'PM'}` : `${String(c.h).padStart(2, '0')}:${m}${x}`;
}
function paintPiClock() { const el = $('#tbClock'); if (el && !document.hidden) el.textContent = piClockText(); }
(function tickPiClock() {
  paintPiClock();
  setTimeout(tickPiClock, 1000 - (((Date.now() + (tbClockOff || 0)) % 1000) + 1000) % 1000 + 5);
})();
// (core.js, with each live state: the page is connected — the Pi's time is asked the first time; 12 / 24-hour may have changed)
function piClockState() {
  if (tbClockOff === null && Date.now() - tbClockAsked > 10000) loadPiClock();
  paintPiClock();
}
setInterval(() => { if (!document.hidden && connected) loadPiClock(); }, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && connected) loadPiClock(); });
async function setPiClock12(on) {
  const was = !!ST.clock12;
  ST.clock12 = !!on; paintPiClock();
  const r = await q('clock12', { on: !!on });
  if (r && r.ok === false) { ST.clock12 = was; paintPiClock(); }          // (the Pi did not take it: back as it was)
}
// the clock's menu: a right-click, and a click or a tap on the time (a phone or a tablet has no right-click)
function piClockMenu(e) {
  e.preventDefault();
  const h = (piClockParts() || { h: new Date().getHours() }).h;
  showMenu($('#tbClock'), [
    { label: `24-hour  (${String(h).padStart(2, '0')}:00)`, icon: ST.clock12 ? 'dot' : 'check', action: () => setPiClock12(false) },
    { label: `12-hour, AM / PM  (${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'})`, icon: ST.clock12 ? 'check' : 'dot', action: () => setPiClock12(true) },
    '-',
    { label: 'Check again (internet time)', icon: 'refresh', action: () => $('#clockSync').click() },
    { label: 'Hide the clock', icon: 'x', action: () => hidePart('clock') },
  ], 'Clock');
}
$('#tbClockBox').addEventListener('contextmenu', piClockMenu);
$('#tbClock').addEventListener('click', piClockMenu);
// ⟳: the Pi checks its clock with internet time, and this page reads it again
$('#clockSync').onclick = async () => {
  const b = $('#clockSync'); if (b.classList.contains('busy')) return;
  b.classList.add('busy');
  const r = await q('timeSync', {}, { quiet: true });
  const c = await loadPiClock();
  b.classList.remove('busy');
  if (r.ok === false) toast(r.error || 'Could not check the clock', true);
  else if (c && c.available && !c.synced) toast('The Pi’s clock is not synchronized — is the internet connected? Settings › This Pi can set it from this device.');
  else toast(r.msg || 'The Pi’s clock is checked with internet time');
};

document.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;            // videos / folders have their own menus
  const hit = HIDE_TARGETS.find(([sel]) => e.target.closest?.(sel));
  if (!hit || e.target.closest('.modal')) return;
  e.preventDefault();
  showMenu(e.target.closest(hit[0]), [
    { label: `Hide “${showLabel(hit[1])}”`, icon: 'x', action: () => hidePart(hit[1]) },
    { label: 'Show / hide settings…', icon: 'gear', action: () => openSettings('Show / hide') },
  ]);
});
// keyboard: Ctrl + plus / minus / 0 — the interface size (as in a browser, but only this page)
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); stepZoom(1); }
  else if (e.key === '-') { e.preventDefault(); stepZoom(-1); }
  else if (e.key === '0') { e.preventDefault(); S.uiZoom = 'auto'; applyZoom(true); save(); }
});
buildShowChecks();
applyZoom(false); setTextSize(S.textSize, false); applyShow();
