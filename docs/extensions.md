# Extensions

## Gallery

WebCode uses [Open VSX](https://open-vsx.org) (the Visual Studio Marketplace's terms do not allow other products to
use it). product.json points `extensionsGallery` at `/_gallery/vscode/...` on the app's own origin, a proxy of
Open VSX (`deploy/app/src/gallery.js`, also served by the dev server): the workbench is cross-origin isolated, and
Open VSX's files have no `Cross-Origin-Resource-Policy`, so its icons and README images would otherwise be blocked
(see `deploy/README.md`). Signature verification is off: it needs a native module.

The proxy keeps answers in a cache: the Worker's (`caches.default`, the zone's cache: on a custom domain; on
workers.dev it keeps nothing), a memory one in the dev server (`WEBCODE_GALLERY_CACHE=off`: none). A version's files
(the VSIX, its manifest, icon, README) for 30 days, and browsers keep them for good (`immutable`); the queries
(`extensionquery`, by their body), the latest versions and the search for 5 minutes. Only whole 200 answers: a range
or a conditional request goes to Open VSX. An answer from the cache has `X-WebCode-Cache: hit`. Open VSX at times drops
a connection: a JSON answer (a query, a latest version) cut that way is asked for once more, then answered 502; a file
(a VSIX) is streamed, and the cut reaches the workbench (that install fails; another one starts over).

Measured with the dev server (Linux VM, Chromium), installing ms-python.python and its two dependencies a second
time: the three queries 4–6 ms instead of 129–259 ms, the three VSIXs (17.6 MB) 99–128 ms instead of 328–458 ms, about
0.9 s less of gallery time; the whole install took 8.0 s against 8.1 s, as unpacking in the pod and the server's
part dominate there, with Open VSX close to the VM. The gain is larger the farther a user is from Open VSX; in the Worker
every user after the first one of a data center gets the cache's answers.

## Frames

Webviews and the web worker extension host run in frames on another site than the app's (`deploy/README.md`):
`web/src/extensions.ts` sets their URL (`webEndpointUrlTemplate`, `webviewEndpoint`) from `VITE_WEBCODE_FRAMES`,
by default `http://{{uuid}}.localhost:<port>/vscode` under the dev server, `.../vscode/<commit>` for a build under
`vite preview` (the page may be on `localhost` or `127.0.0.1`: patch `web-extension-host-loopback` lets the extension
host's frame load the workbench's scripts from either).

Images of other sites in webviews go through `/_img` on the frames' origin (patch `webview-image-proxy`). Under the
dev server (`http:`) the extension README's own Content Security Policy (`img-src https: data:`) still blocks them;
deployed, the frames' origin is `https:`.

## Where extensions are installed

Every extension from the gallery is installed in the pod, in `~/.webcode/extensions`, whichever extension host runs
it (patch `web-extensions-in-remote`: web extensions too). The page manages that folder itself, in the server's
format (`extensions.json`, one folder an extension), so that the server and its extension host see the same
extensions, and the server need not be running:

