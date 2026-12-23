#!/bin/sh
# TT-32 spike. Runs TLA-ts in a container: no network, capped memory.
#   npm i --ignore-scripts --save-exact --prefix ~/tt-32/tool tla@0.0.24   (once)
#   spikes/tla/run.sh spikes/tla/items.tla.ts
# OVERLAY=dir copies dir over the repo first (mutate.sh uses it).
# Keep -workers 1: 0.0.24 crashes on the items model with 2.
cd "$(dirname "$0")/../.." || exit 1
id=$(docker create --network none --memory "${MEM:-900m}" --memory-swap "${MEM:-900m}" --cpus 1 -w /repo \
  -e NODE_OPTIONS=--max-old-space-size="${HEAP:-650}" node:26-alpine \
  node /tool/node_modules/tla/dist/cli.js -workers 1 -noGenerateSpecTE -metadir /tmp/meta "$@")
trap 'docker rm -f "$id" >/dev/null' EXIT; trap 'exit 143' INT TERM
empty=$(mktemp -d)
docker cp -q "${TLA_TOOL:-$HOME/tt-32/tool}" "$id:/tool"
docker cp -q "$empty" "$id:/repo"
tar cf - tsconfig.json package.json src spikes | docker cp -q - "$id:/repo"
[ -n "$OVERLAY" ] && tar cf - -C "$OVERLAY" . | docker cp -q - "$id:/repo"
rmdir "$empty"
docker start -a "$id"
