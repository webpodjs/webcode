# WebCode in the browser

## Installing it as an app

WebCode is an installable web app (`web/public/manifest.webmanifest`): its own window, without the browser's tabs and address bar, and the keyboard shortcuts the browser would otherwise take (below).

- Chrome, Edge: the install button in the address bar, or the command **WebCode: Install App** (Command Palette), which shows the browser's install dialog.
- Safari on macOS: File > Add to Dock. On iPhone and iPad: Share > Add to Home Screen.
- Firefox does not install web apps.

The app opens the same address as the page (`start_url` and `scope` are the page's folder). Launching it again goes to the window it has open (`launch_handler`), in keeping with one tab per pod. With `window-controls-overlay` (Chrome, Edge) the editor's title bar takes the window's.

## The keyboard

Browsers keep some shortcuts for themselves. In a browser tab:

| Shortcut | What the browser does | In WebCode instead |
|---|---|---|
| Ctrl/Cmd+N | new browser window | New File: Ctrl+Alt+N (macOS: Cmd+Alt+N; Windows: Ctrl+K N) |
| Ctrl/Cmd+Shift+N | new private window | New Window: Ctrl+Alt+Shift+N (Windows: Ctrl+K Shift+N) |
| Ctrl/Cmd+W | closes the tab (WebCode asks first, `window.confirmBeforeClose`) | close the editor with its tab's ×, or Ctrl+F4 on Windows |
| Ctrl/Cmd+T | new tab | Go to Symbol in Workspace from the Command Palette (`#` in Quick Open) |
| Ctrl+Tab | next browser tab | the editor list: Ctrl+K Ctrl+P (Show All Editors) |
| Ctrl/Cmd+1…9 | the tab of that number | not bound by default in a browser tab: bind them in Keyboard Shortcuts |

VS Code's web keybindings avoid these by default. They work as on the desktop:

- in the installed app's window: the workbench treats the keyboard as its own there;
- in full screen (F11, or View > Appearance > Full Screen): the page asks the browser for the keyboard (Keyboard Lock, Chrome and Edge), so that Ctrl/Cmd+W, T, N reach the editor. Esc held down leaves full screen.

The page also asks for the keyboard in the app's window; whether the browser grants it outside full screen depends on the browser.

## Previews of the pod's servers

A server in the pod (`npm run dev` in a terminal) is forwarded as its preview, a page on an origin of its own (WebPod's preview origins, `https://<id>.webpodsandbox.top/`, where the guest's pages cannot reach WebCode's storage). The Ports view lists each port with its preview's address and the process that listens; servers are found in terminal output, and the pod tells which ports listen (`docs/architecture.md`, Forwarded ports).

- **Preview in Editor** (a port's context menu, or the preview icon next to its address): the Simple Browser, in an editor tab; the preview runs in a frame of its webview, which works under the page's cross-origin isolation.
- **Open in Browser** (the globe icon): the preview in a new browser tab, with the browser's developer tools. The tab is WebCode's `preview.html`, with the preview in a frame of the whole window: a preview works only in frames of WebCode's site (its origin's service worker is registered by the pod's page, in a frame, and browsers partition it by the top-level site; opened in a tab of its own, Safari shows a page that says to open it from the app). Links to a preview's address go there too. The pod keeps running in WebCode's tab; the preview tab only looks at it: once that tab is closed, it says the preview is disconnected. The preview origins are trusted domains (`product/product.json`), so this opens without a prompt.

`http://localhost:<port>/` (a link in a terminal, the Simple Browser, an extension's `openExternal` or `asExternalUri`) is the pod's port: it opens at the port's preview, path and query kept, the port forwarded first if it is not yet (`remote.forwardOnOpen`).

Forwarded ports outlive a load: the next load of the pod serves their previews again, and forwards those whose server runs again (the others stay out of the Ports view until it does) (their servers went with the earlier load; until one runs again, its preview says that the server is starting and loads itself again, for an hour), and a Simple Browser restored with the window opens the preview at its address now, which is another one in each load.

## Files in and out

The pod's files are in the browser's storage (`docs/architecture.md`). Between them and the computer's:

- **Download as Zip** (a folder's context menu in the Explorer; from the Command Palette, the workspace folder): the folder as a zip archive the browser downloads, made in the page. Files keep their modes, so an executable stays executable when the archive is unzipped on Linux or macOS; symbolic links are left out. The archive is made in memory: a large `node_modules` makes it slow and big, and is better reinstalled from the project's files.
- **Import Zip...** (a folder's context menu; from the Command Palette, into the workspace folder): the files of a zip archive the browser's file picker chooses, written into the folder. Their modes are kept when the archive was made on Linux or macOS. Paths that would leave the folder (`..`, absolute) are skipped.
- **Import Local Folder...**: a copy of a folder of the computer (the browser's folder picker, in every browser) in the pod's folder, file by file from the page; empty folders and modes are not copied.
- VS Code's own, which work on the pod's files as well: **Upload...** in a folder's context menu, files and folders dropped from the computer on the Explorer, **Download...** of a file (and of a folder, in Chrome and Edge, into a folder of the computer).

Import Zip unpacks the archive with the pod's node, a host process: one write of the archive and one process (1,000 small files in 50 folders into `/workspace`: about 2 s, headless Chromium on Linux). The others write file by file from the page, each file a request to the pod: about 2–6 ms a file into `/workspace`, 12–15 ms outside it (`/root`, `/tmp`), where the files go through the pod's Linux guest. So does Import Zip in a pod without host processes. A `node_modules` folder of 30,000 files is better left out, and installed in the pod's terminal.

### When the files are not kept

WebPod says, once the pod is up, what of it this tab keeps only in memory (`pod.backend.storage`, `web/src/podStorage.ts`): `/workspace` (`workspace`: `locked`, another tab or window of the pod holds its storage; `no-opfs`, the browser gives the page no file storage, as in a private window; `stalled`, the site's storage did not answer), or the rest of the pod's files, its tools and WebCode's settings in it (`data`). `shared` is kept: another tab of the pod holds it and serves it. Then a status bar entry stays (`/workspace not saved`, `Pod not saved`), and a notification says why and what to do, with Download /workspace as Zip and, where it helps (`locked`, `stalled`), Reload (`contrib/webcode/browser/webcodePodStorage.ts`).

When the pod had storage and this boot found none (WebPod's `lost`, which the page keeps by execution origin, in its own storage), the browser deleted it: the user cleared the site's data, or Safari's tracking prevention deleted the storage of the execution origin, a site the user does not visit directly, after some days without a visit (Safari runs its pods on WebCode's own site, which it does not delete so). The pod starts empty; a notification says so, when the pod was last opened and which site it runs on. No status bar entry: what this boot writes is kept.

When WebPod cannot confirm the pod's storage, it does not boot the pod (`Pod.boot` rejects with `EIO`, WebPod 0.4.3) rather than start it afresh: the page shows, in the workbench's place, that WebCode did not open the pod and deleted nothing (it neither makes a new pod nor clears this one), what to try (close WebCode's other tabs, restart the browser; do not clear the site's data), with Try again (`web/src/storageError.ts`). When it is the pod's metadata log that cannot be read while files are in it (`EUCLEAN`), no later try opens the pod: the page offers Open a new pod (another pod id; this pod stays as it is, for a recovery tool to come), and warns not to clear the browser's data for the site or for WebPod's execution origin, where the files of every pod are. The smoke test checks both, with the values that WebPod can report set by its init script (`globalThis.webcodeTest`, which a link cannot set).

### The pods this browser keeps

A tab opens one pod (`?pod=<id>`, `default` without it), whose files the browser keeps in the storage of the execution origin it runs in (below). **Manage Pods...** (the Command Palette, or the remote indicator's menu: `pod <id>` in the status bar) lists the pods kept there (WebPod's `Pod.listStorage`), with about how much each holds and whether a tab has it, and opens one in a new tab, makes a new one (a name, in a new tab), or deletes one's local data (`Pod.deleteStorage`; not while a tab has it). **Delete This Pod's Local Data...** deletes this tab's (`pod.dispose({ deleteStorage: true })`), then loads the page again with the pod empty. Both ask first: nothing brings the files back (`contrib/webcode/browser/webcodePods.ts`, the page's side in `web/src/pods.ts`; `test/e2e/pods.mjs`). With WebPod 0.6 Manage Pods also lists **Shared Tool Packages**: the tool packages (git, ripgrep, Python, ...) the pods share, each kept once for every pod (`Pod.listSharedStorage`), with their sizes and whether a pod uses one now; it deletes one, or every one no pod uses (`Pod.deleteSharedStorage`), which a pod then downloads again the next time it runs a command of it. An embed has neither: its pods are the embedding site's ([embedding.md](embedding.md)).

### Where the pods are kept in Safari

WebKit's tracking prevention (ITP: Safari on macOS, and every browser on iOS and iPadOS) clears all the data of a site
that the user never visits and that is only ever a frame of other sites. WebPod's execution origin, `webpodexec.top`, is
such a site: in WebKit the pods went with its data (on iOS within days, or when the browser ends). So in Safari and on
iPhone and iPad the page runs its pods in the execution origin on WebCode's own site, `exec.webpod.top`, whose data is
webpod.top's (`web/src/execOrigin.ts`; deploy/README.md, "The execution origin in Safari and on iPhone and iPad"). Chrome,
Edge and Firefox keep `webpodexec.top`. The cost: the pods' code (npm packages, extensions) is then on webpod.top's
site, where it could set cookies for it (WebCode uses none); the start page says so. A pod's files are in the storage of
the execution origin it runs in: the pods made in Chrome are not those of Safari, and pods made in Safari before
WebCode chose `exec.webpod.top` stay in `webpodexec.top`. The webview and extension host frames and the previews are
frames of other sites too: ITP can clear what is stored there (a preview's `localStorage`).

## The start page and Get Started

A load without a project in its address (`?folder=`, `?workspace=`, `?repo=`, `?template=`), without editors to restore and not a reload opens WebCode's start page (`src/vs/workbench/contrib/webcode/browser/webcodeWelcome.ts`) in place of VS Code's Welcome (`workbench.startupEditor` is `none` by default; Help > Welcome still opens VS Code's). It is laid out as VS Code's Welcome:

- **Start**: **Open Repository...** asks for an address as `?repo=` takes it ([open-from-url.md](open-from-url.md)); the page's own parser checks it as it is typed (the command `webcode.parseRepository`), and the page loads again with it, in the same pod. **New Folder...** (in `/workspace`) and **Open Folder...**.
- **Recent**: the recent projects, with their pods.
- **Import**: Import Zip, Import Local Folder.
- **New from Template**: Vite's templates (`?template=vite-<name>[-ts]`), each card with its framework's logo as the template has it (`media/templates/README.md`: create-vite's own files, their licenses).
- The footer: **Show this page on startup** (`webcode.welcome.showOnStartup`), WebCode's and VS Code's versions, Get Started, the release notes, Report an issue.

**Get Started with WebCode** (`webcode.getStarted`, the Help menu, the Command Palette) is the rest, in steps laid out as VS Code's walkthroughs (the steps on the left, the chosen one on the right; on a narrow screen every step, one after the other): what WebCode is, where the code runs, Restricted Mode, where the data is and how to clear it (when the page started the pod in WebCode's own site's execution origin, `globalThis.webcodeExecSameSite`, what that means for storage and cookies), the known limitations, and the color theme and settings. It opens by itself once per browser profile, at the first start (the application storage's `webcode.getStarted.shown`), in place of the start page; a first start with a project in its address (a link to a repository) offers it in a notification instead. An embed has neither.

Both are plain DOM in an editor, opened once the window is restored: the first screen does not wait for them.

## The color theme

The default color theme is **Dark Modern**, as on the desktop (VS Code for the Web's own default is light): `workbench.colorTheme` in the page's configuration defaults (`web/src/main.ts`), with the first colors, before the theme loads, a dark theme's (`initialColorTheme`). It is a default: a theme the user chose stays. An embed's `theme` takes another ([embedding.md](embedding.md)).

## Checks

`test/e2e/app.mjs` checks, in Chromium, the web manifest, that the browser finds the page installable, the icons, the install command, that Get Started opens on the first load only, and the start page's Open Repository. `test/e2e/preview.mjs` starts a web server in the pod, forwards it from the Command Palette and checks the Ports view, Preview in Editor and Open in Browser (it needs the network: the previews are on WebPod's origins). `test/e2e/files.mjs` checks the Explorer's context menu of a folder, Download as Zip (the archive's entries) and Import Zip of the archive into another folder (its files, an executable's mode, unpacked by the pod's node), and Import Local Folder of a folder given to the browser's picker. What needs a person at the keyboard: that the shortcuts above reach the editor in full screen and in the app's window, Safari's Add to Dock and files dropped from the computer on the Explorer.
