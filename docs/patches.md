# Patches

`patches/series` lists the patches in the order they apply; each `patches/<name>.diff` is a description followed by a `git diff`. `node scripts/vscode.mjs export` writes both from the patch commits in `lib/vscode`: never edit a diff by hand.

Rules:

- Prefer the workbench's embedding API (`IWorkbenchConstructionOptions`, given by the page in `web/src/main.ts`) and new files in the overlay (`src/`, `extensions/`) to patches. A patch is for what neither can do.
- One topic per patch, as small as it can be: every patch is rebased onto each new VS Code release.
- The description says what the patch changes and why, so that whoever rebases it can tell whether it is still needed.
- A patch does not add overlay files (`export` refuses).

| Patch | What |
|---|---|
| `webcode-contributions` | imports WebCode's workbench contributions (`vs/workbench/contrib/webcode/browser/webcode.contribution`) into the web workbench |
| `no-copilot` | leaves the built-in Copilot extension and the Copilot runtime's (native) platform packages out of the server build |
| `webcode-pod-remote-services` | with a pod, registers the pod's file system for `vscode-remote` and the remote agent whose environment the page knows, in place of the server's |
| `webcode-search-in-page` | the remote Node extension host does not register ripgrep search for `webpod+` authorities |
| `webcode-terminal-backend` | the server's terminal backend is not registered when a backend for its authority exists |
| `web-extension-host-first` | runs every extension that can run in the web worker extension host there, also when it is installed remotely; product.json's `extensionKind` may opt an extension out with `-web`; the TypeScript extension and the extensions with TypeScript server plugins run in the remote one while one of those is enabled, in a trusted folder ([extensions.md](extensions.md), [workspace-trust.md](workspace-trust.md)) |
| `web-extension-host-remote-resources` | the web worker extension host gets the files of remotely installed extensions (and of the workspace) on its frame's own origin: a service worker of the frame asks the window, which reads them (fetch, XMLHttpRequest and `new Worker` of `vscode-remote` URIs work) |
| `webview-image-proxy` | webviews load images of other sites through `/_img` on the frames' origin (COEP `require-corp` would block them; Safari has no `credentialless`) |
| `lazy-remote-extension-host` | starts the pod's remote (Node) extension host only when one of its extensions is activated (`ExtensionHostStartup.LazyOnActivation`) |
| `web-extensions-in-remote` | web extensions are installed on the remote (the pod) too, not in the browser's storage: one place for every extension |
| `webcode-lint` | WebCode's own files are linted without upstream's (Microsoft) header rule; their folders are listed in `i18n.resources.json` |
| `web-extension-host-loopback` | the web worker extension host's frame may load the workbench's scripts from `http://127.0.0.1` and from names under localhost (a site's partition, `http://<key>.localhost`) as from `http://localhost` (dev and preview servers) |
| `github-device-code-proxy` | GitHub's device code flow is offered in the web worker extension host when the embedder proxies GitHub's endpoints (`codeExchangeProxyEndpoints`), and posts to the proxy |
| `webcode-port-candidates` | the remote extension host does not look for port candidates in `/proc` for `webpod+` authorities |
| `debuggers-before-extension-host` | the debuggers that extensions contribute are available (F5, Start Debugging) before their extension host has registered its debug adapters: the remote one starts on demand |
| `side-bar-replaces-editor` | the side bar can take the editor area's place when it shows (`setSideBarReplacesEditor`), for WebCode's narrow layout on a phone ([phone.md](phone.md)) |
| `touch-row-height` | taller rows in the explorer, open editors, search, SCM, tree views and quick input where the primary pointer is a finger |
| `webcode-language-packs` | the web workbench does not register upstream's language packs service (the gallery's language packs): WebCode's, with the build's display languages, takes its place ([languages.md](languages.md)) |
| `git-identity-prompt` | a commit that fails for want of git's user.name or user.email offers to set them (prefilled from the GitHub account when signed in) in the global git config, then runs again |
| `extension-update-target-platform` | an extension installed from the gallery, and one compared with the gallery for updates, take the gallery's build for the server's target platform when there is one (not the universal build a query for the web answered): ms-python.python was updated at every load ([extensions.md](extensions.md)) |
| `simple-browser-restored-preview` | a Simple Browser restored with the window asks WebCode (`webcode.currentPreviewUrl`) for the address now of a preview it had: a forwarded port's preview has another address in the next load ([browser.md](browser.md), "Previews") |
| `port-forward-errors` | an automatic port forward that fails says why (an error notification with Retry) and leaves a row in the Ports view ("Not forwarded: <reason>") whose Forward Port tries again; upstream drops it silently |
| `webcode-version` | the About dialog shows WebCode's version (product.json's `webcodeVersion`) with VS Code's; `productService.version` stays VS Code's |
| `ctrl-keys-under-ime` | a Ctrl chord with a printable key that iPadOS with a CJK input method reports as keyCode 229 without a composition (Ctrl+`) is its physical key (`code`), not the input method's; other 229s are unchanged |
| `workspace-trust-own-folder` | a folder can be kept untrusted under a trusted parent (an untrusted entry of its own, until it is trusted itself): a project a link makes in a trusted `/workspace` opens in Restricted Mode ([workspace-trust.md](workspace-trust.md)) |
| `embedder-defaults-not-cached` | the embedder's `configurationDefaults` are not cached as defaults overrides, and a cached override of one of their keys is not taken: the workbench took an earlier load's cached value over this load's, so an embed's `?theme=light` after a load without it kept Dark Modern ([embedding.md](embedding.md)) |
| `frames-service-worker-restore` | the webview and web worker extension host frames register their service worker again when it is gone while they are open (Safari's tracking prevention removes the cdn site's data): an open webview's resources and extensions activated later keep loading |
