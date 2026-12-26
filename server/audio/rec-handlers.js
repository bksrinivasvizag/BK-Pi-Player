// The Recorder's requests (POST /api/q/<name>) and the object the audio player keeps (makeRecorder). See recorder.js,
// rec-inputs.js, rec-schedules.js. Every request answers { ok, msg?, error? } like the others.
const fsp = require('fs').promises;
const path = require('path');
const { Recorder, FORMATS, KBPS, RATE, INPUT_ID, SPLITS, SILENCES, MIN_FREE } = require('./recorder');
const { RecSchedules } = require('./rec-schedules');
const { cardOf } = require('./rec-inputs');

// the requests the operator lock keeps for the operator: what changes the Recorder's settings and its schedules
const REC_LOCKED = ['recSettings', 'recSchedSave', 'recSchedDelete', 'recSchedEnable'];
// the choices of "New file" and "Warn when no sound comes in", with their words (one list for every page)
const SPLIT_LIST = SPLITS.map(m => ({ value: m, label: !m ? 'One file for the whole recording' : m < 60 ? `Every ${m} minutes` : m === 60 ? 'Every hour, on the hour' : `Every ${m / 60} hours` }));
const SILENCE_LIST = SILENCES.map(v => ({ value: v, label: !v ? 'Never' : v < 60 ? `After ${v} seconds` : v === 60 ? 'After a minute' : `After ${v / 60} minutes` }));
// (a choice a page sent: one of the list, as a number)
const oneOf = (v, list) => v !== null && v !== '' && typeof v !== 'boolean' && list.includes(+v);
const NO_INPUT = 'A Raspberry Pi has no sound input of its own: connect a USB sound card with a microphone or line input — another card than the one the player plays on';

// o: { cfg (the audio settings), dataDir, musicDir, log, toast(msg, error), outCard: () → the player's sound output (its device
//      id, or a card name; '' = System default), clockOk: () → the Pi's clock is right, schedOn: () → the Scheduler is on,
//      folderOk(p) → may recordings be saved there, hist(lines) (the Schedule log),
//      tests: spawn(cmd, args, opts) → a child process, run(cmd, args) → its output, readFile(file) → text, freeSpace(dir) → bytes,
//      now: () → ms, schedTickMs, idleMs }
// → the Recorder, with: scheds (the recording schedules), recState(), cardBusy(id), recDownload(req, res, name),
//   begin() (finishes a recording a power cut left, starts the timers), close()
function makeRecorder(o = {}) {
  const rec = new Recorder(o);
  const scheds = new RecSchedules({ cfg: o.cfg, rec, log: o.log, toast: o.toast, clockOk: o.clockOk, schedOn: o.schedOn, now: o.now, tickMs: o.schedTickMs, hist: o.hist });
  rec.scheds = scheds;
  scheds.on('change', () => rec.changed());
  rec.recState = () => rec.state();
  rec.recDownload = (req, res, name) => rec.download(req, res, name);
  rec.begin = async () => {
    const r = await rec.recover().catch((e) => { rec.log(`recorder: a cut-off recording could not be finished (${e && e.message || e})`); return null; });
    rec.run(); scheds.run();
    return r;
  };
  const closeRec = rec.close.bind(rec);
  rec.close = async () => { scheds.close(); await closeRec(); };
  return rec;
}

