# Architecture

```
WebCode page (web/, cross-origin isolated)
├─ the pod (@webpodjs/sdk Pod.boot, started first, not awaited)
│   └─ host processes (hostExec): the VS Code server and its Node extension host
└─ the VS Code web workbench (dist/web/vscode, loaded in parallel)
    ├─ options.webcode = { pod, podId, workspaceRoot }  → IWebCodeService
    ├─ remoteAuthority webpod+<podId>, webSocketFactory → the server, through the pod
    └─ web worker extension host: extensions with a browser entry
```

## The page

`web/src/main.ts` boots the pod (`node-fast` image, host processes on) and, without waiting for it, loads the workbench from `vscode/<commit>/out/vs/workbench/workbench.web.main.internal.js` (`vscode/` under the dev server) and calls its `create()` with the construction options:

- `webcode`: the pod (a promise, resolved once it is ready), its id and the workspace folder's path in it (`/workspace`).
- `remoteAuthority` `webpod+<podId>` and `webSocketFactory`, once the server's connection exists (`web/src/server.ts`, `createWebSocketFactory`); the workspace is then `vscode-remote://webpod+<podId>/workspace`. Without it the page opens the workbench without a remote.

`web/src/server.ts` is where the server adds to the pod's boot options (`contributeBootOptions`) and connects the workbench to it.

### One tab per pod

A pod's host processes run only in the tab that holds its workspace (WebPod's `shareTabs`), so the page opens a pod in one tab at a time (`web/src/tabs.ts`): before it boots the pod it takes a Web Lock named after the pod. A second tab of the same pod shows a prompt instead of the workbench; "Use it here" asks the first tab (BroadcastChannel) to close its pod, which then releases the lock and covers itself with a notice, and the second tab boots the pod afresh: the server, its extension host and terminals start there. Unsaved changes come back from the workbench's backups. A tab that is closed or crashes releases its lock by itself.

### Folders and workspaces

The page's URL says what the workbench opens in the pod (`web/src/workspace.ts`): `?folder=<path>`, `?workspace=<path of a .code-workspace>`, `?ew=true` for an empty window, by default `/workspace`. `?repo=<repository>` and `?template=<name>` clone a repository or create a project in `/workspace` and open its folder, under Workspace Trust ([open-from-url.md](open-from-url.md)). The workbench's `workspaceProvider` opens another one by loading the page with it, in this tab or (a new window) in a new tab, which then offers to take the pod over; a folder of another pod (from the recently opened list) loads the page of that pod. The workbench keeps the recently opened list; folders of pods are labelled with their pod (`workspace [pod default]`, `contrib/webcode/browser/webcodeLabels.ts`), since every pod has a `/workspace`. Terminals start in the opened folder. The embed page (`/embed/`, `web/src/embed.ts`) loads the same page in another site's frame: a pod of its project's own, no sign-in, no extension gallery ([embedding.md](embedding.md)).

### What the page loads first

A first visit downloads about 110 MB: WebPod's image and boot snapshot (28 MB), engine (25 MB) and host processes'
files (20 MB), the server's tree (27 MB), the workbench (6 MB). On a slow link they share its bandwidth, so the page
orders what it controls (`test/e2e/coldstart.mjs` measures it):

1. The workbench's script: the page fetches it from its start, and how fast it comes says how the rest loads. Fast
   means its body, as decoded, came at 64 Mbit/s or more between its first and third MB (about 13 to 16 Mbit/s of
   Brotli or gzip on the wire), or from the HTTP cache (later visits).
