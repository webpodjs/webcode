# Deploying WebCode

WebCode runs on four origins. Two of them are WebCode's own, each a Cloudflare Worker with static assets (this
directory); the other two are webpod's, shared with every webpod app.

| Origin | What | Headers | Where |
|---|---|---|---|
| App (`app/`) | The embed page and vscode-web (`dist/web`, the workbench under `vscode/<commit>/`, cached for good like the page's hashed assets and the server's chunks; the page itself is revalidated); the Open VSX proxy `/_gallery`; the pods' CORS proxy `/_proxy` | COOP `same-origin`, COEP `require-corp`, CORP `cross-origin`, ACAO `*` | `app/` |
| Webview / extension host (`cdn/`) | Per commit: the webview frame (`out/vs/workbench/contrib/webview/browser/pre/`) and the web worker extension host frame; the image proxy `/_img` | COOP `same-origin`, COEP `require-corp`, CORP `cross-origin` | `cdn/`, a domain of its own with a wildcard name per frame |
| Execution | The pod frame (engine, FS, net and host-exec Workers) | webpod's | `webpodexec.top` or a deploy of webpodjs/webpod-exec; in Safari and on iPhone and iPad `exec.webpod.top` (below) |
| Previews | Forwarded ports (`pod.net.expose`) | webpod's | `*.webpodsandbox.top` or a deploy of webpodjs/webpod-sandbox |

## Why these origins

- **The app is cross-origin isolated** (`SharedArrayBuffer` for webpod and for the TypeScript web server's
  project-wide IntelliSense). Everything it loads must allow that: same-origin, CORS, or
  `Cross-Origin-Resource-Policy`.
- **Open VSX** sends CORS headers but no CORP, so the gallery's icons and README images (no-cors images) would be
  blocked; COEP `credentialless` would allow them, but Safari does not support it. The app's Worker proxies the
  gallery under `/_gallery` (same-origin) and rewrites the asset URLs in the gallery's answers to point there
  (`app/src/gallery.js`). product.json points `extensionsGallery` at `/_gallery/vscode/...`. The same module serves
  `/_gallery` in the Vite dev server. It keeps answers in the zone's cache (`caches.default`: a version's files 30
  days, queries 5 minutes; `docs/extensions.md`, "Gallery"), which works on a custom domain, not on workers.dev.
- **Webviews and the web worker extension host** must run on another site than the app (upstream uses
  `{{uuid}}.vscode-cdn.net`, which only has Microsoft's commits). product.json:

  ```json
  "webEndpointUrlTemplate": "https://{{uuid}}.<cdn domain>/{{quality}}/{{commit}}",
  "webviewContentExternalBaseUrlTemplate": "https://{{uuid}}.<cdn domain>/{{quality}}/{{commit}}/out/vs/workbench/contrib/webview/browser/pre/"
  ```

  Upstream asks for COOP/COEP on these frames with the `vscode-coi` query parameter; WebCode's app is always
  isolated, so the cdn origin answers every file with them and static assets serve it all. The extension host frame
  checks that its name is derived from the app's origin (`v--<hash>`, upstream's `parentOrigin`/`salt` check).
- The web worker extension host imports the workbench's worker scripts from the app origin as module scripts, which
  are CORS requests: hence `Access-Control-Allow-Origin: *` on the app's files (all public). Extension files come
  from the pod through the browser-side remote resource provider, which answers with the same headers.
- **Images of other sites in webviews** (Markdown preview, extension READMEs) are fetched by the webview's service
  worker from the cdn origin's `/_img?url=<https URL>` (patch `webview-image-proxy`; the dev server serves `/_img` too) (`cdn/src/image.js`): fetched without credentials, images only (10 MiB at most), answered
  with CORP and a CSP that runs no script.
