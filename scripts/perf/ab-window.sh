#!/usr/bin/env bash
# A/B the bounded-render thresholds on the long-session fixture, alternating in one session.
# Rationale: the −26% figure came from two runs minutes apart on a machine whose spawnToInteractive
# ranged 2150–3566 ms. Alternating A/B on the same profile is what tells an improvement from a quiet
# moment — the same rule that retired the 7589 ms baseline earlier in this work.
set -euo pipefail
cd "$(dirname "$0")/../.."

PROFILE=${PROFILE:-/tmp/ps-long40}
RUNS=${RUNS:-3}
SCROLLER=src/renderer/src/pages/workspace/WorkspaceMessageScroller.tsx
BACKUP=/tmp/p15_scroller.backup.tsx

trap 'cp "$BACKUP" "$SCROLLER" 2>/dev/null || true' EXIT
cp "$SCROLLER" "$BACKUP"

set_thresholds() {
  local threshold=$1 padding=$2
  cp "$BACKUP" "$SCROLLER"
  python3 - "$SCROLLER" "$threshold" "$padding" <<'PY'
import sys
from pathlib import Path
path, threshold, padding = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
text = path.read_text()
text = text.replace('const BOUNDED_RENDER_ITEM_THRESHOLD = 24', f'const BOUNDED_RENDER_ITEM_THRESHOLD = {threshold}')
text = text.replace('const BOUNDED_RENDER_WINDOW_PADDING = 12', f'const BOUNDED_RENDER_WINDOW_PADDING = {padding}')
path.write_text(text)
PY
  NODE_OPTIONS=--max-old-space-size=8192 npm run build > /tmp/p15_ab_build.log 2>&1
}

measure() {
  local label=$1
  pkill -f "pd18/node_modules/electron" 2>/dev/null || true
  sleep 2
  node scripts/perf/startup-timeline.mjs "$RUNS" --profile "$PROFILE" > "/tmp/p15_ab_${label}.log" 2>&1
  echo "A/B $label: $(grep '^SUMMARY' "/tmp/p15_ab_${label}.log" | cut -c9-)"
}

set_thresholds 150 60
measure old_150_60
set_thresholds 24 12
measure new_24_12

cp "$BACKUP" "$SCROLLER"
echo "restored $SCROLLER"
