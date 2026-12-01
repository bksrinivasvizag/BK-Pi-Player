// The TV screen's start screen (Settings › Start screen): shown for a minute when the Pi is
// switched on — the default picture, with the custom text, and QR codes to open the player on a phone (the
// phone remote and the full page) with the address and the remote key under them. It is made as one picture
// with ffmpeg: 1920×1080, or 1080×1920 for a vertical TV (the screen's mpv turns it like any picture).
//
// Text in English, Hindi (Devanagari) or Telugu — also mixed on one line: it is drawn by libass (ffmpeg's "ass"
// filter, as for subtitles), which joins the letters of these scripts properly and takes the font for each letter
// from the Pi's fonts (DejaVu Sans, Lohit Devanagari, Lohit Telugu — the installer adds them). ffmpeg's own
// drawtext did not: on a Pi 4 it left "शान्ति" without its ि and Telugu vowel signs apart.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const MAX_LINES = 4;
const INDIC_SCALE = 1.25;           // Lohit's letters are smaller than DejaVu's at the same size

// the script a line is written in (the font it needs)
function scriptOf(line) {
  if (/[ఀ-౿]/.test(line)) return 'telu';
  if (/[ऀ-ॿ]/.test(line)) return 'deva';
  return 'latin';
}
// the custom text as lines that fit: the person's own line breaks, long lines broken at spaces
function wrapText(text, maxChars) {
  const out = [];
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    let line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    while (line.length > maxChars) {
      let cut = line.lastIndexOf(' ', maxChars);
      if (cut < maxChars * 0.5) cut = maxChars;
      out.push(line.slice(0, cut).trim());
      line = line.slice(cut).trim();
    }
    if (line) out.push(line);
  }
  if (out.length > MAX_LINES) { out.length = MAX_LINES; out[MAX_LINES - 1] += '…'; }
  return out;
}
// where everything goes: a dark band at the bottom with the text, and the two QR codes (beside the text on a
// wide TV, under it on a tall one); folder: a last line with where the pictures are kept on the Pi
// each line's height: a Hindi / Telugu line is drawn a quarter bigger, and Lohit's lines are taller than
// DejaVu's (with the same spacing, "ॐ शान्ति" and the next line ran into each other on the test TV)
const lineH = (line, fs) => Math.round(scriptOf(line) === 'latin' ? fs * 1.3 : fs * INDIC_SCALE * 1.45);
const tops = (lines, fs, y0) => { let y = y0; return lines.map((l) => { const at = y; y += lineH(l, fs); return at; }); };
const linesH = (lines, fs) => lines.reduce((s, l) => s + lineH(l, fs), 0);
function layout({ vertical, qr, lines, folder = false }) {
  const W = vertical ? 1080 : 1920, H = vertical ? 1920 : 1080;
  const n = lines.length;
  if (!vertical) {
    const base = qr || n ? 330 : 0, extra = folder ? (base ? 44 : 70) : 0;
    const band = base + extra, top = H - band, q = 250;
    const textW = qr ? 1340 - 60 - 40 : W - 120;
    // the text fits between the top of the band and the address line: smaller when it would not
    let fs = n <= 2 ? 60 : n === 3 ? 50 : n === 4 ? 42 : 36;
    const room = base - 30 - (qr ? 66 : 20);
    if (n && linesH(lines, fs) > room) fs = Math.max(24, Math.floor(fs * room / linesH(lines, fs)));
    return {
      W, H, band, top, q, fs, textW,
      qr: qr ? [{ x: 1340, y: top + 22 }, { x: 1630, y: top + 22 }] : [],
      labelY: top + 22 + q + 6, labelSize: 26,
      text: tops(lines, fs, top + 30).map(y => ({ x: 60, y })),
      address: qr ? { x: 60, y: top + base - 52, size: 30 } : null,
      folder: folder ? { x: 60, y: H - (base ? 50 : 52), size: 26 } : null,
    };
  }
  const q = 280, fs = n <= 2 ? 58 : n === 3 ? 50 : n === 4 ? 44 : 40;
  const textH = n ? linesH(lines, fs) + 30 : 0;           // the band grows with the text
  const base = qr ? textH + q + 130 : textH ? textH + 40 : 0, extra = folder ? (base ? 44 : 70) : 0;
  const band = base + extra, top = H - band;
  return {
    W, H, band, top, q, fs, textW: W - 100,
    qr: qr ? [{ x: 210, y: top + textH + 20 }, { x: 590, y: top + textH + 20 }] : [],
    labelY: top + textH + 20 + q + 6, labelSize: 26,
    text: tops(lines, fs, top + 30).map(y => ({ x: 50, y })),
    address: qr ? { x: 50, y: top + base - 50, size: 28 } : null,
    folder: folder ? { x: 50, y: H - (base ? 48 : 52), size: 26 } : null,
  };
}
const charsFor = (textW, fs) => Math.max(10, Math.floor(textW / (fs * 0.58)));
// text for an ASS file: "{", "}" and "\" mean something there
const assText = (s) => String(s).replace(/\{/g, '(').replace(/\}/g, ')').replace(/\\/g, '/');
const assColor = (hex) => `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`.toUpperCase();     // 'ffd166' → &H0066D1FF

