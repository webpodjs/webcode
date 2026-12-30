#!/bin/sh
# Stages the two sites' static assets from a WebCode build (dist/, scripts/build.mjs):
#   app/dist/public: dist/web (the embed page, and vscode-web under vscode/<commit>/), without webpod/: pods boot in
#     the execution origin, from its own copies of webpod's files (webpodjs/webpod-exec), not from the app's; a
#     compressible file over 16 MiB as its precompressed copies only (precompressed.mjs; README.md, "Compression")
#   cdn/dist/public/<quality>/<commit>/out/...: the webview frame (pre/) and the web worker extension host frame with
#     its service worker (below WEBCODE_CDN_PATH/ when it is set: staging's, deploy.sh)
# with each site's _headers. Fails on a file over 22 MiB, under Workers static assets' 25 MiB limit. The commit and
# quality are the ones the workbench puts into the frame URLs (product.json's commit and quality, which
# dist/manifest.json repeats).
# Usage: deploy/build.sh [<dist>]   (default: dist)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dist=$(cd "${1:-$here/../dist}" && pwd)
product="$dist/manifest.json"
[ -f "$product" ] || { echo "no $product: build WebCode first" >&2; exit 1; }
field() { node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(String(p[process.argv[2]] ?? ""))' "$product" "$1"; }
commit=$(field commit)
quality=$(field quality)
[ -n "$commit" ] && [ -n "$quality" ] || { echo "$product has no commit or quality" >&2; exit 1; }

rm -rf "$here/app/dist" "$here/cdn/dist"
mkdir -p "$here/app/dist/public"
for f in "$dist/web"/* "$dist/web"/.[!.]*; do
  [ -e "$f" ] && [ "$(basename "$f")" != webpod ] && cp -R "$f" "$here/app/dist/public/"
done
# Cloudflare compresses the assets itself (by Content-Type) and does not serve precompressed copies: they stay out.
# Only the copies: a .br or .gz next to the file it compresses (the server's tree chunks, server-tree.<hash>.gz, are
# files of their own).
find "$here/app/dist/public" -type f \( -name '*.br' -o -name '*.gz' \) -exec sh -c 'for f; do [ -e "${f%.*}" ] && rm "$f"; done; true' sh {} +
# But a file too large for static assets (or close: the workbench's main bundle) goes as its copies, which the
# Worker serves (app/src/precompressed.js).
node "$here/precompressed.mjs" "$here/app/dist/public" 16777216
cp "$here/app/_headers" "$here/app/dist/public/_headers"

# The frames, and their copies below site/ for WebCode's tab on a site's partition, which frame nothing else (cdn/_headers).
for out in "$here/cdn/dist/public/${WEBCODE_CDN_PATH:+$WEBCODE_CDN_PATH/}$quality/$commit/out" "$here/cdn/dist/public/${WEBCODE_CDN_PATH:+$WEBCODE_CDN_PATH/}site/$quality/$commit/out"; do
  for f in vs/workbench/contrib/webview/browser/pre vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html vs/workbench/services/extensions/worker/webWorkerExtensionHostServiceWorker.js; do
    [ -e "$dist/web/vscode/$commit/out/$f" ] || { echo "missing $dist/web/vscode/$commit/out/$f" >&2; exit 1; }
    mkdir -p "$out/$(dirname "$f")"
    cp -R "$dist/web/vscode/$commit/out/$f" "$out/$f"
  done
done
cp "$here/cdn/_headers" "$here/cdn/dist/public/_headers"

# Workers static assets take files up to 25 MiB: a file over 22 MiB fails the build (CI's too) before a deploy does.
big=$(find "$here/app/dist/public" "$here/cdn/dist/public" -type f -size +22528k)
if [ -n "$big" ]; then
  echo "over 22 MiB (Workers static assets take files up to 25 MiB):" >&2
  echo "$big" >&2
  exit 1
fi
near=$(find "$here/app/dist/public" "$here/cdn/dist/public" -type f -size +16384k)
[ -z "$near" ] || { echo "over 16 MiB, not compressible (the build fails at 22 MiB):"; echo "$near"; }
echo "app: $here/app/dist/public; cdn: ${WEBCODE_CDN_PATH:+$WEBCODE_CDN_PATH/}$quality/$commit"
