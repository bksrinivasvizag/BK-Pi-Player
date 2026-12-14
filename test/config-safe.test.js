// The settings file after a power cut (1.3.0, from the BK Audio Player): written to a .tmp file, flushed, then put in
// place; the last good file is kept as config.json.bak (at most every 10 minutes); a damaged file is set aside and the
// .bak copy is used; a missing file: the .bak copy, if there is one. (The video and audio players share this file.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Config } = require('../server/config');
const { tmpDir } = require('./helpers');

const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('saved: no .tmp left; the file before it becomes the .bak (not more often than every 10 minutes)', () => {
  const dir = tmpDir('cfg');
  const c = new Config(dir); c.load();
  assert.equal(c.note, null, 'the first start: nothing to say');
  c.set({ a: 1 }); c.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), { a: 1 });
  assert.equal(fs.existsSync(path.join(dir, 'config.json.tmp')), false);
  assert.equal(fs.existsSync(path.join(dir, 'config.json.bak')), false, 'there was no file before it');
  const c2 = new Config(dir); c2.load();
  assert.deepEqual(c2.data, { a: 1 });
  c2.set({ a: 2 }); c2.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json.bak'), 'utf8')), { a: 1 }, 'the good file read at start-up');
  c2.set({ a: 3 }); c2.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json.bak'), 'utf8')), { a: 1 }, 'not renewed within 10 minutes');
  c2.bakAt -= 601000;
  c2.set({ a: 4 }); c2.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json.bak'), 'utf8')), { a: 3 });
  // a restore from a backup is written the same way
  c2.replaceAndFreeze({ b: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), { b: 1 });
  c2.set({ b: 2 }); c2.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), { b: 1 }, 'frozen after a restore');
});

test('a damaged file is set aside and the .bak copy is used; no copy: empty settings; a missing file: the copy', () => quiet(() => {
  const dir = tmpDir('cfg');
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file + '.bak', JSON.stringify({ remote: { key: 'k1' } }));
  fs.writeFileSync(file, '{"remote": {"ke');            // half written (a power cut)
  let c = new Config(dir); c.load();
  assert.deepEqual(c.data, { remote: { key: 'k1' } });
  assert.equal(c.note.how, 'bak'); assert.ok(c.note.from > 0);
  assert.ok(c.note.aside && fs.readFileSync(c.note.aside, 'utf8') === '{"remote": {"ke', 'the damaged file is kept');
  assert.equal(fs.existsSync(file), false, 'set aside, not left to be read again');
  c.saveNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { remote: { key: 'k1' } });
  // not settings at all (an array, null): the same
  fs.writeFileSync(file, '[1,2]');
  c = new Config(dir); c.load();
  assert.equal(c.note.how, 'bak');
  // no good copy either
  fs.writeFileSync(file, '\0\0\0');
  fs.writeFileSync(file + '.bak', 'nope');
  c = new Config(dir); c.load();
  assert.deepEqual(c.data, {}); assert.equal(c.note.how, 'lost');
  // the file is gone: the copy
  fs.writeFileSync(file + '.bak', JSON.stringify({ x: 1 }));
  fs.rmSync(file, { force: true });
  c = new Config(dir); c.load();
  assert.deepEqual(c.data, { x: 1 }); assert.equal(c.note.how, 'missing');
}));
