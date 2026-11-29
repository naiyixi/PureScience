#!/usr/bin/env python3
"""Sample the e2e Electron process tree's memory while one certification spec runs.

Why outside the page: the number wanted is "how much does opening this file cost the app", and the
peak exists only while the tree is up — Playwright tears the app down before it can report anything.

Same measurement discipline as `session-memory-sampler.py`:
  * the tree is identified by the harness's own `--user-data-dir=` (`purescience-electron-e2e-*`), which
    every process of a launch inherits (main + renderer + GPU + utility), so a renderer-side cost cannot
    hide behind the main process;
  * `rss` (KB from ps) is summed and printed in MB. It double-counts shared libraries, so it is
    comparable only against another run of this same script — never against Activity Monitor;
  * no samples prints `PEAK_MB=null`, never 0.

The peak is also written to a progress file every sample, so a reader can take the reading without
waiting out the whole window.

Usage (from the repo root, after `npm run build:e2e`):
    python3 scripts/perf/e2e-tree-memory-sampler.py 60 &
    npx playwright test e2e/certification/<spec>.spec.ts --workers=1 --reporter=line

Output: one line `PEAK_MB=<n> PROCS=<n> SAMPLES=<n>` (and the same line in the progress file).
"""
import re
import subprocess
import sys
import time
from pathlib import Path

PATTERN = re.compile(r"purescience-electron-e2e-")
PROGRESS = Path("/tmp/e2e-tree-memory-progress.txt")
INTERVAL_S = 0.5


def snapshot():
    try:
        out = subprocess.run(
            ["ps", "-Ao", "pid,rss,command"], capture_output=True, text=True, timeout=10
        ).stdout
    except Exception:
        return None
    total_kb = 0
    procs = 0
    for line in out.splitlines()[1:]:
        parts = line.strip().split(None, 2)
        if len(parts) < 3 or not PATTERN.search(parts[2]):
            continue
        try:
            total_kb += int(parts[1])
            procs += 1
        except ValueError:
            continue
    if not procs:
        return None
    return (total_kb // 1024, procs)


def main():
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 600.0
    deadline = time.time() + seconds
    samples = 0
    peak_mb = 0
    peak_procs = 0

    while time.time() < deadline:
        reading = snapshot()
        if reading is not None:
            samples += 1
            mb, procs = reading
            if mb > peak_mb:
                peak_mb, peak_procs = mb, procs
            PROGRESS.write_text(f"PEAK_MB={peak_mb} PROCS={peak_procs} SAMPLES={samples}\n")
        time.sleep(INTERVAL_S)

    line = f"PEAK_MB={peak_mb} PROCS={peak_procs} SAMPLES={samples}\n" if samples else "PEAK_MB=null SAMPLES=0\n"
    PROGRESS.write_text(line)
    print(line, end="")


if __name__ == "__main__":
    main()
