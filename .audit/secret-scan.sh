#!/usr/bin/env bash
# Scan what this branch adds for credential shapes and credential files. Prints matches; exits 1 on any.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
base=${1:-8a7e849}
hits=$(git diff "$base"..HEAD | grep '^+' | grep -nE 'AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|gh[pous]_[A-Za-z0-9]{30,}|xox[bap]-[A-Za-z0-9-]{20,}|sk-[A-Za-z0-9]{32,}|ExponentPushToken\[[A-Za-z0-9_-]{20,}\]|aws_secret_access_key\s*=|eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}' | cut -c1-160)
files=$(git diff "$base"..HEAD --name-only | grep -iE '\.env$|\.pem$|\.p8$|\.p12$|credentials|google-services' || true)
echo "files changed: $(git diff "$base"..HEAD --name-only | wc -l | tr -d ' ')"
echo "credential-shaped lines: $(printf '%s' "$hits" | grep -c . || true)"
echo "credential files: $(printf '%s' "$files" | grep -c . || true)"
[ -z "$hits" ] && [ -z "$files" ]
