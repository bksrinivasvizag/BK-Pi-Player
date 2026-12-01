# BK Video Player (PI)

A video player with no screen of its own. A **Raspberry Pi** plays videos and pictures on the **TV on its HDMI port**
(mpv draws straight on the port — no desktop needed), and you control everything from a browser on the same network:
a phone, a tablet or a PC. It is built from two parts of the BK players:

- the **queue, library and YouTube** of the desktop **BK Video Player**, and
- the **headless Pi build** of the **BK Audio Player** — its web server, remote key, NAS and pendrive handling, network
  settings, and its whole **TV screen (HDMI)** part.

## What it does

- **The queue** (the main mode): videos, pictures and YouTube links, one after another on the TV.
  - Play, pause, next / previous, stop, seek (also ±10 s), speed (0.5× … 2×), volume and mute, **Black**.
  - **Loop** off / all / one · **Shuffle** · **Stop after** (plays one video and stops) · **Remove played** ·
    **Clear at end**.
  - **Start point:** a video starts from a time you set ("from 1:24") when its turn comes.
  - **Pictures** show for the seconds you choose (1 s … 1 hour) and then the queue goes on.
  - The same item is never lost on a restart: the queue, start points and play modes are remembered.
- **Library:** folders on the Pi, pendrives (found by themselves) and NAS shares (SMB / NFS), shown as picture tiles with
  search and a filter *All / Videos / Pictures*. Upload from the browser.
  - Videos: MP4, M4V, MOV, MKV, WebM, AVI, WMV, FLV, MPG/MPEG, TS/MTS/M2TS, VOB, 3GP, OGV.
  - Pictures: JPG, PNG, WebP, GIF, BMP, AVIF, TIFF.
- **YouTube** (the desktop player's window): paste or drag many links — videos, Shorts, live streams, playlists — and
  they build up a list with picture and title. Each row is **Stream** (the TV plays the link; needs internet the whole
  time) or **Download** (saved as MP4 up to 2160p / 1080p / 720p / 480p / 360p / best on the Pi, then it plays like any
  file). A download shows as a place in the queue with its progress and plays when it is saved. Only download your own
  videos, or videos you have permission to download.
- **TV screen (Settings › TV screen) — all four modes of the audio player's TV screen**, kept as they were:
  **Pictures** (a picture named after a date shows on that day, else the default picture), **Videos (loop)**
  (`1.mp4` … `31.mp4` play on that day of every month, else the default video), **YouTube link** (a video, a live
  stream, a playlist, a channel's live page) and **Slideshow** (pictures one after another with background music).
  Choosing one of them takes the screen from the queue; **Play from the queue** gives it back.
  - **Start screen** when the Pi is switched on: the default picture with your text and QR codes for the phone remote
    and the full page, and the Pi's address.
  - HDMI0 / HDMI1, fit / fill / stretch, a horizontal or vertical TV (or one hung upside down), the TV's own sound
    through the HDMI cable (or another sound card), volume and mute. A TV plugged in or switched on later is found
    within 10 seconds. Picture of the day, black, mute and next picture also work from the phone remote and
    Stream Deck / Companion web commands.
- **Phone remote:** open the QR code on the TV (`/phone/`): now playing, the queue, add from the library or YouTube,
  and the TV screen buttons.
- **This Pi:** Wi-Fi and wired network (automatic or fixed address, with the automatic way back if the new address
  cannot be reached), time zone and country, the clock (set from the phone when there is no internet), updates,
  restart, reboot and shut down.
- **Remote key:** `videopi` the first time. Settings › Phone and tablet: type your own (4–20 letters or numbers) or
  make a random one. Links use the Pi's address (IP), e.g. `http://192.168.1.50:8081/?k=videopi`.

Not in this version (they are in the audio player): Bluetooth, the scheduler, backup to the NAS, saved playlists
(the queue can be exported as `/api/queue.m3u8`), and the Bitfocus Companion module (the simple web commands below
still work with Companion's generic HTTP module).

## What you need

- **Raspberry Pi 5 or Pi 4** (4 GB is comfortable), **Raspberry Pi OS Lite (64-bit)**, a TV or monitor on HDMI.
- Videos that the Pi decodes in hardware (H.264) play best; 4K and H.265 depend on the Pi model — see
  [PI-TESTING.md](PI-TESTING.md).
- A network cable is best. Give the Pi a fixed address in your router.

## Install, in short

See **[INSTALL.md](INSTALL.md)** for the step by step. On the Pi, once a release is published:

```bash
curl -fsSL https://github.com/bksrinivasvizag/BK-Video-Player-Pi-Releases/releases/latest/download/install.sh | sudo bash
```

Or copy the two release files to the Pi and run `sudo bash install.sh --from ./bk-video-player-pi-1.0.0.tar.gz`.
Options: `--port 8081`, `--uninstall`. It can run beside the BK Audio Player on one Pi (own port 8081, own folders,
own service), but both would then want the same HDMI port — turn the audio player's TV screen off in its Settings.

| Where | What |
|---|---|
| `/opt/bk-video-player/current` | the player (older versions kept in `versions/`) |
| `/var/lib/bk-video-player` | settings, queue, thumbnails, the YouTube tool |
| `/srv/pi-video` | "Videos on the Pi" (uploads go here; `YouTube/` for downloads; `TV/` for the TV screen's own pictures and videos) |
| `/media/bk/<label>` | pendrives |
| `/mnt/bk-nas/<name>` | NAS shares |

On the Pi: `bk-player link` · `status` · `logs` · `restart`.

## Simple web commands (Stream Deck, Companion, scripts)

`http://<pi>:8081/api/<command>?k=KEY` — `playpause`, `play`, `pause`, `next`, `prev`, `stop`, `black`, `volup`,
`voldown`, `mute`, `shuffle`, `loop`, `stopafter`, `volume?v=50`, `seek?s=30`, `jump?s=-10`; TV screen: `tvauto`,
`tvdefault`, `tvblank`, `tvtoggle`, `tvstart`, `tvmute`, `tvnext`; `queue` (back to the queue). Everything else:
[API.md](API.md).

## Try it on a PC, tests, releases

```powershell
npm install
npm run dev        # the player with a pretend screen: http://localhost:8081/?k=videopi (key in .dev-data/config.json)
npm test           # automated tests (pretend screen)
node deploy/make-release.js   # dist/: bk-video-player-pi-<version>.tar.gz, install.sh, SHA256SUMS
```

With mpv installed on the PC, `node server/index.js --engine mpv` plays on a real screen there too (`BKP_TV_VO=gpu`
to use a window instead of the Pi's DRM output).

## Folders

| Folder | What |
|---|---|
| `server/vplayer.js` | the queue and play modes |
| `server/tv.js`, `server/engine/screen.js`, `server/tvstart.js` | the TV screen: the HDMI port, mpv, the four modes, the start screen |
| `server/youtube.js` | the YouTube tool (yt-dlp): resolve, download |
| `server/library.js`, `server/storage.js`, `server/thumbs.js` | library folders, pendrives and NAS, thumbnails |
| `server/system.js`, `server/http.js`, `server/handlers.js` | the Pi's settings, the web server, the requests |
| `web/`, `phone/` | the full page and the phone remote |
| `deploy/` | installer, service, pendrive rule, the root helper, release script |
| `test/` | automated tests |
