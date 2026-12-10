#!/bin/bash
# BK (Pi) Player — installer (audio player + video player / TV screen) (64-bit Raspberry Pi OS Lite, Pi 4 / Pi 5).
#
# One command on the Pi (once the release is published):
#   curl -fsSL https://github.com/<downloads-repo>/releases/latest/download/install.sh | sudo bash
# Or from a release file copied to the Pi:
#   sudo bash install.sh --from ./bk-pi-player-1.2.1.tar.gz
# Options:  --port 8081   --from FILE   --repo OWNER/NAME   --uninstall
# Running it again updates the player and keeps the settings, queue, playlists and library.
set -euo pipefail

REPO="${BKP_REPO:-bksrinivasvizag/BK-Pi-Player-Releases}"
PORT=""
FROM=""
UNINSTALL=0
APP=/opt/bk-video-player
DATA=/var/lib/bk-video-player
MUSIC=/srv/pi-video          # the video player's videos and pictures (and the TV screen's folders: /srv/pi-video/TV)
AUDIO=/srv/pi-audio          # the audio player's music library (used when the profile has the audio player on)
PLAYER_USER=bkplayer
# the login users' own sound services (see "sound cards" below)
PW_UNITS="pipewire.socket pipewire.service pipewire-pulse.socket pipewire-pulse.service wireplumber.service filter-chain.service"

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --from) FROM="$(readlink -f "$2")"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

say()  { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run it with sudo"

if [ "$UNINSTALL" = 1 ]; then
  say "Removing BK (Pi) Player (your music, NAS files and pendrives are not touched)"
  systemctl disable --now bk-video-player.service 2>/dev/null || true
  for u in /etc/systemd/system/mnt-bk\\x2dnas-*.automount; do [ -e "$u" ] && systemctl disable --now "$(basename "$u")" 2>/dev/null; done
  rm -f /etc/systemd/system/bk-video-player.service /etc/systemd/system/bk-bt-agent.service /etc/systemd/system/bluealsa.service.d/bk-codecs.conf /etc/systemd/system/mnt-bk\\x2dnas-*.mount /etc/systemd/system/mnt-bk\\x2dnas-*.automount
  rm -f /etc/udev/rules.d/99-bk-video-player-usb.rules /etc/sudoers.d/bk-video-player /usr/local/bin/bk-player
  # PipeWire for logins is back on, if this installer switched it off
  # shellcheck disable=SC2086
  if [ -f /etc/bk-video-player/pipewire-off ]; then systemctl --global unmask $PW_UNITS >/dev/null 2>&1 || true; fi
  rm -rf /usr/lib/bk-video-player "$APP" /etc/bk-video-player
  systemctl daemon-reload; udevadm control --reload || true
  echo "Removed. Settings and playlists are still in $DATA (delete that folder to remove them too)."
  exit 0
fi

# ---------------- checks ----------------
ARCH=$(uname -m)
[ "$ARCH" = aarch64 ] || fail "this needs 64-bit Raspberry Pi OS (this system is $ARCH). Install 'Raspberry Pi OS Lite (64-bit)' with Raspberry Pi Imager."
. /etc/os-release
case "${ID:-}${ID_LIKE:-}" in *debian*) ;; *) fail "this needs Raspberry Pi OS (Debian)";; esac
MODEL=$(tr -d '\0' < /proc/device-tree/model 2>/dev/null || echo "unknown")
echo "Raspberry Pi: $MODEL — $PRETTY_NAME"
if [ -z "$PORT" ]; then PORT=$(sed -n 's/^BKP_PORT=//p' /etc/default/bk-video-player 2>/dev/null || true); fi
PORT="${PORT:-8081}"
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || fail "--port must be a number"
if [ "$PORT" = 8000 ]; then fail "port 8000 is Bitfocus Companion's — choose another, for example --port 8081"; fi
if ss -ltnH "sport = :$PORT" 2>/dev/null | grep -q . && ! systemctl is-active --quiet bk-video-player; then
  fail "port $PORT is already used by another program — run again with --port 8090 (or another free number)"
fi

# ---------------- programs ----------------
say "Installing what the player needs (mpv, ffmpeg, NAS and pendrive tools)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends mpv ffmpeg alsa-utils ca-certificates curl xz-utils tar \
  avahi-daemon avahi-utils cifs-utils nfs-common smbclient exfatprogs ntfs-3g qrencode \
  rsync fdisk dosfstools e2fsprogs util-linux \
  fonts-dejavu-core fonts-lohit-deva fonts-lohit-telu \
  bluez bluez-alsa-utils libasound2-plugin-bluez bluez-tools \
  dnsmasq-base
