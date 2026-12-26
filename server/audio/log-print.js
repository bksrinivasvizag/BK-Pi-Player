// A log made ready for paper (the Play log / Schedule log window › Print…; the desktop player's log-print.js): the days
// asked for, with a name and a logo at the top. The Pi serves the page — GET /api/logprint.html (http.js) — and the
// browser prints it or saves it as a PDF. The log files are plain text (play-log.js); play-report.js reads the lines of
// the Play log. The name is kept in the settings (printName), the logo as the file "print-logo" in the data folder:
// both are in the settings backup (backup.js, SETTINGS_FILES).
const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const { parseLog, songTotals, hms, NAME } = require('./play-report');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const LOGO_FILE = 'print-logo', LOGO_MAX = 1024 * 1024;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');
const E = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayWords = (key) => { const [y, m, d] = key.split('-').map(Number), D = new Date(y, m - 1, d); return `${DAYS[D.getDay()]} ${d} ${MONTHS[m - 1]} ${y}`; };
const datesWords = (from, to) => (from === to ? dayWords(from) : `${dayWords(from)} to ${dayWords(to)}`);
// the months ("2026-12") the days from–to are in: those files are read
function months(from, to) {
  const out = []; let [y, m] = from.split('-').map(Number);
  for (const end = to.slice(0, 7); `${y}-${pad(m)}` <= end && out.length < 60;) { out.push(`${y}-${pad(m)}`); if (++m > 12) { m = 1; y++; } }
  return out;
}
// "Today", "This week" …: the days from–to, by this Pi's clock
function daysOf(which, now = new Date()) {
  const d = new Date(now), back = (n) => { const x = new Date(d); x.setDate(x.getDate() - n); return x; };
  const all = { today: [d, d], yesterday: [back(1), back(1)], week: [back((d.getDay() + 6) % 7), d], month: [new Date(d.getFullYear(), d.getMonth(), 1), d],
    last: [new Date(d.getFullYear(), d.getMonth() - 1, 1), new Date(d.getFullYear(), d.getMonth(), 0)] };
  const r = Object.prototype.hasOwnProperty.call(all, which) ? all[which] : null;
  return r ? [ymd(r[0]), ymd(r[1])] : null;
}
// the schedule log's lines by day: { date, at, text, detail }
function schedLines(text) {
  const out = []; let date = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const h = /^─+ \w+ (\d+) (\w+) (\d{4}) ─+$/.exec(raw.trim());
    if (h) { date = `${h[3]}-${pad(MONTHS.indexOf(h[2]) + 1)}-${pad(+h[1])}`; continue; }
    const l = /^(\d\d:\d\d:\d\d)  (\s*)(.*)$/.exec(raw);
    if (l && l[3]) out.push({ date, at: l[1], text: l[3], detail: l[2].length > 0 });
  }
  return out;
}
const CSS = `
  @page { size: A4; margin: 14mm 12mm 16mm; }
  body { font-family: "Segoe UI", -apple-system, "Nirmala UI", "Noto Sans Telugu", "Noto Sans Devanagari", Helvetica, Arial, sans-serif; color: #1d2430; margin: 0; font-size: 12px; }
  header { display: flex; align-items: center; gap: 18px; border-bottom: 2px solid #1d2430; padding-bottom: 12px; margin-bottom: 14px; }
  header img { max-height: 72px; max-width: 200px; }
  h1 { font-size: 22px; margin: 0; } h2 { font-size: 14px; font-weight: 600; margin: 3px 0 0; color: #445064; }
  h3 { font-size: 14px; margin: 18px 0 6px; break-after: avoid; }
  table { border-collapse: collapse; width: 100%; } thead { display: table-header-group; }
  th, td { text-align: left; padding: 4px 7px; border-bottom: 1px solid #d3dae3; vertical-align: top; }
  th { background: #eef1f5; font-weight: 600; } tr { break-inside: avoid; }
  td.t, th.t { white-space: nowrap; width: 1%; } td.n, th.n { text-align: right; white-space: nowrap; width: 1%; } th:last-child:not(.n) { min-width: 112px; }
  td.dim, .dim { color: #667085; } tr.off td { color: #667085; } td.in { padding-left: 24px; color: #445064; }
  header small { margin-left: auto; align-self: flex-end; text-align: right; color: #667085; font-size: 9.5px; white-space: nowrap; }
  .bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; background: #eef1f5; border-bottom: 1px solid #d3dae3; padding: 10px 14px; margin-bottom: 16px; font-size: 14px; }
  .bar button { font: inherit; font-weight: 600; padding: 8px 16px; border: 0; border-radius: 6px; background: #1d2430; color: #fff; cursor: pointer; }
  @media screen { main { max-width: 190mm; margin: 0 auto; padding: 0 12px 24px; } }
  @media print { .bar { display: none; } }`;
