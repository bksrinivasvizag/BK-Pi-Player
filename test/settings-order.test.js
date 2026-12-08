// Settings › the order of the sections (dragged on any screen, and on the audio player's page): kept on the Pi, the same for every device.
// (the audio player's side of it: test/profiles.test.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, tmpDir } = require('./helpers');

test('the section order is kept on the Pi, cleaned, and survives a restart', async () => {
  const root = tmpDir();
  const env = await makeApp({ root, profile: '_all' });
  assert.deepEqual((await env.H.settingsOrder()).order, []);                       // none yet: the page's own order
  const r = await env.H.settingsOrderSet({ order: ['Screen (HDMI)', ' This Pi ', 'Screen (HDMI)', 7, '', 'Storage'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.order, ['Screen (HDMI)', 'This Pi', 'Storage']);             // trimmed, no repeats, only names
  assert.deepEqual((await env.H.settingsOrder()).order, ['Screen (HDMI)', 'This Pi', 'Storage']);
  assert.equal((await env.H.settingsOrderSet({ order: Array.from({ length: 80 }, (_, i) => 'S' + i) })).order.length, 40);
  assert.equal((await env.H.settingsOrderSet({ order: 'nope' })).ok, false);       // not a list: nothing changed
  assert.equal((await env.H.settingsOrder()).order.length, 40);
  env.app.cfg.saveNow();
  await env.app.stop();
  const again = await makeApp({ root, profile: '_all' });                          // after a restart the order is still there
  assert.equal((await again.H.settingsOrder()).order[0], 'S0');
  assert.deepEqual((await again.H.settingsOrderSet({ order: [] })).order, []);     // empty: the page's own order again
  assert.deepEqual((await again.H.settingsOrder()).order, []);
  await again.app.stop();
});
