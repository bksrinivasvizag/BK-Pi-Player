// ⓘ beside every option of the Pi's audio page (the desktop player's report of 26 December 2026, part 1.16):
// audio/web/help-words.js — the words, one line per option · audio/web/help-places.js — which ⓘ gets which line ·
// audio/web/info.js — puts them in place, and lists the ones that found no place on the page or no words.
// There is no browser here: the page's own index.html is read into a small page of elements (the parts the page's
// scripts make when they load are made by those scripts' own code), and info.js runs on it as it is.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { makeApp } = require('./audio-helpers');

const root = path.join(__dirname, '..');
// line endings made \n: a copy taken with Windows line endings must pass too
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const html = read('audio/web/index.html'), js = read('audio/web/app.js'), rackJs = read('audio/web/recorders.js');
const wordsJs = read('audio/web/help-words.js'), placesJs = read('audio/web/help-places.js'), infoJs = read('audio/web/info.js'), infoCss = read('audio/web/info.css');
const grab = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${from} … ${to} not found`); return src.slice(a, b); };

// ================= a small page (elements, the selectors the scripts use, events fired by hand) =================
const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'col', 'source']);
const decode = (s) => s.replace(/&(amp|lt|gt|quot|nbsp|#(\d+)|#x([0-9a-f]+));/gi, (m, n, d, x) => (d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' }[n.toLowerCase()]));
// a selector → its alternatives, each a list of steps { how: ' ' | '>', tag, id, cls[], attrs[[name, value | null]] }
const selCache = new Map();
function parseSel(sel) {
  if (selCache.has(sel)) return selCache.get(sel);
  const alts = sel.split(',').map(one => {
    const steps = [];
    let how = ' ';
    for (const part of one.trim().split(/(\s*>\s*|\s+)/)) {
      if (!part) continue;
      if (/^\s*>\s*$/.test(part)) { how = '>'; continue; }
      if (/^\s+$/.test(part)) continue;
      const st = { how, tag: '', id: '', cls: [], attrs: [] };
      let rest = part.replace(/^[a-zA-Z][\w-]*|^\*/, (t) => { st.tag = t === '*' ? '' : t.toUpperCase(); return ''; });
      while (rest) {
        const m = /^#([\w-]+)|^\.([\w-]+)|^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest);
        if (!m) throw new SyntaxError(`a selector this small page does not know: ${sel}`);
        if (m[1]) st.id = m[1]; else if (m[2]) st.cls.push(m[2]); else st.attrs.push([m[3], m[4] === undefined ? null : m[4]]);
        rest = rest.slice(m[0].length);
      }
      steps.push(st); how = ' ';
    }
    return steps;
  });
  selCache.set(sel, alts);
  return alts;
}
const stepOk = (el, st) => (!st.tag || el.tagName === st.tag) && (!st.id || el.attrs.id === st.id) && st.cls.every(c => el.classList.contains(c))
  && st.attrs.every(([k, v]) => k in el.attrs && (v === null || el.attrs[k] === v));
function stepsOk(el, steps, i) {
  if (!stepOk(el, steps[i])) return false;
  if (i === 0) return true;
  if (steps[i].how === '>') return !!el.parentElement && stepsOk(el.parentElement, steps, i - 1);
  for (let p = el.parentElement; p; p = p.parentElement) if (stepsOk(p, steps, i - 1)) return true;
  return false;
}
class El {
  constructor(doc, tag) { this.doc = doc; this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.kids = []; this.parentElement = null; this.on = {}; this.style = {}; }
  get nodeType() { return 1; }                     // (an element; the words between elements are plain strings here)
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  get id() { return this.attrs.id || ''; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get classList() {
    const el = this, list = () => (el.attrs.class || '').split(/\s+/).filter(Boolean), put = (l) => { el.attrs.class = l.join(' '); };
    return { contains: (c) => list().includes(c), add: (c) => { if (!list().includes(c)) put([...list(), c]); }, remove: (c) => put(list().filter(x => x !== c)),
      toggle: (c, on) => { const want = on === undefined ? !list().includes(c) : !!on; put(list().filter(x => x !== c).concat(want ? [c] : [])); return want; } };
  }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get title() { return this.attrs.title || ''; }
  set title(v) { this.attrs.title = String(v); }
  get type() { return this.attrs.type || ''; }
  set type(v) { this.attrs.type = String(v); }
  get dataset() { const a = this.attrs; return new Proxy({}, { get: (t, k) => a['data-' + String(k)], set: (t, k, v) => { a['data-' + String(k)] = String(v); return true; } }); }
  get children() { return this.kids.filter(k => k instanceof El); }
  get previousElementSibling() { const s = this.parentElement ? this.parentElement.children : [], i = s.indexOf(this); return i > 0 ? s[i - 1] : null; }
  get textContent() { return this.kids.map(k => (k instanceof El ? k.textContent : k)).join(''); }
  set textContent(v) { const old = this.kids; for (const k of this.children) k.parentElement = null; this.kids = v === '' ? [] : [String(v)]; this.doc.changed(this, old, this.kids); }
  set innerHTML(h) { const old = this.kids; for (const k of this.children) k.parentElement = null; this.kids = []; parseInto(this, String(h)); this.doc.changed(this, old, this.kids); }
  append(...nodes) { for (const n of nodes) { if (n instanceof El) { n.remove(); n.parentElement = this; } this.kids.push(n); } this.doc.changed(this, [], nodes); }
  appendChild(n) { this.append(n); return n; }
  insertBefore(n, ref) { n.remove(); n.parentElement = this; const i = this.kids.indexOf(ref); this.kids.splice(i < 0 ? this.kids.length : i, 0, n); this.doc.changed(this, [], [n]); return n; }
  remove() { const p = this.parentElement; if (!p) return; p.kids.splice(p.kids.indexOf(this), 1); this.parentElement = null; this.doc.changed(p, [this], []); }
  contains(n) { for (; n; n = n.parentElement) if (n === this) return true; return false; }
  get isConnected() { return this.doc.root.contains(this); }
  matches(sel) { return parseSel(sel).some(steps => stepsOk(this, steps, steps.length - 1)); }
  closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) { const out = []; const walk = (el) => { for (const k of el.children) { if (k.matches(sel)) out.push(k); walk(k); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  // an event, as far as the scripts look at one (it does not travel up: what a script stops is counted instead)
  fire(type, more) {
    const ev = { type, target: this, stopped: 0, prevented: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; }, stopImmediatePropagation() { this.stopped++; }, ...more };
    for (const fn of this.on[type] || []) fn(ev);
    return ev;
  }
  // on screen: in the page, and nothing above it is put away
  getClientRects() { if (!this.isConnected) return []; for (let n = this; n; n = n.parentElement) if (n.hidden) return []; return [1]; }
  getBoundingClientRect() { const r = this.rect || (this.classList.contains('info-pop') ? { left: 0, top: 0, ...this.doc.boxSize } : { left: 0, top: 0, width: 0, height: 0 }); return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
}
function parseInto(parent, text) {
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let cur = parent, m;
  while ((m = re.exec(text))) {
    if (m[1]) { const tag = m[1].toUpperCase(); let n = cur; while (n !== parent && n.tagName !== tag) n = n.parentElement; if (n !== parent) cur = n.parentElement; }
    else if (m[2]) {
      const el = new El(parent.doc, m[2]);
      for (const a of m[3].matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) el.attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      el.parentElement = cur; cur.kids.push(el);
      if (!VOID.has(m[2].toLowerCase()) && !m[4]) cur = el;
    } else if (m[5] !== undefined) cur.kids.push(decode(m[5]));
  }
}
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- the page: index.html, then what the page's scripts make as they load (their own code, cut out of the sources) ----
const BODY = grab(html, '<div id="app"', '<script src="/app.js">');
const FOLD = grab(js, '(function foldSettings() {', "  body.addEventListener('click', (e) => {\n    const h = e.target.closest('.set-sec-head')") + '})();';
const FO = grab(js, 'const FO_FIELDS = [', 'function foFormSet(');
const SHOW = grab(js, 'const SHOW_ITEMS = [', 'function applyShow() {');
const RACK = grab(rackJs, 'const RACK_KBPS = ', 'function rackSecs(').split('\n')[0] + '\n' + grab(rackJs, 'const RACK_EDIT_HTML = `', 'const RK_HM =');

