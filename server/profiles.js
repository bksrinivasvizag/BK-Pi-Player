// Settings › What this Pi does: FOUR profiles decide which parts of BK (Pi) Player run. Enforced on the server
// (app.js starts / stops the parts, handlers.js and http.js refuse what is off); the pages only show what is on.
//
//   audio          Audio Player                 the audio player only; nothing on the HDMI port
//   video          Video player                 the queue on the TV only
//   audio+display  Audio Player + Display       the audio player + the TV's pictures, videos (loop), slideshow
//   video+display  Video player + Display       the queue + the TV's pictures, videos, YouTube link, slideshow
//
// The audio player and the video player never run together (both would fight over the sound output), so there is no "all".
// A hidden internal profile INTERNAL ('_all': audio + video + every TV mode) exists only for the automated tests (app option
// opts.profile / env BKP_PROFILE); it is not listed and profileSet refuses it. Default: video+display (what an already
// installed video player does: queue + all TV modes, no audio player — the audio player is opt-in).
//
// Tile ids on the Home screen: audio, video (= the TV mode 'queue'), pictures, videos, youtube, slideshow.
const PROFILES = ['audio', 'video', 'audio+display', 'video+display'];
const INTERNAL = '_all';
const DEFAULT_PROFILE = 'video+display';
const LABELS = { audio: 'Audio Player', 'audio+display': 'Audio Player + Display', video: 'Video player', 'video+display': 'Video player + Display', [INTERNAL]: 'Everything (tests only)' };
const TILE_LABELS = { audio: 'Audio player', video: 'Video player', pictures: 'Pictures', videos: 'Videos (loop)', youtube: 'YouTube link', slideshow: 'Slideshow' };
const TILE_ORDER = ['audio', 'video', 'pictures', 'videos', 'youtube', 'slideshow'];
// what each profile switches on: tiles, TV modes (the video tile is the mode 'queue')
const SPEC = {
  audio: { tiles: ['audio'], display: false, direct: 'audio' },
  video: { tiles: ['video'], display: false, direct: 'video' },
  'audio+display': { tiles: ['audio', 'pictures', 'videos', 'slideshow'], display: true, direct: null },
  'video+display': { tiles: ['video', 'pictures', 'videos', 'youtube', 'slideshow'], display: true, direct: null },
  [INTERNAL]: { tiles: TILE_ORDER.slice(), display: true, direct: null },
};

// the TV modes a "+ Display" profile may use; which of them it DOES use is ticked in Settings › What this Pi does
// (cfg "displayModes" = { 'audio+display': ['pictures', …], 'video+display': [...] }; none saved = all of them; at least one)
const DISPLAY = { 'audio+display': ['pictures', 'videos', 'slideshow'], 'video+display': ['pictures', 'videos', 'youtube', 'slideshow'] };

const valid = (p) => PROFILES.includes(p);                         // what users may choose (profileSet)
const known = (p) => valid(p) || p === INTERNAL;                    // what describe() knows
const clean = (p) => (valid(p) ? p : DEFAULT_PROFILE);              // a stored value: an unknown / removed one (also an old "all") → the default

// the ticked display modes of a "+ Display" profile (in their own order), or null for the others
function picked(p, picks) {
  const all = DISPLAY[p]; if (!all) return null;
  const want = picks && Array.isArray(picks[p]) ? picks[p] : null;
  const list = want ? all.filter(t => want.includes(t)) : [];
  return list.length ? list : all.slice();
}

// picks: the saved "displayModes" (see DISPLAY)
function describe(profile, picks) {
  const p = known(profile) ? profile : DEFAULT_PROFILE, s = SPEC[p];
  const pk = picked(p, picks);
  const tiles = pk ? [s.tiles[0], ...pk] : s.tiles;
  const tvModes = tiles.map(t => (t === 'video' ? 'queue' : t)).filter(t => t !== 'audio');
  return {
    profile: p, label: LABELS[p],
    tiles: tiles.map(id => ({ id, label: TILE_LABELS[id] })),
    // audio: the audio player (with its own YouTube music) · video: the video player (queue on the TV) · display: the TV's
    // picture / video / slideshow modes · youtube: the video player's YouTube window and Settings › YouTube (the TV's
    // YouTube-link mode itself is the tile 'youtube', which can be unticked) — every profile with the video player has it
    features: { audio: s.tiles.includes('audio'), video: s.tiles.includes('video'), display: s.display, youtube: s.tiles.includes('video') },
    tvModes, direct: s.direct,
    // the display modes this profile may use, ticked or not (the chips under its card)
    choices: (DISPLAY[p] || []).map(id => ({ id, label: TILE_LABELS[id], on: pk.includes(id) })),
    summary: tiles.map(t => TILE_LABELS[t]).join(' · '),
  };
}
const all = (picks) => PROFILES.map(p => { const d = describe(p, picks); return { id: p, label: d.label, summary: d.summary, tiles: d.tiles, features: d.features, tvModes: d.tvModes, direct: d.direct, choices: d.choices }; });

module.exports = { PROFILES, INTERNAL, DEFAULT_PROFILE, DISPLAY, known, LABELS, TILE_LABELS, describe, all, valid, clean };