- `PodExtensionManagementService` (`src/vs/workbench/services/webcode/browser/`) is the remote extension management
  server: it downloads the VSIX from the gallery (through `/_gallery`), writes it into the pod and unpacks it there
  with a host node process (one write and one process, instead of a round trip to the pod a file), into a temporary
  folder renamed into place, and lists it in `extensions.json` (upstream's profile scanner). Without host processes,
  it unpacks the VSIX in the page (the platform's `DecompressionStream`) and writes it file by file through the file
  service. Executables keep their mode either way. Uninstalling removes the entry and the folder.
- `WebCodeRemoteExtensionsScannerService` lists the remote extensions for the window from the same folder, and the
  server's built-in extensions from `builtin-extensions.json` (made with the server's package, checked against the
  workbench's commit). The window waits for that list before it is restored, so it must not wait for the server.
  The server's built-in extensions live in its host processes' read-only tree, which the page cannot read: they run
  in the Node extension host only (the web build brings the web ones).
- Extensions that run in the web worker extension host read their files from the pod through a service worker of the
  extension host's frame (patch `web-extension-host-remote-resources`): the frame is on another origin than the
  window, and its requests would not reach the window's service worker.

The pod is Alpine Linux on x64: extensions are installed for the target platform `alpine-x64` (or `universal`). An extension with both builds of a
version on Open VSX (ms-python.python) keeps the `alpine-x64` one: patch `extension-update-target-platform` compares
an installed extension with the gallery's build for the pod's platform, not with whichever build a query answered.
Without a pod (`?pod=off`), extensions are installed in the browser, as upstream.

## Downloads from GitHub releases

Some extensions download their language server or tools from GitHub releases when they first need them (clangd's,
for one): from the pod, in the Node extension host, with the pod's network (the browser's `fetch()`). github.com's
download URLs redirect to signed URLs on `release-assets.githubusercontent.com` (formerly
`objects.githubusercontent.com`), and neither sends CORS headers, so the page routes those hosts through the app's
CORS proxy (`/_proxy`, `deploy/app/src/proxy/github-releases.js`), which forwards only:

- `GET` and `HEAD` of `github.com/<owner>/<repo>/releases/download/<tag>/<file>` and
  `github.com/<owner>/<repo>/releases/latest/download/<file>`, and of the asset URLs they redirect to
  (`/github-production-release-asset…` on those two hosts); redirects go back to the client, which follows them
  through the proxy, each one checked;
- without the client's `Authorization` and cookies: the assets of public repositories only;
- for the proxy's Origins (`PROXY_ORIGINS`: the execution origin), as git's requests (`docs/git.md`, "Remotes").

Release lists come from `api.github.com`, which sends CORS headers itself (anonymously, 60 requests an hour from an
address). A native program downloaded that way still runs in the guest (emulated), as the table below says.

## Where extensions run

| Extension has | Runs in |
|---|---|
| a `browser` entry point | the web worker extension host, unless the table below says `host` |
| a `main` entry point only | the Node extension host, a webpod host process |
| no code (themes, grammars, snippets, language packs) | the web worker extension host |

An extension that runs in the Node extension host takes its dependencies with it when they can run there (git takes
git-base, which both the web workbench and the server bring).

TypeScript and JavaScript run in the web worker extension host (the built-in TypeScript extension, with its browser
tsserver), except with an extension that contributes TypeScript server plugins (`contributes.typescriptServerPlugins`:
Svelte, Angular, styled-components and others; Vue (Official) 3 sets its own when it activates, and counts as one).
The TypeScript extension's tsserver loads the plugins of the extensions in its own extension host, and plugins are
Node code: while such an extension is enabled, the built-in TypeScript extension and the extensions that contribute
plugins run in the Node extension host (the server keeps its copy of the TypeScript extension for that). Installing
one while TypeScript runs in the web worker asks for a reload of the window; after uninstalling the last one,
TypeScript goes back to the web worker at the next reload. The cost: the first TypeScript or JavaScript file starts
the Node extension host (a webpod host process) and a Node tsserver in the pod, which take longer to answer at first
than the browser's and hold their memory (the tsserver's grows with the project, up to
`typescript.tsserver.maxTsServerMemory`) in the page.

Upstream VS Code runs an extension with both entry points in the remote (Node) extension host when there is one;
WebCode's patch `web-extension-host-first` turns that around (the browser is faster and needs no Node side).
Processes that extensions start follow webpod's host mode: Node programs and WebAssembly (WASI) programs run in the
host, other programs in the guest (emulated, slow). The Node extension host itself never runs in the guest.

Exceptions are set in product.json's `extensionKind` (`["workspace", "-web"]`: the Node extension host only),
generated from the table below. A UI extension (`extensionKind: ["ui"]`, for the local machine) with a Node entry
point only cannot be installed, as WebCode has no local Node extension host; those that work in the pod get
`["workspace"]` from the table's `extensionKind` (vscode-pdf). A user can override them with the
`remote.extensionKind` setting.

