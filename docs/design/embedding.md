# Embedding WebCode (design draft)

Status: accepted; built in phases ("Phases", below). Phases 1 and 2 are built: [../embedding.md](../embedding.md). It describes how another site could put WebCode on its pages: an `<iframe>` with URL parameters, a small JavaScript SDK over `postMessage`, and what the browser's isolation and storage rules allow.

## Goals

- A site (documentation, a course, a library's playground) shows a project in WebCode on its page: files from the page or a git repository, an editor, a terminal, the preview of a server the project starts.
- The site can drive it: open a file, change files, run a command, follow a preview's address, read the problems the editor reports.
- Nothing the site does reaches the user's own WebCode: their pods, their sign-ins, their settings.

Not goals here: hosting projects on WebCode's side (WebCode has no backend for them), collaboration, an embed without a browser that can run WebPod.

## What constrains the design

### Cross-origin isolation

WebCode's page is cross-origin isolated (`deploy/README.md`, "Why these origins"): WebPod needs `SharedArrayBuffer`. A document is cross-origin isolated only if its whole frame tree is:

- the top-level page sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`, not in Safari);
- a cross-origin `<iframe>` gets it only with `allow="cross-origin-isolated"`, and its document sends COEP itself (WebCode's does) and may be embedded under COEP (WebCode's files send `Cross-Origin-Resource-Policy: cross-origin`).

So, as things are, **the embedding page must itself be cross-origin isolated**. That is a heavy requirement for a documentation site: every image, script and iframe it loads must allow it.

**Document-Isolation-Policy** (Chromium 137 and later: Chrome, Edge) isolates one document whatever its parent: with `Document-Isolation-Policy: isolate-and-require-corp` on WebCode's embed page, the iframe is cross-origin isolated on any site, and the site changes nothing. Firefox and Safari do not have it (at the time of writing). The design therefore has three cases:

| The browser and the site | What the embed does |
|---|---|
| Chromium with Document-Isolation-Policy | runs in the iframe, on any site |
| The site is cross-origin isolated and passes `allow="cross-origin-isolated"` | runs in the iframe, in any browser that runs WebPod |
| Otherwise | shows a placeholder with "Open in WebCode": a new tab with the project (below, "Open in a tab") |

The embed page checks `crossOriginIsolated` before it starts anything and picks the case itself.

### Storage partitioning

In a third-party iframe, browsers partition storage by the top-level site: IndexedDB, the Cache API, OPFS (the pod's files), service workers, Web Locks and BroadcastChannel. An embed on `docs.example` has its own pods, apart from the user's WebCode tab and from embeds on other sites. This is the security boundary of the design, and it comes from the browser, not from WebCode's code. Consequences:

- The pod of an embed holds only what the embed put there. The SDK can be given full control over it (files, commands) without exposing anything of the user's.
- Persistence is weak: Safari may clear a third-party partition after days without a visit, and a user's "clear site data" for the embedding site clears it. Embeds are **temporary projects** by default.
- WebPod's execution origin and the preview origins are nested frames of the embed: partitioned the same way. The previews keep their own origins (they cannot reach the embed's storage).
- "One tab per pod" (`docs/architecture.md`) takes a Web Lock named after the pod: partitioned, so it only ever collides with another embed of the same pod on the same site. Each embed gets a pod id of its own unless the site names one.

### Cost

A pod is heavy: the browser's processes reach 2.5–4.5 GB of memory with a large project (`test/e2e/bigrepo.mjs`), and the first load downloads WebPod's engine and image (cached afterwards, per partition). An embed must not boot a pod just because the page scrolled past it: **click to start** is the default, and at most one embed runs a pod at a time on a page (starting another one asks the running one to stop, as "Use it here" does between tabs).

## 1. The iframe and its URL

A new page, `/embed/` on the app origin, is the only one meant to be framed (the app's other pages get `Content-Security-Policy: frame-ancestors 'none'`). It loads the same workbench with an embed profile of construction options. Parameters:

| Parameter | Meaning | How |
|---|---|---|
| `repo`, `ref`, `template`, `folder` | the project, as today (`docs/open-from-url.md`) | `web/src/openFromUrl.ts` |
| `files` | none: files come from the SDK (below) | |
| `file` (repeated) | files to open, the first one focused | `defaultLayout.editors` |
| `view` | `editor`, `preview` (the project's first forwarded port in the Simple Browser), `both` | `defaultLayout`, then the preview opened by the page |
| `theme` | `dark`, `light`, `hc`, or a theme's id | `configurationDefaults["workbench.colorTheme"]` |
| `sidebar` | `0` hides the activity bar and side bar | `configurationDefaults` (`workbench.activityBar.location`), layout |
| `terminal` | `0`, `1` (shown), or a command to run in it once the project is there | the page, through the pod's terminal backend |
| `readonly` | `1`: the editor does not save (`files.readonlyInclude: {"**": true}`) | `configurationDefaults` |
| `install` | `auto`, `never` (`webcode.openFromUrl.installDependencies`) | |
| `autostart` | `1`: start without the click | |
| `pod` | a pod id to keep the project between visits (still partitioned per site) | |

Fixed in an embed, whatever the parameters: Workspace Trust on (the project came from elsewhere), no sign-in (no GitHub sign-in, no extension authentication: a token stored in the embed's partition would be readable by the site through the SDK), no settings sync, no "Open Folder" outside the project, the extension gallery off unless the SDK lists extensions to install.

## 2. The SDK

A small ES module (`@webcode/sdk`, a few KB, no dependencies), modeled on StackBlitz's:

```ts
import { embed, open } from "@webcode/sdk";

const vm = await embed(document.getElementById("demo")!, {
  project: { files: { "package.json": "...", "src/main.ts": "..." } },   // or { repo: "github.com/o/r", ref?, folder? }, or { template }
  openFile: ["src/main.ts"], view: "both", theme: "dark", clickToStart: true,
});

await vm.fs.writeFile("src/main.ts", "console.log(1)");
const text = await vm.fs.readFile("src/main.ts");
await vm.fs.rm("dist", { recursive: true });
const run = vm.run("npm", ["test"]);             // { output: ReadableStream<string>, exit: Promise<number>, kill() }
vm.onPreview(({ port, url }) => { /* a forwarded port's address */ });
const problems = await vm.diagnostics();         // [{ path, line, column, severity, message, source }]
await vm.editor.open("README.md");
vm.destroy();
```

`open(project)` does the same in a new tab (below). The SDK makes the iframe (`allow="cross-origin-isolated; clipboard-read; clipboard-write"`), waits for the embed page's `ready` message, and speaks a small request/response protocol over a `MessageChannel` transferred once: the embed page accepts the port only from its parent window, and checks the parent's origin against an optional allow-list given in the URL.

On WebCode's side, `web/src/embed.ts` answers:

- `fs.*` with `pod.fs` (paths below the project's folder only);
- `run` with `pod.spawn` in the project's folder, output streamed back (a terminal of the workbench when `terminal` asks for it);
- `onPreview` with the pod's listen events and the tunnel model (`docs/browser.md`, "Previews");
- `diagnostics` and `editor.open` through two workbench commands added for the embed profile (the markers service, `vscode.open`), called with the construction option `commands` the page already uses;
- a project from `files`: written into the pod before the workbench reads the folder (as `?template=` does), large ones as one zip unpacked by the pod's node (`podUnzip.ts`).

## 3. Open in a tab

When the iframe cannot be isolated, or the site prefers it, `open(project)` opens WebCode in a tab of its own. WebCode's page sends `COOP: same-origin`, which cuts it off from its opener, so the files cannot be posted to it directly. A small page without COOP, `/embed/handoff`, receives them from the opener (`postMessage`, after a `ready` message), stores them in the app origin's IndexedDB (first-party here: a top-level page), and replaces itself with the WebCode page and `?import=<id>`, which writes them into a new pod and opens the folder. A repository or a template needs no handoff: the URL says it all. A project opened this way is the user's: it lands in their own WebCode, in a new pod, under Workspace Trust; the site has no handle on it afterwards.

## 4. Security, summed up

- The embedding site can do anything to the embed's pod: it is a sandbox of that site's partition, empty until the embed fills it. It cannot reach the user's WebCode pods, sign-ins or settings (other partition), nor the previews' storage (other origins).
- The embed does not sign in to anything; credentials in a project the site gave are the site's business.
- The user's code runs where it runs today: host processes in the execution origin's Worker, the guest in WebPod's VM; previews on their own origins.
- Only `/embed/` is frameable; the app's own pages refuse framing, against clickjacking of the full app.
- The SDK channel is a `MessagePort` given by the parent window only; the embed page answers nothing else.

## How others do it

- **StackBlitz SDK**: `embedProject(element, project, options)`, `embedGithubProject`, `openProject` (a new tab, the files posted as a form); options `openFile`, `view`, `theme`, `hideExplorer`, `clickToLoad`, `terminalHeight`; a VM with `applyFsDiff`, `getFsSnapshot`, `editor.openFile`, `preview.getUrl`. Its WebContainers need cross-origin isolation as WebPod does; the click-to-load and the view options map almost one to one onto the parameters above.
- **CodeSandbox**: iframe URL parameters (`view`, `module`, `hidenavigation`, `theme`, `runonclick`), a "define" API that creates a sandbox from posted files on its servers, and Sandpack, an in-page bundler for front-end snippets without a VM.
- **vscode.dev**: no embedding API; projects by URL (`vscode.dev/github/owner/repo`). Upstream's own embedding is self-hosting the workbench with `IWorkbenchConstructionOptions` (as WebCode does), and the `vscode-coi` parameter for isolated frames.

## Phases

**1. The iframe** (first): `/embed/` and its URL parameters (section 1), the embed profile (no sign-in, Workspace Trust on, the gallery off, `/embed/` the only frameable page, `frame-ancestors 'none'` on the others), click to start, a pod id of its own per embed (`embed-<a hash of the project's parameters>`, unless `pod` names one: the same project opens the same pod again, rather than leaving a pod behind at every visit until phase 3's temporary pods), and the isolation check: in an isolated parent with `allow="cross-origin-isolated"` the embed runs; otherwise it shows the placeholder with "Open in WebCode", which opens the same project in a tab (`repo`, `template`: by URL only). `/embed/` sends `Document-Isolation-Policy`: WebPod's execution origins send it too (all versions), so that in Chromium the embed runs on any site. No SDK yet: a site writes the iframe itself.

