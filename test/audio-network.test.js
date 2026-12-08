// Settings › Network (the Pi's address: automatic / fixed, with going back by itself) and sound cards that
// are plugged in while the player runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { System, checkNet, nmFields } = require('../server/system');
const { MpvEngine, parseDeviceHelp } = require('../server/audio/engine/mpv');
const { makeApp, settle, tmpDir } = require('./audio-helpers');

const ETH = '75a1216a-9d1a-30cd-8aca-ace5526ec021', WIFI = 'a58112ba-aacb-394e-be26-25646959fa3f';
// what nmcli answers on the test Pi (cable + Wi-Fi, both automatic)
function fakeNm(state = {}) {
  const s = { method: 'auto', ...state };
  return async (args) => {
    const a = args.join(' ');
    if (a === '-t -f UUID,TYPE,DEVICE,NAME con show --active') return `${ETH}:802-3-ethernet:eth0:netplan-eth0\n${WIFI}:802-11-wireless:wlan0:netplan-wlan0-HH Office\n27a07500-1f8b-45e0-9a69-793654baa70e:loopback:lo:lo\n`;
    if (a.startsWith('-g ipv4.method')) return s.method === 'manual' ? 'manual\n192.168.20.50/24\n192.168.20.1\n192.168.20.1,8.8.8.8\n' : 'auto\n\n\n\n';
    if (a === '-g IP4.ADDRESS,IP4.GATEWAY,IP4.DNS device show eth0') return '192.168.20.125/24\n192.168.20.1\n192.168.20.1\n';
    if (a === '-g IP4.ADDRESS,IP4.GATEWAY,IP4.DNS device show wlan0') return '192.168.20.124/24\n192.168.20.1\n192.168.20.1\n';
    return '';
  };
}
function makeSys({ ping = async () => '2 packets transmitted, 0 received', helper } = {}) {
  const calls = [];
  const sys = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1.0.0', port: 8080, linux: true,
    nmcli: fakeNm(), ping, run: helper || (async (args) => { calls.push(args); return { code: 0, err: '' }; }) });
  return { sys, calls };
}

