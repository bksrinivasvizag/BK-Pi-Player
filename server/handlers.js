// Answers to POST /api/q/<name> — everything the page, the phone remote and the Settings window ask. See API.md.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const media = require('./media');
const { coll, folderName, isInside, parseYouTube, ytWatch } = require('./util');

function makeHandlers(ctx) {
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
      if (typeof p !== 'string') continue;
      if (/^https?:\/\//i.test(p)) { out.push({ path: p, kind: 'url' }); continue; }
      const t = L.track(p);
      if (t) { out.push({ path: t.path, kind: t.pic ? 'picture' : 'video', name: t.name }); continue; }
      if (allowed(p) && media.isMedia(p) && fs.existsSync(p)) out.push({ path: p, kind: media.isImage(p) ? 'picture' : 'video' });
    }
    return out;
  }
  const rTrack = (t) => ({ path: t.path, name: t.name, ext: t.ext, rel: t.rel || '', kind: t.video ? 'video' : 'picture', dur: t.video ? ctx.durations.get(t.path) || 0 : 0 });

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
    remove: async ({ ids }) => { fresh(); const r = await V.remove(Array.isArray(ids) ? ids.map(String) : []); if (r.ok) V.toast(r.removed === 1 ? 'Removed from the queue' : `Removed ${r.removed} items`); return r; },
    move: ({ ids, to }) => V.move(Array.isArray(ids) ? ids.map(String) : [], Math.max(0, +to || 0)),
    clear: async () => { fresh(); await V.clear(); return said('Queue cleared'); },
    setStart: ({ id, s }) => V.setStart(String(id), +s),
    queueExport: () => ({ ok: true, text: '#EXTM3U\n' + V.S.queue.map(e => `#EXTINF:-1,${e.name}\n${e.path}`).join('\n') + '\n' }),

    // ---------------- library ----------------
    folders: () => ({ ok: true, items: L.list() }),
    browse: ({ root, key = '' }) => { const b = L.browse(root, key); if (!b) return { ok: false, error: 'Folder not found' }; return { ok: true, ...b, songs: b.songs.map(rTrack) }; },
    search: ({ q, limit }) => { const r = L.search(q, Math.min(+limit || 200, 500)); return { ok: true, total: r.total, items: r.items.map(rTrack) }; },
    folderAdd: async ({ path: p }) => {
      if (!allowed(p)) return { ok: false, error: 'Choose a folder on the Pi, a pendrive or a NAS' };
      const r = await L.add(p);
      if (r.already) return { ok: true, msg: `“${folderName(p)}” is already in the library` };
      if (!r.ok) return r;
      ctx.saveLibrary(); V.toast(`Added “${folderName(p)}” to the library`);
      return { ok: true, msg: V.lastToast };
    },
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
      const entries = list.map(r => (r.mode === 'download'
        ? { kind: 'video', path: `yt:${r.id}`, name: r.title || 'YouTube video', yt: r.id, d: +r.duration || 0, wait: true }
        : { kind: 'url', path: ytWatch(r.id), name: r.title || 'YouTube video', yt: r.id, d: +r.duration || 0 }));
      const r = await V.add(entries, where === 'next' ? 'next' : 'end');
      for (const row of list) if (row.mode === 'download') Y.save(row.id, String(row.quality || defaultQ), row.title || '').catch(() => {});
      if (list.some(x => x.mode !== 'download') && tv.ytTool && !tv.ytTool.ready()) tv.ytTool.ensure().catch(() => {});
      const dl = list.filter(x => x.mode === 'download').length;
      V.toast(`Added ${list.length === 1 ? '1 video' : list.length + ' videos'} to the queue${dl ? ` — ${dl} downloading` : ''}`);
      return { ...r, msg: V.lastToast };
    },
    ytJobs: () => ({ ok: true, items: Y.jobs.map(j => ({ ...j })), tool: Y.tool }),
    ytClearDone: () => { Y.clearDone(); return { ok: true }; },
    ytTool: async () => ({ ok: true, installed: fs.existsSync(Y.toolPath()), version: await Y.version().catch(() => ''), checked: cfg.get('ytChecked') || 0,
      folder: Y.saveFolder(), quality: String(cfg.get('ytDlQuality') || '1080') }),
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

    // ---------------- this Pi ----------------
    system: async () => ({ ok: true, ...(await SYS.info()) }),
    clock: () => SYS.clock(),
    timeSync: async () => { fresh(); const r = await SYS.syncTime(); if (r.ok) { V.toast(r.msg); tv.clockChanged(); } return r; },
    timeSet: async ({ now }) => { fresh(); const r = await SYS.setTime(now); if (r.ok) { V.toast(r.msg); tv.clockChanged(); V.emit('change'); } return r; },

    // ---------------- Settings › TV screen (the four tabs: pictures, videos, YouTube link, slideshow; start screen) ----------------
    tv: () => ({ ...tv.info(), cards: ctx.sound.list.length }),
    tvStats: () => tv.stats(),
    tvSlideDelete: async ({ name }) => { fresh(); const r = await tv.removeSlide(name); if (r.ok) V.toast(r.msg); return r; },
    tvMusicDelete: async ({ name }) => { fresh(); const r = await tv.removeMusic(name); if (r.ok) V.toast(r.msg); return r; },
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
    remoteKey: ({ key, newKey }) => {
      let k;
      if (newKey) k = randomKey();
      else { k = String(key || '').trim(); if (!/^[A-Za-z0-9]{4,20}$/.test(k)) return { ok: false, error: 'Use 4 to 20 letters or numbers (no spaces or other signs).' }; }
      ctx.setKey(k);
      return { ok: true, key: k, urls: SYS.urls(k), msg: 'New remote key saved — old links and QR codes no longer work' };
    },
    qr: async ({ text }) => ({ ok: true, svg: await require('qrcode').toString(String(text || '').slice(0, 400), { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }) }),
    restartPlayer: () => SYS.restartPlayer(() => V.close()),
    reboot: () => SYS.power('reboot', () => { V.save(); cfg.saveNow(); }),
    shutdown: () => SYS.power('poweroff', () => { V.save(); cfg.saveNow(); }),
  };
  return { handlers: H, runCommand };
}

function randomKey() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const b = require('crypto').randomBytes(8);
  return [...b].map(x => abc[x % abc.length]).join('');
}

module.exports = { makeHandlers };

