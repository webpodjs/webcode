# Debugging

WebCode debugs JavaScript with VS Code's JavaScript debugger (`ms-vscode.js-debug`, built in), which runs in the Node
extension host, a WebPod host process. What works:

| | |
|---|---|
| Node programs: `node` / `pwa-node` launch configurations (F5, Run Without Debugging) | yes: the program runs in the guest |
| Attaching to a Node program started with `--inspect=<port>` or `--inspect-brk=<port>` (`request: "attach"`, `port`) | yes |
| Programs that a debugged program starts (child processes) | yes, in the guest too |
| JavaScript Debug Terminal (`node-terminal` configurations, the terminal profile), auto attach | yes |
| Browsers (`chrome`, `msedge` and their `pwa-` types) | no: use the browser's developer tools |

## Node programs

A host process has no inspector: a Node program that js-debug debugs runs in the pod's guest instead, Alpine Linux
emulated in the page. It starts more slowly than in the host (seconds, more for a large program), and runs more
slowly; the debugger itself (breakpoints, stepping, variables, the Debug Console) answers in a fraction of a second.

js-debug starts a program as on the desktop, with its bootloader (`NODE_OPTIONS`): the bootloader opens the
inspector from inside the program, starts js-debug's watchdog, and tells js-debug through a Unix socket. In WebCode:

- The program starts as a host process, which opens no inspector: WebPod runs it again in the guest from its start.
- The guest finds the bootloader and the watchdog where js-debug has them, in the server's read-only tree
  (`/opt/webcode-server`), which WebPod serves to the guest as well.
- The watchdog connects to js-debug's Unix socket (in `/tmp`, which the guest shares with host processes): WebPod
  binds a host process's Unix socket in the guest too.

So a launch configuration needs nothing of its own, and the Node programs a debugged program starts are debugged too
(`autoAttachChildProcesses`, on by default). Each of them starts node in the guest, and so does each watchdog: the
first stop takes about half a minute on a fast machine. A program started through another Node program
(`runtimeExecutable` npm, yarn, tsx, nodemon...) is debugged as well, but that program then runs in the guest too,
emulated: through `npm run`, the first stop took two minutes. Start node itself where you can (`program`, or
`runtimeExecutable` node with `runtimeArgs`).

The Node extension host, where js-debug runs, starts on demand; patch `debuggers-before-extension-host` makes F5 and
Start Debugging available before it runs (starting a session starts it).

## The JavaScript Debug Terminal and auto attach

A JavaScript Debug Terminal (the terminal profile, `node-terminal` launch configurations) runs its shell in the guest
with js-debug's bootloader in its environment: `node` started there is debugged. Auto attach
(`debug.javascript.autoAttachFilter`, off by default) does the same for every terminal; with it on, every node
started in a terminal opens the inspector and runs in the guest.

## Not available

- Browser debugging (`chrome`, `msedge`, `editor-browser` and their `pwa-` types) needs the browser's debugging
  protocol, which a page cannot reach: such a configuration stops with a message (the built-in extension
  `webcode-js-debug`, `extensions/webcode-js-debug`). Open the page in a tab of its own (in the Ports view, Open in
  Browser) and use the browser's developer tools.
- Debugging the extension host or the server themselves (host processes).

## What WebPod would need

- An inspector in host mode, for programs to be debugged in the host; it needs the engine's support.
- Until then, js-debug's watchdog in the host: the bootloader starts it with the guest's node binary
  (`process.execPath`), so it starts in the guest, the slower half of the first stop.
