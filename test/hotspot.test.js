// Settings › Network › Phone hotspot: the Pi's own Wi-Fi network (server/system.js hotspot*, deploy/bk-helper hotspot-*,
// web/hotspot.js). There is no Pi here: the server side runs with a pretend nmcli, and the helper's own functions run in bash
// with a pretend nmcli, so the NetworkManager file they write is checked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { System } = require('../server/system');
const { tmpDir } = require('./helpers');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const ETH = '75a1216a-9d1a-30cd-8aca-ace5526ec021', WIFI = 'a58112ba-aacb-394e-be26-25646959fa3f', AP = '0b4f3c9e-5d2a-4f61-9a77-1c2d3e4f5a6b';

// the Pi as nmcli shows it: a cable, Wi-Fi with one saved network, and (hotspot: null | {active}) the hotspot's profile
function hsSys({ radio = 'enabled', cable = true, wifiDev = true, hotspot = null, iw = '', helperCode = 0, country = 'IN', cfgData = {} } = {}) {
  const calls = [], dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'cmdline.txt'), `console=serial0,115200 root=PARTUUID=1234-02 rootwait ${country ? `cfg80211.ieee80211_regdom=${country} ` : ''}quiet\n`);
  fs.writeFileSync(path.join(dir, 'iso3166.tab'), 'GB\tBritain (UK)\nIN\tIndia\n');
  fs.writeFileSync(path.join(dir, 'zone.tab'), 'IN\t+2232+08822\tAsia/Kolkata\n');
  const nm = async (args) => {
    const a = args.join(' ');
    if (a === '-t -f DEVICE,TYPE,STATE dev') return `eth0:ethernet:${cable ? 'connected' : 'unavailable'}\n${wifiDev ? 'wlan0:wifi:connected\n' : ''}lo:loopback:connected (externally)\n`;
    if (a === 'radio wifi') return radio + '\n';
    if (a === '-t -f UUID,TYPE,NAME,ACTIVE con show') return `${ETH}:802-3-ethernet:netplan-eth0:yes\n${WIFI}:802-11-wireless:netplan-wlan0-HH Office:${hotspot && hotspot.active ? 'no' : 'yes'}\n${hotspot ? `${AP}:802-11-wireless:BK Player hotspot:${hotspot.active ? 'yes' : 'no'}\n` : ''}`;
    if (a === `-g 802-11-wireless.ssid,802-11-wireless.hidden,802-11-wireless.mode con show ${WIFI}`) return 'HH Office\nno\ninfrastructure\n';
    if (a === `-g 802-11-wireless.ssid,802-11-wireless.hidden,802-11-wireless.mode con show ${AP}`) return 'BK-Player-ab12\nno\nap\n';
    if (a === '-g IP4.ADDRESS device show wlan0') return '10.42.0.1/24\n';
    // the cable and Wi-Fi that are up (the hotspot, when it is on, is one of them)
    if (a === '-t -f UUID,TYPE,DEVICE,NAME con show --active') return `${ETH}:802-3-ethernet:eth0:netplan-eth0\n${hotspot && hotspot.active ? `${AP}:802-11-wireless:wlan0:BK Player hotspot\n` : `${WIFI}:802-11-wireless:wlan0:netplan-wlan0-HH Office\n`}`;
    if (a === `-g 802-11-wireless.mode con show ${AP}`) return 'ap\n';
    if (a === `-g 802-11-wireless.mode con show ${WIFI}`) return 'infrastructure\n';
    if (a.startsWith('-g ipv4.method')) return 'auto\n\n\n\n';
    if (a.startsWith('-g IP4.ADDRESS,IP4.GATEWAY,IP4.DNS device show')) return '192.168.20.124/24\n192.168.20.1\n192.168.20.1\n';
    return '';
  };
  const data = { ...cfgData };
  const cfg = { get: (k, d) => (data[k] === undefined ? d : data[k]), set: (p) => Object.assign(data, p) };
  const sys = new System({ cfg, dataDir: dir, version: '1', port: 8080, linux: true, nmcli: nm, iw: async () => iw,
    timedatectl: async () => 'Asia/Kolkata\n',
    regionFiles: { cmdline: path.join(dir, 'cmdline.txt'), iso3166: path.join(dir, 'iso3166.tab'), zonetab: path.join(dir, 'zone.tab') },
    run: async (args, input) => { calls.push({ args, input }); return { code: helperCode, err: helperCode ? 'bk-helper: Could not start the hotspot — is Wi-Fi on, and is the country set?' : '', out: '' }; } });
  return { sys, calls, data };
}