test('a fixed address is checked before anything changes', () => {
  const ok = { method: 'manual', address: '192.168.20.50', prefix: 24, gateway: '192.168.20.1', dns: '192.168.20.1, 8.8.8.8' };
  assert.deepEqual(checkNet(ok), { method: 'manual', address: '192.168.20.50', prefix: 24, gateway: '192.168.20.1', dns: ['192.168.20.1', '8.8.8.8'], mask: '255.255.255.0' });
  assert.deepEqual(checkNet({ ...ok, dns: '' }).dns, ['192.168.20.1'], 'no DNS: the router');
  const err = (x) => checkNet({ ...ok, ...x }).error || '';
  assert.match(err({ address: '192.168.20' }), /like 192\.168\.1\.50/);
  assert.match(err({ address: '192.168.20.300' }), /like/);
  assert.match(err({ address: '127.0.0.5' }), /can't be used/);
  assert.match(err({ address: '169.254.1.2' }), /can't be used/);
  assert.match(err({ address: '192.168.20.0' }), /first address/);
  assert.match(err({ address: '192.168.20.255' }), /last address/);
  assert.match(err({ prefix: 31 }), /network size/);
  assert.match(err({ gateway: '192.168.21.1' }), /not in the same network/);
  assert.match(err({ gateway: '192.168.20.50' }), /different/);
  assert.match(err({ dns: '8.8.8.8; nonsense' }), /“nonsense” is not a DNS address/);
  assert.match(err({ dns: '1.1.1.1 8.8.8.8 9.9.9.9 8.8.4.4' }), /at most three/);
  assert.match(err({ address: '10.0.0.5; rm -rf /' }), /like/);
  assert.deepEqual(checkNet({ method: 'auto' }), { method: 'auto' });
  assert.match(checkNet({ method: 'x' }).error, /Choose/);
  assert.deepEqual(nmFields('a\\:b:c:d'), ['a:b', 'c', 'd']);
});

test('the network list: cable first, Wi-Fi, how each gets its address and the address now', async () => {
  const { sys } = makeSys();
  const r = await sys.netInfo();
  assert.equal(r.available, true);
  assert.deepEqual(r.conns.map(c => [c.kind, c.device, c.method, c.now.address, c.now.prefix, c.now.gateway]),
    [['cable', 'eth0', 'auto', '192.168.20.125', 24, '192.168.20.1'], ['wifi', 'wlan0', 'auto', '192.168.20.124', 24, '192.168.20.1']]);
  assert.deepEqual(r.conns[0].now.dns, ['192.168.20.1']);
  assert.equal(r.pending, null);
});

test('Apply a fixed address: the helper gets checked values; the page then keeps it from the new address', async () => {
  const { sys, calls } = makeSys();
  const r = await sys.netSet({ uuid: ETH, method: 'manual', address: '192.168.20.50', prefix: 24, gateway: '192.168.20.1', dns: '192.168.20.1,8.8.8.8' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls[0], ['net-set', ETH, 'manual', '192.168.20.50/24', '192.168.20.1', '192.168.20.1,8.8.8.8']);
  assert.equal(r.goTo, 'http://192.168.20.50:8080/');
  assert.equal(sys.pending().address, '192.168.20.50');
  assert.ok(sys.pending().left > 170);
  // too early (the Pi changes 3 s later), and not from the new address: refused
  assert.equal((await sys.netKeep({ host: '192.168.20.50' })).ok, false);
  sys.netPending.at -= 10000;
  assert.match((await sys.netKeep({ host: '192.168.20.125' })).error, /Open the page at 192\.168\.20\.50/);
  const k = await sys.netKeep({ host: '192.168.20.50' });
  assert.equal(k.kept, true); assert.deepEqual(calls[1], ['net-keep']);
  assert.equal(sys.pending(), null);
});

test('Apply automatic (DHCP); an address another device answers at is refused; unknown connection refused', async () => {
  const { sys, calls } = makeSys({ ping: async (ip) => (ip === '192.168.20.60' ? '64 bytes from 192.168.20.60: icmp_seq=1\n2 packets transmitted, 2 received' : '0 received') });
  const busy = await sys.netSet({ uuid: ETH, method: 'manual', address: '192.168.20.60', prefix: 24, gateway: '192.168.20.1' });
  assert.match(busy.error, /Another device already answers at 192\.168\.20\.60/);
  assert.equal(calls.length, 0, 'nothing changed');
  assert.match((await sys.netSet({ uuid: 'nope', method: 'auto' })).error, /not up/);
  const r = await sys.netSet({ uuid: WIFI, method: 'auto' });
  assert.deepEqual(calls[0], ['net-set', WIFI, 'auto']);
  assert.equal(r.goTo, 'http://192.168.20.124:8080/', 'the page waits at the address the Pi has now (no name.local)');
  sys.netPending.at -= 10000;
  assert.equal((await sys.netKeep({ host: 'anything' })).kept, true, 'automatic: kept from any address');
  // the helper refused: its words reach the page
  const bad = makeSys({ helper: async () => ({ code: 1, err: 'bk-helper: Another network change is still waiting — wait 3 minutes\n' }) });
  assert.match((await bad.sys.netSet({ uuid: ETH, method: 'auto' })).error, /^Another network change is still waiting/);
});

test('automatic (DHCP): once the router has given an address the Pi keeps it by itself, and the TV shows it', async () => {
  let method = 'manual';
  const calls = [], seen = [];
  const nm = fakeNm();
  const sys = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1.0.0', port: 8080, linux: true,
    nmcli: async (args) => (args.join(' ').startsWith('-g ipv4.method') && method === 'manual' ? 'manual\n192.168.20.50/24\n192.168.20.1\n192.168.20.1\n' : nm(args)),
    run: async (args) => { calls.push(args); return { code: 0, err: '' }; } });
  sys.onAddress = (ip) => seen.push(ip);
  const r = await sys.netSet({ uuid: ETH, method: 'auto' });
  assert.equal(r.ok, true);
  assert.equal(r.goTo, 'http://192.168.20.125:8080/');
  clearTimeout(sys.autoTimer);
  // the change has not happened yet (still the fixed address): nothing kept
  assert.equal(await sys.autoKeepCheck(), false);
  assert.deepEqual(calls.map(c => c[0]), ['net-set']);
  // the router answered: kept by itself (no page could know the new address)
  method = 'auto';
  assert.equal(await sys.autoKeepCheck(), true);
  assert.deepEqual(calls.at(-1), ['net-keep']);
  assert.equal(sys.pending(), null);
  assert.deepEqual(seen, ['192.168.20.125']);
  // the links for phones: the Pi's addresses only — many phones can't open name.local
  assert.ok(sys.urls('audiopi').every(u => /^http:\/\/\d+\.\d+\.\d+\.\d+:8080\/\?k=audiopi$/.test(u)));
});

test('no internet: the clock set from a phone; remembered until the Pi is switched off', async () => {
  const dir = tmpDir(), bootId = path.join(dir, 'boot_id');
  fs.writeFileSync(bootId, 'boot-1\n');
  const calls = [], store = {};
  let synced = 'no';
  const sys = new System({ cfg: { get: (k, d) => (k in store ? store[k] : d), set: (o) => Object.assign(store, o) }, dataDir: dir, version: '1', port: 8080, linux: true,
    clockFiles: { synced: path.join(dir, 'none'), battery: path.join(dir, 'none'), rtc: path.join(dir, 'none'), bootId },
    timedatectl: async (args) => (args[0] === 'show' ? `Timezone=Asia/Kolkata\nNTP=yes\nNTPSynchronized=${synced}\n` : ''),
    run: async (args) => { calls.push(args); return { code: 0, err: '' }; } });
  assert.equal((await sys.clock()).manual, false);
  const at = Date.UTC(2026, 10, 28, 4, 30, 0);
  const r = await sys.setTime(at);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls[0], ['set-time', String(at / 1000)], 'seconds since 1970 — the same in every time zone');
  assert.match(r.msg, /^The Pi’s clock is set: \d\d-\d\d-\d{4} \d\d:\d\d$/);
  assert.equal((await sys.clock()).manual, true);
  fs.writeFileSync(bootId, 'boot-2\n');
  assert.equal((await sys.clock()).manual, false, 'switched off and on again: not known to be right any more');
  assert.match((await sys.setTime('soon')).error, /not right/);
  assert.match((await sys.setTime(Date.UTC(2001, 0, 1))).error, /not right/);
  synced = 'yes';
  assert.match((await sys.setTime(at)).error, /already has the right time/);
  assert.equal(calls.length, 1, 'refused before the helper');
  const pc = new System({ cfg: { get: () => undefined }, dataDir: dir, version: '1', port: 8080, linux: false });
  assert.equal((await pc.setTime(at)).ok, false);
});