2. The pod: on a fast network it boots alongside the workbench; on a slow one once the workbench is there. WebPod
   downloads its own assets (host processes', the engine's, the image's) in an order of its own.
3. The server's tree: on a fast network at once, on a slow one once the pod's guest is up; on constrained devices once
   the server is needed.

First visits, in seconds, before and after this order (Chromium, `coldstart.mjs`, WebPod 0.4.1; without a limit the
mean of 6 runs, which vary by about 0.3 s):

| | no limit | 10 Mbit/s, 40 ms | 4 Mbit/s, 80 ms |
|---|---|---|---|
| first screen (the workbench) | 2.8 → 2.7 | 66.8 → 7.7 | 166 → 16.2 |
| explorer (the pod's host side) | 4.9 → 5.1 | 84.3 → 66.2 | 209 → 160 |
| terminal (the guest) | 8.8 → 8.9 | 91.0 → 72.4 | 223 → 173 |
| server listening | 7.0 → 7.3 | 86.3 → 95.1 | 211 → 229 |
| first Node extension | 11.5 → 11.6 | 94.0 → 97.6 | 226 → 232 |

On a slow link the server comes after the guest (its tree is the last 27 MB): Node extensions a few seconds later.

## The workbench

The workbench does not depend on the WebPod SDK: it receives the pod from the page. `IWebCodeService` (`src/vs/workbench/services/webcode/browser/webcodeService.ts`) gives workbench services the page's `options.webcode`; `IWebPod` (`src/vs/workbench/services/webcode/common/webcodeOptions.ts`) declares the members of the pod they use. `webPodAuthority()` and `parseWebPodAuthority()` map pod ids to remote authorities.

## The server

`dist/server` is the VS Code server (REH) of the same build, without its node binary: it runs on WebPod's node as host processes (the server and the Node extension host it forks; neither runs in the guest).

### The package

`server/pack.mjs` makes `dist/server-pack` from `dist/server`: a read-only file tree in host-exec's format (the one of `hostExec.tree`), in chunks of whole entries (about 4 MiB each), gzipped and named by their hashes (`server-tree.<hash>.gz`: the server's files are mostly JavaScript, and a CDN leaves these files, application/octet-stream, as they are; 101 MiB is 25.5 MiB so), its index (`server-tree-index.<hash>.json`), and `server-tree.json` (`{ commit, version, prefix, files, size, sha256, chunks, index }`, each chunk `{ url, size, sha256, encoding, offset, rawSize }`: the file as served, and where its bytes go in the tree). The page keeps the chunks in the Cache API as they came (gzipped) and gunzips them with `DecompressionStream`; a chunk that comes already decoded (a server that sent it with `Content-Encoding`) is taken as it is. Host processes see the server at the tree's prefix, `/opt/webcode-server` (the server's `appRoot`); the pod's file system (`pod.fs`) does not. On the way:

| What | Why |
|---|---|
| `@vscode/spdlog`, `@vscode/native-watchdog` and `kerberos` replaced by JS (`server/stubs/`) | native addons without a WebAssembly build. The logger appends to its file; the watchdog polls its parent with `kill(pid, 0)`; Kerberos proxy authentication is not available |
| the git extension's `askpass.sh`, `ssh-askpass.sh` and `git-editor.sh` replaced by node scripts (`server/stubs/git-askpass.js`, `git-editor.js`) | git starts them; host mode runs a node script as a host process, a shell script in the guest, whose processes cannot reach the extension host's IPC socket ([git.md](git.md), "Credentials") |
| ripgrep replaced by its WASI build (`@webpodjs/tool-ripgrep`), where `@vscode/ripgrep` or `@vscode/ripgrep-universal` has it | host mode runs a WASI module as a WebAssembly process; the native one would run in the guest |
| empty files in place of VS Code's builds of `@parcel/watcher`, `@vscode/sqlite3` and `node-pty` (`build/Release/watcher.node`, `build/Release/vscode-sqlite3.node`, `build/Release/pty.node`) | host mode has bindings of its own for them (`fs.watch`, SQLite's WebAssembly build, from WebPod 0.4.1 a terminal of the guest's for node-pty), taken by those paths: the files must be there, not their native code. Extensions load VS Code's node-pty from the server's folder (Gemini Code Assist) |
| left out: `node`, the native addons that remain (`@vscode/deviceid`, node-pty's other builds), `vsda`, Copilot's native packages, source maps | |
| left out (`--web`, the build passes `lib/vscode-web`): the built-in extensions the web workbench has too with a browser entry, except TypeScript's (its Node tsserver runs tsserver plugins) and what a Node-only built-in extension depends on (`git-base`: an extension's dependencies run in its extension host) | they run in the web worker extension host; about a third of the package |

The stand-ins replace whole files of the packages, which fail the pack when they are not there.

