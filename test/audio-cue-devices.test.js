// Pre-listen on the second card, and sound cards that are unplugged / plugged in again.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeApp, makeSongs, settle } = require('./audio-helpers');
const { pickDevices } = require('../server/audio/player');

async function setup() {
  const env = await makeApp();
  env.files = makeSongs(path.join(env.root, 'music', 'S'), ['a__60s.mp3', 'b__60s.mp3', 'c__60s.mp3']);
  await env.H.add({ paths: env.files });
  return env;
}

test('pre-listen plays on the cue engine, then goes to the main player from the same point', async () => {
  const env = await setup();
  const { P, H, cue, main } = env;
  await H.setDevice({ which: 'cue', id: 'mock/headphones' });
  assert.equal(cue.want.device, 'mock/headphones');
  const r = await H.cue({ act: 'start', id: P.entryId(P.S.queue[1]) });
  assert.equal(r.ok, true);
  assert.equal(cue.basename, 'b__60s.mp3');
  assert.equal(P.state().cue.playing, true);
  cue.advance(20);
  await H.cue({ act: 'back' }); assert.ok(Math.abs(cue.state.position - 10) < 0.2);
  await H.cue({ act: 'volume', v: 50 }); assert.equal(cue.want.volume, 0.25);
  await H.cue({ act: 'toMain' }); await settle();
  assert.equal(P.state().cue, null);
  assert.equal(main.basename, 'b__60s.mp3');
  assert.ok(Math.abs(main.loads.at(-1).startAt - 10) < 0.2);
  await env.app.stop();
});

test('pre-listen turned off: what is in it closes, its sound engine stops, requests are refused; on again works; kept after a restart', async () => {
  const env = await setup();
  const { P, H, cue } = env;
  const calls = [];
  const start = cue.start.bind(cue), quit = cue.quit.bind(cue);
  cue.start = async () => { calls.push('start'); return start(); };
  cue.quit = async () => { calls.push('quit'); return quit(); };
  assert.equal(P.state().cueOn, true);
  await H.setDevice({ which: 'cue', id: 'mock/headphones' });
  await H.cue({ act: 'start', id: P.entryId(P.S.queue[1]) });
  assert.equal(P.state().cue.playing, true);
  let r = await H.set({ what: 'cueOn', value: false }); await settle();
  assert.match(r.msg, /Pre-listen off/);
  assert.deepEqual(calls, ['quit']);
  assert.equal(P.state().cue, null, 'what was in pre-listen closed');
  assert.equal(P.state().cueOn, false);
  assert.equal(P.state().cueMissing, false);
  assert.equal((await H.settings()).cueOn, false);
  r = await H.cue({ act: 'start', id: P.entryId(P.S.queue[0]) });
  assert.match(r.error, /Pre-listen is turned off/);
  assert.equal((await H.cue({ act: 'next' })).ok, false);
  assert.equal((await H.testSound({ which: 'cue' })).ok, false);
  // its card is not looked for while off: no "not connected" message when it goes
  cue.devices = []; env.main.devices = env.main.devices.filter(d => d.name !== 'mock/headphones');
  await P.refreshDevices(); assert.equal(P.state().cueMissing, false);
  // saved: a restart keeps it off, and its sound engine doesn't start
  P.saveNow(); env.app.cfg.saveNow(); assert.equal(env.app.cfg.get('cueOn'), false);
  const again = await makeApp({ root: env.root });
  assert.equal(again.P.S.cueOn, false);
  await again.app.stop();
  // on again (the headphones plugged in again)
  env.main.devices.push({ name: 'mock/headphones', description: 'Mock headphones' });
  await P.refreshDevices();
  await H.set({ what: 'cueOn', value: true }); await settle();
  assert.deepEqual(calls, ['quit', 'start']);
  assert.equal(P.state().cueOn, true);
  r = await H.cue({ act: 'start', id: P.entryId(P.S.queue[0]) });
  assert.equal(r.ok, true, r.error);
  assert.equal(cue.basename, 'a__60s.mp3');
  assert.equal(cue.want.device, 'mock/headphones', 'back on its saved card');
  await env.app.stop();
});

