#!/usr/bin/env bash
# Paired A/B for the V8 compile cache: alternate launches with the cache disabled
# (PURESCIENCE_DISABLE_V8_CACHE=1, the true "before" behavior — nothing is written) and enabled with a
# warm cache. Same session, same machine, interleaved so load drift hits both sides.
set -u
cd "$(dirname "$0")/../.." || exit 1
PROFILE=${PROFILE:-/tmp/ps-long40}
PAIRS=${PAIRS:-4}
OUT=${OUT:-/tmp/p15_cc_ab2.log}
: > "$OUT"

field() { grep -o "\"$2\":{\"median\":[0-9]*" "$1" | head -1 | grep -o '[0-9]*$'; }
handlers() { grep -o '"handlersReadyMs":[0-9]*' "$1" | head -1 | grep -o '[0-9]*$'; }

run() { # $1=label, $2=env assignment (may be empty)
  local label=$1 envprefix=$2
  local log="/tmp/p15_cc_${label}.log"
  pkill -f "pd18/node_modules/electron" 2>/dev/null
  sleep 2
  if [ -n "$envprefix" ]; then
    env "$envprefix" node scripts/perf/startup-timeline.mjs 1 --profile "$PROFILE" > "$log" 2>&1
  else
    node scripts/perf/startup-timeline.mjs 1 --profile "$PROFILE" > "$log" 2>&1
  fi
  echo "$label win=$(field "$log" spawnToWindowMs) handlers=$(handlers "$log") interactive=$(field "$log" spawnToInteractiveMs)" | tee -a "$OUT"
}

# Warm the cache once so the "enabled" side never pays the first-launch write.
run warmup ""

# Order alternates per pair. A fixed order is not a control: when system load drifts upward during the
# session, whichever side always runs second is charged with the drift (measured once as a bogus +735 ms
# penalty against the cache that a same-minute isolated A/B attributes to load, not to the change).
for i in $(seq 1 "$PAIRS"); do
  if [ $((i % 2)) -eq 1 ]; then
    run "off${i}" "PURESCIENCE_DISABLE_V8_CACHE=1"
    run "on${i}" ""
  else
    run "on${i}" ""
    run "off${i}" "PURESCIENCE_DISABLE_V8_CACHE=1"
  fi
  echo "PAIR $i (order $([ $((i % 2)) -eq 1 ] && echo off-first || echo on-first)) load=$(uptime | sed 's/.*load averages: \([0-9.]*\).*/\1/')" | tee -a "$OUT"
done

python3 - "$OUT" <<'PY'
import re, sys
rows = [l for l in open(sys.argv[1]) if l.startswith(('off', 'on'))]
def val(l, k):
    m = re.search(rf'{k}=(\d+)', l)
    return int(m.group(1)) if m else None
off = [r for r in rows if r.startswith('off')]
on = [r for r in rows if r.startswith('on')]
for k in ('win', 'handlers', 'interactive'):
    ds = [(val(o, k), val(n, k)) for o, n in zip(off, on)]
    ds = [n - o for o, n in ds if o and n]
    if ds:
        print(f'{k:12s} deltas(on-off)={ds} mean={sum(ds)//len(ds)}')
PY
