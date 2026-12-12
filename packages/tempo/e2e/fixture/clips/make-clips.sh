#!/bin/sh
# The media target's test clips: 50 frames at 25 fps, 128×16, each frame
# showing its index in binary as seven 16×16 blocks (bit 0 at the left; a
# set bit is white), and an eighth block, always white, at the right. A
# keyframe every 10 frames. alpha.webm is VP9 with alpha, an unset bit
# transparent; plain.webm is VP9 without, an unset bit black.
set -e
cd "$(dirname "$0")"
boxes=""
for k in 0 1 2 3 4 5 6; do
  boxes="$boxes,drawbox=x=$((k * 16)):y=0:w=16:h=16:c=white@1:t=fill:replace=1:enable='mod(floor(n/$((1 << k))),2)'"
done
boxes="$boxes,drawbox=x=112:y=0:w=16:h=16:c=white@1:t=fill:replace=1"
ffmpeg -y -loglevel error -f lavfi -i "color=c=black@0.0:s=128x16:r=25:d=2,format=rgba${boxes}" \
  -c:v libvpx-vp9 -pix_fmt yuva420p -g 10 -crf 10 -b:v 0 -auto-alt-ref 0 -metadata:s:v:0 alpha_mode=1 alpha.webm
ffmpeg -y -loglevel error -f lavfi -i "color=c=black:s=128x16:r=25:d=2,format=rgb24${boxes}" \
  -c:v libvpx-vp9 -pix_fmt yuv420p -g 10 -crf 10 -b:v 0 plain.webm
# audible.webm: plain.webm's picture with a 440 Hz tone (Opus), for a loop
# with sound.
ffmpeg -y -loglevel error -i plain.webm -f lavfi -i "sine=frequency=440:duration=2" \
  -c:v copy -c:a libopus -b:a 32k -shortest audible.webm
