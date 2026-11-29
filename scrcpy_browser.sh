#!/bin/sh
# scrcpy_browser — run scrcpy in a web browser window (Linux/macOS, for development).
# Usage:  ./scrcpy_browser.sh [--wifi 192.168.1.10] [--serial <serial>]
# Normal desktop scrcpy is unchanged: run scrcpy (see README.md).
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
    echo "Node.js is required. Install Node.js LTS from https://nodejs.org/ and try again." >&2
    exit 1
fi
exec node browser/server.js "$@"