# (fonts: the TV start screen's text in English, Hindi, Telugu; bluez*: Bluetooth speakers, and phones playing
#  through the Pi — Settings › Bluetooth, audio player; dnsmasq-base: NetworkManager gives the phones that join the
#  Pi's own Wi-Fi network their addresses with it — Settings › Network › Phone hotspot)

# ---------------- Node.js (its own copy: Companion's Node is never touched) ----------------
NODE_DIR="$APP/node"
mkdir -p "$APP"
if [ ! -x "$NODE_DIR/bin/node" ] || ! "$NODE_DIR/bin/node" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)'; then
  say "Getting Node.js 22 for the player"
  BASE=https://nodejs.org/dist/latest-v22.x
  SUMS=$(curl -fsSL "$BASE/SHASUMS256.txt")
  FILE=$(printf '%s\n' "$SUMS" | awk '{print $2}' | grep -E '^node-v22\.[0-9.]+-linux-arm64\.tar\.xz$' | head -n1)
  [ -n "$FILE" ] || fail "could not find Node.js 22 for arm64"
  TMP=$(mktemp -d)
  curl -fsSL -o "$TMP/$FILE" "$BASE/$FILE"
  (cd "$TMP" && printf '%s\n' "$SUMS" | grep " $FILE\$" | sha256sum -c --quiet -) || fail "the Node.js download was damaged"
  rm -rf "$NODE_DIR.new"; mkdir -p "$NODE_DIR.new"
  tar -xJf "$TMP/$FILE" -C "$NODE_DIR.new" --strip-components=1
  rm -rf "$NODE_DIR"; mv "$NODE_DIR.new" "$NODE_DIR"; rm -rf "$TMP"
fi
echo "Node.js $("$NODE_DIR/bin/node" --version)"

# ---------------- the player ----------------
say "Installing BK (Pi) Player"
TMP=$(mktemp -d)
if [ -z "$FROM" ]; then
  # the release file and its checksum from the public downloads repository
  curl -fsSL -o "$TMP/SHA256SUMS" "https://github.com/$REPO/releases/latest/download/SHA256SUMS" || fail "could not reach the downloads page (github.com/$REPO)"
  FILE=$(awk '{print $2}' "$TMP/SHA256SUMS" | grep -E '^(bk-pi-player|bk-video-player-pi)-[0-9.]+\.tar\.gz$' | head -n1)     # (a release made before the rename has the old file name)
  [ -n "$FILE" ] || fail "the release has no player file"
  curl -fsSL -o "$TMP/$FILE" "https://github.com/$REPO/releases/latest/download/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHA256SUMS | sha256sum -c --quiet -) || fail "the download was damaged"
  FROM="$TMP/$FILE"
fi
[ -f "$FROM" ] || fail "file not found: $FROM"
mkdir -p "$TMP/x"
tar -xzf "$FROM" -C "$TMP/x" --strip-components=1 --no-same-owner
[ -f "$TMP/x/server/index.js" ] || fail "that file is not a BK (Pi) Player release"
VER=$("$NODE_DIR/bin/node" -p "require('$TMP/x/package.json').version")
mkdir -p "$APP/versions"
rm -rf "$APP/versions/$VER"; mv "$TMP/x" "$APP/versions/$VER"
chown -R root:root "$APP/versions/$VER"; chmod -R go-w "$APP/versions/$VER"
ln -sfn "versions/$VER" "$APP/current.new" && mv -T "$APP/current.new" "$APP/current"
rm -rf "$TMP"
D="$APP/current/deploy"

