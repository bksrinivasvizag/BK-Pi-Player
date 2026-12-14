// YouTube: links, adding (stream / download / save only), and a save folder on a NAS that is switched off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, settle, wait } = require('./audio-helpers');
const { parseYouTube } = require('../server/audio/util');

// a pretend yt-dlp: answers what the player asks (titles, the sound address, saving a file)
function fakeYtDlp() {
  const calls = [];
  const run = async (args, opts = {}) => {
    calls.push(args);
    const url = args[args.length - 1];
    const id = (/v=([\w-]{11})/.exec(url) || [])[1];
    const liveStatus = id === 'LIVEnowLIVE' ? 'is_live' : id === 'SOONsoonSOO' ? 'is_upcoming' : 'not_live';
    if (args.includes('--flat-playlist')) {
      if (/playlist\?list=/.test(url)) return { code: 0, err: '', out: ['aaaaaaaaaaa', 'bbbbbbbbbbb'].map((v, i) => JSON.stringify({ id: v, title: `List song ${i + 1}`, duration: 100, channel: 'Ch', playlist_title: 'My list' })).join('\n') };
      return { code: 0, err: '', out: JSON.stringify({ id, title: `Video ${id}`, duration: liveStatus === 'not_live' ? 200 : null, channel: 'BK Channel', live_status: liveStatus }) };
    }
    if (args.includes('-O') && liveStatus === 'is_live') return { code: 0, err: '', out: JSON.stringify({ url: `https://manifest.example/${id}/index.m3u8`, duration: null, http_headers: { 'User-Agent': 'UA' }, live_status: 'is_live', protocol: 'm3u8_native' }) };
    if (args.includes('-x')) {
      const dir = args[args.indexOf('-P') + 1];
      const file = path.join(dir, `Video ${id} [${id}] [192k].mp3`);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, 'mp3');
      opts.onLine?.('BKP 50.0%'); opts.onLine?.('BKF ' + JSON.stringify(file));
      return { code: 0, out: '', err: '' };
    }
    if (args.includes('-O')) return { code: 0, err: '', out: JSON.stringify({ url: `https://media.example/${id}`, duration: 200, http_headers: { 'User-Agent': 'UA', Referer: 'https://www.youtube.com/' } }) };
    return { code: 0, out: '', err: '' };
  };
  return { run, calls };
}

test('links: watch, youtu.be, shorts, playlists; duplicates once', () => {
  const r = parseYouTube('see https://youtu.be/abcdefghijk and www.youtube.com/shorts/ABCDEFGHIJK?x=1\nhttps://m.youtube.com/watch?v=abcdefghijk&list=PL1 https://www.youtube.com/playlist?list=PLxyz_123 nonsense');
  assert.deepEqual(r.map(x => [x.kind, x.id]), [['video', 'abcdefghijk'], ['video', 'ABCDEFGHIJK'], ['list', 'PLxyz_123']]);
});

test('stream: added to the queue with titles; plays the web address with the headers yt-dlp gave', async () => {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  const r = await env.H.youtube({ text: 'https://youtu.be/abcdefghijk https://www.youtube.com/playlist?list=PLxyz', mode: 'stream', where: 'end' });
  assert.equal(r.ok, true);
  assert.match(r.msg, /3 streaming — added to the queue/);
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['Video abcdefghijk', 'List song 1', 'List song 2']);
  assert.equal((await env.H.queue()).items[0].sub, 'YouTube · BK Channel');
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(10);
  const load = env.main.loads.at(-1).src;
  assert.equal(load.url, 'https://media.example/abcdefghijk');
  assert.equal(load.headers.Referer, 'https://www.youtube.com/');
  const again = await env.H.youtube({ text: 'https://youtu.be/abcdefghijk', mode: 'stream', where: 'end' });
  assert.match(again.msg, /already in the queue/);
  await env.app.stop();
});

