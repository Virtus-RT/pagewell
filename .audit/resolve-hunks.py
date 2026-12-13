#!/usr/bin/env python3
"""Resolve conflict hunks in order. usage: resolve-hunks.py FILE SPEC...
SPEC per hunk: ours | theirs | both | both:<joiner with \\n escapes>"""
import re, sys, pathlib
path, specs = sys.argv[1], sys.argv[2:]
s = pathlib.Path(path).read_text()
pat = re.compile(r"<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n", re.S)
i = 0
def pick(m):
    global i
    spec = specs[i] if i < len(specs) else specs[-1]; i += 1
    ours, theirs = m.group(1), m.group(2)
    if spec == "ours": return ours
    if spec == "theirs": return theirs
    joiner = spec[5:].encode().decode("unicode_escape") if spec.startswith("both:") else ""
    return ours + joiner + theirs
out, n = pat.subn(pick, s)
assert n == len(specs) or len(specs) == 1, f"{path}: {n} hunks, {len(specs)} specs"
pathlib.Path(path).write_text(out)
print(f"{path}: {n} hunks resolved")
