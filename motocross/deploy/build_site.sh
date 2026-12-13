#!/usr/bin/env bash
# Build the motocross site (its own Vercel project, like the rally's) into a folder, ready for `vercel deploy`.
#   MX_API=https://... PITWALL_API=https://... motocross/deploy/build_site.sh [out_dir]   (default /tmp/pitwall-mx-site)
# It is motocross/viewer (without the local replays and the bike model sources) plus the few shared files it borrows
# from the Grand Prix site (styles, UI components), and a config.js that says where the motocross server and the
# Grand Prix server (accounts) are.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-/tmp/pitwall-mx-site}"
: "${MX_API:?set MX_API, the motocross server's public URL}"
: "${PITWALL_API:?set PITWALL_API, the Grand Prix server's public URL (accounts)}"
PITWALL_SITE="${PITWALL_SITE:-https://pitwalls.vercel.app}"
RALLY_SITE="${RALLY_SITE:-https://pitwalls-rally.vercel.app}"
keep=""; [ -d "$OUT/.vercel" ] && keep="$(mktemp -d)" && cp -r "$OUT/.vercel" "$keep/"
rm -rf "$OUT"; mkdir -p "$OUT/css" "$OUT/js/ui"
# the viewer, minus what only exists for local work (events/ and replays/ are generated; bike/src, bike/dev are sources)
tar -C "$ROOT/motocross/viewer" --exclude=./events --exclude=./replays --exclude=./dist --exclude=./bike/src \
    --exclude=./bike/dev --exclude=./vercel.json --exclude='__pycache__' -cf - . | tar -C "$OUT" -xf -
cp "$ROOT/static/css/tokens.css" "$ROOT/static/css/components.css" "$ROOT/static/css/app.css" "$OUT/css/"
cp "$ROOT/static/js/fmt.js" "$OUT/js/"
cp "$ROOT/static/js/ui/components.js" "$OUT/js/ui/"
cat > "$OUT/config.js" <<CFG
window.MX_API = "$MX_API";
window.PITWALL_API = "$PITWALL_API";
window.PITWALL_SITE = "$PITWALL_SITE";
window.RALLY_SITE = "$RALLY_SITE";
CFG
sed -e '/"buildCommand"\|"outputDirectory"/d' "$ROOT/motocross/viewer/vercel.json" > "$OUT/vercel.json"
[ -n "$keep" ] && cp -r "$keep/.vercel" "$OUT/" && rm -rf "$keep"
echo "motocross site built in $OUT"
