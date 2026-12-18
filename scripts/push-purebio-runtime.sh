#!/usr/bin/env bash
# Publishes the PureBio-agent runtime bundle to the app's own download channel — the exact URLs the
# Settings card's "Download runtime" key reads (src/main/agent-runtime/runtime-installer.ts:
# https://purescience.work/download/purebio-agent/{latest.json,<version>/purebio-agent.cjs}).
#
# What lands on the deploy host (nginx aliases /download/ to /var/www/purescience/downloads/):
#   /var/www/purescience/downloads/purebio-agent/latest.json
#   /var/www/purescience/downloads/purebio-agent/<version>/purebio-agent.cjs
#   /var/www/purescience/downloads/purebio-agent/<version>/manifest.json
#
# latest.json is the channel: it names the version and pins sha256 + bytes. A shipped version's directory
# is never rewritten (an installer that read the older latest.json still fetches the bytes that manifest
# described) — bump the version for new bytes. Before a release ships, re-running for the same version
# re-uploads the entry and rewrites the digest in latest.json.
#
# Usage: scripts/push-purebio-runtime.sh [--plan] [--skip-build]
#   --plan        print version/sha256/bytes/dest/public and exit (no ssh, no build)
#   --skip-build  reuse out/purebio-agent (default: npm run build:purebio-runtime first)
#
# Requires: node, the deploy ssh key at ~/.ssh/purescience_deploy (or $PURESCIENCE_DEPLOY_KEY) and the
# host's /var/www/purescience/downloads writable (or $PURESCIENCE_DEPLOY_HOST, default root@115.29.13.33).
# After upload it re-reads the public URLs (curl) and compares bytes + sha256 with the manifest; any
# mismatch exits 1 so a half-published channel is louder than a silent one.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEY=${PURESCIENCE_DEPLOY_KEY:-$HOME/.ssh/purescience_deploy}
HOST=${PURESCIENCE_DEPLOY_HOST:-root@115.29.13.33}
PUBLIC=https://purescience.work/download/purebio-agent
DEST=/var/www/purescience/downloads/purebio-agent
BUNDLE_DIR=${PURESCIENCE_PUREBIO_BUNDLE_DIR:-$ROOT/out/purebio-agent}

PLAN=0
SKIP_BUILD=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --plan) PLAN=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "error: unknown option $1" >&2; exit 2 ;;
  esac
done

if [ "$PLAN" != "1" ] && [ "$SKIP_BUILD" != "1" ]; then
  echo "==> building the PureBio-agent runtime bundle"
  node "$ROOT/scripts/build-purebio-runtime.mjs" --quiet
fi

MANIFEST="$BUNDLE_DIR/manifest.json"
[ -f "$MANIFEST" ] || { echo "error: no bundle manifest at $MANIFEST (run npm run build:purebio-runtime)" >&2; exit 1; }

# Reads one field out of the manifest; fails loudly when the manifest is malformed for publishing.
# Kept to one line and no shell text tools on purpose: this runs under Git Bash on the Windows CI too,
# where a multi-line `node -e` argument and wc/shasum output are not worth betting a publish on.
manifest_field() {
  node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];if(v===undefined||v===null||v==="")process.exit(1);process.stdout.write(String(v))' "$MANIFEST" "$1"
}

VERSION="$(manifest_field version || true)"
SHA256="$(manifest_field sha256 || true)"
BYTES="$(manifest_field bytes || true)"
[ -n "$VERSION" ] && [ -n "$SHA256" ] && [ -n "$BYTES" ] || {
  echo "error: $MANIFEST is missing version/sha256/bytes" >&2
  exit 1
}
# The version is a URL path segment and a directory name on the host: one safe segment only.
case "$VERSION" in
  *[!A-Za-z0-9._-]*|.|..) echo "error: unsafe version '$VERSION' in $MANIFEST" >&2; exit 1 ;;
esac
case "$SHA256" in
  *[!0-9a-f]*) echo "error: sha256 in $MANIFEST is not lowercase hex" >&2; exit 1 ;;
esac
[ "${#SHA256}" = "64" ] || { echo "error: sha256 in $MANIFEST is not 64 hex characters" >&2; exit 1; }

ENTRY="$BUNDLE_DIR/purebio-agent.cjs"
[ -f "$ENTRY" ] || { echo "error: no entry at $ENTRY" >&2; exit 1; }
# Bytes and digest together, computed by the one tool every platform here already has to have: node.
ENTRY_DIGEST="$(node -e 'const fs=require("fs"),c=require("crypto");const b=fs.readFileSync(process.argv[1]);process.stdout.write(b.length+" "+c.createHash("sha256").update(b).digest("hex"))' "$ENTRY")"
LOCAL_BYTES="${ENTRY_DIGEST%% *}"
LOCAL_SHA="${ENTRY_DIGEST##* }"
if [ "$LOCAL_BYTES" != "$BYTES" ]; then
  echo "error: entry is $LOCAL_BYTES B, manifest says $BYTES B" >&2
  exit 1