// ask: { kind: 'play' | 'sched', from, to, songs (only what played), totals (each song's total at the end) }
// o.bar: the button "Print or save as PDF…" on the screen (not on paper); o.auto: the print window opens by itself
function page(ask, text, head, madeBy, o = {}) {
  const inDays = (r) => r.date && r.date >= ask.from && r.date <= ask.to, play = ask.kind === 'play';
  const title = play ? (ask.songs ? 'Songs played' : 'Everything played') : 'Schedule log', name = String(head.name || '').trim();
  const rows = (play ? parseLog(text) : schedLines(text)).filter(inDays).filter(r => !play || !ask.songs || r.event === 'Played');
  const days = new Map(); for (const r of rows) { if (!days.has(r.date)) days.set(r.date, []); days.get(r.date).push(r); }
  const many = ask.from !== ask.to, songs = play ? rows.filter(r => r.event === 'Played') : [];
  let b = `<header>${head.logo ? `<img alt="" src="${E(head.logo)}">` : ''}<div>${name ? `<h1>${E(name)}</h1>` : ''}<h2>${E(title)} — ${E(datesWords(ask.from, ask.to))}</h2></div><small>${E(madeBy).replace(' on ', '<br>')}</small></header>\n`;
  if (!rows.length) b += '<p>Nothing is in the log for these days.</p>\n';
  for (const [day, list] of days) {
    if (many) b += `<h3>${E(dayWords(day))}</h3>\n`;
    if (play) {
      b += '<table><thead><tr><th class="t">Started</th><th class="t">Ended</th><th>Song</th><th>From</th><th class="n">Played</th><th>How it ended</th></tr></thead><tbody>\n';
      for (const r of list) {
        const of = r.of ? `${r.source}: ${r.of}` : r.source;
        b += r.event === 'Played' ? `<tr><td class="t">${E(r.from)}</td><td class="t">${E(r.to)}</td><td>${E(r.song)}</td><td class="dim">${E(of)}</td><td class="n">${E(r.played)}</td><td class="dim">${E(r.note === 'played to the end' ? 'to the end' : r.note)}</td></tr>\n`
          : r.event === 'Not played' ? `<tr class="off"><td class="t">${E(r.at)}</td><td></td><td>${E(r.song)}</td><td>${E(of)}</td><td class="n">—</td><td>not played${r.note ? ` (${E(r.note)})` : ''}</td></tr>\n`
            : `<tr class="off"><td class="t">${E(r.at)}</td><td></td><td colspan="4">${E(r.event === 'Note' ? '' : r.event + ': ')}${E(r.note)}</td></tr>\n`;
      }
    } else {
      b += '<table><thead><tr><th class="t">Time</th><th>What happened</th></tr></thead><tbody>\n';
      for (const r of list) b += `<tr><td class="t">${E(r.at)}</td><td${r.detail ? ' class="in"' : ''}>${E(r.text)}</td></tr>\n`;
    }
    b += '</tbody></table>\n';
  }
  if (play && songs.length) {
    const all = songTotals(songs), secs = songs.reduce((n, r) => n + (+r.secs || 0), 0);
    if (ask.totals) b += `<h3>Each song</h3>\n<table><thead><tr><th>Song</th><th class="n">Times</th><th class="n">Time played</th></tr></thead><tbody>\n${all.map(s => `<tr><td>${E(s.song)}</td><td class="n">${s.times}</td><td class="n">${hms(s.secs)}</td></tr>`).join('\n')}\n</tbody></table>\n`;
    b += `<p><b>${songs.length} song${songs.length === 1 ? '' : 's'} played</b> (${all.length} different) · ${hms(secs)} of music</p>\n`;
  }
  // the screen's own bar: the browser prints the page, or saves it as a PDF (the only script of the page, by its own number)
  const nonce = o.bar ? crypto.randomBytes(12).toString('base64') : '';
  const bar = o.bar ? '<div class="bar"><button type="button" id="go">Print or save as PDF…</button><span>In the print window choose your printer — or “Save as PDF”.</span></div>\n' : '';
  const script = o.bar ? `<script nonce="${nonce}">document.getElementById('go').onclick=function(){window.print()};${o.auto ? "window.addEventListener('load',function(){setTimeout(function(){window.print()},300)});" : ''}</script>\n` : '';
  return { rows: rows.length, title, html: `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'${nonce ? `; script-src 'nonce-${nonce}'` : ''}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${E([name, title, datesWords(ask.from, ask.to)].filter(Boolean).join(' — '))}</title><style>${CSS}</style></head><body>\n${bar}<main>\n${b}</main>\n${script}</body></html>` };
}

// a picture by its first bytes → its kind for a page ('' : not a picture the page may show)
function pictureType(b) {
  if (!b || b.length < 12) return '';
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}
const truthy = (v, d) => (v === undefined || v === null || v === '' ? d : !(v === false || v === 0 || v === '0' || v === 'false'));

