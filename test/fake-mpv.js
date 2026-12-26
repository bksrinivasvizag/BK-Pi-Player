// A pretend mpv for the tests: opens the --input-ipc-server socket and answers the JSON IPC protocol the way
// mpv does (loadfile → start-file / file-loaded, pause / duration property changes, end-file at the end).
// In a file's name: "__300ms" its length · "__err" it does not open · "__breaks" it opens and stops with an error
// at its end (mpv is idle then) · "__skips" one video of a playlist does not play: the next one goes on (not idle)
const net = require('net');
const fs = require('fs');

const arg = (n) => { const a = process.argv.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : null; };
const sock = arg('input-ipc-server');
const props = { pause: false, volume: +arg('volume') || 0, speed: 1, 'loop-file': 'no', af: '', 'audio-device': arg('audio-device') || 'auto',
  'user-agent': 'libmpv', duration: 0, 'time-pos': 0, 'http-header-fields': [], 'stream-lavf-o': '',
  'audio-device-list': [{ name: 'auto', description: 'Autoselect device' }, { name: 'alsa/plughw:CARD=Device,DEV=0', description: 'USB Audio Device, USB Audio' }] };
// the TV screen's mpv: --vo=fail pretends the HDMI port can't be used (as mpv says it: a message, no window).
// Otherwise like the real one run as a service (Pi 4, mpv 0.40): first its notes about the text console, then
// the screen opens a moment later.
props['vo-configured'] = false;
props['idle-active'] = true;         // nothing is loaded
if (arg('vo') === 'fail') process.stderr.write('[vo/drm] Failed to open DRM device: Permission denied\n');
else if (arg('vo')) {
  process.stderr.write("[vo/drm/drm] Can't open TTY for VT control: No such device or address\n[vo/drm/drm] Failed to set up VT switcher. Terminal switching will be unavailable.\n");
  setTimeout(() => { props['vo-configured'] = true; }, 400);
}
const observed = new Map();
let entry = 0, conn = null, timer = null;
const log = [];
const send = (o) => conn && conn.write(JSON.stringify(o) + '\n');
const setProp = (k, v) => { props[k] = v; for (const [id, name] of observed) if (name === k) send({ event: 'property-change', id, name, data: v }); };

if (process.platform !== 'win32') { try { fs.unlinkSync(sock); } catch {} }
const server = net.createServer((c) => {
  conn = c; c.setEncoding('utf8');
  let buf = '';
  c.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const { command, request_id } = JSON.parse(line);
      log.push(command);
      const ok = (data) => send({ request_id, error: 'success', ...(data !== undefined ? { data } : {}) });
      const [cmd, ...a] = command;
      switch (cmd) {
        case 'observe_property': observed.set(a[0], a[1]); ok(); send({ event: 'property-change', id: a[0], name: a[1], data: props[a[1]] }); break;
        case 'get_property': ok(props[a[0]]); break;
        case 'set_property': case 'set': ok(); setProp(a[0], a[1]); break;
        case 'change-list': if (a[1] === 'clr') props[a[0]] = []; else props[a[0]].push(a[2]); ok(); break;
        case 'seek': props['time-pos'] = +a[0]; ok(); break;
        case 'stop': clearTimeout(timer); ok(); props['idle-active'] = true; send({ event: 'end-file', reason: 'stop', playlist_entry_id: entry }); break;
        case 'quit': ok(); process.exit(0); break;
        case 'loadfile': {
          const prev = entry; entry++;
          ok({ playlist_entry_id: entry });
          if (prev) send({ event: 'end-file', reason: 'stop', playlist_entry_id: prev });
          send({ event: 'start-file', playlist_entry_id: entry });
          const file = a[0];
          clearTimeout(timer);
          props['idle-active'] = false;
          if (/__err/.test(file)) { setTimeout(() => { props['idle-active'] = true; send({ event: 'end-file', reason: 'error', file_error: 'unrecognized file format', playlist_entry_id: entry }); }, 10); break; }
          // "__deadN": a playlist whose first N videos do not play, one after the other; "__deadall": none of them does
          const dead = /__dead(\d+|all)/.exec(file);
          if (dead) {
            const me = entry, all = dead[1] === 'all', n = all ? 3 : +dead[1]; let k = 0;
            send({ event: 'end-file', reason: 'redirect', playlist_entry_id: me }); send({ event: 'start-file', playlist_entry_id: me });
            const step = () => {
              if (me !== entry) return;
              if (k++ === n) { send({ event: 'file-loaded' }); return; }
              if (all && k === n) props['idle-active'] = true;
              send({ event: 'end-file', reason: 'error', file_error: 'loading failed', playlist_entry_id: me });
              if (all && k === n) return;
              send({ event: 'start-file', playlist_entry_id: me }); setTimeout(step, 350);
            };
            setTimeout(step, 50);
            break;
          }
          const m = /__(\d+)ms/.exec(file); const len = m ? +m[1] : 60000;
          setTimeout(() => {
            props.duration = len / 1000; props['time-pos'] = props.start && props.start !== 'none' ? +props.start : 0;
            setProp('eof-reached', false);
            send({ event: 'file-loaded' });
            setProp('duration', props.duration);
            const me = entry;
            // (keep-open=yes: at the end mpv stays on the last picture and eof-reached turns true)
            timer = setTimeout(() => {
              if (me !== entry || props.pause) return;
              if (/__breaks/.test(file)) { props['idle-active'] = true; send({ event: 'end-file', reason: 'error', file_error: 'loading failed', playlist_entry_id: me }); }
              else if (/__skips/.test(file)) { send({ event: 'end-file', reason: 'error', file_error: 'loading failed', playlist_entry_id: me }); send({ event: 'start-file', playlist_entry_id: me }); send({ event: 'file-loaded' }); }
              else { setProp('eof-reached', true); send({ event: 'end-file', reason: 'eof', playlist_entry_id: me }); }
            }, len);
          }, 10);
          break;
        }
        case 'debug-log': ok(log); break;
        case 'request_log_messages': ok(); break;
        default: send({ request_id, error: 'invalid parameter' });
      }
    }
  });
});
server.listen(sock);
