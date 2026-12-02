// Settings › Bluetooth: speakers / headphones as sound cards, phones playing through the Pi (the player pauses,
// and goes on when the phone goes away), and a second adapter (a USB dongle). BlueZ (over D-Bus: busctl),
// bluetoothctl's search and BlueALSA (bluealsa-cli, bluealsa-aplay) are pretended here, with what they print on
// the Pi. (A real speaker and phone: PI-TESTING.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { makeApp, makeSongs, queueSongs, settle, tmpDir } = require('./audio-helpers');
const { parseObjects, parseDevices, kindOf, adapterKind, codecOf, codecsOf, btId, macOfId, macOfPath } = require('../server/audio/bluetooth');

const SPK = '11:22:33:44:55:66', PHONE = 'AA:BB:CC:DD:EE:01', NEWPH = 'AA:BB:CC:DD:EE:02';
const OWN = '/org/bluez/hci0', USB = '/org/bluez/hci1';
const pcmPath = (mac, kind, hci = 'hci0') => `/org/bluealsa/${hci}/dev_${mac.replace(/:/g, '_')}/${kind === 'speaker' ? 'a2dpsrc/sink' : 'a2dpsnk/source'}`;
const SINK = '0000110b-0000-1000-8000-00805f9b34fb', SOURCE = '0000110a-0000-1000-8000-00805f9b34fb';
const dpath = (ad, mac) => `${ad}/dev_${mac.replace(/:/g, '_')}`;