test('the Pi\'s date and time: zone, internet time, last sync, clock battery; Sync now asks the helper', async () => {
  const dir = tmpDir();
  const synced = path.join(dir, 'clock'), battery = path.join(dir, 'battery_voltage');
  fs.writeFileSync(synced, ''); fs.writeFileSync(battery, '2551279\n');
  const calls = [];
  let ok = 'yes';
  const sys = new System({ cfg: { get: () => undefined }, dataDir: dir, version: '1', port: 8080, linux: true,
    clockFiles: { synced, battery, rtc: dir },
    timedatectl: async (args) => (args[0] === 'show' ? `Timezone=Asia/Kolkata\nLocalRTC=no\nNTP=yes\nNTPSynchronized=${ok}\nTimeUSec=Thu 2026-11-26 17:26:31 IST\n`
      : 'ServerName=2.debian.pool.ntp.org\nServerAddress=192.46.215.60\nNTPMessage={ Leap=0, Version=4 }\n'),
    run: async (args) => { calls.push(args); return { code: 0, err: '' }; } });
  const c = await sys.clock();
  assert.equal(c.tz, 'Asia/Kolkata'); assert.equal(c.synced, true); assert.equal(c.ntp, true);
  assert.equal(c.server, '2.debian.pool.ntp.org'); assert.equal(c.battery, 2.55);
  assert.ok(c.lastSync > 0 && Math.abs(c.now - Date.now()) < 2000);
  const r = await sys.syncTime();
  assert.deepEqual(calls[0], ['time-sync']);
  assert.match(r.msg, /set from internet time \(2\.debian\.pool\.ntp\.org\)/);
  ok = 'no';
  assert.match((await sys.syncTime()).msg, /not synchronized yet — is the internet connected/);
  const pc = new System({ cfg: { get: () => undefined }, dataDir: dir, version: '1', port: 8080, linux: false });
  assert.equal((await pc.clock()).available, false);
  assert.equal((await pc.syncTime()).ok, false);
});

