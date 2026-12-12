# WebCode on a host-only pod (design draft)

Status: **accepted**; built for WebCode 0.3.0 on WebPod 0.6.0 ("Phases", below): phases 1 and 2, the embed's parameter and the SDK's option of 3, and `test/e2e/hostonly.mjs` of 4 (Chromium). Not tested yet: extensions' own terminals (node-pty, which WebPod's host terminals run), WebKit, the cold-start numbers. An optional mode in which WebCode's pod boots no Linux guest: everything runs as WebPod's host processes, as on WebContainers. It depends on WebPod's host-only pods (WebPod's `docs/design/host-only.md`, built) and on its host terminals and host shell (WebPod's `docs/design/host-terminal.md`). WebCode does not patch WebPod for it: what is missing there is WebPod's work.

## Goals

- A first visit that downloads no engine and no image, and a pod that is up in well under a second on a warm cache: for embeds (documentation, courses, playgrounds), phones and iPads, and anyone whose projects are JavaScript.
- The same workbench: explorer, editors, search, git, terminals, tasks, previews, Node extensions.
- The same pod's files either way: a project opened host-only can be opened with Linux later, and the other way round.

Not goals: hiding that some programs need Linux (native binaries, `apk`, language servers shipped as native executables). Such a program says so, and the user can reopen the pod with Linux.

## What a first visit loads

From [../architecture.md](../architecture.md) ("What the page loads first"):

| | Linux (today) | Host-only |
|---|---|---|
| engine, image and its boot snapshot | 25 MB + 28 MB | none |
| host processes' files (host-exec, npm's tree) | 20 MB | the same |
| the server's tree | 27 MB | the same |
| the workbench | 6 MB | the same |
| total | about 110 MB | about 55 MB |

The guest's memory (its RAM, the engine's Worker) is not taken either; on iOS, where the page, the execution origin and every Worker share one process, that is what makes larger projects fit.

## The switch

| Where | How |
|---|---|
| Setting | `webcode.pod.linux` (boolean, default `true`): "Boot Linux in the pod". Off: host-only. Copied to the page's `localStorage` by the workbench, as `webcode.pod.keepSystemChanges` is (`contrib/webcode/browser/webcodePodSettings.ts`), read before the pod boots; a change applies at the next load (the workbench offers to reload). |
| URL | `?linux=0` / `?linux=1` for one load (over the setting). |
| Embed | the embed page's `linux` parameter and the SDK's `embed(el, { linux: false })`; an embed boots Linux unless it asks for host-only (below). |
| When something needs Linux | a host-only pod cannot tell a program of Linux from a typo: the host shell says "not found" (127) of both. So a terminal's command or a task that ends with 127 (the host shell's command marks), or a terminal's program that WebPod refuses with `UNSUPPORTED`, shows a notification once per page: "<command> is not found in this pod, which runs without Linux. Programs of Linux (apk, native executables) need it. Reopen the pod with Linux?", whose action reloads the page with `?linux=1` (same pod, same folder). In an embed it says why only: the site chose the mode, and a reload would end its SDK's session. With WebPod 0.6 its `needsguest` events tell more: a program that is there but needs Linux (a native executable, an extension's language server too) whoever started it, and one that is not on the host when a terminal's shell asked for it. |

The pod's id does not change with the mode: the workspace (`webpod-ws/<podId>`) and the home (`/root`: settings, extensions, tools, git's settings) are the same stores. What a host-only pod never has is the guest's root file system; nothing WebCode keeps is there (architecture.md, "Reopening a pod").

## What changes, part by part

