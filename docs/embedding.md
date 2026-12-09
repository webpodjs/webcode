# Embedding WebCode

Another site can show a project in WebCode on its pages: an `<iframe>` of WebCode's embed page, `/embed/`, with the project and what to show in its URL. The embed runs as WebCode does, a Linux pod in the browser (no server), in the site's own storage. A JavaScript SDK to drive it (files, commands, previews) comes later: [design/embedding.md](design/embedding.md), "Phases".

```html
<iframe
  src="https://webpod.top/embed/?repo=github.com/owner/name&file=src/main.ts&view=both"
  allow="cross-origin-isolated; clipboard-read; clipboard-write"
  style="width: 100%; height: 600px; border: 0"
></iframe>
```

## Cross-origin isolation

A pod needs `SharedArrayBuffer`, so a cross-origin isolated frame.

- **Chromium** (Chrome, Edge: 137 and later): the embed page isolates itself, on any page, with `Document-Isolation-Policy: isolate-and-require-corp`, and so does WebPod's execution origin, a frame of the embed. The site changes nothing.
- **Other browsers** (Firefox, Safari): a frame is isolated only when the page it is in is, and lets it be. The page that has the iframe sends

  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```

  (everything that page loads from other origins must then allow it: `Cross-Origin-Resource-Policy`, or CORS), and the iframe has `allow="cross-origin-isolated"`. WebCode's files send what such a page needs of them (`Cross-Origin-Embedder-Policy`, `Cross-Origin-Resource-Policy: cross-origin`).

Otherwise the frame shows the project's name and **Open in WebCode**: WebCode in a tab of its own with the same project (`?repo=`, `?ref=`, `?template=`, `?name=`), in the user's own WebCode. The console says what the page lacks.

## Parameters

| Parameter | Meaning |
|---|---|
| `repo`, `ref`, `template`, `name`, `folder` | the project, as on the app's page ([open-from-url.md](open-from-url.md)): a repository cloned into the pod, a project made from a template, or a folder of the pod |
| `file` | a file to open, relative to the project's folder; repeated for more (up to 20), the first one focused. They open once the project is there (a clone has finished); one that is not there is left out |
| `view` | `editor` (the default); `both`: the project's server opens in the Simple Browser, beside the editor, as soon as its port is forwarded; `preview`: the same, without the side bar (unless `sidebar=1`) |
| `theme` | `dark`, `light`, `hc` (high contrast), or a theme's id |
| `sidebar` | `0`: no activity bar, no side bar |
| `terminal` | `0`: no panel; `1`: a terminal of the project's folder, shown; anything else: a command, run in a terminal of the folder once the project is there and the user trusts it (instead of the offer to install the project's dependencies), as `npm install && npm run dev` |
| `readonly` | `1`: the editor does not save (`files.readonlyInclude`) |
| `install` | `auto`, `never` or `prompt`: installing a project's dependencies (`webcode.openFromUrl.installDependencies`, [open-from-url.md](open-from-url.md)) |
| `autostart` | `1`: start at once; otherwise the embed waits for a click on Start |
| `pod` | the pod's name (letters, digits, `.`, `_`, `-`; up to 40): a site's embeds with the same one share a pod. It is always the embed's own pod, `embed-<a hash of the embedding site's origin>-<name>` |

## What an embed is

- **Click to start.** A pod is heavy (memory, and WebPod's engine and image to download on a first visit): the frame shows the project's name and Start, unless `autostart=1`. Once started, a reload of the frame (Reload Window) starts again at once.
- **The site's own pods.** Browsers partition a frame's storage by the site of the page it is in: an embed's pods, files and settings are those of that site, apart from the user's WebCode and from embeds on other sites. Each project has its pod, named after a hash of its parameters (`pod` names another), the same embed opens the same pod again, with the changes made in it. The design's temporary pods, removed when the embed goes, need WebPod 0.5. Browsers may keep less: Safari can clear a site's partition after days without a visit, and WebKit (Playwright's, `test/e2e/embed.mjs --browser webkit`) kept nothing of an embed's pod from one load to the next.
- **Workspace Trust**, as in the app ([workspace-trust.md](workspace-trust.md)): the project comes from the site, its folder opens in Restricted Mode until the user trusts it, and a `terminal` command or an install runs once they do.
- **No sign-in.** An embed signs in to nothing: no GitHub sign-in (no device code flow, no URL callbacks), no Accounts menu; a private repository is not offered one.
- **No extension gallery**: the built-in extensions and the server's.
- **Its project only**: Open Folder and Open Recent open nothing else; no start page, no Install App.
- **Only `/embed/` is framed**: the app's other pages send `Content-Security-Policy: frame-ancestors 'none'` (`deploy/app/_headers`, `deploy/app/src/worker.js`).

The page is `web/embed/index.html` with `web/src/embed.ts` (the isolation check, the placeholders), which loads the app's `web/src/main.ts` with the embed's options (`web/src/embedOptions.ts`); the workbench's side is in `contrib/webcode/browser/webcodeOpenFromUrl.ts` (`options.webcode.embed`).

## Security

Any site can frame `/embed/`. What keeps the user's own WebCode, and other sites' embeds, out of its reach:

- **Its pods are its own.** An embed's pod is `embed-<a hash of the embedding site's origin>-<name>` (`web/src/embedOptions.ts`): `pod=default` is the embed's `default`, never the user's `default` or another of their pods; and another site's embed of the same name is another pod, also in a browser that does not partition a frame's storage (the user turned it off). The embedding site is the top-level page's origin where the browser says it (`location.ancestorOrigins`: Chromium, Safari), else the parent's (`document.referrer`; with `Referrer-Policy: no-referrer`, such sites share one name). Browsers partition by default (Chrome, Firefox, Safari): the embed's pods and settings are in the site's partition, apart from the user's WebCode.
- **No sign-in**: nothing an embed has gives access to the user's accounts.
- **Workspace Trust**: nothing of the project runs (installs, a `terminal` command, tasks) until the user trusts it in the embed.
- **Only `/embed/` is framed**: the app's other pages refuse framing (`frame-ancestors 'none'`).

## Trying it locally

`npm run dev` and `vite preview` (in `web/`) serve `/embed/` with the deployed app's headers but `Document-Isolation-Policy`: their execution origin (WebPod's Vite plugin, until WebPod 0.5) does not send it, and its frame would not be isolated in a page that is not. Locally, the embedding page is isolated, in every browser. The local execution origin lets the app's own origins frame it, `localhost` and `127.0.0.1` on the server's port: put the embedding page on the other name than the embed's, as `test/e2e/embed.mjs` does (a page of `http://localhost:<port>` that frames `http://127.0.0.1:<port>/embed/`).
