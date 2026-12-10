// A sound card's own hardware volume (ALSA mixer). On a Pi without a screen nobody sees it, and it may be set
// low (a KT USB Audio card was found at 53 % = −23.5 dB, which made everything "very low"). When the player
// starts using a card it turns the card's playback controls to full, so the player's volume is the only one.
// Something else on the Pi may turn it down again later (a login as a user started PipeWire / WirePlumber, which
// set a USB card to 40 % = −22.5 dB: scheduled songs played very quiet on some days) — so the player checks it
// again before every song and once a minute (player.js: hwCheck). A check is one amixer call when nothing is wrong.
const { execFile } = require('child_process');

function run(args) {
  return new Promise((resolve) => execFile('amixer', args, { timeout: 5000 }, (err, out) => resolve(err ? '' : String(out))));
}
// `amixer -c CARD scontents` → its playback controls: [{ name, low }] — low: not at full now (a channel below
// 100 % or switched off; a control whose level the text doesn't say counts as low, so it is set anyway)
function controls(text) {
  const out = []; let cur = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^Simple mixer control '(.+)',(\d+)\s*$/.exec(line);
    if (m) { cur = { name: m[2] === '0' ? m[1] : `${m[1]},${m[2]}`, play: false, seen: false, low: false }; out.push(cur); continue; }
    if (!cur) continue;
    if (/^\s+Capabilities:.*(\bpvolume\b|\bvolume\b)/.test(line)) { cur.play = true; continue; }
    // "  Front Left: Playback 15 [50%] [-22.50dB] [on]" · "  Mono: 255 [100%] [0.00dB]" (one volume for both ways)
    const c = /^\s+[A-Z][\w ]*:\s+(?:Playback\s+)?-?\d+\s+\[(\d+)%\](?:\s+\[[^\]]*dB\])?(?:\s+\[(on|off)\])?/.exec(line);
    if (c) { cur.seen = true; if (+c[1] < 100 || c[2] === 'off') cur.low = true; }
  }
  return out.filter(c => c.play).map(c => ({ name: c.name, low: c.low || !c.seen }));
}
// names of the controls that set a playback volume
const playbackControls = (text) => controls(text).map(c => c.name);
// of those, the ones that are not at full now
const lowControls = (text) => controls(text).filter(c => c.low).map(c => c.name);
const cardName = (id) => (/CARD=([^,]+)/.exec(String(id || '')) || [])[1] || '';
// the card's playback controls to full; answers the ones it had to turn up (none: it was at full already)
async function fullVolume(card) {
  if (process.platform !== 'linux' || !/^[A-Za-z0-9_-]{1,32}$/.test(card)) return [];
  const low = lowControls(await run(['-c', card, 'scontents']));
  for (const c of low) await run(['-c', card, 'sset', c, '100%', 'unmute']);
  return low;
}

module.exports = { playbackControls, lowControls, cardName, fullVolume };
