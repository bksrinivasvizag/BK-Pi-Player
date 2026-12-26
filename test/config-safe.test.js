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

test('only the player\'s own user may read the settings: the file, its copy, one set aside — also those an older version wrote', () => {
  const dir = tmpDir('cfg');
  const file = path.join(dir, 'config.json');
  // as an older version left them: readable by everybody
  for (const f of [file, file + '.bak', file + '.damaged-1766000000000', file + '.tmp']) fs.writeFileSync(f, '{"a":1}', { mode: 0o644 });
  fs.writeFileSync(path.join(dir, 'other.json'), '{}', { mode: 0o644 });
  // (Windows has no such rights: there the calls themselves are looked at)
  const set = {}, opened = [], real = { chmod: fs.chmodSync, open: fs.openSync };
  fs.chmodSync = (f, m) => { set[path.basename(f)] = m; return real.chmod(f, m); };
  fs.openSync = (f, how, m) => { if (how === 'w') opened.push([path.basename(f), m]); return real.open(f, how, m); };
  try {
    const c = new Config(dir); c.load();
    assert.deepEqual(set, { 'config.json': 0o600, 'config.json.bak': 0o600, 'config.json.damaged-1766000000000': 0o600, 'config.json.tmp': 0o600 }, 'and nothing else in the folder');
    delete set['config.json.bak'];
    c.set({ a: 2 }); c.saveNow();
    assert.deepEqual(opened, [['config.json.tmp', 0o600]], 'private from its first moment');
    assert.equal(set['config.json.bak'], 0o600, 'the new copy too');
  } finally { fs.chmodSync = real.chmod; fs.openSync = real.open; }
  if (process.platform !== 'win32') for (const f of ['config.json', 'config.json.bak']) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });
});

test('settings that belong to another user (copied from another Pi) are not taken for damaged: said, and nothing is changed', () => {
  const dir = tmpDir('cfg'), file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{"a":1}'); fs.writeFileSync(file + '.bak', '{"a":0}');
  const real = fs.readFileSync;
  fs.readFileSync = (f, ...a) => { if (f === file) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return real(f, ...a); };
  const c = new Config(dir);
  try { assert.throws(() => c.load(), /belongs to another user of the Pi\. Run:  sudo chown bkplayer: /); } finally { fs.readFileSync = real; }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'config.json.bak'], 'nothing set aside');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}');
});
