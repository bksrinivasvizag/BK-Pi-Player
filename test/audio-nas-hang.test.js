// A NAS that hangs (its connection broke when the Pi's address changed): no pile of waiting looks, the helper
// is asked to reconnect after 45 s, and the page's own files still load.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { Storage } = require('../server/storage');
const { makeApp, tmpDir } = require('./audio-helpers');

test('a NAS that hangs: one waiting look at a time; after 45 s the helper reconnects it (once in 3 min)', async () => {
  const dir = tmpDir();
  const calls = [];
  const st = new Storage({ cfg: { get: (k, d) => (k === 'nas' ? [{ id: 'nabcd', name: 'music', path: path.join(dir, 'nas', 'music') }] : d) },
    musicDir: dir, linux: true, run: async (args) => { calls.push(args); return { code: 0 }; } });
  // the NAS hangs: a look that never answers
  const fsp = require('fs').promises; const real = fsp.readdir; let looks = 0;
  fsp.readdir = (p) => (String(p).includes('nas') ? (looks++, new Promise(() => {})) : real(p));
  try {
    const n = st.nas()[0];
    const t0 = Date.now();
    st.nasStatus(n); st.nasStatus(n); st.nasStatus(n);
    assert.equal(looks, 1, 'one waiting look, not three');
    st.looking.get('nabcd').since = t0 - 50000;          // as if it had hung for 50 s
    st.nasStatus(n);
    assert.deepEqual(calls, [['nas-reconnect']]);
    st.nasStatus(n);
    assert.equal(calls.length, 1, 'not again within 3 minutes');
  } finally { fsp.readdir = real; }
});

test('the page\'s own files load even while every file thread waits on a NAS', async () => {
  const env = await makeApp({ listen: true });
  const base = `http://127.0.0.1:${env.app.port}`;
  // block the file threads (as a hanging NAS would): promises reads that never finish
  const fsp = require('fs').promises; const real = fsp.readFile, realStat = fsp.stat;
  fsp.readFile = () => new Promise(() => {}); fsp.stat = () => new Promise(() => {});
  try {
    for (const p of ['/', '/app.js', '/app.css', '/icon.png']) {
      const r = await fetch(base + p, { signal: AbortSignal.timeout(3000) });
      assert.equal(r.status, 200, p);
    }
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'web', 'index.html')));
  } finally { fsp.readFile = real; fsp.stat = realStat; await env.app.stop(); }
});