## Proposed APIs

Some extensions use VS Code's proposed APIs (`enabledApiProposals` in their package.json). A built VS Code enables
them only for the extensions its product.json lists (`extensionEnabledApiProposals`, as Microsoft's and VSCodium's
builds do); otherwise the extension logs "CANNOT USE these API proposals" and loses those features or fails to
activate. WebCode lists the proposals of the table's extensions (`apiProposals`, generated into product.json),
only those that exist in its VS Code release: `node scripts/compat.mjs` fails on a proposal the checkout
(`lib/vscode`) does not have, which happens when a release finalizes or drops one. Proposed APIs are not stable:
they change between releases, and an extension that uses them may break on a VS Code update until it is updated.

## Compatibility table

`compat/extensions.json` is the source (schema: `compat/schema.json`); `node scripts/compat.mjs` writes
product.json's `extensionKind`, `compat/configuration-defaults.json` and the table below, and
`node scripts/compat.mjs --check` fails when one of them is not up to date. `node scripts/compat-scan.mjs --top 100
--deep` scans Open VSX's most downloaded extensions (entry points, ES modules, native modules and executables for
Linux x64, WebAssembly) and suggests entries; `status` tells a suggestion (`scanned`) from an entry checked by hand
(`reviewed`) or run in WebCode (`tested`).

`node test/e2e/compat.mjs --url <page> --top 50` (or `--ids a.b,c.d`) runs extensions of the table in a WebCode build
(with its server; the page with `?e2e`), one at a time, each in a fresh browser context and pod: it installs the
extension from the gallery, reloads, opens a sample file of a language it activates on, and reads the Running
Extensions view (the extension host, the activation time) and the errors that name the extension. It writes a JSON
report; `--write` marks the entries that activated without errors as `tested`. The known issues of the others are
written by hand, from the report.