test('a DS3231 clock chip on I2C: no battery reading — its name, and whether it holds a real date (not 2000)', async () => {
  const dir = tmpDir();
  const name = path.join(dir, 'name'), time = path.join(dir, 'since_epoch');
  fs.writeFileSync(name, 'rtc-ds1307 1-0068\n'); fs.writeFileSync(time, '1796167763\n');      // 1 Dec 2026
  const sys = new System({ cfg: { get: () => undefined }, dataDir: dir, version: '1', port: 8080, linux: true,
    clockFiles: { synced: path.join(dir, 'none'), battery: path.join(dir, 'none'), rtc: dir, rtcName: name, rtcTime: time },
    timedatectl: async (args) => (args[0] === 'show' ? 'Timezone=Asia/Kolkata\nNTP=yes\nNTPSynchronized=no\n' : '') });
  let c = await sys.clock();
  assert.deepEqual([c.rtc, c.battery, c.rtcName, c.rtcOk, c.rtcTime], [true, null, 'rtc-ds1307 1-0068', true, 1796167763000]);
  fs.writeFileSync(time, '946684800\n');                                                       // 1 Jan 2000: a flat coin cell
  c = await sys.clock();
  assert.equal(c.rtcOk, false);
});

// Wi-Fi as nmcli shows it on a Pi (connected to "HH Office"; one saved network) and the region files
function wifiSys({ radio = 'enabled', scan = '', helperCode = 0 } = {}) {
  const calls = [], dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'cmdline.txt'), 'console=serial0,115200 root=PARTUUID=1234-02 rootwait cfg80211.ieee80211_regdom=IN quiet\n');
  fs.writeFileSync(path.join(dir, 'iso3166.tab'), '# comment\nGB\tBritain (UK)\nIN\tIndia\nUS\tUnited States\n');
  fs.writeFileSync(path.join(dir, 'zone.tab'), 'IN\t+2232+08822\tAsia/Kolkata\nGB\t+513030-0000731\tEurope/London\n');
  const nm = async (args) => {
    const a = args.join(' ');
    if (a === '-t -f DEVICE,TYPE,STATE dev') return 'eth0:ethernet:connected\nwlan0:wifi:connected\nlo:loopback:connected (externally)\n';
    if (a === 'radio wifi') return radio + '\n';
    if (a === '-t -f IN-USE,SSID,SIGNAL,SECURITY dev wifi list --rescan no') return ' :Neighbour\\:5G:40:WPA2\n*:HH Office:72:WPA2\n';
    if (a === '-t -f UUID,TYPE,NAME,ACTIVE con show') return `${ETH}:802-3-ethernet:netplan-eth0:yes\n${WIFI}:802-11-wireless:netplan-wlan0-HH Office:yes\n`;
    if (a === `-g 802-11-wireless.ssid,802-11-wireless.hidden,802-11-wireless.mode con show ${WIFI}`) return 'HH Office\nno\ninfrastructure\n';
    return '';
  };
  const sys = new System({ cfg: { get: () => undefined }, dataDir: dir, version: '1', port: 8080, linux: true, nmcli: nm,
    timedatectl: async (args) => (args.join(' ') === 'show -p Timezone --value' ? 'Asia/Kolkata\n' : args[0] === 'list-timezones' ? 'Asia/Kolkata\nEurope/London\nUTC\n' : ''),
    regionFiles: { cmdline: path.join(dir, 'cmdline.txt'), iso3166: path.join(dir, 'iso3166.tab'), zonetab: path.join(dir, 'zone.tab') },
    run: async (args, input) => { calls.push({ args, input }); return { code: helperCode, err: helperCode ? 'bk-helper: Could not join "X" — is the password right?' : '', out: args[0] === 'wifi-scan' ? scan : '' }; } });
  return { sys, calls };
}

