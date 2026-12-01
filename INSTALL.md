# Installing BK Video Player (PI) on a new Raspberry Pi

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
curl -fsSL https://github.com/bksrinivasvizag/BK-Video-Player-Pi-Releases/releases/latest/download/install.sh | sudo bash
```

Without internet access to GitHub, copy the two release files (`install.sh` and `bk-video-player-pi-<version>.tar.gz`) to
the Pi (`scp`) and run:

```bash
sudo bash install.sh --from ./bk-video-player-pi-1.0.0.tar.gz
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
   the phone remote. (Or open the link the installer printed, like `http://192.168.1.50:8081/?k=videopi`.)
2. **Settings › TV screen:** check that the HDMI port is found and choose the picture size (fit / fill / stretch), and
   rotation for a vertical TV. **Sound:** "The TV (through the HDMI cable)" is the default.
3. **Settings › Library folders:** add folders from the Pi, a pendrive or a NAS. Videos you upload from the browser go
   to "Videos on the Pi" (`/srv/pi-video`).
4. **Settings › Phone and tablet:** change the remote key `videopi` to your own.
5. Add something to the queue and press Play.

Give the Pi a fixed address in your router ("DHCP reservation"), or use Settings › Network, so the links and QR codes
never change.

## Updating, moving, problems

- **Update:** Settings › This Pi › Check for updates, or run the install command again.
- **Moving to a new Pi:** install, then copy `/var/lib/bk-video-player` and `/srv/pi-video` from the old one.
- **On the Pi:** `bk-player status`, `bk-player logs` (what the player is doing), `bk-player link`, `bk-player restart`.
- **The TV stays black:** `bk-player logs` shows mpv's words. Typical: no TV connected or switched off (the player looks
  again every 10 seconds); a desktop is running on the Pi (use Raspberry Pi OS **Lite**); the installer was not run (the
  `bkplayer` user must be in the `video` group — run it again).
- **YouTube does not play:** the YouTube tool (yt-dlp) is fetched the first time and updated daily; it needs internet.
  Settings › YouTube › Update forces it.
- **Both the audio player and the video player on one Pi:** only one program can draw on an HDMI port — switch off the
  TV screen in the audio player's Settings, or put them on different ports.
