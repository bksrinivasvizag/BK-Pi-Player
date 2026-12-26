// The Play log of a month as a table (the Play log window's "Save as a table"; the desktop player's play-report.js).
// The log is a text file for people to read (play-log.js writes it; timing.js says what goes in a line); here its lines
// become rows for Excel: one CSV with every line, and one with each song's total. GET /api/playreport.csv (http.js).
const fsp = require('fs').promises;
const path = require('path');

const NAME = 'BK (Pi) Player';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');
// "3:48" / "1:02:05" → seconds
function toSecs(s) {
  const p = String(s || '').split(':').map(Number);
  if (!p.length || p.some(x => !Number.isFinite(x))) return 0;
  return p.reduce((n, x) => n * 60 + x, 0);
}
const hms = (secs) => { secs = Math.max(0, Math.round(secs)); return `${Math.floor(secs / 3600)}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`; };
// a clock time as the Play log wrote it (24 h, or 12 h when the player shows that) → HH:MM:SS
const CLOCK = '(\\d{1,2}:\\d\\d:\\d\\d(?: [AP]M)?)';
function clock24(s) {
  const m = /^(\d{1,2}):(\d\d):(\d\d)(?: ([AP]M))?$/.exec(String(s || ''));
  if (!m) return String(s || '');
  let h = +m[1];
  if (m[4]) h = (h % 12) + (m[4] === 'PM' ? 12 : 0);
  return `${pad(h)}:${m[2]}:${m[3]}`;
}

const WHERE = '( · scheduled “.*?” \\([^)]*\\)| · from folder “.*?”| · YouTube)?';
const PLAYED = new RegExp(`^♪ “(.+?)”${WHERE} · ${CLOCK}–${CLOCK} · played ([\\d:]+)(?: of ([\\d:]+))? — (.*)$`);
const NOT_PLAYED = new RegExp(`^⤼ “(.+?)”${WHERE} — not played(?: \\((.*)\\))?$`);
const KINDS = [['📁', 'Folder'], ['⏳', 'Wait'], ['⌛', 'Wait'], ['⏰', 'Set time'], ['■', 'Stopped'], ['📢', 'Announcement']];

function whereOf(w) {
  let m;
  if (!w) return { source: 'Queue', of: '' };
  if ((m = /scheduled “(.*)” \(([^)]*)\)/.exec(w))) return { source: 'Schedule', of: `${m[1]} (${m[2]})` };
  if ((m = /from folder “(.*)”/.exec(w))) return { source: 'Folder', of: m[1] };
  return { source: 'YouTube', of: '' };
}
// the log's text → rows
function parseLog(text) {
  const rows = [];
  let date = '', day = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const h = /^─+ (\w+) (\d+) (\w+) (\d{4}) ─+$/.exec(raw.trim());
    if (h) { day = h[1]; date = `${h[4]}-${pad(MONTHS.indexOf(h[3]) + 1)}-${pad(+h[2])}`; continue; }
    const l = /^(\d\d:\d\d:\d\d)  (\s*)(.*)$/.exec(raw);
    if (!l || !l[3]) continue;
    const at = l[1], body = l[3];
    const row = { date, day, at, event: 'Note', song: '', source: '', of: '', from: '', to: '', played: '', secs: '', length: '', note: '' };
    let m;
    if ((m = PLAYED.exec(body))) {
      Object.assign(row, { event: 'Played', song: m[1], ...whereOf(m[2]), from: clock24(m[3]), to: clock24(m[4]), played: m[5], secs: toSecs(m[5]), length: m[6] || '', note: m[7] });
    } else if ((m = NOT_PLAYED.exec(body))) {
      Object.assign(row, { event: 'Not played', song: m[1], ...whereOf(m[2]), note: m[3] || '' });
    } else {
      const k = KINDS.find(([sym]) => body.startsWith(sym));
      row.event = k ? k[1] : 'Note';
      row.note = (k ? body.slice(k[0].length) : body).trim();
    }
    rows.push(row);
  }
  return rows;
}
// each song: how often it played and for how long (most played first)
function songTotals(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.event !== 'Played') continue;
    const s = by.get(r.song) || { song: r.song, times: 0, secs: 0, last: '' };
    s.times++; s.secs += +r.secs || 0; s.last = `${r.date} ${r.to || r.at}`;
    by.set(r.song, s);
  }
  return [...by.values()].sort((a, b) => b.times - a.times || a.song.localeCompare(b.song, undefined, { numeric: true }));
}
// one cell (a name beginning with = + - @ would be taken for a formula by Excel: a space in front)
function cell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = ' ' + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// (the mark at the start tells Excel the file is UTF-8, so names in any language read right)
const csv = (table) => '\ufeff' + table.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';

// a length of time for Excel: h:mm:ss ("3:48" as the log writes it is read by Excel as 3 hours 48 minutes)
const span = (s) => (s ? hms(toSecs(s)) : '');
function detailCsv(rows) {
  return csv([['Date', 'Day', 'Written at', 'Event', 'Song', 'From', 'Schedule / folder', 'Started', 'Ended', 'Played', 'Played (seconds)', 'Song length', 'How it ended / note'],
    ...rows.map(r => [r.date, r.day, r.at, r.event, r.song, r.source, r.of, r.from, r.to, span(r.played), r.secs, span(r.length), r.note])]);
}
function totalsCsv(rows, month) {
  const t = songTotals(rows), all = t.reduce((n, s) => n + s.secs, 0), plays = t.reduce((n, s) => n + s.times, 0);
  const [y, m] = String(month).split('-');
  return csv([[`${NAME} — songs played in ${MONTHS[+m - 1] || month} ${y || ''}`.trim()],
    ['Different songs', t.length], ['Times a song played', plays], ['Time played (h:mm:ss)', hms(all)], [],
    ['Song', 'Times played', 'Time played (h:mm:ss)', 'Time played (seconds)', 'Last played'],
    ...t.map(s => [s.song, s.times, hms(s.secs), Math.round(s.secs), s.last])]);
}

// the months the Play log has (newest first): ['2026-12', '2026-11', …]
async function months(log) {
  if (!log) return [];
  try { await log.chain; } catch {}
  try { return (await fsp.readdir(log.dir)).filter(f => /^\d{4}-\d{2}\.txt$/.test(f)).map(f => f.slice(0, 7)).sort().reverse(); } catch { return []; }
}
// one month as a CSV file: kind 'log' (every line) | 'songs' (each song's total) → { ok, csv, file, rows } | { ok:false, error }
async function report(log, month, kind = 'log') {
  month = String(month || '');
  if (!log || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { ok: false, error: 'Choose a month' };
  try { await log.chain; } catch {}
  let text;
  try { text = await fsp.readFile(path.join(log.dir, `${month}.txt`), 'utf8'); } catch { return { ok: false, error: `Nothing was played in ${month}` }; }
  const rows = parseLog(text);
  if (!rows.length) return { ok: false, error: `Nothing was played in ${month}` };
  const songs = kind === 'songs';
  return { ok: true, rows: rows.length, csv: songs ? totalsCsv(rows, month) : detailCsv(rows), file: `${NAME} - Play log ${month}${songs ? ' - songs' : ''}.csv` };
}

module.exports = { parseLog, songTotals, detailCsv, totalsCsv, toSecs, hms, cell, clock24, months, report, NAME };
