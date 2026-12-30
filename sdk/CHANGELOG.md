# Changelog

The versions of `@webpodjs/webcode-sdk`, and the WebCode each needs at `origin`.

## 0.5.0

Needs WebCode 0.7.0 for what is new; the rest needs what it needed in 0.4.0.

- What a site gives WebCode besides its pod (`Provision`), for `embed` and `openOnPod` alike: `github` (now for an embed too: the session, `null`, or a function asked each time WebCode's page loads), `settings` (default settings; Workspace Trust's and its neighbours' left out), `profile` (an exported `.code-profile`: its settings, keybindings, snippets and tasks; not on WebCode's own origin), `extensions` (gallery ids or VSIXs, installed into the pod). An embed with any of them waits for them (`provision=1`). WebCode's pages say what they take (`features`); an option WebCode lacks is an `EmbedError` of code `ENOSYS`.
- `openOnPod(project, pod, { partition })`: by default (`"site"`) WebCode's tab is in the site's partition, the origin WebCode's deployment names for the site's key (`https://<key>-code.webpodapps.top`, a domain of its own, another site than WebCode's; WebCode's attach page names it, and the SDK takes the tab there), for any site, apart from the user's WebCode (the user is asked once there; declined: code `EPERM`). `"shared"`: WebCode's own origin, for the origins its deployment lists, as before. After WebCode's tab is ready, `openOnPod` waits as long as the tab is open.
- `embed()`'s iframe has `referrerpolicy="origin"`: WebCode 0.7.0's embed page does not start where it does not know the embedding site (Firefox, which does not name the top-level page: a frame of a frame, or no referrer), nor in a page of WebCode's own sites (webpod.top's, webpodapps.top's). A site that writes the iframe itself gives it `referrerpolicy="origin"`.
- `podOptions()` names WebCode's image, `node-fast` (`image`; `podOptions({ image })` or the page's own `image` names another): with `@webpodjs/sdk` 0.8.2 and later, `Pod.boot` boots it from its execution origin, so the pod has node, npm and wpm, and WebCode registers its tools (git, ripgrep, Python) there. An earlier `@webpodjs/sdk` takes the name as a label only and boots WebPod's minimal guest, without them: boot with the Vite plugin's `bootPod({ ...podOptions(), image: "node-fast" })` there.
- `partitionKey(origin)`: a site's partition key, the first 16 hex digits of SHA-256 of its origin (WebDSH's too).
- Error codes as WebDSH's SDK has them: WebCode's tab closed before it attached, `ECANCELED`; a tab or an embed page that does not answer, `ETIMEDOUT` (`openOnPod` waits again for the partition's page).

## 0.4.0

Needs WebCode 0.6.0 for `github`; the rest needs what it needed in 0.3.0.

- `openOnPod(project, pod, { github })`: the page's GitHub sign-in (`GitHubSession`, or a function that returns it, asked each time WebCode's tab loads) for WebCode's tab on the pod, which keeps it in memory as its GitHub session. `GITHUB_SCOPES`: the scopes VS Code's GitHub extension asks for. An earlier WebCode ignores it.

## 0.3.0

Needs WebCode 0.5.0 for a pod of the page's (`embed(element, { pod })`, `openOnPod`); the rest needs what it needed in 0.2.0.

- `origin` defaults to `https://code.webpod.top`, WebCode's address now. `https://webpod.top`, the former default, keeps WebCode's embed page (`/embed/`), so pages on SDK 0.2.0 and earlier keep working.
- `embed(element, { pod })` with a pod of the page's (WebPod 0.8.0's `pod.share()`): the embed runs on it, shared with `WEBCODE_ALLOW`, and starts once attached; `openOnPod(project, pod)`: WebCode in a tab of its own on it, through the attach page, for the origins WebCode's deployment lists (Chromium only), attached again when the tab reloads; `podOptions({ origin })`: what WebCode needs of the pod, for `Pod.boot`. Needs WebCode 0.5.0; an older embed page boots a pod of its own and ignores the page's.

## 0.2.0

Needs WebCode 0.3.0 for what is new; the rest works with WebCode 0.2.0.

- `embed(element, { ephemeral })`: a temporary pod, which keeps nothing in the site's storage (`true`, or `{ maxBytes }`: at most that much, in whole MiB, in its workspace and its home folder each). An embed page of WebCode 0.2.0 keeps the pod as any other.
- `embed(element, { linux: false })`: a pod without Linux (WebPod's host-only pod): node, npm and the tools run in the browser, and no engine or image downloads; a program that needs Linux says so. An embed page of WebCode 0.2.0 boots Linux.
- `vm.destroy({ deleteStorage: true })`: the embed closes its pod and deletes what it keeps in the site's storage (before Start too: what an earlier visit kept), then the iframe goes. `vm.destroy()` now returns a promise; without `deleteStorage` it removes the iframe at once, as before. An embed page of WebCode 0.2.0 answers `deleteStorage` with an `EmbedError` of code `ENOSYS`.

## 0.1.0

The first version on npm, the SDK of WebCode 0.2.0 (its `/embed/sdk.js`). Needs WebCode 0.2.0 or later.

- `embed(element, options)`: the embed page in an iframe, and a VM to drive it: `vm.fs`, `vm.run`, `vm.onPreview`, `vm.diagnostics()`, `vm.editor.open`, `vm.destroy()`.
- `embedUrl(options)`: the embed page's URL, for a page that writes the iframe itself.
- `open(project)`: the project in WebCode in a tab of its own; a project of files through the handoff page.
