#!/bin/bash
# A/B: same instrument, same machine, alternating builds. Nothing here trusts a cross-build median
# taken hours apart — the point is that both sides were measured under the same conditions.
set -u
cd /tmp/pd18 || exit 1

cp src/renderer/src/App.tsx /tmp/p15_App.lazy.tsx

echo "=== A: pre-change (eager WorkspacePage import) ==="
git checkout -- src/renderer/src/App.tsx
NODE_OPTIONS=--max-old-space-size=8192 npm run build > /tmp/p15_buildA.log 2>&1
echo "buildA=$?"
pkill -f "pd18/node_modules/electron" 2>/dev/null
sleep 3
node scripts/perf/startup-timeline.mjs 5 > /tmp/p15_A.log 2>&1
echo "A=$?"

echo "=== B: lazy WorkspacePage ==="
cp /tmp/p15_App.lazy.tsx src/renderer/src/App.tsx
NODE_OPTIONS=--max-old-space-size=8192 npm run build > /tmp/p15_buildB.log 2>&1
echo "buildB=$?"
pkill -f "pd18/node_modules/electron" 2>/dev/null
sleep 3
node scripts/perf/startup-timeline.mjs 5 > /tmp/p15_B.log 2>&1
echo "B=$?"

echo "=== A summary ==="
grep "^SUMMARY" /tmp/p15_A.log
echo "=== B summary ==="
grep "^SUMMARY" /tmp/p15_B.log