# ---------------- user, folders, rights ----------------
say "Setting up the player's user and folders"
if ! id "$PLAYER_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin --user-group "$PLAYER_USER"
fi
usermod -aG audio "$PLAYER_USER"
usermod -aG video "$PLAYER_USER"        # the TV screen: a picture on the HDMI port (Settings › TV screen)
getent group plugdev >/dev/null && usermod -aG plugdev "$PLAYER_USER" || true
# the Pi's music folder used to be /srv/bk-music: move it, and the paths saved in the settings, queue,
# favourites and playlists (the player is stopped first, so it saves its settings before they are changed)
if [ -d /srv/bk-music ] && [ ! -e "$MUSIC" ]; then
  say "Renaming the Pi's music folder /srv/bk-music to $MUSIC"
  systemctl stop bk-video-player.service 2>/dev/null || true
  mv /srv/bk-music "$MUSIC"
  for f in "$DATA"/*.json "$DATA"/playlists/*.json; do [ -f "$f" ] && sed -i 's#/srv/bk-music#/srv/pi-video#g' "$f"; done
fi
install -d -o "$PLAYER_USER" -g "$PLAYER_USER" -m 0755 "$DATA" "$MUSIC" "$AUDIO"      # /srv/pi-audio: the audio library (added to it by default)
install -d -m 0755 /media/bk /mnt/bk-nas /usr/lib/bk-video-player
install -d -m 0700 /etc/bk-video-player /etc/bk-video-player/nas
install -m 0755 "$D/bk-helper" /usr/lib/bk-video-player/bk-helper
install -m 0755 "$D/bk-player" /usr/local/bin/bk-player
install -m 0440 "$D/sudoers-bk-video-player" /etc/sudoers.d/bk-video-player.new
visudo -cf /etc/sudoers.d/bk-video-player.new >/dev/null && mv /etc/sudoers.d/bk-video-player.new /etc/sudoers.d/bk-video-player || fail "sudoers check failed"
install -m 0644 "$D/99-bk-video-player-usb.rules" /etc/udev/rules.d/99-bk-video-player-usb.rules
udevadm control --reload
# pendrives that are plugged in already
for dev in $(lsblk -rpno NAME,TRAN,TYPE | awk '$2=="usb"{print $1}'); do
  for part in $(lsblk -rpno NAME "$dev"); do
    [ "$(blkid -o value -s TYPE "$part" 2>/dev/null)" ] && /usr/lib/bk-video-player/bk-helper usb-add "$part" || true
  done
done

# ---------------- sound cards: nothing else turns their volume down ----------------
# A login (SSH, a drive mounted over SFTP) starts the login user's own PipeWire / WirePlumber, and WirePlumber puts a
# USB sound card's own volume at 40 % (−22.5 dB): everything plays very quiet from then on. (The player turns the card
# back to full before every song and once a minute, but a song that is playing would go quiet for a moment.) Nothing
# here uses them — the player talks to ALSA itself, Bluetooth is BlueALSA — so they are switched off for every login.
# Only on a Pi without a desktop (Raspberry Pi OS Lite); a desktop needs them for its own sound. (bk-helper pipewire-off)
# To turn them on again:  sudo systemctl --global unmask <the names in PW_UNITS>   (and log in again)
say "Keeping the sound cards' volume for the player"
case "$(/usr/lib/bk-video-player/bk-helper pipewire-off 2>/dev/null || true)" in
  off)     echo "PipeWire is switched off for logins: nothing else on the Pi changes a sound card's own volume." ;;
  desktop) echo "Note: a desktop runs on this Pi, so PipeWire stays on. It may turn a sound card's own volume down; the player turns it up again before every song." ;;
  *)       echo "Note: PipeWire could not be switched off. It may turn a sound card's own volume down; the player turns it up again before every song." ;;
esac

# ---------------- Bluetooth (Settings › Bluetooth; it stays off until it is turned on there) ----------------
# BlueALSA carries the sound both ways (bluealsa: speakers and phones). Its own "play every phone" service is
# not used: the player starts that itself, after pausing the music and letting go of its sound card.
# bk-bt-agent lets phones and speakers pair without a code (new phones only while "Let a new phone pair" is on).
# The Pi shows itself as a speaker to phones (Class: audio, loudspeaker).
if [ -d /etc/bluetooth ]; then
  say "Setting up Bluetooth sound"
  BT_CONF=0; BT_UNIT=0
  if [ -f /etc/bluetooth/main.conf ] && ! grep -qE '^\s*Class\s*=' /etc/bluetooth/main.conf; then
    sed -i '0,/^\[General\]/s//[General]\nClass = 0x200414/' /etc/bluetooth/main.conf; BT_CONF=1
  fi
  systemctl disable --now bluealsa-aplay.service >/dev/null 2>&1 || true
  systemctl mask bluealsa-aplay.service >/dev/null 2>&1 || true
  if ! cmp -s "$D/bk-bt-agent.service" /etc/systemd/system/bk-bt-agent.service; then
    install -m 0644 "$D/bk-bt-agent.service" /etc/systemd/system/bk-bt-agent.service; BT_UNIT=1
  fi
  # better codecs: aptX, aptX HD, LDAC as well as SBC (BlueALSA's own default is SBC only) — only the ones this
  # BlueALSA has (Debian 12's has SBC and LDAC, Debian 13's all of them): it does not start with one it lacks
  BT_CODECS=0
  BT_HAS=$(bluealsa --help 2>&1 | sed -n '/Available BT audio codecs/,/^$/p' || true)
  BT_WANT="-c SBC"
  for c in aptX aptX-HD LDAC; do
    printf '%s\n' "$BT_HAS" | grep -qE "(^|[[:space:],:])$c(,|[[:space:]]|\$)" && BT_WANT="$BT_WANT -c $c"
  done
  case "$BT_WANT" in *LDAC*) BT_WANT="$BT_WANT --ldac-abr --ldac-quality=high" ;; esac
  BT_NEW=$(mktemp)
  sed "s|^ExecStart=/usr/bin/bluealsa .*|ExecStart=/usr/bin/bluealsa -S -p a2dp-source -p a2dp-sink $BT_WANT|" "$D/bluealsa-codecs.conf" > "$BT_NEW"
  if ! cmp -s "$BT_NEW" /etc/systemd/system/bluealsa.service.d/bk-codecs.conf; then
    install -d -m 0755 /etc/systemd/system/bluealsa.service.d
    install -m 0644 "$BT_NEW" /etc/systemd/system/bluealsa.service.d/bk-codecs.conf; BT_CODECS=1
  fi
  rm -f "$BT_NEW"
  echo "Bluetooth codecs: ${BT_WANT//-c /}" | sed 's/ --ldac.*//'
  systemctl daemon-reload
  systemctl enable bluealsa.service bk-bt-agent.service >/dev/null 2>&1 || true
  # restarted only when something changed (a restart drops Bluetooth speakers and phones for a moment)
  if [ "$BT_CONF" = 1 ]; then timeout 60 systemctl restart bluetooth.service >/dev/null 2>&1 || true; fi
  if [ "$BT_CODECS" = 1 ]; then timeout 30 systemctl restart bluealsa.service >/dev/null 2>&1 || true; fi
  timeout 30 systemctl start bluealsa.service >/dev/null 2>&1 || true
  # it still did not start: SBC only (speakers and phones both ways, as BlueALSA's own settings)
  if [ "$BT_CODECS" = 1 ] && ! systemctl is-active --quiet bluealsa.service; then
    echo "Note: BlueALSA did not start with ${BT_WANT//-c /} — using SBC only"
    sed -i "s|^ExecStart=/usr/bin/bluealsa .*|ExecStart=/usr/bin/bluealsa -S -p a2dp-source -p a2dp-sink -c SBC|" /etc/systemd/system/bluealsa.service.d/bk-codecs.conf
    systemctl daemon-reload
    timeout 30 systemctl restart bluealsa.service >/dev/null 2>&1 || true
  fi
  if [ "$BT_UNIT" = 1 ]; then timeout 30 systemctl restart bk-bt-agent.service >/dev/null 2>&1 || true
  else timeout 30 systemctl start bk-bt-agent.service >/dev/null 2>&1 || true; fi
fi

# ---------------- service ----------------
say "Starting the player (it also starts by itself after every power-on)"
printf 'BKP_PORT=%s\n' "$PORT" > /etc/default/bk-video-player
install -m 0644 "$D/bk-video-player.service" /etc/systemd/system/bk-video-player.service
systemctl daemon-reload
systemctl enable bk-video-player.service >/dev/null
systemctl restart bk-video-player.service
for _ in $(seq 1 30); do [ -f "$DATA/config.json" ] && break; sleep 1; done

LINK=$(sudo -u "$PLAYER_USER" BKP_DATA="$DATA" "$NODE_DIR/bin/node" "$APP/current/server/index.js" --print-link --port "$PORT")
say "Done — BK (Pi) Player $VER is running"
echo "Open this on a phone, tablet or PC on the same network:"
echo
echo "   $LINK"
echo "   (the TV screen and Settings › Phone and tablet show it too; the audio player is at /audio/ on the same address)"
echo
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 "$LINK" || true
echo "Show the link again any time with:  bk-player link"
