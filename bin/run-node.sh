#!/usr/bin/env bash
set -euo pipefail

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in \
    "$HOME/.local/share/fnm/aliases/default/bin/node" \
    "$HOME/.nvm/current/bin/node" \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node"; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(find_node)" || {
  echo "session-digest: node executable not found" >&2
  exit 1
}

exec "$NODE_BIN" --no-warnings "$@"
