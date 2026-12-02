// A sound card's own hardware volume (ALSA mixer). On a Pi without a screen nobody sees it, and it may be set
// low (a KT USB Audio card was found at 53 % = −23.5 dB, which made everything "very low"). When the player
// starts using a card it turns the card's playback controls to full, so the player's volume is the only one.
const { execFile } = require('child_process');

function run(args) {
  return new Promise((resolve) => execFile('amixer', args, { timeout: 5000 }, (err, out) => resolve(err ? '' : String(out))));
}
// `amixer -c CARD scontents` → names of the controls that set a playback volume
function playbackControls(text) {
  const out = []; let name = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^Simple mixer control '(.+)',(\d+)\s*$/.exec(line);
    if (m) { name = m[2] === '0' ? m[1] : `${m[1]},${m[2]}`; continue; }
    if (name && /^\s+Capabilities:.*(\bpvolume\b|\bvolume\b)/.test(line)) { out.push(name); name = null; }
  }
  return out;
}
const cardName = (id) => (/CARD=([^,]+)/.exec(String(id || '')) || [])[1] || '';
async function fullVolume(card) {
  if (process.platform !== 'linux' || !/^[A-Za-z0-9_-]{1,32}$/.test(card)) return [];
  const controls = playbackControls(await run(['-c', card, 'scontents']));
  for (const c of controls) await run(['-c', card, 'sset', c, '100%', 'unmute']);
  return controls;
}

module.exports = { playbackControls, cardName, fullVolume };
