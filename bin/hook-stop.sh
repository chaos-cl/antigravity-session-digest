#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PAYLOAD="$(cat || true)"

if [ -n "${PAYLOAD:-}" ]; then
  if [ -n "${PLUGIN_DATA:-}" ]; then
    export SESSION_DIGEST_DATA_DIR="$PLUGIN_DATA"
  fi
  export SESSION_DIGEST_HOOK_PAYLOAD="$PAYLOAD"
  "$SCRIPT_DIR/run-node.sh" "$SCRIPT_DIR/../dist/hook-runner.mjs" </dev/null >/dev/null 2>&1 &
fi

printf '{}'