// a WAV's length from its head (the others: unknown without reading them through)
async function wavSecs(file) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const head = Buffer.alloc(4096), { bytesRead } = await fh.read(head, 0, 4096, 0), size = (await fh.stat()).size;
    let at = 12, rate = 0, data = -1;
    while (at + 8 <= bytesRead) {
      const id = head.toString('latin1', at, at + 4), len = head.readUInt32LE(at + 4);
      if (id === 'fmt ' && at + 16 <= bytesRead) rate = head.readUInt32LE(at + 16);       // (bytes a second)
      if (id === 'data') { data = at + 8; break; }
      at += 8 + len + (len & 1);
    }
    return rate && data > 0 ? Math.max(0, size - data) / rate : undefined;
  } catch { return undefined; } finally { if (fh) await fh.close().catch(() => {}); }
}
const lenWords = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };
const sizeWords = (b) => b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`;
// about how big an hour is, in bytes, with these settings
const perHour = (s) => s.format === 'mp3' ? s.kbps * 125 * 3600 : RATE * 2 * (s.mono ? 1 : 2) * 3600 * (s.format === 'flac' ? 0.6 : 1);

// ctx: { player? } (not needed today; the pages get the Recorder's state from status.rec)
function recHandlers(rec, ctx = {}) {          // eslint-disable-line no-unused-vars
  const inputsReply = async () => {
    const { inputs, out } = await rec.inputs();
    return { inputs: inputs.map(({ id, label }) => ({ id, label })), outLabel: out.label || (out.card ? out.card : ''), ...(inputs.length ? {} : { note: NO_INPUT }) };
  };
  return {
    // the inputs the Recorder can record from (never the card the player plays on)
    async recInputs() {
      const r = await inputsReply(), s = rec.settings();
      return { ok: true, ...r, chosen: s.input, chosenName: s.inputName, chosenOk: !!s.input && r.inputs.some(d => d.id === s.input) };
    },
    // Settings › Recording and the Recorder's window: everything at once
    async recInfo() {
      const s = rec.settings(), folder = rec.folder(s);
      const [r, free] = await Promise.all([inputsReply(), rec.freeSpace(folder)]);
      return { ok: true, settings: s, state: rec.state(), ...r, chosenOk: !!s.input && r.inputs.some(d => d.id === s.input), folder, free,
        perHour: perHour(s), formats: Object.keys(FORMATS), kbpsList: KBPS, last: rec.lastSaved, defaultFolder: path.join(rec.musicDir || rec.dataDir, 'Recordings'),
        splitList: SPLIT_LIST, silenceList: SILENCE_LIST, minFree: MIN_FREE };
    },
    // p: any of { input, inputName, format, kbps, mono, gain, name, folder ('' = the default), askStop, markList,
    //             split (a new file every … minutes; 0: one file), silence (warn when no sound comes in for … seconds; 0: never) }
    async recSettings(p) {
      if (p.split !== undefined && !oneOf(p.split, SPLITS)) return { ok: false, error: 'New file: choose one of the list' };
      if (p.silence !== undefined && !oneOf(p.silence, SILENCES)) return { ok: false, error: 'Warn when no sound comes in: choose one of the list' };
      if (p.input !== undefined && p.input !== '') {
        const { inputs, out } = await rec.inputs();
        const d = inputs.find(x => x.id === p.input);
        // one of the inputs listed, or a card's input that is not connected now (the one saved): nothing else is an input
        if (!d && !INPUT_ID.test(String(p.input))) return { ok: false, error: 'Choose a sound input from the list' };
        if (!d && cardOf(p.input) && cardOf(p.input) === out.card) return { ok: false, error: `The player plays on “${out.label || out.card}” — the Recorder records from another sound card` };
        if (d && p.inputName === undefined) p = { ...p, inputName: d.label };
      }
      return rec.setSettings(p);
    },
    async recStart(p) {
      const r = await rec.start({ name: typeof p.name === 'string' ? p.name : undefined });
      return r.ok ? { ...r, msg: `Recording — ${r.file}` } : r;
    },
    recPause() { return rec.pause(true); },
    recResume() { return rec.pause(false); },
    async recStop() {
      const r = await rec.stop('stopped by hand');
      if (!r.ok) return r;
      const where = r.markers ? (r.markersIn === 'file' ? ` — ${r.markers} marker${r.markers === 1 ? '' : 's'} in the file` : ` — ${r.markers} marker${r.markers === 1 ? '' : 's'} in “${r.markerList}”`) : '';
      return { ...r, msg: `Saved: ${r.file} (${lenWords(r.secs)}, ${sizeWords(r.size)})${where}` };
    },
    recMark(p) {
      const r = rec.mark(typeof p.name === 'string' ? p.name : '');
      return r.ok ? { ...r, msg: r.same ? undefined : `${r.name} — ${lenWords(r.secs)}` } : r;
    },
    // p: { kind: 'in', mins | h + m } · { kind: 'at', time: 'HH:MM' } · { kind: 'off' }
    recStopAt(p) { return rec.stopAt(p); },
    recLevels() { return rec.levels(); },
    async recFiles() {
      const r = await rec.files(20);
      for (const f of r.files) if (/\.wav$/i.test(f.name) && !f.recording) { const s = await wavSecs(path.join(r.folder, f.name)); if (s !== undefined) f.secs = s; }
      return r;
    },
    recSchedList() { return rec.scheds.list(); },
    recSchedSave(p) { return rec.scheds.save(p.item); },
    recSchedEnable(p) { return rec.scheds.setEnabled(String(p.id || ''), p.enabled !== false && p.on !== false); },
    recSchedDelete(p) { return rec.scheds.remove(String(p.id || '')); },
  };
}

module.exports = { makeRecorder, recHandlers, REC_LOCKED, cardOf, wavSecs, perHour, SPLIT_LIST, SILENCE_LIST };