**2. The SDK** (section 2): the package, `embed()`, the MessagePort channel and `web/src/embed.ts` (`vm.fs`, `vm.run`, `vm.onPreview`, `vm.diagnostics`, `vm.editor`), projects from `files`, `open()` and the handoff page (section 3). As built: a project of files has the pod of a hash of its name and files (the same files, the same pod, with the user's changes); `open()` puts the files into a new folder of the user's own pod (as `?repo=` does), not a new pod; the handoff needs an opener without `Cross-Origin-Opener-Policy: same-origin`.

**3. With WebPod 0.5**: temporary pods (`ephemeral`: WebPod's ephemeral pods, nothing kept), `destroy({ deleteStorage })` (`pod.dispose({ deleteStorage: true })`, or `Pod.deleteStorage` before Start), done; in the app, Manage Pods lists the pods of the execution origin and deletes one (`Pod.listStorage`, `Pod.deleteStorage`). To come: one running embed a page (measured), a site's embed pods listed and cleared from the SDK.

**4. With WebPod 0.8**: a pod of the page's (`pod.share()`, `Pod.attach`): `embed(element, { pod })` runs the embed on the page's pod, shared with what WebCode needs (files, processes, network, host processes' trees), and `openOnPod(project, pod)` WebCode's tab, through the attach page (`/embed/attach.html`, no `Cross-Origin-Opener-Policy`; on WebCode's own origin, so for the origins its deployment lists only). WebCode boots no pod then, holds none of its storage, and its server listens on the pod's first free port from 8000; its processes end with the share. A site such as WebDSH, whose page runs the pod its agent works in, shows that pod in WebCode instead of copying the files.

**5. What a site gives, and sites apart**: the SDK's `Provision` for `embed` and `openOnPod` alike (the site's GitHub sign-in, in memory, now in an embed too; default settings, Workspace Trust's left out; a VS Code profile, the workbench's `profile` option; extensions installed into the pod with the workbench's install command), over the same channel (`github.set`, `config.apply`) or with the attach message, and the pages' `features`. A site's partition key, SHA-256 of its origin (WebDSH's too): an embed's pods `embed-<key>-<name>` (the former 32-bit hash could be matched by another site where the browser does not partition); `openOnPod` for any site, in the site's own origin, which the deployment names for its key (`https://<key>-code.webpodapps.top`: a wildcard route under webpodapps.top, a domain of its own so that the tab is a top-level page of another site than the user's WebCode, which its wildcard DNS record and Universal SSL cover; WebCode's attach page names it to the SDK), which asks the user once and names the site in the window's title; WebCode's own origin for the listed origins (`partition: "shared"`). A partition of WebCode's own (VS Code's IndexedDB names, by a patch) was the other way: an origin of each site's needs no patch, and keeps localStorage, the service worker and every database apart, the browser's way.

## Open questions

- Document-Isolation-Policy: answered. The execution origin, a cross-origin frame of the embed, needs it too: WebPod's execution origins send it (all versions); its Workers inherit the isolation. The Vite plugin's local execution origin does too, from WebPod 0.5.
- WebPod: an ephemeral pod (no persistence, removed on `destroy()`) for embeds, instead of ids that leave partitions behind: answered, `ephemeral` (WebPod 0.5).
- Memory: one running embed a page is a guess; measure two.
- Whether the full app should stay frameable for sites that are isolated and want everything (with sign-in off).
- The SDK's package name and where it lives: answered. `@webpodjs/webcode-sdk` in `sdk/`, also served by WebCode at `/embed/sdk.js`.
