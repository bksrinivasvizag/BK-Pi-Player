// Settings: the order of its sections, dragged by the user (web/set-order.js). One list for the video app's page and the audio
// player's page — kept on the Pi (the shared config key "settingsOrder"), so every device shows it. A list of section names
// (the page owns the names, any text is kept); an empty list is each page's own order again.
const KEY = 'settingsOrder';

const clean = (order) => [...new Set(order
  .filter(n => typeof n === 'string')
  .map(n => n.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60))
  .filter(Boolean))].slice(0, 40);

// the two requests of both pages' handlers: settingsOrder → { ok, order }, settingsOrderSet { order } → { ok, order }
const get = (cfg) => ({ ok: true, order: Array.isArray(cfg.get(KEY)) ? cfg.get(KEY) : [] });
const set = (cfg, order) => {
  if (!Array.isArray(order)) return { ok: false, error: 'order is a list of section names' };
  const list = clean(order);
  cfg.set({ [KEY]: list });
  return { ok: true, order: list };
};

module.exports = { KEY, get, set, clean };
