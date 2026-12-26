#!/bin/sh
# The media target's test clips. alpha.webm and plain.webm: 50 frames at 25
# fps, 128×16, each frame showing its index in binary as seven 16×16 blocks
# (bit 0 at the left; a set bit is white), and an eighth block, always white,
# at the right. A keyframe every 10 frames. alpha.webm is VP9 with alpha, an
# unset bit transparent; plain.webm is VP9 without, an unset bit black.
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
# small50.webm: a small 50 fps loop with alpha, 40×40, 200 frames, a keyframe
# every 128 (the encoder's default). Its index is in eight 10×20 blocks, bits
# 0 to 3 in the top row.
boxes=""
for k in 0 1 2 3 4 5 6 7; do
  boxes="$boxes,drawbox=x=$((k % 4 * 10)):y=$((k / 4 * 20)):w=10:h=20:c=white@1:t=fill:replace=1:enable='mod(floor(n/$((1 << k))),2)'"
done
ffmpeg -y -loglevel error -f lavfi -i "color=c=black@0.0:s=40x40:r=50:d=4,format=rgba${boxes}" \
  -c:v libvpx-vp9 -pix_fmt yuva420p -g 128 -crf 10 -b:v 0 -auto-alt-ref 0 -metadata:s:v:0 alpha_mode=1 small50.webm
# long50.webm: 20 s at 50 fps, 40×40, without alpha or sound, a keyframe every
# 128: small50.webm's blocks, with the frame's index modulo 256.
ffmpeg -y -loglevel error -f lavfi -i "color=c=black:s=40x40:r=50:d=20,format=rgb24${boxes}" \
  -c:v libvpx-vp9 -pix_fmt yuv420p -g 128 -crf 30 -b:v 0 long50.webm