- **git remotes, GitHub release downloads and Alpine's packages**: the pod reaches them with the browser's `fetch()`, and GitHub's, GitLab's and Bitbucket's git endpoints, github.com's release downloads and their assets, and Alpine's package repositories send no CORS headers: the app's Worker serves a CORS proxy for the pods under `/_proxy` (`app/src/proxy/`, webpod's CORS proxy protocol; a pod has one) for those requests alone: git's smart HTTP to the hosts of `PROXY_GIT_HOSTS` (wrangler.toml, `proxy/git.js`), GitHub release assets, read-only and anonymous (`proxy/github-releases.js`), and the guest's apk's downloads from `dl-cdn.alpinelinux.org/alpine/`, read-only, anonymous and kept by the Worker's cache (packages a day, indexes five minutes: `proxy/alpine.js`). The page routes those hosts through it (`docs/git.md`, "Remotes"; `docs/extensions.md`, "Downloads from GitHub releases"; `docs/python.md`). `PROXY_ORIGINS` is the Origins that may use it, WebCode's execution origin: empty (the default) turns it off, so set it once the execution origin's domain is chosen. git's credentials for a remote (`Authorization`) pass through it: it keeps and logs nothing, and a deployment should not log request headers for it.
- **Sign-in** (extension authentication providers): with COOP `same-origin` a popup loses its opener, so the
  callback page (`web/public/callback.html`) is on the app origin and hands the result back through `localStorage`
  (`web/src/urlCallback.ts`, as upstream's `LocalStorageURLCallbackProvider`).
- **GitHub sign-in** uses GitHub's device code flow (patch `github-device-code-proxy`): it needs only the client id
  of WebCode's OAuth app (with the device flow enabled), no client secret and no redirect back to the page.
  github.com's endpoints send no CORS headers, so the app's Worker proxies the two of them under `/_auth/github`
  (`app/src/auth.js`: those two paths, the device grant only, WebCode's client id in place of the one the
  extension sends). `GITHUB_CLIENT_ID` in `wrangler.toml` is WebCode's app (the dev server uses the same one;
  `WEBCODE_GITHUB_CLIENT_ID` overrides it); empty, the proxy answers 503. GitHub answers some of these requests 429 ("Access to this site has been restricted") when they come from the Worker's addresses, which many share: the proxy asks again, twice at most (on webpod.top, 1 of 8 device code requests in a row was turned down so, and a sign-in failed on it).

- **The execution origin in Safari and on iPhone and iPad.** WebKit's tracking prevention (ITP: Safari on macOS, and
  every browser on iOS and iPadOS) clears all the data of a site that the user never visits, only ever a frame of
  other sites: on `webpodexec.top`, the pods went with it (on iOS within days, or when the browser ends). There the
  page boots its pods in the execution origin on webpod.top's own site, `exec.webpod.top` (`web/src/execOrigin.ts`:
  an iPhone, iPad or iPod in the user agent, a Mac's with a touch screen, or Safari's user agent elsewhere;
  `bootPod({ executionOrigin })`), whose data is webpod.top's, which the user visits. Chrome, Edge and Firefox keep
  `webpodexec.top`. The build gives that origin (`WEBCODE_EXEC_SAME_SITE_URL`, deploy.sh's default
  `https://exec.webpod.top/webpod/v<version>/`; empty: none) and where the page uses it (`WEBCODE_EXEC_SAME_SITE`:
  `webkit`, the default; `ios`; `all`; `none`); `?e2e&execOrigin=same-site` or `cross-site` forces it in a test. Both
  are in `PROXY_ORIGINS`. A pod's files are in the storage of the execution origin it runs in: the pods of one are not
  the other's. The webview and extension host frames (webpodjs.com) and the previews are such frames too: ITP can
  clear what is stored in them (a preview's `localStorage`; the extensions' own state is WebCode's).
- **No cookies.** The app's Worker neither reads nor sets a cookie, and its proxies drop the client's cookies and the
  upstreams' `Set-Cookie` (their tests check it); it must stay so. A pod's code is on another site than the app, but
  on the same-site execution origin (`exec.webpod.top`: Safari, iPhone and iPad) it is on webpod.top's site, where it could set
  cookies for `webpod.top` (cookie tossing): harmless only while nothing of WebCode's depends on cookies. WebPod
  refuses such an execution origin unless the page allows it (`Pod.allowSameSiteExecutionOrigin`): the page does when
  it chooses that origin and it is on the page's site, and the start page then tells what it means.

## Compression

The build writes a Brotli and a gzip copy next to each compressible file (`scripts/precompress.mjs`), about a fifth of the size: the workbench's 26 MB main bundle is 5 MB as Brotli, the server's read-only tree 101 MB as 21 MB. `vite preview` sends them to requests that accept them. Cloudflare's static assets do not serve such copies: the edge compresses by `Content-Type` (text, JavaScript, JSON, SVG, WebAssembly), so `build.sh` leaves them out. It does not compress `application/octet-stream`, the server's trees: those are to be compressed by the pack itself.

But static assets take files up to 25 MiB, and the main bundle is close to that (24.6 MiB). So a compressible file over 16 MiB is uploaded as its two copies only (`precompressed.mjs`; the main bundle's are 4.9 MiB of Brotli and 6.4 MiB of gzip), and the app's Worker answers for it (`app/src/precompressed.js`): no static file has its name, so a request for it comes to the Worker, which sends the Brotli copy's bytes as they are (`Content-Encoding: br`), or the gzip copy, by the request's `Accept-Encoding` (decompressed for a client that takes neither), with the static files' headers and `Vary: Accept-Encoding`. On Cloudflare the Worker sees `br` in every request's `Accept-Encoding`, and the edge decodes the Brotli copy for a client that takes no Brotli (on staging, a request that took gzip alone got gzip and one that took `identity` the file itself); the gzip copy is for a request that comes to the Worker without `br`. Such a file can grow about five times as large before its copies reach the limit, and it goes as Brotli 11, smaller than the edge's own compression; each download of it is a Worker request (a static file's is not), one per load for the main bundle. `build.sh` fails on a file over 22 MiB, and CI runs it on every build: a file that does not compress, or copies that grew too large, fail a build before they fail a deploy.

## Build and check locally

```sh
pnpm run build                 # dist/ (the repository's build)
sh deploy/build.sh             # deploy/app/dist/public (without webpod/: the execution origin's),
                               # deploy/cdn/dist/public/<quality>/<commit>/; fails on a file over 22 MiB
(cd deploy/app && npm test) && (cd deploy/cdn && npm test)
(cd deploy/app && npx wrangler dev --port 8788)
(cd deploy/cdn && npx wrangler dev --port 8789)
```

With `webEndpointUrlTemplate` and `webviewContentExternalBaseUrlTemplate` set to
`http://{{uuid}}.localhost:8789/...` (Chromium resolves `*.localhost` to loopback and treats it as a secure context),
open `http://localhost:8788/`.

## Deploy

A release is deployed from its tag ([docs/contributing/release.md](../docs/contributing/release.md)). Production is four sites:

| Origin | Where | Configured in |
|---|---|---|
| App | `https://code.webpod.top` (Worker `webcode-app`, a Custom Domain; `https://webpod.top`, its former host, too: below) | `app/wrangler.toml` `[env.production]` |
| Webview / extension host | `https://<frame>.webpodjs.com` (Worker `webcode-cdn`, the route `*.webpodjs.com/*` and a wildcard DNS record) | `cdn/wrangler.toml` `[env.production]`; the page's `VITE_WEBCODE_FRAMES` |
| Execution | `https://webpodexec.top/` (its frame `webpod/v<version>/sdk/exec-frame.html`), webpodjs/webpod-exec's (another site, for every webpod app); in Safari and on iPhone and iPad `https://exec.webpod.top/webpod/v<version>/` (webpod.top's site) | the page's `WEBCODE_EXEC_URL`, `WEBCODE_EXEC_SAME_SITE_URL` and `WEBCODE_EXEC_SAME_SITE`; `PROXY_ORIGINS` |
| Previews | `https://<id>.webpodsandbox.top`, the SDK's default | nothing |