### Running it

`web/src/server.ts` reads the server's chunks it has from the page's start (they are kept in the Cache API by hash: a second load reads them from there) and downloads the others at once on a fast network, on a slow one once the pod's guest is up, on constrained devices once the server is needed (see "What the page loads first" below). The pod boots with `waitFor: "host"` (`contributeBootOptions`): it is handed out once its host processes can run, the guest booting on, so neither the server nor the page's own services wait for the guest. Once the pod and the tree are both there, the page adds the tree to the pod's host processes, over the image's npm tree (`pod.hostExec.addTree(tree, { roots: ["/opt/webcode-server"] })`), and lets go of its copy. It then starts the server as a host process:

```
node /opt/webcode-server/out/server-main.js --host 127.0.0.1 --port 8000 --without-connection-token
  --accept-server-license-terms --server-data-dir /root/.webcode --force-disable-user-env
```

`/root/.webcode` is in the pod's home, which the pod keeps (settings, logs, `extensions/` with its `extensions.json`). `--force-disable-user-env` and `VSCODE_CLI=1` in its environment (the terminal host does not take the option): the login shell whose environment the server would read runs in the guest, slowly; the pod's environment is the one to use. No connection token: only the page that owns the pod reaches its ports. The server makes a log folder per start (`/root/.webcode/data/logs/<start time>`) and removes none: once it listens, the page removes those of earlier starts but the last three, in a host process of its own.

On constrained devices (phones, tablets, 4 GB of memory or less; `?lazyServer` elsewhere, `?eagerServer` to start it at once) the page starts the server when the workbench first opens a connection other than its management one: the Node extension host's (which starts when a Node extension is needed, below) or a tunnel's. The management connection waits for it meanwhile (the workbench sets no time limit on that socket); files, search, terminals and the remote environment are the page's own (above). On iOS the page, the execution origin's frame and every Worker share one process, which the system limits. There no host Worker is booted ahead either (`hostExec.pool: 0`).

### Reopening a pod

The pod resumes the image's boot snapshot each time it opens, which is faster than booting Linux and keeps the guest's memory as small as on a first boot: WebPod 0.5's boot snapshots are taken before the pod's data disk is mounted, so a pod resumes on its own disk too. By default it takes the snapshot's data disk again (`bootSnapshotResume: "always"`): what changes in the guest's root file system outside `/workspace`, `/root` (the pod's home) and `/tmp` is gone then: packages installed with `apk`, global npm packages, files in `/etc`. Everything WebCode keeps is in those three (the server's data and extensions, WebPod's tools in `/root/.webpod`, git's settings). The setting `webcode.pod.keepSystemChanges` (or `?keepSystem` for one load) turns it off: the pod then resumes on its own data disk, which keeps those changes (`bootSnapshotResume: "first"`; a pod whose storage has no copy of the snapshot yet, such as one made before WebPod 0.5, boots cold once and fetches it in the background for the next boot). The workbench copies the setting to the page's `localStorage`, which the page reads before it boots the pod (it boots before the workbench reads settings); a change applies at the next load. Without it, the terminals' shell reads `/root/.webcode/shell/env.sh` (`ENV`), where `apk` says once, the first time it installs, that its packages are gone the next time the pod opens.

### A pod without Linux