test('live streams play (Stream only): LIVE, no length, no seeking; download streams it, save only leaves it out', async () => {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  const r = await env.H.youtube({ text: 'https://www.youtube.com/watch?v=LIVEnowLIVE', mode: 'stream', where: 'end' });
  assert.equal(r.ok, true);
  const q = await env.H.queue();
  assert.equal(q.items[0].live, true);
  await env.H.playAt({ id: q.items[0].id }); await settle(10);
  assert.equal(env.main.loads.at(-1).src.url, 'https://manifest.example/LIVEnowLIVE/index.m3u8');
  assert.equal(env.main.loads.at(-1).src.live, true);
  const st = env.P.state();
  assert.equal(st.live, true); assert.equal(st.playing, true); assert.equal(st.duration, 0);
  env.main.advance(3600);                                   // an hour later: still on air
  assert.equal(env.P.state().playing, true);
  env.P.seek(10); assert.ok(env.main.state.position > 3000, 'no seeking in a live stream');
  // "Download" of a live stream streams it; "Save only" leaves it out
  await env.H.clearQueue(); await env.H.undo();
  const d = await env.H.youtube({ text: 'https://www.youtube.com/watch?v=LIVEnowLIVE https://youtu.be/abcdefghijk', mode: 'download', where: 'end' });
  assert.match(d.msg, /live stream can only be streamed, not saved/);
  const s = await env.H.ytAdd({ rows: [{ mode: 'save', ids: ['LIVEnowLIVE'] }] });
  assert.match(s.msg, /live stream can only be streamed/);
  const soon = await env.H.youtube({ text: 'https://www.youtube.com/watch?v=SOONsoonSOO', mode: 'stream', where: 'end' });
  assert.deepEqual(soon, { ok: false, error: 'This live stream has not started yet' });
  await env.app.stop();
});

// a pretend yt-dlp for one live channel whose state the test changes: on air, network down, broadcast over
function liveYtDlp() {
  const st = { mode: 'live', streams: 0 };
  const run = async (args) => {
    const id = (/v=([\w-]{11})/.exec(args[args.length - 1]) || [])[1];
    if (st.mode === 'down') return { code: 1, out: '', err: 'ERROR: [youtube] ' + id + ': Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>' };
    const status = st.mode === 'over' ? 'was_live' : 'is_live';
    if (args.includes('--flat-playlist')) return { code: 0, err: '', out: JSON.stringify({ id, title: 'Awakening live', channel: 'Awakening TV', live_status: status }) };
    st.streams++;
    return { code: 0, err: '', out: JSON.stringify({ url: `https://manifest.example/${id}/${st.streams}.m3u8`, duration: st.mode === 'over' ? 3600 : null, http_headers: {}, live_status: status }) };
  };
  return { run, st };
}
async function liveSetup() {
  const y = liveYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  env.files = require('./audio-helpers').makeSongs(path.join(env.app.musicDir, 'S'), ['after__30s.mp3']);
  await env.H.youtube({ text: 'https://www.youtube.com/watch?v=LIVEnowLIVE', mode: 'stream', where: 'end' });
  await env.H.add({ paths: env.files });
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(10);
  return { ...env, y };
}

test('24/7 live: when the feed stops (address expired, network blip) it reconnects by itself, with a fresh address', async () => {
  const env = await liveSetup();
  const toasts = []; env.P.on('toast', t => toasts.push(t.msg));
  assert.equal(env.main.loads.at(-1).src.url, 'https://manifest.example/LIVEnowLIVE/1.m3u8');
  env.main.state.loaded = false; env.main.emit('ended');          // the feed stopped
  assert.equal(env.P.state().reconnecting, true);
  assert.equal(env.P.state().playing, true, 'shown as still playing while it reconnects');
  await wait(80); await settle(10);
  assert.equal(env.main.loads.at(-1).src.url, 'https://manifest.example/LIVEnowLIVE/2.m3u8', 'a fresh address');
  assert.equal(env.P.state().playing, true); assert.equal(env.P.state().reconnecting, false);
  assert.equal(env.P.S.queue[env.P.S.current].name, 'Awakening live', 'still the live stream, not the next song');
  env.main.fail('HTTP error 403 Forbidden');                         // a failure also reconnects
  await wait(80); await settle(10);
  assert.equal(env.main.loads.at(-1).src.url, 'https://manifest.example/LIVEnowLIVE/3.m3u8');
  assert.equal(toasts.filter(t => /interrupted — reconnecting/.test(t)).length, 1, 'one message, not one per try');
  await env.app.stop();
});

