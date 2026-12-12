#!/bin/bash
# Instagram Tools — build a distributable extension zip.
#
# The Chrome Web Store requires manifest.json at the ROOT of the uploaded zip.
# Usage: scripts/package.sh [output-dir]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="$(python3 -c "import json;print(json.load(open('$ROOT/manifest.json'))['version'])")"
NAME="instagramtools-$VERSION"
ZIP="$OUT_DIR/$NAME.zip"

mkdir -p "$OUT_DIR"
rm -f "$ZIP"

cd "$ROOT"
zip -r -q "$ZIP" \
  manifest.json \
  src/ \
  icons/ \
  -x '*.DS_Store' '*/__pycache__/*'

echo "Packaged $NAME"
echo "  $ZIP"
echo "Install: chrome://extensions -> Developer mode -> Load unpacked (after extracting)"
