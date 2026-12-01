#!/bin/bash
# BK Video Player (PI) — installer (64-bit Raspberry Pi OS Lite, Pi 4 / Pi 5).
#
# One command on the Pi (once the release is published):
#   curl -fsSL https://github.com/<downloads-repo>/releases/latest/download/install.sh | sudo bash
# Or from a release file copied to the Pi:
#   sudo bash install.sh --from ./bk-video-player-pi-1.0.0.tar.gz
# Options:  --port 8081   --from FILE   --repo OWNER/NAME   --uninstall
# Running it again updates the player and keeps the settings, queue, playlists and library.
set -euo pipefail

REPO="${BKP_REPO:-bksrinivasvizag/BK-Video-Player-Pi-Releases}"
PORT=""
FROM=""
UNINSTALL=0
APP=/opt/bk-video-player
DATA=/var/lib/bk-video-player
MUSIC=/srv/pi-video
PLAYER_USER=bkplayer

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
  say "Removing BK Video Player (PI) (your music, NAS files and pendrives are not touched)"
  systemctl disable --now bk-video-player.service 2>/dev/null || true
  for u in /etc/systemd/system/mnt-bk\\x2dnas-*.automount; do [ -e "$u" ] && systemctl disable --now "$(basename "$u")" 2>/dev/null; done
  rm -f /etc/systemd/system/bk-video-player.service /etc/systemd/system/mnt-bk\\x2dnas-*.mount /etc/systemd/system/mnt-bk\\x2dnas-*.automount
  rm -f /etc/udev/rules.d/99-bk-video-player-usb.rules /etc/sudoers.d/bk-video-player /usr/local/bin/bk-player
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
  fonts-dejavu-core fonts-lohit-deva fonts-lohit-telu
# (fonts: the TV start screen's text in English, Hindi, Telugu)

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
say "Installing BK Video Player (PI)"
TMP=$(mktemp -d)
if [ -z "$FROM" ]; then
  # the release file and its checksum from the public downloads repository
  curl -fsSL -o "$TMP/SHA256SUMS" "https://github.com/$REPO/releases/latest/download/SHA256SUMS" || fail "could not reach the downloads page (github.com/$REPO)"
  FILE=$(awk '{print $2}' "$TMP/SHA256SUMS" | grep -E '^bk-video-player-pi-[0-9.]+\.tar\.gz$' | head -n1)
  [ -n "$FILE" ] || fail "the release has no player file"
  curl -fsSL -o "$TMP/$FILE" "https://github.com/$REPO/releases/latest/download/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHA256SUMS | sha256sum -c --quiet -) || fail "the download was damaged"
  FROM="$TMP/$FILE"
fi
[ -f "$FROM" ] || fail "file not found: $FROM"
mkdir -p "$TMP/x"
tar -xzf "$FROM" -C "$TMP/x" --strip-components=1 --no-same-owner
[ -f "$TMP/x/server/index.js" ] || fail "that file is not a BK Video Player (PI) release"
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
install -d -o "$PLAYER_USER" -g "$PLAYER_USER" -m 0755 "$DATA" "$MUSIC"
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

# ---------------- service ----------------
say "Starting the player (it also starts by itself after every power-on)"
printf 'BKP_PORT=%s\n' "$PORT" > /etc/default/bk-video-player
install -m 0644 "$D/bk-video-player.service" /etc/systemd/system/bk-video-player.service
systemctl daemon-reload
systemctl enable bk-video-player.service >/dev/null
systemctl restart bk-video-player.service
for _ in $(seq 1 30); do [ -f "$DATA/config.json" ] && break; sleep 1; done

LINK=$(sudo -u "$PLAYER_USER" BKP_DATA="$DATA" "$NODE_DIR/bin/node" "$APP/current/server/index.js" --print-link --port "$PORT")
say "Done — BK Video Player (PI) $VER is running"
echo "Open this on a phone, tablet or PC on the same network:"
echo
echo "   $LINK"
echo "   (the TV screen and Settings › Phone and tablet show it too)"
echo
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 "$LINK" || true
echo "Show the link again any time with:  bk-player link"