The cdn origin is another site than the app (webpodjs.com, WebPod's site), with names of one label under it, which
Universal SSL covers (`*.cdn.webpod.top` would be the app's site, and two labels need Advanced Certificate Manager).
Another domain is a change of `VITE_WEBCODE_FRAMES` (`WEBCODE_FRAMES` for deploy.sh) and of the cdn's route.

Once, in the Cloudflare account: a DNS record `*` in the webpodjs.com zone (`AAAA 100::`, proxied) for the frames'
names, and a route `www.webpodjs.com/*` to WebPod's site's Worker (`webpod-home`): `www` is a Custom Domain of it, and
the cdn's wildcard route would otherwise take it (a route comes before a Custom Domain; `webpodjs.com` itself is not
under the wildcard). webpod.top's Custom Domain moves from the former demo's Worker (webpodjs/webpod-examples, `webpod-top`):
detach it there first (Workers & Pages, the Worker, Settings, Domains & Routes), then deploy the app.

**The sites' partitions.** WebCode's tab on a site's pod (the SDK's `openOnPod`) is at `https://<key>-code.webpodapps.top`,
an origin for each site (`<key>`: the first 16 hex digits of SHA-256 of the site's origin; docs/embedding.md, "Sites
apart"); staging's at `<key>-code-staging.webpodapps.top`. The page's `VITE_WEBCODE_PARTITIONS` (`deploy.sh`,
`WEBCODE_PARTITIONS`) and the Worker's `PARTITIONS` name them (`https://{key}-code.webpodapps.top`). They are on a
domain of their own, webpodapps.top (a zone of WebCode's account), not webpod.top: the tab is a top-level page of
another site than the user's WebCode (code.webpod.top), so what the browser keeps by the top-level site (a frame's
storage, the HTTP cache) is not the user's WebCode's there. Names of one label under webpodapps.top: its proxied
wildcard DNS record (`*`, `AAAA 100::`) and Universal SSL cover them. They have a Worker of their own, `webcode-sites`
(`app/wrangler.toml`'s `[env.production-sites]`, the route `*-code.webpodapps.top/*` of the zone webpodapps.top;
staging's `webcode-sites-staging`, `[env.staging-sites]`, `*-code-staging.webpodapps.top/*`), with the app's code
and files, which deploy.sh deploys after the app's: it answers every request there (`run_worker_first = true`), and
each with `Content-Security-Policy: frame-src 'self' <SITE_FRAMES> https://*.webpodsandbox.top; object-src 'none'`, so
that no document there frames the execution origin (all the partitions are one site, webpodapps.top: in a frame there,
the execution origin would have the storage of every site's tab; docs/embedding.md, "Sites apart"); the tab attaches to
the site's pod and needs none. The previews it frames are its own (`pod.net.expose` there makes their relay in the tab),
each on a random name the tab holds. It answers neither the app's pages (`/`, every page but `/embed/attach.html` and
the preview tab, `/preview.html`) nor sign-in (`/_auth`); the attach page, the files it loads and the gallery as on
code.webpod.top. On another name the route matches (`foo-code.webpodapps.top`: not 16 hex digits) it answers 404 to
everything. The workbench's frames there are the cdn's copies below `site/` (`stg/site/` on staging: build.sh stages
them, `VITE_WEBCODE_SITE_FRAMES` and the Worker's `SITE_FRAMES` name them). VS Code names each of those frames after
its parent's origin (the webview's and the extension host's host name is a hash of the tab's origin and a salt, which the
frame checks, and it talks to that origin only), and the cdn's Worker answers their documents itself
(`cdn/wrangler.toml`'s `run_worker_first`, `/site/*.html` and `/stg/site/*.html`; `cdn/src/worker.js`,
`siteDocument`): it checks the name against the query's `parentOrigin` the same way, and that `parentOrigin` is a
partition (the cdn's `SITE_PARENTS`, the app's `PARTITIONS`), then answers with `frame-ancestors <parentOrigin>` and a
`frame-src` of the `site/` copies and the previews (no execution origin); any other document there is 404, no
document. So a site's frames load in that site's tab only, not in another site's. The other files below `site/` have
the same `frame-src` from `cdn/_headers`. After a deploy, `WEBCODE_URL=https://<the app's host> node test/e2e/site-tab.mjs`
checks it end to end. The browser's HTTP cache, partitioned by the
top-level site, has the workbench's files once for all the partitions (one site), apart from code.webpod.top's: a
user's first tab on a site's pod downloads the workbench once more. What keeps one site's storage apart from another's
is its origin (IndexedDB, localStorage, service workers are per origin; WebCode sets no cookies).

WebCode moved from `webpod.top` to `code.webpod.top`. webpod.top stays a Custom Domain of `webcode-app` until its
next site (WebPod's showcase) takes it, with `MOVED_HOSTS` and `APP_ORIGIN` (`app/wrangler.toml`): its page (`/`)
answers 302 to code.webpod.top's, with its query (a link `https://webpod.top/?repo=...` opens the same project; 302, as
the address is for the showcase later); the rest is served as before, above all the embed page (`/embed/`,
`/embed/sdk.js`): SDK 0.2.0 and earlier default to `https://webpod.top` and check the embed's messages against that
origin. What webpod.top's origin keeps comes over on the first visit to code.webpod.top
(`web/src/appDataMigration.ts`, production's build: `VITE_WEBCODE_MIGRATE_FROM=https://webpod.top`, `deploy.sh`): the page
frames webpod.top's `/_migrate.html` (`app/src/migrate.js`, on `MOVED_HOSTS` only, framed by `APP_ORIGIN` only, its messages to
that origin only), the same site, which reads its IndexedDB databases (the workbench's state and settings; the secrets
and the GitHub sign-in, decrypted there) and localStorage and hands them over; code.webpod.top keeps what it already
has, seals the secrets with its own key, and webpod.top marks the move (`webcode.migratedTo`) and deletes nothing.
WebKit keys a frame's IndexedDB by the top-level origin: in Safari and on iPhone and iPad only localStorage comes over,
and the page says once that the user signs in to GitHub and enters secrets again. Each database comes in a message of its own (one that cannot be sent is left out, and the page says some data did not come over); a failed or timed-out move is tried again on the next visits, three times in all, and then the page says the same as in WebKit. The server's
chunks in the Cache API are downloaded again. The pods are the execution origin's, partitioned by the top-level site,
which is webpod.top for both, so they are there. A showcase on webpod.top keeps `/embed/*` (and what the embed page loads: `/assets/*`, the server's
files) on `webcode-app` with routes, or the SDKs published before 0.3.0 stop working.

From a build of the repository (`node scripts/build.mjs`, with `dist/` and `lib/vscode-web`), or CI's `webcode-dist`
artifact unpacked into `dist/` of a checkout of its commit (`tar -xzf webcode-dist.tar.gz -C dist`), logged in with
`npx wrangler login` or `CLOUDFLARE_API_TOKEN`:

```sh
sh deploy/deploy.sh --env production cdn # the frames on *.webpodjs.com (touches no app)
sh deploy/deploy.sh --env staging        # staging.webpod.top and its frames (*.webpodjs.com/stg/), to try a build first
sh deploy/deploy.sh --env production     # both: code.webpod.top (and webpod.top) and *.webpodjs.com
```

Staging is a Worker of its own for the app (`webcode-app-staging`, production's variables) on `staging.webpod.top`, a
Custom Domain on webpod.top's site (as the same-site execution origin `exec.webpod.top` requires; workers.dev is another
site), and on workers.dev; and one for its frames (`webcode-cdn-staging`): the frames' names, below `/stg/`
(`https://{{uuid}}.webpodjs.com/stg/{{quality}}/{{commit}}`, the page's frames with `--env staging`; `build.sh` stages
the cdn's files there, `WEBCODE_CDN_PATH=stg`). Its route `*.webpodjs.com/stg/*` takes those paths before production's
`*.webpodjs.com/*` (the more specific pattern wins). The name stays the frames' own, one label: the webview and the
extension host frames check that it is derived from the app's origin (`<hash>.`; `{{uuid}}-stg` failed that check). So
staging has its commits' frames, whatever production was last deployed with, and a staging deploy touches nothing of
production's; no DNS record or certificate of its own. The top levels of the two `wrangler.toml`
(any account's, the Deploy to Cloudflare button's) have names of their own, `webcode-app-dev` and `webcode-cdn-dev`, so
that deploying one in WebCode's account touches neither production nor staging.

It builds the page again with the deployment's addresses (`VITE_WEBCODE_FRAMES`, by default
`https://{{uuid}}.webpodjs.com/{{quality}}/{{commit}}`; `WEBCODE_EXEC_URL`, by default `https://webpodexec.top/`, the
site whose `webpod/v<version>/` has `web/webpod.json`'s WebPod version's files (the frame is
`webpod/v<version>/sdk/exec-frame.html` there, as in the build's `dist/exec`); `WEBCODE_EXEC_SAME_SITE_URL`, by default exec.webpod.top's, and
`WEBCODE_EXEC_SAME_SITE`, by default `webkit`), stages the sites (`build.sh`), runs their tests and deploys the cdn, then the
app. A deploy replaces a site's files: a tab still open on the former commit loses its frames until it is reloaded.
Afterwards `dist/web` is the deployment's page, not one for `vite preview`: `node scripts/build.mjs embedder` makes
the local one again.

CI (`.github/workflows/build.yml`): Run workflow with `deploy: production` (or `staging`) deploys the build at its end,
with the repository's `CLOUDFLARE_API_TOKEN` (Workers Scripts and Routes: Edit, for the account and the two zones) and
`CLOUDFLARE_ACCOUNT_ID` secrets; a push to `develop` whose build passed is deployed to staging (the `deploy-staging`
job: docs/contributing/release.md, "Staging"); other pushes and pull requests never deploy.
