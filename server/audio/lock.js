// The operator lock (as the desktop player's): a PIN (4 to 8 digits) for Settings and the Scheduler — a lock against
// changes made by mistake by people who only play the music, not a safe. Only a salted scrypt hash is kept, in the audio
// settings ("operatorLock": { on, salt, hash }). The right PIN gives the page a token (it sends it as the header
// x-bk-unlock); a token is good for 2 minutes after its last use (the page keeps it alive with lockKeep while Settings
// or the Scheduler is open). 5 wrong PINs in a row: 30 s before the next try. Forgotten: `bk-player unlock` on the Pi
// removes it (server/index.js --unlock). The "What this Pi does" PIN (server/handlers.js, modeLock) is a separate one.
const crypto = require('crypto');

const PIN_RE = /^\d{4,8}$/;
const OPEN_MS = 120000;           // a token: good for this long after its last use
const TRIES = 5, WAIT_MS = 30000;

// requests (POST /api/q/<name>) that change Settings or the Scheduler: they need the PIN while the lock is on.
// Free: everything used to play music (play, queue, library, search, playlists, volume, Timeline, Stop at a time, the
// announcement button, YouTube, pre-listen), and reading anything.
const LOCKED = [
  // the Scheduler (and Coming up: skip / undo a scheduled time)
  'scheduleSave', 'scheduleDelete', 'scheduleEnable', 'schedulerOn', 'scheduleRunNow', 'soonSkip',
  // Settings › Playback, Folders in the queue, Sound output, the announcement button's settings
  'longCut', 'folderDefaults', 'fillFolder', 'setDevice', 'announceSet', 'playlistFolder', 'ytFolder', 'ytNas', 'ytAuto', 'settingsOrderSet',
  // Settings › Storage (NAS), Backup, TV screen, Bluetooth, Network, Wi-Fi, This Pi
  'nasAdd', 'nasRemove',
  'backupSet', 'backupFolder', 'backupNow', 'backupRestore', 'backupImport', 'imageStart', 'imageStop',
  'tvSet', 'tvDefault', 'tvDelete', 'tvVideoDefault', 'tvVideoDelete', 'tvSlideDelete', 'tvSlideHide', 'tvMusicDelete',
  'tvSchedSave', 'tvSchedDelete', 'tvSchedEnable', 'tvSchedSkip', 'tvSchedOn',
  'btSet', 'btPair', 'btForget', 'btVisible',
  'wifiConnect', 'wifiForget', 'wifiUp', 'wifiRadio', 'hotspotSet', 'hotspotStart', 'hotspotOn', 'hotspotOff',
  'regionSet', 'netSet', 'updateInstall', 'updateAuto', 'remoteKey', 'playerName',
  'restartPlayer', 'reboot', 'shutdown',
];
// (free on purpose: netKeep — keeping a new network address, else it goes back by itself; timeSet / timeSync — the pages
// ask for the clock when the Pi has no right time, and the schedules need it)
// set { what }: the values that are Settings (locked); the rest (loop, shuffle, stop after each, speed, sleep, volume, mute,
// the time display, pre-listen's volume and speed, YouTube's choices, the queue's modes) are playing the music
// (Between songs is a player control — its button is free, as on the desktop)
const SET_LOCKED = ['leveling', 'fadeLen', 'resumeLong', 'resumeOnBoot', 'cueOn', 'trimSilence', 'schedOverlapWarn'];
const LOCKED_MSG = 'Locked — enter the PIN';
// locked names that are free when they only read, or only change a control of the player (as on the desktop):
// folderDefaults with no opts (the page reads them at start) · recSettings with only the Recorder's volume (its slider)
const PART_FREE = {
  folderDefaults: (p) => !(p && p.opts && typeof p.opts === 'object'),
  recSettings: (p) => Object.keys(p || {}).every(k => k === 'gain'),
};

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');

