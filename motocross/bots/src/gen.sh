#!/bin/bash
# Regenerate bots/tuned.py, bots/steady.py, bots/adaptive.py from the shared body (family.py) and each bot's
# header (hdr/<bot>.txt: docstring + personality constants). Edit those, then run: bash bots/src/gen.sh
here="$(cd "$(dirname "$0")" && pwd)"
for b in tuned steady adaptive; do
  python3 - "$here" "$b" <<'PY'
import sys, os
here, b = sys.argv[1], sys.argv[2]
h = open(os.path.join(here, "hdr", b + ".txt")).read()
s = open(os.path.join(here, "family.py")).read()
open(os.path.join(here, "..", b + ".py"), "w").write(s.replace("#@@HEADER@@\n", h))
PY
done
