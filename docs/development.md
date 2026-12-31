# Development

## Prerequisites

- Node.js: the version in `lib/vscode/.nvmrc` once the checkout exists (24.22.3 for VS Code 1.149). `scripts/` and `web/` run on Node 22.15 or later too.
- pnpm: the version of `packageManager` in `lib/vscode/package.json` (12.16.0 for VS Code 1.149), for example with `corepack enable` or `npm install -g pnpm@12.16.0`.
- git, python3, a C/C++ toolchain and make, for VS Code's native modules.
- Linux: `libkrb5-dev libx11-dev libxkbfile-dev libsecret-1-dev` (Debian and Ubuntu package names).
- About 15 GB of disk and 8 GB of memory for a full build.

VS Code's install downloads release binaries from GitHub (ripgrep and others) through GitHub's API: set `GITHUB_TOKEN` if its anonymous rate limit stops it, or put the asset `@vscode/ripgrep`'s install asks for (`ripgrep-<version>-<target>.tar.gz` from microsoft/ripgrep-prebuilt's releases) into `$TMPDIR/vscode-ripgrep-cache-<package version>/` beforehand.

## The checkout

`scripts/vscode.mjs` manages `lib/vscode`, a scratch git repository holding the upstream commit and, on top of it, one commit per patch:

| Command | What it does |
|---|---|
| `setup` | clone the commit in `upstream.json` into `lib/vscode` (shallow) |
| `apply` | reset `lib/vscode` to the upstream commit, apply `patches/series` (a commit each) and copy the overlay: `src/` over `lib/vscode/src`, `extensions/` over `lib/vscode/extensions` |
| `sync` | copy the overlay again, after editing it |
| `export` | write the patch commits back to `patches/` and `patches/series` |
| `rebase <tag>` | move the patch commits onto another upstream tag; after a conflict, resolve it in `lib/vscode` and run `rebase --continue` |
| `status` | the upstream commit and the patch commits |

`apply` discards uncommitted changes in `lib/vscode` (ignored files such as `node_modules` and build outputs stay).

## Building

```sh
node scripts/build.mjs                 # everything
node scripts/build.mjs web embedder    # some steps only
```

