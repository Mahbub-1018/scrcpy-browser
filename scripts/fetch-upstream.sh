#!/bin/sh
# Download the official scrcpy release (Linux/macOS, for development).
# Verifies the SHA-256 checksum, then extracts it next to this script.
# Usage: ./scripts/fetch-upstream.sh [linux-x86_64|macos-aarch64|macos-x86_64]
set -e
VERSION=5.0.1
ARCH="${1:-linux-x86_64}"
case "$ARCH" in
  linux-x86_64) SHA=9f969d30cc574816077edecda65719c1c70b0aee1df1ba5fa00779ac07b8fd6e ;;
  macos-aarch64) SHA=33611e51977a8289e2e124b220f727895181ef2eb9060e0987a4dc2db9cf0d6b ;;
  macos-x86_64) SHA=31a5467a9e907f162b093267cbbab1276b15c6e709c2ea8159566a8d165beb50 ;;
  *) echo "Unknown arch: $ARCH" >&2; exit 1 ;;
esac
# (Hashes verified against SHA256SUMS.txt on the v5.0.1 release page.)
TARBALL="scrcpy-$ARCH-v$VERSION.tar.gz"
URL="https://github.com/Genymobile/scrcpy/releases/download/v$VERSION/$TARBALL"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
echo "Downloading $URL ..."
curl -L -o "$TARBALL" "$URL"
ACTUAL="$(sha256sum "$TARBALL" | cut -d' ' -f1)"
if [ "$ACTUAL" != "$SHA" ]; then echo "SHA-256 mismatch: got $ACTUAL" >&2; rm -f "$TARBALL"; exit 1; fi
echo "SHA-256 OK."
tar xzf "$TARBALL"
rm -f "$TARBALL"
echo "Done. scrcpy is in scrcpy-$ARCH-v$VERSION/"
