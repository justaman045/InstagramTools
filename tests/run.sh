#!/bin/bash
# Instagram Tools — local test runner (mirrors the CI workflow)
set -euo pipefail

echo "=== Syntax checks ==="
node --check src/popup.js
node --check src/background.js
node --check src/util.js
node --check src/page-world.js
python3 -c "import json; json.load(open('manifest.json'))"
python3 scripts/check_html.py src/popup.html
echo "Syntax checks passed."

echo ""
echo "=== Test suite ==="
node --test tests/*.test.js
echo "All tests passed."

echo ""
echo "=== All checks complete ==="