fi
if [ "$LOCAL_SHA" != "$SHA256" ]; then
  echo "error: entry sha256 $LOCAL_SHA != manifest $SHA256" >&2
  exit 1
fi

if [ "$PLAN" = "1" ]; then
  printf 'version=%s\nsha256=%s\nbytes=%s\ndest=%s\npublic=%s\nsource=%s\n' \
    "$VERSION" "$SHA256" "$BYTES" "$DEST" "$PUBLIC" "$BUNDLE_DIR"
  exit 0
fi

echo "== publishing PureBio-agent runtime v$VERSION ($BYTES B, sha256 $SHA256)"
ssh -n -i "$KEY" -o ConnectTimeout=15 -o ServerAliveInterval=15 "$HOST" \
  "mkdir -p $DEST/$VERSION" || { echo "error: cannot reach $HOST" >&2; exit 1; }

upload() {
  local from="$1" to="$2" attempt=1
  while [ "$attempt" -le 3 ]; do
    if scp -C -i "$KEY" -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=6 \
      "$from" "$HOST:$to"; then
      return 0
    fi
    echo "   attempt $attempt failed for $to; retrying"
    attempt=$((attempt + 1))
    sleep 5
  done
  return 1
}

upload "$ENTRY" "$DEST/$VERSION/purebio-agent.cjs" || { echo "error: entry upload failed" >&2; exit 1; }
upload "$MANIFEST" "$DEST/$VERSION/manifest.json" || { echo "error: version manifest upload failed" >&2; exit 1; }
# latest.json is written AFTER the version's bytes are in place: a reader that sees the new channel
# manifest always finds the entry it names.
upload "$MANIFEST" "$DEST/latest.json" || { echo "error: latest.json upload failed" >&2; exit 1; }

echo "== verifying the far side and the public URLs"
REMOTE_SHA="$(ssh -n -i "$KEY" -o ConnectTimeout=15 "$HOST" \
  "if command -v sha256sum >/dev/null 2>&1; then sha256sum $DEST/$VERSION/purebio-agent.cjs; else shasum -a 256 $DEST/$VERSION/purebio-agent.cjs; fi | awk '{print \$1}'" \
  | tr -d '[:space:]')"
[ "$REMOTE_SHA" = "$SHA256" ] || { echo "FAIL remote entry sha256 $REMOTE_SHA != $SHA256" >&2; exit 1; }

# The public check reads what an installer would read: latest.json must name this version and pin this
# sha256, and the entry fetched from the public URL must hash to it.
PUBLIC_LATEST="$(curl -sS --noproxy '*' --max-time 20 "$PUBLIC/latest.json" || true)"
printf '%s' "$PUBLIC_LATEST" | node -e 'let raw="";process.stdin.on("data",(c)=>(raw+=c)).on("end",()=>{let m;try{m=JSON.parse(raw)}catch{process.exit(1)}if(m.version!==process.argv[1]||m.sha256!==process.argv[2])process.exit(1)})' "$VERSION" "$SHA256" || { echo "FAIL $PUBLIC/latest.json does not name v$VERSION with sha256 $SHA256" >&2; exit 1; }

PUBLIC_ENTRY="$(mktemp)"
trap 'rm -f "$PUBLIC_ENTRY"' EXIT
curl -fsS --noproxy '*' --max-time 60 -o "$PUBLIC_ENTRY" "$PUBLIC/$VERSION/purebio-agent.cjs" \
  || { echo "FAIL $PUBLIC/$VERSION/purebio-agent.cjs is not fetchable" >&2; exit 1; }
PUBLIC_DIGEST="$(node -e 'const fs=require("fs"),c=require("crypto");const b=fs.readFileSync(process.argv[1]);process.stdout.write(b.length+" "+c.createHash("sha256").update(b).digest("hex"))' "$PUBLIC_ENTRY")"
PUBLIC_BYTES="${PUBLIC_DIGEST%% *}"
PUBLIC_SHA="${PUBLIC_DIGEST##* }"
[ "$PUBLIC_BYTES" = "$BYTES" ] || { echo "FAIL public entry is $PUBLIC_BYTES B, expected $BYTES B" >&2; exit 1; }
[ "$PUBLIC_SHA" = "$SHA256" ] || { echo "FAIL public entry sha256 $PUBLIC_SHA != $SHA256" >&2; exit 1; }

echo "ok   latest.json names v$VERSION with this sha256"
echo "ok   $VERSION/purebio-agent.cjs fetched from the public URL: $PUBLIC_BYTES B, sha256 $PUBLIC_SHA"
echo "     remote sha256=$REMOTE_SHA version=$VERSION"
echo "== done: $PUBLIC/latest.json now names v$VERSION"