The setting `webcode.pod.linux` (default on; `?linux=0` or `?linux=1` for one load; an embed's `linux=0`) says whether the pod boots Linux. Off, it is WebPod's host-only pod (`guest: false`, [design/host-only.md](design/host-only.md)): no engine, no image and no boot snapshot to download or run, and everything is a host process: the server, the extension host, and the terminals, on WebPod's host terminals with its host shell (`/bin/sh -l`, which marks its prompts and commands for the terminals' shell integration: `WEBPOD_SHELL_INTEGRATION=1`). wpm's tools are there as with Linux (ripgrep, git, Python, and WebPod's default tools, coreutils). The pod's id is the same either way: its workspace and its home are the same stores, so a project opened without Linux opens with it later, and the other way round; what such a pod never has is the guest's root file system, where WebCode keeps nothing. `webcode.pod.keepSystemChanges` has no meaning then and is not registered, and the shell has no `apk` notice. The workbench copies the setting to the page's `localStorage` (`"0"` when off) as it does `keepSystemChanges`; not in an embed, whose URL chooses. A program that needs Linux shows a notification once a page, which offers to reopen the pod with Linux (`?linux=1`: the same pod and folder); in an embed it only says why (`contrib/webcode/browser/webcodeNeedsLinux.ts`). What tells: WebPod's `needsguest` events (0.6), for a program that is there but needs Linux (a native executable, a script for an interpreter of Linux's, regular node's options) whoever started it, an extension's language server too, and for one that is not on the host only when a terminal's shell asked for it (a typed command: a program of Linux or a typo, which the pod cannot tell apart, rather than an extension probing for a program); and the host shell's "not found" (127) in a terminal or a task, or a terminal's program WebPod refuses with `UNSUPPORTED`. A Node program's debugging needs WebPod's inspector for host processes, which it has not yet: a debug session fails with WebPod's reason.

### The connection

`createWebSocketFactory` gives the workbench a `webSocketFactory` (`web/src/pod-socket.ts`) whose sockets are TCP connections to the server's port through the pod (`pod.net.connect`): each sends the HTTP upgrade itself, with `skipWebSocketFrames=true`, and then passes the remote protocol's bytes as they are, without WebSocket frames on either side. The page's global `WebSocket` is not replaced. A socket is returned at once; it connects once the pod is up and the server listens, so the workbench can be created before either. The server checks that the workbench has its commit (the handshake), which is why both come from one build.

### The Node extension host starts on demand

The server's extension host (a host process of 100 MB and more) starts when one of its extensions is activated, not with the workbench (patch `lazy-remote-extension-host`): by an activation event of one of them, such as `onLanguage:javascript` or `onCommand:...`, or by id (an API call, a dependency). `*` and `onStartupFinished` do not start it for the built-in extensions: those that wait for them are activated when it starts for another reason, as are those with `workspaceContains:` (the extension host itself checks those when it starts). An extension the user installed that asks for one of these (Prettier activates on `onStartupFinished` only) starts it once startup has finished (`LifecyclePhase.Eventually`), or right away when it is installed after that. Until then the remote extension host shows no extensions as running. Extensions with a browser entry run in the web worker extension host and do not start it. The git extension (`*`) is activated by id (`contrib/webcode/browser/webcodeGit.ts`) when the Source Control view opens, and once startup has finished when a workspace folder is a repository (its branch in the status bar, its files' decorations), except on constrained devices; otherwise the view of a repository said "Scanning folder for Git repositories..." until something else started the host.

## Remote services in the page

With a pod (`options.webcode`), the workbench serves what a remote server would for `vscode-remote://webpod+<podId>/…` from the page itself, through the pod, so that the explorer, editors, search and terminals work as soon as the pod has booted and do not wait for the server:

| Service | Where | How |
|---|---|---|
| Files | `services/webcode/common/webPodFileSystemProvider.ts`, registered in `web.main.ts` (patch `webcode-pod-remote-services`) | `pod.fs`: stat, readdir, whole-file reads and writes, streamed reads, rename, delete, `watch` (recursive, with the watcher's excludes and includes, events carry the request's correlation id). Extension hosts reach the pod's files through it too (`workspace.fs`). Below the server's folder (`/opt/webcode-server`, a read-only tree of host processes that `pod.fs` does not see) it reads the packed server instead (`options.webcode.readOnlyTrees`, `web/src/serverFiles.ts`): the file's place from the tree's index (`server-tree-index.*.json`), its bytes from the chunks in the Cache API, or from the tree the page gave the pod while it has it; read-only, without the guest. The workbench reads the static contributions of the built-in extensions the server runs from there (grammars, snippets, themes, icons). |
| Remote environment | `services/webcode/browser/webcodeRemoteAgentService.ts`, `services/webcode/common/webcodeRemoteEnvironment.ts` | See below. |
| Text and file search | `contrib/webcode/common/webPodSearch.ts`, `ripgrep.ts` | ripgrep in the pod (`options.webcode.ripgrep`, default `node /root/.webpod/bin/rg`: WebPod's ripgrep tool through host node, so that the WebAssembly runs on the host). Text search uses ripgrep's `--json` output and the arguments of the extension host's ripgrep engine; file search lists the folder with `rg --files` once per quick open session and filters it as the pattern changes. Both run through VS Code's `TextSearchManager` and `FileSearchManager`. The remote extension host does not register its own (patch `webcode-search-in-page`). |
| Terminals | `contrib/webcode/common/webPodTerminalBackend.ts` | `pod.spawn(shell, { pty })` in the guest (default `/bin/sh -l`, `options.webcode.shell`); node, npm and npx in it run on the host through the image's node shim. Profiles: the configured ones plus the pod's shell. Terminals live as long as the page (no reconnection). The server's terminal backend stands aside (patch `webcode-terminal-backend`). |
| Forwarded ports | `contrib/webcode/common/webPodTunnel.ts`, `webPodPorts.ts` | A forwarded port is the pod's preview of it (`pod.net.expose`, withdrawn with `pod.net.unexpose` when the port stops being forwarded), unless the page passes its own `tunnelProvider`. Servers are found in terminal output; with the pod's listen events (`pod.net.on('listen' \| 'close')`, WebPod 0.3.4) the listening ports are the forwarding candidates and `remote.autoForwardPortsSource` defaults to `hybrid` (a forwarded port goes when its server stops), else to `output`. The remote extension host does not look for ports in `/proc` (patch `webcode-port-candidates`). |

`contrib/webcode/browser/webcodeRemoteServices.ts` registers search, terminals and ports at startup.

### Remote resources

What the workbench loads by URL from the pod (icons, fonts and themes of the pod's extensions) goes through the construction option `remoteResourceProvider`: the page's service worker (`web/public/webcode-sw.js`, scope: the page's folder) takes requests for `<base>/_remote-resource?<uri>` and hands them to the page (`web/src/remoteResources.ts`), where the workbench reads the file through the pod's file system and answers; the worker sends it with `Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *`. Other requests are not touched. On a first visit the page waits up to 3 s for the worker to take it (registered before anything else, while the workbench loads). The extension host's own code is not loaded this way: it reads the pod's files through the main thread. Previews stay on their own origins (the SDK's default relay); a preview served from the page's origin would need the SDK's preview worker combined into this one.

### Remote environment

`WebCodeRemoteAgentService` gives the workbench the remote environment before the server runs: `createWebCodeRemoteEnvironment` makes the one the server would answer from the folders the page starts it with (`options.webcode.remoteEnvironment`):

| | Default |
|---|---|
| `userHome` | `/root` |
| `serverDataDir` (the server's `--server-data-dir`) | `<userHome>/.webcode`: settings in `data/Machine`, user data in `data/User`, extensions in `extensions` |
| `appRoot` (the server's folder) | `/opt/webcode-server` |
| `tmpDir`, `execPath` | `/tmp`, `/usr/local/bin/node` |

The contract with the server:

- The page starts the server with these folders, so that the paths are the same on both sides: `--server-data-dir <serverDataDir>` (its extensions in `<serverDataDir>/extensions`), `HOME=<userHome>`, cwd the workspace folder, and `--force-disable-user-env` (no login shell in the guest to read the environment). The server's folder in the host processes' read-only tree is its `appRoot`; the page passes it in `options.webcode.remoteEnvironment` rather than both sides assuming it. When the server's answer differs in these paths, the workbench logs a warning.
- The workbench asks the server for its environment at startup (which also sets the connection's token and grace time). Until it answers, the page's environment is given out; after, the server's, which has what only the running server knows: its pid, the log folder of the session, its profiles.
- The extension host's start data take the server's: the workbench asks for them once the server listed its extensions, after the environment request on the same connection.

### Not yet in the page

- Files under `/root` (the home share: the remote settings, `~/.webcode`) go through the guest agent: slower than `/workspace` (the FS Worker), and only once the guest is up.

- Ports of guest processes are in the pod's listen events only with agents that watch them; once every image has one, `remote.autoForwardPortsSource` can default to `process`, which also finds servers that print no URL.
- Shell integration is not injected into the pod's shells.