test('pre-listen "next" takes the song after the pre-listened one; stop goes back to the start', async () => {
  const env = await setup();
  const { P, H, cue } = env;
  await H.cue({ act: 'start', id: P.entryId(P.S.queue[0]) });
  await H.cue({ act: 'next' }); await settle();
  assert.equal(P.cueTrack.name, 'b__60s');
  cue.advance(5);
  await H.cue({ act: 'stop' });
  assert.equal(P.state().cue.position, 0);
  assert.equal(P.state().cue.playing, false);
  await H.cue({ act: 'play' }); await settle();
  assert.equal(P.state().cue.playing, true);
  await env.app.stop();
});

test('main card unplugged: plays on the default card for now, moves back by itself', async () => {
  const env = await setup();
  const { P, H, main } = env;
  await H.setDevice({ which: 'out', id: 'mock/speakers' });
  assert.equal(main.want.device, 'mock/speakers');
  main.devices = main.devices.filter(d => d.name !== 'mock/speakers');
  await P.refreshDevices();
  assert.equal(P.state().outMissing, true);
  assert.equal(main.want.device, 'auto');
  main.devices.push({ name: 'mock/speakers', description: 'Mock speakers (USB DAC)' });
  await P.refreshDevices();
  assert.equal(P.state().outMissing, false);
  assert.equal(main.want.device, 'mock/speakers');
  await env.app.stop();
});

test('pre-listen card unplugged: pre-listen stops and never moves to another card', async () => {
  const env = await setup();
  const { P, H, main, cue } = env;
  await H.setDevice({ which: 'cue', id: 'mock/headphones' });
  await H.cue({ act: 'start', id: P.entryId(P.S.queue[0]) });
  main.devices = main.devices.filter(d => d.name !== 'mock/headphones');
  await P.refreshDevices();
  assert.equal(P.state().cueMissing, true);
  assert.equal(P.state().cue.playing, false);
  assert.equal(cue.want.device, 'mock/headphones', 'not moved to the speakers');
  const r = await H.cue({ act: 'play' });
  assert.equal(r.ok, false);
  await env.app.stop();
});

test('ALSA device list (as mpv gave it on a real Pi 5): one entry per card, the card\'s "default" device, short names', () => {
  const list = pickDevices([
    { name: 'auto', description: 'Autoselect device' },
    { name: 'alsa', description: 'Default (alsa)' },
    { name: 'alsa/plughw:CARD=vc4hdmi0,DEV=0', description: 'vc4-hdmi-0, MAI PCM i2s-hifi-0/Hardware device with all software conversions' },
    { name: 'alsa/default:CARD=vc4hdmi0', description: 'vc4-hdmi-0, MAI PCM i2s-hifi-0/Default Audio Device' },
    { name: 'alsa/sysdefault:CARD=vc4hdmi0', description: 'vc4-hdmi-0, MAI PCM i2s-hifi-0/Default Audio Device' },
    { name: 'alsa/hdmi:CARD=vc4hdmi0,DEV=0', description: 'vc4-hdmi-0, MAI PCM i2s-hifi-0/HDMI Audio Output' },
    { name: 'alsa/plughw:CARD=vc4hdmi1,DEV=0', description: 'vc4-hdmi-1, MAI PCM i2s-hifi-0/Hardware device with all software conversions' },
    { name: 'alsa/default:CARD=vc4hdmi1', description: 'vc4-hdmi-1, MAI PCM i2s-hifi-0/Default Audio Device' },
    { name: 'alsa/hdmi:CARD=vc4hdmi1,DEV=0', description: 'vc4-hdmi-1, MAI PCM i2s-hifi-0/HDMI Audio Output' },
    { name: 'alsa/plughw:CARD=Audio,DEV=0', description: 'KT USB Audio, USB Audio/Hardware device with all software conversions' },
    { name: 'alsa/default:CARD=Audio', description: 'KT USB Audio, USB Audio/Default Audio Device' },
    { name: 'alsa/sysdefault:CARD=Audio', description: 'KT USB Audio, USB Audio/Default Audio Device' },
  ]);
  assert.deepEqual(list, [
    { id: 'alsa/default:CARD=vc4hdmi0', label: 'HDMI 0' },
    { id: 'alsa/default:CARD=vc4hdmi1', label: 'HDMI 1' },
    { id: 'alsa/default:CARD=Audio', label: 'KT USB Audio' },
  ]);
});

