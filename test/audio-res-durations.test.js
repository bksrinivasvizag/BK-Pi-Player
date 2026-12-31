// Song lengths in the Songs list (1.3.1, from the BK Audio Player 1.5.22; Settings › Show / hide, off unless switched on):
// the page asks for the songs on screen (durWant) — the Pi answers the lengths it knows and reads the others one at a time,
// after the queue's songs; a newer list replaces the older one; the lengths come to the pages as 'dur' events and are kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Durations } = require('../server/audio/media');
const { tmpDir, makeSongs, settle, wait, makeApp } = require('./audio-helpers');

// a pretend ffprobe: every file lasts 100 s; each read waits until the test lets it finish
// (each read starts after a real look at the file on disk, so the test waits for the reads it expects, not for a set number of ticks)
function slowProbe() {
  const calls = [], waiting = [];
  const probe = (p) => new Promise((resolve) => { calls.push(p); waiting.push(() => resolve(100)); });
  const reads = async (n) => { for (let i = 0; i < 300 && calls.length < n; i++) await wait(5); await settle(10); };
  return { probe, calls, reads, next: async (n) => { const f = waiting.shift(); if (f) f(); if (n) await reads(n); else await settle(10); } };
}

test('Durations.wantLater: after the queue\'s songs, one at a time; a newer list replaces the older one', async () => {
  const dir = tmpDir('bkdur');
  const files = makeSongs(dir, ['q1.mp3', 'q2.mp3', 'l1.mp3', 'l2.mp3', 'l3.mp3', 'l4.mp3']);
  const [q1, q2, l1, l2, l3, l4] = files;
  const pr = slowProbe();
  const D = new Durations(path.join(dir, 'durations.json'), { probe: pr.probe });
  const changes = [];
  D.onChange = (p, s, list) => changes.push([path.basename(p), s, list]);
  D.want([q1, q2]);
  D.wantLater([l1, l2, q1]);                         // (a song the queue waits for is not asked twice)
  await pr.reads(2);
  assert.deepEqual(pr.calls.map(p => path.basename(p)), ['q1.mp3', 'q2.mp3'], 'the queue\'s songs first, two at a time');
  await pr.next(); await pr.next(3);
  assert.deepEqual(pr.calls.map(p => path.basename(p)), ['q1.mp3', 'q2.mp3', 'l1.mp3'], 'then the list\'s, one at a time');
  // the list scrolled: l2 is gone, l3 and l4 are on screen now
  D.wantLater([l3, l4, l1]);
  await pr.next(4);                                    // l1 done
  assert.equal(pr.calls.length, 4); assert.equal(path.basename(pr.calls[3]), 'l3.mp3', 'l2 (scrolled away) is never read');
  await pr.next(5); await pr.next();
  assert.deepEqual(pr.calls.map(p => path.basename(p)), ['q1.mp3', 'q2.mp3', 'l1.mp3', 'l3.mp3', 'l4.mp3']);
  assert.deepEqual(changes, [['q1.mp3', 100, false], ['q2.mp3', 100, false], ['l1.mp3', 100, true], ['l3.mp3', 100, true], ['l4.mp3', 100, true]]);
  // a queue song asked while a list song is read: it does not wait for the list
  const [q3, l5] = makeSongs(dir, ['q3.mp3', 'l5.mp3']);
  D.wantLater([l5]); await pr.reads(6);
  assert.equal(path.basename(pr.calls[5]), 'l5.mp3');
  D.want([q3]); await pr.reads(7);
  assert.equal(path.basename(pr.calls[6]), 'q3.mp3', 'the queue\'s song starts at once');
  await pr.next(); await pr.next();
  // known lengths are not read again; YouTube addresses never
  const n = pr.calls.length;
  D.wantLater([l1, 'https://www.youtube.com/watch?v=abcdefghijk']); await wait(50); await settle(10);
  assert.equal(pr.calls.length, n);
  // kept for the next start
  D.save();
  assert.equal(new Durations(path.join(dir, 'durations.json')).get(l3), 100);
});

test('durWant: the known lengths at once, the others read and sent as \'dur\' — library songs only; the queue is not read again for them', async () => {
  const env = await makeApp();
  const dir = path.join(env.app.musicDir, 'Lib');
  const [a, b, c, d] = makeSongs(dir, ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']);
  await env.H.folderAdd({ path: dir }); await wait(200); await settle();
  const P = env.P;
  let reads = 0;
  P.durations.probe = async () => { reads++; return 200; };
  P.durations.set(a, 61);
  const events = [];
  P.on('dur', (x) => events.push(x));
  const qv = P.ver.queue;
  const outside = path.join(tmpDir('bkout'), 'x.mp3'); fs.writeFileSync(outside, 'x');
  const r = await env.H.durWant({ paths: [a, b, c, outside, 42] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.known, { [a]: 61 }, 'the length it knows, at once');
  for (let i = 0; i < 40 && events.length < 2; i++) await wait(10);
  assert.deepEqual(events.map(e => [path.basename(e.p), e.s]), [['b.mp3', 200], ['c.mp3', 200]], 'the others as \'dur\' events');
  assert.equal(reads, 2, 'a file outside the library is never read');
  assert.equal(P.ver.queue, qv, 'the pages do not read the queue again for songs that are not in it');
  // a song that is in the queue too: its length also makes the queue's pages read it again
  // (the queue asks for its length itself: that read is over first, or it answers in between and there is no event)
  await env.H.add({ paths: [d] }); for (let i = 0; i < 300 && !(P.durations.get(d) && !P.durations.running); i++) await wait(10);
  assert.equal(P.durations.get(d), 200); await settle();
  P.durations.queue = []; P.durations.map.delete(d);               // (as if the queue had not asked yet)
  const qv2 = P.ver.queue;
  await env.H.durWant({ paths: [d] });
  for (let i = 0; i < 40 && !events.some(e => e.p === d); i++) await wait(10);
  assert.ok(events.some(e => e.p === d)); assert.ok(P.ver.queue > qv2, 'in the queue: the queue is read again');
  await env.app.stop();
});

test('durWant over HTTP sends no state push; the \'dur\' event reaches the pages', async () => {
  const env = await makeApp({ listen: true });
  const dir = path.join(env.app.musicDir, 'Lib2');
  const [a] = makeSongs(dir, ['a.mp3']);
  await env.H.folderAdd({ path: dir }); await wait(200); await settle();
  env.P.durations.probe = async () => 150;
  const http = require('http');
  const key = env.app.ctx.getKey();
  const got = new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port: env.app.port, path: `/api/events?k=${key}` }, (res) => {
      let buf = '';
      res.on('data', (x) => { buf += x; const m = buf.match(/event: dur\ndata: (.*)\n\n/); if (m) { r.destroy(); resolve(JSON.parse(m[1])); } });
    });
    r.on('error', () => {});
  });
  await wait(100);
  const body = JSON.stringify({ paths: [a] });
  await new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: env.app.port, method: 'POST', path: `/api/q/durWant?k=${key}`, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => { res.resume(); res.on('end', resolve); });
    r.end(body);
  });
  const ev = await got;
  assert.equal(ev.p, a); assert.equal(ev.s, 150);
  await env.app.stop();
});
