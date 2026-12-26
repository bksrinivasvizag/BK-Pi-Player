// The audio player's view of the shared config.json. Its keys (settings, queue, favourites, schedules, ytFolder …)
// collide with the video player's, so everything it keeps is stored as "audio.<key>" — except the keys that belong to
// the SHARED parts (one remote key, one TV, one set of NAS connections, one clock, one update source).
// Same methods as Config (get / set / saveSoon / saveNow / replaceAndFreeze / data), so the audio code is unchanged.
const SHARED = ['remote', 'tv', 'tvHold', 'tvSchedules', 'tvSchedOn', 'tvSchedSkip', 'tvNas', 'nas', 'clockSet', 'updateRepo', 'playerName', 'ytChannels', 'ytAuto', 'ytChecked', 'settingsOrder'];   // (settingsOrder: the order of the Settings sections — one list for both pages)   // (ytAuto, ytChecked: one YouTube tool for both players — one switch, one last check)   // (ytChannels: the YouTube live channels — one list for both players)   // (playerName: one name for this Pi — both players show it)
const PREFIX = 'audio.';

class AudioConfig {
  constructor(real, shared = SHARED) {
    this.real = real; this.shared = new Set(shared);
  }
  key(k) { return this.shared.has(k) ? k : PREFIX + k; }
  get dir() { return this.real.dir; }
  get file() { return this.real.file; }
  get(k, d) { return this.real.get(this.key(k), d); }
  set(partial) {
    const o = {};
    for (const [k, v] of Object.entries(partial || {})) o[this.key(k)] = v;
    this.real.set(o);
  }
  saveSoon(ms) { this.real.saveSoon(ms); }
  saveNow() { this.real.saveNow(); }
  // the audio player's whole view (its own keys without the prefix, plus the shared ones): a copy, for reading and backups
  get data() {
    const out = {};
    for (const [k, v] of Object.entries(this.real.data)) {
      if (k.startsWith(PREFIX)) out[k.slice(PREFIX.length)] = v;
      else if (this.shared.has(k)) out[k] = v;
    }
    return out;
  }
  // every other key of the settings file (the video player's queue, playlists and schedules, the library folders, what
  // this Pi does …): a copy, for backups
  get rest() {
    const out = {};
    for (const [k, v] of Object.entries(this.real.data)) if (!k.startsWith(PREFIX) && !this.shared.has(k)) out[k] = v;
    return out;
  }
  // a backup put back (in the audio view): the audio keys and the shared ones are replaced; the video player's stay —
  // or, from a backup that holds them too (rest: the other keys of the settings file), they are replaced as well
  replaceAndFreeze(next, rest = null) {
    const real = {};
    for (const [k, v] of Object.entries(rest || this.real.data)) if (!k.startsWith(PREFIX) && !this.shared.has(k)) real[k] = v;
    for (const [k, v] of Object.entries(next || {})) real[this.key(k)] = v;
    this.real.replaceAndFreeze(real);
  }
}

module.exports = { AudioConfig, SHARED, PREFIX };
