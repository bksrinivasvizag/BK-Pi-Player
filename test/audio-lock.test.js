// The operator lock (1.3.0, from the BK Audio Player; off until a PIN is set): Settings and the Scheduler need the PIN —
// requests that change them answer 403 { locked: true } without a valid unlock token (header x-bk-unlock); playing the
// music stays free. A token lasts 2 minutes after its last use; 5 wrong PINs: 30 s wait; `bk-player unlock` removes it.
// Also: the Recorder's hooks in the player (a card the Recorder records from is refused for playing; status.rec).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeApp, makeSongs, settle } = require('./audio-helpers');

function req(port, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, left: res.headers['x-bk-unlock-left'] }); });
    });
    r.on('error', reject);
    r.write(JSON.stringify(body || {})); r.end();
  });
}

async function setup() {
  const env = await makeApp({ listen: true });
  env.key = env.app.ctx.getKey();
  env.lock = env.app.merged.audio.lock;
  env.clock = Date.now(); env.lock.now = () => env.clock;
  env.q = (name, body, token) => req(env.app.port, `/api/q/${name}?k=${env.key}`, body, token ? { 'x-bk-unlock': token } : {});
  env.files = makeSongs(path.join(env.app.musicDir, 'S'), ['a__30s.mp3']);
  return env;
}

test('off: nothing is locked; on: Settings and the Scheduler need the PIN, playing the music does not', async () => {
  const env = await setup();
  const { q } = env;
  assert.deepEqual((await q('lockState')).json, { ok: true, on: false, open: true });
  assert.equal((await q('set', { what: 'leveling', value: true })).status, 200);
  let r = await q('lockSet', { newPin: '12a4' });
  assert.equal(r.json.ok, false); assert.match(r.json.error, /4 to 8 digits/);
  r = await q('lockSet', { newPin: '2468' });
  assert.equal(r.json.ok, true); assert.equal(r.json.on, true); assert.ok(r.json.token, 'the page that set it stays open');
  const saved = env.app.cfg.get('operatorLock');
  assert.equal(saved.on, true); // only a salted hash is kept, nothing else (not "the text has no 2468 in it": a random hash has those digits once in 700 runs)
  assert.deepEqual(Object.keys(saved).sort(), ['hash', 'on', 'salt']); assert.match(saved.salt, /^[0-9a-f]{32}$/);
  assert.equal(saved.hash, require('crypto').scryptSync('2468', saved.salt, 32).toString('hex'), 'only a hash is kept');
  await q('lockNow', {}, r.json.token);
  // locked: Settings and the Scheduler
  for (const [name, body] of [['set', { what: 'leveling', value: false }], ['set', { what: 'trimSilence', value: true }], ['longCut', { on: true }], ['scheduleSave', { item: {} }],
    ['scheduleDelete', { id: 'x' }], ['soonSkip', { key: 'x' }], ['announceSet', { on: true }], ['setDevice', { which: 'out', id: 'default' }], ['folderDefaults', { opts: { count: 3 } }], ['recSettings', { format: 'wav' }],
    ['recSettings', { gain: 120, folder: '/x' }]]) {
    r = await q(name, body);
    assert.equal(r.status, 403, `${name} ${JSON.stringify(body)}`);
    assert.deepEqual(r.json, { ok: false, locked: true, error: 'Locked — enter the PIN' });
  }
  // free: playing the music, the queue, the Timeline, Stop at…, the announcement button itself
  for (const [name, body] of [['set', { what: 'volume', value: 40 }], ['set', { what: 'shuffle', value: true }], ['set', { what: 'sleep', value: '0' }], ['add', { paths: env.files }],
    ['queue', {}], ['timeline', {}], ['stopAtList', {}], ['announce', {}], ['schedules', {}], ['lockState', {}], ['settings', {}],
    // (only reading the folder defaults, as the page does at start; the Recorder's volume slider; the Between songs button)
    ['folderDefaults', {}], ['recSettings', { gain: 120 }], ['set', { what: 'transition', value: 'gap5' }]]) {
    assert.equal((await q(name, body)).status, 200, name);
  }
  assert.deepEqual((await q('lockState')).json, { ok: true, on: true, open: false });
  await env.app.stop();
});

