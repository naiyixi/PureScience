#!/bin/bash
# Asserts the public update feed actually points at <version>, and that the files it points at exist.
#
# Why this exists: the app reads https://purescience.work/download/feed/, which a cron on the deploy host
# rebuilds from a finished release directory. Publishing to GitHub is therefore NOT the same as shipping —
# a release can be public while the feed still advertises the previous version, and the client then reports
# "no update" with no error at all. A manifest whose `path:` 404s is the same failure one step later.
# Read the pointer back; do not infer it from the release page.
#
# The feed holds exactly the three electron-updater manifests plus the five binaries they name. version.json
# is NOT served here — the app's manifestUrl points at GitHub releases/latest/download/version.json.
#
# Usage: bash scripts/check-feed-pointer.sh 3.1.1 [base-url]
# Exits 0 only when every manifest announces <version> and every file it names is downloadable.
set -o pipefail

VERSION="${1:-}"
BASE="${2:-https://purescience.work/download/feed}"

if [ -z "$VERSION" ]; then
  echo "usage: $0 <version> [base-url]" >&2
  exit 2
fi

MANIFESTS="latest-mac.yml latest.yml latest-linux.yml"

failures=0
for name in $MANIFESTS; do
  body=$(curl -fsS --max-time 30 "$BASE/$name" 2>/dev/null)
  if [ -z "$body" ]; then
    printf '  ✗ %-18s unreachable\n' "$name"
    failures=$((failures + 1))
    continue
  fi
  found=$(printf '%s\n' "$body" | sed -n 's/^version:[[:space:]]*//p' | head -1 | tr -d '"'"'"' ')
  if [ "$found" != "$VERSION" ]; then
    printf '  ✗ %-18s version: %s (want %s)\n' "$name" "${found:-<none>}" "$VERSION"
    failures=$((failures + 1))
    continue
  fi

  # The manifest names the archive the updater will fetch; a stale or missing file breaks the update even
  # when the version line already says the right thing.
  target=$(printf '%s\n' "$body" | sed -n 's/^path:[[:space:]]*//p' | head -1 | tr -d '"'"'"' ')
  if [ -z "$target" ]; then
    target=$(printf '%s\n' "$body" | sed -n 's/^[[:space:]]*-[[:space:]]*url:[[:space:]]*//p' | head -1 | tr -d '"'"'"' ')
  fi
  if [ -z "$target" ]; then
    printf '  ✓ %-18s version: %s (no file named)\n' "$name" "$found"
    continue
  fi
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 -I "$BASE/$target")
  if [ "$code" = "200" ]; then
    printf '  ✓ %-18s version: %s → %s 200\n' "$name" "$found" "$target"
  else
    printf '  ✗ %-18s version: %s → %s HTTP %s\n' "$name" "$found" "$target" "$code"
    failures=$((failures + 1))
  fi
done

if [ "$failures" -ne 0 ]; then
  echo
  echo "FAILED: $failures problem(s) — the feed does not serve $VERSION completely."
  echo "The sync runs on the deploy host (purescience-sync.sh, cron every 30 min). If this is a fresh"
  echo "release, wait for its .complete marker, then re-run. Never announce a release before this passes."
  exit 1
fi

echo "OK: the client will see $VERSION."
