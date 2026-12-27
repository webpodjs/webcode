#!/bin/sh
# Copyright (c) WebCode contributors.
# Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
#
# Deploys WebCode's two sites (README.md, "Deploy") from a build of the repository (node scripts/build.mjs, dist/, or
# CI's webcode-dist artifact unpacked into dist/ of a checkout of the same commit):
# builds the embed page again with the deployment's addresses (the frames' domain, the execution origin), stages the
# sites (build.sh), runs their tests and deploys them with wrangler, the cdn first (the page points at its files).
#
# Usage: deploy/deploy.sh [--env <environment>] [cdn] [app]   (default: both, wrangler.toml's top level)
#   --env production   code.webpod.top (and webpod.top, its former host) and *.webpodjs.com
#   --env staging      staging.webpod.top (and workers.dev) and its own frames, *.webpodjs.com/stg/
# Environment: WEBCODE_FRAMES (default https://{{uuid}}.webpodjs.com/{{quality}}/{{commit}}; staging's
# https://{{uuid}}.webpodjs.com/stg/{{quality}}/{{commit}}, with WEBCODE_CDN_PATH=stg for build.sh), WEBCODE_EXEC_URL
# (default https://webpodexec.top/, where the page's WebPod version has its files under webpod/v<version>/: the Vite
# plugin's executionOrigin.url), WEBCODE_EXEC_SAME_SITE_URL (the execution origin
# on the app's own site, default exec.webpod.top's files of that version; empty: none) and WEBCODE_EXEC_SAME_SITE (where
# the page uses it: webkit, the default, for Safari and every browser on iPhone and iPad; ios; all; none) (README.md,
# "Why these origins"); wrangler's own (CLOUDFLARE_API_TOKEN, ...).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
env=""
sites=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env) env="$2"; shift 2 ;;
    app|cdn) sites="$sites $1"; shift ;;
    *) echo "usage: deploy/deploy.sh [--env <environment>] [cdn] [app]" >&2; exit 2 ;;
  esac
done
[ -n "$sites" ] || sites="cdn app"
[ -f "$root/dist/manifest.json" ] || { echo "no dist/manifest.json: build WebCode first (node scripts/build.mjs)" >&2; exit 1; }

# A build's dist/ without its checkout (CI's webcode-dist artifact): the page is built on the workbench in dist/web.
commit=$(node -p 'require(process.argv[1]).commit' "$root/dist/manifest.json")
if [ ! -d "$root/lib/vscode-web" ]; then
  [ -d "$root/dist/web/vscode/$commit" ] || { echo "no lib/vscode-web and no dist/web/vscode/$commit" >&2; exit 1; }
  mkdir -p "$root/lib" && cp -R "$root/dist/web/vscode/$commit" "$root/lib/vscode-web"
fi

version=$(node -p 'require(process.argv[1]).version' "$root/web/webpod.json")
# (the default apart: its braces would end the ${...:-...}) Staging's frames are its own cdn's, below /stg/
# (cdn/wrangler.toml), where build.sh stages them.
frames='https://{{uuid}}.webpodjs.com/{{quality}}/{{commit}}'
if [ "$env" = staging ]; then
  frames='https://{{uuid}}.webpodjs.com/stg/{{quality}}/{{commit}}'
  export WEBCODE_CDN_PATH="${WEBCODE_CDN_PATH-stg}"
fi
export VITE_WEBCODE_FRAMES="${WEBCODE_FRAMES:-$frames}"
# Production's page takes over what WebCode's former origin keeps, on a first visit (web/src/appDataMigration.ts).
if [ "$env" = production ]; then export VITE_WEBCODE_MIGRATE_FROM="${WEBCODE_MIGRATE_FROM-https://webpod.top}"; fi
export WEBCODE_EXEC_URL="${WEBCODE_EXEC_URL:-https://webpodexec.top/}"
export WEBCODE_EXEC_SAME_SITE_URL="${WEBCODE_EXEC_SAME_SITE_URL-https://exec.webpod.top/webpod/v$version/}"
export WEBCODE_EXEC_SAME_SITE="${WEBCODE_EXEC_SAME_SITE:-webkit}"
echo "deploy: frames $VITE_WEBCODE_FRAMES, execution origin $WEBCODE_EXEC_URL, on the app's site ${WEBCODE_EXEC_SAME_SITE_URL:-none} ($WEBCODE_EXEC_SAME_SITE)"
# The page with these addresses (the workbench and the server stay as they are; dist/web is then the deployment's, not
# for vite preview); no precompressed copies, which build.sh leaves out.
node "$root/scripts/build.mjs" embedder --no-precompress
sh "$here/build.sh" "$root/dist"

for site in $sites; do
  (cd "$here/$site" && npm install --no-audit --no-fund && npm test)
done
for site in $sites; do
  (cd "$here/$site" && if [ -n "$env" ]; then npx wrangler deploy --env "$env"; else npx wrangler deploy; fi)
done
