#!/bin/bash
# BK (Pi) Player — long test run on the Pi. Every 10 minutes for 24 hours it writes one line to
# ~/bk-soak/soak.csv: temperature, power/throttling, fan, load, free memory, the memory of the player
# (node + mpv) and of Companion, what is playing, and how often a live stream had to reconnect.
#   start:   nohup setsid bash soak-test.sh >/dev/null 2>&1 &
#   report:  bash soak-test.sh report
DIR="$HOME/bk-soak"; CSV="$DIR/soak.csv"; mkdir -p "$DIR"
# (only the player's own user can read its settings: read with sudo)
KEY=$(sudo -n cat /var/lib/bk-video-player/config.json 2>/dev/null | python3 -c "import json,sys;print(json.load(sys.stdin)['remote']['key'])" 2>/dev/null)
PORT=$(sed -n 's/^BKP_PORT=//p' /etc/default/bk-video-player 2>/dev/null); PORT=${PORT:-8081}

if [ "${1:-}" = report ]; then
  [ -f "$CSV" ] || { echo "No test run yet."; exit 0; }
  python3 - "$CSV" <<'EOF'
import csv, sys
rows = list(csv.DictReader(open(sys.argv[1])))
if not rows: print('No readings yet.'); sys.exit()
f = lambda k: [float(r[k]) for r in rows if r[k] not in ('', 'None')]
first, last = rows[0], rows[-1]
print(f"{len(rows)} readings, {first['time']} → {last['time']}")
for k, unit in [('temp_c', '°C'), ('fan_rpm', 'rpm'), ('load1', ''), ('mem_free_mb', 'MB'), ('player_node_mb', 'MB'), ('player_mpv_mb', 'MB'), ('companion_mb', 'MB')]:
    v = f(k)
    if v: print(f"  {k:16s} first {v[0]:8.1f}  last {v[-1]:8.1f}  min {min(v):8.1f}  max {max(v):8.1f} {unit}")
bad = sorted({r['throttled'] for r in rows} - {'0x0'})
print('  power/heat problems:', ', '.join(bad) if bad else 'none (0x0 all the time)')
print('  not playing in', sum(1 for r in rows if r['playing'] != 'True'), 'of', len(rows), 'readings')
print('  live-stream reconnects in the log:', last['live_reconnects'], '| live stream ended:', last['live_ended'])
print('  player restarts:', len({r['player_pid'] for r in rows}) - 1, '| Pi reboots:', sum(1 for a, b in zip(rows, rows[1:]) if float(b['uptime_s']) < float(a['uptime_s'])))
EOF
  exit 0
fi

START=$(date '+%Y-%m-%d %H:%M:%S')
echo "time,uptime_s,temp_c,throttled,fan_rpm,load1,mem_free_mb,player_pid,player_node_mb,player_mpv_mb,companion_mb,playing,live,title,live_reconnects,live_ended" > "$CSV"
for i in $(seq 1 145); do
  temp=$(vcgencmd measure_temp | grep -o '[0-9.]*')
  thr=$(vcgencmd get_throttled | cut -d= -f2)
  fan=$(cat /sys/devices/platform/cooling_fan/hwmon/hwmon*/fan1_input 2>/dev/null | head -1)
  load=$(cut -d' ' -f1 /proc/loadavg)
  free=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
  ppid=$(systemctl show -p MainPID --value bk-video-player)
  node=$(ps -o rss= -p "$ppid" 2>/dev/null | awk '{print int($1/1024)}')
  mpv=$(ps -o rss= --ppid "$ppid" 2>/dev/null | awk '{s+=$1} END {print int(s/1024)}')
  comp=$(ps -o rss= -u companion 2>/dev/null | awk '{s+=$1} END {print int(s/1024)}')
  st=$(curl -s -m 5 "http://127.0.0.1:$PORT/api/status?k=$KEY" | python3 -c "import json,sys
try:
  s=json.load(sys.stdin); print(s.get('playing'), s.get('live'), (s.get('title') or '').replace(',', ' ')[:60], sep=',')
except Exception: print('None,None,player not answering')")
  rec=$(journalctl -u bk-video-player --since "$START" --no-pager -o cat 2>/dev/null | grep -c 'live:.*reconnecting')
  end=$(journalctl -u bk-video-player --since "$START" --no-pager -o cat 2>/dev/null | grep -c 'live: ended')
  echo "$(date '+%Y-%m-%d %H:%M'),$(cut -d. -f1 /proc/uptime),$temp,$thr,$fan,$load,$free,$ppid,$node,$mpv,$comp,$st,$rec,$end" >> "$CSV"
  sleep 600
done
