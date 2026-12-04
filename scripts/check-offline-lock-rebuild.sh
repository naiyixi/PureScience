#!/bin/bash
# Rebuild an installed environment from its own explicit lock with the network denied, then run the
# rebuilt interpreter the same way. This is the machine-side proof that an exported lock is usable on a
# second machine: `micromamba list --explicit --md5` is exactly the argv the exporter runs, and
# `create --file <lock> --offline` is exactly what an importer does with it.
#
#   bash scripts/check-offline-lock-rebuild.sh kras-chart
#
# Needs: micromamba on PATH (or MICROMAMBA_BIN), and the package tarballs the lock names already in one
# of the caches below. It refuses to reach the network: a miss is reported, never downloaded.
set -euo pipefail

ENV_NAME="${1:-}"
if [ -z "$ENV_NAME" ]; then
  echo "usage: $0 <installed-env-name>" >&2
  exit 2
fi

RM="${MICROMAMBA_BIN:-$(command -v micromamba || true)}"
if [ -z "$RM" ] || [ ! -x "$RM" ]; then
  echo "micromamba not found; set MICROMAMBA_BIN" >&2
  exit 2
fi

ROOT="${PURESCIENCE_STORAGE_ROOT:-$HOME/.purescience}"
PREFIX="$ROOT/runtime/envs/$ENV_NAME"
if [ ! -d "$PREFIX" ]; then
  echo "no environment at $PREFIX" >&2
  exit 2
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/ps-lock-rebuild-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
LOCK="$WORK/lock.txt"
MAMBA_ROOT="$WORK/mamba"
TARGET="$WORK/rebuilt"
mkdir -p "$MAMBA_ROOT/pkgs"

"$RM" --no-rc list --prefix "$PREFIX" --explicit --md5 > "$LOCK" 2>"$WORK/list.err" || {
  echo "micromamba could not list $ENV_NAME:" >&2
  cat "$WORK/list.err" >&2
  exit 1
}
packages=$(grep -c '^http' "$LOCK" || true)
echo "lock: $packages packages from $PREFIX"

# `micromamba list --explicit` prints a human header ("List of packages in environment: …") and bare
# URLs; `create --file` wants `@EXPLICIT` first and package URLs only. The exporter's
# `normalizeExplicitLock` does exactly this cleanup — reproduce it so the file handed to `create` is the
# file the app would have written.
{
  printf '@EXPLICIT\n'
  grep '^http' "$LOCK" || true
} > "$WORK/explicit.txt"
LOCK="$WORK/explicit.txt"

staged=0
missing=0
while read -r url; do
  file=$(printf '%s' "$url" | sed 's/#.*//' | awk -F/ '{print $NF}')
  src=""
  for dir in "$ROOT/runtime/pkgs" "$HOME/.purescience/runtime/pkgs" "$HOME/PureScience-DEV/runtime/pkgs"; do
    if [ -f "$dir/$file" ]; then src="$dir/$file"; break; fi
  done
  if [ -n "$src" ]; then
    cp -c "$src" "$MAMBA_ROOT/pkgs/$file" 2>/dev/null || cp "$src" "$MAMBA_ROOT/pkgs/$file"
    staged=$((staged + 1))
  else
    echo "not cached: $file" >&2
    missing=$((missing + 1))
  fi
done < <(grep '^http' "$LOCK")
echo "cached here: $staged / $packages (missing $missing)"

if [ "$missing" -gt 0 ]; then
  echo "REFUSING: this machine cannot rebuild $ENV_NAME offline ($missing packages absent)." >&2
  echo "That is the honest answer, not a failure of the lock: the export pre-flight reports the same count." >&2
  exit 3
fi

sandbox() {
  if command -v sandbox-exec >/dev/null 2>&1; then
    sandbox-exec -p '(version 1)(allow default)(deny network*)' "$@"
  else
    "$@"
  fi
}

echo "--- create with the network denied"
sandbox env MAMBA_ROOT_PREFIX="$MAMBA_ROOT" "$RM" --no-rc create -p "$TARGET" --file "$LOCK" --offline -y
echo "create: exit 0"

PY="$TARGET/bin/python"
[ -x "$PY" ] || PY="$TARGET/python.exe"
echo "--- run the rebuilt interpreter with the network denied"
sandbox "$PY" -c "import sys, ssl, sqlite3, zlib; print('python', sys.version.split()[0], '| ssl', ssl.OPENSSL_VERSION.split()[1], '| sqlite', sqlite3.sqlite_version)"
echo "offline rebuild of $ENV_NAME: OK"
