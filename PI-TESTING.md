# What still has to be tried on a real Pi

The automated tests (`npm test`) use a pretend screen: they check the queue rules, the requests, the TV screen's choices
and the pages' data. **Nothing in this project has run on a Raspberry Pi yet** — the TV screen engine itself is the one the
BK Audio Player already uses on a Pi (mpv on DRM/KMS), but the queue's controls on top of it are new. Please try:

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

## YouTube
- [ ] Paste 3 links (one a playlist): the list shows pictures and titles; Stream one, Download one (1080p) — the download
      shows its progress in the queue and plays when saved; the saved file is under `/srv/pi-video/YouTube`.
- [ ] A live stream plays (Stream only); Download is refused for it.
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
- [ ] Power cut during playback: after the power-on the queue is still there (it does **not** start playing by itself).

## Known limits of this first version
- Cut only: no cross-fade between items, and the next item is not preloaded (a short black moment between items is possible).
- A video's place after **Black** is kept by re-opening the file at that second (a stream link restarts).
- No Bluetooth, scheduler, NAS backup, saved playlists or Companion module (these are in the audio player).
