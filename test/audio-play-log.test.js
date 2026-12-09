// The Play log and the Schedule log (server/audio/play-log.js): plain text files, one per month, a header for each day,
// the time before each line; the last lines for the page; old months removed after 24 months.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./audio-helpers');
const { PlayLog, ScheduleLog, makeLogs, len, KEEP_MONTHS } = require('../server/audio/play-log');

let now = new Date(2026, 10, 26, 9, 5, 7);                    // Thu 26 Nov 2026, 09:05:07
const clock = () => now;
const at = (y, mo, d, h = 9, mi = 0, s = 0) => { now = new Date(y, mo - 1, d, h, mi, s); };
const read = (f) => fs.readFileSync(f, 'utf8');

test('a line gets the time before it; the first line of a day gets a day header; a file per month', async () => {
  const dir = path.join(tmpDir(), 'Play log');
  const log = new PlayLog(dir, clock);
  at(2026, 11, 26, 9, 5, 7);
  await log.write('▶ Om Shanti — 3:48');
  at(2026, 11, 26, 9, 9, 0);
  await log.write(['■ End of the queue', '   (two lines in one go)']);
  const f = path.join(dir, '2026-11.txt');
  assert.equal(log.file(), f);
  assert.equal(read(f), '──────── Thursday 26 November 2026 ────────\n09:05:07  ▶ Om Shanti — 3:48\n09:09:00  ■ End of the queue\n09:09:00     (two lines in one go)\n');
  // the next day: a blank line, then its header
  at(2026, 11, 27, 6, 30, 0);
  await log.write('▶ Morning murli');
  assert.match(read(f), /\n\n──────── Friday 27 November 2026 ────────\n06:30:00  ▶ Morning murli\n$/);
  // a new month: a new file with its own header
  at(2026, 12, 1, 0, 1, 2);
  await log.write('▶ December');
  assert.equal(read(path.join(dir, '2026-12.txt')), '──────── Tuesday 1 December 2026 ────────\n00:01:02  ▶ December\n');
});

test('line breaks inside a line are flattened; empty lines are ignored; a restart does not repeat the day header', async () => {
  const dir = path.join(tmpDir(), 'Schedule log');
  at(2026, 11, 26, 10, 0, 0);
  const a = new PlayLog(dir, clock);
  await a.write(['one\r\ntwo', '', null, undefined]);
  await a.write([]);
  const f = a.file();
  assert.equal(read(f).split('\n').filter(Boolean).length, 2, 'header + one line');
  assert.match(read(f), /10:00:00  one two\n/);
  // the player restarts the same day: it reads the last header from the file
  at(2026, 11, 26, 10, 30, 0);
  const b = new PlayLog(dir, clock);
  await b.write('after the restart');
  assert.equal((read(f).match(/────────/g) || []).length, 2, 'one header (two bars)');
  assert.match(read(f), /10:30:00  after the restart\n$/);
});

test('recent: this month and the month before, oldest first, the last N lines', async () => {
  const dir = path.join(tmpDir(), 'Play log');
  const log = new PlayLog(dir, clock);
  at(2026, 10, 30, 12, 0, 0); await log.write('october line');
  at(2026, 11, 2, 12, 0, 0); await log.write(['n1', 'n2', 'n3']);
  const all = await log.recent();
  assert.deepEqual(all.filter(l => /line|n\d/.test(l)).map(l => l.slice(10)), ['october line', 'n1', 'n2', 'n3']);
  assert.equal(all[0].startsWith('────────'), true, 'it starts with the October day header');
  assert.deepEqual((await log.recent(2)).map(l => l.slice(10)), ['n2', 'n3']);
  // a month more than one back is not in it
  at(2027, 1, 5, 12, 0, 0);
  assert.deepEqual((await log.recent()).filter(l => /october line/.test(l)), [], 'October is two months back from January');
  // a folder that is not there yet: nothing, no error
  assert.deepEqual(await new PlayLog(path.join(tmpDir(), 'nope'), clock).recent(), []);
});

test('files older than 24 months are removed; the newer ones and other files stay', async () => {
  const dir = path.join(tmpDir(), 'Play log');
  fs.mkdirSync(dir, { recursive: true });
  const put = (n) => fs.writeFileSync(path.join(dir, n), 'x');
  at(2026, 11, 26);
  assert.equal(KEEP_MONTHS, 24);
  for (const n of ['2024-09.txt', '2024-10.txt', '2024-11.txt', '2025-01.txt', '2026-11.txt', 'notes.txt', '2024-10.bak']) put(n);
  await new PlayLog(dir, clock).prune();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2024-10.bak', '2024-11.txt', '2025-01.txt', '2026-11.txt', 'notes.txt'], 'before November 2024 is gone');
});

test('makeLogs: the Play log and the Schedule log in the player\'s data folder (old files pruned at once)', async () => {
  const data = tmpDir();
  fs.mkdirSync(path.join(data, 'Play log'), { recursive: true });
  fs.writeFileSync(path.join(data, 'Play log', '2020-01.txt'), 'old');
  at(2026, 11, 26, 8, 0, 0);
  const { play, sched } = makeLogs(data, clock);
  assert.ok(play instanceof PlayLog && sched instanceof ScheduleLog);
  assert.deepEqual([path.basename(play.dir), path.basename(sched.dir)], ['Play log', 'Schedule log']);
  await new Promise(r => setTimeout(r, 50));
  assert.ok(!fs.existsSync(path.join(data, 'Play log', '2020-01.txt')), 'pruned');
  await play.write('p'); await sched.write('s');
  assert.match(read(path.join(data, 'Play log', '2026-11.txt')), /08:00:00  p\n$/);
  assert.match(read(path.join(data, 'Schedule log', '2026-11.txt')), /08:00:00  s\n$/);
});

test('len: 3:48 and 1:02:05', () => {
  assert.deepEqual([len(228), len(3725), len(0), len(59.6), len(-5), len('x')], ['3:48', '1:02:05', '0:00', '1:00', '0:00', '0:00']);
});
