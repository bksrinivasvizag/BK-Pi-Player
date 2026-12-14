// The Recorder's markers (server/audio/rec-markers.js, a port of the desktop's): the list beside a recording (Adobe
// Audition's layout), WAV cue points, MP3 XMP in the ID3 tag; and a WAV cut off by a power cut put right (recorder.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../server/audio/rec-markers');
const { repairWav } = require('../server/audio/recorder');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bkrec-'));
const marks = [{ n: 1, name: 'Marker 01', frame: 48000 * 7.25 }, { n: 2, name: 'Murli <start> & end', frame: 48000 * 3723.5 }];
// a WAV as ffmpeg writes it (-rf64 auto: a JUNK part kept for a 64-bit head), its lengths filled in or not
function wav(file, dataBytes, finished = true) {
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'latin1'); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(2, 10);
  fmt.writeUInt32LE(48000, 12); fmt.writeUInt32LE(48000 * 4, 16); fmt.writeUInt16LE(4, 20); fmt.writeUInt16LE(16, 22);
  const junk = Buffer.alloc(36); junk.write('JUNK', 0, 'latin1'); junk.writeUInt32LE(28, 4);
  const data = Buffer.alloc(8); data.write('data', 0, 'latin1'); data.writeUInt32LE(finished ? dataBytes : 0, 4);
  const head = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE', 'latin1'), junk, fmt, data]);
  head.writeUInt32LE(finished ? head.length - 8 + dataBytes : 0, 4);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.alloc(dataBytes, 1)]));
  return head.length;
}
// the chunks of a RIFF file: [{ id, at, len }]
function chunks(buf) {
  const out = [];
  for (let at = 12; at + 8 <= buf.length;) { const id = buf.toString('latin1', at, at + 4), len = buf.readUInt32LE(at + 4); out.push({ id, at, len }); at += 8 + len + (len & 1); }
  return out;
}

test('names, times and the list beside a recording (Audition’s layout)', () => {
  assert.equal(M.markerName(1), 'Marker 01');
  assert.equal(M.markerName(12), 'Marker 12');
  assert.equal(M.cleanName('  a\tb\nc  '), 'a b c');
  assert.equal(M.cleanName('x'.repeat(100)).length, 80);
  assert.equal(M.listFile('/r/Recording 2026-12-10 07-00-00.flac'), '/r/Recording 2026-12-10 07-00-00 markers.csv');
  assert.equal(M.decimalTime(7.25), '0:07.250');
  assert.equal(M.decimalTime(751), '12:31.000');
  assert.equal(M.decimalTime(3723.5), '1:02:03.500');
  const csv = M.csvText(marks, 48000);
  assert.equal(csv, 'Name\tStart\tDuration\tTime Format\tType\tDescription\r\nMarker 01\t0:07.250\t0:00.000\tdecimal\tCue\t\r\nMurli <start> & end\t1:02:03.500\t0:00.000\tdecimal\tCue\t\r\n');
  const x = M.xmpPacket(marks, 48000);
  assert.match(x, /<xmp:CreatorTool>BK \(Pi\) Player<\/xmp:CreatorTool>/);
  assert.match(x, /<xmpDM:startTime>348000<\/xmpDM:startTime><xmpDM:name>Marker 01<\/xmpDM:name>/);
  assert.match(x, /Murli &lt;start&gt; &amp; end/);
  assert.match(x, /<xmpDM:frameRate>f48000<\/xmpDM:frameRate>/);
});

test('WAV: cue points and their names after the sound; the file’s length in its head is put right', async () => {
  const dir = tmp(), f = path.join(dir, 'a.wav');
  wav(f, 4000);
  assert.equal(await M.embed(f, 'wav', marks, 48000), true);
  const b = fs.readFileSync(f);
  assert.equal(b.readUInt32LE(4), b.length - 8);
  const c = chunks(b);
  assert.deepEqual(c.map(x => x.id), ['JUNK', 'fmt ', 'data', 'cue ', 'LIST']);
  const cue = c.find(x => x.id === 'cue ');
  assert.equal(b.readUInt32LE(cue.at + 8), 2);                         // two points
  assert.equal(b.readUInt32LE(cue.at + 12 + 4), 348000);               // the first one's place, in samples
  assert.equal(b.toString('latin1', cue.at + 12 + 8, cue.at + 12 + 12), 'data');
  const list = c.find(x => x.id === 'LIST');
  assert.equal(b.toString('latin1', list.at + 8, list.at + 12), 'adtl');
  assert.ok(b.includes(Buffer.from('Murli <start> & end\0')));
});