// o.drop: selectors of parts this page does not have · o.places(list): another list of places · o.words(w): other words ·
// o.zoom: the interface size · o.info: another info.js
function page(o = {}) {
  // (every change of the page is counted, and kept as a browser would tell it to a watcher: where, what went, what came)
  const doc = { boxSize: { width: 300, height: 80 }, changes: 0, records: [], changed(target, removedNodes = [], addedNodes = []) { this.changes++; this.records.push({ target, removedNodes: [...removedNodes], addedNodes: [...addedNodes] }); } };
  doc.root = new El(doc, 'body');
  parseInto(doc.root, BODY);
  doc.querySelector = (s) => doc.root.querySelector(s);
  doc.querySelectorAll = (s) => doc.root.querySelectorAll(s);
  doc.getElementById = (id) => doc.root.querySelector('#' + id);
  doc.createElement = (tag) => new El(doc, tag);
  doc.body = doc.root;
  const $ = doc.querySelector;
  const env = { doc, $, document: doc, esc, svg: () => '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>', icon: (n) => `<i data-icon="${n}"></i>`, foFormShow() {}, SHOW_OFF: new Set(), S: { show: {} } };
  // as the page's scripts do when they load: the sections of Settings, a folder's options (twice), the Show / hide list, a recorder's settings
  new Function('env', `with (env) { ${FOLD} }`)(env);
  new Function('env', `with (env) { ${FO}\n foFormMake($('#foForm')); foFormMake($('#foDefForm'), () => {}); }`)(env);
  env.buildShowChecks = new Function('env', `with (env) { ${SHOW}\n buildShowChecks(); return buildShowChecks; }`)(env);
  new Function('env', `with (env) { ${RACK}\n $('#rackEditView').innerHTML = RACK_EDIT_HTML; }`)(env);
  for (const sel of o.drop || []) { const el = $(sel); assert.ok(el, `${sel} is on the page`); el.remove(); }
  // the browser's side: the window's listeners, timers that run when the test says so, the watcher of the page's changes
  const winOn = [], timers = [], ticks = [], warned = [], observers = [];
  let ids = 0;
  const win = { innerWidth: 1280, innerHeight: 800, console: { warn: (t) => warned.push(String(t)) },
    addEventListener(type, fn, opt) { winOn.push({ type, fn, opt }); },
    removeEventListener(type, fn) { const i = winOn.findIndex(l => l.type === type && l.fn === fn); if (i >= 0) winOn.splice(i, 1); } };
  class MutationObserver { constructor(cb) { this.cb = cb; this.seen = []; observers.push(this); } observe(el, opt) { this.seen.push([el, opt]); } }
  Object.assign(env, { window: win, console: win.console, MutationObserver,
    setTimeout: (fn, ms) => { timers.push({ id: ++ids, fn, ms }); return ids; }, clearTimeout: (id) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn, ms) => { ticks.push({ id: ++ids, fn, ms }); return ids; }, clearInterval: (id) => { const i = ticks.findIndex(t => t.id === id); if (i >= 0) ticks.splice(i, 1); } });
  if (o.zoom) env.currentZoom = () => o.zoom;
  new Function('window', wordsJs)(win);
  new Function('window', placesJs)(win);
  if (o.places) win.HELP_PLACES = o.places(win.HELP_PLACES);
  if (o.words) o.words(win.HELP_WORDS);
  new Function('env', `with (env) { ${o.info || infoJs} }`)(env);
  doc.records = [];                                 // (the watcher starts after the ⓘ are placed)
  return { doc, $, win, env, warned, timers, ticks, observers, InfoHelp: win.InfoHelp,
    all: () => doc.querySelectorAll('.info-i'), box: () => $('.info-pop'),
    // the window's listeners of one kind, called as the browser would
    winFire: (type, ev) => { const e = { type, stopped: 0, prevented: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; }, stopImmediatePropagation() { this.stopped++; }, ...ev }; for (const l of winOn.filter(l => l.type === type)) l.fn(e); return e; },
    // the watcher is told what changed in the windows it watches — and again, for what it changed itself → how many times it was told
    flush: () => {
      let rounds = 0;
      while (doc.records.length) {
        const recs = doc.records.splice(0).filter(r => r.target.closest('.modal'));
        if (!recs.length) continue;
        assert.ok(++rounds < 10, 'it does not go round and round');
        for (const ob of observers) ob.cb(recs);
      }
      return rounds;
    },
    winOn, later: (ms) => { for (const t of timers.filter(t => t.ms <= ms)) { timers.splice(timers.indexOf(t), 1); t.fn(); } } };
}
// the ⓘ of one place: where = an element of the page
const infoOf = (el) => el.children.filter(c => c.classList.contains('info-i'));
// the words of a box, line by line: "Name|what it does" for a line with a name
const boxLines = (box) => box.children.map(l => (l.children[0] && l.children[0].tagName === 'B' ? `${l.children[0].textContent}|${l.textContent.slice(l.children[0].textContent.length).trim()}` : l.textContent));
// the words and the places, as the page gets them
const WORDS = (() => { const w = {}; new Function('window', wordsJs)(w); return w.HELP_WORDS; })();
const PLACES = (() => { const w = {}; new Function('window', placesJs)(w); return w.HELP_PLACES; })();
// every line of the words: { key: 'settings#Display' | 'folder', name, text }
const LINES = Object.entries(WORDS).flatMap(([win, h]) => {
  let sec = ''; const out = [];
  for (const l of h.text.split('\n').map(x => x.trim()).filter(Boolean)) {
    if (l.startsWith('# ')) { sec = l.slice(2); continue; }
    const m = /^\*\*(.+?)\*\* — (.+)$/.exec(l);
    out.push({ key: sec ? `${win}#${sec}` : win, name: m ? m[1] : '', text: m ? m[2] : '', line: l });
  }
  return out;
});

