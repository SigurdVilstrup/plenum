#!/bin/zsh
# Launch Plenum against the demo profile (own HOME + userData). CDP on :9333. Blocks; run in the background.
REPO=$(cd "$(dirname "$0")/../../../.." && pwd)
SHOT=${PLENUM_SHOT_DIR:-$REPO/tmp/shot}
cd "$REPO" || exit 1
npm run build >/dev/null || exit 1
export HOME=$SHOT/home PLENUM_DISABLE_AUTO_UPDATE=1
exec node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --user-data-dir="$SHOT/userdata" --remote-debugging-port=9333
