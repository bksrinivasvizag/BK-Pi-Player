// Answers to POST /api/q/<name> — everything the page, the phone remote and the Settings window ask. See API.md.
const fs = require('fs');
const crypto = require('crypto');
const fsp = fs.promises;
const path = require('path');
const media = require('./media');
const { coll, folderName, isInside, parseYouTube, ytWatch, liveLinkOf, channelLabel } = require('./util');
const Profiles = require('./profiles');
const SETORDER = require('./settings-order');

// Settings › What this Pi does: what the profile switches off is refused here (the pages also hide it)
const VIDEO_ONLY = ['play', 'pause', 'seek', 'speed', 'option', 'useQueue', 'queue', 'add', 'addFolder', 'youtube', 'remove', 'move', 'clear', 'setStart', 'queueExport',
  'folders', 'browse', 'search', 'folderAdd', 'pdAnswer', 'pdAuto', 'folderRemove', 'folderEnable', 'rescan', 'mkdir', 'ytResolve', 'ytAdd', 'ytJobs', 'ytClearDone', 'coll', 'collCounts', 'fav', 'collForget',
  'queueTool', 'queueUndo', 'playlists', 'playlistSave', 'playlistLoad', 'playlistDelete', 'playlistRename', 'playlistItems', 'schedules', 'scheduleSave', 'scheduleDelete', 'scheduleEnable', 'schedulerOn', 'scheduleRunNow', 'schedStop'];
// (a timed change that will play the video queue: the queue is made ready while the video player is still off — its editor asks
// with "prepare". Only the list changes: what is added goes to the end, nothing plays, the TV stays as it is)
const PREPARE = ['queue', 'add', 'youtube', 'remove', 'search'];
// (ytTool, ytUpdate, ytAuto, ytFolder, ytQuality are not here: Settings › YouTube is one section for both players, so the audio page sets them too)
const AUDIO_QUALITIES = ['128', '192', '256', '320', 'original'];
const VIDEO_COMMANDS = ['playpause', 'play', 'pause', 'next', 'prev', 'stop', 'black', 'shuffle', 'loop', 'stopafter', 'seek', 'jump', 'queue'];
const SWITCHED_OFF = (what) => `${what} is switched off in Settings › What this Pi does`;