test('Wi-Fi: what it is on, the saved networks, the country; searching lists each network once, strongest first', async () => {
  const { sys } = wifiSys({ scan: ' :Neighbour\\:5G:40:WPA2:36\n*:HH Office:72:WPA2:6\n :HH Office:55:WPA2:44\n :Cafe:80::11\n :Home:30:WPA3:1\n :::90:WPA2:6\n' });
  const w = await sys.wifiInfo();
  assert.equal(w.available, true);
  assert.equal(w.radio, true);
  assert.deepEqual(w.current, { ssid: 'HH Office', signal: 72, security: 'WPA2' });
  assert.deepEqual(w.saved, [{ uuid: WIFI, name: 'netplan-wlan0-HH Office', ssid: 'HH Office', hidden: false, active: true }]);
  assert.equal(w.country, 'IN');
  assert.deepEqual(w.countries.map(c => c.code), ['GB', 'IN', 'US']);
  const s = await sys.wifiScan();
  assert.deepEqual(s.networks.map(n => [n.ssid, n.signal, n.current, n.secure, n.band]), [
    ['HH Office', 72, true, true, '2.4 GHz'], ['Cafe', 80, false, false, '2.4 GHz'], ['Neighbour:5G', 40, false, true, '5 GHz'], ['Home', 30, false, true, '2.4 GHz']]);
  const off = wifiSys({ radio: 'disabled' });
  assert.equal((await off.sys.wifiInfo()).radio, false);
});

test('Wi-Fi: joining sends the password on stdin only (never as an argument); wrong ones are refused first', async () => {
  const { sys, calls } = wifiSys();
  assert.match((await sys.wifiConnect({ ssid: 'HH Office', password: 'short' })).error, /8 to 63/);
  assert.match((await sys.wifiConnect({ ssid: '', password: 'longenough' })).error, /network name/);
  assert.match((await sys.wifiConnect({ ssid: 'x'.repeat(33), password: 'longenough' })).error, /32/);
  assert.equal(calls.length, 0, 'nothing sent to the helper');
  const r = await sys.wifiConnect({ ssid: "John's Wi-Fi", security: 'wpa', password: 'secret pass 123', hidden: true });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0].args, ['wifi-connect', "John's Wi-Fi", 'wpa', 'hidden']);
  assert.equal(calls[0].input, 'secret pass 123\n');
  assert.ok(!calls[0].args.join(' ').includes('secret'), 'the password is not an argument');
  assert.equal((await sys.wifiConnect({ ssid: 'Cafe', security: 'open' })).ok, true);
  assert.deepEqual(calls[1].args, ['wifi-connect', 'Cafe', 'open', 'visible']);
  const bad = wifiSys({ helperCode: 1 });
  assert.match((await bad.sys.wifiConnect({ ssid: 'X', password: 'wrongpass1' })).error, /is the password right/);
  // on: the country first
  await sys.wifiRadio({ on: true, country: 'in' });
  assert.deepEqual(calls.slice(-2).map(c => c.args), [['wifi-country', 'IN'], ['wifi-radio', 'on']]);
  await sys.wifiForget({ uuid: WIFI });
  assert.deepEqual(calls.at(-1).args, ['wifi-forget', WIFI]);
  // a saved network, joined now (its password is kept with it: none is sent)
  assert.equal((await sys.wifiUp({ uuid: WIFI })).ok, true);
  assert.deepEqual(calls.at(-1), { args: ['wifi-up', WIFI], input: undefined });
  assert.match((await bad.sys.wifiUp({ uuid: WIFI })).error, /password right/);
});

