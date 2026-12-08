# Debugging

WebCode debugs JavaScript with VS Code's JavaScript debugger (`ms-vscode.js-debug`, built in), which runs in the Node
extension host, a WebPod host process. What works:

| | |
|---|---|
| Node programs: `node` / `pwa-node` launch configurations (F5, Run Without Debugging) | yes: the program runs in the guest |
| Attaching to a Node program started with `--inspect=<port>` or `--inspect-brk=<port>` (`request: "attach"`, `port`) | yes |
| Programs that a debugged program starts (child processes) | not debugged |
| JavaScript Debug Terminal (`node-terminal` configurations, the terminal profile), auto attach | no |
| Browsers (`chrome`, `msedge` and their `pwa-` types) | no: use the browser's developer tools |

## Node programs

A host process has no inspector: a Node program started with `--inspect` (or that opens the inspector from its code)
runs in the pod's guest instead, Alpine Linux emulated in the page. It starts more slowly than in the host (seconds,
more for a large program), and runs more slowly; the debugger itself (breakpoints, stepping, variables, the Debug
Console) answers in a fraction of a second.

js-debug starts a program with its bootloader by default (`NODE_OPTIONS`): the bootloader opens the inspector from
inside the program and tells js-debug through a Unix socket. In WebCode the program then runs in the guest, which does
not reach js-debug's socket (a host process's) and does not see the bootloader (in the server's read-only tree), so the
session would never attach. The built-in extension `webcode-js-debug` (`extensions/webcode-js-debug`, a web
extension) changes a Node launch configuration before js-debug starts it, when the configuration has no
`attachSimplePort` and starts the program with node:

- `--inspect-wait=<port>` goes first in `runtimeArgs` (other `--inspect` options there go; an `--inspect-brk` there
  sets `stopOnEntry`, as js-debug takes it), and `attachSimplePort` is set to that port: the program waits for the
  debugger, and js-debug attaches to its inspector over TCP, which host processes reach in the guest. It stops on
  entry only with `stopOnEntry`.
- The port is the first one from 9229 up that no other running session got.

A configuration that sets `attachSimplePort` is left as it is. One that starts the program through another program
(`runtimeExecutable` npm, yarn, tsx, nodemon...) is left too, with a warning: that program would get the option, not
the one to debug. Have it start node with `--inspect-wait=<port>` (an npm script, for example), and set
`attachSimplePort` to that port:

```json
{
  "type": "node",
  "request": "launch",
  "name": "npm run debug",
  "runtimeExecutable": "npm",
  "runtimeArgs": ["run", "debug"],
  "attachSimplePort": 9229
}
```

with `"debug": "node --inspect-wait=9229 server.js"` in `package.json`.

Without the bootloader js-debug does not follow child processes: only the program it started is debugged.

WebPod closes a connection between a host process and the guest after about 10 s without data, and so the
inspector's, while the program is paused or quiet: the program would run on without the debugger. Until WebPod keeps
them, `webcode-js-debug` has js-debug evaluate `0` in each Node session every 4 s.

The Node extension host, where js-debug runs, starts on demand; patch `debuggers-before-extension-host` makes F5 and
Start Debugging available before it runs (starting a session starts it).

## Not available

- The JavaScript Debug Terminal and auto attach (`debug.javascript.autoAttachFilter`, off by default) need the
  bootloader's Unix socket: a `node-terminal` launch configuration stops with a message. The terminal profile still
  shows; leave auto attach off, since with it every node in a terminal would open the inspector and run in the guest.
- Browser debugging (`chrome`, `msedge`, `editor-browser` and their `pwa-` types) needs the browser's debugging
  protocol, which a page cannot reach: such a configuration stops with a message. Open the page in a tab of its own
  (in the Ports view, Open in Browser) and use the browser's developer tools.
- Debugging the extension host or the server themselves (host processes).

## What WebPod would need

- Connections between host processes and the guest kept while they are idle (they close after about 10 s without
  data): `webcode-js-debug`'s evaluations every 4 s could go.
- Unix sockets of host processes reachable from the guest at the same path (as TCP ports are): js-debug's default
  launch, child processes, the JavaScript Debug Terminal and auto attach would work, the programs still in the guest.
- The host processes' read-only trees (the server's, `/opt/webcode-server`) readable in the guest, where js-debug's
  bootloader is.
- An inspector in host mode, for programs to be debugged in the host; it needs the engine's support.
