#!/usr/bin/env bash
# A/B the "first paint renders the tail" change on the long-session fixture, alternating in one session.
# The two arms differ only by that block: arm A returns null on the first paint (render everything),
# arm B renders the tail until the visibility observer reports. Wall-clock drift between hours on this
# machine is larger than the effect, so the arms have to run back to back.
set -euo pipefail
cd "$(dirname "$0")/../.."

PROFILE=${PROFILE:-/tmp/ps-long40}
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
measure() {
  local label=$1
  pkill -f "pd18/node_modules/electron" 2>/dev/null || true
  sleep 3
  node scripts/perf/startup-timeline.mjs 4 --profile "$PROFILE" > "/tmp/p15_tail_${label}.log" 2>&1
  echo "A/B $label: $(grep '^SUMMARY' "/tmp/p15_tail_${label}.log" | cut -c9-)"
}

cp "$WITHOUT_TAIL" "$SCROLLER"; build
measure without_tail
cp "$WITH_TAIL" "$SCROLLER"; build
measure with_tail

cp "$WITH_TAIL" "$SCROLLER"
echo "restored $SCROLLER"
