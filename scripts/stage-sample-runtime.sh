#!/bin/bash
# Build an isolated runtime root for the analysis samples: a clone of an installed environment plus every
# tarball its lock names, staged from the caches this machine already holds.
#
# Why isolate: the harness must be able to say "this lock is fully restorable" WITHOUT adding files to the
# user's live ~/.purescience cache. Clonefile (cp -Rc) makes the clone cheap; staging only copies files that
# are already on disk, so nothing here needs the network.
set -u

SRC_ENV="${1:-default-python}"
DEST_ROOT="${2:-/tmp/ps-p11/runtime}"
MICROMAMBA="${MICROMAMBA:-/opt/homebrew/bin/micromamba}"
LIVE_ROOT="/Users/totota/.purescience/runtime"
SOURCES=(
  "/Users/totota/.purescience/runtime/pkgs"
  "/Users/totota/PureScience-DEV/runtime/pkgs"
)

[ -x "$MICROMAMBA" ] || { echo "no micromamba at $MICROMAMBA" >&2; exit 2; }
[ -d "$LIVE_ROOT/envs/$SRC_ENV" ] || { echo "no environment $SRC_ENV" >&2; exit 2; }

mkdir -p "$DEST_ROOT/envs" "$DEST_ROOT/pkgs/cache"
if [ ! -d "$DEST_ROOT/envs/$SRC_ENV" ]; then
  echo "--- cloning $SRC_ENV"
  cp -Rc "$LIVE_ROOT/envs/$SRC_ENV" "$DEST_ROOT/envs/$SRC_ENV" || exit 3
fi

# The lock names tarballs; copy the ones this machine has, report the ones it does not.
"$MICROMAMBA" --no-rc list --prefix "$DEST_ROOT/envs/$SRC_ENV" --explicit --md5 2>/dev/null \
  | grep '^http' > /tmp/p11_stage_names.txt

# One pass over each source cache builds basename -> path (micromamba nests tarballs under
# pkgs/<protocol>/<host>/<channel>/<subdir>/, so a flat `[ -f "$source/$name" ]` test finds almost nothing).
: > /tmp/p11_cache_index.txt
for source in "${SOURCES[@]}"; do
  [ -d "$source" ] || continue
  find "$source" -maxdepth 8 -name '*.conda' -o -maxdepth 8 -name '*.tar.bz2' 2>/dev/null \
    | awk -F/ '{ name=$NF; if (!(name in seen)) { seen[name]=$0 } } END { for (n in seen) print n "\t" seen[n] }' \
    >> /tmp/p11_cache_index.txt
done
echo "cache index entries: $(wc -l < /tmp/p11_cache_index.txt)"

total=0; staged=0; missing=0
: > /tmp/p11_stage_missing.txt
while read -r url; do
  total=$((total + 1))
  name="$(basename "${url%%#*}")"
  if [ -f "$DEST_ROOT/pkgs/$name" ]; then staged=$((staged + 1)); continue; fi
  found="$(awk -F'\t' -v n="$name" '$1 == n { print $2; exit }' /tmp/p11_cache_index.txt)"
  if [ -n "$found" ] && [ -f "$found" ]; then
    cp "$found" "$DEST_ROOT/pkgs/$name" && staged=$((staged + 1))
  else
    missing=$((missing + 1)); echo "$name" >> /tmp/p11_stage_missing.txt
  fi
done < /tmp/p11_stage_names.txt

echo "lock packages: $total"
echo "staged into cache: $staged"
echo "absent from this machine: $missing"
[ "$missing" -eq 0 ] || { echo "--- absent:"; head -40 /tmp/p11_stage_missing.txt; }
du -sh "$DEST_ROOT" 2>/dev/null
