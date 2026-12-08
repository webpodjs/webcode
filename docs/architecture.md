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
