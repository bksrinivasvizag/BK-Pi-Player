// The Recorder's sound inputs on the Pi: the ALSA sound cards that can record (a USB sound card's microphone or line
// input, a USB mixer). A Raspberry Pi has no sound input of its own (its headphone jack and HDMI ports only play), so
// recording needs a USB sound card with an input.
//
// The user's rule: the Recorder records from ANOTHER sound card than the one the player plays on. That card is never
// offered as an input (and a start on it is refused — recorder.js). When the player plays on "System default", the card
// ALSA uses for that is the one left out: the card named in /etc/asound.conf (defaults.pcm.card), else card 0.
const fs = require('fs');
const { execFile } = require('child_process');

// "alsa/default:CARD=Device" · "plughw:CARD=Device,DEV=0" → "Device" ('' when it names no card: the system default)
const cardOf = (id) => (/CARD=([^,\s]+)/.exec(String(id || '')) || [])[1] || '';

function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 5000 }, (err, out) => resolve(err ? '' : String(out || ''))));
}
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// `arecord -l` → the cards that can record, one entry per card (its first capture device):
//   card 2: Device [USB Audio Device], device 0: USB Audio [USB Audio]
function parseArecord(text) {
  const byCard = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^card (\d+): ([^\s[]+) \[([^\]]*)\], device (\d+):/.exec(line.trim());
    if (!m || byCard.has(m[2])) continue;
    byCard.set(m[2], { index: +m[1], card: m[2], name: m[3].trim(), dev: +m[4] });
  }
  return [...byCard.values()];
}
// `/proc/asound/cards` → { index: id }:   " 2 [Device         ]: USB-Audio - USB Audio Device"
function parseCards(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+\[([^\]\s]+)\s*\]:/.exec(line);
    if (m) out[+m[1]] = m[2];
  }
  return out;
}
// the card ALSA plays "default" on: /etc/asound.conf's defaults.pcm.card (a number or a name), else card 0
function defaultCard(cardsText, asoundConf) {
  const cards = parseCards(cardsText);
  const m = /^\s*defaults\.pcm\.card\s+["']?([^\s"']+)/m.exec(String(asoundConf || ''));
  if (m) return /^\d+$/.test(m[1]) ? cards[+m[1]] || '' : m[1];
  return cards[0] || '';
}
// "USB Audio Device" (the card's name), as the player names its cards ("Headphone jack", "HDMI 0")
function inputLabel(c) {
  const hdmi = /^vc4hdmi(\d)$/.exec(c.card);
  if (hdmi) return `HDMI ${hdmi[1]}`;
  if (/^Headphones$/i.test(c.card)) return 'Headphone jack';
  return c.name || c.card;
}

// o: { run (cmd, args) → stdout text, readFile (file) → text, outCard: () → the player's card ('' = System default) }
// → { inputs: [{ id, label, card }] (without the player's card), out: { card, label } (the card left out), all: […] }
async function listInputs(o = {}) {
  const r = o.run || run, rf = o.readFile || readText;
  const found = parseArecord(await r('arecord', ['-l']));
  const all = found.map(c => ({ id: `plughw:CARD=${c.card},DEV=${c.dev}`, label: inputLabel(c), card: c.card }));
  const seen = new Map();
  for (const d of all) { const n = (seen.get(d.label) || 0) + 1; seen.set(d.label, n); if (n > 1) d.label += ` (${n})`; }
  let outCard = '';
  try { outCard = String((o.outCard && o.outCard()) || ''); } catch {}
  if (!outCard) outCard = defaultCard(rf('/proc/asound/cards'), rf('/etc/asound.conf'));
  const outIn = all.find(d => d.card === outCard);
  return { inputs: all.filter(d => d.card !== outCard), out: { card: outCard, label: outIn ? outIn.label : '' }, all };
}

module.exports = { listInputs, parseArecord, parseCards, defaultCard, cardOf, inputLabel, run, readText };