test('hotspot status: not saved yet · saved and off · on (its address, the phones that joined) · Wi-Fi off · no Wi-Fi · on a PC', async () => {
  const first = await hsSys().sys.hotspotInfo();
  assert.deepEqual([first.available, first.radio, first.country, first.cable, first.configured, first.on, first.start], [true, true, 'IN', true, false, false, 'off']);
  const saved = await hsSys({ hotspot: { active: false }, cfgData: { hotspot: { ssid: 'BK-Player-ab12', pass: 'tiger-lily-9', start: 'fallback' } } }).sys.hotspotInfo();
  assert.deepEqual([saved.configured, saved.on, saved.ssid, saved.password, saved.start, saved.address], [true, false, 'BK-Player-ab12', 'tiger-lily-9', 'fallback', '10.42.0.1']);
  const iw = 'Station aa:bb:cc:dd:ee:01 (on wlan0)\n\tinactive time:\t100 ms\nStation aa:bb:cc:dd:ee:02 (on wlan0)\n\tinactive time:\t900 ms\n';
  const on = await hsSys({ hotspot: { active: true }, iw, cfgData: { hotspot: { ssid: 'BK-Player-ab12', pass: 'tiger-lily-9', start: 'off' } } }).sys.hotspotInfo();
  assert.deepEqual([on.on, on.address, on.clients, on.port], [true, '10.42.0.1', 2, 8080]);
  assert.equal((await hsSys({ hotspot: { active: true }, iw: '' }).sys.hotspotInfo()).clients, null, 'unknown when iw says nothing');
  assert.equal((await hsSys({ radio: 'disabled' }).sys.hotspotInfo()).radio, false);
  assert.equal((await hsSys({ cable: false }).sys.hotspotInfo()).cable, false);
  assert.equal((await hsSys({ country: '' }).sys.hotspotInfo()).country, '');
  const none = await hsSys({ wifiDev: false }).sys.hotspotInfo();
  assert.deepEqual([none.available, none.why], [false, 'This Pi has no Wi-Fi']);
  const pc = new System({ cfg: { get: () => undefined }, dataDir: tmpDir(), version: '1', port: 8080, linux: false });
  assert.equal((await pc.hotspotInfo()).available, false);
  assert.equal((await pc.hotspotOn()).ok, false);
});

test('hotspot: the name and password are checked first; the password goes to the helper on stdin only, and is kept for the page', async () => {
  const { sys, calls, data } = hsSys();
  assert.match((await sys.hotspotSet({ ssid: '', password: 'longenough1' })).error, /hotspot name/);
  assert.match((await sys.hotspotSet({ ssid: 'x'.repeat(33), password: 'longenough1' })).error, /32/);
  assert.match((await sys.hotspotSet({ ssid: 'Pi', password: 'short' })).error, /8 to 63/);
  assert.match((await sys.hotspotSet({ ssid: 'Pi', password: 'café-café-1' })).error, /8 to 63/, 'no accents in a Wi-Fi password');
  assert.equal(calls.length, 0, 'nothing reached the helper');
  assert.equal(data.hotspot, undefined, 'nothing kept');
  const r = await sys.hotspotSet({ ssid: "John's Pi", password: 'secret pass 123', start: 'fallback' });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], { args: ['hotspot-set', "John's Pi", 'fallback'], input: 'secret pass 123\n' });
  assert.ok(!calls[0].args.join(' ').includes('secret'), 'the password is not an argument');
  assert.deepEqual(data.hotspot, { ssid: "John's Pi", pass: 'secret pass 123', start: 'fallback' });
  // an unknown start falls back to "only when turned on"
  await sys.hotspotSet({ ssid: 'Pi', password: 'longenough1', start: 'sometimes' });
  assert.deepEqual(calls.at(-1).args, ['hotspot-set', 'Pi', 'off']);
  // the helper refuses: nothing is kept as saved
  const bad = hsSys({ helperCode: 1, cfgData: { hotspot: { ssid: 'Old', pass: 'oldoldold1', start: 'off' } } });
  assert.equal((await bad.sys.hotspotSet({ ssid: 'New', password: 'newnewnew1' })).ok, false);
  assert.equal(bad.data.hotspot.ssid, 'Old');
});