class OperatorLock {
  // cfg: the audio settings (get / set / saveNow) · now: the clock (tests)
  constructor({ cfg, now = () => Date.now() } = {}) {
    this.cfg = cfg; this.now = now;
    this.locked = new Set(LOCKED); this.setLocked = new Set(SET_LOCKED);
    this.tokens = new Map();         // token → its last use (ms)
    this.tries = 0; this.waitUntil = 0;
  }
  // more names to lock (the Recorder's settings and recording schedules: recorder.js REC_LOCKED)
  addLocked(names) { for (const n of names || []) this.locked.add(String(n)); }
  saved() { const l = this.cfg.get('operatorLock', null); return l && l.on && l.salt && l.hash ? l : null; }
  active() { return !!this.saved(); }
  valid(token) {
    if (!token) return false;
    const t = this.tokens.get(String(token));
    if (t === undefined) return false;
    if (this.now() - t > OPEN_MS) { this.tokens.delete(String(token)); return false; }
    return true;
  }
  touch(token) { if (this.valid(token)) this.tokens.set(String(token), this.now()); }
  open(token) { return !this.active() || this.valid(token); }
  until(token) { const t = this.tokens.get(String(token)); return t ? t + OPEN_MS : 0; }
  // ms the token is still good (0: not good) — the pages keep their padlock by it (header x-bk-unlock-left)
  left(token) { return token && this.valid(token) ? Math.max(0, this.until(token) - this.now()) : 0; }
  // does this request need the PIN?
  needs(name, params = {}) {
    if (name === 'set') return this.setLocked.has(String(params && params.what));
    if (!this.locked.has(name)) return false;
    const free = PART_FREE[name];
    return !(free && free(params || {}));
  }
  // the gate before a request runs: null (go on) | the 403 answer. A request let through with a token keeps it alive.
  gate(name, params, token) {
    if (!this.active() || !this.needs(name, params)) return null;
    if (this.valid(token)) { this.touch(token); return null; }
    return { ok: false, locked: true, error: LOCKED_MSG };
  }
  state(token) { const on = this.active(), open = !on || this.valid(token); return { ok: true, on, open, ...(on && open ? { until: this.until(token), left: this.left(token) } : {}) }; }
  // the PIN typed: null (right) | why not
  check(pin) {
    const l = this.saved(); if (!l) return null;
    const now = this.now();
    if (now < this.waitUntil) return `Too many wrong tries — wait ${Math.ceil((this.waitUntil - now) / 1000)} s`;
    const ok = PIN_RE.test(String(pin || '')) && crypto.timingSafeEqual(Buffer.from(hashPin(pin, l.salt), 'hex'), Buffer.from(l.hash, 'hex'));
    if (ok) { this.tries = 0; return null; }
    if (++this.tries >= TRIES) { this.tries = 0; this.waitUntil = now + WAIT_MS; return 'Wrong PIN — five wrong tries: wait 30 s'; }
    return 'Wrong PIN';
  }
  newToken() {
    // (old tokens that ran out are dropped)
    for (const [k, t] of this.tokens) if (this.now() - t > OPEN_MS) this.tokens.delete(k);
    const tok = crypto.randomBytes(18).toString('base64url');
    this.tokens.set(tok, this.now());
    return tok;
  }
  // { pin } → { ok, token, until }
  unlock(pin) {
    if (!this.active()) return { ok: true, on: false, open: true };
    const e = this.check(pin);
    if (e) return { ok: false, error: e, ...(this.now() < this.waitUntil ? { wait: Math.ceil((this.waitUntil - this.now()) / 1000) } : {}) };
    const token = this.newToken();
    return { ok: true, on: true, open: true, token, until: this.until(token), msg: 'Unlocked' };
  }
  // turn it on (newPin), change the PIN (newPin, with the PIN or a valid token), turn it off (off, with the PIN or a token)
  set({ pin, newPin, off } = {}, token) {
    const on = this.active();
    const allowed = () => (!on || this.valid(token) ? null : this.check(pin));
    if (off) {
      if (!on) return { ok: true, on: false, open: true, msg: 'Operator lock: off' };
      const e = allowed(); if (e) return { ok: false, error: e, needPin: true };
      this.cfg.set({ operatorLock: { on: false } }); this.cfg.saveNow();
      this.tokens.clear();
      return { ok: true, on: false, open: true, msg: 'Operator lock: off' };
    }
    if (!PIN_RE.test(String(newPin || ''))) return { ok: false, error: 'The PIN is 4 to 8 digits (numbers only)' };
    const e = allowed(); if (e) return { ok: false, error: e, needPin: true };
    const salt = crypto.randomBytes(16).toString('hex');
    this.cfg.set({ operatorLock: { on: true, salt, hash: hashPin(newPin, salt) } }); this.cfg.saveNow();
    // (the page that set it stays open for now)
    const tok = this.valid(token) ? String(token) : this.newToken();
    this.touch(tok);
    return { ok: true, on: true, open: true, token: tok, until: this.until(tok), msg: on ? 'The PIN of the operator lock was changed' : 'Operator lock: on — Settings and the Scheduler ask for the PIN' };
  }
  // lock again now (this page's token ends)
  lockNow(token) {
    if (token) this.tokens.delete(String(token));
    const on = this.active();
    return { ok: true, on, open: !on, ...(on ? { msg: 'Locked — Settings and the Scheduler ask for the PIN' } : {}) };
  }
  // the page has Settings or the Scheduler open: its token stays good
  keep(token) { this.touch(token); return this.state(token); }
}

module.exports = { OperatorLock, LOCKED, SET_LOCKED, LOCKED_MSG, PIN_RE, OPEN_MS, hashPin };
