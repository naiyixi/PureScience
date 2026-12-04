#!/bin/bash
# Pushes a published release's assets to the self-hosted mirror, then verifies they are served byte-for-byte.
#
# Why this exists rather than a cron job: the deploy host cannot reach GitHub's release objects (measured
# 2026-11-23: 711 KB in 59 s, ~11.8 KB/s, and `gh-proxy`/`ghfast` from the host were 33 KB/s and 378 KB/s),
# so the assets have to be pulled somewhere that CAN reach them and pushed. That is a deliberate, manual step
# with a printed verification — a silently half-synced mirror is worse than no mirror, because the app asks
# our host first for these paths.
#
# Usage:  scripts/push-runtime-mirror.sh [tag] [--only <substring>] [--plan]
#   tag                 defaults to runtime-v1
#   --only <substring>  handle only assets whose name contains <substring> (e.g. python-3.12)
#   --plan              print which family/destination/digest source this tag resolves to, then exit
#
# Two families, one script, because both are "the app fetches these from our host before GitHub":
#
#   runtime-v1 / anything not starting with `models-`
#       destination  /var/www/purescience/downloads/runtime   (public /download/runtime)
#       local copy   $PURESCIENCE_RUNTIME_BUNDLE_DIR, default /tmp/rt-bundle (scripts/fetch-runtime-bundle.sh)
#       digest       none published for these archives, so "already there" is decided by byte length
#
#   models-*  (local-parsing weights)
#       destination  /var/www/purescience/downloads/models/<tag>   (public /download/models/<tag>)
#       local copy   $PURESCIENCE_MODEL_ASSET_DIR, default /tmp/model-assets
#       digest       the shipped manifest (resources/model-weights/manifest.json), by asset name.
#                    A release asset with no manifest entry is refused rather than mirrored: we would be
#                    hosting bytes nobody published a digest for, and the app's own gate refuses exactly that.
#                    "Already there" is decided by re-hashing the far side, not by size — a 298 MB weight
#                    whose name and length match but whose bytes differ is the failure this check exists for.
#                    The tag is part of the path so a new revision cannot overwrite the bytes an older
#                    install still verifies against.
#
# Neither family writes the release channel's mutable manifest or its update feed: those belong to
# `mirror-to-website.yml` (S3), and a model tag pushed through that workflow would point the app's updater at
# a model release. Keeping the assets here, and the channel over there, is the point.
#
# Requires: gh (a token that can read releases), ssh key at ~/.ssh/purescience_deploy, a local directory of
# assets already downloaded, and the deploy host's /var/www/purescience/downloads as the destination (that is
# what nginx aliases /download/ to).
#
# Written for bash 3.2, the shell macOS ships: no `mapfile`, no associative arrays. Uploads are scp with three
# attempts per file — a broken pipe mid-file is what actually happened on the first run, and a file that is
# already the right bytes on the far side is skipped rather than re-sent.
set -euo pipefail

TAG=runtime-v1
case "${1:-}" in
  --*) ;;
  "") ;;
  *) TAG=$1; shift ;;
esac
ONLY=""
PLAN=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --only) ONLY=${2:-}; shift; shift || true ;;
    --plan) PLAN=1; shift ;;
    *) shift ;;
  esac
done

REPO=naiyixi/PureScience
KEY=${PURESCIENCE_DEPLOY_KEY:-$HOME/.ssh/purescience_deploy}
HOST=${PURESCIENCE_DEPLOY_HOST:-root@115.29.13.33}
MANIFEST=${PURESCIENCE_MODEL_MANIFEST:-$(cd "$(dirname "$0")/.." && pwd)/resources/model-weights/manifest.json}

case "$TAG" in
  models-*)
    FAMILY=models
    # The tag stays in the path (client: src/main/net/source-mirrors.ts). A flat directory would let the next
    # revision's same-named file overwrite the bytes an older install still verifies against.
    case "$TAG" in
      models-*[!A-Za-z0-9._-]*|models-) echo "unsafe models tag: '$TAG' (one path segment of [A-Za-z0-9._-])"; exit 1 ;;
    esac
    # nginx: location ^~ /download/ { alias /var/www/purescience/downloads/; }
    DEST=/var/www/purescience/downloads/models/$TAG
    PUBLIC=https://purescience.work/download/models/$TAG
    SRC=${PURESCIENCE_MODEL_ASSET_DIR:-/tmp/model-assets}
    ;;
  *)
    FAMILY=runtime
    DEST=/var/www/purescience/downloads/runtime
    PUBLIC=https://purescience.work/download/runtime
    SRC=${PURESCIENCE_RUNTIME_BUNDLE_DIR:-/tmp/rt-bundle}
    MANIFEST=""
    ;;
esac

if [ "$PLAN" = "1" ]; then
  printf 'family=%s\ntag=%s\ndest=%s\npublic=%s\nsrc=%s\nmanifest=%s\n' \
    "$FAMILY" "$TAG" "$DEST" "$PUBLIC" "$SRC" "$MANIFEST"
  exit 0
fi

if [ "$FAMILY" = "models" ]; then
  [ -f "$MANIFEST" ] || { echo "no shipped manifest at $MANIFEST — refusing to mirror weights no digest names"; exit 1; }
fi

# Prints "<sha256> <bytes>" for a release asset name, from the shipped manifest, or exits 1 when that name has
# no entry. One reader of the manifest: the same file the app validates, so the digests cannot drift apart.
manifest_digest() {
  node -e '
    const fs = require("fs")
    const [manifestPath, name] = process.argv.slice(1)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    const entry = (manifest.entries || []).find(
      (candidate) => typeof candidate.url === "string" && candidate.url.split("/").pop() === name
    )
    if (!entry) process.exit(1)
    process.stdout.write(`${entry.sha256} ${entry.bytes}\n`)
  ' "$MANIFEST" "$1"
}

