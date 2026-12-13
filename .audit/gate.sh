#!/usr/bin/env bash
# Integration gate: typecheck, lint, tests. Prints one line per check and the test counts.
set -u
cd "$(dirname "$0")/.." || exit 1
out=${1:-/tmp/pagewell-gate}
pnpm -r typecheck >"$out-typecheck.log" 2>&1; tc=$?
pnpm lint >"$out-lint.log" 2>&1; li=$?
pnpm test >"$out-test.log" 2>&1; te=$?
echo "typecheck=$tc lint=$li test=$te head=$(git rev-parse --short HEAD)"
grep -E 'Tests +[0-9]+|ℹ (pass|fail) |^Ran [0-9]+ tests|FAIL|✖' "$out-test.log" | sed 's/^/  /' | head -30
[ "$tc" -eq 0 ] && [ "$li" -eq 0 ] && [ "$te" -eq 0 ]
