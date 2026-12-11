#!/bin/zsh
# Record several guide loops in ONE app session (the app dies with the shell that launched it).
#   record-all.sh [--fresh] clip [clip...]
# --fresh rebuilds the demo (setup.mjs) first; needed for stacks-pick, which must see the Start guide.
# scene.mjs runs after stacks-pick (or first, if stacks-pick isn't in the list). The app is stopped at the end.
cd "$(dirname "$0")/../../../.." || exit 1
S=.agents/skills/plenum-screenshot/scripts
SHOT=${PLENUM_SHOT_DIR:-$PWD/tmp/shot}
cdp() { curl -sf http://127.0.0.1:9333/json/version >/dev/null; }

fresh=0
[[ $1 == --fresh ]] && { fresh=1; shift; }
(( $# )) || { echo "usage: record-all.sh [--fresh] clip..."; exit 2; }

pkill -f "user-data-dir=$SHOT/userdata" 2>/dev/null; sleep 2
if (( fresh )); then
  echo "== setup"; node $S/setup.mjs > $SHOT/setup.log 2>&1 || { tail -20 $SHOT/setup.log; exit 1; }
fi
echo "== launch"; $S/launch.sh > $SHOT/app.log 2>&1 &
for i in {1..90}; do cdp && break; sleep 1; done
cdp || { echo "no CDP on :9333 (see $SHOT/app.log)"; exit 1; }
sleep 6

staged=0
stage() { (( staged )) && return; echo "== scene"; node $S/scene.mjs 2>&1 | tail -2; staged=1; }
failed=()
for c in "$@"; do
  [[ $c != stacks-pick ]] && stage
  cdp || { echo "app died before $c"; exit 1; }
  echo "== $c"
  node $S/record.mjs "$c" 2>&1 | tail -4
  (( ${pipestatus[1]} )) && failed+=$c
done
pkill -f "user-data-dir=$SHOT/userdata"
(( ${#failed} )) && { echo "failed: ${failed[*]}"; exit 1; }
echo "== done"
