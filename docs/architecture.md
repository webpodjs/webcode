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

`web/src/main.ts` boots the pod (`node-fast` image, host processes on) and, without waiting for it, loads the workbench from `vscode/out/vs/workbench/workbench.web.main.internal.js` and calls its `create()` with the construction options:

- `webcode`: the pod (a promise, resolved once it is ready), its id and the workspace folder's path in it (`/workspace`).
- `remoteAuthority` `webpod+<podId>` and `webSocketFactory`, once the server's connection exists (`web/src/server.ts`, `createWebSocketFactory`); the workspace is then `vscode-remote://webpod+<podId>/workspace`. Without it the page opens the workbench without a remote.

`web/src/server.ts` is where the server adds to the pod's boot options (`contributeBootOptions`) and connects the workbench to it.

## The workbench

The workbench does not depend on the WebPod SDK: it receives the pod from the page. `IWebCodeService` (`src/vs/workbench/services/webcode/browser/webcodeService.ts`) gives workbench services the page's `options.webcode`; `IWebPod` (`src/vs/workbench/services/webcode/common/webcodeOptions.ts`) declares the members of the pod they use. `webPodAuthority()` and `parseWebPodAuthority()` map pod ids to remote authorities.

## The server

`dist/server` is the VS Code server (REH) of the same build, without its node binary: it runs on WebPod's node as host processes. What it needs to run there (stand-ins for native modules, ripgrep as WebAssembly, the package host processes read it from) is made from `dist/server`.

## Remote services in the page

With a pod (`options.webcode`), the workbench serves what a remote server would for `vscode-remote://webpod+<podId>/…` from the page itself, through the pod, so that the explorer, editors, search and terminals work as soon as the pod has booted and do not wait for the server:

| Service | Where | How |
|---|---|---|
| Files | `services/webcode/common/webPodFileSystemProvider.ts`, registered in `web.main.ts` (patch `webcode-pod-remote-services`) | `pod.fs`: stat, readdir, whole-file reads and writes, streamed reads, rename, delete, `watch` (recursive, with the watcher's excludes and includes, events carry the request's correlation id). Extension hosts reach the pod's files through it too (`workspace.fs`). |
| Remote environment | `services/webcode/browser/webcodeRemoteAgentService.ts`, `services/webcode/common/webcodeRemoteEnvironment.ts` | See below. |
| Text and file search | `contrib/webcode/common/webPodSearch.ts`, `ripgrep.ts` | ripgrep in the pod (`options.webcode.ripgrep`, default `node /root/.webpod/bin/rg`: WebPod's ripgrep tool through host node, so that the WebAssembly runs on the host). Text search uses ripgrep's `--json` output and the arguments of the extension host's ripgrep engine; file search lists the folder with `rg --files` once per quick open session and filters it as the pattern changes. Both run through VS Code's `TextSearchManager` and `FileSearchManager`. The remote extension host does not register its own (patch `webcode-search-in-page`). |
| Terminals | `contrib/webcode/common/webPodTerminalBackend.ts` | `pod.spawn(shell, { pty })` in the guest (default `/bin/sh -l`, `options.webcode.shell`); node, npm and npx in it run on the host through the image's node shim. Profiles: the configured ones plus the pod's shell. Terminals live as long as the page (no reconnection). The server's terminal backend stands aside (patch `webcode-terminal-backend`). |
| Forwarded ports | `contrib/webcode/common/webPodTunnel.ts` | A forwarded port is the pod's preview of it (`pod.net.expose`), unless the page passes its own `tunnelProvider`. |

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

- Port candidates: WebPod has no event for a port starting to listen, so automatic forwarding uses terminal output (`remote.autoForwardPortsSource: output`).
- Shell integration is not injected into the pod's shells.

