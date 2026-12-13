#!/usr/bin/env bash
# Vercel's build step for the motocross project (root directory motocross/viewer, set in motocross/viewer/vercel.json):
# builds the site into motocross/viewer/dist. Server URLs default to the PITWALL host (the motocross server is published
# on Tailscale funnel's third port, 10000: 443 is the Grand Prix, 8443 the rally); set MX_API / PITWALL_API as Vercel
# environment variables to point it somewhere else.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export MX_API="${MX_API:-https://pyzhost.tailca0a48.ts.net:10000}"
export PITWALL_API="${PITWALL_API:-https://pyzhost.tailca0a48.ts.net}"
tmp="$(mktemp -d)/site"
bash "$HERE/build_site.sh" "$tmp"
rm -rf "$HERE/../viewer/dist"
cp -r "$tmp" "$HERE/../viewer/dist"
rm -f "$HERE/../viewer/dist/vercel.json"
echo "motocross site ready in motocross/viewer/dist"