test('the PIN opens it for 2 minutes after the last use; wrong PINs; change it; turn it off; lockNow', async () => {
  const env = await setup();
  const { q } = env;
  await q('lockSet', { newPin: '13579' });
  let r = await q('lockUnlock', { pin: '1111' });
  assert.equal(r.json.ok, false); assert.equal(r.json.error, 'Wrong PIN');
  r = await q('lockUnlock', { pin: '13579' });
  assert.equal(r.json.ok, true);
  const tok = r.json.token;
  assert.equal(r.json.until, env.clock + 120000);
  assert.equal((await q('set', { what: 'leveling', value: true }, tok)).status, 200);
  assert.equal((await q('lockState', {}, tok)).json.open, true);
  // each answer says how long the page's token is still good (the padlock follows it): only locked requests and lockKeep renew it
  env.clock += 30000;
  assert.equal((await q('queue', {}, tok)).left, '90000', 'reading the queue does not renew it');
  assert.equal((await q('lockState', {}, tok)).json.left, 90000);
  assert.equal((await q('set', { what: 'leveling', value: true }, tok)).left, '120000', 'a change of Settings does');
  assert.equal((await q('queue', {})).left, undefined, 'no token: no header');
  // kept alive by use (and lockKeep); 2 minutes without: locked again
  env.clock += 100000; assert.equal((await q('lockKeep', {}, tok)).json.open, true);
  env.clock += 100000; assert.equal((await q('longCut', { on: false }, tok)).status, 200, 'still open: it was used 100 s ago');
  env.clock += 121000;
  assert.equal((await q('longCut', { on: false }, tok)).status, 403);
  assert.equal((await q('lockState', {}, tok)).json.open, false);
  // five wrong PINs: 30 s before the next try
  for (let i = 0; i < 4; i++) assert.equal((await q('lockUnlock', { pin: '0000' })).json.error, 'Wrong PIN');
  r = await q('lockUnlock', { pin: '0000' });
  assert.match(r.json.error, /five wrong tries: wait 30 s/);
  r = await q('lockUnlock', { pin: '13579' });
  assert.equal(r.json.ok, false); assert.match(r.json.error, /^Too many wrong tries — wait \d+ s$/);
  env.clock += 31000;
  const t2 = (await q('lockUnlock', { pin: '13579' })).json.token;
  assert.ok(t2);
  // change the PIN: with a valid token (or the PIN)
  assert.equal((await q('lockSet', { newPin: '2222' })).json.ok, false, 'not without the PIN');
  r = await q('lockSet', { newPin: '2222' }, t2);
  assert.equal(r.json.ok, true); assert.match(r.json.msg, /changed/);
  await q('lockNow', {}, t2);
  assert.equal((await q('lockState', {}, t2)).json.open, false, 'lockNow ends the token');
  assert.equal((await q('lockSet', { off: true, pin: '13579' })).json.ok, false, 'the old PIN no longer works');
  r = await q('lockSet', { off: true, pin: '2222' });
  assert.equal(r.json.ok, true); assert.equal(r.json.on, false);
  assert.equal((await q('set', { what: 'leveling', value: false })).status, 200, 'off: free again');
  await env.app.stop();
});

test('more names can be locked (the Recorder’s own settings); `--unlock` removes the operator lock from the settings file', async () => {
  const env = await setup();
  const { q } = env;
  env.lock.addLocked(['stopAtSave']);
  await q('lockSet', { newPin: '9999' });
  assert.equal((await q('stopAtSave', { item: { time: '07:00' } })).status, 403);
  await env.app.stop();
  // the settings file of that app: the lock is removed by `node server/index.js --unlock --data …`
  const dataDir = path.join(env.root, 'data');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'index.js'), '--unlock', '--data', dataDir], { encoding: 'utf8' });
  assert.match(out, /operator lock of the audio player .* is removed/);
  const { Config } = require('../server/config');
  const c = new Config(dataDir); c.load();
  assert.deepEqual(c.get('audio.operatorLock'), { on: false });
});

test('the Recorder’s hooks: a card it records from is refused for playing; its state is in the status', async () => {
  const env = await setup();
  const { P, H } = env;
  P.devList = [{ id: 'hw:CARD=One,DEV=0', label: 'USB One' }, { id: 'hw:CARD=Two,DEV=0', label: 'USB Two' }];
  P.cardBusy = (id) => (id === 'hw:CARD=Two,DEV=0' ? 'The Recorder records from “USB Two” — choose another sound card for the music' : null);
  P.recState = () => ({ on: true, secs: 12 });
  const toasts = []; P.on('toast', t => toasts.push(t));
  let r = await H.setDevice({ which: 'out', id: 'hw:CARD=Two,DEV=0' });
  assert.equal(r.ok, false); assert.match(r.error, /Recorder records from/);
  assert.equal(toasts.pop().error, true);
  assert.notEqual(P.S.outputDeviceId, 'hw:CARD=Two,DEV=0');
  r = await H.setDevice({ which: 'out', id: 'hw:CARD=One,DEV=0' });
  assert.equal(r.ok, true); assert.equal(P.S.outputDeviceId, 'hw:CARD=One,DEV=0');
  // (pre-listen is not the Recorder's business here)
  assert.equal((await H.setDevice({ which: 'cue', id: 'hw:CARD=Two,DEV=0' })).ok, true);
  // a route to a busy card is not taken (the saved card came back while the Recorder uses it)
  P.sinkNow.out = null;
  await P.route('out', 'hw:CARD=Two,DEV=0');
  assert.equal(P.sinkNow.out, null);
  assert.deepEqual(P.state().rec, { on: true, secs: 12 });
  P.recState = null;
  assert.equal('rec' in P.state(), false);
  await settle();
  await env.app.stop();
});
