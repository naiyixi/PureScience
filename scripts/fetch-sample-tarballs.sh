#!/bin/bash
# Fetch the tarballs a lock names but this machine does not hold — the same bytes an importer would get —
# into an isolated cache, verifying each one against the md5 the lock carries.
#
# Used only for building the sample runtime root (/tmp/ps-p11/runtime): the point of the samples is a lock
# that CAN be rebuilt elsewhere, and a lock whose cache is 11 files short cannot claim that. Nothing here
# touches ~/.purescience.
set -u

DEST="${1:-/tmp/ps-p11/runtime/pkgs}"
MISSING_LIST="${2:-/tmp/p11_stage_missing.txt}"
MICROMAMBA="${MICROMAMBA:-/opt/homebrew/bin/micromamba}"
ENV_PREFIX="${ENV_PREFIX:-/tmp/ps-p11/runtime/envs/default-python}"

[ -d "$DEST" ] || { echo "no cache dir $DEST" >&2; exit 2; }
[ -f "$MISSING_LIST" ] || { echo "no missing list $MISSING_LIST" >&2; exit 2; }

"$MICROMAMBA" --no-rc list --prefix "$ENV_PREFIX" --explicit --md5 2>/dev/null | grep '^http' > /tmp/p11_lock_lines.txt

ok=0; bad=0; skipped=0
while read -r name; do
  line="$(grep -F "/$name#" /tmp/p11_lock_lines.txt | head -1)"
  if [ -z "$line" ]; then
    echo "no lock line for $name"; bad=$((bad + 1)); continue
  fi
  url="${line%%#*}"
  want="${line##*#}"
  target="$DEST/$name"
  if [ -f "$target" ]; then skipped=$((skipped + 1)); continue; fi
  if curl -fsSL --max-time 180 -o "$target.part" "$url"; then
    got="$(md5 -q "$target.part")"
    if [ "$got" = "$want" ]; then
      mv "$target.part" "$target"; ok=$((ok + 1)); echo "ok   $name"
    else
      rm -f "$target.part"; bad=$((bad + 1)); echo "md5  $name want=$want got=$got"
    fi
  else
    rm -f "$target.part"; bad=$((bad + 1)); echo "net  $name"
  fi
done < "$MISSING_LIST"

echo "fetched: $ok, already present: $skipped, failed: $bad"
[ "$bad" -eq 0 ] || exit 1
