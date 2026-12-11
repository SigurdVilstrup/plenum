#!/bin/zsh
# Review a recorded loop: a 4×2 contact sheet over the whole clip, plus single frames at guide-column size.
#   sheet.sh <file.mp4> [seconds...]   → tmp/sheets/<name>.jpg and <name>@<s>.jpg (560 px, what readers see)
cd "$(dirname "$0")/../../../.." || exit 1
f=$1; shift
[[ -f $f ]] || { echo "usage: sheet.sh <file.mp4> [seconds...]"; exit 2; }
n=$(basename "$f" .mp4)
mkdir -p tmp/sheets
d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f")
ffmpeg -y -loglevel error -i "$f" -vf "fps=8/$d,scale=560:-1,tile=4x2" -frames:v 1 "tmp/sheets/$n.jpg"
echo "tmp/sheets/$n.jpg  (${d}s)"
for s in "$@"; do
  ffmpeg -y -loglevel error -ss "$s" -i "$f" -frames:v 1 -vf scale=560:-1 "tmp/sheets/$n@$s.jpg"
  echo "tmp/sheets/$n@$s.jpg"
done
