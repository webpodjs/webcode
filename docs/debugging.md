# Debugging

WebCode debugs JavaScript with VS Code's JavaScript debugger (`ms-vscode.js-debug`, built in), which runs in the Node
extension host, a WebPod host process. What works:

| | |
|---|---|
| Node programs: `node` / `pwa-node` launch configurations (F5, Run Without Debugging) | yes: the program runs as a host process |
| Attaching to a Node program started with `--inspect=<port>` or `--inspect-brk=<port>` (`request: "attach"`, `port`) | yes |
| Programs that a debugged program starts (child processes) | yes |
| JavaScript Debug Terminal (`node-terminal` configurations, the terminal profile), auto attach | yes |
| Browsers (`chrome`, `msedge` and their `pwa-` types) | no: use the browser's developer tools |

## Node programs

WebPod's host processes have an inspector of their own (WebPod 0.6.0): a Node program that js-debug debugs stays a
host process, at the speed of the browser's JavaScript engine, rather than running in the pod's guest, emulated.
js-debug starts it as on the desktop, with its bootloader (`NODE_OPTIONS`): the bootloader opens the program's
inspector, starts js-debug's watchdog (a host process too), which connects to the inspector's port and to js-debug's
Unix socket, and js-debug attaches. A launch configuration needs nothing of its own, and the Node programs a debugged
program starts are debugged too (`autoAttachChildProcesses`, on by default), on the host as well. Locally in
Chromium, F5 stopped on the first breakpoint of a small program in 1.5 to 2.7 s (half a minute when WebPod 0.5 ran it
in the guest). A program started through another Node program (`runtimeExecutable` npm, yarn, tsx, nodemon...) is
debugged the same way, all of them host processes.

What WebPod's host inspector does and does not do is in WebPod's documentation ("Debugging", in its host processes
page). In short:

- Breakpoints (conditional ones and logpoints too), stepping, the call stack with each frame's variables, the Debug
  Console, pause on exceptions, `debugger;` statements, the program's console output, and source maps work as on the
  desktop.
- The program runs more slowly under the debugger than without it (its code is instrumented while the inspector is
  open): a Vite dev server was ready in about 0.6 s instead of 0.2 s.
- Not available: hot reload of an edited function (live edit), Restart Frame, the CPU and heap profilers, async call
  stacks, and debugging `worker_threads` threads.
- `WEBPOD_INSPECT=guest` in a launch configuration's `env` runs the program in the guest instead, on its native Node
  inspector (slower to start, but with what a native inspector has).

The Node extension host, where js-debug runs, starts on demand; patch `debuggers-before-extension-host` makes F5 and
Start Debugging available before it runs (starting a session starts it).

## The JavaScript Debug Terminal and auto attach

A JavaScript Debug Terminal (the terminal profile, `node-terminal` launch configurations) runs its shell with
js-debug's bootloader in its environment: `node` started there is debugged. In a pod with Linux the shell is the
guest's, and `node` comes to the host through the image's node shim (WebPod 0.6.0's images); in a pod without Linux
the shell is WebPod's host shell, and `node` is a host process at once. Locally in Chromium, `node` of a small program
in a Debug Terminal of a pod with Linux stopped on its `debugger` statement in about 3 s (28 to 31 s when the guest's
node ran it, with WebPod 0.5's images). Auto attach
(`debug.javascript.autoAttachFilter`, off by default) does the same for every terminal.

## Not available

- Browser debugging (`chrome`, `msedge`, `editor-browser` and their `pwa-` types) needs the browser's debugging
  protocol, which a page cannot reach: such a configuration stops with a message (the built-in extension
  `webcode-js-debug`, `extensions/webcode-js-debug`). Open the page in a tab of its own (in the Ports view, Open in
  Browser) and use the browser's developer tools.
- Debugging the extension host or the server themselves.
