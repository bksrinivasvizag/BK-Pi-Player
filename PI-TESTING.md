# What still has to be tried on a real Pi

The automated tests (`npm test`) use a pretend screen and pretend sound engines: they check the queue rules, the requests, the TV
screen's choices, the audio player's rules (ported from the BK Audio Player's own tests), the five profiles and the /audio/ mount.
**Nothing in this merged project has run on a Raspberry Pi yet** — not the video player's queue controls, and not the audio
player inside this app (it ran on a Pi as the separate BK Audio Player, but the merge — shared TV / System / Storage, the
`audio.<key>` settings, the /audio/ address prefix, live profile switching — is new). Please try:

## The queue on the HDMI port
- [ ] Add 3 videos (H.264 MP4) and a picture, press Play: each plays full screen, the next follows without a long black gap.
- [ ] Pause / resume, seek by the bar and by ±10 s, speed 0.5× … 2× (sound pitch stays natural?).
- [ ] A start point ("from 1:24") — the video really opens there.
- [ ] Loop one (no gap at the end?), Loop all, Shuffle, Stop after, Remove played, Clear at end.
- [ ] Picture time (e.g. 3 s) and a picture between two videos.
- [ ] **Black** and back: the video carries on from where it was (it re-opens the file at that second).
- [ ] The TV's sound through HDMI (`vc4hdmi0`): volume and mute from the page.

## Formats and speed (Pi 4 / Pi 5)
- [ ] 1080p H.264 — smooth? (Settings › TV screen › stats show the decoder, dropped frames, CPU).
- [ ] 4K H.264 and H.265/HEVC (a Pi 4 decodes HEVC in hardware, a Pi 5 does it in software — expect limits).
- [ ] An MKV with AC3 / DTS sound, an AVI, a WMV, a `.ts` file, a portrait phone video (rotation).

## The clock in the top bar
- [ ] The video page's top bar shows the Pi's time with seconds (yellow), the same as the audio page's; ⟳ checks it with
      internet time. Right-click → 12-hour: both pages show AM / PM; Hide the clock → Settings › Show / hide › Top bar
      brings it back.

## YouTube
- [ ] Paste 3 links (one a playlist): the list shows pictures and titles; Stream one, Download one (1080p) — the download
      shows its progress in the queue and plays when saved; the saved file is under `/srv/pi-video/YouTube`.
- [ ] A live stream plays (Stream only); Download is refused for it.
- [ ] Quality on the TV: right-click the playing YouTube video in the queue → "YouTube quality: up to 480p": after a short
      break it plays on in 480p (an ordinary video from its place, a live stream at the live point); the row shows the
      picture the TV gets (e.g. "YouTube · 480p"); Settings › YouTube › Streaming quality on the TV shows the same choice.
- [ ] Offline: the error is clear and the queue does not get stuck.

## The TV screen modes
- [ ] All four tabs (Pictures, Videos (loop), YouTube link, Slideshow) still work as in the audio player, and "Play from the
      queue" brings the queue back at the same item.
- [ ] Start screen at power-on (QR codes), pressing Play ends it at once.
- [ ] TV switched off and on again / HDMI cable pulled and plugged: the screen comes back within ~10 s and the queue goes on.

## Storage, network
- [ ] A pendrive plugged in shows up in the library; a NAS share (SMB) is added and its videos play over the network.
- [ ] Upload a 1 GB video from a PC browser.
- [ ] Wi-Fi and fixed-address settings, the clock from a phone with no internet.
- [ ] Phone hotspot (Settings › Network, on the video page and on the audio page — the same card; do it over the **cable**, the hotspot
      takes the Pi's Wi-Fi): save a name and password → Turn on → a phone joins (join QR code, or by name) and opens
      `http://10.42.0.1:<port>/phone/?k=…` (the second QR); the card counts the phone; the hotspot is not in "Saved Wi-Fi networks" and
      has no fixed-address panel; Turn off → the Pi is back on its saved Wi-Fi network. "Starts": *at every start* — reboot, it is on;
      *when no saved Wi-Fi network is in reach* — with the router off, reboot, it is on; with the router on, it is not. After
      "Turn off" by hand it stays off until turned on again. Change the name / password while on: it starts again with the new ones.
      A password with a space or a backslash joins too. Over Wi-Fi only (no cable): turning it on asks first and warns.
- [ ] Phone hotspot on a **second Wi-Fi adapter** (a USB one that can make a hotspot; plug it in, reload Settings › Network): the card shows an
      "Wi-Fi adapter" choice with both adapters (the USB one marked; one that cannot make a hotspot is greyed out). Choose the USB one, Save,
      Turn on (no warning): a phone joins and opens the player, **and the Pi's normal Wi-Fi stays connected** (the Wi-Fi card above still shows
      its network; `ssh` to the Pi over it still works). Does the phone reach the internet through the Pi (NetworkManager's shared mode)? Turn
      off → the normal Wi-Fi is untouched. Reboot with "at every start": the hotspot is on the USB adapter again, even if it is now wlan0
      (the adapter is kept by its hardware address). Pull the USB adapter out: the card says it is not plugged in, Turn on is off; the normal
      Wi-Fi works as before. Choose the Pi's own adapter in the list and Save: it is the one-radio hotspot again (the normal Wi-Fi is off while
      it is on). Check on the Pi what the adapter says: `nmcli -g WIFI-PROPERTIES.AP dev show wlan1` (yes = it can make a hotspot).
      The other way round (hotspot on the Pi's own adapter, the USB one for the normal Wi-Fi): the saved network belongs to wlan0, so join
      it again with the Wi-Fi card (it now works on the USB adapter); on "Turn off" the Pi's own adapter goes back to its saved network.
- [ ] Power cut during playback: after the power-on the queue is still there (it does **not** start playing by itself).

## Audio player and profiles (merged app)
- [ ] Fresh install: `/srv/pi-audio` exists, `/audio/` opens (key from the installer's link), it talks to its API with no errors, songs
      copied to `/srv/pi-audio` (or uploaded from the page) show up in its library and play through the right sound card.
- [ ] The audio page through the prefix: the queue, drag and drop, uploads, the live bar (SSE), the phone remote at `/audio/phone/`,
      the QR codes in its Settings, the mode bar (Home button) on top, backup download (`/audio/api/backup.json`).
- [ ] Settings › What this Pi does — each of the five profiles, switched live without a restart:
  - [ ] **Audio Player**: music plays; nothing on the HDMI port (the TV shows no signal / its own menu); /api video requests answer "switched off".
  - [ ] **Video player**: no audio engine runs (`ps` shows no mpv for the music), `/audio/` shows "switched off", the queue plays on the TV.
  - [ ] **Audio Player + Display**: music plays AND the TV shows pictures / videos (loop) / slideshow; the queue and the YouTube-link mode are refused.
  - [ ] **Video player + Display**: queue, pictures, videos, YouTube link, slideshow on the TV; no audio player.
  - [ ] **Audio Player + Display**: the slideshow's own music and the audio player's music at the same time — the TV's sound mutes itself while a song plays on the same card.
  - [ ] **Audio Player + Video player**: Home shows only the two player tiles; music plays AND the queue plays on the TV; pictures, videos (loop), YouTube link and slideshow are refused.
    With the music on a USB card and the video's sound on the TV (HDMI): both are heard. With both on the same card: the video is muted while a song plays and its sound comes back about 2 s after the song stops.
    Both Schedulers run (a scheduled song and a scheduled video at the same time). Companion: the audio player's buttons work through `/audio/api/…`.
- [ ] Switching from Audio Player + Display to Video player while a song plays: the song stops, the sound card is let go, the TV keeps its sound.
- [ ] Timed changes (1.7.1), only *Videos (loop)* ticked under Audio Player + Display and only *YouTube link* under Video player + Display: add a time with the
      Slideshow and add two pictures to it in the same window — the TV stays on its video; at the time the slideshow plays; after it Videos (loop) again,
      and the ticks are as before. The same with "its queue plays" and a video added there.
- [ ] Timed changes (1.7.2): with a time set, the Home page says so above *Choose how the Pi works*; it changes to *running now* by itself when the
      time starts, and *Edit* opens that time.
- [ ] Timed changes (1.7.2): save a channel's live page in Settings › YouTube › Live channels, choose it under *From saved live links* in a time that
      starts in a few minutes — the TV plays that channel's live stream then.
- [ ] Timed changes (1.7.1), a time of ten minutes with a YouTube link and an audio schedule in the middle of it: the window asks whether the song plays.
  - [ ] *Yes, only the scheduled songs*, the songs on the USB sound card, the TV on HDMI: the music fades out, YouTube is heard, the song plays at its time and
        both are heard; afterwards the music goes on from its place.
  - [ ] The same with *Sound from* = the USB sound card: YouTube is silent while the song plays, and is heard again within a few seconds after it.
  - [ ] After that time the TV's sound comes from the HDMI cable again (Settings › TV still says so) — also when the Pi was switched off in it.
- [ ] Timed changes (1.7.0), a time of ten minutes with Video player + Display and a YouTube link, the default Audio Player + Display with Videos (loop):
  - [ ] Music plays before it: it fades out, the YouTube link is on the TV (sound too); at the end the videos are back and the music goes on from its place.
  - [ ] Switch the Pi off, and on again in the middle of a time: it comes on as the video player, straight to YouTube (after the start screen).
  - [ ] Switch it off in a time, and on after its end: Audio Player + Display with Videos (loop).
  - [ ] The same without the network cable / Wi-Fi: it comes on as it was when it went off, and changes when the internet is back.
  - [ ] Tap another card in the middle of a time: it stays until the time's end, then the default.
- [ ] Settings of both players survive a restart and a reboot (queue, favourites, schedules, the video queue, the TV settings).
- [ ] Scheduler (songs at set times; a scheduled YouTube live), sleep timer, fades, pre-listen.
- [ ] Bluetooth (BlueALSA + the pairing agent from the installer): pair a speaker, play through it; a phone plays through the Pi
      (the music pauses); the Pi still sits in Settings › Bluetooth after the profile is switched Audio → Video → Audio.
- [ ] Backup to a NAS (settings, the Scheduled songs, the TV folders from `/srv/pi-video/TV`) and a restore: the audio settings come back and
      the video player's queue and library settings stay.
- [ ] The installer run twice, and over an older BK Video Player (PI) install: settings and the remote key are kept (a fresh install's key is `bkpi`).
- [ ] Update automatically (Settings › This Pi, on): publish a newer release, then restart the player — within ~3 minutes the Pi installs it by itself
      and restarts once (the note under the switch says "it updated itself to …"). With the switch off nothing is installed. With a song playing,
      a later daily look waits ("… is ready — it installs by itself when nothing is playing") and installs when it stops. No internet: the note says so.
- [ ] The TV's YouTube link and the audio player's YouTube music at once: the YouTube tool (yt-dlp) is downloaded once, into
      `/var/lib/bk-video-player/tools`, and both work.

## Audio player: song timing, folders, Timeline (1.2.0)
- [ ] Right-click a song › Play only part… 0:30: at 0:30 minus the fade it fades out and the next song starts; Loop one plays the part again.
- [ ] Wait after this song… 0:20: silence, the strip under the song counts down; Play now (and the main Play button) end it; a wait before a folder starts the folder.
- [ ] Stop after this song: the music stops when it ends and the next song is selected, ready for Play.
- [ ] Play at a specific time… (2 minutes ahead): the playing song fades out at that time and this one plays; the queue puts it in time order; × on its tag cancels.
- [ ] Several songs selected at once get the same timing; the tags (✂ ⌛ stop ⏰) are on the rows; the timing is still there after a restart and in a saved playlist.
- [ ] Drag a library folder into the queue: add as a folder (plays 4 songs, then the queue goes on; "3 of 20 played" counts up) and add all songs. Folder › Play for 3 minutes / until a time.
- [ ] Timeline window, side panel, the bar under the progress bar and the start times on the rows: the times are right on the Pi (its clock), also in 12-hour mode.
- [ ] Coming up: a schedule in the next hour shows; Skip and Undo work; the Play log and the Schedule log (Scheduler › History) fill up and survive a restart.
- [ ] The page on a phone: the side panel is hidden, the top bar and the menus fit.

## Audio player: scheduled songs' own volume, the sound card's volume (1.2.1)
- [ ] A schedule on the player's card with Volume 90, the slider left at 40: its songs play at 90 (the slider turns amber and shows 90); after them the music and the slider are at 40 again.
- [ ] Moving the slider during the scheduled songs changes only them; the schedule still says 90 in the editor afterwards.
- [ ] With a USB sound card chosen, turn its own volume down on the Pi (`amixer -c Device sset Speaker 40%`): within a minute, and at the next song, it is back at 100 % and `bk-player logs` says so; `sudo alsactl restore` after that leaves it at 100 %.
- [ ] After running the installer on Raspberry Pi OS Lite: a new SSH login no longer starts PipeWire (`systemctl --user status pipewire` says masked) and the card's volume stays at 100 %.
- [ ] `sudo bash install.sh --uninstall` turns PipeWire on again for logins.

## Audio player 1.3.0: the Recorder, Stop at…, announcements, operator lock and the rest
The Recorder needs a USB sound card with a mic / line input, other than the card the music plays on (on 192.168.20.17: a second USB card).
- [ ] Settings › Recording lists only the input card — never the card the music plays on; with no second card it says one is needed.
- [ ] Choosing the music's card in Settings › Sound output while recording from it is refused.
- [ ] A 2-minute recording in MP3, WAV and FLAC: the meters move, pause leaves a gap out, Stop and save gives a file that plays; the time by the clock counts.
- [ ] Markers (M key / the marker button): a WAV and an MP3 open in Adobe Audition with "Marker 01", "Marker 02" … at their places; a FLAC has its “… markers.csv”.
- [ ] Recording *Stop at…* in 2 minutes: it stops and saves by itself, with a toast.
- [ ] A recording schedule (in 2 minutes, for 2 minutes) starts and stops by itself; a schedule's time during a recording by hand adds a marker.
- [ ] Pull the power during a WAV recording: after the start the file is saved, its length is right and the markers are there.
- [ ] Recording and playing music at the same time for an hour: no clicks or gaps in either; the Pi's load stays low (`top`).
- [ ] Wait until a time of day / until the next set time after a song: silence until then, then the right song.
- [ ] Stop at… (both kinds, once and every day): the music fades out and stops at the time; a schedule after it still plays.
- [ ] A schedule with "fade out 30 s before": the music is silent at the time, and its song starts on the dot.
- [ ] The announcement button (and key A) lowers the music to the level chosen and brings it back; the phone's button too.
- [ ] Skip silence: a song with 10 s of silence at the start starts at once; the first time a song is measured nothing is heard late.
- [ ] Overlap warning: two schedules that run into each other are named; Save anyway saves.
- [ ] History › Export to Excel…: the month's file opens in Excel with the names in Telugu / Hindi correct.
- [ ] Operator lock: a PIN asked before Settings and the Scheduler on the page and the phone; playing, volume, Stop at… still free; `bk-player unlock` removes it.
- [ ] A large NAS library opens at once after a restart (the cached list), then updates.

## Audio player 1.3.1: Find a setting, Songs list lengths, queue tags, pre-listen
- [ ] Settings › "Find a setting…": "nas", "smb", "password", "startup" lead to the right rows; the Storage tabs' rows are found too; Esc clears, a second Esc closes.
- [ ] Show / hide › "Song lengths in the Songs list" on a NAS library of a few thousand songs: lengths come in for the rows on screen while scrolling; the queue's own
  lengths come first; music that is playing has no gaps meanwhile; after a restart the lengths read before are there at once.
- [ ] The queue in the Studio theme / with the folder line hidden: set time, wait, part and stop tags beside the names; the rows stay one height.
- [ ] Pre-listen on a phone: the boxed × closes it; "Add to queue" adds the song; on a narrow screen the two named buttons go to the next line together.

## Known limits of this first version
- Cut only: no cross-fade between items, and the next item is not preloaded (a short black moment between items is possible).
- A video's place after **Black** is kept by re-opening the file at that second (a stream link restarts).
- The video player has no Bluetooth, scheduler, NAS backup or saved playlists — they are the audio player's. The Companion module is the audio
  player's (it is not packed into this release).
- One shared yt-dlp download folder race: both players may fetch the YouTube tool the first time at once (not tried).