class LogPrint {
  // o: { cfg, logs: { play, sched } (play-log.js), dataDir (the logo's folder), version, now() → Date }
  constructor(o) {
    this.o = o; this.cfg = o.cfg; this.logs = o.logs; this.now = o.now || (() => new Date());
    this.logoFile = path.join(o.dataDir, LOGO_FILE);
  }
  // the name and the logo at the top: { name, logo: a data address | '' }
  async head() {
    let logo = '';
    try { const b = await fsp.readFile(this.logoFile), t = b.length <= LOGO_MAX ? pictureType(b) : ''; if (t) logo = `data:${t};base64,${b.toString('base64')}`; } catch {}
    return { name: String(this.cfg.get('printName', '') || ''), logo };
  }
  async headInfo() { return { ok: true, ...(await this.head()), logoMax: LOGO_MAX }; }
  // p: any of { name, logo: 'data:image/…;base64,…' | '' (taken away) }
  async setHead(p) {
    p = p && typeof p === 'object' ? p : {};
    if (p.logo !== undefined && p.logo !== null && p.logo !== '') {
      const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(p.logo));
      const b = m ? Buffer.from(m[1], 'base64') : null;
      if (b && b.length > LOGO_MAX) return { ok: false, error: 'That picture is too big (1 MB at most)' };
      if (!b || !pictureType(b)) return { ok: false, error: 'That picture could not be read. Use a PNG or JPG file.' };
      try {
        await fsp.mkdir(path.dirname(this.logoFile), { recursive: true });
        await fsp.writeFile(this.logoFile + '.part', b); await fsp.rename(this.logoFile + '.part', this.logoFile);
      } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
    } else if (p.logo === '' || p.logo === null) await fsp.unlink(this.logoFile).catch(() => {});
    if (p.name !== undefined) { this.cfg.set({ printName: String(p.name === null ? '' : p.name).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) }); this.cfg.saveSoon(); }
    return this.headInfo();
  }
  // what was asked for, put right: { ok, ask: { kind, days, from, to, songs, totals } } | { ok:false, error }
  ask(q) {
    q = q && typeof q === 'object' ? q : {};
    const kind = q.kind === 'sched' ? 'sched' : 'play', days = q.days === undefined || q.days === null || q.days === '' ? (q.from || q.to ? 'own' : 'today') : String(q.days);
    let r = daysOf(days, this.now());
    if (!r) {
      if (!DAY.test(String(q.from || '')) || !DAY.test(String(q.to || ''))) return { ok: false, error: 'Choose both days.' };
      r = [String(q.from), String(q.to)].sort();
    }
    return { ok: true, ask: { kind, days: daysOf(days, this.now()) ? days : 'own', from: r[0], to: r[1], songs: kind === 'play' && truthy(q.songs, true), totals: kind === 'play' && truthy(q.totals, false) } };
  }
  query(a) { return `kind=${a.kind}&days=own&from=${a.from}&to=${a.to}&songs=${a.songs ? 1 : 0}&totals=${a.totals ? 1 : 0}`; }
  // the page: { ok, rows, title, html, ask } | { ok:false, error }
  async make(q, o = {}) {
    const a = this.ask(q); if (!a.ok) return a;
    const ask = a.ask, log = this.logs && (ask.kind === 'play' ? this.logs.play : this.logs.sched);
    if (!log) return { ok: false, error: 'The log is not available' };
    try { await log.chain; } catch {}
    let text = '';
    for (const m of months(ask.from, ask.to)) { try { text += (await fsp.readFile(path.join(log.dir, `${m}.txt`), 'utf8')) + '\n'; } catch {} }
    const d = this.now();
    const made = `Made by ${NAME}${this.o.version ? ` ${this.o.version}` : ''} on ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} at ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const p = page(ask, text, await this.head(), made, { bar: o.bar !== false, auto: !!o.auto });
    return { ok: true, ask, ...p };
  }
}

// the requests: printLog (look first), printHead (read), printHeadSet (change — locked like Settings)
function printHandlers(lp) {
  return {
    async printLog(p) {
      const r = await lp.make(p, { bar: false });
      if (!r.ok) return r;
      if (!r.rows) return { ok: false, error: 'Nothing is in the log for these days.' };
      return { ok: true, rows: r.rows, title: r.title, from: r.ask.from, to: r.ask.to, dates: datesWords(r.ask.from, r.ask.to), path: '/audio/api/logprint.html', query: lp.query(r.ask) };
    },
    printHead() { return lp.headInfo(); },
    async printHeadSet(p) { return lp.setHead(p); },
  };
}
const PRINT_LOCKED = ['printHeadSet'];

module.exports = { LogPrint, printHandlers, PRINT_LOCKED, page, months, daysOf, schedLines, datesWords, pictureType, LOGO_FILE, LOGO_MAX };
