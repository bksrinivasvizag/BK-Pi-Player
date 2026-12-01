# API

Every request needs the remote key: `?k=KEY` or the header `X-Key: KEY`. A wrong key answers 403.

## Pages

| Address | What |
|---|---|
| `/` | the full page |
| `/phone/` | the phone remote (asks for the key if it has none) |
| `GET /api/status` | the live state (below) |
| `GET /api/events` | the same, live (Server-Sent Events): `state`, `toast` `{msg,error}`, `yt` (a YouTube download job) |
| `GET /api/library` | every library folder with its files `[path, name, ext, folderKey, kind]` — kind 1 video, 2 picture |
| `GET /api/thumb?path=…` | a small JPEG of a video or picture in the library (404 until ffmpeg made it) |
| `GET /api/queue.m3u8` | the queue as a playlist file |
| `POST /api/upload?dir=…&name=…` | a video or picture file (raw body) into a library folder |
| `POST /api/tvupload?kind=…` | a TV screen picture / video / slideshow picture / music (Settings › TV screen) |
| `GET /api/tvimg?…` | the TV screen's pictures for the page |

### State

```json
{ "q":  { "active": true, "playing": true, "paused": false, "black": false, "index": 2, "curId": "…", "kind": "video",
          "pos": 84.2, "dur": 310, "speed": 1, "loop": "off|all|one", "shuffle": false, "stopAfter": false,
          "removePlayed": false, "clearAtEnd": false, "picSecs": 10, "qv": 17, "count": 5 },
  "tv": { "on": true, "mode": "queue|pictures|videos|youtube|slideshow", "what": "…", "name": "…", "shown": true,
          "error": "", "mute": false, "…": "…" },
  "sv": 0, "lv": 3, "clockWait": false, "netPending": null }
```

`q.active` is false while one of the four TV screen modes owns the screen. `q.qv` changes when the queue changes (read it
again with `queue`).

## Simple commands: `GET /api/<command>`

`playpause` `play` `pause` `next` `prev` `stop` `black` `volup` `voldown` `mute` `shuffle` `loop` `stopafter`
`volume?v=0…100` `seek?s=<seconds>` `jump?s=<±seconds>` — TV screen: `tvauto` `tvdefault` `tvblank` `tvtoggle` `tvstart`
`tvmute` `tvnext` — `queue` (the TV shows the queue again).

## Requests: `POST /api/q/<name>` with a JSON body (or `GET …?p=<json>`) → `{ ok, … }` or `{ ok: false, error }`

**Playing:** `cmd {name, arg}` · `play {id}` · `pause {on}` · `seek {s}` · `speed {x: 0.5|0.75|1|1.25|1.5|2}` ·
`option {k: loop|shuffle|stopAfter|removePlayed|clearAtEnd|picSecs, v}` · `volume {v, mute}` · `useQueue`

**Queue:** `queue` · `add {paths, how: end|next|now}` · `addFolder {root, key, how}` · `remove {ids}` ·
`move {ids, to}` · `clear` · `setStart {id, s}` · `queueExport`

**YouTube:** `ytResolve {text}` → `{items:[{id,title,duration,channel,live}]}` · `ytAdd {rows:[{id,title,duration,mode:stream|download,quality?}], where: end|next}` ·
`youtube {text, how}` (add links without the list) · `ytJobs` · `ytClearDone` · `ytTool` · `ytUpdate` · `ytFolder {path}` ·
`ytQuality {quality: 2160|1440|1080|720|480|360|best}`

**Library:** `folders` · `browse {root, key}` · `search {q}` · `folderAdd {path}` · `folderRemove {root}` ·
`folderEnable {root, enabled}` · `rescan {root?}` · `fsList {path, files?}` · `mkdir {path, name}`

**Pendrives and NAS:** `storage` · `driveEject {path}` · `nasDiscover` · `nasShares` · `nasAdd` · `nasRemove {id}` · `nasRetry {id}`

**TV screen:** `tv` (all its settings and lists) · `tvSet {…}` (`enabled`, `mode`, `port`, `fit`, `rotate`, `sound`,
`volume`, `mute`, `ytLink`, `ytQuality`, slideshow and start screen settings) · `tvShow {what, name}` · `tvDefault {name}` ·
`tvDelete {name}` · `tvVideoDefault {name}` · `tvVideoDelete {name}` · `tvSlideDelete {name}` · `tvMusicDelete {name}` ·
`tvStart` · `tvStats`

**This Pi:** `system` · `clock` · `timeSync` · `timeSet {now}` · `wifi` · `wifiScan` · `wifiConnect` · `wifiForget` ·
`wifiUp` · `wifiRadio` · `region` · `regionSet` · `net` · `netSet` · `netKeep` · `updateCheck` · `updateInstall` ·
`remoteKey {key | newKey}` · `qr {text}` · `restartPlayer` · `reboot` · `shutdown`
