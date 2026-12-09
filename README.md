# WebCode

A browser-based development environment built on [WebPod](https://github.com/webpodjs/webpod) and VS Code OSS.

The editor (the VS Code web workbench) runs in the browser page; the workspace is a WebPod pod booting in parallel in the same page, and the Node side of the editor (extension host, Node extensions) runs in WebPod's host mode where possible.

Status: early development.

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

`?pod=off` opens the workbench without a pod; `?pod=<id>` picks the pod. `?repo=github.com/owner/name` clones a repository into the pod and opens it, `?template=vite-react` creates a project ([docs/open-from-url.md](docs/open-from-url.md)). `npm run dev:sources` runs the workbench from VS Code's sources instead, recompiled as they change.

See [docs/development.md](docs/development.md) for the prerequisites, the whole build and how to change the workbench, [docs/architecture.md](docs/architecture.md) for how the pieces fit together, [docs/debugging.md](docs/debugging.md) for what the debugger can do in WebCode, [docs/browser.md](docs/browser.md) for installing WebCode as an app and its keyboard shortcuts in a browser, [docs/phone.md](docs/phone.md) for phones and touch, [docs/workspace-trust.md](docs/workspace-trust.md) for Restricted Mode (every folder opens in it until trusted), and [docs/python.md](docs/python.md) for Python (language features from basedpyright: Pylance is not on Open VSX).

## License

WebCode is licensed under the [Apache License 2.0](LICENSE). VS Code OSS, which it builds on and patches, is licensed by Microsoft under the MIT License; files adapted from it keep that license and notice.