test('the small page reads the real index.html: its windows, its options and the parts the page’s scripts make', () => {
  const p = page({ places: () => [] });
  assert.equal(p.all().length, 0, 'no place: no ⓘ');
  assert.ok(p.doc.querySelectorAll('.modal').length >= 15);
  assert.equal(p.$('#uiZoom').closest('label').className, 'set-row');
  assert.equal(p.$('#settingsModal .set-sec[data-sec="Display"] .set-sec-head > span').textContent, 'Display', 'the sections of Settings, made by the page’s own code');
  assert.equal(p.$('#uiZoom').closest('.set-sec').getAttribute('data-sec'), 'Display');
  assert.ok(p.doc.querySelectorAll('#settingsModal .set-sec-head > span').some(e => e.textContent === 'Network (the Pi\'s address)'), 'a name with signs in it');
  assert.equal(p.$('#foDefForm [data-row="how"] .fo-lbl').textContent, 'Each time');
  assert.equal(p.$('#foForm .fo-sub').textContent.trim(), 'With its subfolders');
  const groups = p.doc.querySelectorAll('#showChecks .show-group').map(e => e.textContent);
  for (const g of ['Library list', 'Songs', 'Queue', 'Timeline', 'Player', 'Panel divider', 'Top bar']) assert.ok(groups.includes(g), g);
  assert.equal(p.$('#rkName').closest('label').textContent.trim(), 'Name');
  assert.equal(p.$('#rkSource').closest('.set-row').previousElementSibling.textContent, 'Record from');
  assert.equal(p.$('#printModal label[for="prKind"]').textContent, 'Log');
});