| Step | Output |
|---|---|
| `prepare` | `scripts/vscode.mjs apply`, then `lib/vscode/product.json` (upstream's with `product/product.json` merged in: objects key by key, other values replaced, `null` deletes) and `product/resources` copied over `lib/vscode/resources` |
| `install` | `pnpm install` in `lib/vscode`, skipped while its lockfile and the Node version are unchanged |
| `web` | `lib/vscode-web`: the web workbench (`gulp vscode-web-min`) |
| `server` | `lib/vscode-reh-linux-x64`: the server (`gulp vscode-reh-linux-x64-min`; `WEBCODE_SERVER_TARGET` picks another target) |
| `dist` | `dist/server` (the server without its node binary: it runs on WebPod's node) and `dist/manifest.json` (version, commit, upstream) |
| `server-pack` | `dist/server-pack`: the server for WebPod's host processes (`server/pack.mjs`, after `npm ci` in `server/` once) |
| `embedder` | `dist/web`: the page (`web/`, `npm run build`); then a Brotli (`.br`) and a gzip (`.gz`) copy of each compressible file (`scripts/precompress.mjs`: text, WebAssembly and the server's read-only trees, not WebPod's image; `--no-precompress` skips it) with `lib/vscode-web` under `vscode/<commit>/` (the commit of `dist/manifest.json`) and `dist/server-pack` under `webcode-server/`, and `dist/exec`: the WebPod execution origin's files (a site of its own when deployed) |

Options: `--no-apply` keeps `lib/vscode` as it is (for work in progress there), `--no-min` builds the workbench and the server unminified. `BUILD_SOURCEVERSION` overrides the commit id (default: this repository's `HEAD`); build the workbench and the server with the same one.

CI (`.github/workflows/build.yml`) keeps the `web` and `server` steps' outputs in the Actions cache, saved by pushes to `main` and `develop`. Its key is the hash of `upstream.json`, `patches/`, `src/`, `extensions/`, `product/`, `scripts/build.mjs` and `scripts/vscode.mjs`. A run with the same key skips `install`, `web`, `server` and the git check, and builds the rest on the cached workbench and server. Those keep the commit of the run that built them, in their `product.json`, the workbench's path and `dist/manifest.json`. A change to anything else that goes into the workbench or the server needs its path in that key. A tag's run takes the whole build of a run with the same tree ([release.md](contributing/release.md), "Tag").

## The page

`web/` is a Vite app using `@webpodjs/vite-plugin`, which serves the pod's engine, image and host processes and sends the cross-origin isolation headers (COOP `same-origin`, COEP `require-corp`) that the pod needs. `npm run dev` and `npm run build` first download the WebPod release assets named in `web/webpod.json` into `web/.webpod` (`scripts/fetch-webpod.mjs`, once per version, SHA-256 checked).

`npm run dev` serves `lib/vscode-web` (or `$WEBCODE_VSCODE_WEB`) under `/vscode/`, and the execution origin on port 8082 of the other loopback name (`localhost` for a page on `127.0.0.1`, and the other way round). `npm run build` copies it into `web/dist/vscode/<commit>/` with `WEBCODE_COMMIT` (the `embedder` step sets it), else into `web/dist/vscode/`, and `npm run preview` serves that build, the precompressed copies to requests that accept them, with the `Cache-Control` of a deployment (`cacheControl` in `web/vite.config.ts`, the same rules as `deploy/app/_headers`: files under a commit or a content hash are cached for good, the page and the indexes it reads are revalidated); for the `embedder` step's: `WEBCODE_EXEC_OUT_DIR=../dist/exec npx vite preview --outDir ../dist/web` in `web/`.

## The server's package

```sh
node scripts/build.mjs server dist      # dist/server
(cd server && npm install)              # ripgrep's WASI build, once
node server/pack.mjs                    # dist/server-pack
```

`npm run dev` serves `dist/server-pack` (or `$WEBCODE_SERVER_PACK`) under `/webcode-server/`, and `npm run build` copies it into the build; without a package the page warns and the workbench has no server to connect to. `server/pack.mjs --src <dir>` packs another server build of the same layout (`--out`, `--prefix` and `--chunk <MiB>` too). What it changes and why: [architecture.md](architecture.md), "The server". `?serverLog=trace` sets the server's log level; `?lazyServer` / `?eagerServer` start the server on demand / at once (by default on demand on phones and tablets only); `?keepSystem` keeps the guest's system changes for one load; `?podLog` puts all of WebPod's log on the console (engine, FS and net Workers, host processes), not only its warnings.

## Changing the workbench

- New files go in `src/`, at the path they have in VS Code (`src/vs/workbench/contrib/webcode/...`, `src/vs/workbench/services/webcode/...`). `src/vs/workbench/contrib/webcode/browser/webcode.contribution.ts` is imported by the web workbench: import new contributions from there.
- WebCode's own built-in extensions go in `extensions/<name>/` (`extensions/webcode-js-debug`), laid out as upstream's: an `esbuild.browser.mts` for a browser entry, a `tsconfig.json`, no dependencies. VS Code's build bundles and type-checks them with its own; one with a browser entry only is part of the web workbench, and the server's package leaves it out (`server/pack.mjs --web`). Source mode takes them from the bundle's build.
- Changes to upstream files are patches. Edit the file in `lib/vscode`, commit it there (a new commit for a new patch, `git commit --amend` or `git rebase -i` for an existing one), then `node scripts/vscode.mjs export`. The commit's subject is the patch's file name, its body the patch's description. See [patches.md](patches.md).
- To try a change, use source mode (below), or rebuild the bundle: `node scripts/vscode.mjs sync` (overlay files) and `node scripts/build.mjs web --no-apply`, then reload the page under `npm run dev`.

### Source mode

`npm run dev:sources` in `web/` runs the workbench from VS Code's transpiled sources (`lib/vscode/out`) instead of the bundle: it starts VS Code's transpiler in watch mode (`build/next/index.ts transpile --watch`, about 12 s at first, milliseconds per change) and copies files of `src/` into `lib/vscode/src` as they change. A change to an overlay file or to a file in `lib/vscode/src` shows on the next reload of the page.

It needs a build of the bundle once (`node scripts/build.mjs prepare install web`): the web extensions, icons and `product.json` come from there. The page loads about 2 times slower than with the bundle (thousands of modules) and has English messages only.

## Tests

Unit tests of overlay code go next to it in `test/common` (`src/vs/workbench/services/webcode/test/common`, `src/vs/workbench/contrib/webcode/test/common`) and run with VS Code's Node test runner, against a fake pod (`services/webcode/test/common/fakeWebPod.ts`):

```sh
node scripts/vscode.mjs sync
cd lib/vscode
node build/next/index.ts transpile
node node_modules/mocha/bin/mocha.js test/unit/node/index.ts --delay --ui=tdd --exit \
  --run src/vs/workbench/services/webcode/test/common/webPodFileSystemProvider.test.ts \
  --run src/vs/workbench/services/webcode/test/common/webcodeRemoteEnvironment.test.ts \
  --run src/vs/workbench/contrib/webcode/test/common/webPodSearch.test.ts \
  --run src/vs/workbench/contrib/webcode/test/common/webPodTerminalAndPorts.test.ts
```

Type-check with `node_modules/.bin/tsc -p src/tsconfig.json --noEmit` in `lib/vscode`.

## Smoke test

`test/e2e/smoke.mjs` tests a build (`dist/`) end to end in a browser. It serves the build with `vite preview` and loads the page twice: once with an empty profile (cold) and once more in the same profile (warm). Between the two loads it installs a probe extension into the pod; the extension has a Node entry only. The test then checks the following:

- the explorer lists `/workspace`;
- the remote connection is up;
- the Node extension host is not started until a Node extension needs it, and does start when the probe is activated by opening an `.ini` file;
- a terminal runs a command;
- search finds a file's text;
- F5 on a Node program stops on its `debugger` statement, the session stays paused for 30 s and Continue runs the program to its end ([debugging.md](debugging.md));
- on an emulated phone (iPhone 15, in a browser of its own) the narrow layout: the editor area alone, the Explorer in its place, the editor area back when a file opens ([phone.md](phone.md));
- a third load, with `?repo=` of a small public GitHub repository (cloned through the preview's `/_proxy`): its folder opens in Restricted Mode and the clone's files come into the explorer ([open-from-url.md](open-from-url.md)).

```sh
node scripts/build.mjs                      # dist/
npm ci --prefix test/e2e && npx --prefix test/e2e playwright install chromium
node test/e2e/smoke.mjs                     # --browser webkit, --out <file>, --no-serve --url <page>, --ca <pem>, --total <s>
```

The test writes `smoke-results.json` to the current folder. It holds the result of each check, and the time each part of the startup was ready in each load: the workbench, the pod, the server listening, the remote connection, the explorer and the first Node extension. It also records VS Code's own `code/*` performance marks. Times are milliseconds from the navigation's start, in the page. Behind a TLS-intercepting proxy, pass its CA with `--ca <pem>`. Chromium then trusts it by its public key, so the responses still go into the HTTP cache (with errors ignored they would not, and the timings would be off). A failed check also saves a screenshot. In WebKit (or with `--pod-log`) the page runs with `?podLog`, and a load that fails also writes WebPod's whole log of that load and the pod's boot timeline (`pod.backend.timeline`, when the pod got that far) to `smoke-podlog-<browser>-<load>.txt`. A check that needs the internet (`openFromUrl`, which clones from GitHub) is reported, but its failure does not fail the test. Past `--total` seconds (default 600) the test stops, writes what it has, the page's log included, and fails. CI runs the test on the build job's `webcode-dist`, in a job of its own for each browser (`smoke`, `smoke-webkit`, beside the other tests' jobs), puts a table of the timings in the job summary, and keeps the results and screenshots as the `smoke-results-<browser>` artifacts. A CI runner's times are not real-world startup times; compare runs with each other to spot regressions. The test runs in a profile on disk, as a user's browser does: its HTTP cache and the pod's storage last from the cold load to the warm one.

CI runs it in Chromium and in WebKit. `test/e2e/trend.mjs` compares each run's timings with the median of the last 10 passing runs of `develop` (`--history`, kept in the Actions cache; runs of `develop` add theirs with `--append`). Its job (`trend`, after the two smoke tests) writes the comparison table to the job summary and flags a mark that is 25 % and 300 ms over that median.

## Large repository check

`test/e2e/bigrepo.mjs` times WebCode on a large repository, in Chromium. It clones the repository into a pod with `?repo=` (by default `github.com/microsoft/TypeScript`, about 70,000 files), then measures:

- the Explorer of its folder on two loads;
- Quick Open: a first query, another in the same session, a new session;
- text searches: a rare word, which reads every file, and a common one;
- git status: the pod's git, and the git extension's refresh;
- the page while 20,000 files are written into the folder, four in five in `node_modules` (or while `--install <command>` runs in it): its timers' lag, its long tasks, the file events the pod sends;
- the page's memory: the JS heap, `performance.measureUserAgentSpecificMemory()`, the browser's processes.

```sh
node test/e2e/bigrepo.mjs   # --repo <host/owner/name>, --queries <file names>, --text <words>, --install <command>, --profile <dir>, --ca <pem>, --out <file>
```

It writes `bigrepo-results.json` and, in CI, a table in the job summary. `--profile` keeps the browser's profile, and with it the pod and the clone, for the next run. CI runs it with the preview test in the `informational` job, on pushes and runs by hand but not on pull requests, without failing it (the clone comes from GitHub); compare its timings from run to run.

## Cold start

`test/e2e/coldstart.mjs` loads a build (`dist/`) in an empty profile behind a slow link (an HTTP proxy that Chromium
takes for every request, loopback included) and prints when each part was ready and what came over the link, by kind:

```sh
node test/e2e/coldstart.mjs --profile 10m    # 10 Mbit/s down, 5 up, 40 ms; 4g: 4 Mbit/s, 1.5 up, 80 ms; fast: no limit
```

The link shares its bandwidth between the responses in flight; it compresses what a CDN's edge would (`--no-edge`:
not), since vite preview leaves the execution origin's files as they are.

## Moving to another VS Code release

```sh
node scripts/vscode.mjs rebase 1.150.0   # resolve conflicts, then: node scripts/vscode.mjs rebase --continue
node scripts/vscode.mjs apply && node scripts/build.mjs
```

`rebase` updates `upstream.json` and `patches/`. Check the overlay files against the new release's APIs, and the prerequisites (`.nvmrc`, `packageManager`). Move the language packs of `compat/languages.json` to the release's version too, once Open VSX has it (their `version` and `sha256`; a pack a minor version behind works, its new messages in English: [languages.md](languages.md)).
