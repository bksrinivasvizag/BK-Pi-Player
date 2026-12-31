# API

Every request needs the remote key: `?k=KEY` or the header `X-Key: KEY`. A wrong key answers 403; after 40 wrong keys from one
device within a minute that device's requests answer 429 `{ ok:false, error }` for a minute (both APIs).

**BK (Pi) Player has two APIs on one port and one key:**
- `/api/...` — this file: the video player, the TV screen, the Pi's settings and the profiles.
- `/audio/api/...` — the audio player's API (its page is `/audio/`, its phone remote `/audio/phone/`). Same
  requests, state and commands as the BK Audio Player's own API.md with `/audio` in front: `GET /audio/api/status`,
  `GET /audio/api/events` (SSE), `POST /audio/api/q/<name>`, `GET /audio/api/<command>` (`playpause` … `tvstart`,
  `btback`), `/audio/api/upload`, `/audio/api/library`, `/audio/api/queue.m3u8`, `/audio/api/playlist.m3u8`,
  `/audio/api/backup.json`, `/audio/api/tvupload`, `/audio/api/tvimg`, `/audio/api/playreport.csv`, `/audio/api/recording`
  (1.3.0, below). Its pages need no key; it checks the key the
  same way. While the profile has the audio player off, `/audio/api/…` answers
  `{ ok:false, error:'The audio player is switched off in Settings › What this Pi does' }` and `/audio/` shows a short
  "switched off" page (HTTP 503). Its requests that touch the shared TV, Wi-Fi / network, clock, pendrives, NAS or remote key
  act on the same things as the ones below.

**The separate BK Audio Player's addresses (1.3.0):** while the video player is off (profile `audio` or `audio+display`) and
the audio player runs, a request to `/api/…` from **outside this app's pages** — the "BK: Audio Player" Companion module, a
Stream Deck / HTTP button, curl — is answered by the audio player, exactly as `/audio/api/…`: `status`, `events`,
`q/<name>`, the simple commands, uploads, pictures. So a Pi moved from the separate BK Audio Player keeps its Companion buttons
and links unchanged. Two exceptions: a `POST /api/q/<name>` the audio player does not have (`profile`, `profileSet`, …) is
answered here, and requests from this app's own pages (the browser sends `Sec-Fetch-Site: same-origin`, an older one a
`Referer` from the same address) always get this file's `/api/`. With the video player on, `/api/…` is always this file's.

## Profiles (Settings › What this Pi does)

`POST /api/q/profile` → `{ ok, profile, label, tiles:[{id,label}], features:{audio,video,display,youtube}, tvModes:[…], direct, summary,
labels:{id:label}, profiles:[{id,label,summary,tiles,features,tvModes,direct}] }`

`POST /api/q/profileSet {profile}` (`audio` | `video` | `audio+display` | `video+display` | `audio+video` — five; anything else, also the removed `all`, answers `{ ok:false, error }`; the default is `video+display`) → the same as `profile` plus `msg`, or
`{ ok:false, error }` for an unknown profile. It is saved and applied live (parts start or stop; the TV mode / screen is
adjusted). Tile ids: `audio`, `video` (TV mode `queue`), `pictures`, `videos`, `youtube`, `slideshow`. `direct` is the tile to open
straight away (`audio` → "audio", `video` → "video"), else `null`. `audio+video` (Audio Player + Video player): tiles `audio`,
`video`; features `{ audio:true, video:true, display:false, youtube:true }`; `tvModes` `['queue']`; `direct` `null` — both
players run, and `/api/…` is this file's (the audio player's requests are at `/audio/api/…`).

**The display modes of a "+ Display" profile (the chips under its card):** `profileModes {profile, tiles, pin?}` — `profile`
`audio+display` (tiles from `pictures`, `videos`, `slideshow`) or `video+display` (`pictures`, `videos`, `youtube`, `slideshow`);
`tiles` = the ticked ones, at least one. Only those are used: tiles, `tvModes`, the TV modes `tvSet` accepts (a TV in a mode that
is switched off changes to the first one still on). Each profile in `profiles` (and the profile in use) has
`choices:[{id,label,on}]` (empty for `audio` and `video`). None saved: all of them. Unticking `youtube` takes the TV's YouTube-link
mode away; the video player keeps its YouTube window (`features.youtube`). Kept in the setting `displayModes`.