test('every ⓘ of help-places.js finds its place on the page and its words in help-words.js — nothing is missing', (t) => {
  const p = page();
  assert.deepEqual(p.InfoHelp.missing, [], 'no place, or no words');
  assert.deepEqual(p.warned, [], 'nothing to say in the console');
  assert.equal(p.all().length, PLACES.length, 'one ⓘ for each place');
  assert.ok(PLACES.length >= 130, `${PLACES.length} places`);
  assert.equal(new Set(PLACES.map(x => x[0])).size, PLACES.length, 'no place is written twice');
  // each one stands where its option is (some of each kind of place)
  const last = (el) => el.children[el.children.length - 1];
  const isInfo = (el) => !!el && el.classList.contains('info-i');
  for (const id of ['uiZoom', 'clock12Sel', 'fadeLen', 'trimSilenceSet', 'transitionSel', 'recSplitSet', 'seSoft', 'rsName', 'rkSilence', 'prSongs'])
    assert.ok(isInfo(last(p.$('#' + id).closest('label'))), `${id}: at the end of its label`);
  for (const id of ['textSize', 'outputSelect2', 'recSourceSet', 'lockPin1', 'piRestartBtn', 'nasType', 'seYt'])
    assert.ok(isInfo(last(p.$('#' + id).closest('.set-row'))), `${id}: at the end of its row`);
  assert.ok(isInfo(last(p.$('#longCutOn').closest('label'))), 'a tick box in a longer row: right after its own words');
  assert.ok(!infoOf(p.$('#longCutOn').closest('.set-row')).length);
  for (const id of ['saTime', 'saFade']) assert.ok(isInfo(last(p.$('#' + id).closest('.tm-line'))), id);
  // a folder line: beside its title, not beside the path under it
  for (const [id, title] of [['fillFolder', 'Default folder'], ['nowFile', 'Also write it into a file'], ['ytFolderPath', 'Save folder on the Pi'], ['recFolderSet', 'Recordings are saved in this folder on the Pi'], ['setSchedFolder', 'Scheduled songs on the Pi']]) {
    const t = p.$('#' + id).parentElement.children[0];
    assert.equal(t.textContent, title); assert.ok(isInfo(last(t)), id); assert.ok(!infoOf(p.$('#' + id)).length);
  }
  // the heading above an option
  for (const [id, words] of [['seSongs', 'Songs — they play one after another'], ['seTimes', 'Times'], ['seRepeat', 'Play on'], ['seCard', 'Sound card'], ['seAfter', 'After the scheduled songs'],
    ['rsFile', 'File name'], ['rsTimes', 'Times'], ['rsRepeat', 'Record on'], ['rkSource', 'Record from'], ['rkFormat', 'File'], ['rkOn', 'Times'], ['saKind', 'How it stops'], ['saRepeat', 'On'], ['atTime', 'Play it at']]) {
    const view = p.$('#' + id).closest('#schedEditView, #recSchedEditView, #rackEditView, #stopAtModal, #atModal');
    const h = view.querySelectorAll('h4, .tm-h').filter(x => x.textContent.trim() === words);
    assert.equal(h.length, 1, `${id}: the heading “${words}”`); assert.ok(isInfo(last(h[0])), `${id}: on the heading above it`);
  }
  // a heading by its words; a section of Settings by its name
  const groups = p.doc.querySelectorAll('#settingsModal .show-group');
  for (const name of ['Panels', 'Library list', 'Songs', 'Queue', 'Timeline', 'Player', 'Panel divider', 'Top bar']) assert.deepEqual(groups.filter(g => g.textContent === name).map(g => infoOf(g).length), [1], `Show / hide › ${name}`);
  const newGroups = groups.filter(g => !infoOf(g).length).map(g => g.textContent);
  if (newGroups.length) t.diagnostic(`Show / hide groups without an ⓘ (added after the words were written): ${newGroups.join(', ')}`);
  for (const h of p.doc.querySelectorAll('#playlistModal h4')) assert.equal(infoOf(h).length, 1, `Playlists › ${h.textContent}`);
  const secs = p.doc.querySelectorAll('#settingsModal .set-sec').map(s => [s.getAttribute('data-sec'), infoOf(s.querySelector('.set-sec-head > span')).length]);
  assert.deepEqual(secs.filter(s => s[1]).map(s => s[0]), ['Theme', 'Start screen', 'Bluetooth', 'Storage', 'Network (the Pi\'s address)', 'Backup (to the NAS)', 'Help', 'Keyboard shortcuts'],
    'the sections that are one thing, or that the Pi fills in: an ⓘ beside the name');
  // a folder's options, in Settings and in Folder options
  for (const box of ['#foDefForm', '#foForm']) {
    assert.equal(p.doc.querySelectorAll(`${box} .fo-lbl`).filter(l => infoOf(l).length === 1).length, 7, box);
    assert.equal(infoOf(p.$(`${box} .fo-sub`)).length, 1);
  }
  // every section of Settings that has options of its own has at least one ⓘ
  const bare = p.doc.querySelectorAll('#settingsModal .set-sec').filter(s => !s.querySelectorAll('.info-i').length).map(s => s.getAttribute('data-sec'));
  const KNOWN = ['Theme', 'Start screen', 'Display', 'Show / hide', 'Sound output', 'Bluetooth', 'Playback', 'Folders in the queue', 'Extra features', 'YouTube', 'Scheduler', 'Recording',
    'Phone, tablet and Companion', 'Storage', 'Network (the Pi\'s address)', 'Backup (to the NAS)', 'Operator lock', 'This Pi', 'Help', 'Keyboard shortcuts'];
  assert.deepEqual(bare.filter(n => KNOWN.includes(n)), [], 'a section of Settings without any ⓘ');
  for (const n of KNOWN) assert.ok(secs.some(s => s[0] === n), `the section ${n} is in Settings`);
  if (bare.length) t.diagnostic(`sections of Settings without an ⓘ (added after the words were written): ${bare.join(', ')}`);
  // no ⓘ stands in a place that takes a click for itself
  for (const b of p.all()) {
    assert.ok(!b.closest('select, option, .seg, a'), 'not inside a list or a row of choices');
    const inButton = !!b.parentElement.closest('button');
    assert.equal(b.tagName, inButton ? 'SPAN' : 'BUTTON', 'in a section’s heading (a button) it is not a button in a button');
    if (inButton) { assert.equal(b.getAttribute('role'), 'button'); assert.equal(b.tabIndex, 0); assert.ok(b.closest('.set-sec-head')); } else assert.equal(b.type, 'button', 'never the button that sends a form');
    assert.equal(b.className, 'icon-btn info-i'); assert.equal(b.getAttribute('aria-label'), 'What this does'); assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.equal(b.title, '', 'not the tooltip of the row it stands on');
    assert.match(b.children[0].tagName, /^SVG$/);
  }
  // asking again changes nothing
  const n = p.doc.changes;
  assert.deepEqual(p.InfoHelp.place(), []); assert.deepEqual(p.InfoHelp.missing, []);
  assert.equal(p.all().length, PLACES.length); assert.equal(p.doc.changes, n, 'the page is not touched');
});

