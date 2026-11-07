#!/bin/bash
# Instagram Tools — test runner
set -euo pipefail

echo "=== Syntax checks ==="
node --check src/popup.js
node --check src/background.js
node --check src/util.js
python3 -c "import json; json.load(open('manifest.json'))"
echo "Syntax checks passed."

echo ""
echo "=== Test suite ==="
node --test tests/*.test.js
echo "All tests passed."

echo ""
echo "=== All checks complete ==="