test('24/7 live: a network outage over several tries keeps trying, and plays again when it is back', async () => {
  const env = await liveSetup();
  env.y.st.mode = 'down';
  env.main.fail('Connection reset');
  await wait(200); await settle(10);
  assert.ok(env.P.liveRetry >= 3, `tried ${env.P.liveRetry} times`);
  assert.equal(env.P.S.queue[env.P.S.current].name, 'Awakening live', 'did not give up and skip');
  env.y.st.mode = 'live';
  await wait(80); await settle(10);
  assert.equal(env.P.state().playing, true); assert.equal(env.P.state().reconnecting, false);
  await env.app.stop();
});

test('24/7 live: when the broadcast is really over, the next song plays; Pause stops the reconnecting', async () => {
  const env = await liveSetup();
  env.y.st.mode = 'over';
  env.main.state.loaded = false; env.main.emit('ended');
  await wait(80); await settle(10);
  assert.equal(env.P.S.queue[env.P.S.current].name, 'after__30s');
  // Pause during a reconnect
  env.y.st.mode = 'live';
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(10);
  const loads = env.main.loads.length;
  env.main.fail('Connection reset');
  env.P.togglePlay();                                                  // the user presses Pause
  await wait(80); await settle(10);
  assert.equal(env.main.loads.length, loads, 'no reconnect after Pause');
  assert.equal(env.P.state().playing, false);
  await env.app.stop();
});

// a pretend yt-dlp for a channel's live page: the channel streams `st.now`; an older broadcast is private (or a
// recording, `st.old = 'recording'`)
const CH = 'https://www.youtube.com/channel/UCQ8kxAu_on_YzVPMjB03rqA/live';
function channelYtDlp() {
  const st = { now: 'OLDbroadcst', old: 'private', streams: 0 };
  const run = async (args) => {
    const url = args[args.length - 1];
    const id = /\/live$/.test(url) ? st.now : (/v=([\w-]{11})/.exec(url) || [])[1];
    const past = id !== st.now;
    if (past && st.old === 'private') return { code: 1, out: '', err: `ERROR: [youtube] ${id}: Private video. If the owner of this video has granted you access, please sign in.` };
    const status = past ? 'was_live' : 'is_live';
    if (args.includes('--flat-playlist')) return { code: 0, err: '', out: JSON.stringify({ id, title: `Awakening ${id}`, channel: 'Awakening TV', live_status: status }) };
    st.streams++;
    return { code: 0, err: '', out: JSON.stringify({ url: `https://manifest.example/${id}/${st.streams}.m3u8`, duration: past ? 3600 : null, http_headers: {}, live_status: status }) };
  };
  return { run, st };
}

