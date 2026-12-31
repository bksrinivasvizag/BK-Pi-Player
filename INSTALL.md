# Installing BK (Pi) Player on a new Raspberry Pi

## 1. The SD card

1. Use **Raspberry Pi Imager**. Choose **Raspberry Pi OS Lite (64-bit)**.
2. In the settings (gear) set: a host name (e.g. `video-pi`), a user and password, **enable SSH**, and — for Wi-Fi — the
   network name, password and country. A network cable is better.
3. Write the card, put it in the Pi, connect **the TV on the HDMI port next to the power socket (HDMI0)** — or HDMI1 and
   choose it later in Settings › TV screen — and switch on.

## 2. Install

On a PC on the same network, open a terminal and log in: `ssh <user>@<host>.local` (or the Pi's address).

Once a release is published on the downloads page:

```bash
curl -fsSL https://github.com/bksrinivasvizag/BK-Pi-Player-Releases/releases/latest/download/install.sh | sudo bash
```

Without internet access to GitHub, copy the two release files (`install.sh` and `bk-pi-player-<version>.tar.gz`) to
the Pi (`scp`) and run:

```bash
sudo bash install.sh --from ./bk-pi-player-1.7.2.tar.gz
```

Options: `--port 8081` (any free port except Bitfocus Companion's 8000), `--uninstall` (your videos, pictures, NAS files and
pendrives are not touched).

**What the installer does**

1. Installs mpv, ffmpeg, the NAS tools (SMB, NFS), the pendrive tools and fonts for the start screen.
2. Installs its own Node.js 22 in `/opt/bk-video-player/node` (nothing else on the Pi is touched).
3. Creates the user `bkplayer` (in the `video` group: it may use the HDMI port; and `audio`: the TV's sound).
4. Sets up the service `bk-video-player`: it starts on every power-on and restarts by itself if it stops.
5. Sets up pendrive auto-mount and the small helper script that may mount NAS shares, install updates, set Wi-Fi / network
   / clock and restart the Pi. That helper is the only thing the player may run as root.
6. Prints the link and a QR code.

Running the installer again updates the player and keeps everything (settings, queue, library, downloads).

## 3. First start

1. The TV shows the **start screen** for a minute: the Pi's address and two QR codes. Scan the first with a phone — it opens
   the phone remote. (Or open the link the installer printed, like `http://192.168.1.50:8081/?k=bkpi`.)
2. **Settings › TV screen:** check that the HDMI port is found and choose the picture size (fit / fill / stretch), and
   rotation for a vertical TV. **Sound:** "The TV (through the HDMI cable)" is the default.
3. **Settings › Library folders:** add folders from the Pi, a pendrive or a NAS. Videos you upload from the browser go
   to "Videos on the Pi" (`/srv/pi-video`).
4. **Settings › Phone and tablet:** change the remote key `bkpi` to your own (it is the key of both players).
5. **Settings › What this Pi does:** choose Audio Player, Audio Player + Display, Video player, Video player + Display
   (the default) or Audio Player + Video player (both players; the TV shows only the video player's queue — play the music
   on a USB sound card so a video's sound is not muted while a song plays). The audio player is at `/audio/`; its music folder is `/srv/pi-audio`.
   To be something else at set times (say the video player from 16:30 until 21:30), add them under *Timed changes* there.
6. Add something to the queue and press Play.

Give the Pi a fixed address in your router ("DHCP reservation"), or use Settings › Network, so the links and QR codes
never change.

No router (a hall, a trip)? Settings › Network › **Phone hotspot** makes the Pi's own Wi-Fi network: save a name and a password,
turn it on, and a phone joins it (scan the join QR code) and opens the player at `http://10.42.0.1:<port>/phone/?k=<key>`. The Pi's
normal Wi-Fi is off while it is on (one radio) — with no cable, YouTube, updates and a NAS on Wi-Fi wait until it is turned off.
With a **second Wi-Fi adapter** (a USB one) plugged in, the card lets you choose which adapter makes the hotspot: on its own adapter the Pi's
normal Wi-Fi stays on while the hotspot runs (the phones that join it reach the player, as before).
Choose an adapter that can make a hotspot (the list greys out the ones that cannot); the Pi remembers the adapter by its hardware address.

## Updating, moving, problems

- **Update:** the Pi updates itself — a few minutes after it starts, then every day, it looks for a newer release and installs it (the player restarts for a moment). Switch it off with Settings › This Pi › Update automatically; then use Check for updates, or run the install command again.
- **Moving to a new Pi:** install, stop the player (`sudo systemctl stop bk-video-player`), then copy
  `/var/lib/bk-video-player`, `/srv/pi-video` and `/srv/pi-audio` from the old one, with `sudo` (only the player's own user
  can read the settings: the remote key is in them). Then `sudo chown bkplayer: /var/lib/bk-video-player/config.json*` and
  `sudo systemctl start bk-video-player`.
- **On the Pi:** `bk-player status`, `bk-player logs` (what the player is doing), `bk-player link`, `bk-player restart`.
- **The TV stays black:** `bk-player logs` shows mpv's words. Typical: no TV connected or switched off (the player looks
  again every 10 seconds); a desktop is running on the Pi (use Raspberry Pi OS **Lite**); the installer was not run (the
  `bkplayer` user must be in the `video` group — run it again).
- **YouTube does not play:** the YouTube tool (yt-dlp) is fetched the first time and updated daily; it needs internet.
  Settings › YouTube › Update forces it.
- **Audio player and video player:** they are one app (one install, port, key and TV screen). Pick what the Pi does in
  Settings › What this Pi does (only one of the two players is active at a time); "Audio Player" leaves the HDMI port empty. A Pi that has the older separate "BK Audio
  Player" installed: back up its settings, uninstall it, install this one with `--port 8080` (its port) and choose "Audio
  Player"; `/srv/pi-audio` is the same folder. Its settings go back with Settings › Backup › Restore (a backup file of the old
  player). With the video player off, the old addresses (`/api/…`) reach the audio player, so the "BK: Audio Player" Companion
  module and Stream Deck / HTTP buttons keep working unchanged.
- **Songs suddenly very quiet (a USB sound card):** the card has its own volume, which something else on the Pi can turn
  down — a login (SSH, a drive mounted over SFTP) starts PipeWire, which puts a USB card at 40 %. The player turns the
  card back to full before every song and once a minute (`bk-player logs` says when it had to), and saves that so the card
  is at full after a power-on. The installer also switches PipeWire off for logins on a Pi without a desktop; a Pi that
  only updated itself gets that when the install command is run again. To turn PipeWire on again:
  `sudo systemctl --global unmask pipewire.socket pipewire.service pipewire-pulse.socket pipewire-pulse.service wireplumber.service filter-chain.service`
  (uninstalling does it too).
- **The Recorder (audio player, 1.3.0) lists no input:** it records only from a sound card *other than* the one the music
  plays on, and only from a card with an input (a microphone or line in). The Pi's own headphone socket and HDMI have no
  input, so plug in a **USB sound card with a mic / line input** — a second one if the music already plays on a USB card —
  then choose it in Settings › Recording. `bk-player cards` lists the cards the Pi sees; `arecord -l` the ones with an input.
  Recordings go to `/srv/pi-audio/Recordings` unless another folder is chosen; a recording does not start with less than
  200 MB free.
- **Forgot a PIN:** `bk-player unlock` removes both PIN locks — Settings › What this Pi does and the audio player's
  operator lock (Settings and the Scheduler).
- **Bluetooth:** the installer adds BlueALSA and a pairing agent; they do nothing until Settings › Bluetooth is turned on
  (audio player). Nothing about Bluetooth has been tried on a real Pi in this merged version — see PI-TESTING.md.
