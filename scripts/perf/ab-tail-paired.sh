#!/usr/bin/env bash
# Paired A/B for the first-paint tail window, interleaved run by run.
#
# A block design (all A, then all B) cannot survive this machine: load average moved between 1 and 8
# during the first attempt and the A block read 14465 ms once. Pairing removes the drift — each pair runs
# on the same minute of machine weather, and the deliverable is the per-pair difference, not the medians.
set -euo pipefail
cd "$(dirname "$0")/../.."

PROFILE=${PROFILE:-/tmp/ps-long40}
PAIRS=${PAIRS:-3}
SCROLLER=src/renderer/src/pages/workspace/WorkspaceMessageScroller.tsx
WITH_TAIL=/tmp/p15_scroller_with_tail.tsx
WITHOUT_TAIL=/tmp/p15_scroller_without_tail.tsx

trap 'cp "$WITH_TAIL" "$SCROLLER" 2>/dev/null || true' EXIT

cp "$SCROLLER" "$WITH_TAIL"
python3 - "$WITH_TAIL" "$WITHOUT_TAIL" <<'PY'
import sys
from pathlib import Path
source, target = Path(sys.argv[1]), Path(sys.argv[2])
text = source.read_text()
new_block = """    // Nothing has been observed yet — this is the first paint of a transcript, and returning null here
    // meant "render every item". On the P15 fixture (80 messages) that mounted 40 markdown roots before
    // the reader could scroll, which is where the open cost went. Assume the tail is what is visible:
    // the scroller opens at the newest message, and the observer corrects the window one frame later.
    if (firstVisible === -1) {
      return {
        first: Math.max(0, conversationItems.length - BOUNDED_RENDER_WINDOW_PADDING),
        last: conversationItems.length - 1
      }
    }
"""
old_block = "    if (firstVisible === -1) return null\n"
assert new_block in text, 'the tail block is not in the current file — nothing to compare'
target.write_text(text.replace(new_block, old_block, 1))
PY

build() { NODE_OPTIONS=--max-old-space-size=8192 npm run build > /tmp/p15_tail_build.log 2>&1; }

# One run, summarised as a single line of the two numbers that matter.
run_once() {
  local label=$1
  local log="/tmp/p15_tail_pair_${label}.log"
  pkill -f "pd18/node_modules/electron" 2>/dev/null || true
  sleep 3
  node scripts/perf/startup-timeline.mjs 1 --profile "$PROFILE" > "$log" 2>&1
  python3 - "$log" <<'PY'
import json, re, sys
text = open(sys.argv[1]).read()
row = json.loads(re.search(r'^\{"run".*$', text, re.M).group(0))
print(f'{row["spawnToInteractiveMs"]} {row["sessionOpenMs"]} {row.get("blockingMs", 0)}')
PY
}

cp "$WITHOUT_TAIL" "$SCROLLER"; build
for pair in $(seq 1 "$PAIRS"); do
  read -r a_interactive a_open a_block < <(run_once "a${pair}")
  cp "$WITH_TAIL" "$SCROLLER"; build
  read -r b_interactive b_open b_block < <(run_once "b${pair}")
  cp "$WITHOUT_TAIL" "$SCROLLER"; build
  echo "PAIR $pair without_tail interactive=$a_interactive open=$a_open | with_tail interactive=$b_interactive open=$b_open | delta interactive=$((b_interactive - a_interactive)) open=$((b_open - a_open))"
done

cp "$WITH_TAIL" "$SCROLLER"; build
echo "restored $SCROLLER (with tail)"