// the kernel's list of Bluetooth adapters: hci0 on the Pi's serial line, hci1 on USB (a CSR dongle)
function fakeSys() {
  const root = tmpDir('bt-sys'), sys = path.join(root, 'class');
  const link = (target, at) => { fs.mkdirSync(target, { recursive: true }); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir'); };
  link(path.join(root, 'soc', 'serial0', 'bt'), path.join(sys, 'hci0', 'device'));
  const usbDev = path.join(root, 'usb1', '1-1');
  link(path.join(usbDev, 'iface'), path.join(sys, 'hci1', 'device'));
  fs.writeFileSync(path.join(usbDev, 'idVendor'), '0a12\n');
  return sys;
}
// a pretend Pi: BlueZ's objects (busctl), a search (bluetoothctl) and BlueALSA (bluealsa-cli)
function world(over = {}) {
  const w = {
    adapters: { [OWN]: { mac: 'D8:3A:DD:F2:FC:C8', alias: 'audiopi', powered: false, blocked: true, discoverable: false, pairable: false } },
    devices: {
      [SPK]: { adapter: OWN, name: 'JBL Flip 5', icon: 'audio-card', uuids: [SINK], paired: true, trusted: true, connected: false },
      [PHONE]: { adapter: OWN, name: 'Asha’s phone', icon: 'phone', uuids: [SOURCE], paired: true, trusted: true, connected: false },
    },
    nearby: {}, calls: [], running: {}, ...over,
  };
  const ok = (out = '') => ({ code: 0, out, err: '' });
  const fail = (err) => ({ code: 1, out: '', err: `Call failed: ${err}\n` });
  const V = (type, data) => ({ type, data });
  w.objects = () => {
    const all = { '/org/bluez': { 'org.bluez.AgentManager1': {} } };
    for (const [p, a] of Object.entries(w.adapters)) all[p] = { 'org.bluez.Adapter1': { Address: V('s', a.mac), Alias: V('s', a.alias), Powered: V('b', a.powered),
      PowerState: V('s', a.blocked ? 'off-blocked' : a.powered ? 'on' : 'off'), Discoverable: V('b', a.discoverable), Pairable: V('b', a.pairable) } };
    for (const [mac, d] of Object.entries(w.devices)) {
      if (!w.adapters[d.adapter]) continue;
      all[dpath(d.adapter, mac)] = { 'org.bluez.Device1': { Adapter: V('o', d.adapter), Address: V('s', mac), Alias: V('s', d.name), Icon: V('s', d.icon),
        Paired: V('b', d.paired), Trusted: V('b', d.trusted), Connected: V('b', d.connected), UUIDs: V('as', d.uuids) } };
    }
    return JSON.stringify({ type: 'a{oa{sa{sv}}}', data: [all] });
  };
  const devAt = (p) => Object.entries(w.devices).find(([mac, d]) => dpath(d.adapter, mac) === p);
  w.pcms = () => Object.entries(w.devices).filter(([, d]) => d.connected && w.adapters[d.adapter])
    .map(([mac, d]) => pcmPath(mac, d.icon === 'phone' ? 'phone' : 'speaker', d.adapter.split('/').pop()));
  w.run = async (cmd, args) => {
    w.calls.push([cmd, ...args].join(' '));
    if (cmd === 'bluealsa-cli') {
      if (args[0] === 'status') return ok('Service: org.bluealsa\nVersion: v4.3.1\nAdapters: hci0\nProfiles:\n  A2DP-source : SBC aptX aptX-HD LDAC\n  A2DP-sink   : SBC aptX aptX-HD\n');
      if (args[0] === 'list-pcms') return ok(w.pcms().join('\n') + '\n');
      if (args[0] === 'info') {
        const codec = (w.codec || {})[macOfPath(args[1])] || 'SBC';
        return ok(`Device: /org/bluez/hci0/dev_x\nSequence: 0\nTransport: A2DP-sink\nMode: source\nRunning: ${w.running[args[1]] ? 'true' : 'false'}\nFormat: S16_LE\nChannels: 2\nSampling: 44100 Hz\nAvailable codecs: SBC aptX\nSelected codec: ${codec}:211505fa\n`);
      }
    }
    if (cmd !== 'busctl') return { code: -1, out: '', err: 'not installed' };
    const a = args.filter(x => !/^--(timeout|json)=/.test(x));
    if (a[0] === 'call' && a[4] === 'GetManagedObjects') return ok(w.objects());
    if (a[0] === 'set-property') {
      const [, , p, , name, , value] = a;
      const ad = w.adapters[p];
      if (ad) {
        if (name === 'Powered' && ad.blocked && value === 'true') return { code: 1, out: '', err: 'Failed to set property Powered on interface org.bluez.Adapter1: Blocked through rfkill\n' };
        if (name === 'Powered') ad.powered = value === 'true';
        if (name === 'Alias') ad.alias = value;
        if (name === 'Discoverable') ad.discoverable = value === 'true';
        if (name === 'Pairable') ad.pairable = value === 'true';
        return ok();
      }
      const dv = devAt(p);
      if (!dv) return fail(`Unknown object '${p}'.`);
      if (name === 'Trusted') dv[1].trusted = value === 'true';
      return ok();
    }
    if (a[0] === 'call') {
      const [, , p, , method, , arg] = a;
      if (method === 'RemoveDevice') { const dv = devAt(arg); if (!dv) return fail('Does Not Exist'); delete w.devices[dv[0]]; return ok(); }
      const dv = devAt(p);
      if (!dv) return fail(`Unknown object '${p}'.`);
      const d = dv[1];
      if (method === 'Pair') { if (d.paired) return fail('Already Exists'); d.paired = true; return ok(); }
      if (method === 'Connect') { if (d.off) return fail('Page Timeout'); d.connected = true; return ok(); }
      if (method === 'Disconnect') { d.connected = false; return ok(); }
    }
    return ok();
  };
  // a search on one adapter: the devices in pairing mode nearby become known to it
  w.scanner = async (mac, secs) => {
    w.calls.push(`scan ${mac} ${secs}`);
    const ad = Object.entries(w.adapters).find(([, a]) => a.mac === mac);
    let out = `[CHG] Controller ${mac} Discovering: yes\n`;
    for (const [m, d] of Object.entries(w.nearby)) { w.devices[m] = { ...d, adapter: ad[0] }; out += `\x1b[0;93m[NEW]\x1b[0m Device ${m} ${d.name}\n`; }
    return out;
  };
  w.helper = async (args) => {
    w.calls.push('helper ' + args.join(' '));
    if (args[0] === 'bt-unblock') for (const [p, ad] of Object.entries(w.adapters)) if (!args[1] || p.endsWith('/' + args[1])) ad.blocked = false;
    return { code: 0, err: '' };
  };
  // bluealsa-aplay: the phone's sound on the player's card
  w.aplays = [];
  w.spawnAplay = (args) => { const p = new EventEmitter(); p.args = args; p.exitCode = null; p.kill = () => { if (p.exitCode === null) { p.exitCode = 0; setImmediate(() => p.emit('exit', 0)); } }; w.aplays.push(p); return p; };
  return w;
}
async function setup(over, extra = {}) {
  const w = world(over);
  const env = await makeApp({ btLinux: true, bt: { run: w.run, helper: w.helper, spawnAplay: w.spawnAplay, scanner: w.scanner, sysDir: extra.sysDir || fakeSys() } });
  return Object.assign(env, { w, B: env.app.bt });
}
const unblocked = () => ({ adapters: { [OWN]: { mac: 'D8:3A:DD:F2:FC:C8', alias: 'audiopi', powered: false, blocked: false, discoverable: false, pairable: false } } });

test('what BlueZ says: adapters and devices, speakers and phones; the Pi’s own adapter or a USB one', () => {
  const w = world();
  const o = parseObjects(w.objects());
  assert.deepEqual(o.adapters.map(a => [a.hci, a.mac, a.blocked]), [['hci0', 'D8:3A:DD:F2:FC:C8', true]]);
  assert.deepEqual(o.devices.map(d => [d.mac, d.name, d.adapter, kindOf(d)]), [[SPK, 'JBL Flip 5', OWN, 'speaker'], [PHONE, 'Asha’s phone', OWN, 'phone']]);
  assert.equal(kindOf({ icon: 'phone', uuids: [SINK] }), 'phone', 'a phone that also takes sound is still a phone');
  assert.equal(kindOf({ icon: '', uuids: [SOURCE] }), 'phone');
  assert.equal(kindOf({ icon: 'input-keyboard', uuids: [] }), 'other');
  assert.deepEqual(parseObjects('nonsense'), { adapters: [], devices: [] });
  assert.deepEqual(parseDevices('\x1b[0;92m[NEW]\x1b[0m Device 11:22:33:44:55:66 JBL Flip 5\n'), [{ mac: SPK, name: 'JBL Flip 5' }]);
  const sys = fakeSys();
  assert.deepEqual(adapterKind('hci0', sys), { usb: false, label: 'The Pi’s own Bluetooth' });
  assert.deepEqual(adapterKind('hci1', sys), { usb: true, label: 'USB Bluetooth adapter (CSR)' });
  // the sound codecs: those that are on, and the one a connection uses
  assert.deepEqual(codecsOf('Profiles:\n  A2DP-source : SBC aptX aptX-HD LDAC\n  A2DP-sink   : SBC\n'), { source: ['SBC', 'aptX', 'aptX HD', 'LDAC'], sink: ['SBC'] });
  assert.equal(codecOf('Running: true\nSelected codec: LDAC:2d0100aa\n'), 'LDAC');
  assert.equal(codecOf('Codec: aptX-HD\n'), 'aptX HD');
  assert.equal(codecOf('Running: false\n'), '');
  assert.equal(btId(SPK), 'alsa/bluealsa:DEV=11:22:33:44:55:66,PROFILE=a2dp');
  assert.equal(macOfId(btId(SPK)), SPK);
  assert.equal(macOfPath(pcmPath(PHONE, 'phone')), PHONE);
});

test('turned on the first time: unblocked by the helper, named, not visible to new phones', async () => {
  const e = await setup();
  const off = await e.B.info();
  assert.deepEqual([off.available, off.on], [true, false]);
  const r = await e.H.btSet({ on: true });
  assert.equal(r.ok, true, r.error);
  assert.ok(e.w.calls.includes('helper bt-unblock hci0'), 'Raspberry Pi OS blocks Bluetooth: the root helper unblocks it');
  const ad = e.w.adapters[OWN];
  assert.equal(ad.powered, true);
  assert.match(ad.alias, /^BK Audio Player \(/);
  assert.deepEqual([ad.discoverable, ad.pairable], [false, false]);
  const info = await e.H.bt();
  assert.deepEqual(info.devices.map(d => [d.name, d.kind]), [['JBL Flip 5', 'speaker'], ['Asha’s phone', 'phone']]);
  assert.equal(info.adapters.length, 1);
  await e.H.btSet({ name: 'Hall speakers' });
  assert.equal(ad.alias, 'Hall speakers');
  // not installed: said so
  const none = await makeApp({ btLinux: true, bt: { run: async () => ({ code: -1, out: '', err: 'not installed' }) } });
  assert.match((await none.H.bt()).why, /run the installer again/);
  assert.equal((await none.H.btSet({ on: true })).ok, false);
  await none.app.stop(); await e.app.stop();
});

test('a Bluetooth speaker is a sound card while it is connected; switched off → the Pi’s card, and back', async () => {
  const e = await setup(unblocked());
  await e.H.btSet({ on: true });
  e.w.devices[SPK].connected = true; e.w.codec = { [SPK]: 'aptX-HD' };
  await e.B.poll(); await settle(20);
  const dev = (await e.H.devices()).list.find(d => d.id === btId(SPK));
  assert.equal(dev && dev.label, 'Bluetooth: JBL Flip 5', 'in Settings › Sound output');
  // the sound quality: the codec it uses, and those that are on
  const bi = await e.H.bt();
  assert.equal(bi.devices.find(d => d.mac === SPK).codec, 'aptX HD');
  assert.deepEqual(bi.codecs.source, ['SBC', 'aptX', 'aptX HD', 'LDAC']);
  await e.H.setDevice({ which: 'out', id: btId(SPK) });
  assert.equal(e.main.want.device, btId(SPK));
  // the speaker is switched off: the music goes to the Pi's own card meanwhile …
  e.w.devices[SPK].connected = false; e.w.devices[SPK].off = true;
  await e.B.poll(); await settle(20);
  assert.equal(e.P.devMissing.out, true);
  assert.equal(e.main.want.device, 'auto');
  assert.ok(e.w.calls.some(c => /call org\.bluez \/org\/bluez\/hci0\/dev_11_22_33_44_55_66 org\.bluez\.Device1 Connect/.test(c)), 'the Pi asks the speaker to connect again');
  // … switched on again: it connects (asked again a minute later), and the music moves back
  e.w.devices[SPK].off = false; e.B.lastTry.clear();
  await e.B.poll(); await settle(20); await e.B.poll(); await settle(20);
  assert.equal(e.P.devMissing.out, false);
  assert.equal(e.main.want.device, btId(SPK));
  // Bluetooth headphones for pre-listen: chosen like any card; switched off → pre-listen waits (it never moves to
  // the speakers everybody hears by itself)
  await e.H.setDevice({ which: 'out', id: 'default' });
  await e.H.setDevice({ which: 'cue', id: btId(SPK) });
  assert.equal(e.cue.want.device, btId(SPK));
  e.w.devices[SPK].connected = false; e.w.devices[SPK].off = true;
  await e.B.poll(); await settle(20);
  assert.equal(e.P.devMissing.cue, true);
  assert.equal(e.cue.want.device, btId(SPK), 'not moved to another card');
  await e.app.stop();
});

test('a phone plays through the Pi: the music pauses and lets go of the card; the phone goes → the music goes on', async () => {
  const e = await setup(unblocked());
  await e.H.btSet({ on: true });
  await queueSongs(e, makeSongs(e.root + '/m', ['a__300s.mp3', 'b__300s.mp3']));
  await e.P.playIndex(0); await settle();
  e.main.advance(42);
  // the phone connects (nothing happens yet) …
  e.w.devices[PHONE].connected = true;
  await e.B.poll();
  assert.equal(e.P.phone, null, 'connected but not playing: the music goes on');
  assert.equal(e.P.playing, true);
  // … and plays
  e.w.running[pcmPath(PHONE, 'phone')] = true;
  await e.B.poll();
  assert.equal(e.P.state().phone.name, 'Asha’s phone');
  assert.equal(e.P.state().phone.resume, true);
  assert.equal(e.main.state.loaded, false, 'the card is free for the phone');
  assert.deepEqual(e.w.aplays[0].args, ['--loglevel=warning', '--volume=software', '--pcm=default', PHONE], 'the phone plays on the player’s card');
  assert.ok(Math.abs(e.P.pos - 42) < 2, 'the song waits where it was');
  // it stops playing for a moment: still the phone's turn (no going back and forth)
  e.w.running[pcmPath(PHONE, 'phone')] = false;
  await e.B.poll();
  assert.ok(e.P.phone);
  // the phone goes away: its sound stops, the song goes on from where it was
  e.w.devices[PHONE].connected = false;
  await e.B.poll(); await settle(10);
  assert.equal(e.P.phone, null);
  assert.equal(e.w.aplays[0].exitCode, 0, 'bluealsa-aplay stopped');
  assert.equal(e.P.playing, true);
  assert.equal(e.main.basename, 'a__300s.mp3');
  assert.ok(Math.abs(e.main.loads.at(-1).startAt - 42) < 2);
  await e.app.stop();
});

test('when the phone disconnects: back to the interrupted song, the next song in the queue, or stay stopped', async () => {
  const e = await setup(unblocked());
  await e.H.btSet({ on: true });
  await queueSongs(e, makeSongs(e.root + '/m', ['a__300s.mp3', 'b__300s.mp3', 'c__300s.mp3']));
  const phonePlays = async () => { e.w.devices[PHONE].connected = true; e.w.running[pcmPath(PHONE, 'phone')] = true; await e.B.poll(); assert.ok(e.P.phone); };
  const phoneGoes = async () => { e.w.devices[PHONE].connected = false; await e.B.poll(); await settle(10); assert.equal(e.P.phone, null); };
  // the next song in the queue
  assert.match((await e.H.btSet({ after: 'next' })).msg, /the next song in the queue/);
  assert.equal((await e.H.bt()).after, 'next');
  await e.P.playIndex(0); await settle(); e.main.advance(30);
  await phonePlays();
  assert.equal(e.P.state().phone.after, 'next');
  await phoneGoes();
  assert.deepEqual([e.main.basename, e.P.playing, e.main.loads.at(-1).startAt], ['b__300s.mp3', true, 0]);
  // stay stopped: the song waits where it was (Play goes on from there)
  await e.H.btSet({ after: 'stop' });
  e.main.advance(50);
  await phonePlays();
  await phoneGoes();
  assert.equal(e.P.playing, false);
  assert.ok(e.P.lastToast.endsWith('the player stays stopped'));
  e.H.cmd({ name: 'playpause' }); await settle(10);
  assert.equal(e.main.basename, 'b__300s.mp3');
  assert.ok(Math.abs(e.main.loads.at(-1).startAt - 50) < 2, 'from where it was');
  // changed while the phone plays: its end follows the new choice
  await phonePlays();
  await e.H.btSet({ after: 'resume' });
  assert.equal(e.P.state().phone.after, 'resume');
  await phoneGoes();
  assert.equal(e.P.playing, true);
  assert.equal(e.main.basename, 'b__300s.mp3');
  assert.equal((await e.H.btSet({ after: 'later' })).ok, false);
  await e.app.stop();
});

test('while a phone plays: Play on the page disconnects it; Pause keeps the music paused; phones off → turned away', async () => {
  const e = await setup(unblocked());
  await e.H.btSet({ on: true });
  await queueSongs(e, makeSongs(e.root + '/m', ['a__300s.mp3']));
  await e.P.playIndex(0); await settle();
  e.w.devices[PHONE].connected = true; e.w.running[pcmPath(PHONE, 'phone')] = true;
  await e.B.poll();
  assert.ok(e.P.phone);
  // Play on the page (or a scheduled song): back to the player — the phone is disconnected
  e.H.cmd({ name: 'playpause' }); await settle(20);
  assert.equal(e.P.phone, null);
  assert.equal(e.P.playing, true);
  assert.equal(e.w.devices[PHONE].connected, false);
  assert.equal(e.w.aplays[0].exitCode, 0);
  // again, and "Back to the player" (page, phone remote, Companion)
  e.w.devices[PHONE].connected = true;
  await e.B.poll();
  assert.ok(e.P.phone);
  e.P.pause();                                   // Pause meanwhile: the music stays paused when the phone is done
  assert.equal(e.P.state().phone.resume, false);
  assert.equal((await e.H.btBack()).ok, true);
  await settle(10);
  assert.equal(e.P.phone, null);
  assert.equal(e.P.playing, false);
  // phones turned off: a phone that plays is disconnected, once
  await e.H.btSet({ receiver: false });
  e.w.calls.length = 0;
  e.w.devices[PHONE].connected = true;
  await e.B.poll();
  assert.equal(e.w.devices[PHONE].connected, false);
  assert.equal(e.P.phone, null);
  await e.app.stop();
});

test('speakers: search and add; a new phone pairs only while "Add a phone" is on (trusted then); remove', async () => {
  const e = await setup(unblocked());
  e.w.nearby = { 'C0:FF:EE:00:00:01': { name: 'Bose Mini', icon: 'audio-card', uuids: [SINK], paired: false, trusted: false, connected: false },
    'C0:FF:EE:00:00:02': { name: 'C0-FF-EE-00-00-02', icon: '', uuids: [], paired: false, trusted: false, connected: false } };
  assert.match((await e.H.btScan()).error, /Turn Bluetooth on/);
  await e.H.btSet({ on: true });
  const s = await e.H.btScan();
  assert.ok(e.w.calls.includes('scan D8:3A:DD:F2:FC:C8 10'), 'searched on the adapter in use');
  assert.deepEqual(s.found.map(d => [d.name, d.kind]), [['Bose Mini', 'speaker']], 'nameless devices are left out');
  const p = await e.H.btPair({ mac: 'C0:FF:EE:00:00:01' });
  assert.equal(p.ok, true, p.error);
  assert.match(p.msg, /Added “Bose Mini” — choose it in Settings › Sound output/);
  assert.deepEqual([e.w.devices['C0:FF:EE:00:00:01'].paired, e.w.devices['C0:FF:EE:00:00:01'].trusted, e.w.devices['C0:FF:EE:00:00:01'].connected], [true, true, true]);
  assert.equal((await e.H.btPair({ mac: 'nonsense' })).ok, false);
  // a new phone: only during the 3 minutes
  const v = await e.H.btVisible();
  assert.match(v.msg, /For 3 minutes/);
  assert.deepEqual([e.w.adapters[OWN].discoverable, e.w.adapters[OWN].pairable], [true, true]);
  assert.ok(e.B.brief().visible > 170);
  e.w.devices[NEWPH] = { adapter: OWN, name: 'Ravi’s phone', icon: 'phone', uuids: [SOURCE], paired: true, trusted: false, connected: false };
  await e.B.poll();
  assert.equal(e.w.devices[NEWPH].trusted, true, 'it can connect again later by itself');
  e.B.hide(); await settle(10);
  assert.deepEqual([e.w.adapters[OWN].discoverable, e.w.adapters[OWN].pairable], [false, false]);
  assert.equal((await e.H.btForget({ mac: NEWPH })).ok, true);
  assert.equal(e.w.devices[NEWPH], undefined);
  await e.app.stop();
});

test('a USB dongle as well: the Pi’s own stays in use (the dongle off) until it is chosen; unplugged → the Pi’s own, and back', async () => {
  const e = await setup({ adapters: {
    [OWN]: { mac: 'D8:3A:DD:F2:FC:C8', alias: 'audiopi', powered: false, blocked: false, discoverable: false, pairable: false },
    [USB]: { mac: '00:1A:7D:DA:71:15', alias: 'audiopi #2', powered: true, blocked: false, discoverable: false, pairable: true } } });
  await e.H.btSet({ on: true });
  assert.deepEqual([e.w.adapters[OWN].powered, e.w.adapters[USB].powered], [true, false], 'one adapter in use: phones don’t see two Pis');
  let info = await e.H.bt();
  assert.deepEqual(info.adapters.map(a => [a.label, a.inUse]), [['The Pi’s own Bluetooth', true], ['USB Bluetooth adapter (CSR)', false]]);
  assert.equal(info.devices.length, 2, 'the speaker and the phone added on the Pi’s own');
  // the dongle chosen: it is on and named; the Pi's own is off; its devices are its own (none yet)
  const r = await e.H.btSet({ adapter: '00:1A:7D:DA:71:15' });
  assert.match(r.msg, /USB Bluetooth adapter \(CSR\) — add speakers and phones again/);
  assert.deepEqual([e.w.adapters[OWN].powered, e.w.adapters[USB].powered], [false, true]);
  assert.match(e.w.adapters[USB].alias, /^BK Audio Player/);
  info = await e.H.bt();
  assert.deepEqual([info.devices.length, info.adapters.find(a => a.inUse).mac], [0, '00:1A:7D:DA:71:15']);
  // a search and "Add a phone" use the dongle
  await e.H.btScan();
  assert.ok(e.w.calls.includes('scan 00:1A:7D:DA:71:15 10'));
  await e.H.btVisible();
  assert.deepEqual([e.w.adapters[USB].discoverable, e.w.adapters[OWN].discoverable], [true, false]);
  // the dongle is pulled out: the Pi's own meanwhile (said so) …
  const usb = e.w.adapters[USB]; delete e.w.adapters[USB];
  await e.B.poll();
  assert.equal(e.w.adapters[OWN].powered, true);
  assert.match(e.P.lastToast, /unplugged — The Pi’s own Bluetooth meanwhile/);
  assert.equal((await e.H.bt()).adapterMissing, true);
  // … plugged in again: back on it
  e.w.adapters[USB] = { ...usb, powered: false };
  await e.B.poll();
  assert.deepEqual([e.w.adapters[OWN].powered, e.w.adapters[USB].powered], [false, true]);
  assert.equal((await e.H.btSet({ adapter: 'xx' })).ok, false);
  await e.app.stop();
});

test('turned off: speakers leave the sound card lists, every adapter off', async () => {
  const e = await setup(unblocked());
  await e.H.btSet({ on: true });
  e.w.devices[SPK].connected = true;
  await e.B.poll(); await settle(20);
  assert.ok(e.P.devList.some(d => d.id === btId(SPK)));
  await e.H.btSet({ on: false });
  await settle(20);
  assert.equal(e.w.adapters[OWN].powered, false);
  assert.ok(!e.P.devList.some(d => d.id === btId(SPK)));
  await e.app.stop();
});