test('the words: one line per option, each line used by an ⓘ, each name as it is on the page — and nothing of the desktop that the Pi does not have', () => {
  // every line has a name and words, and no name comes twice in one window or section
  for (const l of LINES) assert.ok(l.name && l.text, `“${l.line.slice(0, 60)}” is not “**Name** — what it does.”`);
  const seen = new Set();
  for (const l of LINES) { const k = `${l.key} › ${l.name}`; assert.ok(!seen.has(k), `${k} is there twice`); seen.add(k); }
  // every line is shown by an ⓘ, and every ⓘ shows lines that are there (one place can show several)
  const used = new Set();
  for (const [where, key, names] of PLACES) {
    const mine = LINES.filter(l => l.key === key);
    assert.ok(mine.length, `${where}: no words under ${key}`);
    for (const n of names) {
      const hit = n ? mine.filter(l => `${l.name} — ${l.text}`.startsWith(n)).slice(0, 1) : mine;
      assert.ok(hit.length, `${where}: no line “${n}” under ${key}`);
      for (const l of hit) used.add(l);
    }
  }
  assert.deepEqual(LINES.filter(l => !used.has(l)).map(l => `${l.key} › ${l.name}`), [], 'a line no ⓘ shows');
  // the name of a line is what the page itself calls the option (or each part of the name is)
  const pageText = decode([html, js, rackJs, read('web/hotspot.js')].join('\n'));
  const DESCRIBED = new Set(['The bar', 'The arrow']);      // (a part of the page without words on it)
  for (const l of LINES) {
    if (DESCRIBED.has(l.name) || pageText.includes(l.name)) continue;
    for (const part of l.name.split(/, | \/ | and /)) assert.ok(pageText.includes(part), `${l.key}: the page has no “${part}” (${l.name})`);
  }
  // words of the desktop player only: not on the Pi's page, so not in its words
  const all = LINES.map(l => l.line).join('\n');
  for (const gone of ['on a Mac', 'File Explorer', 'BK Audio Player opens', 'Start BK Audio Player', 'Global shortcuts', 'Exit protection', 'Keep the computer awake', 'mini player', 'Open folder', 'this computer’s']) assert.ok(!all.includes(gone), gone);
  // facts the words give, checked against the page and the Pi
  assert.match(html, /<option value="auto">Auto \(100%\)<\/option>/);
  assert.match(read('server/audio/handlers.js'), /\^\[A-Za-z0-9\]\{4,20\}\$/, 'a key of your own: 4 to 20 letters or numbers');
  assert.match(read('server/audio/player.js'), /fadeLen: 3,/);
  assert.match(js, /const FO_DEFAULTS = \{ how: 'count', n: 4, /);
  assert.match(html, /id="rsMinutes" type="number" min="1" max="1440"/);
  assert.match(html, /id="sePreSecs" min="1" max="300"/);
  assert.match(html, /id="saFade" min="1" max="300"/);
});

test('one ⓘ: a click shows the words and keeps them, another click, Esc or a click elsewhere puts them away — and the row under it is not clicked', () => {
  const p = page();
  p.$('#settingsModal').hidden = false;                // (Settings is open)
  const one = infoOf(p.$('#fadeLen').closest('label'))[0], many = infoOf(p.$('#outputSelect2').closest('.set-row'))[0];
  assert.equal(p.box(), null);
  // one option: only what it does (its name stands beside the ⓘ)
  let ev = one.fire('click');
  assert.equal(ev.prevented, 1, 'a tick box under it is not ticked'); assert.equal(ev.stopped, 1, 'the row, the section and the window do not get the click');
  assert.deepEqual(boxLines(p.box()), ['How long a fade-out takes, 1 to 30 seconds. 3 at first.']);
  assert.equal(p.box().parentElement, p.$('#app'), 'inside the page: the theme’s colours and the text size');
  assert.equal(p.box().className, 'info-pop'); assert.equal(p.box().getAttribute('role'), 'tooltip');
  assert.equal(one.getAttribute('aria-expanded'), 'true'); assert.ok(one.classList.contains('on'));
  assert.deepEqual(p.winOn.map(l => [l.type, l.opt]), [['pointerdown', true], ['keydown', true], ['resize', true], ['scroll', true]], 'before the page’s own listeners');
  // another ⓘ: the first box goes, several options show with their names
  many.fire('click');
  assert.equal(p.doc.querySelectorAll('.info-pop').length, 1);
  assert.deepEqual(boxLines(p.box()), ['Player|— the sound card of the Pi that plays the music: the headphone socket, HDMI, a USB sound card or a Bluetooth speaker.', 'Test|— plays a short beep on that sound card.']);
  assert.equal(one.getAttribute('aria-expanded'), 'false'); assert.ok(!one.classList.contains('on'));
  // the same ⓘ again: closed
  many.fire('click');
  assert.equal(p.box(), null); assert.equal(many.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(p.winOn, [], 'nothing is left listening'); assert.deepEqual(p.ticks, []);
  // Esc closes the help first, and the window under it does not get the key
  one.fire('click');
  ev = p.winFire('keydown', { key: 'a' }); assert.ok(p.box()); assert.equal(ev.stopped, 0);
  ev = p.winFire('keydown', { key: 'Escape' });
  assert.equal(p.box(), null); assert.equal(ev.stopped, 1); assert.equal(ev.prevented, 1);
  // a click in the box or on the ⓘ: it stays · anywhere else: it goes
  one.fire('click');
  p.winFire('pointerdown', { target: p.box().children[0] }); assert.ok(p.box());
  p.winFire('pointerdown', { target: one.children[0] }); assert.ok(p.box());
  p.winFire('pointerdown', { target: p.$('#fadeLen') }); assert.equal(p.box(), null);
  assert.equal(p.winOn.filter(l => l.type === 'click').length, 0, 'a click in the window is a click');
  // on the dark surround of a window: the help closes, the window under it stays (that one click is taken)
  one.fire('click');
  p.winFire('pointerdown', { target: p.$('#settingsModal') });
  assert.equal(p.box(), null);
  const eat = p.winOn.filter(l => l.type === 'click');
  assert.equal(eat.length, 1); assert.deepEqual(eat[0].opt, { capture: true, once: true });
  ev = p.winFire('click', { target: p.$('#settingsModal') }); assert.equal(ev.stopped, 1);
  p.later(800); assert.deepEqual(p.winOn, [], 'and no click after it');
  // the list under it is scrolled: the ⓘ is somewhere else now
  one.fire('click');
  p.winFire('scroll', { target: p.box() }); assert.ok(p.box(), 'its own words scrolled: it stays');
  p.winFire('scroll', { target: p.$('#settingsModal .dlg-body') }); assert.equal(p.box(), null);
  // the window is closed, or the page draws that row again: the help goes with it
  one.fire('click');
  assert.equal(p.ticks.length, 1);
  p.ticks[0].fn(); assert.ok(p.box());
  p.$('#settingsModal').hidden = true; p.ticks[0].fn();
  assert.equal(p.box(), null); assert.deepEqual(p.ticks, []);
  p.$('#settingsModal').hidden = false;
  one.fire('click'); one.remove(); p.ticks[0].fn();
  assert.equal(p.box(), null);
  // InfoHelp.close() for the page
  many.fire('click'); p.InfoHelp.close(); assert.equal(p.box(), null); p.InfoHelp.close();
});

test('the mouse over an ⓘ shows the words while it stays there; a finger only taps; in a section’s heading Enter and Space work too', () => {
  const p = page();
  const a = infoOf(p.$('#fadeLen').closest('label'))[0], b = infoOf(p.$('#timeMode').closest('label'))[0];
  a.fire('pointerenter', { pointerType: 'mouse' });
  assert.equal(p.box(), null, 'not at once');
  p.later(249); assert.equal(p.box(), null);
  p.later(250); assert.ok(p.box());
  a.fire('pointerleave', { pointerType: 'mouse' }); assert.equal(p.box(), null, 'the mouse left');
  // the mouse left before the words came: nothing
  a.fire('pointerenter', { pointerType: 'mouse' }); a.fire('pointerleave', { pointerType: 'mouse' }); p.later(1000);
  assert.equal(p.box(), null);
  // shown by the mouse, then clicked: kept (the mouse may leave)
  a.fire('pointerenter', { pointerType: 'mouse' }); p.later(250); a.fire('click');
  a.fire('pointerleave', { pointerType: 'mouse' }); assert.ok(p.box(), 'kept');
  // another box is kept open: the mouse over a second ⓘ leaves it
  b.fire('pointerenter', { pointerType: 'mouse' }); p.later(250);
  assert.deepEqual(boxLines(p.box()), ['How long a fade-out takes, 1 to 30 seconds. 3 at first.']);
  a.fire('click'); assert.equal(p.box(), null);
  // forgotten under the mouse: gone after a minute
  b.fire('pointerenter', { pointerType: 'mouse' }); p.later(250); assert.ok(p.box());
  p.later(59999); assert.ok(p.box()); p.later(60000); assert.equal(p.box(), null);
  // a finger: no “over” — the tap is the click
  a.fire('pointerenter', { pointerType: 'touch' }); p.later(1000);
  assert.equal(p.box(), null); assert.deepEqual(p.timers, []);
  a.fire('click'); assert.ok(p.box()); a.fire('click');
  // a section's heading: the ⓘ is a part of the heading's button — a click does not fold the section, and the keys work
  const head = infoOf(p.$('#settingsModal .set-sec[data-sec="Bluetooth"] .set-sec-head > span'))[0];
  let ev = head.fire('click');
  assert.equal(ev.stopped, 1); assert.equal(ev.prevented, 1);
  assert.deepEqual(boxLines(p.box()), ['Play to a Bluetooth speaker, or play music from a phone through the Pi’s speakers.']);
  ev = head.fire('keydown', { key: 'Enter' }); assert.equal(p.box(), null); assert.equal(ev.stopped, 1);
  ev = head.fire('keydown', { key: ' ' }); assert.ok(p.box());
  ev = head.fire('keydown', { key: 'ArrowDown', altKey: true }); assert.ok(p.box()); assert.equal(ev.stopped, 0, 'Alt + arrows still move the section');
  assert.equal((a.on.keydown || []).length, 0, 'a real button needs no keys of its own');
  // a section with several lines
  infoOf(p.$('#settingsModal .set-sec[data-sec="Storage"] .set-sec-head > span'))[0].fire('click');
  assert.deepEqual(boxLines(p.box()).map(l => l.split('|')[0]), ['Local save paths', 'Library folders', 'Pendrives', 'NAS']);
});

test('where the box stands: under the ⓘ, above it when there is no room, never past the edge — and right at every interface size', () => {
  const at = (o, rect, size) => {
    const p = page(o);
    const b = infoOf(p.$('#fadeLen').closest('label'))[0];
    b.rect = rect; if (size) p.doc.boxSize = size;
    b.fire('click');
    return { p, b, s: p.box().style };
  };
  // room under it
  let r = at({}, { left: 400, top: 300, width: 20, height: 18 });
  assert.deepEqual([r.s.left, r.s.top, r.s.maxWidth, r.s.maxHeight], ['400px', '322px', '426px', '784px']);
  // near the bottom: above it
  r = at({}, { left: 400, top: 760, width: 20, height: 18 });
  assert.deepEqual([r.s.left, r.s.top], ['400px', '676px']);
  // near the right edge: moved in
  r = at({}, { left: 1200, top: 300, width: 20, height: 18 });
  assert.equal(r.s.left, '972px');
  // a box taller than the room above: at the top edge
  r = at({}, { left: 400, top: 700, width: 20, height: 18 }, { width: 300, height: 760 });
  assert.equal(r.s.top, '8px');
  // a narrow screen (a phone): no wider than the screen, at its left edge
  r = at({}, { left: 300, top: 100, width: 20, height: 18 });
  r.p.win.innerWidth = 320; r.p.winFire('resize', {});
  assert.deepEqual([r.s.left, r.s.maxWidth], ['12px', '304px']);
  // Interface size 125 %: the box is inside the page that is made larger, so a place on screen is divided by it
  r = at({ zoom: 1.25 }, { left: 400, top: 300, width: 20, height: 18 });
  assert.deepEqual([r.s.left, r.s.top, r.s.maxWidth, r.s.maxHeight], ['320px', '257.6px', '340.8px', '627.2px']);
  assert.match(js, /const currentZoom = \(\) =>/, 'the page’s own interface size');
  assert.match(read('audio/web/app.css'), /#app \{ position: fixed; inset: 0; height: auto; zoom: var\(--zoom, 1\);/);
});

test('an option this page does not have: no ⓘ, nothing breaks, and the check lists it — so do a line without words and a place no browser can read', () => {
  // (other parts of the page change while this is written: an option that is taken out must only lose its ⓘ)
  const p = page({ drop: ['#rackEditView', '#stopAtModal', '#fillBox'],
    places: (list) => list.map(x => (x[0] === 'row:#clearEndChk' ? [x[0], x[1], ['Clear the queue list', 'No such line']] : x[0] === 'row:#removePlayedChk' ? [x[0], 'nothing', x[2]] : x))
      .concat([['row:#notThere', 'settings#Display', ['Interface size']], ['#app >>> p', 'settings#Display', ['Interface size']], ['row:#uiZoom2', 'settings#Nowhere', ['Anything']]]) });
  const missing = p.InfoHelp.missing;
  const gone = (re) => PLACES.map(x => x[0]).filter(w => re.test(w)).map(w => `${w} · no place`);
  assert.equal(gone(/#rk[A-Z]/).length, 8); assert.equal(gone(/#sa[A-Z]/).length, 4);
  assert.deepEqual(missing, ['dir:#fillFolder · no place', 'row:#fillSoft · no place', 'row:#fillOrder · no place',
    'row:#clearEndChk · no words: settings#Extra features › Clear the queue list | No such line',
    'row:#removePlayedChk · no words: nothing › Remove each song',
    ...gone(/#rk[A-Z]/), ...gone(/#sa[A-Z]/),
    'row:#notThere · no place', '#app >>> p · no place',
    'row:#uiZoom2 · no place', 'row:#uiZoom2 · no words: settings#Nowhere › Anything']);
  assert.equal(p.all().length, PLACES.length - 15 - 2, 'the others are all there (two of the page’s own places were given no words)');
  assert.equal(infoOf(p.$('#clearEndChk').closest('label')).length, 0, 'half the words: no ⓘ, not half a box');
  assert.equal(infoOf(p.$('#fillOn').closest('label')).length, 1, 'the option beside the ones that went');
  // said once in the console when the page loads, for whoever looks
  assert.equal(p.warned.length, 1);
  assert.equal(p.warned[0], 'ⓘ help: no place on this page, or no words, for\n' + missing.join('\n'));
  // no words at all, no places at all: nothing, and no error
  const q1 = page({ words: (w) => { for (const k of Object.keys(w)) delete w[k]; } });
  assert.equal(q1.all().length, 0); assert.equal(q1.InfoHelp.missing.length, PLACES.length);
  const q2 = page({ places: () => undefined });
  assert.equal(q2.all().length, 0); assert.deepEqual(q2.InfoHelp.missing, []); assert.deepEqual(q2.warned, []);
});

test('the page draws a part again (the Show / hide list, a heading’s words): its ⓘ is put back at once, never twice', () => {
  const p = page();
  assert.equal(p.observers.length, 1);
  const mo = p.observers[0];
  const modals = p.doc.querySelectorAll('.modal');
  assert.equal(mo.seen.length, modals.length); assert.ok(mo.seen.every((s, i) => s[0] === modals[i]), 'every window of the page is watched');
  assert.ok(mo.seen.every(s => JSON.stringify(s[1]) === '{"childList":true,"subtree":true}'), 'only what is added or taken out');
  // the Show / hide list is written again (a view was chosen)
  const groups = () => p.doc.querySelectorAll('#showChecks .show-group').filter(g => ['Library list', 'Songs', 'Queue', 'Timeline', 'Player', 'Panel divider', 'Top bar'].includes(g.textContent)).map(g => infoOf(g).length);
  assert.deepEqual(groups(), [1, 1, 1, 1, 1, 1, 1]);
  p.env.buildShowChecks();
  assert.deepEqual(groups(), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(p.flush(), 2, 'told of the page’s change, then of its own ⓘ — which it leaves alone');
  assert.deepEqual(groups(), [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(p.all().length, PLACES.length);
  // a heading gets other words (“The first” ↔ “Play for”)
  p.$('#tmCutH').textContent = 'How much of it plays';
  assert.equal(infoOf(p.$('#tmCutH')).length, 0);
  p.flush();
  assert.equal(infoOf(p.$('#tmCutH')).length, 1);
  assert.equal(p.$('#tmCutH').textContent, 'How much of it plays', 'the ⓘ adds no words to the heading');
  p.$('#atHead').textContent = 'End it at';
  assert.equal(infoOf(p.$('#atHead').parentElement).length, 1, 'the heading’s own words change inside it (“Play it at” ↔ “End it at”): its ⓘ stays');
  // both players on: the shared top bar puts its own heading in the YouTube section (web/chrome.js, “Live channels”) — the ⓘ goes there
  const ytOld = p.$('.yt-ch-head'), sec = ytOld.parentElement;
  assert.equal(infoOf(ytOld).length, 1);
  const own = p.doc.createElement('div'); own.className = 'bkc-ytpart'; own.textContent = 'Live channels';
  sec.insertBefore(own, ytOld); ytOld.remove(); p.flush();
  assert.equal(infoOf(own).length, 1); assert.deepEqual(p.env.InfoHelp ? p.env.InfoHelp.missing : [], []);
  // a clock's digits, a counter, a level: words only — the page is not looked through for those (many times a second)
  let n = p.doc.changes;
  p.$('#schedClock').textContent = '12:01:07'; p.$('#rkGainNum').textContent = '87%';
  assert.equal(p.flush(), 1); assert.equal(p.doc.changes, n + 2, 'nothing was touched');
  const b = infoOf(p.$('#fadeLen').closest('label'))[0];
  b.remove(); p.doc.records = [];                      // (an ⓘ is gone and the watcher was not told: only to see that words alone do not wake it)
  p.$('#schedClock').textContent = '12:01:08'; p.flush();
  assert.equal(infoOf(p.$('#fadeLen').closest('label')).length, 0);
  // the page puts new parts into a window (a list is drawn): looked through, and what is missing is put back
  p.$('#schedList').innerHTML = '<div class="row"><b>Morning bell</b></div>';
  assert.equal(p.flush(), 2);
  assert.equal(infoOf(p.$('#fadeLen').closest('label')).length, 1);
  // told again and again of nothing new: nothing more
  n = p.doc.changes;
  for (const ob of p.observers) { ob.cb([]); ob.cb([{ target: p.$('#schedList'), removedNodes: [], addedNodes: [] }]); }
  assert.equal(p.doc.changes, n); assert.equal(p.all().length, PLACES.length);
  // the new one works like the first
  infoOf(p.$('#tmCutH'))[0].fire('click');
  assert.deepEqual(boxLines(p.box()).map(l => l.split('|')[0]), ['The first', 'Play for']);
  // a browser without that watcher: the ⓘ are placed once, nothing fails
  const src = infoJs.replace("typeof MutationObserver === 'function'", "typeof NoSuchWatcher === 'function'");
  assert.notEqual(src, infoJs);
  const old = page({ info: src });
  assert.equal(old.observers.length, 0); assert.equal(old.all().length, PLACES.length); assert.deepEqual(old.InfoHelp.missing, []);
  assert.match(infoJs, /const mo = new MutationObserver\(\(changes\) => \{\n      if \(changes\.some\(c => \[\.\.\.c\.removedNodes\]\.some\(lost\) \|\| \[\.\.\.c\.addedNodes\]\.some\(came\)\)\) addOptions\(\);\n    \}\);\n    for \(const m of document\.querySelectorAll\('\.modal'\)\) mo\.observe\(m, \{ childList: true, subtree: true \}\);/);
});

test('the files: three scripts and a style sheet of their own, in the page after its own scripts — nothing else of the page is changed, and the Pi serves them', async () => {
  // the tags: the words and the places before the script that uses them; all after the page's own script and the recorders' (their options are made first)
  const order = (text, ...parts) => { let at = -1; for (const x of parts) { const i = text.indexOf(x, at + 1); assert.ok(i > at, `${x} is not there, or not in its place`); at = i; } };
  order(html, '<link rel="stylesheet" href="/app.css">', '\n<link rel="stylesheet" href="/audio/info.css">\n', '</head>');
  order(html, '<script src="/app.js"></script>', '<script src="/audio/recorders.js"></script>', '\n<script src="/audio/help-words.js"></script>\n<script src="/audio/help-places.js"></script>\n<script src="/audio/info.js"></script>\n', '</body>');
  for (const f of ['/audio/info.css', '/audio/help-words.js', '/audio/help-places.js', '/audio/info.js']) assert.equal(html.split(`"${f}"`).length, 2, `${f}: once`);
  // the page's scripts share one global scope: these three add three names to the window, and none of their own beside them
  assert.match(infoJs, /^(\/\/[^\n]*\n)+\(function \(\) \{\n  'use strict';\n/);
  assert.match(infoJs, /\n\}\)\(\);\n$/);
  assert.match(infoJs, /window\.InfoHelp = \{ close, place: addOptions, get missing\(\) \{ return addOptions\(\); \} \};/);
  assert.match(wordsJs, /^(\/\/[^\n]*\n)+window\.HELP_WORDS = \{\n/);
  assert.match(placesJs, /^(\/\/[^\n]*\n)+window\.HELP_PLACES = \[\n/);
  for (const [name, src] of [['help-words.js', wordsJs], ['help-places.js', placesJs], ['info.js', infoJs]])
    assert.deepEqual([...src.matchAll(/^(?:async\s+)?function\s+[\w$]+|^(?:const|let|var|class)\s+[\w$]+/gm)].map(m => m[0]), [], `${name}: no name of its own at the top`);
  for (const n of ['HELP_WORDS', 'HELP_PLACES', 'InfoHelp']) for (const f of ['audio/web/app.js', 'audio/web/recorders.js', 'audio/web/meters.js', 'audio/web/calendar.js', 'web/hotspot.js', 'web/storage-tabs.js', 'web/local-paths.js', 'web/set-order.js', 'web/chrome.js'])
    assert.ok(!read(f).includes(n), `${n} is also in ${f}`);
  // the words are text: never read as HTML (the page's rule: scripts from this player only, and nothing written into the markup)
  assert.equal(infoJs.split('innerHTML').length, 2, 'only the ⓘ’s own picture');
  assert.match(infoJs, /b\.innerHTML = ICON;/);
  assert.doesNotMatch(infoJs, /\bon(click|mouseover|load)=|eval\(|new Function|document\.write/);
  assert.doesNotMatch(wordsJs, /<[a-z]/i, 'no markup in the words');
  // the places are written without :has(), so every browser that opens the page can read them
  assert.doesNotMatch(placesJs + infoJs, /:has\(|:is\(|:scope/);
  // the styles: stronger than the buttons of the rows the ⓘ stands in, the box above the windows and the right-click menu
  assert.match(infoCss, /#app \.icon-btn\.info-i \{ display: inline-flex;[^}]*width: 20px; height: 1\.3em;[^}]*color: var\(--info\);[^}]*cursor: help;/);
  assert.match(infoCss, /\.info-pop \{ position: fixed; z-index: 80;/);
  assert.match(read('audio/web/app.css'), /\.ctx \{ position: fixed; z-index: 70;/);
  assert.match(read('audio/web/app.css'), /\.modal \{ position: fixed; inset: 0; background: rgba\(0,0,0,\.45\); z-index: 50; \}/);
  assert.match(infoCss, /#app \{ --info: var\(--accent\); \}\n#app\.theme-midnight \{ --info: #acd7ff; \}\n@supports \(color: color-mix\(in srgb, red 50%, blue\)\) \{/, 'a browser that cannot mix colours still has a colour');
  for (const t of ['midnight', 'studio', 'serene', 'serene-dark']) { assert.ok(infoCss.includes(`#app.theme-${t}`), t); assert.ok(infoCss.includes(`.theme-${t} .info-pop`), t); }
  assert.match(html, /<div id="app" class="theme-midnight">/, 'the theme is a class of #app');
  // served under /audio/ like the page itself
  const env = await makeApp({ listen: true });
  const get = (u) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.merged.port, path: u }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: t })); }).on('error', reject);
  });
  for (const [u, type, has] of [['/audio/info.js', /javascript/, 'window.InfoHelp ='], ['/audio/help-words.js', /javascript/, 'window.HELP_WORDS ='], ['/audio/help-places.js', /javascript/, 'window.HELP_PLACES ='], ['/audio/info.css', /css/, '.info-pop']]) {
    const r = await get(u);
    assert.equal(r.status, 200, u); assert.match(r.type, type, u); assert.ok(r.text.includes(has), u);
  }
  const idx = await get('/audio/');
  order(idx.text, '<script src="/audio/app.js"></script>', '<script src="/audio/help-words.js"></script>', '<script src="/audio/help-places.js"></script>', '<script src="/audio/info.js"></script>');
  order(idx.text, 'href="/audio/app.css"', 'href="/audio/info.css"');
  await env.app.stop();
});
