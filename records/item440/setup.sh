#!/bin/sh
# Builds src/v-*.ts, the versions of gsap.ts that the probes compare, from git.
# Needs an installed checkout that has both commits.
set -e
cd "$(dirname "$0")"
main=da6587c head=e6fd9ed file=packages/gsap-adapter/src/gsap.ts
mkdir -p src out
ln -sfn ../../packages/gsap-adapter/node_modules node_modules
git show "$main:$file" >src/v-main.ts
git show "$head:$file" >src/v-head.ts
cp src/v-main.ts src/v-x.ts
patch -s src/v-x.ts attempt-2/fable-prototype.patch
python3 -I attempt-2/opus-prototype.py
# Second copies, for a page that has two of the adapter.
for v in main head x cand; do cp "src/v-$v.ts" "src/v-${v}b.ts"; done