| Part | Linux (today) | Host-only |
|---|---|---|
| Boot options (`web/src/main.ts`, `server.ts` `contributeBootOptions`) | `image: "node-fast"`, `waitFor: "host"`, `bootSnapshotResume` | `guest: false` through the vite plugin's `bootPod` (no `image`, no snapshot options; the home and tmp shares as now); `waitFor` is moot |
| When the server's tree downloads (`downloadServerWhen`) | on a slow network once `pod.ready.guest` | `pod.ready.guest` rejects at once with `UNSUPPORTED`: the tree downloads right after the pod's own assets (`pod.ready.host`) |
| The server and the Node extension host | host processes | the same; nothing else changes (`--force-disable-user-env` already) |
| Files | `/workspace` through the FS Worker, `/root` through the guest agent ("Not yet in the page") | both through the FS Worker (host-only pods serve the home share to `pod.fs`): faster, and there before any guest |
| Terminals (`webPodTerminalBackend.ts`) | `pod.spawn("/bin/sh", ["-l"], { pty })` in the guest | the same call, a host terminal and WebPod's host shell; `TERM`, `ENV` and `COREPACK_ENABLE_DOWNLOAD_PROMPT` as now; `WEBPOD_SHELL_INTEGRATION=1` for command decorations (the terminals' shell integration, which the guest's shells do not have yet) |
| The shell's startup file (`server.ts` `writeShellEnv`) | `apk`'s notice that its packages go | not written: there is no `apk` |
| Tasks | shell tasks in a terminal of the guest | in a host terminal: npm scripts and `sh` commands the host shell runs; a task whose command needs Linux fails as a terminal's command does (the notification above) |
| Search | ripgrep's tool package, `node /root/.webpod/bin/rg` | the same, once WebPod runs wpm's tools in host-only pods (`BootOptions.tools` is refused there today) |
| git (`compat/tools.json`, the git extension) | git's tool package on the host; the commands it leaves to the guest's git (`submodule`, `rebase -i`, signing: WebPod's `docs/tools.md`) run there if `apk add git` | the same tool; those commands exit 127 with their reason (the notification above) |
| Python, ruff, ty | their tool packages | the same |
| Forwarded ports | the pod's listen events | the same: host processes' servers are all there is |
| Extensions (`podExtensions.ts`) | the pod is Alpine Linux on x64: the gallery's `alpine-x64` builds | the same target (host processes report the guest's platform); an extension's native executable (clangd, rust-analyzer, gopls) cannot start: its language server fails as it would without the program, and the notification says why |
| `webcode.pod.keepSystemChanges` | resume the boot snapshot each load or not | no meaning (no system): the setting is hidden in host-only mode |
| Debugging Node (`docs/debugging.md`) | the debugged node is a host process with WebPod 0.6.0's inspector (WebPod 0.5: node `--inspect` in the guest) | the same; a JavaScript Debug Terminal's shell is the host shell |

## Embeds

An embed is what host-only serves best: half the download, no engine, a project of JavaScript in most cases. Embeds keep Linux by default, so that an existing embed gets what it got; a site asks for host-only with `linux=0` (`embed({ linux: false })`), which its documentation recommends for JavaScript projects.

## WebPod dependencies

What WebCode needs from WebPod, none of which WebCode works around:

1. `pod.spawn(shell, { pty })` in a host-only pod: a host terminal and the host shell (`/bin/sh -l`, `$ENV`, `PS1`, history in `/root`).
2. wpm in host-only pods: `BootOptions.tools` and the tools' launchers in `$HOME/.webpod/bin` (ripgrep, git, Python).
3. node-pty's binding on a host terminal (extensions that open their own terminals).
4. The default commands of a terminal (`ls`, `grep`, `sed`, `find`, ...), WebPod's default tools.
5. Shell integration sequences from the host shell (optional: the terminals work without).

## Phases

1. The switch (setting, URL, the notification's action), boot options, the server's download, the files of `/root` through `pod.fs`: a host-only WebCode without terminals (they say they need Linux). Search and git need WebPod's (2.).
2. Terminals and tasks on host terminals once WebPod has them (1., 4.); shell integration (5.).
3. Extensions' terminals (3.); the embed's `linux` parameter and the SDK's option.
4. Tests: the e2e suites (`test/e2e`) in both modes: explorer, search, git, a terminal's `npm install && npm run dev` and its preview, a task, the notification for a native program; cold-start numbers (`coldstart.mjs`) for host-only.

## Open questions

- The setting's name and default for the app itself: Linux stays the default here; host-only first, with Linux on demand, is the other way to go once terminals and tools are there.
- Booting Linux into a running host-only pod without a reload (WebPod's `pod.attachGuest()`, an open question of its host-only design) would make the notification's action seamless: the terminals and the server keep running.
