#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="$SCRIPT_DIR${PYTHONPATH:+:$PYTHONPATH}"

PYTHON_BIN="python3"
if ! "$PYTHON_BIN" -c "import gi" >/dev/null 2>&1; then
  PYTHON_BIN="/usr/bin/python3"
fi

exec "$PYTHON_BIN" -m appimage_installer.main "$@"
