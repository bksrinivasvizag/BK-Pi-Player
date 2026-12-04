const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp } = require('./helpers');

test('save folders persist across restart and receive new TV uploads', async () => {
  const first = await makeApp();
  first.app.system.restartPlayer = () => ({ ok: true });
  const before = first.H.localPaths().paths;
  const pictures = path.join(before.video, 'Daily pictures');
  const slides = path.join(before.video, 'Slides');
  const headers = { 'X-Key': first.app.ctx.getKey(), 'Content-Type': 'application/json' };
  const save = async edits => (await fetch(`http://127.0.0.1:${first.app.port}/api/q/saveLocalPaths`, {
    method: 'POST', headers, body: JSON.stringify({ edits }),
  })).json();
  assert.equal((await save({ pictures, loops: first.root })).ok, false);
  assert.equal(first.H.localPaths().paths.pictures, before.pictures);
  assert.equal((await save({ pictures, slides })).ok, true);
  await first.app.stop();

  const next = await makeApp({ root: first.root });
  assert.equal(next.tv.folder, pictures);
  assert.equal(next.tv.musicFolder, path.join(slides, 'Music'));
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24)]);
  const url = `http://127.0.0.1:${next.app.port}/api/tvupload?name=test.jpg&date=custom`;
  const uploaded = await (await fetch(url, { method: 'POST', headers, body: jpg })).json();
  assert.equal(uploaded.ok, true, uploaded.error);
  assert.deepEqual(fs.readFileSync(path.join(pictures, uploaded.name)), jpg);
});