for (const old of ['private', 'recording']) {
  test(`a channel's live page in the queue: its broadcast over (${old}) → Play gives the channel's broadcast now, still with its channel`, async () => {
    const y = channelYtDlp(); y.st.old = old;
    const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
    const r = await env.H.youtube({ text: CH, mode: 'stream', where: 'end' });
    assert.equal(r.ok, true, r.error);
    assert.equal(env.P.S.queue[0].ch, CH);
    y.st.now = 'NEWbroadcst';                                           // the broadcast ended; a new one began
    await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(20);
    assert.match(env.main.loads.at(-1).src.url, /\/NEWbroadcst\//, 'plays the channel\'s broadcast now');
    assert.equal(env.main.loads.at(-1).src.live, true);
    assert.equal(env.P.S.queue[0].path, 'https://www.youtube.com/watch?v=NEWbroadcst');
    assert.equal(env.P.S.ytInfo.NEWbroadcst.h, CH, 'the new broadcast keeps its channel (followed again after a restart)');
    assert.equal(env.P.ytTrackOf('NEWbroadcst').ch, CH);
    await env.app.stop();
  });
}

test('YouTube live channels (Settings › YouTube): saved by the channel\'s live page; in the library; play what is live now; playlists keep the channel', async () => {
  const y = channelYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  assert.equal((await env.H.ytChannelSave({ url: 'https://www.youtube.com/watch?v=OLDbroadcst' })).ok, false, 'a broadcast link is not a channel');
  const r = await env.H.ytChannelSave({ url: 'youtube.com/channel/UCQ8kxAu_on_YzVPMjB03rqA/live/' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.item, { url: CH, name: 'Awakening TV' }, 'the channel\'s own name');
  assert.equal(r.live, true);
  assert.equal((await env.H.ytChannelSave({ url: CH })).ok, false, 'once only');
  await env.H.ytChannelSave({ url: 'https://www.youtube.com/@peaceofmindtv/live', name: 'Peace of Mind' });
  assert.deepEqual((await env.H.ytChannels()).items.map(c => c.name), ['Awakening TV', 'Peace of Mind']);
  await env.H.ytChannelMove({ url: 'https://www.youtube.com/@peaceofmindtv/live', to: 'up' });
  await env.H.ytChannelSave({ url: CH, name: 'Awakening', old: CH });
  const lib = await env.H.coll({ which: 'live' });
  assert.deepEqual(lib.items.map(t => [t.name, t.path, t.ext]), [['Peace of Mind', 'https://www.youtube.com/@peaceofmindtv/live', 'LIVE'], ['Awakening', CH, 'LIVE']]);
  // played from the library: what the channel streams live now, remembered with its channel
  y.st.now = 'NEWbroadcst';
  const add = await env.H.add({ paths: [CH], how: 'play' }); await settle(20);
  assert.equal(add.ok, true, add.error);
  assert.equal(env.P.S.queue[0].path, 'https://www.youtube.com/watch?v=NEWbroadcst');
  assert.equal(env.P.S.queue[0].ch, CH);
  assert.match(env.main.loads.at(-1).src.url, /\/NEWbroadcst\//);
  // a playlist keeps the channel's live page (not the broadcast's link, which stops working when it ends)
  await env.H.playlistSave({ name: 'Live' });
  assert.deepEqual((await env.H.playlistSongs({ name: 'Live' })).items.map(s => s.path), [CH]);
  y.st.now = 'NEXTbroadcs';                                             // the next day: a new broadcast
  await env.H.playlistLoad({ name: 'Live', replace: true }); await settle(20);
  assert.equal(env.P.S.queue[0].path, 'https://www.youtube.com/watch?v=NEXTbroadcs');
  // removed from the list
  await env.H.ytChannelDelete({ url: CH });
  assert.deepEqual((await env.H.coll({ which: 'live' })).items.map(t => t.name), ['Peace of Mind']);
  await env.app.stop();
});

test('a live stream that "plays" but gives no sound (the position stands still) is reconnected — to the channel\'s broadcast now', async () => {
  const y = channelYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  await env.H.youtube({ text: CH, mode: 'stream', where: 'end' });
  await env.H.playAt({ id: env.P.entryId(env.P.S.queue[0]) }); await settle(20);
  assert.match(env.main.loads.at(-1).src.url, /\/OLDbroadcst\//);
  // a live stream's address is kept only for a short while (a broadcast that ends gives silence, with no error)
  assert.ok(env.app.youtube.streams.get('OLDbroadcst').expires - Date.now() <= 2 * 60000);
  y.st.now = 'NEWbroadcst';                                             // the broadcast ended: mpv waits, silently
  env.P.liveStallMs = 300;                 // (wide enough that a busy machine doesn't reach it during the short wait below)
  env.P.liveWatch(15); assert.equal(env.P.state().reconnecting, false);
  await wait(20); env.P.liveWatch(15); assert.equal(env.P.state().reconnecting, false, 'not yet');
  await wait(320); env.P.liveWatch(15);
  assert.equal(env.P.state().reconnecting, true, 'no sound for a while: reconnecting');
  await wait(80); await settle(20);
  assert.match(env.main.loads.at(-1).src.url, /\/NEWbroadcst\//);
  assert.equal(env.P.state().reconnecting, false); assert.equal(env.P.state().playing, true);
  // a stream whose position moves is left alone
  const loads = env.main.loads.length;
  for (let i = 0; i < 4; i++) { env.P.liveWatch(20 + i); await wait(20); }
  assert.equal(env.main.loads.length, loads);
  await env.app.stop();
});

test('download: the MP3 replaces the YouTube entry and its folder joins the library', async () => {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  await env.H.youtube({ text: 'https://youtu.be/abcdefghijk', mode: 'download', where: 'end' });
  await wait(200); await settle();
  const t = env.P.S.queue[0];
  assert.equal(t.yt, undefined);
  assert.match(t.path, /Video abcdefghijk \[abcdefghijk\] \[192k\]\.mp3$/);
  assert.ok(t.path.startsWith(path.join(env.app.musicDir, 'YouTube')));
  assert.ok(env.app.library.find(path.join(env.app.musicDir, 'YouTube')), 'save folder added to the library');
  assert.equal(env.app.youtube.jobs[0].state, 'done');
  await env.app.stop();
});

test('NAS switched off: the download is kept on the Pi, plays, and moves to the NAS when it is back', async () => {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  // a "NAS folder" that can't be reached: its parent is a file for now
  const nas = path.join(env.root, 'nas');
  fs.writeFileSync(nas, 'not a folder');
  env.app.cfg.set({ ytFolder: path.join(nas, 'Music', 'YouTube') });
  const toasts = []; env.P.on('toast', (x) => toasts.push(x.msg));
  await env.H.youtube({ text: 'https://youtu.be/abcdefghijk', mode: 'download', where: 'end' });
  await wait(300); await settle();
  const pendingFile = env.P.S.queue[0].path;
  assert.ok(pendingFile.startsWith(path.join(env.root, 'data', 'audio', 'pending')), pendingFile);
  assert.ok(toasts.some(t => /kept on the Pi until the folder is reachable/.test(t)));
  assert.equal((await env.H.storage()).pending.count, 1);
  // the NAS comes back
  fs.unlinkSync(nas);
  const moved = await env.app.youtube.movePending();
  assert.equal(moved, 1);
  const to = path.join(nas, 'Music', 'YouTube', path.basename(pendingFile));
  assert.ok(fs.existsSync(to));
  assert.ok(!fs.existsSync(pendingFile));
  assert.equal(env.P.S.queue[0].path, to, 'the queue follows the file');
  assert.equal((await env.H.storage()).pending.count, 0);
  await env.app.stop();
});

// Settings › YouTube › Also on the NAS
async function nasEnv() {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  env.nas = path.join(env.root, 'nas', 'music', 'YouTube');
  env.save = path.join(env.app.musicDir, 'YouTube');
  env.toasts = []; env.P.on('toast', (x) => env.toasts.push(x.msg));
  // the NAS folder must be a place the pages may use: a library folder is one
  fs.mkdirSync(path.join(env.root, 'nas', 'music'), { recursive: true });
  await env.app.library.add(path.join(env.root, 'nas', 'music')); await wait(50);
  return env;
}
const download = async (env, id = 'abcdefghijk') => { await env.H.youtube({ text: 'https://youtu.be/' + id, mode: 'download', where: 'end' }); await wait(300); await settle(10); };

test('also on the NAS — copy: each download stays on the Pi and a copy goes to the NAS folder', async () => {
  const env = await nasEnv();
  assert.equal((await env.H.ytNas({ mode: 'copy', path: path.join(env.save, 'x') })).error, 'Choose a folder outside the YouTube save folder');
  assert.equal((await env.H.ytNas({ mode: 'copy', path: path.join(path.dirname(env.root), 'elsewhere') })).ok, false, 'only the Pi, pendrives, the NAS');
  assert.equal((await env.H.ytNas({ mode: 'copy' })).error, 'Choose the NAS folder first');
  const r = await env.H.ytNas({ mode: 'copy', path: env.nas });
  assert.equal(r.ok, true); assert.match(r.msg, /Each new YouTube download will be copied to YouTube/);
  const s = await env.H.settings();
  assert.equal(s.ytNasMode, 'copy'); assert.equal(s.ytNasFolder, env.nas);
  await download(env);
  const name = 'Video abcdefghijk [abcdefghijk] [192k].mp3';
  assert.ok(fs.existsSync(path.join(env.save, name)), 'kept on the Pi');
  assert.ok(fs.existsSync(path.join(env.nas, name)), 'copied to the NAS');
  assert.equal(env.P.S.queue[0].path, path.join(env.save, name), 'the queue plays the Pi copy');
  assert.ok(env.toasts.some(t => t === `Copied “${name}” to YouTube`), env.toasts.join(' | '));
  // "Copy the songs already saved": nothing twice
  assert.match((await env.H.ytNasNow()).msg, /Copying 1 song to YouTube/);
  await env.app.youtube.nasChain;
  assert.deepEqual(fs.readdirSync(env.nas), [name]);
  await env.app.stop();
});

test('also on the NAS — move: the song leaves the Pi; queue, favourites and old playlists follow it', async () => {
  const env = await nasEnv();
  await env.H.ytNas({ mode: 'move', path: env.nas });
  await download(env);
  const name = 'Video abcdefghijk [abcdefghijk] [192k].mp3';
  const from = path.join(env.save, name), to = path.join(env.nas, name);
  await env.app.youtube.nasChain; await settle(10);
  assert.ok(!fs.existsSync(from), 'not kept on the Pi');
  assert.ok(fs.existsSync(to), 'on the NAS');
  assert.equal(env.P.S.queue[0].path, to, 'the queue follows the song');
  assert.ok(env.toasts.some(t => t === `Moved “${name}” to YouTube`), env.toasts.join(' | '));
  // a playlist / schedule saved with the old place still finds it
  const r = await env.P.resolveEntries([{ path: from }]);
  assert.equal(r.missing, 0); assert.equal(r.tracks[0].path, to);
  assert.equal((await env.P.tracksFor([from]))[0].path, to);
  await env.app.stop();
});

test('also on the NAS while the NAS is off: the song waits on the Pi and goes over when the NAS is back', async () => {
  const env = await nasEnv();
  await env.H.ytNas({ mode: 'move', path: env.nas });
  let up = false; env.app.youtube.mountedCheck = async (f) => (f === env.nas ? up : true);
  await download(env);
  await env.app.youtube.nasChain;
  const name = 'Video abcdefghijk [abcdefghijk] [192k].mp3';
  assert.ok(fs.existsSync(path.join(env.save, name)), 'waits on the Pi');
  assert.equal((await env.H.settings()).ytNasWaiting, 1);
  assert.ok(env.toasts.some(t => /1 song waits for the NAS/.test(t)), env.toasts.join(' | '));
  up = true;
  await env.app.youtube.movePending();
  assert.ok(fs.existsSync(path.join(env.nas, name)));
  assert.ok(!fs.existsSync(path.join(env.save, name)));
  assert.equal(env.P.S.queue[0].path, path.join(env.nas, name));
  assert.equal((await env.H.settings()).ytNasWaiting, 0);
  // Off: nothing more goes to the NAS
  await env.H.ytNas({ mode: 'off' });
  await download(env, 'bbbbbbbbbbb');
  await env.app.youtube.nasChain;
  assert.ok(fs.existsSync(path.join(env.save, 'Video bbbbbbbbbbb [bbbbbbbbbbb] [192k].mp3')));
  assert.ok(!fs.existsSync(path.join(env.nas, 'Video bbbbbbbbbbb [bbbbbbbbbbb] [192k].mp3')));
  await env.app.stop();
});

test('"Save only" saves without adding to the queue; Add from YouTube window rows keep their own mode', async () => {
  const y = fakeYtDlp();
  const env = await makeApp({ youtube: { runTool: y.run, ensure: async () => 'yt-dlp' } });
  const res = await env.H.ytResolve({ text: 'https://youtu.be/abcdefghijk https://www.youtube.com/playlist?list=PLxyz' });
  assert.equal(res.items.length, 2);
  assert.equal(res.items[1].title, 'My list');
  const r = await env.H.ytAdd({ rows: [{ mode: 'save', ids: ['abcdefghijk'] }, { mode: 'stream', ids: res.items[1].items.map(v => v.id) }], where: 'end' });
  assert.match(r.msg, /2 streaming — added to the queue · saving 1 as MP3/);
  await wait(200);
  assert.deepEqual(env.P.S.queue.map(t => t.name), ['List song 1', 'List song 2']);
  const jobs = await env.H.ytJobs();
  assert.equal(jobs.items[0].mode, 'save'); assert.equal(jobs.items[0].state, 'done');
  await env.app.stop();
});