echo "== listing assets for $TAG ($FAMILY -> $PUBLIC)"
ASSETS=""
while IFS= read -r row; do ASSETS="$ASSETS$row"$'\n'; done < <(
  gh api "repos/$REPO/releases/tags/$TAG" --jq '.assets[] | "\(.name) \(.size)"'
)
[ -n "$ASSETS" ] || { echo "no assets for $TAG"; exit 1; }

# Re-hashing a 298 MB weight on the far side costs a second and answers the question size cannot.
remote_digest() {
  ssh -n -i "$KEY" -o ConnectTimeout=15 "$HOST" \
    "if command -v sha256sum >/dev/null 2>&1; then sha256sum $DEST/$1; else shasum -a 256 $DEST/$1; fi 2>/dev/null | awk '{print \$1}'" \
    | tr -d '[:space:]' || true
}

ssh -i "$KEY" -o ConnectTimeout=15 -o ServerAliveInterval=15 "$HOST" "mkdir -p $DEST"
REMOTE=$(ssh -i "$KEY" -o ConnectTimeout=15 -o ServerAliveInterval=15 "$HOST" \
  "cd $DEST 2>/dev/null && for f in *; do printf '%s %s\n' \"\$f\" \$(wc -c < \"\$f\"); done") || REMOTE=""
remote_size() { echo "$REMOTE" | awk -v want="$1" '$1 == want { print $2; exit }'; }

fail=0

echo "== uploading (skipping assets the far side already serves byte-for-byte)"
while read -r name size; do
  [ -n "${name:-}" ] || continue
  if [ -n "$ONLY" ]; then case "$name" in *"$ONLY"*) ;; *) continue ;; esac; fi

  want_sha=""
  if [ "$FAMILY" = "models" ]; then
    if ! want_line=$(manifest_digest "$name"); then
      echo "!! refuse $name (no entry in $MANIFEST names a digest for it)"
      fail=1
      continue
    fi
    want_sha=${want_line%% *}
    want_bytes=${want_line##* }
    if [ "$want_bytes" != "$size" ]; then
      echo "!! refuse $name (release says $size bytes, manifest says $want_bytes)"
      fail=1
      continue
    fi
    if [ "$(remote_digest "$name")" = "$want_sha" ]; then echo "have $name (sha256 matches the manifest)"; continue; fi
  else
    if [ "$(remote_size "$name")" = "$size" ]; then echo "have $name"; continue; fi
  fi

  if [ ! -f "$SRC/$name" ]; then echo "!! skip $name (no local copy at $SRC)"; fail=1; continue; fi
  if [ "$(wc -c < "$SRC/$name" | tr -d ' ')" != "$size" ]; then echo "!! skip $name (local size differs)"; fail=1; continue; fi
  if [ -n "$want_sha" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      local_sha=$(sha256sum "$SRC/$name" | awk '{print $1}')
    else
      local_sha=$(shasum -a 256 "$SRC/$name" | awk '{print $1}')
    fi
    if [ "$local_sha" != "$want_sha" ]; then echo "!! skip $name (local sha256 $local_sha != manifest $want_sha)"; fail=1; continue; fi
  fi

  ok=0
  attempt=1
  while [ "$attempt" -le 3 ]; do
    if scp -n -C -i "$KEY" -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=6 \
      "$SRC/$name" "$HOST:$DEST/$name"; then
      ok=1
      break
    fi
    echo "   attempt $attempt failed for $name; retrying"
    attempt=$((attempt + 1))
    sleep 5
  done
  [ "$ok" = "1" ] || { echo "FAIL $name (3 attempts)"; fail=1; }
done <<EOF
$ASSETS
EOF

echo "== verifying bytes and what the public URL actually serves"
while read -r name size; do
  [ -n "${name:-}" ] || continue
  if [ -n "$ONLY" ]; then case "$name" in *"$ONLY"*) ;; *) continue ;; esac; fi
  http=$(curl -sSI --max-time 20 "$PUBLIC/$name" | awk 'BEGIN{IGNORECASE=1} /^HTTP\//{code=$2} /^content-length:/{len=$2} END{printf "%s %s", code, len}' | tr -d '\r')
  if [ "$FAMILY" = "models" ]; then
    declared=$(manifest_digest "$name" || true)
    want_sha=${declared%% *}
    disk_sha=$(remote_digest "$name")
    if [ "$disk_sha" = "$want_sha" ] && [ "${http%% *}" = "200" ] && [ "${http##* }" = "$size" ]; then
      echo "ok   $name ($size bytes, sha256 matches the manifest, http 200)"
    else
      echo "FAIL $name declared=$size disk_sha=$disk_sha want_sha=$want_sha http=($http)"
      fail=1
    fi
    continue
  fi
  disk=$(ssh -n -i "$KEY" -o ConnectTimeout=15 "$HOST" "wc -c < $DEST/$name 2>/dev/null || echo 0" | tr -d ' ')
  if [ "$disk" = "$size" ] && [ "${http%% *}" = "200" ] && [ "${http##* }" = "$size" ]; then
    echo "ok   $name ($size bytes, http 200)"
  else
    echo "FAIL $name declared=$size disk=$disk http=($http)"
    fail=1
  fi
done <<EOF
$ASSETS
EOF

exit "$fail"
