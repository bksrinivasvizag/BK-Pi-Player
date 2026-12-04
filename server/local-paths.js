const fs = require('fs');
const path = require('path');
const { isInside } = require('./util');

const keys = {
  audio: 'audio.musicFolder', video: 'videoFolder', pictures: 'tvImageFolder',
  loops: 'tvLoopFolder', slides: 'tvSlideFolder', music: 'tvSlideMusicFolder',
  scheduled: 'audio.scheduledFolder', videoDownloads: 'ytFolder', audioDownloads: 'audio.ytFolder',
};

function localPaths(config, defaults) {
  const audio = config[keys.audio] || defaults.audio;
  const video = config[keys.video] || defaults.video;
  const tv = path.join(video, 'TV');
  const slides = config[keys.slides] || path.join(tv, 'Slideshow');
  return {
    audio, video, slides, pictures: config[keys.pictures] || path.join(tv, 'Image'),
    loops: config[keys.loops] || path.join(tv, 'Videos', 'Loops'),
    music: config[keys.music] || path.join(slides, 'Music'),
    scheduled: config[keys.scheduled] || path.join(audio, 'Scheduled'),
    videoDownloads: config[keys.videoDownloads] || path.join(video, 'YouTube'),
    audioDownloads: config[keys.audioDownloads] || path.join(audio, 'YouTube'),
  };
}

function saveLocalPaths(cfg, defaults, edits, roots) {
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw Error('Enter a folder path.');
  const patch = {};
  for (const [field, value] of Object.entries(edits)) {
    if (!Object.hasOwn(keys, field) || typeof value !== 'string') throw Error('Unknown path setting.');
    const p = value.trim();
    if (p && (!path.isAbsolute(p) || p.includes('\0'))) throw Error('Enter an absolute path on the Pi.');
    patch[keys[field]] = p ? path.resolve(p) : null;
  }
  const old = localPaths(cfg.data, defaults);
  const next = localPaths({ ...cfg.data, ...patch }, defaults);
  const changed = Object.keys(next).filter(k => next[k] !== old[k]);
  const trusted = roots.filter(p => p && fs.existsSync(p)).map(p => fs.realpathSync(p));
  for (const field of changed) {
    const target = next[field];
    if (field === 'audioDownloads' && ['copy', 'move'].includes(cfg.get('audio.ytNasMode')) &&
        cfg.get('audio.ytNasFolder') && isInside(cfg.get('audio.ytNasFolder'), target)) {
      throw Error('Choose an audio download folder outside the NAS copy destination.');
    }
    let parent = target;
    while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    const resolved = path.join(fs.realpathSync(parent), path.relative(parent, target));
    if (!trusted.some(root => isInside(resolved, root))) throw Error('Choose a folder inside a local media library.');
    if (Object.keys(next).some(k => k !== field && next[k] === target)) throw Error('Choose a separate folder for each media type.');
  }
  for (const field of changed) {
    const target = next[field];
    fs.mkdirSync(target, { recursive: true });
    fs.accessSync(target, fs.constants.W_OK | fs.constants.R_OK | fs.constants.X_OK);
  }
  cfg.set(patch);
  cfg.saveNow();
  return changed.length > 0;
}

module.exports = { localPaths, saveLocalPaths };
