// The Play log as a table (1.3.0, from the BK Audio Player): the months the log has, and a month as CSV for Excel — every
// line (kind=log) or each song's total (kind=songs), with a UTF-8 mark and the desktop's columns. Lines written with the
// 12-hour clock are read too (the times in the table are 24-hour).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { makeApp } = require('./audio-helpers');
const R = require('../server/audio/play-report');

const LOG = [
  '──────── Thursday 3 December 2026 ────────',
  '07:00:05  ⏰ “Murli” — its set time, 7:00 AM',
  '07:10:12  ♪ “Om Shanti” · scheduled “Morning” (07:00) · 07:00:05–07:10:12 · played 10:07 of 10:07 — played to the end',
  '07:13:00  ♪ “=Song, with comma” · 7:10:12 AM–7:13:00 AM · played 2:48 of 3:48 — another song was started',
  '07:13:01  ⤼ “Short” · from folder “Bhajans” — not played (Next)',
  '07:14:00  📢 Announcement: the music was lowered',
  '',
  '──────── Friday 4 December 2026 ────────',
  '09:00:00  ♪ “Om Shanti” · 08:50:00–09:00:00 · played 10:00 — faded out and stopped',
  '09:00:01  ■ Stopped at 09:00 (Stop at a time) — the music fades out',
].join('\n') + '\n';

test('the log’s lines become rows; each song’s total; Excel-safe cells', () => {
  const rows = R.parseLog(LOG);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.map(r => r.event), ['Set time', 'Played', 'Played', 'Not played', 'Announcement', 'Played', 'Stopped']);
  const p = rows[1];
  assert.deepEqual([p.date, p.day, p.song, p.source, p.of, p.from, p.to, p.played, p.secs, p.length, p.note],
    ['2026-12-03', 'Thursday', 'Om Shanti', 'Schedule', 'Morning (07:00)', '07:00:05', '07:10:12', '10:07', 607, '10:07', 'played to the end']);
  assert.deepEqual([rows[2].from, rows[2].to], ['07:10:12', '07:13:00'], 'the 12-hour clock is read');
  assert.deepEqual([rows[3].source, rows[3].of, rows[3].note], ['Folder', 'Bhajans', 'Next']);
  const t = R.songTotals(rows);
  assert.deepEqual(t[0], { song: 'Om Shanti', times: 2, secs: 1207, last: '2026-12-04 09:00:00' });
  const csv = R.detailCsv(rows);
  assert.ok(csv.startsWith('﻿Date,Day,Written at,Event,Song,From,Schedule / folder,Started,Ended,Played,Played (seconds),Song length,How it ended / note\r\n'));
  assert.ok(csv.includes('," =Song, with comma",'), 'a formula-looking name gets a space; a comma: quoted');
  const tot = R.totalsCsv(rows, '2026-12');
  assert.ok(tot.startsWith('﻿BK (Pi) Player — songs played in December 2026\r\nDifferent songs,2\r\nTimes a song played,3\r\n'));
});

test('playLogMonths and GET /api/playreport.csv (the log and the songs; a month with nothing: 404; the key is needed)', async () => {
  const env = await makeApp({ listen: true });
  const log = env.app.merged.audio.ctx.logs.play;
  fs.mkdirSync(log.dir, { recursive: true });
  fs.writeFileSync(path.join(log.dir, '2026-12.txt'), LOG);
  fs.writeFileSync(path.join(log.dir, '2026-11.txt'), '');
  assert.deepEqual((await env.H.playLogMonths()).months, ['2026-12', '2026-11']);
  const key = env.app.ctx.getKey ? env.app.ctx.getKey() : env.app.cfg.get('remote').key;
  const get = (q) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: env.app.port, path: '/api/playreport.csv?' + q }, (res) => {
      const b = []; res.on('data', d => b.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(b).toString('utf8') }));
    }).on('error', reject);
  });
  let r = await get(`month=2026-12&kind=log&k=${key}`);
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/csv/);
  assert.equal(r.headers['content-disposition'], `attachment; filename*=UTF-8''${encodeURIComponent('BK (Pi) Player - Play log 2026-12.csv')}`);
  assert.ok(r.body.startsWith('﻿Date,Day'));
  r = await get(`month=2026-12&kind=songs&k=${key}`);
  assert.match(decodeURIComponent(r.headers['content-disposition']), /BK \(Pi\) Player - Play log 2026-12 - songs\.csv$/);
  assert.ok(r.body.includes('Om Shanti,2,0:20:07,1207,2026-12-04 09:00:00'));
  r = await get(`month=2026-11&k=${key}`);
  assert.equal(r.status, 404);
  r = await get(`month=2026-1&k=${key}`);
  assert.equal(r.status, 404);
  r = await get('month=2026-12');
  assert.equal(r.status, 403, 'the key is needed');
  await env.app.stop();
});