test('MP3: the markers go into the ID3 tag’s room; without a tag the file gets one', async () => {
  const dir = tmp(), f = path.join(dir, 'a.mp3');
  // ID3v2.4 with a TSSE frame and room (ffmpeg's -metadata_header_padding)
  const frameBody = Buffer.from('\x03Lavf', 'latin1'), frame = Buffer.alloc(10 + frameBody.length);
  frame.write('TSSE', 0, 'latin1'); frame.writeUInt32BE(frameBody.length, 4); frameBody.copy(frame, 10);   // (small: the same in synchsafe)
  const tagLen = 8192, head = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, (tagLen >> 14) & 127, (tagLen >> 7) & 127, tagLen & 127]);
  const tag = Buffer.alloc(tagLen); frame.copy(tag, 0);
  const sound = Buffer.alloc(5000, 0xAB);
  fs.writeFileSync(f, Buffer.concat([head, tag, sound]));
  assert.equal(await M.embed(f, 'mp3', marks, 48000), true);
  const b = fs.readFileSync(f);
  assert.equal(b.length, 10 + tagLen + sound.length);                  // (into the room: the file stays as long)
  const at = b.indexOf('PRIV');
  assert.equal(at, 10 + frame.length);
  assert.equal(b.toString('latin1', at + 10, at + 14), 'XMP\0');
  assert.ok(b.includes(Buffer.from('<xmpDM:name>Marker 01</xmpDM:name>')));
  assert.ok(b.subarray(10 + tagLen).equals(sound));

  const g = path.join(dir, 'b.mp3');
  fs.writeFileSync(g, sound);
  assert.equal(await M.embed(g, 'mp3', marks, 48000), true);
  const c = fs.readFileSync(g);
  assert.equal(c.toString('latin1', 0, 3), 'ID3');
  assert.ok(c.includes(Buffer.from('XMP\0', 'latin1')));
  assert.ok(c.subarray(c.length - sound.length).equals(sound));
  assert.equal(fs.existsSync(g + '.markers.tmp'), false);
});

test('FLAC keeps its markers in the list beside it; writeList writes that list', async () => {
  const dir = tmp(), f = path.join(dir, 'a.flac');
  fs.writeFileSync(f, 'fLaC....');
  assert.equal(await M.embed(f, 'flac', marks, 48000), false);
  await M.writeList(f, marks, 48000);
  assert.match(fs.readFileSync(path.join(dir, 'a markers.csv'), 'utf8'), /^Name\tStart/);
  assert.equal(await M.embed(f, 'wav', [], 48000), false);
});

test('a WAV cut off by a power cut gets its lengths put right', async () => {
  const dir = tmp(), f = path.join(dir, 'cut.wav');
  const headLen = wav(f, 9600, false);
  const before = fs.readFileSync(f);
  assert.equal(before.readUInt32LE(4), 0);
  assert.equal(await repairWav(f), true);
  const b = fs.readFileSync(f);
  assert.equal(b.toString('latin1', 0, 4), 'RIFF');
  assert.equal(b.readUInt32LE(4), b.length - 8);
  assert.equal(b.readUInt32LE(headLen - 4), 9600);
  // and then its markers go in as usual
  assert.equal(await M.embed(f, 'wav', marks.slice(0, 1), 48000), true);
  assert.deepEqual(chunks(fs.readFileSync(f)).map(x => x.id), ['JUNK', 'fmt ', 'data', 'cue ', 'LIST']);
  // not a WAV: left alone
  const g = path.join(dir, 'x.wav'); fs.writeFileSync(g, 'hello world, not a wav file at all');
  assert.equal(await repairWav(g), false);
});