<!-- compat:begin (generated by scripts/compat.mjs from compat/extensions.json) -->
| Extension | Entry points | Runs in | Restricted Mode | Why | Known issues | Needs |
|---|---|---|---|---|---|---|
| `amazonwebservices.amazon-q-vscode` | browser, main | host | unsupported | Its browser build reads and watches its global storage as file: URIs (file:///vscode-userdata:/User/...), which the web worker extension host has not; its Node one works | Native Node modules have no host-mode build: resources/language-server/servers/crypt32-x64.node, resources/language-server/servers/registry.node |  |
| `amazonwebservices.aws-toolkit-vscode` | browser, main | web | unsupported | Browser entry point | Debug adapters and debuggees that are native run in the guest (emulated); Watching its global storage fails in the web worker extension host (upstream web limitation) |  |
| `Angular.ng-template` | main | host | limited: Angular language features are disabled in untrusted workspaces to prevent execution of untrusted local code. | Node only |  |  |
| `Anthropic.claude-code` | main | host | unsupported: Claude Code can run commands and use settings from this folder, so it stays off until you trust the folder. | Node only |  |  |
| `anyscalecompute.anyscale-workspaces` | main | host | unsupported | Node only | Activation failed: writes settings of the Jupyter extension (jupyter.widgetScriptSources), which it does not depend on |  |
| `anysphere.pyright` | main | host | unsupported | Node only |  |  |
| `aryansudhir.cognispec` | main | host | unsupported | Node only |  |  |
| `aryansudhir.contextcheck` | main | host | unsupported | Node only |  |  |
| `astral-sh.ty` | main | host | limited | Node only; ty.path is the pod's ty, WebPod's WASI build on the host (its bundled native ty would run in the guest) |  | wpm: ty |
| `astro-build.astro-vscode` | main | host | unsupported | Node only; the language server is JavaScript | The TypeScript plugin needs the Node TypeScript server |  |
| `bmewburn.vscode-intelephense-client` | main | host | limited: An alternate Node.js runtime or maximum memory value cannot be provided via workspace settings in an untrusted workspace. | Node only |  |  |
| `bradlc.vscode-tailwindcss` | main | host | unsupported | Node only; the language server is JavaScript |  |  |
| `charliermarsh.ruff` | main | host | limited | Node only; ruff.path is the pod's ruff, WebPod's WASI build on the host (its bundled native ruff would run in the guest) |  | wpm: ruff |
| `Codeium.windsurfPyright` | main | unsupported | unsupported | Node only | Refuses to activate outside Devin (its license) |  |
| `Continue.continue` | main | host | unsupported | Node only | Bundled native binaries run in the guest (emulated): bin/napi-v3/linux/x64/libonnxruntime.so.1.14.0, out/node_modules/@vscode/ripgrep/bin/rg; Native Node modules have no host-mode build: bin/napi-v3/linux/x64/onnxruntime_binding.node, out/build/Release/node_sqlite3.node, out/crypt32-x64-DGNGT7PC.node |  |
| `cweijan.vscode-office` | browser, main | host | unsupported | Its browser build fails to activate (Cannot load module 'pdf-lib'); its Node one works |  |  |
| `Dart-Code.dart-code` | main | host | unsupported | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `Dart-Code.flutter` | main | host | unsupported | Node only |  |  |
| `DavidAnson.vscode-markdownlint` | browser, main | web | limited: In untrusted workspaces, JavaScript is blocked for custom rules, markdown-it plugins, and configuration files. | Browser entry point |  |  |
| `dbaeumer.vscode-eslint` | main | host | unsupported: The extension requires workspace trust because it loads configuration files and code from the workspace and executes it. | Node only; ESLint runs in the Node extension host |  |  |
| `detachhead.basedpyright` | main | host | unsupported | Node only | With its default importStrategy (fromEnvironment) and without ms-python.python, activation fails ("Python extension is not installed"): WebCode's default is useBundled |  |
| `devsense.composer-php-vscode` | main | host | supported: The extension may require workspace trust to use 'php' 3rd party tool, or to navigate to PHP documentation website, or to navigate to the product website. | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `devsense.intelli-php-vscode` | main | host | supported: The extension may require workspace trust to use 'php' 3rd party tool, or to navigate to PHP documentation website, or to navigate to the product website. | Node only | Debug adapters and debuggees that are native run in the guest (emulated); Not published for alpine-x64 (the pod's platform) |  |
| `devsense.phptools-vscode` | main | host | limited: In untrusted workspaces, some features and settings might be limited. For example, the extension will not be able to verify PHP executables or to start a built-in PHP server. | Node only | Bundled native binaries run in the guest (emulated): out/server/devsense.php.ls; Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `devsense.profiler-php-vscode` | main | host | supported: All functionality is enabled as long as you can open a remote file. | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `eamodio.gitlens` | browser, main | host | limited | The web build only supports virtual (GitHub) repositories; the Node build works with the pod's repositories through git |  | wpm: git |
| `EditorConfig.EditorConfig` | main | host | supported | Node only |  |  |
| `EricSia.pythonsnippets3` | none | web | supported | Declarative (no code) | Its Django snippets (django-html, django-txt) need an extension of those languages |  |
| `esbenp.prettier-vscode` | browser, main | host | limited: Only the built-in version of Prettier will be used when running in untrusted mode. | Reads .prettierrc files and loads Prettier plugins in the Node extension host (its Node entry point is an ES module: webpod 0.3.4 on) |  |  |
| `GitHub.vscode-github-actions` | browser, main | web | unsupported | Browser entry point | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `GitHub.vscode-pull-request-github` | browser, main | web | supported | Browser entry point | Needs GitHub sign-in (the app's sign-in callback) |  |
| `GitLab.gitlab-workflow` | main | host | unsupported | Node only | Bundled native binaries run in the guest (emulated): assets/language-server/rg/linux-x64/rg, assets/language-server/vendor/seccomp/x64/apply-seccomp |  |
| `golang.Go` | main | host | unsupported | Node only | gopls and the go toolchain are native: they run in the guest (emulated), when installed; Its webviews cannot load their files from the pod yet (/vscode-resource requests); Activation failed (to investigate with the go toolchain installed) |  |
| `Google.gemini-cli-vscode-ide-companion` | main | host | unsupported | Node only |  |  |
| `Google.geminicodeassist` | main | host | limited: Some settings are restricted when using untrusted workspaces. | Node only | Loads VS Code's node-pty, which WebPod 0.4.1 on runs on a terminal of the guest's (before: activation fails) |  |
| `googlecloudtools.datacloud` | main | host | unsupported | Node only |  |  |
| `hashicorp.terraform` | browser, main | web | unsupported | Browser entry point | The web build has syntax features only; the Node build needs terraform-ls (native) |  |
| `highagency.pencildev` | main | host | unsupported | Node only | Bundled native binaries run in the guest (emulated): out/mcp-server-linux-x64, out/mcp-server-linux-arm64 |  |
| `jlcodes.antigravity-cockpit` | main | host | unsupported | Node only |  |  |
| `jmxgrog.vscode-nuget-package-manager` | main | host | unsupported | Node only |  |  |
| `kilocode.kilo-code` | main | host | unsupported | Node only | A large package (150 MB, 585 MB unpacked): installing takes about a minute |  |
| `llvm-vs-code-extensions.vscode-clangd` | main | host | unsupported: Clangd isn't safe to run on untrusted code as it embeds clang as a parser. Parsing source files as one navigates a code base, carries the risk of being exploited. | Node only; downloads or runs a clangd binary | A native clangd runs in the guest (emulated); Downloading clangd from GitHub releases goes through the app's CORS proxy (to retest) | clangd.path set to a WebAssembly clangd launcher |
| `magicstack.MagicPython` | none | web | supported | Declarative (no code) |  |  |
| `mechatroner.rainbow-csv` | browser, main | web | unsupported | Browser entry point |  |  |
| `MermaidChart.vscode-mermaid-chart` | main | host | unsupported | Node only |  |  |
| `meta.pyrefly` | main | host | unsupported: Pyrefly can be configured to execute binaries. A malicious actor could exploit this to run arbitrary code on your machine. | Node only | Its bundled server (bin/pyrefly) is a native binary: it runs in the guest (emulated) |  |
| `ms-azuretools.vscode-containers` | main | host | limited: Workspace must be trusted in order to perform relevant container actions. | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `ms-azuretools.vscode-docker` | none | web | supported | Declarative (no code) |  |  |
| `MS-CEINTL.vscode-language-pack-ja` | none | web | supported | Declarative (no code) |  |  |
| `MS-CEINTL.vscode-language-pack-zh-hans` | none | web | supported | Declarative (no code) |  |  |
| `ms-dotnettools.vscode-dotnet-runtime` | main | host | limited: Workspace and folder values that select existing .NET executables, bypass path validation, or configure a proxy are ignored until the workspace is trusted. | Node only |  |  |
| `ms-python.black-formatter` | main | host | unsupported | Node only |  |  |
| `ms-python.debugpy` | main | host | unsupported | Node only | On python3.15 (CPython's WASI build) the adapter answers initialize, but the launcher it starts ends at once (it imports ctypes, which that build has not got), so a session never starts; and a session's end waits (host mode's sockets: a thread's recv is not woken by another thread's shutdown). @webpodjs/tool-cpython 3.15.2-wp.6 fixes the first, WebPod 0.6.0's host mode the second. Pyodide's python has no threads; Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `ms-python.python` | browser, main | host | unsupported: The Python extension is not available in untrusted workspaces. Use Pylance to get partial IntelliSense support for Python files. | The web build only offers basic language features | The pod's Pythons are WebPod's on the host (compat/tools.json). WebCode's default interpreter is python3.15, CPython's WASI build, whose pip is pip3.15 (python3.15 -m pip): what pip (Pyodide's) installs is python's, not its. Pyodide's python is an interpreter it takes too (its sys.executable is the command's launcher); Test discovery fails: it reads the results from a FIFO (mkfifo, net.Socket({ fd })), which host processes cannot open (ERR_INVALID_FD_TYPE); No Pylance on Open VSX: use basedpyright for language features; The environment locator (python-env-tools) is a native binary that runs in the guest | wpm: python3.15; detachhead.basedpyright for language features; astral-sh.ty or a WebAssembly build of ty for type checking; charliermarsh.ruff with a WebAssembly ruff |
| `ms-python.vscode-python-envs` | main | host | unsupported: This extension doesn't support untrusted workspaces. | Node only |  |  |
| `ms-toolsai.jupyter` | browser, main | web | limited: Execution of cells in Interactive Window and Notebooks is not supported in untrusted workspaces. | Browser entry point | The web build connects to remote Jupyter servers only; local kernels need Python and ZeroMQ (native) in the guest |  |
| `ms-toolsai.jupyter-keymap` | none | web | supported | Declarative (no code) |  |  |
| `ms-toolsai.jupyter-renderers` | browser, main | web | unsupported | Browser entry point |  |  |
| `ms-toolsai.vscode-jupyter-cell-tags` | browser, main | web | unsupported | Browser entry point |  |  |
| `ms-toolsai.vscode-jupyter-slideshow` | browser, main | web | unsupported | Browser entry point |  |  |
| `ms-vscode.cmake-tools` | main | host | unsupported | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `ms-vscode.js-debug` | main | host | limited: Trust is required to debug code in this workspace. | Node only | The program being debugged runs in the guest (emulated): host mode has no inspector. It starts more slowly than on the desktop, its child processes too (debugged as there); No browser debugging (docs/debugging.md) |  |
| `ms-vscode.js-debug-companion` | main | unsupported | supported | Launches and debugs browsers on the local machine for the JavaScript debugger: a UI extension WebCode has no place for |  |  |
| `ms-vscode.live-server` | main | host | unsupported: Live Preview runs a server to host workspace files. | Node only |  |  |
| `ms-vscode.powershell` | main | host | unsupported | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `ms-vscode.vscode-js-profile-table` | browser, main | unsupported | supported | Browser entry point | Not on Open VSX |  |
| `openai.chatgpt` | main | host | unsupported | Node only | A very large package (356 MB, 13,519 files, 1 GB unpacked): installing takes minutes |  |
| `openai.codex-audio` | main | unsupported | supported | Records and plays audio on the local machine: a UI extension (extensionKind ui) with a Node entry point only, which WebCode has no place for | Native Node modules have no host-mode build: vendor/pvrecorder/lib/linux/x86_64/pv_recorder.node |  |
| `PKief.material-icon-theme` | browser, main | web | supported | Browser entry point |  |  |
| `posit.publisher` | main | host | limited: This extension is not functional in Restricted Mode, but will recognize the change from restricted to trusted. | Node only |  |  |
| `posit.shiny` | main | host | unsupported | Node only |  |  |
| `Prisma.prisma` | main | host | unsupported | Node only; the language server and its engines are JavaScript and WebAssembly |  |  |
| `Prisma.prisma-insider` | main | host | unsupported | Node only |  |  |
| `quarto.quarto` | browser, main | web | unsupported | Browser entry point |  |  |
| `rangav.vscode-thunder-client` | main | host | unsupported | Node only |  |  |
| `redhat.java` | main | host | limited | Node only | The Java language server needs a JDK in the guest (emulated); Needs a JDK 25 or later in the pod |  |
| `redhat.vscode-xml` | main | host | limited | Node only | Its native language server does not start and there is no Java for the Java one |  |
| `redhat.vscode-yaml` | browser, main | web | supported | Browser entry point |  |  |
| `REditorSupport.r` | main | host | unsupported: Trust the workspace to enable R processes and session connections. R syntax highlighting is available in Restricted Mode. | Node only | Needs R (r.rpath), which the pod does not have: the language server does not start |  |
| `ritwickdey.LiveServer` | main | host | unsupported | Node only | Native Node modules have no host-mode build: node_modules/fsevents/fsevents.node |  |
| `RooVeterinaryInc.roo-cline` | main | host | unsupported | Node only |  |  |
| `rust-lang.rust-analyzer` | main | host | unsupported: rust-analyzer invokes binaries set up by its configuration as well as the Rust toolchain's binaries. A malicious actor could exploit this to run arbitrary code on your machine. | Node only | The bundled rust-analyzer is a native binary: it runs in the guest (emulated); cargo and rustc are not in the image |  |
| `saoudrizwan.claude-dev` | main | host | unsupported | Node only |  |  |
| `shd101wyy.markdown-preview-enhanced` | browser, main | web | unsupported | Browser entry point |  |  |
| `Shopify.ruby-lsp` | main | host | unsupported: Ruby LSP may execute project code through Bundler and add-ons. Trust this workspace to enable the extension. | Node only | Debug adapters and debuggees that are native run in the guest (emulated); Needs Ruby in the pod |  |
| `SonarSource.sonarlint-vscode` | main | host | unsupported | Node only | Needs a Java runtime (sonarlint.ls.javaHome), which the pod does not have (a JRE in the guest is emulated) |  |
| `streetsidesoftware.code-spell-checker` | main | host | limited: JavaScript configuration files will NOT be loaded. | Node only |  |  |
| `svelte.svelte-vscode` | main | host | limited: The extension requires workspace trust because it executes code specified by the workspace. Loading the user's node_modules and loading svelte config files is disabled when untrusted | Node only; the language server is JavaScript | The TypeScript plugin needs the Node TypeScript server |  |
| `synedra.auto-run-command` | main | host | unsupported | Node only |  |  |
| `tomoki1207.pdf` | main | host | unsupported | A UI extension (extensionKind ui) with a Node entry point only: WebCode runs it in the pod, its viewer is a webview |  |  |
| `usernamehw.errorlens` | browser, main | web | unsupported | Browser entry point |  |  |
| `vadimcn.vscode-lldb` | main | host | unsupported | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `VMware.vscode-spring-boot` | main | host | unsupported | Node only | Needs a Java runtime, which the pod does not have: its language client fails to start |  |
| `vscjava.vscode-gradle` | main | host | unsupported | Node only |  |  |
| `vscjava.vscode-java-debug` | main | host | unsupported | Node only | Debug adapters and debuggees that are native run in the guest (emulated) |  |
| `vscjava.vscode-java-dependency` | main | host | unsupported | Node only |  |  |
| `vscjava.vscode-java-pack` | main | host | unsupported | Node only |  |  |
| `vscjava.vscode-java-test` | main | host | unsupported | Node only | Waits for redhat.java, which needs a JDK 25 or later in the pod |  |
| `vscjava.vscode-maven` | main | host | limited | Node only |  |  |
| `vscode-icons-team.vscode-icons` | browser, main | web | supported | Browser entry point |  |  |
| `vscodevim.vim` | browser, main | web | supported | Browser entry point |  |  |
| `Vue.volar` | browser, main | host | limited: The Vue language server only starts in a trusted workspace, because it can load plugins from the workspace. Syntax highlighting works in Restricted Mode. | Its browser build only asks for another extension (TypeScript IntelliSense for Web) and waits for the answer; its Node build is the language server and the TypeScript plugin, which takes the TypeScript extension to the Node extension host |  |  |
<!-- compat:end -->
