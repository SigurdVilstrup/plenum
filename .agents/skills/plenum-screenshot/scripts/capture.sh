#!/bin/zsh
# Capture the real window (traffic lights included) and write site/board.jpg + the <img> size and cache-buster.
# Needs Screen Recording permission for the terminal running this.
REPO=$(cd "$(dirname "$0")/../../../.." && pwd)
SHOT=${PLENUM_SHOT_DIR:-$REPO/tmp/shot}
here=$(cd "$(dirname "$0")" && pwd)
PID=$(pgrep -f "Electron . --user-data-dir=$SHOT/userdata" | head -1)
[ -n "$PID" ] || { echo "demo app is not running (launch.sh)"; exit 1; }
[ -x "$SHOT/winid" ] || swiftc -O "$here/winid.swift" -o "$SHOT/winid" || exit 1
WID=$("$SHOT/winid" "$PID" | awk '{print $1}')
[ -n "$WID" ] || { echo "no window found for pid $PID"; exit 1; }
osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $PID) to true" >/dev/null 2>&1
sleep 2
screencapture -x -o -l"$WID" "$SHOT/raw.png" || exit 1
# Nudge off the 1px window-border highlight only. Do not carve deep into the chrome —
# a heavy crop clips the traffic lights and makes the CSS-rounded JPEG corners look fake.
# The page still rounds via border-radius on .shot img (JPEG has no alpha).
RW=$(sips -g pixelWidth "$SHOT/raw.png" | awk '/pixelWidth/{print $2}'); RH=$(sips -g pixelHeight "$SHOT/raw.png" | awk '/pixelHeight/{print $2}')
sips --cropToHeightWidth $((RH-2)) $((RW-2)) --cropOffset 1 1 "$SHOT/raw.png" --out "$SHOT/trim.png" >/dev/null
sips -Z 2800 "$SHOT/trim.png" --out "$SHOT/board.png" >/dev/null
sips -s format jpeg -s formatOptions 82 "$SHOT/board.png" --out "$REPO/site/board.jpg" >/dev/null
W=$(sips -g pixelWidth "$REPO/site/board.jpg" | awk '/pixelWidth/{print $2}')
H=$(sips -g pixelHeight "$REPO/site/board.jpg" | awk '/pixelHeight/{print $2}')
sed -i '' "s#/board.jpg?v=[^\"]*\" width=\"[0-9]*\" height=\"[0-9]*\"#/board.jpg?v=$(date +%Y%m%d%H%M)\" width=\"$W\" height=\"$H\"#" "$REPO/site/index.html"
echo "site/board.jpg ${W}x${H}"
