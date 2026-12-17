// The YouTube quality on the TV: ONE setting for the queue's YouTube videos and the TV's YouTube link (tvSet ytQuality,
// Settings › YouTube, the queue row's menu). The YouTube video the queue plays opens again in a new quality (an ordinary
// video at its place, a live stream at the live point), and the queue shows the picture the TV gets (720 = 720p).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeApp, makeFiles, settle } = require('./helpers');

const noTool = { runTool: async () => ({ code: 0, out: '', err: '' }), ensure: async () => '/x/yt-dlp' };
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

test('YouTube quality on the TV: one setting; the YouTube video playing opens again in it — at its place, a live stream at the live point', async () => {
  const env = await makeApp({ youtube: noTool });
  await env.H.ytAdd({ rows: [
    { id: 'AAAAAAAAAAA', title: 'A class', duration: 600, mode: 'stream' },
    { id: 'LLLLLLLLLLL', title: 'Live Murli', duration: 0, mode: 'stream', live: true }], where: 'end' });
  const [v, l] = env.V.S.queue;
  assert.equal(l.live, true, 'a live stream is kept as one');
  assert.equal(v.live, undefined);
  assert.equal((await env.H.ytTool()).stream, 1080, 'up to 1080p at first');
  assert.equal(env.V.state().ytq, 1080);

  // an ordinary YouTube video: the picture the TV gets is shown; a new quality opens it again at its place
  await env.H.play({ id: v.id }); await settle();
  assert.match(env.screen.format, /height<=\?1080/);
  env.screen.pos = 125; env.screen.dur = 600;
  await env.V.pollPosition();
  assert.equal(env.V.state().lines, 720, 'YouTube sent less than asked (the pretend screen: 720p at most)');
  const shows = env.screen.shows;
  const r = await env.H.tvSet({ ytQuality: 480 }); await settle();
  assert.equal(r.ok, true);
  assert.equal(r.msg, 'YouTube on the TV: up to 480p — the video playing opens again in it');
  assert.equal(env.screen.shows, shows + 1, 'opened again');
  assert.equal(env.screen.shown, v.path);
  assert.match(env.screen.format, /height<=\?480/);
  assert.equal(env.screen.pos, 125, 'at its place');
  assert.equal(env.V.state().lines, 0, 'not known until the TV says');
  await env.V.pollPosition();
  assert.equal(env.V.state().lines, 480);
  assert.equal((await env.H.ytTool()).stream, 480, 'Settings › YouTube shows the same setting');
  assert.equal(env.V.state().ytq, 480);
  assert.equal((await env.H.tv()).ytQuality, 480, 'the YouTube link’s tab too');

  // a live stream: at the live point, not at the time it had played
  await env.H.play({ id: l.id }); await settle();
  env.screen.pos = 900;
  await env.V.pollPosition();
  await env.H.tvSet({ ytQuality: 720 }); await settle();
  assert.equal(env.screen.shown, l.path);
  assert.equal(env.screen.pos, 0);
  assert.match(env.screen.format, /height<=\?720/);

  // the same quality again, an unknown one: nothing opens again
  const n = env.screen.shows;
  assert.equal((await env.H.tvSet({ ytQuality: 720 })).ok, true);
  assert.equal((await env.H.tvSet({ ytQuality: 360 })).ok, false);
  await settle();
  assert.equal(env.screen.shows, n);
});

test('YouTube quality on the TV: a video file playing does not open again; black stays black', async () => {
  const env = await makeApp({ youtube: noTool });
  const files = makeFiles(path.join(env.root, 'videos'), ['a.mp4']);
  await env.H.add({ paths: files, how: 'end' });
  await env.H.ytAdd({ rows: [{ id: 'AAAAAAAAAAA', title: 'A class', duration: 600, mode: 'stream' }], where: 'end' });
  await env.H.play({ id: env.V.S.queue[0].id }); await settle();
  let n = env.screen.shows;
  const r = await env.H.tvSet({ ytQuality: 480 }); await settle();
  assert.equal(r.msg, 'YouTube on the TV: up to 480p');
  assert.equal(env.screen.shows, n);
  assert.equal(env.V.state().lines, 0, 'a file: no YouTube quality');
  // black: the place is kept, nothing opens until black ends (then in the new quality)
  await env.H.play({ id: env.V.S.queue[1].id }); await settle();
  await env.V.toggleBlack(); await settle();
  n = env.screen.shows;
  await env.H.tvSet({ ytQuality: 720 }); await settle();
  assert.equal(env.screen.shows, n);
  await env.V.toggleBlack(); await settle();
  assert.match(env.screen.format, /height<=\?720/);
});

test('the pages: Settings › YouTube (both pages), the queue row’s menu and right-click, the quality on the playing row, the phone', () => {
  const html = read('web/index.html');
  const sel = html.match(/<select id="ytStreamSet">([\s\S]*?)<\/select>/);
  assert.ok(sel, 'Settings › YouTube › Streaming quality on the TV');
  assert.deepEqual([...sel[1].matchAll(/value="(\d+)"/g)].map(m => +m[1]), [1080, 720, 480]);
  assert.match(html, /Download quality\s*<select id="ytQualitySet">/, 'the download quality says so');
  const yt = read('web/youtube.js');
  assert.match(yt, /setSelect\(\$\('#ytStreamSet'\), r\.stream\)/);
  assert.match(yt, /q\('tvSet', \{ ytQuality: \+v \}\)/);
  assert.match(read('web/core.js'), /ytStreamSync\(\)/, 'kept in step with the live state');
  const pl = read('web/player.js');
  assert.match(pl, /\$\('#queueList'\)\.addEventListener\('contextmenu'/, 'right-click a queue row: its menu');
  assert.match(pl, /YT_STREAM_Q\.map\(\(\[v, t\]\) => \(\{ label: `YouTube quality: \$\{t\}`/);
  assert.match(pl, /\$\{\+ST\.q\.lines\}p/, 'the playing row shows the picture the TV gets');
  const ch = read('web/chrome.js');
  assert.match(ch, /id="bkcYtVStream"/, 'the audio page’s Settings › YouTube has it too');
  assert.match(ch, /post\('tvSet', \{ ytQuality: \+e\.target\.value \}\)/);
  const ph = read('phone/app.js');
  assert.match(ph, /YouTube quality: \$\{t\}/, 'the phone remote’s menu');
  assert.match(ph, /\$\{Q\(\)\.lines\}p/, 'the phone remote’s row');
});

test('the video page’s scripts share one global scope: no top-level name is defined twice (the later one would replace the first)', () => {
  // (library.js and player.js both had a rowMenu: the queue's ⋯ and right-click showed the library's menu)
  const files = [...read('web/index.html').matchAll(/<script src="\/([\w.-]+\.js)"><\/script>/g)].map(m => m[1]);
  assert.ok(files.includes('player.js') && files.includes('library.js'));
  const seen = new Map();
  for (const f of files) {
    for (const m of read(`web/${f}`).matchAll(/^(?:async\s+)?function\s+([\w$]+)|^(?:const|let|var|class)\s+([\w$]+)/gm)) {
      const n = m[1] || m[2];
      seen.set(n, [...(seen.get(n) || []), f]);
    }
  }
  assert.deepEqual([...seen].filter(([, fs]) => fs.length > 1).map(([n, fs]) => `${n}: ${fs.join(', ')}`), []);
  assert.match(read('web/player.js'), /function queueRowMenu\(btn, e\)/);
});
