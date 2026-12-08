#!/bin/sh
# Stages the two sites' static assets from a WebCode build (dist/, scripts/build.mjs):
#   app/dist/public: dist/web as is (the embed page, and vscode-web under vscode/<commit>/)
#   cdn/dist/public/<quality>/<commit>/out/...: the webview frame (pre/) and the web worker extension host frame
# with each site's _headers. The commit and quality are the ones the workbench puts into the frame URLs
# (product.json's commit and quality, which dist/manifest.json repeats).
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
cp -R "$dist/web/." "$here/app/dist/public/"
# Cloudflare compresses the assets itself (by Content-Type) and does not serve precompressed copies: they stay out.
find "$here/app/dist/public" -type f \( -name '*.br' -o -name '*.gz' \) -delete
cp "$here/app/_headers" "$here/app/dist/public/_headers"

out="$here/cdn/dist/public/$quality/$commit/out"
for f in vs/workbench/contrib/webview/browser/pre vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html; do
  [ -e "$dist/web/vscode/$commit/out/$f" ] || { echo "missing $dist/web/vscode/$commit/out/$f" >&2; exit 1; }
  mkdir -p "$out/$(dirname "$f")"
  cp -R "$dist/web/vscode/$commit/out/$f" "$out/$f"
done
cp "$here/cdn/_headers" "$here/cdn/dist/public/_headers"
echo "app: $here/app/dist/public; cdn: $quality/$commit"
