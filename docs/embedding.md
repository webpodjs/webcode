# Embedding WebCode

Another site can show a project in WebCode on its pages: an `<iframe>` of WebCode's embed page, `/embed/`, with the project and what to show in its URL, or the same made and driven by a small JavaScript SDK (its files, commands, previews, problems: "The SDK", below). The embed runs as WebCode does, a Linux pod in the browser (no server), in the site's own storage. The design, and what comes next: [design/embedding.md](design/embedding.md).

```html
<iframe
  src="https://code.webpod.top/embed/?repo=github.com/owner/name&file=src/main.ts&view=both"
  allow="cross-origin-isolated; clipboard-read; clipboard-write"
  referrerpolicy="origin"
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
| `theme` | `dark` (Dark Modern, the default), `light` (Light Modern), `hc` (high contrast), or a theme's id |
| `sidebar` | `0`: no activity bar, no side bar |
| `terminal` | `0`: no panel; `1`: a terminal of the project's folder, shown; anything else: a command, run in a terminal of the folder once the project is there and the user trusts it (instead of the offer to install the project's dependencies), as `npm install && npm run dev` |
| `readonly` | `1`: the editor does not save (`files.readonlyInclude`) |
| `install` | `auto`, `never` or `prompt`: installing a project's dependencies (`webcode.openFromUrl.installDependencies`, [open-from-url.md](open-from-url.md)) |
| `autostart` | `1`: start at once; otherwise the embed waits for a click on Start |
| `pod` | the pod's name (letters, digits, `.`, `_`, `-`; up to 40): a site's embeds with the same one share a pod. It is always the embed's own pod, `embed-<the embedding site's partition key>-<name>` ("Sites apart", below) |
| `ephemeral` | `1`: a temporary pod, which keeps nothing: its files are in memory, gone when the frame goes or loads again, and each tab has its own; `<n>M` (`512M`): one whose workspace and home folder hold at most n MiB each (past it, writes fail with `ENOSPC`) |
| `linux` | `0`: a pod without Linux (WebPod's host-only pod): node, npm, npx and the tools (git, ripgrep, Python) run in the browser; no engine or image downloads, and the pod is up sooner. A program that needs Linux (`apk`, a native executable) is not there. Recommended for JavaScript projects; without it an embed boots Linux |
| `files` | the project's files come from the SDK (below): the embed waits for them |
| `provision` | `1`: the site's settings, profile, extensions and GitHub sign-in come from the SDK (below, "What a site gives"): the embed waits for them |
| `origins` | the origins (comma-separated) of the pages that may drive the embed with the SDK; by default any page that frames it |

## What an embed is

- **Click to start.** A pod is heavy (memory, and WebPod's engine and image to download on a first visit): the frame shows the project's name and Start, unless `autostart=1`. Once started, a reload of the frame (Reload Window) starts again at once.
- **The site's own pods.** Browsers partition a frame's storage by the site of the page it is in: an embed's pods, files and settings are those of that site, apart from the user's WebCode and from embeds on other sites. Each project has its pod, named after a hash of its parameters (`pod` names another), the same embed opens the same pod again, with the changes made in it. A temporary pod (`ephemeral`, WebPod's ephemeral pod) keeps nothing instead: a sandbox that starts from the project each time, which leaves nothing in the site's storage but WebPod's shared downloads (the engine, the image and its boot snapshot, which the next embed reuses). `vm.destroy({ deleteStorage: true })` deletes what a kept pod has (below). Browsers may keep less: Safari can clear a site's partition after days without a visit, and WebKit (Playwright's, `test/e2e/embed.mjs --browser webkit`) kept nothing of an embed's pod from one load to the next.
- **Workspace Trust**, as in the app ([workspace-trust.md](workspace-trust.md)): the project comes from the site, its folder opens in Restricted Mode until the user trusts it, and a `terminal` command or an install runs once they do.
- **No sign-in.** An embed signs in to nothing itself: no GitHub sign-in (no device code flow, no URL callbacks); a private repository is not offered one. The site may give its own GitHub sign-in (below, "What a site gives"), which the embed keeps in memory.
- **No extension gallery**: the built-in extensions and the server's, and those the site lists (below), from the gallery then.
- **Its project only**: Open Folder and Open Recent open nothing else; no start page or Get Started, no Install App.
- **Only `/embed/` is framed**: the app's other pages send `Content-Security-Policy: frame-ancestors 'none'` (`deploy/app/_headers`, `deploy/app/src/worker.js`).

The page is `web/embed/index.html` with `web/src/embed.ts` (the isolation check, the placeholders, the SDK's channel: `embedChannel.ts`), which loads the app's `web/src/main.ts` with the embed's options (`web/src/embedOptions.ts`, `embedSession.ts`); the workbench's side is in `contrib/webcode/browser/webcodeOpenFromUrl.ts` (`options.webcode.embed`: the layout, the files, the terminal) and `webcodeEmbed.ts` (the SDK's problems, editors and previews).

## The SDK

The SDK is one ES module without dependencies, with its types: [`@webpodjs/webcode-sdk`](https://www.npmjs.com/package/@webpodjs/webcode-sdk) on npm (`sdk/`):

```sh
npm install @webpodjs/webcode-sdk
```

```js
import { embed, open } from "@webpodjs/webcode-sdk";

const vm = await embed(document.getElementById("demo"), {
  project: { files: { "package.json": "...", "src/main.ts": "..." }, name: "demo" },  // or { repo, ref }, { template, name }, { folder }
  openFile: ["src/main.ts"], view: "both", theme: "dark", clickToStart: true,
});
await vm.fs.writeFile("src/main.ts", "console.log(1)");
const text = await vm.fs.readFile("src/main.ts");              // readFile(path, null): the bytes
const run = vm.run("npm", ["test"]);                            // { output: ReadableStream<string>, exit: Promise<number | null>, kill() }
vm.onPreview(({ port, url }) => console.log(port, url));        // the ports forwarded as previews, the earlier ones first
const problems = await vm.diagnostics();                        // [{ path, line, column, severity, message, source }]
await vm.editor.open("README.md", { line: 3 });
await vm.destroy({ deleteStorage: true });                     // or vm.destroy(): the iframe goes, the pod's files stay
```

A page without a bundler imports it from WebCode, which serves the same module at `/embed/sdk.js`, of the same version as its embed page: `import { embed, open } from "https://code.webpod.top/embed/sdk.js"`. The package has its own version, apart from WebCode's, and needs WebCode 0.2.0 or later at `origin`; an embed page answers the SDKs published before it ([sdk/CHANGELOG.md](../sdk/CHANGELOG.md) says when a version needs a newer one).

- **`embed(element, options)`** puts the iframe in the element's place (`allow="cross-origin-isolated; clipboard-read; clipboard-write"`, `referrerpolicy="origin"`) and resolves once the embed is connected. Its options are the parameters above: `project`, `openFile`, `view`, `theme`, `sidebar`, `terminal`, `readonly`, `install`, `clickToStart` (default `true`), `pod`, `ephemeral` (`true`, or `{ maxBytes }`, rounded up to whole MiB), `linux` (`false` for `linux=0`); `github`, `settings`, `profile`, `extensions` ("What a site gives", below); and `origin` (WebCode's, default `https://code.webpod.top`; SDK 0.2.0's, `https://webpod.top`, keeps answering), `width`, `height`. `embedUrl(options)` is the iframe's URL, for a page that writes the iframe itself.
- **The VM's calls wait until the embed has started** (Start, or `clickToStart: false`): the pod and the editor are there then. Paths are relative to the project's folder (an absolute one must be in it); nothing outside it is read or written. Errors are `EmbedError`s, with the pod's errno name as `code` (`ENOENT`, `EACCES` for a path outside the folder). `run` starts a process of the pod (`pod.spawn`) in the folder (or `cwd`); a shell command is `run("sh", ["-c", "..."])`. Its output is the page's only: the workbench finds servers to forward (`onPreview`) in its terminals' output, so a server to preview runs in a terminal (the `terminal` option), or its port is forwarded in the Ports view.
- **`vm.destroy(options)`** removes the iframe. With `deleteStorage: true` the embed first closes its pod and deletes what it keeps in the site's storage (`pod.dispose({ deleteStorage: true })`; before Start, `Pod.deleteStorage` of the project's pod, what an earlier visit kept); it resolves once that is done, and the iframe goes even if it failed. Without it the pod's files stay for the next visit. A temporary pod keeps nothing either way. `ephemeral`, `linux` and `deleteStorage` need WebCode 0.3.0 at `origin`: an older embed page keeps an `ephemeral` pod as any other, boots Linux whatever `linux` says, and answers `deleteStorage` with an `EmbedError` of code `ENOSYS`.
- **The channel**: the SDK waits for the embed page's `ready` message, then gives it a `MessagePort` (`MessageChannel`). The embed page takes a port from its parent window only, of the embedding site's origin (the one its pods are named after: "Its pods are its own", below), and from the origins of `origins` when the URL lists them; it answers nothing else. So the SDK drives an embed from the site's top-level page (or a frame of the same origin in it), not from a frame of another origin's. When the frame loads again (Reload Window), the SDK connects again.
- **A project of files** (`project: { files, name }`, `files=1` in the URL): the SDK gives the files once connected, before the embed starts (Start waits for them). The page writes them into `/workspace/<name>` before the workbench reads the folder, unless the folder has files already (an earlier visit's, with the user's changes). Its pod is named after a hash of the name and the files: other files, another pod. Up to 10,000 files, 64 MB.
- **`open(project)`** opens the project in WebCode in a tab of its own, the user's own WebCode, which the site has no hold on afterwards. A repository or a template goes by URL. Files go through the handoff page, `/embed/handoff.html`: WebCode's page cuts itself off from its opener (`Cross-Origin-Opener-Policy`), the handoff page does not; it tells its opener it is ready, takes the files it posts, keeps them in the app origin's IndexedDB and becomes WebCode's page with `?import=<id>` (`web/src/handoff.ts`, `handoffStore.ts`), which writes them into a new folder of the user's pod, `/workspace/<name>-<4 hex digits>`, recorded as not trusted as a project a link makes ([workspace-trust.md](workspace-trust.md)). Call `open()` on a click (browsers open tabs on a user's gesture), from a page without `Cross-Origin-Opener-Policy: same-origin`: that header cuts the page off from the tab it opens too. An embed of files does the same for its own Open in WebCode.

## A pod of the page's

A page that runs a pod of its own (WebPod 0.8.0 and later: `pod.share()`) can show WebCode on it rather than on a pod of the embed's: the same files and processes, in the page and in the editor. WebCode attaches to a share of the pod (WebPod's `Pod.attach`) and boots none.

```js
import { Pod } from "@webpodjs/sdk";
import { embed, openOnPod, podOptions } from "@webpodjs/webcode-sdk";

const pod = await Pod.boot({ id: "my-app", ...podOptions() });  // podOptions(): what WebCode needs of the pod
const vm = await embed("editor", { pod, project: { folder: "/workspace/app" } });
button.onclick = async () => {
  const tab = await openOnPod({ folder: "/workspace/app" }, pod);  // WebCode in a tab of its own, on the same pod
  // tab.close(): its share ends
};
```

- **`podOptions({ origin })`** is what WebCode needs of the pod, merged into the page's own `Pod.boot` options: host processes (`hostExec: { node: true }`: the server and the extension host run as WebPod's host node), `waitFor: "workspace"`, and git's remotes, GitHub's release downloads and Alpine's packages routed through WebCode's CORS proxy at `origin` (`/_proxy`). The proxy answers the execution origins its deployment lists (`PROXY_ORIGINS`), where the pods' net Workers make the requests: a page on another execution origin than WebCode's has it listed there, or routes those hosts otherwise. WebCode's tools (git, ripgrep, Python: `compat/tools.json`) are registered in the pod with wpm, which the `node` and `node-fast` images carry (`image`, the page's choice): in a pod of another image (WebPod's default) the workbench runs without them, and the console says so.
- **`embed(element, { pod })`**: the SDK shares the pod with the embed page (`/embed/?attach=1`) once it is connected, with `WEBCODE_ALLOW` (files, processes, network, host processes' trees), a new share each time the embed page loads (Reload Window) and the earlier one revoked. The embed starts once attached, without a click, and needs no cross-origin isolation of its own: the pod runs in the page, which does (in Chromium, with `Document-Isolation-Policy`; elsewhere, `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`). `ephemeral` and `linux` are the pod's: the embed runs Linux where the pod has it. The editor's server listens on the first free port of the pod from 8000. `vm.destroy()` revokes the share: the server, terminals and tasks WebCode started end (the share's `onDetach`, `hangup`), the pod and its files stay the page's; `destroy({ deleteStorage: true })` is an `EmbedError` of code `EINVAL` (the page disposes its pod).
- **`openOnPod(project, pod, { origin })`** opens WebCode in a tab of its own on the pod, through the attach page, `/embed/attach.html`: it tells its opener it is ready, takes the share's port, attaches (`web/src/attach.ts`) and becomes WebCode's workbench on that pod with the project (`{ folder }`, or a repository or a template it clones or makes there; a project of files: write them into the pod first). It resolves once WebCode has attached, with a `PodTab`. When the tab loads again (Reload Window), it attaches again, on a new share, and the earlier one is revoked. `close()` revokes the share and stops answering the tab: WebCode's processes in the pod end, and the tab's workbench loses its server. Call it on a click, from a page whose `Cross-Origin-Opener-Policy` keeps its opener for the tab: not `same-origin` (`same-origin-allow-popups`, or none; in Chromium, `Document-Isolation-Policy` isolates a page that keeps it). So it is for Chromium: Firefox and Safari isolate a page, as a pod needs, only with `same-origin`, which leaves the tab no opener. The attach page sends no `Cross-Origin-Opener-Policy`, and is not framed.
- **Any site, in its own partition.** By default (`partition: "site"`) WebCode's tab is the attach page of the site's partition, the origin WebCode's deployment names for the site's key, `https://<key>-code.webpodapps.top` ("Sites apart", below): an origin of that site's alone, whose settings and workbench state are that site's, apart from the user's WebCode and from other sites'. The SDK opens WebCode's own attach page, whose ready message names the partition origins (`partitions`: `https://{key}-code.webpodapps.top`), and takes the tab on to the site's. It takes the pod of the site whose key its origin has, and of no other. The first time, it asks the user whether to open WebCode on that site's pod (Open, Cancel: `openOnPod` fails with an `EmbedError` of code `EPERM`), and the window's title names the site. `partition: "shared"` opens WebCode's own origin instead, the user's settings and extensions' state, for the origins WebCode's deployment lists only (`VITE_WEBCODE_ATTACH_ORIGINS`, comma-separated, at build; by default `https://dsh.webpod.top`, WebDSH), as before WebCode 0.7.0; it answers the others with an error (code `EACCES`). Either way it signs in to nothing itself, as an embed, but the site may give it its GitHub sign-in (below). An embed (`/embed/?attach=1`) takes the pod of any page that frames it, as it takes its SDK's channel: the embed's storage is that site's.
- **The opener's GitHub sign-in**: `openOnPod(project, pod, { github })`, the page's GitHub account (`{ accessToken, scopes, account: { id, label } }`, or a function that returns it or none, asked each time the tab loads) goes with the share to the attach page (`web/src/attachedGitHub.ts`). The workbench then has it as the GitHub authentication extension's session, in memory only (its secrets in that tab are not WebCode's stored ones, `web/src/secrets.ts`): the Accounts menu shows the account, and the GitHub extension uses it (git's credentials for github.com, Publish to GitHub, ...) if its `scopes` are the ones that extension asks for (`GITHUB_SCOPES`: `repo`, `workflow`, `user:email`, `read:user`). Signing out in WebCode drops it until the tab loads again; the page's own sign-in stays. Without `github`, the attach page signs in to nothing, as before. Needs WebCode 0.6.0 at `origin` (SDK 0.4.0); an earlier one ignores it.
- `embed({ pod })` and `openOnPod` need WebCode 0.5.0 at `origin`, and WebPod 0.8.0 in the page (`pod.share`) and in WebCode; a site's partition, WebCode 0.7.0 (SDK 0.5.0).

## What a site gives

Besides its pod, a site gives WebCode what it wants there, the same options for `embed` and for `openOnPod` (the SDK's `Provision`; WebDSH's embedding SDK takes the same `github` and names its own configuration so too):

```js
const vm = await embed("editor", {
  project: { repo: "github.com/acme/app" },
  github: () => myGitHubSession(),                              // { accessToken, scopes, account: { id, label } }, or null
  settings: { "editor.fontSize": 15, "files.autoSave": "afterDelay" },
  profile: { name: "Acme", contents: exportedCodeProfile },       // an exported .code-profile (its JSON)
  extensions: ["esbenp.prettier-vscode", "dbaeumer.vscode-eslint@3.0.10", { vsix: bytes }],
});
```

- **`github`**: the site's GitHub sign-in, or a function that returns it, asked each time WebCode's page loads (Reload Window too). The workbench has it as the GitHub authentication extension's session, in memory only (`web/src/attachedGitHub.ts`): the Accounts menu shows it, the GitHub extension uses it for git's credentials for github.com and Publish to GitHub if its `scopes` are `GITHUB_SCOPES`. Signing out drops it until the page loads again. `null` or none: no session; WebCode never signs in itself there. In an embed, given before it starts: a later one is the embed's at its next load.
- **`settings`**: default settings, over WebCode's and the URL parameters'; the user's own changes in that storage still win. Workspace Trust's (`security.*`) and its neighbours' (`extensions.supportUntrustedWorkspaces`, `extensions.supportVirtualWorkspaces`, `task.allowAutomaticTasks`, `remote.extensionKind`) and `window.title`, and the keys below them, are left out, in language sections (`"[python]"`) and as nested objects (`{ "security": { "workspace": ... } }`) too (the console says so). At most 64 KB as JSON.
- **`profile`**: a VS Code profile, the contents of an exported `.code-profile` (its JSON, or the object): the workbench makes a profile of that name from it and uses it (the workbench's `profile` option). It takes its settings (checked as `settings` are), keybindings (without those of Workspace Trust's commands, `workbench.trust.*`, also as another command's arguments), snippets and tasks; not its UI state (`globalState`), extensions or MCP servers (list extensions in `extensions`). Only where the storage is the site's, an embed or the site's partition: on WebCode's own origin (`openOnPod`'s `partition: "shared"`), where it would be one of the user's profiles, it is left out.
- **`extensions`**: installed into the pod (`~/.webcode/extensions`, docs/extensions.md) once the editor is there, with the workbench's install command; those the pod has already are left alone, and a VSIX once (its SHA-256, in that folder's `.site-vsix.json`). A gallery id (`publisher.name`, `publisher.name@1.2.3`, or `{ id, version, preRelease }`) comes from Open VSX: an embed that lists one has the gallery. A VSIX's bytes (`{ vsix }`, up to 50 MB) are written into the pod's `/tmp` and installed from there. Up to 20. VS Code asks the user to trust the publisher of each one (Trust Publisher & Install) the first time, and, in Restricted Mode, for one that needs a trusted workspace, whether to trust it (Install leaves it in Restricted Mode), as for any install. One that fails or is refused is named in a notification and on the console. In WebCode's tab on a site's partition ("Sites apart") a site's extension runs in its pod only: one with a browser entry (`browser` in its `package.json`: the web worker extension host, in the browser), an extension pack and one with dependencies are not installed there (its manifest from Open VSX, of its version or the latest, or the VSIX's own). A site that runs the pod can also put extensions into `~/.webcode/extensions` itself, in the server's format (`extensions.json`).
- **The channel**: an embed with any of them has `provision=1` and waits for them: the SDK sends `github.set` (the session or `null`) and `config.apply` (`{ settings, profile, extensions }`) once connected, before it starts, and again each time the embed page loads. To WebCode's tab they go with the share's port, in the `webcode-attach` message (`github`, and `provision`: `{ settings, profile, extensions }`). A session that is not one (a GitHub user's numeric id, a label, a token of at most 4096 characters without white space, at most 32 scopes of at most 100 characters each) is an error of code `EINVAL`, before the user is asked anything; a site's embed may ask for the session again (the event `github.request`), and the SDK gives it again. WebCode's pages say what they take in their ready message (`features`: `pod.attach`, `github`, `config.settings`, `config.profile`, `config.extensions`, `partition`); the SDK fails with an `EmbedError` of code `ENOSYS` when WebCode lacks one that the options need (WebCode before 0.7.0: all of them, but `openOnPod`'s `github`, which 0.6.0 takes).

## Sites apart

Each site that embeds WebCode, or opens it on its pod, has a partition of its own: its key is the first 16 hex digits of SHA-256 of the site's origin (`partitionKey(origin)`, in the SDK; `web/src/partition.ts`), the same as WebDSH's.

- **An embed** is in the browser's partition of the top-level site (Chrome, Firefox and Safari partition a frame's storage by default), and its pods are named after the embedding site's key, `embed-<key>-<name>`, also where the browser does not partition. (WebCode before 0.7.0 named them after a 32-bit hash of the site's origin, which another site could match: an embed starts on a new pod then, and the site gives its project again.) No site embeds WebCode from a site's partition: there the embed page does not run, and the Worker answers none of `/embed/` but the attach page. Nor in a page of WebCode's own sites, webpod.top's (code.webpod.top, staging) and webpodapps.top's (the partitions): there the embed's frames of the execution origin and of the previews would have that site's storage, the user's pods in WebCode or every site's tab's; the embed page says so and does not start (`web/src/embedOptions.ts`, `onWebCodeSite`; the top-level page's origin, else the parent's). Nor where it does not know the embedding site, after which its pods and storage are named: the top-level page's origin (`location.ancestorOrigins`, Chromium and Safari), else, in a frame of the top-level page, the parent's from the referrer. In Firefox an embed in a frame of a frame, or in a page whose referrer policy leaves the origin out, does not start: a site that writes the iframe itself gives it `referrerpolicy="origin"`, as `embed()` does.
- **WebCode's tab on a site's pod** is a top-level page, which the browser does not partition: it is the attach page of the site's own origin, the deployment's partition origin for its key (`VITE_WEBCODE_PARTITIONS`: `https://{key}-code.webpodapps.top` on code.webpod.top, `https://{key}-code-staging.webpodapps.top` on staging; `http://<key>.localhost:<port>` under the dev server; a build without it has none, and `openOnPod` there needs `partition: "shared"`). Its IndexedDB, localStorage and service worker (the settings, the workbench's state, the profile) are that origin's; the attach page there takes the pod of the site of that key only. They are on a domain of their own, webpodapps.top, another site than WebCode's (webpod.top): the tab is a top-level page of another site than the user's WebCode, so what the browser keeps by the top-level site, a frame's storage (the execution origin's: the pods; the previews' service workers) and the HTTP cache, is never the user's WebCode's there. That is what keeps the tab apart from the user's WebCode; the frame policy and the extensions' checks below stay as a second line. All the partitions are one site, webpodapps.top: the HTTP cache has the workbench's files once for all of them, apart from code.webpod.top's (a user's first tab on a site's pod downloads the workbench once more); what keeps them apart from each other is the origin (IndexedDB, localStorage, service workers; WebCode sets no cookies). There, WebCode's Worker answers neither the app's pages, the embed's, nor sign-in (`deploy/README.md`, "Deploy"), and the app's page does not run without a site's pod; on a host of the partitions' form that is none (`<anything>-code.webpodapps.top`) it answers nothing. The workbench's state of a pod of another page's is named after its site (the remote authority `webpod+attached-<key>`), also on WebCode's own origin.
- **No frame of the execution origin there.** A partition origin is a top-level page of the partitions' site (webpodapps.top): a frame of WebPod's execution origin in it, at any depth, would have one storage for every site's tab there, not the site's alone; and the previews' service workers are partitioned the same way. A site reaches the browser from its pod in more ways than its extensions (webviews, previews, what its server sends), so the origin itself frames neither: the partitions have a Worker of their own (`webcode-sites`, `deploy/README.md`, "Deploy"), which answers every request there (only the attach page is a page there) with `Content-Security-Policy: frame-src 'self' https://*.webpodjs.com/site/; object-src 'none'` (`deploy/app/src/worker.js`, `siteCsp`). The workbench's frames there, the webviews and the web worker extension host, are the cdn's `site/` copies (`VITE_WEBCODE_SITE_FRAMES`), whose own policy frames the `site/` copies alone (`deploy/cdn/_headers`); nothing below `site/` redirects (after a redirect a `frame-src` of a path matches any path of the host): the cdn's files are served as they are named (`html_handling = "none"`), and what its Worker answers itself (404, 405) is no document (`default-src 'none'; sandbox`): the site's content in a webview, its `srcdoc`, `blob:` and `data:` frames (which inherit the policy) and their navigations frame neither the execution origin nor the previews either. So the tab shows no preview of the site's pod (the Simple Browser, the preview tab): they would not work there anyway, the pod's preview service worker being in the site's page's partition; they are the site's page's to show. The tab boots no pod of its own and opens no storage of the user's WebCode: it attaches to the site's pod over the share's port.

## An example

[examples/embed/index.html](examples/embed/index.html) is a site's page with WebCode in it: a project of files embedded with the SDK, and buttons that drive it (a command run in the pod, a file written and opened, the editor's problems, Open in WebCode). Its server (`terminal: "npm start"`) runs in a terminal of the embed once the user trusts the folder, and shows beside the editor (`view: "both"`); the page logs its address (`onPreview`). Serve it from any origin, as a site would:

```sh
node docs/examples/embed/serve.mjs              # http://localhost:8090/, for Chromium
node docs/examples/embed/serve.mjs --isolated   # with COOP and COEP: Firefox and Safari too, but not open()
```

It embeds `https://webpod.top`'s WebCode; `?webcode=<origin>` another one's, as `http://localhost:8090/?webcode=https://staging.webpod.top`. A local WebCode (`vite preview`) frames its execution origin in its own origins' pages only: there, put the page into `dist/web` and open it on the server's other name, as `test/e2e/embed-sdk.mjs` does. `test/e2e/embed-example.mjs` runs the page against a deployed WebCode (staging, by default), end to end.

## Security

Any site can frame `/embed/` and drive it with the SDK. What keeps the user's own WebCode, and other sites' embeds, out of its reach:

- **Its pods are its own.** An embed's pod is `embed-<the embedding site's partition key>-<name>` (`web/src/embedOptions.ts`, "Sites apart"): `pod=default` is the embed's `default`, never the user's `default` or another of their pods; and another site's embed of the same name is another pod, also in a browser that does not partition a frame's storage (the user turned it off). The embedding site is the top-level page's origin where the browser says it (`location.ancestorOrigins`: Chromium, Safari), else the parent's (`document.referrer`; with `Referrer-Policy: no-referrer`, such sites share one name). Browsers partition by default (Chrome, Firefox, Safari): the embed's pods and settings are in the site's partition, apart from the user's WebCode.
- **The channel is the parent's, and the site's.** The embed page takes the SDK's port from `window.parent` only, and only when the parent's origin is the embedding site's, the one its pods and storage are named after: a frame of another origin's in the site's page (an ad, a widget, user content) that frames `/embed/` does not drive the site's pods, settings or sign-in (a site that uses `Referrer-Policy: no-referrer` in Firefox has no name there, and no channel). `origins` narrows the parent origins it takes it from, and widens nothing. What the SDK reads and writes is in the project's folder of the embed's pod.
- **No sign-in**: nothing an embed has gives access to the user's accounts. A GitHub sign-in the site gives is the site's, in memory; the site's settings may not turn Workspace Trust off.
- **Workspace Trust**: nothing of the project runs (installs, a `terminal` command, tasks) until the user trusts it in the embed; `vm.run` is the site's own command, in the site's own pod.
- **A handoff asks the user.** The handoff page shows which site gives the project and how many files, and imports nothing until the user chooses Open there (a click on WebCode's page, which the site cannot make): a site cannot import files into the user's WebCode by itself. They go into a new folder of the user's pod, under Workspace Trust.
- **A pod of the page's** (above): an embed runs on the page's pod with what the share allows; the attach page takes a site's pod in that site's partition only, which holds nothing of the user's WebCode, and asks the user first; on WebCode's own origin, from the listed origins only.
- **Only `/embed/` is framed**: the app's other pages refuse framing (`frame-ancestors 'none'`), as do the handoff and attach pages.

## Trying it locally

`npm run dev` and `vite preview` (in `web/`) serve `/embed/` with the deployed app's headers, `Document-Isolation-Policy` included, and so does their execution origin (WebPod's Vite plugin, from WebPod 0.5): in Chromium the embed runs in a page that is not isolated, as deployed. The local execution origin lets the app's own origins frame it, `localhost` and `127.0.0.1` on the server's port: put the embedding page on the other name than the embed's, as `test/e2e/embed.mjs` and `embed-sdk.mjs` do (a page of `http://localhost:<port>` that frames `http://127.0.0.1:<port>/embed/`).
