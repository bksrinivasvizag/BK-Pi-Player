// A pretend sound engine: same controls and events as the mpv engine, no sound. Used by the automated tests
// (time is moved on by the test with advance()) and for trying the server on a PC without mpv
// (`--engine mock`: time runs by itself).
const { EventEmitter } = require('events');
const path = require('path');

const MOCK_DEVICES = [
  { name: 'auto', description: 'Autoselect device' },
  { name: 'mock/speakers', description: 'Mock speakers (USB DAC)' },
  { name: 'mock/headphones', description: 'Mock headphones' },
];

class MockEngine extends EventEmitter {
  constructor(name, opts = {}) {
    super();
    this.name = name;
    this.realtime = !!opts.realtime;
    this.durationOf = opts.durationOf || ((src) => {
      if (src.live) return 0;                                    // a live stream: no length, never ends by itself
      const m = /__(\d+)s/.exec(src.file || src.url || '');      // "song__42s.mp3" lasts 42 s
      return m ? +m[1] : src.duration || 180;
    });
    this.devices = opts.devices || MOCK_DEVICES.slice();
    this.state = { loaded: false, paused: true, position: 0, duration: 0 };
    this.want = { device: 'auto', volume: 0, speed: 1, loop: false, leveling: false };
    this.src = null;
    this.loads = [];          // every load, for the tests
    this.volumes = [];        // every volume change, for the tests
    this.timer = null;
  }
  async start() {
    if (this.realtime && !this.timer) {
      let last = Date.now();
      this.timer = setInterval(() => { const now = Date.now(); this.advance((now - last) / 1000); last = now; }, 250);
      this.timer.unref?.();
    }
  }
  async quit() { clearInterval(this.timer); this.timer = null; }
  async load(src, { paused = false, startAt = 0 } = {}) {
    this.loads.push({ src, paused, startAt });
    this.src = src;
    this.state = { loaded: false, paused: !!paused, position: 0, duration: 0 };
    await new Promise((r) => setImmediate(r));
    if (this.src !== src) throw new Error('replaced');
    const f = src.file || src.url || '';
    if (/__err/.test(f)) { const e = new Error('Failed to recognize file format.'); this.src = null; throw e; }
    if (src.file && this.fileExists && !this.fileExists(src.file)) { this.src = null; throw new Error('No such file or directory'); }
    this.state.loaded = true;
    this.state.duration = this.durationOf(src);
    this.state.position = startAt > 0 ? Math.min(startAt, this.state.duration) : 0;
    this.emit('loaded', this.state.duration);
    if (!this.state.paused) this.emit('play');     // play() / pause() while opening count, as in mpv
    return this.state.duration;
  }
  play() { if (!this.state.paused) return; this.state.paused = false; if (this.state.loaded) this.emit('play'); }
  pause() { if (this.state.paused) return; this.state.paused = true; if (this.state.loaded) this.emit('pause'); }
  stop() { this.src = null; const was = !this.state.paused; this.state = { loaded: false, paused: true, position: 0, duration: 0 }; if (was) this.emit('pause'); }
  seek(s) { if (this.state.loaded) this.state.position = Math.max(0, Math.min(s, this.state.duration)); }
  setVolume(g) { this.want.volume = g; this.volumes.push(g); }
  setSpeed(x) { this.want.speed = x; }
  setLoop(on) { this.want.loop = !!on; }
  setLeveling(on) { this.want.leveling = !!on; }
  async setDevice(id) { this.want.device = id && id !== 'default' ? id : 'auto'; }
  async listDevices() { return this.devices.slice(); }
  // ---- for the tests ----
  advance(sec) {
    const s = this.state;
    if (!s.loaded || s.paused) return;
    let left = sec * this.want.speed;
    while (left > 0 && s.loaded && !s.paused) {
      const step = Math.min(left, 0.1);
      s.position += step; left -= step;
      this.emit('time', s.position);
      if (s.duration > 0 && s.position >= s.duration) {
        if (this.want.loop) { s.position = 0; continue; }
        s.loaded = false; s.paused = true; this.src = null;
        this.emit('ended');
        break;
      }
    }
  }
  fail(msg = 'stream stopped') { if (!this.state.loaded) return; this.state.loaded = false; this.state.paused = true; this.src = null; this.emit('error', msg); }
  get file() { return this.src ? (this.src.file || this.src.url) : null; }
  get basename() { return this.file ? path.basename(this.file) : null; }
}

module.exports = { MockEngine, MOCK_DEVICES };