test('a card saved under its old device name (plughw:) is found again as default: and keeps playing there', async () => {
  const env = await makeApp({ config: { outputDeviceId: 'alsa/plughw:CARD=Audio,DEV=0', outputDeviceName: 'KT USB Audio — USB Audio/Hardware device with all software conversions' }, start: false });
  env.main.devices = [{ name: 'auto', description: 'Autoselect device' }, { name: 'alsa/default:CARD=Audio', description: 'KT USB Audio, USB Audio/Default Audio Device' }];
  await env.P.init();
  assert.equal(env.P.state().outMissing, false);
  assert.equal(env.main.want.device, 'alsa/default:CARD=Audio');
  assert.equal(env.P.S.outputDeviceId, 'alsa/default:CARD=Audio');
  assert.equal(env.P.S.outputDeviceName, 'KT USB Audio');
  await env.app.stop();
});

test('a chosen card gets its own hardware volume turned to full (amixer output as on the real Pi)', async () => {
  const { playbackControls, cardName } = require('../server/audio/alsa');
  const real = "Simple mixer control 'Headphone',0\n  Capabilities: pvolume pswitch pswitch-joined\n  Playback channels: Front Left - Front Right\n  Front Left: Playback 53 [53%] [-23.50dB] [on]\n" +
    "Simple mixer control 'Mic',0\n  Capabilities: cvolume cvolume-joined cswitch cswitch-joined\n  Mono: Capture 124 [100%] [12.00dB] [on]\n" +
    "Simple mixer control 'PCM',1\n  Capabilities: volume volume-joined\n";
  assert.deepEqual(playbackControls(real), ['Headphone', 'PCM,1']);
  assert.equal(cardName('alsa/default:CARD=Audio'), 'Audio');
  assert.equal(cardName('alsa/plughw:CARD=vc4hdmi0,DEV=0'), 'vc4hdmi0');
  const calls = [];
  const env = await makeApp({ hwVolume: async (id) => { calls.push(id); } });
  await env.H.setDevice({ which: 'out', id: 'mock/speakers' });
  await env.H.setDevice({ which: 'cue', id: 'mock/headphones' });
  assert.deepEqual(calls, ['mock/speakers', 'mock/headphones']);
  await env.app.stop();
});

test('ALSA device list: Pi 4 headphone jack, two identical USB dongles, no default device', () => {
  const list = pickDevices([
    { name: 'alsa/plughw:CARD=Headphones,DEV=0', description: 'bcm2835 Headphones, bcm2835 Headphones/Hardware device with all software conversions' },
    { name: 'alsa/default:CARD=Device', description: 'USB Audio Device, USB Audio/Default Audio Device' },
    { name: 'alsa/default:CARD=Device_1', description: 'USB Audio Device, USB Audio/Default Audio Device' },
  ]);
  assert.deepEqual(list, [
    { id: 'alsa/plughw:CARD=Headphones,DEV=0', label: 'Headphone jack' },
    { id: 'alsa/default:CARD=Device', label: 'USB Audio Device' },
    { id: 'alsa/default:CARD=Device_1', label: 'USB Audio Device (2)' },
  ]);
});
