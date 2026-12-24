#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -x "$SCRIPT_DIR/.venv/bin/python3" ]]; then
    PYTHON_BIN="$SCRIPT_DIR/.venv/bin/python3"
else
    PYTHON_BIN="python3"
fi

if ! "$PYTHON_BIN" -c "import PySide6, psutil" >/dev/null 2>&1; then
    STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/io.github.andranik136.MatrixMonitor"
    mkdir -p "$STATE_DIR"
    printf '[%s] Missing PySide6 or psutil in %s\n' "$(date -Is)" "$PYTHON_BIN" >> "$STATE_DIR/crash.log"
    echo "Error: PySide6 and psutil are required for $PYTHON_BIN (or use the AppImage)." >&2
    exit 1
fi

exec "$PYTHON_BIN" "$SCRIPT_DIR/main.py" "$@"