test('hotspot: when it starts by itself, on, off — the helper gets checked words; "on" needs the Wi-Fi country', async () => {
  const { sys, calls, data } = hsSys({ cfgData: { hotspot: { ssid: 'Pi', pass: 'longenough1', start: 'off' } } });
  assert.match((await sys.hotspotStart({ start: 'always' })).error, /Choose when/);
  assert.equal(calls.length, 0);
  for (const start of ['on', 'fallback', 'off']) { assert.equal((await sys.hotspotStart({ start })).ok, true); assert.deepEqual(calls.at(-1), { args: ['hotspot-auto', start], input: undefined }); assert.equal(data.hotspot.start, start); }
  assert.deepEqual(data.hotspot, { ssid: 'Pi', pass: 'longenough1', start: 'off' }, 'the name and password stay');
  assert.equal((await sys.hotspotOn()).ok, true);
  assert.deepEqual(calls.at(-1).args, ['hotspot-on']);
  assert.equal((await sys.hotspotOff()).ok, true);
  assert.deepEqual(calls.at(-1).args, ['hotspot-off']);
  const noCountry = hsSys({ country: '' });
  assert.match((await noCountry.sys.hotspotOn()).error, /country/);
  assert.equal(noCountry.calls.length, 0, 'the helper is not asked without a country');
  const bad = hsSys({ helperCode: 1 });
  assert.match((await bad.sys.hotspotOn()).error, /Could not start the hotspot/);
});

test('the hotspot is not a Wi-Fi network to join and not a connection to give a fixed address', async () => {
  const { sys } = hsSys({ hotspot: { active: true } });
  const w = await sys.wifiInfo();
  assert.deepEqual(w.saved.map(s => s.ssid), ['HH Office'], 'only the saved networks to join');
  const n = await sys.netInfo();
  assert.deepEqual(n.conns.map(c => c.kind), ['cable'], 'only the cable: the hotspot (10.42.0.1) has no fixed-address panel');
  const off = hsSys({ hotspot: { active: false } });
  assert.deepEqual((await off.sys.wifiInfo()).saved.map(s => s.ssid), ['HH Office']);
  assert.deepEqual((await off.sys.netInfo()).conns.map(c => c.kind), ['cable', 'wifi'], 'with the hotspot off the Pi\'s own Wi-Fi network is listed as before');
});

