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
# "Why these origins"); WEBCODE_PARTITIONS (the sites' partition origins, with {key}: production's
# https://{key}-code.webpodapps.top, staging's https://{key}-code-staging.webpodapps.top; empty: none) and WEBCODE_SITE_FRAMES
# (the frames there, default https://{{uuid}}.webpodjs.com/site/{{quality}}/{{commit}}; staging's .../stg/site/...); wrangler's own
# (CLOUDFLARE_API_TOKEN, ...).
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
# lib/vscode-web must be that build's workbench: one left by another build (an earlier deploy's dist/) went under this
# commit's path, and its server and frames refused it ("version mismatch"). The commit a workbench was built with is
# in its product configuration.
commit=$(node -p 'require(process.argv[1]).commit' "$root/dist/manifest.json")
workbench_commit() { grep -oE '"?commit"?: ?"[0-9a-f]{40}"' "$1/out/vs/workbench/workbench.web.main.internal.js" 2>/dev/null | head -n 1 | grep -oE '[0-9a-f]{40}' || true; }
if [ "$(workbench_commit "$root/lib/vscode-web")" != "$commit" ]; then
  [ -d "$root/dist/web/vscode/$commit" ] || { echo "lib/vscode-web is not the workbench of $commit (dist/manifest.json), and there is no dist/web/vscode/$commit" >&2; exit 1; }
  [ ! -d "$root/lib/vscode-web" ] || echo "deploy: lib/vscode-web is the workbench of $(workbench_commit "$root/lib/vscode-web"), not $commit: taking dist/web/vscode/$commit's"
  rm -rf "$root/lib/vscode-web" && mkdir -p "$root/lib" && cp -R "$root/dist/web/vscode/$commit" "$root/lib/vscode-web"
  [ "$(workbench_commit "$root/lib/vscode-web")" = "$commit" ] || { echo "dist/web/vscode/$commit is not the workbench of $commit" >&2; exit 1; }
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
# The frames of WebCode's tab on a site's partition: their copies below site/ (build.sh, cdn/_headers), as the sites'
# Worker's SITE_FRAMES (app/wrangler.toml).
site_frames='https://{{uuid}}.webpodjs.com/site/{{quality}}/{{commit}}'
if [ "$env" = staging ]; then site_frames='https://{{uuid}}.webpodjs.com/stg/site/{{quality}}/{{commit}}'; fi
export VITE_WEBCODE_SITE_FRAMES="${WEBCODE_SITE_FRAMES:-$site_frames}"
# The sites' partitions (docs/embedding.md, "Sites apart"), as app/wrangler.toml's PARTITIONS: the page's and the Worker's.
partitions=""
if [ "$env" = production ]; then partitions='https://{key}-code.webpodapps.top'; fi
if [ "$env" = staging ]; then partitions='https://{key}-code-staging.webpodapps.top'; fi
export VITE_WEBCODE_PARTITIONS="${WEBCODE_PARTITIONS-$partitions}"
# Production's page takes over what WebCode's former origin keeps, on a first visit (web/src/appDataMigration.ts).
if [ "$env" = production ]; then export VITE_WEBCODE_MIGRATE_FROM="${WEBCODE_MIGRATE_FROM-https://webpod.top}"; fi
export WEBCODE_EXEC_URL="${WEBCODE_EXEC_URL:-https://webpodexec.top/}"
export WEBCODE_EXEC_SAME_SITE_URL="${WEBCODE_EXEC_SAME_SITE_URL-https://exec.webpod.top/webpod/v$version/}"
export WEBCODE_EXEC_SAME_SITE="${WEBCODE_EXEC_SAME_SITE:-webkit}"
echo "deploy: frames $VITE_WEBCODE_FRAMES, execution origin $WEBCODE_EXEC_URL, on the app's site ${WEBCODE_EXEC_SAME_SITE_URL:-none} ($WEBCODE_EXEC_SAME_SITE), sites' partitions ${VITE_WEBCODE_PARTITIONS:-none}"
# The page with these addresses (the workbench and the server stay as they are; dist/web is then the deployment's, not
# for vite preview); no precompressed copies, which build.sh leaves out.
node "$root/scripts/build.mjs" embedder --no-precompress
sh "$here/build.sh" "$root/dist"

# Before anything is deployed: the staged sites are one build's, dist/manifest.json's commit: the page's workbench (its
# product configuration and its path), the server's (dist/server/product.json and the server pack's
# builtin-extensions.json, which the page checks against the workbench) and the cdn's frames.
fail_commit() { echo "deploy: $1 is $2, not $commit (dist/manifest.json): not deploying" >&2; exit 1; }
public="$here/app/dist/public"
for d in "$public"/vscode/*/; do [ "$(basename "$d")" = "$commit" ] || fail_commit "the app's workbench directory vscode/$(basename "$d")" "another commit's"; done
c=$(workbench_commit "$root/dist/web/vscode/$commit"); [ "$c" = "$commit" ] || fail_commit "the page's workbench (dist/web/vscode/$commit)" "${c:-unknown}"
c=$(node -p 'require(process.argv[1]).commit' "$root/dist/server/product.json" 2>/dev/null || true); [ "$c" = "$commit" ] || fail_commit "the server (dist/server/product.json)" "${c:-unknown}"
c=$(node -p 'require(process.argv[1]).commit' "$public/webcode-server/builtin-extensions.json" 2>/dev/null || true); [ "$c" = "$commit" ] || fail_commit "the server pack (webcode-server/builtin-extensions.json)" "${c:-unknown}"
quality=$(node -p 'require(process.argv[1]).quality' "$root/dist/manifest.json")
[ -d "$here/cdn/dist/public/${WEBCODE_CDN_PATH:+$WEBCODE_CDN_PATH/}$quality/$commit" ] || fail_commit "the cdn's frames (${WEBCODE_CDN_PATH:+$WEBCODE_CDN_PATH/}$quality/<commit>)" "missing"
echo "deploy: one build, $commit: the workbench, the server, the server pack and the frames"

for site in $sites; do
  (cd "$here/$site" && npm install --no-audit --no-fund && npm test)
done
for site in $sites; do
  (cd "$here/$site" && if [ -n "$env" ]; then npx wrangler deploy --env "$env"; else npx wrangler deploy; fi)
  # The sites' partitions: the app's files and code, a Worker of their own (app/wrangler.toml, *-sites).
  if [ "$site" = app ] && { [ "$env" = production ] || [ "$env" = staging ]; }; then
    (cd "$here/app" && npx wrangler deploy --env "$env-sites")
  fi
done
