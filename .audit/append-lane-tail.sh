#!/usr/bin/env bash
# For a file where both sides only appended at the end: keep ours and append
# the lines the lane added (its diff against the base must be additions only).
set -euo pipefail
file=$1; lane=$2; base=${3:-8a7e849}
[ "$(git diff "$base" "$lane" --numstat -- "$file" | cut -f2)" = 0 ] || { echo "$file: lane diff has deletions" >&2; exit 1; }
git checkout --ours -- "$file"
git diff "$base" "$lane" -- "$file" | grep '^+' | grep -v '^+++' | sed 's/^+//' >> "$file"
echo "$file: appended $(git diff "$base" "$lane" --numstat -- "$file" | cut -f1) lines from $lane"