test('region: the time zone (only one from the list) and the country; the country of the time zone is offered', async () => {
  const { sys, calls } = wifiSys();
  const r = await sys.region();
  assert.deepEqual([r.timezone, r.country, r.guess], ['Asia/Kolkata', 'IN', 'IN']);
  assert.deepEqual(await sys.zones(), ['Asia/Kolkata', 'Europe/London', 'UTC']);
  assert.match((await sys.setTimezone('Mars/Olympus')).error, /from the list/);
  assert.match((await sys.setTimezone('../../etc/passwd')).error, /from the list/);
  assert.equal(calls.length, 0);
  const tz = process.env.TZ;
  try {
    assert.equal((await sys.setTimezone('Europe/London')).ok, true);
    assert.deepEqual(calls[0].args, ['set-timezone', 'Europe/London']);
    assert.equal(process.env.TZ, 'Europe/London', 'the player\'s own clock follows at once');
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  assert.match((await sys.setCountry('India')).error, /Choose/);
  assert.equal((await sys.setCountry('gb')).ok, true);
  assert.deepEqual(calls.at(-1).args, ['wifi-country', 'GB']);
});

test('on a PC: the network part says it works on the Pi only', async () => {
  const sys = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1', port: 8080, linux: false });
  assert.equal((await sys.netInfo()).available, false);
  assert.equal((await sys.netSet({ method: 'auto' })).ok, false);
});

test('sound cards: mpv\'s device list is read again when the Pi\'s cards change (a card plugged in later)', async () => {
  const dir = tmpDir(), cards = path.join(dir, 'cards');
  const write = (ids) => fs.writeFileSync(cards, ids.map((id, i) => ` ${i} [${id.padEnd(15)}]: x - y\n                      z\n`).join(''));
  const eng = new MpvEngine('t', { ao: 'alsa', cardsFile: cards });
  let runs = 0, have = ['vc4hdmi0', 'Audio'];
  eng.helpDevices = async () => { runs++; return [{ name: 'auto', description: 'Autoselect' }, ...have.map(id => ({ name: `alsa/default:CARD=${id}`, description: id }))]; };
  write(['vc4hdmi0', 'Audio']);
  assert.equal((await eng.listDevices()).length, 3); assert.equal(runs, 1);
  await eng.listDevices(); assert.equal(runs, 1, 'cards unchanged: no new run');
  write(['vc4hdmi0', 'Audio', 'CODEC']);            // plugged in; mpv doesn't list it yet the first time
  await eng.listDevices(); assert.equal(runs, 2);
  have = ['vc4hdmi0', 'Audio', 'CODEC'];
  const l = await eng.listDevices(); assert.equal(runs, 3, 'tried again while the new card settles');
  assert.ok(l.some(d => d.name === 'alsa/default:CARD=CODEC'));
  await eng.listDevices(); assert.equal(runs, 3, 'then kept');
  assert.deepEqual(parseDeviceHelp("List of detected audio devices:\n  'auto' (Autoselect device)\n  'alsa/default:CARD=Audio' (KT USB Audio, USB Audio/Default Audio Device)\n"),
    [{ name: 'auto', description: 'Autoselect device' }, { name: 'alsa/default:CARD=Audio', description: 'KT USB Audio, USB Audio/Default Audio Device' }]);
});

test('a sound card plugged in shows in the lists at once, with a message', async () => {
  const env = await makeApp();
  const toasts = []; env.P.on('toast', (x) => toasts.push(x.msg));
  const before = (await env.H.devices()).list.length;
  env.main.devices.push({ name: 'mock/usb2', description: 'New USB Card' });
  await env.P.refreshDevices(); await settle();
  const d = await env.H.devices();
  assert.equal(d.list.length, before + 1);
  assert.ok(d.list.some(x => x.label === 'New USB Card'));
  assert.ok(toasts.some(t => /Sound card connected: “New USB Card”/.test(t)), toasts.join(' | '));
  await env.app.stop();
});
