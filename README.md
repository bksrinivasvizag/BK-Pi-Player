# BK (Pi) Player

## Download BK (Pi) Player 1.7.2

On the Raspberry Pi, run this one command (it downloads and installs the newest version):

```bash
curl -fsSL https://github.com/bksrinivasvizag/BK-Pi-Player-Releases/releases/latest/download/install.sh | sudo bash
```

Or download the files yourself and copy them to the Pi:

| File | What it is |
|---|---|
| [bk-pi-player-1.7.2.tar.gz](https://github.com/bksrinivasvizag/BK-Pi-Player/releases/download/v1.7.2/bk-pi-player-1.7.2.tar.gz) | the player |
| [install.sh](https://github.com/bksrinivasvizag/BK-Pi-Player/releases/download/v1.7.2/install.sh) | the installer: `sudo bash install.sh --from ./bk-pi-player-1.7.2.tar.gz` |
| [SHA256SUMS](https://github.com/bksrinivasvizag/BK-Pi-Player/releases/download/v1.7.2/SHA256SUMS) | checksums to check the download |

Step by step: [INSTALL.md](INSTALL.md). The newest version is always on the [Releases page](https://github.com/bksrinivasvizag/BK-Pi-Player-Releases/releases/latest).

One app for a **Raspberry Pi** with two players in it (one of them, or both together — see below), controlled from a browser on the same network (a phone, a tablet
or a PC):

- the **Audio Player** — the headless BK Audio Player: a music queue and library, playlists, YouTube music, sleep timer,
  scheduler, Bluetooth speakers and phones, backup to the NAS (see [The audio player](#the-audio-player)), and
- the **Video player** — the queue, library and YouTube of the desktop BK Video Player, shown on the **TV on the HDMI
  port** (mpv draws straight on the port — no desktop needed), together with the TV screen's pictures, videos (loop),
  YouTube link and slideshow.

One install, **one port (8081), one remote key**, one set of network / Wi-Fi / pendrive / NAS settings, one TV screen.

## What this Pi does (Settings › What this Pi does)

Five **profiles** decide which parts run; you switch between them here, in **Settings › What this Pi does**. The audio player
and the video player run together only in **Audio Player + Video player** (see below for the sound card). They are enforced by the server (a part that is off is not even started, and
its requests are refused); the pages only show what is on. Stored in the settings as `profile`; the default is **Video player + Display** (what an
already installed video player does — the audio player is opt-in, so upgrading switches nothing on or off). An older stored
value that no longer exists (such as `all`) also gives the default.

| Profile | Audio player | Video player | TV (HDMI) modes |
|---|---|---|---|
| **Audio Player** (`audio`) | yes | off | none — nothing on the HDMI port |
| **Video player** (`video`) | off | yes | the queue only |
| **Audio Player + Display** (`audio+display`) | yes | off | pictures, videos (loop), slideshow |
| **Video player + Display** (`video+display`) | off | yes | queue, pictures, videos, YouTube link, slideshow |
| **Audio Player + Video player** (`audio+video`) | yes | yes | the queue only — no pictures, videos (loop), YouTube link or slideshow |

The audio player's own YouTube (music from links) works whenever the audio player is on. Switching a profile is live:
the audio player's sound engines, scheduler, Bluetooth and backup start or stop at once, the queue's player starts or
stops, and a TV mode the new profile does not have is changed to the first one it has (`audio` turns the HDMI screen
off; it comes back with the next profile that has a screen). With only one thing available (`audio`, `video`) the
Home screen opens it straight away. (In `audio+display` the slideshow's own music and the audio player's music can
play at the same time: the TV's sound mutes itself while a song plays on the same sound card.)

**Audio Player + Video player** (`audio+video`): both players run, each with its own Scheduler; Home has the two player
tiles and the TV shows only the video player's queue. A sound card plays one sound at a time, so a video never takes the
card the music, pre-listen or a phone uses: on the same card the video plays muted while a song plays, and gets its sound
back when the song stops. For both at once, play the music on a USB sound card and leave the video's sound on the TV
(HDMI). With the video player on, `/api/…` is the video player's: Companion / Stream Deck buttons for the audio player
use `/audio/api/…`.

**Timed changes** (under the five choices): from a time until a time the Pi is something else — for example Video player +
Display with a YouTube link from 16:30 until 21:30, and Audio Player + Display the rest of the day.

- A time has a start and an end (over midnight too), today only, tomorrow only, every day, on chosen days or on one date. Each says what the Pi
  is then and what the TV shows: as it was, the video queue (it starts by itself, or not), a YouTube link, pictures, videos (loop)
  or the slideshow. Two times cannot overlap; one can begin when another ends.
- *On the TV* offers all of these, whichever choice the Pi is and whether or not they are ticked under its card. One that the
  chosen card does not have changes *This Pi is* to a card that has it, and says so. A mode that is not ticked is used in that
  time only; the ticks stay as they are. (For the default, saving ticks it.)
- **What it shows can be made ready in the same window, before the time:** the slideshow's pictures, seconds, order and music;
  the picture or the video for that day, and the default one; the video queue, also while the video player is off. The TV stays
  as it is until the time begins. The YouTube link belongs to its time; the rest is the same each time that mode plays.
- **On the Home page**, above *Choose how the Pi works*, large yellow letters say it: *Timed change running now, until 21:30*, or *Timed
  change set: today 16:30 – 21:30*, with what it is and which songs play. *Edit* opens that time in Settings and comes back to Home
  afterwards. With no time set, nothing is there.
- **The YouTube link** is pasted (a video, a live stream, a playlist, a channel's live page), or chosen under *From saved live
  links*: the live channels saved on this Pi (Settings › YouTube › Live channels, one list for both players). A saved one plays what
  that channel streams live then.
- **The songs scheduled in a time of the video player: the window asks.** It names them (17:30, 19:30 …) and offers three answers:
  *No, they do not play* (the audio player is off then) · *Yes, only the scheduled songs* (each plays at its time, the other music is
  paused and goes on from its place after the time; recording schedules run too) · *Yes, and the other music goes on too*. It also says
  whether the songs and the TV use the same sound card: on two cards both are heard; on the same one the video goes on without its
  sound while a song plays, and is heard again after it. A song in the queue with its own set time plays only with the third answer.
- **Sound from:** the sound card for the YouTube link, the video or the slideshow's music in that time — the default sound card
  (the one chosen in Settings › TV), or another one, the TV itself, or no sound. It counts for that time only. The setting itself is
  not touched, so when the time is over the sound comes from the default sound card again, also after the Pi was off meanwhile.
- **The clock decides, also at power-on.** A Pi that is switched on at 17:00, in the middle of a 16:30 – 21:30 time, comes on as
  that time says; switched on after 21:30, it comes on as the default. A Pi without a clock chip waits up to about 20 seconds
  for internet time at power-on. Without internet it comes on as it was when it went off, and changes once its clock is right.
- **The default:** what the Pi goes back to after every time, for example Audio Player + Display with Videos (loop) — also when
  it was off at that moment, or something else was chosen by hand meanwhile. With no default it goes back to what was chosen by
  hand, and to what the TV showed before.
- **By hand:** tap another card while a time is on, and the time is set aside until its end. *Use it again* brings it back.
- The music fades out before the audio player goes off, and goes on from its place when it is back (stopped music stays
  stopped, and after a power-on it starts by itself only with *When the Pi starts, carry on playing*). A recording that runs then is
  ended and kept. The list names what plays in a time and what does not.
- The PIN of this section and the operator lock count for these times too. The times and the default are in the backup.

Where things are: the new pages at `/` (Home, Video player, TV screen, Settings) and `/phone/`; the **audio
player's own page** — kept as it was — at **`/audio/`**, its phone remote at `/audio/phone/`, its requests at
`/audio/api/…`. Same key.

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
- **Phone hotspot:** the Pi can make its own Wi-Fi network (Settings › Network › Phone hotspot): a phone joins it
  (scan the join QR code, or pick its name) and opens the player at `http://10.42.0.1:8081/phone/?k=…` — no router needed.
  On the Pi's one Wi-Fi radio the Pi's normal Wi-Fi is off while it is on (a cable keeps working); plug in a second (USB) Wi-Fi adapter and
  choose it for the hotspot, and the normal Wi-Fi stays on at the same time. It starts when you turn it on, at every start, or only when
  no saved Wi-Fi network is in reach.
- **This Pi:** Wi-Fi and wired network (automatic or fixed address, with the automatic way back if the new address
  cannot be reached), time zone and country, the clock (set from the phone when there is no internet), updates (every day after the Pi starts it looks for a new release and installs it, unless switched off),
  restart, reboot and shut down.
- **Remote key:** `bkpi` the first time. Settings › Phone and tablet: type your own (4–20 letters or numbers) or
  make a random one. Links use the Pi's address (IP), e.g. `http://192.168.1.50:8081/?k=bkpi`.

The video player has no Bluetooth, scheduler, NAS backup or saved playlists — those belong to the audio player (below).
The Bitfocus Companion module is for the audio player; the simple web commands below work with Companion's generic HTTP
module.

## The audio player

The BK Audio Player's own page, at `/audio/` (open it from the Home screen's "Audio player" tile): a queue with drag and
drop, library folders on the Pi / pendrives / NAS, playlists (saved in the app or as .m3u8 files), favourites, YouTube
music (stream, download or save as MP3), a pre-listen output, fade / gap / transitions, sleep timer, the **Scheduler** (play
at set times, also scheduled YouTube lives), **Bluetooth** (speakers and headphones as sound cards; phones play through the
Pi), **backup** to a NAS (settings daily, a full SD card image weekly), sound-card choice, the TV screen's settings (shared
with the video player: one HDMI screen) and the phone remote. What changed in the merge:

- its settings are kept in the same `config.json` under `audio.<name>` keys (the TV, the remote key, the NAS list and
  the clock are shared, so changing them in either place changes both); its own files are in
  `/var/lib/bk-video-player/audio/` (durations, playlists, pending downloads); the YouTube tool (yt-dlp) is downloaded once
  and shared;
- its music library defaults to **`/srv/pi-audio`** (made by the installer; the video player's is `/srv/pi-video`);
- the TV screen's folders are one set, in `/srv/pi-video/TV`; the TV's sound can use the audio player's sound cards;
- the page's own source files (`audio/web`, `audio/phone`) are served as they are; the server rewrites their addresses to
  the `/audio/` prefix while serving them and adds the shared mode bar (`/chrome.js`, `/chrome.css`; a small
  "⌂ BK (Pi) Player" link is the fallback if they do not load).

**Timing, folders and the Timeline** (the same as in the BK Audio Player for Windows; the rules run on the Pi, so every
open page and the phone remote see the same thing):

- **Timing for each song** (right-click a song in the queue, or several at once): *Play only part…* (minutes and
  seconds; at the end of the part the song fades out and the next one starts, or the music stops), *Play the whole
  song*, *Wait after this song…* (a countdown strip under the song with *Play now*), *Stop after this song* and
  *Play at a specific time…* (the playing song fades out at that time and this one plays; the queue puts it in time
  order). Small tags on the row show them. Settings › Long songs: play only the first N minutes of songs longer than M.
  The timing is saved with the queue and in playlists.
- **Folders in the queue:** drag a Library folder into the queue as one entry that plays some of its songs each turn
  (a number, a length of time or all; at random or by name; a song comes again only when every song has played), or add
  all its songs. A folder can also play *for a time* or *until a time of day*, wait or stop after it, and start at a set
  time. Folder options and the defaults are in the right-click menu and Settings › Folders in the queue.
- **Timeline:** what plays when — a window, a start time on every queue row, a bar under the progress bar and a side
  panel beside the queue (each can be switched off in Settings › Show / hide). **Coming up** lists the scheduled items
  of the next hour, with *Skip* and *Undo*.
- **Top bar:** a clock (24-hour or 12-hour, right-click it) and the fade length beside the Fade button.
- **History:** Scheduler › History has a *Play log* (everything that played, and why each song ended) and a *Schedule
  log*, kept as plain text files, one per month, for 24 months.
- **Scheduled songs' volume:** every schedule has its own *Volume*, on the player's own sound card too, so its songs
  sound the same every day wherever the volume slider was left. The slider turns amber while they play and is back at
  yours after them. The Pi also keeps the sound card's own volume at full (it checks before every song).

**New in 1.7.2:** the YouTube link of a timed change is pasted, or chosen under *From saved live links* (the live channels saved in
Settings › YouTube). The box with links played before is gone from that window. The Home page says in large yellow letters which timed
change runs now or is set for later, with *Edit*.

**New in 1.7.1:** a timed change offers every TV option, ticked or not, and what it shows (pictures, music, videos, the video queue)
is made ready in the same window while the TV stays as it is; *Tomorrow only*. When songs are scheduled in a time of the video
player, the window asks whether they play. Each time can have its own sound card for the TV's sound; afterwards the default one
is used again.

**New in 1.7.0:** *Timed changes* in Settings › What this Pi does — the Pi is something else from a time until a time, then goes
back to its default, also when it is switched on in the middle of a time
([What this Pi does](#what-this-pi-does-settings--what-this-pi-does)).

**New in 1.6.0** (the same rules as the BK Audio Player for Windows):

- **A song with a set time keeps its place in the queue.** The songs above it play first, the songs below it play after it.
  When the songs above it are over before its time, it is silent until then. Setting a time no longer moves a song.
  *Fill with songs* on the silence's row still gives the earlier way: the songs below it play on, and it cuts in at its time.
  Songs that already have a set time when the Pi is updated keep the earlier way.
- **Music in the silences:** songs of a folder can play until the set time. They start softly and fade out so the next song
  starts at its time. Press *Music…* on the silence's row (or right-click it) for one silence or all of them, also for the wait
  after a song; Settings › Playback turns it on for every silence before a set time. It is on together with the default folder
  until you choose. On an HDMI sound output, which plays one sound at a time, the two sounds take turns.
- **A set time that passed while the Pi was off** plays when the Pi starts, if "When the Pi starts, carry on playing" is on.
- **Fixed:** the music stopped, or songs were skipped, when the interrupted or the waiting song was removed or moved while a
  schedule played; a set time that came during a schedule let another song sound for a moment first; a set time played
  songs again from the top after the playing song had been removed.
- **Fixed:** songs were passed over when the queue was changed (*Play next*, a song dragged or removed, a set time given) in a
  wait between two songs, while the music faded out for a set time, or while scheduled songs played; "Stop after this song" and
  *Loop one* were forgotten when the song ended just as a schedule began.

**New in 1.5.0** (mostly from the BK Audio Player for Windows, December 2026 — every new choice is off, or on its old value,
until you choose it):

- **Scheduler:** a time can be the time the songs **end** ("Ends at"; the Pi works out when they start). A schedule can also
  **wait for the playing song to end** — for as long as it takes, or 5 to 60 minutes at most.
- **Schedule calendar** (Scheduler › Calendar): every schedule, recording time and song with a set time, by week or month.
  Double-click an empty place for a new schedule there, or a block to change it; right-click a block to skip that time.
- **End at a specific time…** (right-click a song in the queue): the song starts in time to end then.
- **Silence before a song with a set time:** drag a song below a song with a set time (or that one up) and it stays there. The
  queue plays up to the song with the set time, then it is silent until its time; the songs below it play after it. A row shows
  the silence and how long it is; *Fill with songs* on it goes back to the usual way (the songs play on, and it cuts in at its
  time). Play, Next or *Play now* in the silence starts it at once. Not with Shuffle. (Since 1.6.0 no drag is needed.)
- **Default folder** (Settings › Playback): when the queue ends, songs of a folder play on, so there is no silence.
- **Recorders 1, 2 and 3** (REC in the top bar): each with its own sound input, name, format, folder and times; they and the
  Recorder can record at once, each from its own sound input. Only Recorder 1 is there at first (Settings › Recording).
- **Recorder:** a new file every 15 minutes to 4 hours, a warning when no sound comes in. It now needs 500 MB of free space
  (it was 200 MB).
- **The song playing now as text** (Settings › Extra features): a web page or a text file, for OBS.
- **Print a log, or save it as a PDF** (Scheduler › History), with your own name and logo.
- **Views** (Settings › Show / hide): keep which parts of the page show under a name — in that browser.
- **Waveform on the time bar** and **level meters** (Settings › Show / hide › Player).
- **ⓘ beside the options:** point at it, click or tap it to read what an option does.
- **Operator lock on the video page too:** it covers the same settings there and on the phone remote, and asks for the PIN.
- **A reminder to change the remote key** shows on every page while the player still has the key it came with.
- **The settings backup holds everything:** also the video player's queue, playlists and schedules, and what this Pi does.
- **Updates are safer:** the Pi's root helper downloads the update itself, from this project's release page only, and checks it.
- **Fixed in the Scheduler:** one schedule's end time no longer removes the schedule waiting behind it (on either sound card);
  a song replaced on a NAS or pendrive is copied to the Pi again; a deleted or switched-off schedule no longer starts.
- **Fixed in the queue:** a song with a set time removed while the music fades out for it no longer leaves the player silent; after a
  schedule with "then the next song" on a stopped player, Play no longer starts a song with a set time early, and no song is
  skipped when you remove one while the schedule plays;
  "Clear at end" keeps songs still waiting for their set time; "Play next" during a folder's songs goes
  after them; removing the scheduled song that plays brings the interrupted song back.
- **Fixed for scheduled songs you fade out or pause:** the music they interrupted no longer starts by itself at the schedule's
  end time or after a restart. Press Play and it comes back after them, as before.
- **Fixed on the TV:** a YouTube playlist whose first video can't be played opens with the first one that can; Play pressed
  while the start screen opens ends it; pause, seek and speed in the queue no longer change another tab's video.
- **Fixed in the video queue and its Scheduler:** "then the next in the queue" passes over a video still being downloaded;
  a schedule follows a download that moves to its save folder.
- **Fixed on the pages:** after a click in Settings or the Recorder on the audio page, Space, M, Delete and the other keys no
  longer reach the player; on the phone remote, Back works from about a second after a screen opens (it was 3).
- **The settings file is private:** only the player's own user on the Pi can read it (`bk-player link` uses `sudo` for that).

**New in 1.4.1:**

- **YouTube quality on the TV:** one setting for the video player's YouTube videos and the TV's YouTube link —
  *Settings › YouTube › Video player › Streaming quality on the TV* (up to 1080p, 720p or 480p; less quality uses less
  internet), also in the audio page's Settings › YouTube. Right-click a YouTube video in the queue (or ⋯, also on the
  phone remote) to change it there: the video playing opens again in the new quality — an ordinary video at its place,
  a live stream at the live point. The playing YouTube row shows the picture the TV gets now (e.g. *YouTube · 720p*).
- **The Pi's clock on the video page:** the same yellow clock with seconds and ⟳ (check with internet time) as on the
  audio page. Click or right-click: 24-hour / 12-hour (one setting for both pages), check again, hide (Settings › Show / hide
  brings it back).
- **Fixed:** the queue's ⋯ button (and right-click) showed the library's menu; the queue's own menu is back — Start
  from…, Move to the top / bottom, Open on YouTube, Remove.

**New in 1.4.0:**

- **Audio Player + Video player** (Settings › What this Pi does, a fifth choice): both players run at once. The Home
  screen and the phone remote have only the Audio player and Video player tiles, and the TV shows only the video
  player's queue — no pictures, videos (loop), YouTube link or slideshow. Play the music on a USB sound card and leave
  the video's sound on the TV (HDMI) to hear both; on one shared card a video is muted while a song plays. See
  [What this Pi does](#what-this-pi-does-settings--what-this-pi-does). The other four choices are unchanged.

**New in 1.3.1** (from the BK Audio Player for Windows):

- **Find a setting…** at the top of Settings (Ctrl+F there): type a word and only the settings that have it stay, each
  under its section, with the word marked — also other words people use ("crossfade", "startup", "password", "smb").
  A section's name shows all of it; Esc clears; "Look in Help" opens the Help topics that have the same words.
- **Song lengths in the Songs list** (Settings › Show / hide › Songs; off until it is ticked): each song's length at the
  right of its row. A length not known yet is read on the Pi when its row comes on screen — one file at a time, after
  the queue's songs — and kept for next time.
- **The queue's tags always show:** with the folder line hidden (or in the Studio theme) a song's set time, wait, part
  and stop tags sit beside its name; a long folder path is cut short instead of the tags.
- **Pre-listen:** Close is a box of its own at the end of the song's name, away from "Add to queue", which is now a
  named button beside "Play in main".

**New in 1.3.0** (from the BK Audio Player for Windows; every one of them is off until you switch it on):

- **Recorder** (Settings › Recording, the red button by the clock): records a microphone or line input to MP3, WAV or
  FLAC, with pause, markers (the M key; they open in Adobe Audition), *Stop at…* and recording schedules. It records
  only from **another sound card than the one the music plays on** — a Pi with one sound card needs a second USB sound
  card with an input. A recording a power cut stopped is saved at the next start.
- **Wait until a time / until the next set time:** the *Wait after this song…* dialog can also wait until a time of
  day, or until the next song with a set time.
- **Stop at…:** the music fades out and stops at a time of day (once or every day); scheduled songs still play.
- **Fade out before a schedule's time:** a schedule can fade the music out up to 300 s before its time, so its songs
  start on the dot.
- **Announcement button** (key A): lowers the music to 10–50 % while someone speaks, and brings it back.
- **Skip silence** at the start and end of songs (Settings › Playback), **overlap warning** for schedules that run into
  each other (Settings › Scheduler), **Between songs** button, orange *reset* entries in the menus.
- **History › Export to Excel…:** a month of the Play log as a table (every line, or each song's total).
- **Operator lock** (Settings › Operator lock): a PIN before Settings and the Scheduler can be changed; playing music,
  the queue, the volume, Stop at… and the announcement button stay free. A forgotten PIN: `bk-player unlock` on the Pi.
- Safer settings: a copy is kept (`config.json.bak`) and used if the file is ever damaged; large libraries open faster.
- **Moving from the separate BK Audio Player:** with the video player off, the old addresses (`/api/…`) reach the audio
  player, so the "BK: Audio Player" Companion module and Stream Deck / HTTP buttons keep working (see INSTALL.md).

## What you need

- **Raspberry Pi 5 or Pi 4** (4 GB is comfortable), **Raspberry Pi OS Lite (64-bit)**, a TV or monitor on HDMI.
- Videos that the Pi decodes in hardware (H.264) play best; 4K and H.265 depend on the Pi model — see
  [PI-TESTING.md](PI-TESTING.md).
- A network cable is best. Give the Pi a fixed address in your router.

## Install, in short

See **[INSTALL.md](INSTALL.md)** for the step by step. On the Pi, once a release is published:

```bash
curl -fsSL https://github.com/bksrinivasvizag/BK-Pi-Player-Releases/releases/latest/download/install.sh | sudo bash
```

Or copy the two release files to the Pi and run `sudo bash install.sh --from ./bk-pi-player-1.7.2.tar.gz`.
Options: `--port 8081`, `--uninstall`. The audio player is part of the app (no second install, no second port). The
installer also sets up Bluetooth sound (BlueALSA, a pairing agent) — it stays off until turned on in Settings › Bluetooth.

| Where | What |
|---|---|
| `/opt/bk-video-player/current` | the player (older versions kept in `versions/`) |
| `/var/lib/bk-video-player` | settings, queue, thumbnails, the YouTube tool |
| `/srv/pi-audio` | the audio player's music library (uploads, `YouTube/`, `Scheduled/`) |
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
npm run dev        # the player with a pretend screen: http://localhost:8081/?k=bkpi (key in .dev-data/config.json)
npm test           # automated tests (pretend screen)
node deploy/make-release.js   # dist/: bk-pi-player-<version>.tar.gz, install.sh, SHA256SUMS
```

With mpv installed on the PC, `node server/index.js --engine mpv` plays on a real screen there too (`BKP_TV_VO=gpu`
to use a window instead of the Pi's DRM output).

## Folders

| Folder | What |
|---|---|
| `server/profiles.js` | the five profiles (what each switches on) |
| `server/audio-mount.js`, `server/audio-cfg.js` | the audio player built around the shared TV / System / Storage, mounted at `/audio/`; its `audio.<key>` settings |
| `server/audio/` | the audio player's own server code (player, scheduler, Bluetooth, playlists, backup, library, YouTube, requests) |
| `audio/web/`, `audio/phone/` | the audio player's page and phone remote (as they were) |
| `server/vplayer.js` | the queue and play modes |
| `server/tv.js`, `server/engine/screen.js`, `server/tvstart.js` | the TV screen: the HDMI port, mpv, the four modes, the start screen |
| `server/youtube.js` | the YouTube tool (yt-dlp): resolve, download |
| `server/library.js`, `server/storage.js`, `server/thumbs.js` | library folders, pendrives and NAS, thumbnails |
| `server/system.js`, `server/http.js`, `server/handlers.js` | the Pi's settings, the web server, the requests |
| `web/`, `phone/` | the full page and the phone remote |
| `deploy/` | installer, service, pendrive rule, the root helper, release script |
| `test/` | automated tests |