// ---- the helper's own functions, run in bash with a pretend nmcli: the NetworkManager file they write ----
function helperRun(script) {
  const bash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' });
  if (bash.status !== 0) return null;
  const src = read('deploy/bk-helper').replace(/\r/g, '');
  const from = src.indexOf('NMDIR=/etc/NetworkManager/system-connections'), to = src.indexOf('set_timezone() {');
  assert.ok(from > 0 && to > from, 'the Wi-Fi and hotspot functions are where the test looks for them');
  const dir = tmpDir('hs');
  const prog = [
    'set -u',
    `RE_UUID='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
    'die() { echo "bk-helper: $*" >&2; exit 1; }',
    src.slice(from, to).replace('NMDIR=/etc/NetworkManager/system-connections', `NMDIR='${dir.replace(/\\/g, '/')}'`),
    `LOG='${dir.replace(/\\/g, '/')}/nmcli.log'`,
    'nmcli() { echo "nmcli $*" >> "$LOG"; case "$*" in "-t -f UUID con show --active") [ -n "${ACTIVE:-}" ] && echo "$ACTIVE";; esac; return 0; }',
    'wifi_dev() { echo wlan0; }',
    'wifi_on_check() { [ -z "${RADIO_OFF:-}" ] || die "Wi-Fi is off — turn it on first"; }',
    'cat() { if [ "${1:-}" = /proc/sys/kernel/random/uuid ]; then echo 11111111-2222-3333-4444-555555555555; else command cat "$@"; fi; }',
    script,
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'prog.sh'), prog);                // (kept in the temp folder: what the run did, for a test that fails)
  const r = spawnSync('bash', [path.join(dir, 'prog.sh')], { encoding: 'utf8' });
  const file = path.join(dir, 'bk-hotspot.nmconnection');
  return { ...r, dir, file, keyfile: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, log: fs.existsSync(path.join(dir, 'nmcli.log')) ? fs.readFileSync(path.join(dir, 'nmcli.log'), 'utf8') : '' };
}

test('helper hotspot-set: one WPA2 access point file for NetworkManager (address 10.42.0.1), the password from stdin, never on a command line', (t) => {
  const r = helperRun('printf "%s\\n" "pass word\\\\9" | hotspot_set "My Pi\'s" fallback; echo "exit=$?"');
  if (!r) return t.skip('no bash here');
  assert.match(r.stdout, /exit=0/, r.stderr);
  const k = r.keyfile;
  assert.ok(k, 'the file is written');
  assert.match(k, /^\[connection\]\nid=BK Player hotspot\nuuid=11111111-2222-3333-4444-555555555555\ntype=wifi\ninterface-name=wlan0\nautoconnect=true\nautoconnect-priority=-10\n/);
  assert.match(k, /\[wifi\]\nmode=ap\nssid=\d+(;\d+)*;\nband=bg\nhidden=false\n/);
  assert.match(k, /\[wifi-security\]\nkey-mgmt=wpa-psk\nproto=rsn;\npairwise=ccmp;\ngroup=ccmp;\npsk=pass\\sword\\\\9\n/);
  assert.match(k, /\[ipv4\]\nmethod=shared\naddress1=10\.42\.0\.1\/24\n\n\[ipv6\]\nmethod=ignore\n/);
  assert.ok(!r.log.includes('pass'), 'no password in any nmcli call');
  assert.match(r.log, /nmcli con reload/);
  assert.ok(!/con up/.test(r.log), 'it was not on, so it is not started');
  // the name, written as a list of bytes (any name is safe in the file): "My Pi's" = 77 121 32 80 105 39 115
  assert.match(k, /ssid=77;121;32;80;105;39;115;\n/);
});

test('helper hotspot-set: start modes, a second save keeps the profile (same uuid), and one that is on starts again with the new settings', (t) => {
  const mode = (m) => helperRun(`printf 'longenough1\\n' | hotspot_set "Pi" ${m}`);
  if (!mode('off')) return t.skip('no bash here');
  assert.match(mode('off').keyfile, /autoconnect=false\nautoconnect-priority=0\n/);
  assert.match(mode('on').keyfile, /autoconnect=true\nautoconnect-priority=100\n/);
  assert.match(mode('fallback').keyfile, /autoconnect=true\nautoconnect-priority=-10\n/);
  assert.match(helperRun(`printf 'longenough1\\n' | hotspot_set "Pi" sometimes; echo "exit=$?"`).stderr, /usage/);
  // saved again: the same profile (its uuid is read from the file), started again when it was on
  const again = helperRun(`printf 'longenough1\\n' | hotspot_set "Pi" off; printf 'othersecret1\\n' | ACTIVE=11111111-2222-3333-4444-555555555555 hotspot_set "Pi 2" on; echo "exit=$?"`);
  assert.match(again.stdout, /exit=0/, again.stderr);
  assert.match(again.keyfile, /uuid=11111111-2222-3333-4444-555555555555\n/);
  assert.match(again.keyfile, /psk=othersecret1\n/);
  assert.match(again.log, /nmcli --wait 40 con up uuid 11111111-2222-3333-4444-555555555555/);
});

test('helper hotspot-set: a short or odd password, a long name, or an unknown start is refused and nothing is written', (t) => {
  const bad = (cmd) => helperRun(`${cmd}; echo "exit=$?"`);
  if (!bad('true')) return t.skip('no bash here');
  for (const [cmd, why] of [
    [`printf 'short\\n' | hotspot_set "Pi" off`, /8 to 63/],
    [`printf '%s\\n' "$(printf 'x%.0s' $(seq 1 64))" | hotspot_set "Pi" off`, /8 to 63/],
    [`printf 'longenough1\\n' | hotspot_set "$(printf 'n%.0s' $(seq 1 33))" off`, /32 characters/],
    [`printf 'longenough1\\n' | hotspot_set "" off`, /network name/],
  ]) { const r = bad(cmd); assert.match(r.stderr, why, cmd); assert.equal(r.keyfile, null, cmd + ' — nothing written'); }
});

test('helper hotspot-on / off / auto: they need the saved profile; off goes back to the saved Wi-Fi; auto only changes when it starts', (t) => {
  const none = helperRun('hotspot_on; echo "exit=$?"');
  if (!none) return t.skip('no bash here');
  assert.match(none.stderr, /Set the hotspot's name and password first/);
  const setUp = `printf 'longenough1\\n' | hotspot_set "Pi" off;`;
  const on = helperRun(`${setUp} hotspot_on; echo "exit=$?"`);
  assert.match(on.stdout, /exit=0/);
  assert.match(on.log, /nmcli --wait 40 con up uuid 11111111-2222-3333-4444-555555555555/);
  assert.match(helperRun(`${setUp} RADIO_OFF=1 hotspot_on; echo "exit=$?"`).stderr, /Wi-Fi is off/);
  const off = helperRun(`${setUp} hotspot_off; echo "exit=$?"`);
  assert.match(off.stdout, /exit=0/);
  assert.match(off.log, /nmcli con down uuid 11111111-2222-3333-4444-555555555555[\s\S]*nmcli dev connect wlan0/);
  assert.equal(helperRun('hotspot_off; echo "exit=$?"').stdout.trim(), 'exit=0', 'off without a hotspot is fine');
  const auto = helperRun(`${setUp} hotspot_auto fallback; echo "exit=$?"`);
  assert.match(auto.log, /nmcli con mod uuid 11111111-2222-3333-4444-555555555555 connection\.autoconnect yes connection\.autoconnect-priority -10/);
  assert.match(helperRun(`${setUp} hotspot_auto often; echo "exit=$?"`).stderr, /usage/);
});

test('the helper\'s command table, the installer and the pages know the hotspot', () => {
  const helper = read('deploy/bk-helper');
  for (const c of ['hotspot-set)  [ $# -eq 2 ]', 'hotspot-on)   [ $# -eq 0 ]', 'hotspot-off)  [ $# -eq 0 ]', 'hotspot-auto) [ $# -eq 1 ]']) assert.ok(helper.includes(c), c);
  assert.match(read('deploy/install.sh'), /\bdnsmasq-base\b/, 'NetworkManager shares the Pi\'s address with the phones through dnsmasq');
  // the same card on both pages: the markup, the styles, the script; each page reads it after its own Wi-Fi card
  for (const [html, js] of [['web/index.html', 'web/settings.js'], ['audio/web/index.html', 'audio/web/app.js']]) {
    const h = read(html);
    assert.match(h, /<link rel="stylesheet" href="\/hotspot\.css">/, html);
    assert.match(h, /<div id="wifiBox"[^\n]*<\/div>\s*<div id="hotspotBox"/, html + ': below the Wi-Fi card');
    assert.match(h, /<script src="\/hotspot\.js"><\/script>/, html);
    assert.match(read(js), /renderWifi\(\); \} window\.loadHotspot\?\.\(\); \}\);/, js + ': the hotspot is read after the Wi-Fi');
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'web', 'hotspot.js')) && fs.existsSync(path.join(__dirname, '..', 'web', 'hotspot.css')));
  // the card uses only what both pages have
  const card = read('web/hotspot.js');
  for (const h of ['hotspot', 'hotspotSet', 'hotspotStart', 'hotspotOn', 'hotspotOff']) { assert.ok(card.includes(`'${h}'`), h + ' is asked by the card'); assert.ok(read('server/handlers.js').includes(`${h}:`) && read('server/audio/handlers.js').includes(`${h}:`), h + ' is answered by both pages'); }
  assert.match(read('API.md'), /hotspotSet \{ssid, password, start\}/);
});

test('the join QR text: a phone\'s camera reads WIFI:T:WPA;S:name;P:password;; (\\ ; , : " are escaped)', () => {
  const src = read('web/hotspot.js');
  const wq = new Function('s', 'return String(s).replace(' + src.match(/const wq = \(s\) => String\(s\)\.replace\((.*?)\);/)[1] + ", '\\\\$1');")
  assert.equal(wq('My;Pi:5,"G"\\x'), 'My\\;Pi\\:5\\,\\"G\\"\\\\x');
  assert.equal(wq('plain name'), 'plain name');
});
