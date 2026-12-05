#!/usr/bin/env bash
# Ships the committed code to a server over SSH and brings it up there. Run from any machine
# that can SSH to the server (macOS, Linux, WSL or Git Bash on Windows):
#
#   deploy/deploy.sh ubuntu@203.0.113.10 business.example.co.za
#   deploy/deploy.sh ubuntu@203.0.113.10 business.example.co.za --demo
#
# Only committed files are sent (git archive HEAD); .env stays on the server and is never
# overwritten. Each release replaces ~/business-os; the one before is kept in
# ~/business-os.previous. Set REMOTE_DIR to use another directory under the login's home.
set -euo pipefail

TARGET="${1:-}"
DOMAIN="${2:-}"
EXTRA="${3:-}"
if [[ -z "$TARGET" || -z "$DOMAIN" ]]; then
  echo "usage: $0 <user@server> <domain> [--demo]" >&2
  exit 2
fi
DIR="${REMOTE_DIR:-business-os}"
case "$DIR" in /*|*..*|*" "*) echo "REMOTE_DIR must be a plain path under the home directory" >&2; exit 2 ;; esac

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
if ! git -C "$ROOT" diff --quiet HEAD -- 2>/dev/null; then
  echo "Note: uncommitted changes are not deployed; only commit $(git -C "$ROOT" rev-parse --short HEAD) is."
fi
RELEASE="$(git -C "$ROOT" rev-parse --short HEAD)"

# One SSH connection for every step, so a password or key passphrase is asked for once.
SOCK="$(mktemp -u "${TMPDIR:-/tmp}/bos-ssh.XXXXXX")"
SSH=(ssh -o ControlMaster=auto -o ControlPath="$SOCK" -o ControlPersist=120)
trap '"${SSH[@]}" -O exit "$TARGET" >/dev/null 2>&1 || true' EXIT

echo "== Sending release $RELEASE to $TARGET:~/$DIR"
git -C "$ROOT" archive --format=tar HEAD | "${SSH[@]}" "$TARGET" "
  set -e
  rm -rf '$DIR.incoming' && mkdir -p '$DIR.incoming'
  tar -x -C '$DIR.incoming'
  echo '$RELEASE' > '$DIR.incoming/.release'
  if [ -f '$DIR/.env' ]; then cp -p '$DIR/.env' '$DIR.incoming/.env'; fi
  rm -rf '$DIR.previous'
  if [ -d '$DIR' ]; then mv '$DIR' '$DIR.previous'; fi
  mv '$DIR.incoming' '$DIR'
"

echo "== Starting on the server"
"${SSH[@]}" -t "$TARGET" "bash '$DIR/deploy/server-up.sh' '$DOMAIN' $EXTRA"