**Timed changes** (`server/profile-times.js`): from a time until a time the Pi is another profile. `profile` is what runs **now**; every
answer about the profile also has `usual` (chosen by hand), `def` (the default after a time, or `null`), `timeNow` (`{ id, label, show, from,
until, aside }` or `null`), `times` (each with `span`, `when`, `next`, `on`, `over`, `missed`: the scheduled songs / videos that will not play in
it, `plays`: the scheduled songs that will although the profile has no audio player, `asked`: whether `songs` was chosen, `soundLabel`), `shows` (what the TV can show, for each profile) and `clockWait` (the Pi's clock is not right yet: the times wait).
- `profileTimeSave {id?, from, until, profile, show, link?, title?, repeat, date?, days?, songs?, sound?, enabled?}` — `from` / `until` = "HH:MM" (an `until`
  at or before `from` is the next day); `show` = `""` (as it was) | `play` (the video queue plays) | `queue` | `youtube` (with `link`) |
  `pictures` | `videos` | `slideshow`, as the profile can have them — ticked in `displayModes` or not (one that is not counts as
  ticked while the time is on, and `displayModes` stays as it is); `repeat` = `daily` | `days` (`days`: 0 Sunday … 6) | `date` (`date`:
  "YYYY-MM-DD") | `today`. An overlap with another time is refused.
  `songs`, for a profile without the audio player: `off` (also when left out: the audio player is off, its schedules do not play) |
  `scheduled` (only its schedules play; the music pauses and goes on after the time) | `all` (it goes on as always). With `ask: true` a
  time with scheduled songs and without `songs` is refused (`ask: true` in the answer). `sound`: the TV's sound card in that time —
  `""` (as in `tvSet`) | `tv` | `off` | `default` | a card's id from `tv`'s `soundCards`. The setting itself is not changed; `tv` answers
  `soundTimed` while such a time is on. While `songs` is `scheduled` or `all` and the time is on, `features.audio` is `true` too.
- `profileTimeLook {from, until, profile, show, repeat, date?, days?, sound?}` — nothing is saved: `songs` (what is scheduled for the audio
  player in such a time, each with its `card` and `same`: the TV's sound uses that card too), `off` (the profile has no audio player, as
  usual there is one), `tv` (the TV's sound card then), `sound` (`usual`, `list`, `muted`), `live` (the saved live channels, `{link, title}`; also in `profile`).
- `profileTimeEnable {id, enabled}` · `profileTimeDelete {id}` · `profileTimeBack` (a time set aside by hand is on again).
- `profileTimeDefault {profile, show, link?}` — what the Pi goes back to after every time (`profile: ""`: what was chosen by hand).
  A `show` that is not ticked is added to `displayModes`.
- The video queue for a time, while the video player is still off: `queue`, `search`, `add`, `youtube` and `remove` with `prepare: true`,
  and `POST /api/upload?prepare=1&dir=…&name=…`. Only the list changes: what is added goes to the end, nothing plays.
- `profileSet` while a time is on sets that time aside until its end (`aside`: that time) — unless it names the time's own profile.
All of them answer as `profile` does, plus `msg`; they are saved and applied at once, and need `pin` while this section is locked.

**The PIN lock of this section:** `modeLockSet {pin, old?}` (4 to 8 digits; `old` when it is already locked) · `modeLockOff {pin}`.
While locked, `profileSet` needs `pin` too, else `{ ok:false, error, needPin:true }`; 5 wrong PINs in a row: no tries for a minute.
`profile` answers `locked`. Only a salted hash is kept. A forgotten PIN: `bk-player unlock` on the Pi (it also removes the audio player's operator lock).

What a profile switches off is refused: the video player's requests (queue, library, YouTube lists, play …) answer
`{ ok:false, error:'The video player is switched off in Settings › What this Pi does' }`; `tvSet` with a `mode` the profile
does not have (or `enabled:true` under `audio`) and a YouTube link without the YouTube feature answer the same kind of
error; the audio player's requests answer as described above.

## Pages

| Address | What |
|---|---|
| `/` | the full page |
| `/phone/` | the phone remote (asks for the key if it has none) |
| `GET /api/status` | the live state (below) |
| `GET /api/events` | the same, live (Server-Sent Events): `state`, `toast` `{msg,error}`, `yt` (a YouTube download job); the audio player's also `dur` `{p, s}` (a length for the Songs list, below) |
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
          "removePlayed": false, "clearAtEnd": false, "picSecs": 10, "qv": 17, "count": 5,
          "lines": 720, "ytq": 1080 },
  "clock12": false,
  "tv": { "on": true, "mode": "queue|pictures|videos|youtube|slideshow", "what": "…", "name": "…", "shown": true,
          "error": "", "mute": false, "…": "…" },
  "sv": 0, "lv": 3, "clockWait": false, "timesV": "", "netPending": null,
  "profile": "all", "features": { "audio": true, "video": true, "display": true, "youtube": true },
  "tiles": [{ "id": "audio", "label": "Audio player" }, …], "tvModes": ["queue", "pictures", …], "direct": null, "audioOn": true }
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
`youtube {text, how}` (add links without the list) · `ytJobs` · `ytClearDone` · `ytTool` (`stream`: the quality on the TV) · `ytUpdate` · `ytFolder {path}` ·
`ytQuality {quality: 2160|1440|1080|720|480|360|best}`

**Settings › YouTube (one section for both players):** live channels, shared with the audio player — `ytChannels` ·
`ytChannelSave {url, name?, old?}` (old: the channel being renamed, it keeps its place) · `ytChannelMove {url, to: up|down}` · `ytChannelDelete {url}`;
the audio player's part, also while the Pi is a video player — `ytAudio` → `{running, folder, quality}` · `ytAudioFolder {path}` ·
`ytAudioQuality {quality: 128|192|256|320|original}`. (`ytTool`, `ytUpdate`, `ytFolder`, `ytQuality` are answered on an audio player too.)

**Library:** `folders` · `browse {root, key, deep?}` (deep: the files of the sub-folders too) · `search {q}` · `folderAdd {path}` · `folderRemove {root}` ·
`folderEnable {root, enabled}` · `rescan {root?}` · `fsList {path, files?}` · `mkdir {path, name}`

**Library lists (like the audio player):** `coll {name: favs|recent|most|yt}` → `{items:[{path, kind, name, ext, dur, at?, n?}]}`
(yt: the YouTube download folder, newest first) · `collCounts` → `{favs, recent, most, yt, live}` ·
`fav {path?, name?, kind?, on?}` (no path: the item playing; no on: switch) · `collForget {name, paths?}` (no paths: empty the list).
The state's `q.fav` says whether the playing item is a favourite; `q.hv` changes when a list changes.

**Pendrives and NAS:** `storage` · `driveEject {path}` · `nasDiscover` · `nasShares` · `nasAdd` · `nasRemove {id}` · `nasRetry {id}`

**TV screen:** `tv` (all its settings and lists) · `tvSet {…}` (`enabled`, `mode`, `port`, `fit`, `rotate`, `sound`,
`volume`, `mute`, `ytLink`, `ytQuality` (1080|720|480: the YouTube link and the queue's YouTube videos — one setting, also in
Settings › YouTube; a YouTube video the queue plays opens again in it), slideshow and start screen settings) · `tvShow {what, name}` (`what`: `auto`, `default`,
`blank`, `next`, `image`, `video`, `link`, and `slide` — one of the slideshow's pictures, a hidden one too, until midnight) ·
`tvDefault {name}` · `tvDelete {name}` · `tvVideoDefault {name}` · `tvVideoDelete {name}` · `tvSlideDelete {name}` (refused while
a TV Scheduler time shows that picture) · `tvSlideHide {name, hidden}` (`hidden` defaults to true; a hidden picture stays in the
folder but is left out of the slideshow) · `tvMusicDelete {name}` ·
`tvStart` · `tvStats`

**This Pi:** `system` · `clock` · `timeSync` · `timeSet {now}` · `wifi` · `wifiScan` · `wifiConnect` · `wifiForget` ·
`wifiUp` · `wifiRadio` · `region` · `regionSet` · `net` · `netSet` · `netKeep` · `updateCheck` · `updateInstall` · `updateAuto {on}` ·
`remoteKey {key | newKey}` · `qr {text}` · `restartPlayer` · `reboot` · `shutdown`

**Automatic updates (Settings › This Pi › Update automatically; on unless switched off; also on the audio player's page):** `updateAuto {on}` → `{ ok, auto, msg }`.
`system` answers `urls` (the Pi's own links, as `remote` has them) and `update: { checked, latest, available, notes, auto, autoLast: { at, ok, from, to, error } | null, autoError }`. A few minutes after the
player starts and then every day the Pi looks for the newest release and installs a newer one the way `updateInstall` does (checksum
checked, the old version kept). A look that fails (no internet) is tried again after 5, 15 and 60 minutes, then the next day
(`autoError`). The release itself is fetched by the Pi's root helper from the downloads address (the player only names the version), checked
against the release's `SHA256SUMS` before it is unpacked, and only a newer version than the one installed goes in. Another downloads
repository can be named only in `/etc/default/bk-video-player` (`BKP_UPDATE_REPO=owner/name`). The first look after the Pi was switched on installs at once; later ones — and the first look of a player that was only
restarted — wait while a video or a song is playing, a recording runs or a YouTube download is going, and try again every 30 minutes. A version it installed that is still not the one running is not installed again by itself.

**Phone hotspot (the Pi's own Wi-Fi network, Settings › Network; the audio player's page answers the same as `/audio/api/q/hotspot…`):**
`hotspot` → `{available, radio, country, cable, configured, ssid, password, start, on, address, clients, device, adapter, adapters, normal, separate, adapterMissing}` ·
`hotspotSet {ssid, password, start, adapter?}` (`start`: `off` — only when turned on · `on` — at every start · `fallback` — at start when no saved
Wi-Fi network is in reach; the password goes to the helper on stdin, never on a command line; `adapter`: see below) · `hotspotStart {start}` ·
`hotspotOn` · `hotspotOff`. One Wi-Fi radio: while the hotspot is on, the Pi's normal Wi-Fi is off (a cable keeps working); the Pi is
`10.42.0.1` on it. The hotspot is not listed with the saved Wi-Fi networks (`wifi`) and has no fixed-address panel (`net`).

**A second Wi-Fi adapter (a USB one) for the hotspot:** with two adapters the hotspot can have one of its own and the Pi's normal Wi-Fi stays
on while it runs. `adapters` (only with two adapters, or while the chosen one is unplugged) = `[{dev, mac, driver, usb, ap, state, ssid}]`
(`ap`: the adapter can make a hotspot — true when the Pi does not say; `ssid`: the network it is on). `hotspotSet adapter` = the adapter's hardware
address (`AA:BB:CC:DD:EE:FF`, from `adapters[].mac`) — not its name, which can change; not given: it stays as it was; `""`: no choice, the hotspot
shares the first adapter as before. A hardware address that is not plugged in, or an adapter that cannot make a hotspot, is refused.
`hotspot` answers `adapter` (the saved choice or `""`), `device` (the adapter the hotspot is on), `normal` (the adapter of the normal Wi-Fi,
which `wifi` is about), `separate` (the hotspot has an adapter of its own: the normal Wi-Fi stays on) and `adapterMissing` (the chosen adapter is
not plugged in: the hotspot cannot start until it is, or another is chosen). A Pi with one adapter answers `adapters: []` and works as before.

**Settings, the order of its sections (dragged by its handles on every screen of the video player's page and on the audio player's page — one list for both, the same on every device):** `settingsOrder` →
`{order: [section names]}` · `settingsOrderSet {order}` (a list of names, at most 40; `[]` is each page's own order again). Both pages answer them (the audio player's as `/audio/api/q/settingsOrder…`); the list is one shared config key. A page keeps the names it does not have in the list, so the other page's arrangement is not lost.

## Audio player: song timing, folders in the queue, the Timeline

The rules are the BK Audio Player's, run in the Pi's server (`server/audio/timing.js`, `timeline.js`), so every page, phone and API client sees the same numbers.
Requests are `POST /audio/api/q/<name>` with a JSON body, like the rest of the audio player's API; `ids` are the queue entries' `id` (from `queue`).
Times of day are `HH:MM` (24 hours, two digits each); the pages show them in 12 or 24 hours (`clock12`).

**Song timing (the entries' own settings — the dialogs "Play only part…", "Wait after this song…" and "Play at a set time…"):**
`timing {ids, cut?, wait?, stop?}` → `{ ok, msg }` — `cut`: seconds the song plays at most (≥ 5; `-1`: always the whole song, also against the
Long songs rule; `0`: clear); `wait`: seconds of silence after it (1 … 36000; `0`: clear); `stop`: `true` = the music stops after it. What is left out stays as it is.
A wait and a stop exclude each other (the one given last wins; both in one request: the stop). A song that plays only a part fades out at the end of it — over the fade-out choice (`fadeNow`; at most ¼ of the part, at least 0.5 s) — then the
next song plays (Loop one: the part plays again). Seeking past the end of the part
plays the song on, that time. `setAt {ids, time}` → `{ ok, msg }` — the entries play at `time` (`HH:MM`, today or tomorrow; `''` cancels): the song playing fades
out, they play right after it, and the queue goes on after them. They keep their place in the queue (see below). A time that passes while the
Pi is off is dropped — with `resumeOnBoot` on they play when the Pi starts. `playAt {ids, time}` is the same request (`playAt {id}` still plays that entry now — which cancels its set time).
`waitNow` → `{ ok }` — "Play now" while the wait after a song runs (the same as Play during it; `{ ok:false }` when nothing waits).

**Silence before an entry with a set time (since 1.6.0):** the entries below it play after it. The queue plays up to it, then nothing plays until its time (a schedule does, and then it is
silent again) — or music that fills the silence, see below. `atFill {id}` → `{ ok, msg }`: the entries below it play until its time, then it cuts in (the queue passes it over, and it
stands where its time falls); `atFill {id, on: false}`: it keeps its place again. Set times saved by a version before 1.6.0 are passed over. Entries moved below it by hand (`queueMove`,
`moveAt`, `queueMany {act:'top'|'bottom'}`; or `add` / `queueFolder` / `folderAdd` with `at` and `onRow: true` — dropped on a row) end that too. Shuffle: not used.
Queue items have `hold: true` (entries below it wait for it) or `pass: true`, and `holdSecs`, `holdFrom`, `holdTo` (the silence before it; `holdIdle: true`: nothing plays now, it lasts until
its time once Play is pressed). `waitNow` and Play in the silence play the entry at once and cancel its set time; so does Next while no music fills it.

**Music in the silences (since 1.6.0):** songs of a folder fill the silence before a set time, or the wait after a song. They are never in the queue.
`gapFill {id, kind: 'wall'|'wait', with}` → `{ ok, msg }` — `wall`: the silence before the entry's set time, `wait`: the wait after it; `with`: `''` silent, `'*'` the default folder, or a
folder. `gapFill {all: true, with}`: every silence there is in the queue. (`{ ok:false, noFolder:true }`: there is no default folder yet.) `fillFolder {gaps?, soft?}` (PIN) — `gaps`: every silence before
a set time by itself (until it is chosen: as `on`), `soft`: 1 … 30 seconds to start and to end. A silence under 15 seconds stays silent.
`status.gapMus: { name, path, folder, held, until, who, wait, busy? } | null` — the song that plays in the silence; `title`, `folder`, `path`, `position`, `duration` and `playing` are
its values then, `currentId` / `index` stay the waiting entry's. Next, Prev, `toggle`, `seek` and `jump` act on it; `waitNow` starts the waiting entry. Queue items have `gapFill` / `waitFill`
(what was chosen) and `holdMus` / `waitMus` (the folder that will play); Timeline rows of kind `wait` have `mus`.

**Folders in the queue:** `queueFolder {path, at?, as: 'folder'|'songs'}` (also as `folderAdd {path, as}`; `folderAdd {path}` alone still adds the folder to the
library) — `as:'folder'` puts the folder in the queue as ONE entry (`kind:'folder'`, its line is `bkfolder:{"p":path,"o":{…}}`, the same on every player); when
its turn comes its songs are picked (the Folders in the queue rules: `folderOptions`, `folderInfo`, `folderNewRound`, `folderDefaults`), go in under it
(`ffg`, `ffEntry` on each of them) and play; afterwards they leave the queue and it goes on (`then` in its options: `next`, `again`, `stop`). `as:'songs'`: all
the songs of a library folder at once. A folder entry takes `timing` (a wait or a stop after its songs) and `setAt`; it never gets a `cut`.
`playFor {ids, forSecs?, until?, clear?}` → `{ ok, msg }` — a folder plays for `forSecs` seconds (≥ 5) or until `until` (`HH:MM`; a time more than 12 hours ahead
counts as passed: its usual songs play), picking more songs while time is left; at the time the song fades out and the queue goes on. `clear:true`: its usual
songs again. A schedule cutting in does not use up the folder's time. Play (or Next) before a folder starts the folder; a wait or a stop before it makes it the
current entry, waiting for Play. Previous never lands on a folder entry. Removing the entry while its songs play lets them finish.

**Settings:** `longCut {on, over, play}` → `{ ok, longCut:{on, over, play}, msg }` (Settings › Playback › Long songs: songs longer than `over` minutes — 1 … 600 —
play only `play` minutes — 1 … 600; the defaults are 10 and 3) · `clock12 {on}` → `{ ok, clock12 }` (the 12 / 24 hour clock of every time on the pages) ·
`fadeNow {secs}` → `{ ok, fadeNow }` — the top bar's fade-out box: the length of every automatic fade (a part's end, a folder's time, a set time, the sleep timer, a
schedule cutting in) and of the fade button; one of `fadeLens` `[1, 2, 3, 5, 8, 10, 15, 20, 30]`; it is the fade length of Settings › Playback until changed
(`fadeLen`) and is kept. `settings` answers `longCut`, `clock12`, `fadeNow` and `fadeLens` (`options` has the same list as `{value, label}` choices). Each of them is also in `status` (below).

**The Timeline:** `timeline {hours?}` (1 … 24, default 6) → `{ ok, now, until, playing, ended, rows, notes, clock12 }`. `playing`: `null`, or
`{ name, id, paused, live, est, left, endsAt }` (`left` seconds of the part / song, `endsAt` epoch ms, `0` for a live stream). `rows` (by time):
`{ kind, at, end, len, est, name, sub, id, current, cont, live, late, skipped, part, text, cutAt }` — `at` / `end`: epoch ms; `len`: seconds; `est`: the length is a
guess (4 minutes for a song whose length is not known yet); `id`: the queue entry the row is for (`0`: none); `cont`: the rest of a song a schedule or a set time cut;
`part`: it plays only a part; `text` / `cutAt`: "fades out at 14:05 — “Bell” cuts in" and when. `kind`: `song` · `schedSong` (a scheduled song playing now) · `folder` (a folder's
turn, or "more of its songs" up to its time) · `wait` (silence: the running one, a wait after a song — `id` is that song —, the silence before an entry with a set time — `id` is that entry — or the gap between songs) · `sched` (a schedule at its
time; `late`: it started later than its time) · `at` (an entry with a set time) · `side` (a schedule on another sound card, alongside the music) · `skip` (a schedule
skipped in Coming up) · `stop` ("The music stops after … / the sleep timer / Stop after each song / then silence") · `back` ("Back to …", after a schedule) ·
`end` ("End of the queue"). `notes`: sentences about what the list leaves out (nothing playing, paused, the queue ended, shuffle, Loop one / all, a live stream).
Nothing playing: the times are as if Play is pressed now (a queue that has played to its end starts again from the top).

**The queue and the state:** each `queue` item (`{ items, now, … }`) also has: `cut` (its own part, when set) · `cutEff` (`{secs, why}` — the part that applies: its own,
its folder's, or Settings › Long songs — or `null`) · `waitAfter` · `stopAfter` · `at` (`{hm, ms}` its set time, or `null`) · `start` / `end` (epoch ms, when it is planned to
play; `null` when it is not in the Timeline) · `waitFrom` / `waitTo` (its wait after it) · `hold` (`true`: silence before its set time) with `holdFrom` / `holdTo` (epoch ms) and `holdSecs` (the silence alone, without a schedule that plays in it) · `cutBy` (`{name, at}` — a schedule that fades it out) · `ffg` (the turn of the
folder it came from, `0` for a song of its own) · `ffEntry` (that folder's entry id) · for a folder entry: `kind:'folder'`, `folder`, `fo` (its own options or `null`), `foEff` (the
options that apply), `finfo` (`{played, total, round, long}`, `{error}` or `null`), `pf` (`{for, until, on, left}` or `null`). `status` (and the SSE state) also has `now` (the server's
epoch ms, for the pages' clocks), `clock12`, `longCut`, `fadeNow`, `fadeLens`, `queueEnded` and `wait` — `null`, or `{ until, secs, from, forId, next, nextId }` while the silence after a
song (or folder) runs. Changing any of these raises the `qv` / `cv` counters like the other queue and settings changes.

**A schedule's own volume:** a schedule's `volume` (0 … 100, default 80) is the volume of its songs on the player's own sound card too, not only on another card. While a scheduled
song plays there, `status.volume` is that volume, with `volSched: true` and `volOwn` (the player's own volume, which is back after the scheduled songs); otherwise the two keys are
absent. `volume?v=` / `set {what:'volume'}` / `volUp` / `volDown` during scheduled songs change only the rest of that schedule's songs now — not the saved schedule and not the
player's own volume. Mute works as always.

**Saved and in playlists:** the queue's timing is kept across restarts (`queueTiming` in the audio config; an entry's set time too — one that passed while the Pi was off is dropped, with a
message). A playlist keeps each song's own timing: an `.m3u8` file has a `#BKTIMING:cut=<s>,wait=<s>,stop=0|1,pf=<s>[,pu=HHMM]` line right before the song's path (`pu` has no colon);
a playlist inside the app (`.json`) has `timing: { "<index>": { cut, wait, stop, pf, pu } }`. A folder is one entry: `#EXTINF:-1,<name>` and its `bkfolder:` line. A set time is not
kept in a playlist. `playlistAdd {name, paths?, ids?}` — `ids` (queue entries) take their timing along. Moving a file in the library, or saving a YouTube song as a file, keeps its queue
entry's timing. `queueExport` / `queue.m3u8` and `playlistExport` write the `#BKTIMING:` lines (and the folder entries); a playlist file with other players' `bkfolder:` lines opens as it is.

**The Play log** (one text file a month, `YYYY-MM.txt`, in the Pi's log folder; `playLog {kind: 'play'|'sched'}` returns its last lines): one line per song played, with what it was and why it ended — `♪ “name” · 14:05:12–14:08:40 · played 3:28 of 3:30 — played
to the end` · `… — ✂ faded out after 1:30 (its own setting | the folder “…” | Settings › Long songs)` · `… — stopped at 1:02` · `⤼ “name” — not played (another song was
started)` (under 2 s) · `⌛ Wait 0:20 after “name”, then the next` · `⏰ “name” — its set time, 14:30` · `📁 Folder “name” — 4 songs picked (…)` / `… played for 15:00 (its time)` · `■ Stopped after “name” (its setting)` ·
`■ End of the queue`. Times follow `clock12`.

## Audio player 1.3.0: waits until a time, Stop at…, announcements, skip silence, overlap warning, Play log table, operator lock, the Recorder

Ported from the BK Audio Player (desktop). Every new feature is off until it is switched on. Requests are `POST /audio/api/q/<name>` as above.

**Wait after a song — three kinds:** `timing {ids, …, waitUntil?, waitNext?}` — `waitUntil: 'HH:MM'`: silence until that time of day after the song (`''` clears
it; a time more than 12 hours ahead counts as passed: no wait); `waitNext: true`: silence until the next entry with a set time (`setAt`) — that entry then plays, and
the queue goes on (none within 12 hours: no wait). One kind at a time (setting one clears the others; `wait: 0` clears every kind); a wait and a stop exclude each other.
Queue items add `waitUntil` / `waitNext`; `queue` and `status` add `hasAt` (an entry has a set time within 12 hours); `status.wait` adds `kind: 'secs'|'until'|'next'|'hold'` and
`hm` (`hold`: the silence before an entry with a set time — `forId` 0, `nextId` that entry; an entry that is not passed over is kept with `ah` in `queueTiming`, its music as `gf`; not in playlists). "Play now" (`waitNow`) during a `waitNext` wait plays the set-time song at once and cancels its set time. Kept as `wu` / `wn` in `queueTiming` and as
`#BKTIMING:…,wu=0730` / `,wn=1` in `.m3u8` files (the desktop's format); the music in a wait as `wf` — `,wf=1` the default folder, else a line `#BKWAITFILL:<folder>` after it. Several entries set for the same moment all play, one after the other.

**Fade out before a schedule's time:** a schedule's `fadeBefore` (1 … 300 s; 0 / absent: the usual short fade at the time). The scheduler calls it that early; the
song playing fades out so it is silent at the time, and the schedule's songs start at the time itself (nothing playing: they just start at the time; the song ends
during the fade: they still start at the time, then the next song). Upcoming items and the queue's `sched` add `pre`; Timeline rows add `pre` / `fadeAt` ("fades out
from 18:59 — “Murli” starts at 19:00").

**Stop at a time of day (the Stop at… button):** `stopAtList` → `{ ok, list:[{ id, time, kind, fade, daily, when }], next }` · `stopAtSave {item:{ id?, time:'HH:MM',
kind?:'end'|'start', fade?:1…300 (10), daily? }}` → `{ ok, id, msg }` (the same time and daily flag replaces that one) · `stopAtDelete {id}` · `stopAtClear`. `kind:'end'`:
the fade ends at the time; `'start'`: it starts at it. At the time the music fades out and pauses (a wait between songs ends, nothing starts); a once-only time then
leaves the list. Scheduled songs still play at their own times. `status.stopAt`: `null` or `{ id, time, at, fadeAt, kind, fade, daily, more }`; Timeline row `kind:'stopAt'`.
Not locked (the operator's own button). Kept in `audio.stopAt`.

**The announcement button (Settings › Extra features):** `announceSet {on?, level?}` (`level` 10 / 20 / 30 / 40 / 50 %) → `{ ok, announce, msg }` · `announce {on?}`
(no `on`: toggle) → `{ ok, active, msg }` (`{ ok:false }` while the button is turned off) · plain command `GET /audio/api/announce`. The music goes down to `level` %
of its volume in 0.5 s and back in 1.5 s; a scheduled song that starts meanwhile is lowered too. `status.ann`: `{ on, active, level }`; `settings` adds `announce` and
`annLevels`. Play log `📢 Announcement: the music was lowered` / `📢 Announcement over: the music came back`.

**Skip silence at the start and end of songs:** `set {what:'trimSilence', value}` (Settings › Playback; status and `settings` have `trimSilence`). Each file is measured
once with ffmpeg (−50 dB for 0.3 s, in its first and last 40 s) and remembered in `<data>/audio/silence.json`; the next song is measured ahead. Files only — not YouTube,
live streams, videos or folder entries.

**Schedule overlap warning:** `set {what:'schedOverlapWarn', value}` (Settings › Scheduler). While on, `scheduleSave {item, force?}` of an enabled schedule that runs
into another on the same days and the same sound card answers `{ ok:false, confirm:true, overlap:[{ id, name, time, end, about, otherTime, otherEnd, otherAbout, own,
text }], error }` (`about`: a length was guessed — 4 minutes for a song not measured yet; `own`: two of its own times). Send it again with `force:true` to save anyway.

**The Play log as a table for Excel (History › Export to Excel…):** `playLogMonths` → `{ ok, months:['2026-12', …] }` (newest first) ·
`GET /audio/api/playreport.csv?month=YYYY-MM&kind=log|songs&k=KEY` → a CSV file (UTF-8 with BOM): `log` every line of the month, `songs` each song's total (lengths of time are `h:mm:ss`, so Excel reads them as time). A month with
nothing, or a wrong month: 404 `{ ok:false, error }`.

**The operator lock (Settings › Operator lock):** a PIN (4 … 8 digits; only a salted scrypt hash is kept, `audio.operatorLock`) for Settings and the Scheduler.
`lockState` → `{ ok, on, open, until? }` · `lockSet {newPin, pin?}` (on / change) → `{ ok, on, open, token, until, msg }` · `lockSet {off:true, pin?}` · `lockUnlock {pin}`
→ `{ ok, token, until, msg }` (wrong: `{ ok:false, error:'Wrong PIN' }`; the 5th wrong try waits 30 s) · `lockNow` (locks again at once) · `lockKeep` (keeps the token
alive). The page sends the token in the header `x-bk-unlock`; a token lasts 2 minutes after its last use. A locked request without it answers HTTP 403
`{ ok:false, locked:true, error:'Locked — enter the PIN' }`. Locked: the Scheduler, Settings (playback rules, sound cards, the announcement button's settings, folders,
YouTube, NAS, backup, TV screen and its schedules, Bluetooth, Wi-Fi, network, updates, the remote key, the player's name, restart / reboot / shut down) and the
Recorder's settings and recording schedules. Free on purpose: playing, the queue, the library, playlists, volume, Between songs (`set {what:'transition'}`), the Timeline, Stop at…, the
announcement button itself, recording (and the Recorder's volume: `recSettings {gain}` alone), reading the folder defaults, setting the clock.
The file from `GET /audio/api/backup.json` has no PIN in it (no `operatorLock`); restoring a backup without one keeps the Pi's own lock as it is.
Every answer to a request sent with a token has the header `x-bk-unlock-left`: the ms it is still good (0: no more). `status.lock`: `{ on }`. A forgotten PIN: `bk-player unlock` on the Pi (it removes this lock too).

**The same lock on the video player's API (`/api/…`):** while the audio player is part of what this Pi does and the lock is on, the video
player's requests that change Settings or the Scheduler are locked too — the names above that it has, and `ytAudioFolder`, `tvNasSet`,
`saveLocalPaths`, `profileSet`, `profileModes`, `modeLockSet`, `modeLockOff`, `profileTimeSave`, `profileTimeEnable`,
`profileTimeDelete`, `profileTimeBack`, `profileTimeDefault`, and `POST /api/tvupload`. They answer HTTP 403
`{ ok:false, locked:true, error }` without a valid token in `x-bk-unlock` (a wrong remote key is a 403 without `locked`). Playing, the queue
and the library stay free. `/api/q/lockState` · `lockUnlock {pin}` · `lockNow` · `lockKeep` answer as on the audio page and give the same token
(one unlock opens both pages); the lock is switched on and off, and its PIN changed, on the audio page only (`lockSet` is not on this API).
`GET /api/status` has `lock: { on }`, or `null` when the profile has no audio player.

**The first remote key:** both states (`/api/status`, `/audio/api/status`) have `keyFirst: true` while the remote key is still `bkpi`, the
one every new install starts with — the pages show a warning until it is changed (Settings › Phone and tablet).

**The Recorder (Settings › Recording; the red button by the clock):** records a sound input to an MP3, WAV or FLAC file in the recordings folder (default
`<music>/Recordings`). **It records only from another sound card than the one the player plays on**: the player's card is never listed, choosing it or starting on it is
refused, and while a recording runs the player cannot move its sound output onto the recording card. On a Pi with one sound card it needs a second USB sound card with a
microphone or line input.
`recInputs` → `{ ok, inputs:[{id, label}], outLabel, chosen, chosenName, chosenOk, note? }` · `recInfo` → `{ ok, settings, state, inputs, outLabel, note?, chosenOk, folder,
defaultFolder, free, perHour, formats, kbpsList, last }` · `recSettings {input?, inputName?, format?, kbps?, mono?, gain?, name?, folder?, askStop?, markList?}` (`input`: an id from `recInputs`) →
`{ ok, settings }` · `recStart {name?}` (refused with less than 500 MB free) · `recPause` / `recResume` · `recStop` → `{ ok, file, name, size, secs, format, markers, markersIn,
markerList, msg }` · `recMark {name?}` (up to 999 markers, kept the way Adobe Audition reads them: a WAV's cue points, an MP3's XMP cue list; a FLAC gets the list
“… markers.csv” beside it) ·
`recStopAt {kind:'in', mins}` / `{kind:'in', h, m}` / `{kind:'at', time:'HH:MM'}` / `{kind:'off'}` · `recLevels` → `{ ok, l, r, clip, live, error? }` (the meters; the input
is opened for them while the page looks) · `recFiles` → the newest 20 recordings · `GET /audio/api/recording?name=<file>&k=KEY` downloads one (409 while it is being recorded; `&rack=0|1|2`: one of Recorder 1, 2 or 3).
**Recording schedules:** `recSchedList` · `recSchedSave {item}` · `recSchedEnable {id, enabled}` · `recSchedDelete {id}` — times of day with a length or an end time, days or a
date; they follow the Scheduler's master switch and the Pi's clock check. A schedule's time while a recording runs adds a marker instead — unless
that recording ends at that very time (the schedule before it, or its “Stop at…”): then this one starts as soon as that file is closed.
`status.rec`: `null` or `{ on, paused, stopping, secs, secsAt, file, name, format, kbps, mono, bytes, marks, lastMark, stopAt:{at, kind}, input, inputId, startedAt, sched }`.
After a power cut the recording is finished at the next start (a WAV's length put right, its markers from `recording.json`). Kept in `audio.rec`, `audio.recSchedules`.

**Settings kept safe:** `config.json` is written to a temporary file and then renamed; the copy before it is kept as `config.json.bak`. A damaged settings file is set aside
(`config.json.damaged-<ms>`) and the `.bak` copy is used (the journal says so).

## Audio player 1.3.1: song lengths in the Songs list

`durWant {paths:[…]}` → `{ ok, known:{ <path>: seconds } }` — the page's Songs list asks for the songs on screen while Settings › Show / hide › "Song lengths in the
Songs list" is ticked (it is off until then). The lengths the Pi knows come back at once; the others are read one at a time, only while none of the queue's songs waits
for its length, and each comes to the pages as the event `dur` `{ p, s }`. A newer list replaces the older one (songs scrolled away before their turn are not read).
Songs of the library only (at most 300 a request; YouTube addresses never); kept in `durations.json` with the queue's lengths. Read-only: no state push, and the queue's
version changes only when the song is in the queue too.

## Audio player 1.5.0: the desktop player's options of December 2026

Ported from the BK Audio Player (desktop). The old options all stay; the new ones are off, or on their old value, until they are chosen.
Requests are `POST /audio/api/q/<name>`. Marked (PIN): asks for the operator lock's PIN while the lock is on.

**Scheduler, "Ends at":** a schedule's `finish: ['07:00']` lists the ones of its `times` at which its songs END. Their lengths are added up (on the player's card
with its speed and "Skip silence") and they start that much earlier; the music's fade-out ends as they start. `scheduleSave` refuses a YouTube live, a song whose length
can't be read, and more than 12 hours. `schedulePreview {item}` → `{ ok, secs, unknown, starts:{'07:00':'06:55:00'}, songs }` (changes nothing). `schedules` items have
`finish`, `runSecs`, `starts`, and `skips: ['2026-12-27 12:00']` (the times that are skipped, from yesterday on; changed only with `soonSkip`); `status.soon[]` has `finish`, `start`, `secs`, `pending`; `status.sched` and `status.schedAlong` have `finish: true` for such a time.

**Scheduler, "When its time comes":** a schedule's `soft`: absent / 0 start at the time · -1 wait until the playing song has ended · 5, 10, 15, 30, 60 wait for it, at most
so many minutes. Only on the player's own card and not for an "Ends at" time; it replaces `fadeBefore`. While one waits: `status.softWait: [{ id, name, time, since, until, song }]`.

**Queue, "End at a specific time…":** `setEndAt {id, time:'HH:MM', preview?}` → `{ ok, secs, start, end, startHms, endHm, tomorrow, note, msg? }`; `preview: true` saves nothing;
`time: ''` cancels. One song only (no folder, live stream or scheduled song). Queue items have `endAt: { hm, ms, hms }` (`hms`: when it starts).

**Default folder when the queue ends (off at first):** `fillFolder {on?, folder?, order?: 'random'|'name', gaps?, soft?}` (PIN) → `{ ok, on, folder, name, order, gaps, soft, msg }`.
`status.fill: { on, folder, name, order, gaps, soft, playing, waiting }`; its song in the queue has `fill: true`. A folder that can't be reached is tried again every 20 seconds
(`waiting`); Stop, "Stop at…" and the sleep timer end that too.

**The Recorder:** `recSettings` (PIN) also takes `split` (a new file every 15, 30, 60, 120 or 240 minutes by the clock; 0: one file) and `silence` (warn when no sound came in for
30, 60, 120 or 300 seconds; 0: never; 60 at first). `recInfo` also has `splitList`, `silenceList`, `minFree`. With less than 500 MB free a recording is stopped and saved,
and none starts. `status.rec` also has `part`, `allSecs`, `split`, `nextFileAt`, `quiet`, `silence`.

**Recorders 1, 2 and 3:** three more, each with its own name, sound input, format, folder and times; all of them and the Recorder can record at once, each from its own input.
Only Recorder 1 is there at first. `rackInfo` · `rackSave {n, item}` (PIN) · `rackUse {n, on}` (PIN) · `rackStart {n}` · `rackStop {n}` · `rackLevels {n}` · `rackFiles {n}`.
`status.rack`: a list of three `{ n, use, name, on, starting, quiet, secs, secsAt, allSecs, part, file, until, planned, state, bad }`. Their times do not follow the Scheduler's
switch. Kept in `audio.recRack`. The sound the player itself plays can't be chosen as an input.

**The song playing now as text (off at first):** `GET /audio/api/now.txt?k=KEY` (the words), `GET /audio/api/now.html?k=KEY` (a page that keeps itself up to date, for an OBS
"Browser" source); 404 while it is off. `nowOut` → `{ ok, settings, words, path, page, file, … }` · `nowOutSet {on?, text?, idle?, folder?}` (PIN): `text` may hold `{song}`,
`{next}`, `{folder}`, `{start}`; `idle` is said while nothing plays; with a `folder` the words are also written to "Now playing.txt" there.

**Print a log, or save it as a PDF:** `GET /audio/api/logprint.html?k=KEY&kind=play|sched&days=today|yesterday|week|month|last|own&from=&to=&songs=1|0&totals=1|0&print=1|0`
answers a page made for paper. `printLog {…}` looks first (`{ ok, rows, title, dates, path, query }`) · `printHead` → `{ ok, name, logo, logoMax }` ·
`printHeadSet {name?, logo?}` (PIN; `logo`: a PNG, JPG, GIF or WebP as a data address, 1 MB at most).

**Waveform and level meters (off at first, Settings › Show / hide › Player):** `wave {path}` → `{ ok, wave }`: 600 numbers (0 … 255) as base64 for the song that is on, `''` when it has
none (yet) — not for videos, YouTube, live streams or files over 4 hours; kept in `waves/` in the audio data folder for at most 4000 songs · `levels {rest?}` →
`{ ok, on, l, r, wait?, error? }`: left and right in dB, before the volume.

**The settings backup holds everything:** the file is `format: 2` with `config` (the audio player's and the shared settings), `main` (every other setting of this Pi: the video
player's queue, playlists and schedules, the library, what this Pi does …), `playlists` and `files` (the print logo). `backupRestore` / `backupImport` (PIN) also answer `all`
(false: a backup of an older version, only the audio player's settings were put back) and `modeKept` ("What this Pi does" is locked with a PIN here: it stayed as it is).
A restore keeps this Pi's NAS connections, backup settings and phone hotspot. The downloaded file has neither PIN; the hotspot's password is in no backup.