function makeHandlers(ctx) {
  const playerName = () => ctx.cfg.get('playerName') || require('os').hostname();   // this Pi's name (Settings › This Pi)
  // the YouTube live channels, shared with the audio player (cfg "ytChannels"; the audio page shows the change at once)
  const liveChannels = () => { const l = ctx.cfg.get('ytChannels'); return Array.isArray(l) ? l.filter(c => c && liveLinkOf(c.url)) : []; };
  const saveChannels = (list) => {
    ctx.cfg.set({ ytChannels: list }); ctx.cfg.saveNow();
    if (ctx.audio && ctx.audio.running && ctx.audio.player && ctx.audio.player.collChanged) ctx.audio.player.collChanged();
    ctx.player.emit('change');
  };
  const { player: V, library: L, youtube: Y, storage: ST, system: SYS, cfg, tv } = ctx;
  const fresh = () => { V.lastToast = ''; };
  const said = (fallback) => { if (!V.lastToast && fallback) V.toast(fallback); return V.said(fallback); };
  // folders a page may look into, save into or upload into
  const allowed = (p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
    return ST.allowedRoots(L.folders.map(f => f.path)).some(r => isInside(p, r));
  };
  // files the page names → queue entries: library files, or any video / picture file in an allowed folder
  function entriesOf(paths) {
    const out = [];
    for (const p of Array.isArray(paths) ? paths : []) {
      // a YouTube live channel from the Library's "YouTube live": { path: its live page, name: the channel }
      if (p && typeof p === 'object' && typeof p.path === 'string' && liveLinkOf(p.path)) { out.push({ path: liveLinkOf(p.path), kind: 'url', name: String(p.name || channelLabel(p.path)).slice(0, 80) }); continue; }
      if (typeof p !== 'string') continue;
      if (/^https?:\/\//i.test(p)) { out.push({ path: p, kind: 'url' }); continue; }
      const t = L.track(p);
      if (t) { out.push({ path: t.path, kind: t.pic ? 'picture' : 'video', name: t.name }); continue; }
      if (allowed(p) && media.isMedia(p) && fs.existsSync(p)) out.push({ path: p, kind: media.isImage(p) ? 'picture' : 'video' });
    }
    return out;
  }
  const rTrack = (t) => ({ path: t.path, name: t.name, ext: t.ext, rel: t.rel || '', kind: t.video ? 'video' : 'picture', dur: t.video ? ctx.durations.get(t.path) || 0 : 0 });
  // the videos in the YouTube download folder (and its sub-folders, 2 deep), newest first
  async function ytFiles() {
    const out = [], root = Y.saveFolder();
    async function walk(dir, depth) {
      let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const d of ents) {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) { if (depth < 2 && !d.name.startsWith('.')) await walk(p, depth + 1); continue; }
        if (!media.isMedia(p) || /\.(part|ytdl|tmp)$/i.test(d.name)) continue;
        let st; try { st = await fsp.stat(p); } catch { continue; }
        const t = L.track(p), pic = media.isImage(p);
        out.push({ path: p, name: t ? t.name : path.basename(p, path.extname(p)), ext: path.extname(p).slice(1).toUpperCase(), kind: pic ? 'picture' : 'video', dur: pic ? 0 : ctx.durations.get(p) || 0, at: st.mtimeMs });
      }
    }
    await walk(root, 0);
    out.sort((a, b) => b.at - a.at);
    const vids = out.filter(x => x.kind === 'video' && !x.dur).map(x => x.path); if (vids.length) ctx.durations.want(vids.slice(0, 300));
    return out.slice(0, 3000);
  }

  // Stream Deck / Companion / simple web commands
  const tvSay = (what) => { tv.show(what).then((r) => V.toast(r.ok ? r.msg : r.error, !r.ok)).catch(() => {}); };
  function runCommand(cmd, arg) {
    const f = {
      playpause: () => V.togglePause(), play: () => V.setPaused(false), pause: () => V.setPaused(true),
      next: () => V.next(), prev: () => V.prev(), stop: () => V.stop(),
      black: () => V.toggleBlack(),
      shuffle: () => V.option('shuffle', !V.S.shuffle), loop: () => V.option('loop', { off: 'all', all: 'one', one: 'off' }[V.S.loop]),
      stopafter: () => V.option('stopAfter', !V.S.stopAfter),
      volup: () => tv.set({ volume: Math.min(100, tv.opts().volume + 5) }), voldown: () => tv.set({ volume: Math.max(0, tv.opts().volume - 5) }),
      mute: () => tv.set({ mute: !tv.opts().mute }),
      volume: () => { if (isFinite(arg)) tv.set({ volume: Math.max(0, Math.min(100, arg)) }); },
      seek: () => { if (isFinite(arg)) V.seek(+arg); }, jump: () => { if (isFinite(arg)) V.jump(+arg); },
      // the TV screen's own modes (Settings › TV screen)
      tvauto: () => tvSay('auto'), tvdefault: () => tvSay('default'), tvblank: () => tvSay('blank'), tvtoggle: () => tvSay('blanktoggle'), tvstart: () => tvSay('start'),
      tvmute: () => tvSay('mute'), tvnext: () => tvSay('next'),
      queue: () => V.ensureActive().then(() => tv.apply()),            // back to the queue after a TV screen mode
    }[cmd];
    if (!f) return false;
    Promise.resolve(f()).catch(() => {}).finally(() => V.emit('change'));
    return true;
  }

  const H = {
    // ---------------- playing ----------------
    cmd: ({ name, arg }) => (runCommand(String(name), arg === undefined ? undefined : +arg) ? { ok: true } : { ok: false, error: 'unknown command' }),
    play: async ({ id }) => { const i = V.indexOfId(String(id)); if (i < 0) return { ok: false, error: 'That item is no longer in the queue' }; await V.play(i); return { ok: true }; },
    pause: async ({ on }) => { await V.setPaused(!!on); return { ok: true }; },
    seek: async ({ s }) => { await V.seek(+s); return { ok: true }; },
    speed: async ({ x }) => ((await V.setSpeed(+x)) ? { ok: true } : { ok: false, error: 'unknown speed' }),
    option: ({ k, v }) => V.option(String(k), v),
    volume: async ({ v, mute }) => tv.set({ ...(v !== undefined ? { volume: +v } : {}), ...(mute !== undefined ? { mute: !!mute } : {}) }),
    // "Play from the queue" — the TV leaves the picture / video / YouTube / slideshow tab and shows the queue again
    useQueue: async () => { fresh(); const r = await tv.set({ enabled: true, mode: 'queue' }); if (r.ok) V.toast('TV: the queue plays on the screen'); return r; },

    // ---------------- the queue ----------------
    queue: () => V.list(),
    add: async ({ paths, how }) => {
      fresh();
      const list = entriesOf(paths);
      if (!list.length) return { ok: false, error: 'Those files were not found' };
      const r = await V.add(list, ['next', 'now'].includes(how) ? how : 'end');
      if (r.ok) V.toast(r.added === 1 ? `Added “${list[0].name || path.basename(list[0].path)}”` : `Added ${r.added} items`);
      return { ...r, msg: V.lastToast };
    },
    addFolder: async ({ root, key = '', how }) => {
      const b = L.browse(root, key);
      if (!b) return { ok: false, error: 'Folder not found' };
      fresh();
      const r = await V.add(b.songs.map(t => ({ path: t.path, kind: t.pic ? 'picture' : 'video', name: t.name })), how === 'next' ? 'next' : 'end');
      if (r.ok) V.toast(`Added ${r.added} items from “${key ? key.split('/').pop() : folderName(root)}”`);
      return { ...r, msg: V.lastToast };
    },
    youtube: async ({ text, how }) => {
      const list = V.youtubeEntries(text);
      if (!list.length) return { ok: false, error: 'That is not a YouTube link' };
      if (tv.ytTool && !tv.ytTool.ready()) tv.ytTool.ensure().catch(() => {});       // the tool is fetched the first time
      fresh();
      const r = await V.add(list, ['next', 'now'].includes(how) ? how : 'end');
      if (r.ok) V.toast(r.added === 1 ? 'YouTube link added to the queue' : `${r.added} YouTube links added`);
      return { ...r, msg: V.lastToast };
    },
    remove: async ({ ids }) => { fresh(); const r = await V.remove(Array.isArray(ids) ? ids.map(String) : []); if (r.ok) V.toast(r.removed === 1 ? 'Removed from the queue — Undo (beside YouTube) puts it back' : `Removed ${r.removed} items — Undo (beside YouTube) puts them back`); return r; },
    move: ({ ids, to }) => V.move(Array.isArray(ids) ? ids.map(String) : [], Math.max(0, +to || 0)),
    clear: async () => { fresh(); await V.clear(); return said('Queue cleared'); },
    setStart: ({ id, s }) => V.setStart(String(id), +s),
    // queue tools (⋯), undo, playlists
    queueTool: ({ tool }) => V.tool(String(tool || '')),
    queueUndo: () => V.undo(),
    playlists: () => V.plList(),
    playlistSave: ({ name, ids }) => V.plSave(name, ids),
    playlistLoad: async ({ name, how }) => { fresh(); return V.plLoad(String(name || ''), String(how || 'end')); },
    playlistDelete: ({ name }) => V.plDelete(name),
    playlistRename: ({ name, to }) => V.plRename(name, to),
    playlistItems: ({ name }) => { const p = V.playlists().find(x => x.name === String(name || '')); return p ? { ok: true, items: p.items.map(e => ({ path: e.path, name: e.name })) } : { ok: false, error: 'That playlist is not there any more' }; },
    // the Scheduler: videos at set times (scheduler.js decides when; the player plays them)
    schedules: () => ctx.scheduler.list(),
    scheduleSave: ({ item }) => { const r = ctx.scheduler.upsert(item || {}); if (r.ok) V.toast(r.msg); return r; },
    scheduleDelete: ({ id }) => { const r = ctx.scheduler.remove(String(id || '')); if (r.ok) V.toast(r.msg); return r; },
    scheduleEnable: ({ id, enabled }) => ctx.scheduler.setEnabled(String(id || ''), !!enabled),
    schedulerOn: ({ on }) => { const r = ctx.scheduler.setOn(!!on); V.toast(r.msg); return r; },
    scheduleRunNow: async ({ id }) => { fresh(); const r = await ctx.scheduler.runNow(String(id || '')); return r.ok ? said() : r; },
    schedStop: async () => ((await V.schedStop()) ? { ok: true, msg: 'Scheduled videos stopped' } : { ok: true, msg: 'No scheduled video is playing' }),
    queueExport: () => ({ ok: true, text: '#EXTM3U\n' + V.S.queue.map(e => `#EXTINF:-1,${e.name}\n${e.path}`).join('\n') + '\n' }),

    // ---------------- library ----------------
    folders: () => ({ ok: true, items: L.list() }),
    browse: ({ root, key = '', deep }) => { const b = L.browse(root, key, deep); if (!b) return { ok: false, error: 'Folder not found' }; return { ok: true, ...b, songs: b.songs.map(rTrack) }; },
    // the Library's lists (like the audio player): favs | recent | most | yt (the YouTube download folder) — and how many each has
    coll: async ({ name }) => {
      const dur = (x) => (x.kind === 'video' ? ctx.durations.get(x.path) || 0 : 0);
      const live = (x) => x.kind === 'url' || fs.existsSync(x.path);
      if (['favs', 'recent', 'most'].includes(name)) return { ok: true, name, items: V.history(name).filter(live).map(x => ({ ...x, ext: x.kind === 'url' ? 'YT' : path.extname(x.path).slice(1).toUpperCase(), dur: dur(x) })) };
      if (name === 'yt') return { ok: true, name, folder: Y.saveFolder(), items: await ytFiles() };
      return { ok: false, error: 'unknown list' };
    },
    collCounts: async () => ({ ok: true, favs: V.history('favs').length, recent: V.history('recent').length, most: V.history('most').length, yt: (await ytFiles()).length, live: liveChannels().length, hv: V.hv }),
    // ★ the playing item (no path) or a library file / link
    fav: ({ path: p, name, kind, on }) => {
      const e = p ? { path: String(p), name: name || (L.track(p) || {}).name || path.basename(String(p), path.extname(String(p))), kind: kind || (media.isImage(String(p)) ? 'picture' : /^https?:/i.test(p) ? 'url' : 'video') } : V.cur();
      if (!e) return { ok: false, error: 'Nothing is playing' };
      const now = V.setFav(e, on === undefined ? undefined : !!on);
      return { ok: true, fav: now, msg: now ? `Added “${e.name}” to Favourites` : `Removed “${e.name}” from Favourites` };
    },
    collForget: ({ name, paths }) => (V.forget(name, paths === undefined ? undefined : paths) ? { ok: true, msg: paths ? 'Removed from the list' : 'The list is empty now' } : { ok: false, error: 'unknown list' }),
    search: ({ q, limit }) => { const r = L.search(q, Math.min(+limit || 200, 500)); return { ok: true, total: r.total, items: r.items.map(rTrack) }; },
    folderAdd: async ({ path: p }) => {
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const r = await L.add(p);
      if (r.already) return { ok: true, msg: `“${folderName(p)}” is already in the library` };
      if (!r.ok) return r;
      ctx.saveLibrary(); V.toast(`Added “${folderName(p)}” to the library`);
      return { ok: true, msg: V.lastToast };
    },
    // a new pendrive (the bar above the Library): add | always | skip; Settings › Library folders › add new pendrives by themselves
    pdAnswer: async ({ path: p, how }) => { fresh(); const r = await ctx.pendrive.answer(String(p || ''), String(how || '')); return r.ok ? said(r.msg) : r; },
    pdAuto: ({ on }) => { fresh(); const r = ctx.pendrive.setAuto(!!on); return said(r.msg); },
    folderRemove: ({ root }) => { if (!L.remove(root)) return { ok: false, error: 'Folder not found' }; ctx.saveLibrary(); V.toast(`Removed “${folderName(root)}” from the library (the files are not deleted)`); return said(); },
    folderEnable: ({ root, enabled }) => (L.setEnabled(root, enabled) ? (ctx.saveLibrary(), { ok: true }) : { ok: false, error: 'Folder not found' }),
    rescan: ({ root }) => {
      if (root) { const f = L.find(root); if (!f) return { ok: false, error: 'Folder not found' }; L.scan(f); return { ok: true, msg: `Rescanning “${folderName(root)}”…` }; }
      L.rescanAll(); return { ok: true, msg: 'Rescanning all library folders…' };
    },
    fsList: async ({ path: p, files }) => {
      const places = await ST.places();
      if (!p) return { ok: true, path: null, parent: null, dirs: [], places };
      p = path.resolve(String(p));
      if (!allowed(p)) return { ok: false, error: 'That folder can’t be opened here', places };
      let ents;
      try { ents = await Promise.race([fsp.readdir(p, { withFileTypes: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]); }
      catch (e) { return { ok: false, error: e.message === 'timeout' ? 'The folder did not answer — is the NAS switched on?' : 'That folder can’t be opened', places }; }
      const dirs = ents.filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'lost+found' && e.name !== 'System Volume Information')
        .map(e => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => coll.compare(a.name, b.name));
      const mediaFiles = ents.filter(e => e.isFile() && !e.name.startsWith('.') && media.isMedia(e.name));
      const parent = path.dirname(p);
      return { ok: true, path: p, parent: parent !== p && allowed(parent) ? parent : null, dirs, songs: mediaFiles.length, places,
        ...(files ? { files: mediaFiles.map(e => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => coll.compare(a.name, b.name)).slice(0, 2000) } : {}) };
    },
    mkdir: async ({ path: p, name }) => {
      name = String(name || '').trim();
      if (!allowed(p)) return { ok: false, error: 'That folder can’t be changed here' };
      if (!name || /[\\/\x00-\x1f]/.test(name) || name === '.' || name === '..' || name.length > 120) return { ok: false, error: 'Type a folder name' };
      const full = path.join(p, name);
      try { await fsp.mkdir(full); } catch (e) { return { ok: false, error: e.code === 'EEXIST' ? 'A folder with that name is already there' : 'Could not make the folder' }; }
      return { ok: true, path: full };
    },

    // ---------------- YouTube (the desktop Video Player's YouTube window) ----------------
    // Paste or drag many links: ytResolve lists them (picture, title, length — a playlist becomes its videos), then each row
    // is Stream (the TV's mpv plays the link: needs internet the whole time) or Download (saved as MP4 on the Pi, then plays
    // like any file), and ytAdd puts them in the queue at the end or after the playing one.
    ytResolve: async ({ text }) => {
      const found = parseYouTube(String(text || ''));
      if (!found.length) return { ok: false, error: 'That is not a YouTube link — a video, a Short, a live stream or a playlist' };
      const urls = [...new Set(found.map(p => (p.kind === 'video' ? ytWatch(p.id) : `https://www.youtube.com/playlist?list=${encodeURIComponent(p.id)}`)))].slice(0, 50);
      try {
        const r = await Y.resolve(urls);
        if (!r.items.length) return { ok: false, error: r.error || 'Nothing found at that link' };
        const seen = new Set();
        const items = r.items.filter(i => !seen.has(i.id) && seen.add(i.id)).slice(0, 500);
        return { ok: true, items, playlist: r.playlist || '', many: found.some(p => p.kind !== 'video') };
      } catch (e) { return { ok: false, error: e.message || 'Could not read the link' }; }
    },
    // rows: [{ id, title, duration, mode: stream|download, quality? }], where: end | next
    ytAdd: async ({ rows, where }) => {
      const list = (Array.isArray(rows) ? rows : []).filter(r => r && /^[\w-]{11}$/.test(String(r.id))).slice(0, 500);
      if (!list.length) return { ok: false, error: 'Nothing to add' };
      fresh();
      const defaultQ = String(cfg.get('ytDlQuality') || '1080');
      const queued = list.filter(r => r.mode !== 'save'), saveOnly = list.length - queued.length;
      const entries = queued.map(r => (r.mode === 'download'
        ? { kind: 'video', path: `yt:${r.id}`, name: r.title || 'YouTube video', yt: r.id, d: +r.duration || 0, wait: true }
        : { kind: 'url', path: ytWatch(r.id), name: r.title || 'YouTube video', yt: r.id, d: +r.duration || 0, live: !!r.live }));
      const r = entries.length ? await V.add(entries, where === 'next' ? 'next' : 'end') : { ok: true, added: 0, ids: [] };
      for (const row of list) if (row.mode === 'download' || row.mode === 'save') Y.save(row.id, String(row.quality || defaultQ), row.title || '', 'download', !!row.live).catch(() => {});
      if (list.some(x => x.mode !== 'download') && tv.ytTool && !tv.ytTool.ready()) tv.ytTool.ensure().catch(() => {});
      const dl = list.filter(x => x.mode === 'download').length, vw = (n) => (n === 1 ? '1 video' : n + ' videos');
      V.toast(queued.length ? `Added ${vw(queued.length)} to the queue${dl ? ` — ${dl} downloading` : ''}${saveOnly ? ` · saving ${vw(saveOnly)} on the Pi` : ''}` : `Saving ${vw(saveOnly)} on the Pi (Library › YouTube videos)`);
      return { ...r, msg: V.lastToast };
    },
    ytJobs: () => ({ ok: true, items: Y.jobs.map(j => ({ ...j })), tool: Y.tool }),
    ytClearDone: () => { Y.clearDone(); return { ok: true }; },
    ytTool: async () => ({ ok: true, installed: fs.existsSync(Y.toolPath()), version: await Y.version().catch(() => ''), checked: cfg.get('ytChecked') || 0, auto: cfg.get('ytAuto') !== false,
      folder: Y.saveFolder(), quality: String(cfg.get('ytDlQuality') || '1080'), stream: tv.opts().ytQuality }),     // stream: the quality on the TV (tvSet ytQuality)
    ytAuto: ({ on }) => { cfg.set({ ytAuto: !!on }); if (on) Y.autoUpdate(); return { ok: true, msg: on ? 'The YouTube tool will update itself every day' : 'Automatic updates of the YouTube tool are off' }; },
    ytUpdate: async () => { try { const v = await Y.update(); return { ok: true, version: v, msg: v ? `YouTube tool: version ${v}` : 'YouTube tool updated' }; } catch (e) { return { ok: false, error: e.message }; } },
    ytFolder: async ({ path: p }) => {
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      cfg.set({ ytFolder: path.resolve(p) }); V.toast(`YouTube downloads will be saved in ${folderName(p)}`);
      return said();
    },
    ytQuality: ({ quality }) => {
      if (!['2160', '1440', '1080', '720', '480', '360', 'best'].includes(String(quality))) return { ok: false, error: 'unknown quality' };
      cfg.set({ ytDlQuality: String(quality) }); return { ok: true, msg: `YouTube downloads: ${quality === 'best' ? 'the best quality' : quality + 'p'}` };
    },

    // ---------------- pendrives and NAS ----------------
    storage: async () => ({ ok: true, ...(await ST.info()) }),
    driveEject: async ({ path: p }) => { const r = await ST.eject(p); if (r.ok) V.toast(r.msg); return r; },
    nasDiscover: () => ST.discover(),
    nasShares: (o) => ST.shares(o || {}),
    nasAdd: async (o) => {
      const r = await ST.nasAdd(o || {});
      if (!r.ok) return r;
      V.toast(r.msg);
      if (o.addToLibrary !== false) { const a = await L.add(r.nas.path); if (a.ok) { ctx.saveLibrary(); V.toast(`${r.msg} — added to the library`); } }
      return { ok: true, msg: V.lastToast, nas: r.nas };
    },
    nasRemove: async ({ id }) => {
      const n = ST.nas().find(x => x.id === id);
      if (n) for (const f of L.folders.filter(f => isInside(f.path, n.path))) L.remove(f.path);
      const r = await ST.nasRemove(id); if (r.ok) { ctx.saveLibrary(); V.toast(r.msg); } return r;
    },
    nasRetry: async ({ id }) => { const r = await ST.nasRetry(id); if (r.ok) { L.rescanMissing(); V.toast(r.msg); } return r; },

    // ---------------- YouTube live channels: ONE list for both players (the audio player's Library › YouTube live, and the
    // Video player's Library › YouTube live). Kept by the channel's live page (…/channel/UC…/live, …/@name/live), so each
    // plays what the channel streams live then.
    ytChannels: () => ({ ok: true, items: liveChannels() }),
    // old: the channel being changed (its name or link) — it keeps its place in the list
    ytChannelSave: ({ url, name, old }) => {
      const link = liveLinkOf(url);
      if (!link) return { ok: false, error: 'Paste a channel’s live page: youtube.com/channel/UC…/live or youtube.com/@name/live' };
      const all = liveChannels(), at = old ? all.findIndex(c => c.url === old) : -1;
      if (old && at < 0) return { ok: false, error: 'That channel is not in the list' };
      const list = all.filter(c => c.url !== old);
      if (list.some(c => c.url === link)) return { ok: false, error: 'That channel is already in the list' };
      const n = String(name || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80) || channelLabel(link);
      list.splice(at >= 0 ? at : list.length, 0, { url: link, name: n });
      saveChannels(list);
      fresh(); V.toast(old ? `Saved “${n}”` : `Added the live channel “${n}”`);
      return { ok: true, msg: V.lastToast, item: { url: link, name: n } };
    },
    ytChannelMove: ({ url, to }) => {
      const list = liveChannels(), i = list.findIndex(c => c.url === url);
      if (i < 0) return { ok: false, error: 'That channel is not in the list' };
      const j = Math.max(0, Math.min(list.length - 1, i + (to === 'up' ? -1 : 1)));
      [list[i], list[j]] = [list[j], list[i]];
      saveChannels(list);
      return { ok: true };
    },
    // Settings › YouTube › Audio player — saves (MP3): the audio player's own settings (audio.ytFolder, audio.ytQuality),
    // through the audio player while it runs, straight in the settings while it is off (used when the Pi is an audio player)
    ytAudio: () => {
      const A = ctx.audio && ctx.audio.running ? ctx.audio : null;
      return { ok: true, running: !!A, folder: A ? path.resolve(A.youtube.saveFolder()) : path.resolve(ctx.audioYtFolder ? ctx.audioYtFolder() : ''),
        quality: A ? A.player.S.ytQuality : (AUDIO_QUALITIES.includes(String(cfg.get('audio.ytQuality'))) ? String(cfg.get('audio.ytQuality')) : '192') };
    },
    ytAudioFolder: async ({ path: p }) => {
      if (ctx.audio && ctx.audio.running) { const r = await ctx.audio.handlers.ytFolder({ path: p }); if (r.ok) ctx.player.emit('change'); return r; }
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const nas = cfg.get('audio.ytNasFolder');
      if (nas && isInside(nas, p) && ['copy', 'move'].includes(cfg.get('audio.ytNasMode'))) return { ok: false, error: 'The NAS folder (Copy / Move to) is inside this folder — choose another one' };
      cfg.set({ 'audio.ytFolder': path.resolve(p) });
      fresh(); V.toast(`YouTube sound will be saved in ${folderName(p)}`);
      return { ok: true, msg: V.lastToast };
    },
    ytAudioQuality: ({ quality }) => {
      if (!AUDIO_QUALITIES.includes(String(quality))) return { ok: false, error: 'unknown quality' };
      if (ctx.audio && ctx.audio.running) ctx.audio.handlers.set({ what: 'ytQuality', value: String(quality) });
      else cfg.set({ 'audio.ytQuality': String(quality) });
      return { ok: true, msg: `YouTube sound: ${quality === 'original' ? 'the original sound (M4A)' : 'MP3 ' + quality + ' kbps'}` };
    },
    ytChannelDelete: ({ url }) => {
      const list = liveChannels(), n = list.filter(c => c.url !== String(url || ''));
      if (n.length === list.length) return { ok: false, error: 'That channel is not in the list' };
      saveChannels(n);
      fresh(); V.toast(`Removed the live channel “${channelLabel(String(url))}”`);
      return { ok: true, msg: V.lastToast };
    },

    // ---------------- this Pi ----------------
    // urls: the links for phones (the Pi's network addresses, with the remote key) — Settings › Phone and tablet
    system: async () => ({ ok: true, ...(await SYS.info()), playerName: cfg.get('playerName') || '', name: playerName(), urls: SYS.urls(ctx.getKey()) }),
    // this Pi's own name (Settings › This Pi › Name): at the top of the pages and in the browser tab, to tell players apart; empty: the network name
    playerName: ({ name }) => {
      const n = String(name || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      cfg.set({ playerName: n }); cfg.saveNow();
      fresh(); V.toast(n ? `This player is “${n}”` : `This player is called by the Pi’s name again (“${require('os').hostname()}”)`);
      if (ctx.audio && ctx.audio.running && ctx.audio.player) ctx.audio.player.changed();   // (the audio page shows it too)
      V.emit('change');
      return { ok: true, name: playerName(), msg: V.lastToast };
    },
    // Settings (the page): the order of its sections, dragged by the user — kept on the Pi, the same on every device and on the
    // audio player's page too (server/settings-order.js)
    settingsOrder: () => SETORDER.get(cfg),
    settingsOrderSet: ({ order }) => SETORDER.set(cfg, order),
    clock: () => SYS.clock(),
    // the clock in the top bar: 24-hour or 12-hour (AM / PM) — one setting with the audio player (audio.clock12): through the
    // audio player while it runs (its page changes too), straight in the settings while it is off
    clock12: async ({ on } = {}) => {
      let r;
      if (ctx.audio && ctx.audio.running) r = await ctx.audio.handlers.clock12({ on: !!on });
      else { cfg.set({ 'audio.clock12': !!on }); r = { ok: true, clock12: !!on, msg: on ? 'Times are shown in 12 hours (AM / PM)' : 'Times are shown in 24 hours' }; }
      ctx.player.emit('change');          // (the pages' state carries it)
      return r;
    },
    timeSync: async () => { fresh(); const r = await SYS.syncTime(); if (r.ok) { V.toast(r.msg); tv.clockChanged(); } return r; },
    timeSet: async ({ now }) => { fresh(); const r = await SYS.setTime(now); if (r.ok) { V.toast(r.msg); tv.clockChanged(); V.emit('change'); } return r; },

    // ---------------- Settings › TV screen (the four tabs: pictures, videos, YouTube link, slideshow; start screen) ----------------
    tv: () => ({ ...tv.info(), cards: ctx.sound.list.length }),
    tvStats: () => tv.stats(),
    // a tab's "From the NAS": the folder, "Also when the Pi starts"; Update now (in the background — the result is a toast)
    tvNasSet: async ({ kind, path: p, boot }) => { fresh(); const r = await ctx.tvNas.set(String(kind || ''), { path: p, boot }); if (r.ok) V.toast(r.msg); return r; },
    tvNasUpdate: ({ kind }) => {
      const k = String(kind || ''), o = ctx.tvNas.info()[k];
      if (!o) return { ok: false, error: 'unknown tab' };
      if (!o.path) return { ok: false, error: 'Choose the NAS folder first' };
      if (o.running) return { ok: true, msg: 'Already updating from the NAS' };
      ctx.tvNas.update(k);
      return { ok: true, msg: 'Updating from the NAS in the background — the TV keeps showing' };
    },
    tvSlideDelete: async ({ name }) => { fresh(); const r = await tv.removeSlide(name); if (r.ok) V.toast(r.msg); return r; },
    tvSlideHide: async ({ name, hidden }) => { fresh(); const r = await tv.setSlideHidden(name, hidden !== false); if (r.ok) V.toast(r.msg); return r; },
    tvMusicDelete: async ({ name }) => { fresh(); const r = await tv.removeMusic(name); if (r.ok) V.toast(r.msg); return r; },
    // the TV Scheduler: the TV's own plans by time (shared with the audio page — tv.js keeps them)
    tvSchedules: () => tv.schedList(),
    tvSchedSave: async (x) => { fresh(); const r = await tv.schedSave(x || {}); if (r.ok) V.toast(r.msg); return r; },
    tvSchedDelete: async ({ id }) => { fresh(); const r = await tv.schedDelete(String(id || '')); if (r.ok) V.toast(r.msg); return r; },
    tvSchedEnable: async ({ id, enabled }) => { fresh(); const r = await tv.schedEnable(String(id || ''), !!enabled); if (r.ok) V.toast(r.msg); return r; },
    tvSchedSkip: async ({ id, on }) => { fresh(); const r = await tv.schedSkipNext(String(id || ''), on !== false); if (r.ok) V.toast(r.msg); return r; },
    tvSchedOn: async ({ on }) => { fresh(); const r = await tv.schedSetOn(!!on); if (r.ok) V.toast(r.msg); return r; },
    tvSet: async (x) => { fresh(); const r = await tv.set(x || {}); if (r.ok && r.msg) V.toast(r.msg); return r; },
    tvShow: async ({ what, name }) => { fresh(); const r = await tv.show(String(what || ''), name); if (r.ok) V.toast(r.msg); return r; },
    tvDefault: async ({ name }) => { fresh(); const r = await tv.setDefault(name); if (r.ok) V.toast(r.msg); return r; },
    tvDelete: async ({ name }) => { fresh(); const r = await tv.remove(name); if (r.ok) V.toast(r.msg); return r; },
    tvVideoDefault: async ({ name }) => { fresh(); const r = await tv.setDefaultVideo(name); if (r.ok) V.toast(r.msg); return r; },
    tvVideoDelete: async ({ name }) => { fresh(); const r = await tv.removeVideo(name); if (r.ok) V.toast(r.msg); return r; },
    tvStart: async () => { fresh(); const r = await tv.showStart(); if (r.ok) V.toast(r.msg); return r; },

    // ---------------- Settings › Network › Wi-Fi ----------------
    wifi: () => SYS.wifiInfo(),
    wifiScan: () => SYS.wifiScan(),
    wifiConnect: async (x) => { fresh(); const r = await SYS.wifiConnect(x || {}); if (r.ok) { V.toast(r.msg); V.emit('change'); } return r; },
    wifiForget: async ({ uuid }) => { fresh(); const r = await SYS.wifiForget({ uuid }); if (r.ok) V.toast(r.msg); return r; },
    wifiUp: async ({ uuid, ssid }) => {
      fresh();
      const r = await SYS.wifiUp({ uuid });
      if (r.ok) { r.msg = ssid ? `Connected to “${String(ssid).slice(0, 64)}”` : r.msg; V.toast(r.msg); V.emit('change'); }
      return r;
    },
    wifiRadio: async ({ on, country }) => { fresh(); const r = await SYS.wifiRadio({ on: !!on, country }); if (r.ok) V.toast(r.msg); return r; },
    // Settings › Network › Phone hotspot: the Pi's own Wi-Fi network (the password goes to the helper on stdin only)
    hotspot: () => SYS.hotspotInfo(),
    hotspotSet: async (x) => { fresh(); const r = await SYS.hotspotSet(x || {}); if (r.ok) V.toast(r.msg); return r; },
    hotspotStart: async ({ start }) => { fresh(); const r = await SYS.hotspotStart({ start }); if (r.ok) V.toast(r.msg); return r; },
    hotspotOn: async () => { fresh(); const r = await SYS.hotspotOn(); if (r.ok) { V.toast(r.msg); V.emit('change'); } return r; },
    hotspotOff: async () => { fresh(); const r = await SYS.hotspotOff(); if (r.ok) { V.toast(r.msg); V.emit('change'); } return r; },
    region: async () => ({ ...(await SYS.region()), zones: await SYS.zones() }),
    regionSet: async ({ timezone, country }) => {
      fresh();
      const msgs = [];
      if (timezone) {
        const r = await SYS.setTimezone(timezone);
        if (!r.ok) return r;
        msgs.push(r.msg);
        tv.armMidnight(); tv.apply(); V.emit('change');
      }
      if (country) { const r = await SYS.setCountry(country); if (!r.ok) return r; msgs.push(r.msg); }
      if (!msgs.length) return { ok: false, error: 'Choose the time zone or the country' };
      V.toast(msgs.join(' · '));
      return { ok: true, msg: msgs.join(' · ') };
    },
    net: () => SYS.netInfo(),
    netSet: async (x) => { fresh(); const r = await SYS.netSet(x || {}); if (r.ok) { V.toast(r.msg); V.emit('change'); } return r; },
    netKeep: async ({ host }) => { const r = await SYS.netKeep({ host: String(host || '') }); if (r.ok && r.kept) { V.toast(r.msg); V.emit('change'); } return r; },
    updateCheck: async () => {
      try { const u = await SYS.checkUpdate(); return { ok: true, latest: u.latest, available: u.available, notes: u.notes, msg: u.available ? `Version ${u.latest} is ready to install` : `Version ${V.appVersion} is the newest` }; }
      catch (e) { return { ok: false, error: e.message }; }
    },
    updateInstall: async () => { try { return await SYS.installUpdate(); } catch (e) { return { ok: false, error: e.message }; } },
    updateAuto: ({ on } = {}) => { SYS.autoSet(!!on); return { ok: true, auto: SYS.autoOn(), msg: on ? 'The Pi updates itself: after it starts, then every day' : 'Automatic updates are off' }; },
    remoteKey: ({ key, newKey }) => {
      let k;
      if (newKey) k = randomKey();
      else { k = String(key || '').trim(); if (!/^[A-Za-z0-9]{4,20}$/.test(k)) return { ok: false, error: 'Use 4 to 20 letters or numbers (no spaces or other signs).' }; }
      ctx.setKey(k);
      return { ok: true, key: k, urls: SYS.urls(k), msg: 'New remote key saved — old links and QR codes no longer work' };
    },
    qr: async ({ text }) => ({ ok: true, svg: await require('qrcode').toString(String(text || '').slice(0, 400), { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) }),
    localPaths: () => ({ ok: true, paths: ctx.localPaths(),
      configured: { video: !!cfg.get('videoFolder'), audio: !!cfg.get('audio.musicFolder') } }),
    saveLocalPaths: ({ edits }) => {
      const changed = ctx.saveLocalPaths(edits);
      return changed ? SYS.restartPlayer(() => V.close()) : { ok: true, msg: 'Paths saved.' };
    },
    restartPlayer: () => SYS.restartPlayer(() => V.close()),
    reboot: () => SYS.power('reboot', () => { V.save(); cfg.saveNow(); }),
    shutdown: () => SYS.power('poweroff', () => { V.save(); cfg.saveNow(); }),
  };
  // ---------------- Settings › What this Pi does ----------------
  const feat = () => (ctx.profileInfo ? ctx.profileInfo().features : { audio: true, video: true, display: true, youtube: true });
  // the section can be locked with a PIN (4 to 8 digits): changing the profile then needs it, every time. Only a salted
  // hash is kept (cfg "modeLock"); 5 wrong PINs in a row: no more tries for a minute. Forgotten: `bk-player unlock` on the Pi.
  const PIN_RE = /^\d{4,8}$/;
  const lockOf = () => { const l = cfg.get('modeLock', null); return l && l.salt && l.hash ? l : null; };
  const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
  const pinTries = { n: 0, until: 0 };
  const pinCheck = (pin) => {
    const l = lockOf(); if (!l) return null;
    if (Date.now() < pinTries.until) return `Too many wrong PINs — try again in ${Math.ceil((pinTries.until - Date.now()) / 1000)} s`;
    const ok = PIN_RE.test(String(pin || '')) && crypto.timingSafeEqual(Buffer.from(hashPin(pin, l.salt), 'hex'), Buffer.from(l.hash, 'hex'));
    if (ok) { pinTries.n = 0; return null; }
    if (++pinTries.n >= 5) { pinTries.n = 0; pinTries.until = Date.now() + 60000; }
    return pin ? 'Wrong PIN' : 'This section is locked — type the PIN';
  };
  const profileReply = () => ({ ok: true, ...ctx.profileInfo(), labels: Object.fromEntries(Profiles.PROFILES.map(p => [p, Profiles.LABELS[p]])), profiles: ctx.profileList ? ctx.profileList() : Profiles.all(), locked: !!lockOf(), ...(ctx.times ? ctx.times.info() : {}) });
  H.profile = () => profileReply();
  H.modeLockSet = ({ pin, old } = {}) => {
    fresh();
    if (!PIN_RE.test(String(pin || ''))) return { ok: false, error: 'The PIN is 4 to 8 digits' };
    const was = !!lockOf();
    if (was) { const e = pinCheck(old); if (e) return { ok: false, error: e === 'Wrong PIN' ? 'The old PIN is wrong' : e, needPin: true }; }
    const salt = crypto.randomBytes(16).toString('hex');
    cfg.set({ modeLock: { salt, hash: hashPin(pin, salt), at: Date.now() } }); cfg.saveNow();
    V.toast(was ? 'The PIN of What this Pi does was changed' : 'What this Pi does is locked with a PIN');
    return { ...profileReply(), msg: V.lastToast };
  };
  H.modeLockOff = ({ pin } = {}) => {
    fresh();
    if (!lockOf()) return profileReply();
    const e = pinCheck(pin); if (e) return { ok: false, error: e, needPin: true };
    cfg.set({ modeLock: null }); cfg.saveNow();
    V.toast('What this Pi does is not locked any more');
    return { ...profileReply(), msg: V.lastToast };
  };
  // ---------------- the operator lock (set on the audio page: Settings › Operator lock) ----------------
  // The same lock, PIN and token as the audio page's: while it is on, the Settings and the Scheduler of this API ask for
  // the PIN too (app.js: lockGate). The video page unlocks here; the lock itself is switched on / off on the audio page.
  const opLock = () => (ctx.lock ? ctx.lock() : null);
  const noLock = { ok: true, on: false, open: true };
  H.lockState = (_p, meta = {}) => { const l = opLock(); return l ? l.state(meta.token) : noLock; };
  H.lockUnlock = ({ pin } = {}) => { const l = opLock(); return l ? l.unlock(pin) : noLock; };
  H.lockNow = (_p, meta = {}) => { const l = opLock(); return l ? l.lockNow(meta.token) : noLock; };
  H.lockKeep = (_p, meta = {}) => { const l = opLock(); return l ? l.keep(meta.token) : noLock; };
  H.profileSet = async ({ profile, pin } = {}) => {
    fresh();
    const pe = pinCheck(pin); if (pe) return { ok: false, error: pe, needPin: true, locked: true };
    const r = await ctx.setProfile(String(profile || ''));
    if (!r.ok) return r;
    V.toast(`Profile: ${r.label} — ${r.summary}${r.aside ? ` (the timed change is set aside until ${r.aside})` : ''}`);
    return { ...profileReply(), msg: V.lastToast };
  };
  // Timed changes (profile-times.js): a change of what this Pi does, so the PIN of this section is asked for them too
  const timed = (fn) => async (x = {}) => {
    fresh();
    const pe = pinCheck(x && x.pin); if (pe) return { ok: false, error: pe, needPin: true, locked: true };
    if (!ctx.times) return { ok: false, error: 'Not available' };
    const r = await fn(ctx.times, x || {});
    if (!r.ok) return r;
    V.toast(r.msg); V.emit('change');                                        // (the pages that are open: the list changed)
    return { ...profileReply(), id: r.id, msg: r.msg };
  };
  H.profileTimeSave = timed((t, x) => t.save(x));
  H.profileTimeDelete = timed((t, x) => t.remove(String(x.id || '')));
  H.profileTimeEnable = timed((t, x) => t.enable(String(x.id || ''), !!x.enabled));
  // about a time that is being set up (nothing is saved): what is scheduled for the audio player in it, and the sound cards
  H.profileTimeLook = (x) => (ctx.times ? ctx.times.look(x || {}) : { ok: false, error: 'Not available' });
  H.profileTimeBack = timed((t) => t.back());
  H.profileTimeDefault = timed((t, x) => t.setDefault(x));
  // the display modes a "+ Display" profile uses (the chips under its card): tiles = the ticked ones (at least one)
  H.profileModes = async ({ profile, tiles, pin } = {}) => {
    fresh();
    const pe = pinCheck(pin); if (pe) return { ok: false, error: pe, needPin: true, locked: true };
    if (!ctx.setDisplayModes) return { ok: false, error: 'Not available' };
    const r = await ctx.setDisplayModes(String(profile || ''), tiles);
    if (!r.ok) return r;
    V.toast(`${r.label}: ${r.summary}`);
    return { ...profileReply(), msg: V.lastToast };
  };
  const gated = {};
  for (const [name, fn] of Object.entries(H)) {
    gated[name] = VIDEO_ONLY.includes(name)
      ? (p) => (feat().video ? fn(p) : p && p.prepare === true && PREPARE.includes(name) ? fn({ ...p, how: 'end' }) : { ok: false, error: SWITCHED_OFF('The video player') })
      : name === 'tvSet' ? (x) => (x && x.ytLink !== undefined && !feat().youtube ? { ok: false, error: SWITCHED_OFF('The YouTube link') } : fn(x))
      : fn;
  }
  const run = (cmd, arg) => (VIDEO_COMMANDS.includes(cmd) && !feat().video ? false : runCommand(cmd, arg));
  gated.cmd = ({ name, arg }) => (run(String(name), arg === undefined ? undefined : +arg) ? { ok: true } : { ok: false, error: feat().video || !VIDEO_COMMANDS.includes(String(name)) ? 'unknown command' : SWITCHED_OFF('The video player') });
  return { handlers: gated, runCommand: run };
}

function randomKey() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const b = require('crypto').randomBytes(8);
  return [...b].map(x => abc[x % abc.length]).join('');
}

module.exports = { makeHandlers };

