// BK (Pi) Player — the Recorder's markers of a recording, kept the way Adobe Audition keeps them, so the file opens there (and in
// other editors) with "Marker 01", "Marker 02" … at their places:
//   WAV  — cue points with their names (the "cue " and "LIST adtl / labl" parts of the file)
//   MP3  — the XMP "CuePoint Markers" list, in the file's ID3 tag (a PRIV frame named XMP)
//   any  — a list beside the recording, in the layout of Audition's own "Export markers" (Markers panel › Import
//          markers reads it; Excel opens it). A FLAC file has no place Audition reads markers from: it gets the list.
// A marker: { name, frame } — frame counts the samples from the start of the recording, at `rate` a second.
const fs = require('fs'), fsp = fs.promises;

const pad2 = (n) => String(n).padStart(2, '0');
const markerName = (n) => `Marker ${pad2(n)}`;
const cleanName = (s) => String(s || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const listFile = (file) => String(file).replace(/\.[^.\\/]+$/, '') + ' markers.csv';
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// 0:07.250 · 12:31.000 · 1:02:03.500 — Audition's "decimal" time
function decimalTime(secs) {
  const ms = Math.max(0, Math.round(secs * 1000)), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${h ? `${h}:${pad2(m)}` : m}:${pad2(s)}.${String(ms % 1000).padStart(3, '0')}`;
}
function csvText(marks, rate) {
  const cell = (s) => String(s).replace(/[\t\r\n]+/g, ' ');
  return ['Name\tStart\tDuration\tTime Format\tType\tDescription',
    ...marks.map(m => `${cell(m.name)}\t${decimalTime(m.frame / rate)}\t0:00.000\tdecimal\tCue\t`)].join('\r\n') + '\r\n';
}
function xmpPacket(marks, rate) {
  return '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>\n'
    + '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n'
    + '  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/">\n'
    + '   <xmp:CreatorTool>BK (Pi) Player</xmp:CreatorTool>\n   <xmpDM:Tracks>\n    <rdf:Bag>\n     <rdf:li rdf:parseType="Resource">\n'
    + `      <xmpDM:trackName>CuePoint Markers</xmpDM:trackName>\n      <xmpDM:trackType>Cue</xmpDM:trackType>\n      <xmpDM:frameRate>f${rate}</xmpDM:frameRate>\n`
    + '      <xmpDM:markers>\n       <rdf:Seq>\n'
    + marks.map(m => `        <rdf:li rdf:parseType="Resource"><xmpDM:startTime>${Math.max(0, Math.round(m.frame))}</xmpDM:startTime><xmpDM:name>${xml(m.name)}</xmpDM:name></rdf:li>\n`).join('')
    + '       </rdf:Seq>\n      </xmpDM:markers>\n     </rdf:li>\n    </rdf:Bag>\n   </xmpDM:Tracks>\n  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end="w"?>';
}

// ---- WAV: "cue " + "LIST adtl" after the sound; the file's length in its head is put right ----
function wavChunks(marks) {
  const cue = Buffer.alloc(12 + marks.length * 24);
  cue.write('cue ', 0, 'latin1'); cue.writeUInt32LE(4 + marks.length * 24, 4); cue.writeUInt32LE(marks.length, 8);
  const labels = [];
  marks.forEach((m, i) => {
    const o = 12 + i * 24, pos = Math.min(0xFFFFFFFF, Math.max(0, Math.round(m.frame)));
    cue.writeUInt32LE(i + 1, o); cue.writeUInt32LE(pos, o + 4); cue.write('data', o + 8, 'latin1');
    cue.writeUInt32LE(0, o + 12); cue.writeUInt32LE(0, o + 16); cue.writeUInt32LE(pos, o + 20);
    const text = Buffer.concat([Buffer.from(m.name, 'utf8'), Buffer.from([0])]);
    const l = Buffer.alloc(12 + text.length + (text.length & 1));
    l.write('labl', 0, 'latin1'); l.writeUInt32LE(4 + text.length, 4); l.writeUInt32LE(i + 1, 8); text.copy(l, 12);
    labels.push(l);
  });
  const body = Buffer.concat(labels), list = Buffer.alloc(12);
  list.write('LIST', 0, 'latin1'); list.writeUInt32LE(4 + body.length, 4); list.write('adtl', 8, 'latin1');
  return Buffer.concat([cue, list, body]);
}
async function embedWav(file, marks) {
  const fh = await fsp.open(file, 'r+');
  try {
    const size = (await fh.stat()).size, head = Buffer.alloc(28);
    await fh.read(head, 0, 28, 0);
    const kind = head.toString('latin1', 0, 4);
    if ((kind !== 'RIFF' && kind !== 'RF64') || head.toString('latin1', 8, 12) !== 'WAVE') return false;
    const add = wavChunks(marks), at = size + (size & 1), total = at + add.length;
    if (kind === 'RIFF' && total - 8 > 0xFFFFFFFF) return false;
    if (kind === 'RF64' && head.toString('latin1', 12, 16) !== 'ds64') return false;
    if (at > size) await fh.write(Buffer.from([0]), 0, 1, size);
    await fh.write(add, 0, add.length, at);
    if (kind === 'RIFF') { const b = Buffer.alloc(4); b.writeUInt32LE(total - 8, 0); await fh.write(b, 0, 4, 4); }
    else { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(total - 8), 0); await fh.write(b, 0, 8, 20); }
    return true;
  } finally { await fh.close().catch(() => {}); }
}

// ---- MP3: a PRIV frame "XMP" in the ID3 tag at the start (the recorder leaves room there; without room the file is written anew) ----
const synchsafe = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const unsynch = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
function privFrame(marks, rate, ver) {
  const body = Buffer.concat([Buffer.from('XMP\0', 'latin1'), Buffer.from(xmpPacket(marks, rate), 'utf8')]);
  const head = Buffer.alloc(10);
  head.write('PRIV', 0, 'latin1');
  if (ver >= 4) synchsafe(body.length).copy(head, 4); else head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
}
async function embedMp3(file, marks, rate) {
  const fh = await fsp.open(file, 'r+');
  let rewrite = null;
  try {
    const size = (await fh.stat()).size, h = Buffer.alloc(10);
    await fh.read(h, 0, 10, 0);
    const tagged = h.toString('latin1', 0, 3) === 'ID3' && (h[3] === 3 || h[3] === 4) && !(h[5] & 0xC0);   // (no unsynchronisation, no extended header)
    if (h.toString('latin1', 0, 3) === 'ID3' && !tagged) return false;
    const ver = tagged ? h[3] : 4, tagLen = tagged ? unsynch(h, 6) : 0;
    const tag = Buffer.alloc(tagLen);
    if (tagLen) await fh.read(tag, 0, tagLen, 10);
    let end = 0;                                         // where the tag's frames end and its empty room starts
    while (end + 10 <= tagLen && tag[end] !== 0) {
      const len = ver >= 4 ? unsynch(tag, end + 4) : tag.readUInt32BE(end + 4);
      if (len <= 0 || end + 10 + len > tagLen) return false;
      end += 10 + len;
    }
    const frame = privFrame(marks, rate, ver);
    if (tagged && end + frame.length <= tagLen) { await fh.write(frame, 0, frame.length, 10 + end); return true; }
    // no room: tag (old frames + markers + a little room) and the sound, into a new file that takes the old one's place
    const room = 2048, newLen = end + frame.length + room;
    if (newLen > 0x0FFFFFFF) return false;
    const nh = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([ver, 0, 0]), synchsafe(newLen)]);
    rewrite = { head: Buffer.concat([nh, tag.subarray(0, end), frame, Buffer.alloc(room)]), from: tagged ? 10 + tagLen : 0, size };
  } finally { await fh.close().catch(() => {}); }
  const tmp = file + '.markers.tmp';
  try {
    await new Promise((res, no) => {
      const out = fs.createWriteStream(tmp);
      out.on('error', no); out.on('finish', res);
      out.write(rewrite.head);
      if (rewrite.from >= rewrite.size) return out.end();
      const inp = fs.createReadStream(file, { start: rewrite.from });
      inp.on('error', no); inp.pipe(out);
    });
    await fsp.rename(tmp, file);
    return true;
  } catch (err) { await fsp.unlink(tmp).catch(() => {}); throw err; }
}

const writeList = (file, marks, rate) => fsp.writeFile(listFile(file), csvText(marks, rate), 'utf8');
// the markers go into the finished file where its format has a place for them: true = they are in the file
async function embed(file, format, marks, rate) {
  if (!marks || !marks.length) return false;
  try {
    if (format === 'wav') return await embedWav(file, marks);
    if (format === 'mp3') return await embedMp3(file, marks, rate);
  } catch {}
  return false;
}

module.exports = { markerName, cleanName, listFile, decimalTime, csvText, xmpPacket, wavChunks, embedWav, embedMp3, embed, writeList };
