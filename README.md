# WebCode

A browser-based development environment built on [WebPod](https://github.com/webpodjs/webpod) and VS Code OSS.

The editor (the VS Code web workbench) runs in the browser page; the workspace is a WebPod pod booting in parallel in the same page, and the Node side of the editor (extension host, Node extensions) runs in WebPod's host mode where possible.

Use it at [code.webpod.top](https://code.webpod.top).

> **Public preview (0.7.0).** WebCode works for everyday web projects (Node, TypeScript, Vite, git, extensions from Open VSX), but it is an early release: some things work differently from VS Code on the desktop, some do not work yet, and data in a pod should be backed up (pushed, or downloaded as a zip). See the [release notes](docs/release-notes/0.7.0.md) ([中文](docs/release-notes/0.7.0.zh-CN.md); [0.6.0](docs/release-notes/0.6.0.md), [0.5.1](docs/release-notes/0.5.1.md), [0.5.0](docs/release-notes/0.5.0.md), [0.4.1](docs/release-notes/0.4.1.md), [0.4.0](docs/release-notes/0.4.0.md), [0.3.1](docs/release-notes/0.3.1.md), [0.3.0](docs/release-notes/0.3.0.md), [0.2.0](docs/release-notes/0.2.0.md), [0.1.0](docs/release-notes/0.1.0.md)) and the known limitations below. Please [report issues](https://github.com/webpodjs/webcode/issues/new).

## Known limitations

- **Debugging**: the programs you debug run in the pod (the Linux of the browser tab), not on your computer; debugging a browser (`chrome`, `msedge` launch configurations) is not supported: use the browser's developer tools ([docs/debugging.md](docs/debugging.md)).
- **Python**: no Pylance, which is not on Open VSX: language features come from basedpyright (or ty) ([docs/python.md](docs/python.md)).
- **Extensions** come from [Open VSX](https://open-vsx.org) only, not from the Visual Studio Marketplace. Some may not work in the pod yet ([docs/extensions.md](docs/extensions.md)).
- **Full-text search** is slow in large repositories (tens of thousands of files).
- **Files created right before a crash**: a new file written in the last tenth of a second or so before the tab crashes or the browser is killed (or still open for less than 5 s then) is not there afterwards (whole or absent, never empty).
- **Phones and tablets** have a layout of their own ([docs/phone.md](docs/phone.md)), not yet verified on real devices.
- **A pod without Linux** runs what WebPod's host runs: node, npm, npx, the shell and the tool packages. Native executables, `apk` and the guest's own programs need the pod reopened with Linux.
- **Execution origin**: pods run in an execution origin on another site than WebCode's (`webpodexec.top`); in Safari and on iPhone and iPad, whose tracking prevention clears the data of such a site, in the one on WebCode's own site (`exec.webpod.top`; [deploy/README.md](deploy/README.md)). Pods made in one are not in the other.
- **Safari and WebCode's frames**: Safari may clear the data of webpodjs.com, where WebCode's webviews and extension host run. Nothing of yours is kept there: they set themselves up again within seconds.

## How it is built

WebCode is a thin fork of VS Code OSS, pinned to one upstream release (`upstream.json`):

| Path | What |
|---|---|
| `upstream.json` | the upstream repository, tag and commit |
| `patches/` | changes to upstream files, one topic per patch, applied in the order of `patches/series` |
| `src/` | new workbench sources, laid out as in VS Code's `src/` and copied over it (an overlay: no patch needed for new files) |
| `extensions/` | WebCode's own built-in extensions, copied into VS Code's `extensions/` (the overlay too) and built with upstream's |
| `product/` | `product.json` overrides (name, icons, Open VSX gallery) and resources that replace upstream's |
| `web/` | the WebCode page (a Vite app): boots the pod and the workbench |
| `scripts/` | `vscode.mjs` (checkout and patch queue), `build.mjs` (the build) |
| `lib/` | the upstream checkout (`lib/vscode`) and its build outputs, not committed |
| `dist/` | the build: `web/` (the page, with the workbench under `vscode/`), `exec/` (WebPod's execution origin), `server/`, `manifest.json` |

The web workbench and the server are built from the same checkout with the same commit id (this repository's `HEAD`), which the remote protocol requires.

## Quick start

```sh
node scripts/build.mjs prepare install web   # lib/vscode-web
cd web && npm install && npm run dev         # http://localhost:8080
```

`?pod=off` opens the workbench without a pod; `?pod=<id>` picks the pod. `?repo=github.com/owner/name` clones a repository into the pod and opens it, `?template=vite-react` creates a project ([docs/open-from-url.md](docs/open-from-url.md)). Other sites can show a project in WebCode in an iframe of `/embed/` ([docs/embedding.md](docs/embedding.md)). `npm run dev:sources` runs the workbench from VS Code's sources instead, recompiled as they change.

See [docs/development.md](docs/development.md) for the prerequisites, the whole build and how to change the workbench, [docs/architecture.md](docs/architecture.md) for how the pieces fit together, [docs/debugging.md](docs/debugging.md) for what the debugger can do in WebCode, [docs/browser.md](docs/browser.md) for installing WebCode as an app and its keyboard shortcuts in a browser, [docs/phone.md](docs/phone.md) for phones and touch, [docs/workspace-trust.md](docs/workspace-trust.md) for Restricted Mode (every folder opens in it until trusted), and [docs/python.md](docs/python.md) for Python (language features from basedpyright: Pylance is not on Open VSX). Releases: [docs/contributing/release.md](docs/contributing/release.md).

## License

WebCode is licensed under the [Apache License 2.0](LICENSE). VS Code OSS, which it builds on and patches, is licensed by Microsoft under the MIT License; files adapted from it keep that license and notice.
