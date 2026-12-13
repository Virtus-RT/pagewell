#!/usr/bin/env bash
# Lanes branched before the skill renamed its binary to `pagewell`; their doc
# insertions still say `pagewellctl`. The package folder keeps its name.
set -euo pipefail
cd "$(dirname "$0")/.." || exit 1
perl -pi -e 's{(?<!packages/)(?<!\@pagewell/)pagewellctl}{pagewell}g' skills/pagewell/*.md
grep -c pagewellctl skills/pagewell/*.md || true