// the text of the start screen as an ASS "subtitle": every line at its place (top left / top centre).
// note: the first line(s) are a message ("Today's picture not found …"), in amber — true for one line, or how many
function startAss({ L, lines, qr, note = false, folder = '' }) {
  const gold = assColor('ffd166');
  const ev = (style, an, x, y, text, size) => `Dialogue: 0,0:00:00.00,9:00:00.00,${style},,0,0,0,,{\\an${an}\\pos(${Math.round(x)},${Math.round(y)})${size ? `\\fs${Math.round(size)}` : ''}}${assText(text)}`;
  const first = note === true ? 1 : +note || 0;           // the first line of the person's own text: bold
  const events = lines.map((line, i) => {
    const s = scriptOf(line);
    const style = i < first ? 'N' : i === first && s === 'latin' ? 'B' : 'T';
    return ev(style, 7, L.text[i].x, L.text[i].y, line, s === 'latin' ? 0 : L.fs * INDIC_SCALE);
  });
  if (qr) {
    events.push(ev('L', 8, L.qr[0].x + L.q / 2, L.labelY, 'Phone remote'), ev('L', 8, L.qr[1].x + L.q / 2, L.labelY, 'Full page'));
    if (L.address) events.push(ev('A', 7, L.address.x, L.address.y, `${qr.address}${qr.key ? `   ·   key: ${qr.key}` : ''}`));
  }
  if (L.folder && folder) events.push(ev('P', 7, L.folder.x, L.folder.y, folder));
  const style = (name, size, colour, bold) => `Style: ${name},DejaVu Sans,${size},${colour},${colour},&H00000000,&H80000000,${bold ? -1 : 0},0,0,0,100,100,0,0,1,0,2,7,0,0,0,1`;
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${L.W}`, `PlayResY: ${L.H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('T', L.fs, '&H00FFFFFF', false), style('B', L.fs, '&H00FFFFFF', true), style('N', L.fs, assColor('ffb454'), true),
    style('L', L.labelSize, gold, false), style('A', L.address ? L.address.size : 30, gold, false),
    style('P', L.folder ? L.folder.size : 26, assColor('c8d0e0'), false), '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, ''].join('\n');
}

// the picture behind, as the TV's Picture setting says: fit — the whole picture, above the text band (dark
// where it doesn't reach); fill — the whole screen, edges cut off; stretch
function background(L, fit) {
  if (fit === 'stretch') return `scale=${L.W}:${L.H}`;
  if (fit === 'fill') return `scale=${L.W}:${L.H}:force_original_aspect_ratio=increase,crop=${L.W}:${L.H}`;
  const h = L.H - L.band;
  return `scale=${L.W}:${h}:force_original_aspect_ratio=decrease,pad=${L.W}:${L.H}:(ow-iw)/2:(${h}-ih)/2:color=0x16213e`;
}
// the ffmpeg arguments → { args, layout, ass } (ass: the text, written to <name>.ass; ffmpeg runs in the work
// folder, so no path needs escaping). note: a message line above the text; folder: the last line — where the
// music and the pictures are kept on the Pi
function ffmpegArgs({ bg, vertical, qr, lines: text, note = '', folder = '', out, fit = 'fit', name = 'start' }) {
  const notes = Array.isArray(note) ? note : note ? [note] : [];          // a long message: on two lines
  const lines = [...notes, ...text];
  const L = layout({ vertical, qr: !!qr, lines, folder: !!folder });
  const args = ['-v', 'error', '-y'];
  args.push(...(bg ? ['-i', bg] : ['-f', 'lavfi', '-i', `color=c=0x16213e:s=${L.W}x${L.H}`]));
  if (qr) args.push('-i', 'qr-phone.png', '-i', 'qr-page.png');
  const f = [`[0:v]${bg ? background(L, fit) : `scale=${L.W}:${L.H}`},setsar=1,format=rgb24[bg]`];
  let last = 'bg';
  if (L.band) { f.push(`[${last}]drawbox=x=0:y=${L.top}:w=${L.W}:h=${L.band}:color=black@0.62:t=fill[band]`); last = 'band'; }
  if (qr) {
    f.push(`[1:v]scale=${L.q}:${L.q}:flags=neighbor[q1]`, `[2:v]scale=${L.q}:${L.q}:flags=neighbor[q2]`);
    f.push(`[${last}][q1]overlay=${L.qr[0].x}:${L.qr[0].y}[o1]`, `[o1][q2]overlay=${L.qr[1].x}:${L.qr[1].y}[o2]`);
    last = 'o2';
  }
  const hasText = lines.length || qr || folder;
  // (named apart from the picture: a player that sees "start.ass" beside "start.jpg" shows it as subtitles)
  f.push(`[${last}]${hasText ? `ass=${name}-text.ass` : 'null'}[out]`);
  args.push('-filter_complex', f.join(';'), '-map', '[out]', '-frames:v', '1', '-q:v', '3', out);
  return { args, layout: L, ass: hasText ? startAss({ L, lines, qr, note: notes.length, folder }) : '' };
}

// makes the picture in `dir` (<name>.jpg: "start" — the start screen, "default" — the default screen, the same
// with a message); same settings as last time → the same picture (not made again)
// opts: dir, name, bg (the default picture or ''), vertical, fit, text, note (a message line), links
//       ({ phone, page, address, key } or null), folder (the last line: where the music and pictures are, or ''),
//       ffmpeg, qrcode (tests)
async function makeStart(opts) {
  const { dir, bg = '', vertical = false, text = '', links = null, fit = 'fit', note = '', folder = '' } = opts;
  const name = opts.name === 'default' ? 'default' : 'start';
  const qr = links && links.phone && links.page ? links : null;
  let bgSig = '';
  if (bg) { try { const st = fs.statSync(bg); bgSig = `${bg}|${st.mtimeMs}|${st.size}`; } catch { bgSig = ''; } }
  const probe = layout({ vertical, qr: !!qr, lines: [...(note ? [note] : []), ...wrapText(text, 999)] });
  const chars = charsFor(probe.textW, probe.fs);
  const lines = wrapText(text, chars);
  const notes = note ? wrapText(note, chars) : [];         // (the text gets smaller when it all would not fit)
  const sig = crypto.createHash('sha1').update(JSON.stringify({ bgSig, vertical, lines, note, qr, fit, folder, v: 7 })).digest('hex');
  const out = path.join(dir, `${name}.jpg`);
  try { if (fs.readFileSync(path.join(dir, `${name}.sig`), 'utf8') === sig && fs.existsSync(out)) return { file: out, made: false }; } catch {}
  await fsp.mkdir(dir, { recursive: true });
  if (qr) {
    const QR = opts.qrcode || require('qrcode');
    const o = { margin: 2, width: 512, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } };
    await QR.toFile(path.join(dir, 'qr-phone.png'), qr.phone, o);
    await QR.toFile(path.join(dir, 'qr-page.png'), qr.page, o);
  }
  const part = `${name}.part.jpg`;
  const { args, ass } = ffmpegArgs({ bg: bgSig ? bg : '', vertical, qr, lines, note: notes, folder, fit, name, out: part });
  if (ass) await fsp.writeFile(path.join(dir, `${name}-text.ass`), ass);
  await fsp.unlink(path.join(dir, `${name}.ass`)).catch(() => {});        // the old name (shown as subtitles by mpv)
  const ok = await new Promise((resolve) => {
    let p, err = '';
    try { p = spawn(opts.ffmpeg || process.env.BKP_FFMPEG || 'ffmpeg', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve({ error: e.message }); }
    p.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 30000);
    p.on('error', (e) => { clearTimeout(t); resolve({ error: e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0 ? { ok: true } : { error: err.trim().split('\n').pop() || `ffmpeg stopped (${code})` }); });
  });
  if (!ok.ok) { await fsp.unlink(path.join(dir, part)).catch(() => {}); throw new Error(`The ${name} screen could not be made: ${ok.error}`); }
  await fsp.rename(path.join(dir, part), out);
  await fsp.writeFile(path.join(dir, `${name}.sig`), sig);
  return { file: out, made: true };
}

module.exports = { makeStart, ffmpegArgs, startAss, wrapText, layout, scriptOf, charsFor };
