#!/usr/bin/env bash
# Isolated evaluation cost of the main-process chunk, with and without V8 compile cache.
#
# Why isolate: end-to-end startup on a shared machine swings by ±1 s with unrelated load, which buries
# any effect smaller than that. Requiring the chunk inside Electron's own Node runtime measures one
# number — how long this file takes to evaluate — and pairing cold/warm within the same minute keeps
# load drift out of the comparison.
set -u
cd "$(dirname "$0")/../.." || exit 1
CHUNK=${CHUNK:-$(ls out/main/ipc-*.js | head -1)}
ELECTRON=${ELECTRON:-./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron}
PAIRS=${PAIRS:-3}
COLD=${COLD:-/tmp/p15_chunk_cold}
WARM=${WARM:-/tmp/p15_chunk_warm}

timeit() { # $1 = cache dir (empty = no cache)
  local dir=$1
  if [ -n "$dir" ]; then
    NODE_COMPILE_CACHE="$dir" ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e \
      "const t=Date.now();try{require('$(pwd)/$CHUNK')}catch(e){};console.log(Date.now()-t)" 2>/dev/null | tail -1
  else
    PURESCIENCE_DISABLE_V8_CACHE=1 ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e \
      "const t=Date.now();try{require('$(pwd)/$CHUNK')}catch(e){};console.log(Date.now()-t)" 2>/dev/null | tail -1
  fi
}

echo "chunk=$(basename "$CHUNK") size=$(stat -f%z "$CHUNK")"
rm -rf "$WARM"
echo "warming cache…"
NODE_COMPILE_CACHE="$WARM" ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e \
  "try{require('$(pwd)/$CHUNK')}catch(e){}" 2>/dev/null

for i in $(seq 1 "$PAIRS"); do
  rm -rf "$COLD"
  printf "pair%s cold=%s " "$i" "$(timeit "$COLD")"
  printf "warm=%s\n" "$(timeit "$WARM")"
done
