# Git

VS Code's built-in git extension (Source Control, the diff and merge editors, blame, the timeline, branches, stashes and remotes) runs in the Node extension host, a WebPod host process, and runs git as the desktop does. git there is WebPod's WebAssembly build, `@webpodjs/tool-git`, which host mode runs in the page's own engine: not the guest's git, which needs `apk add git` and runs on the emulated CPU.

## How git gets there

- `compat/tools.json` lists the wpm tools of the pod, each with its version and integrity: `@webpodjs/tool-git`, and Python's ([python.md](python.md)). The page registers them once the pod is up, before the workbench gets it (`web/src/tools.ts`, `pod.tools.register`; not the SDK's `tools` boot option, whose failure would fail the boot): wpm writes their launchers into `~/.webpod/bin`, and downloads a package (git: 1.7 MB) the first time one of its commands runs, checked against its integrity. Offline, that first run fails (exit 69) and the extension reports that git was not found until the network is back. If the registration fails (such as a lock in `~/.webpod` left by a tab that closed the pod while it was installing tools: wpm waits a minute for it, then fails), the pod opens without the tools, a notification says so, and the page tries again about a minute later.
- `~/.webpod/bin` is on host processes' `PATH` before the image's programs, so the extension finds `git` there (its `git --version`); `git.path` is not needed. The same launcher serves the guest's terminals: `git` typed in a terminal runs the WebAssembly build on the host too.
- The launcher runs the package's `bin/git.wasm` (abi `wasix-lite`: WASI with WASIX's processes, sockets and signals) as a host process of its own. git's own children (`stash`, `merge`, `rebase`, `worktree`, hooks, remote helpers) start the same way; a hook that is a shell script runs in the guest's shell.
- `scripts/compat.mjs` checks that the `wpmTools` of `compat/extensions.json` (GitLens' git, ...) are commands of `compat/tools.json`.

## Checking git

`scripts/git-compat/` runs the extension's own code against a git: `build.mjs` bundles `extensions/git/src/git.ts` of the checkout (its `Git` and `Repository` classes, with a stand-in for the `vscode` module) with `scm.cjs`, which calls what the Source Control view and the commands call, in order, on a work tree, a bare remote and a clone, and prints what the extension parses out of each (fixed names and dates: the same commits whichever git makes them):

- the view's refresh, again after each step: status (`-z -uall`), HEAD and its upstream, refs, remotes, stashes, worktrees, submodules; configs, the commit template, `check-ignore` on stdin;
- staging (`add`, `add -A`, `restore --staged`, staging an editor's text with `hash-object --stdin` and `update-index --cacheinfo`), commits (from stdin, `--all`), discarding all changes (`clean -fd`, `checkout -- .`), the diff editors' sides (`show`, `cat-file`, `ls-tree`, `ls-files`, the index's stages of a conflict), diffs with HEAD, the index and between commits (names, stats, patches), blame (`--incremental`), the history (`log` with the extension's format, of a file, the graph's refs), `merge-base`, `rev-list`, `rev-parse`;
- branches (create, checkout, rename, delete, upstream), tags (annotated, lightweight), merge, a conflict and its abort, cherry-pick, rebase, revert, stashes (with untracked files: create, show, apply, drop), clean, reset (soft, hard), `apply`;
- remotes on a local path: push with `-u`, clone, fetch with prune, pull, the remote's refs, ahead and behind, deleting a remote branch, tags; worktrees (add, list, remove); `fsck` at the end.

```sh
node scripts/build.mjs prepare install         # lib/vscode with its extensions' node_modules
node scripts/git-compat/build.mjs --tool       # dist/git-compat, with the wasm git in tool/ and cmds.json
node dist/git-compat/scm.cjs > native.txt      # the git on PATH (the same version as the package's, to compare)
# In host mode: WebPod's host-exec harness (webpodjs/webpod), the package's bin/git.wasm:
node <webpod>/packages/host-exec/test/run.mjs --project dist/git-compat dist/git-compat/cmds.json
```

`scm.cjs [git] [dir]` takes the git to run (default: `tool/bin/git.wasm` in host mode, else `git`) and where to put the repositories; `SCM_TIMES=1` prints each step's time on stderr, `SCM_COMMANDS=1` the command lines the extension ran (134 for the whole run).

Results with VS Code 1.149's extension and `@webpodjs/tool-git` 2.56.1-wp.2: in host mode (the harness, Chromium) the output of all 135 steps is the same as a native git 2.56.1's; in a `node-fast` pod (WebPod 0.3.3, Chromium) the WebAssembly git's (through its launcher, as the extension runs it) is the same as the guest's git 2.54.1 (`apk add git`).

## Speed

The same run in a `node-fast` pod (WebPod 0.3.3, Chromium on Linux, the work tree in `/workspace`), ms per step, the guest's git through a host process (as the extension would run it) and the WebAssembly git through its launcher:

| Step | guest's git | WebAssembly git |
|---|---|---|
| status (a few files changed) | 939 | 743 |
| log | 774 | 799 |
| blame | 863 | 732 |
| commit | 1843 | 1544 |
| checkout of a branch | 1572 | 730 |
| merge | 3588 | 2279 |
| stash with untracked files | 6046 | 3825 |
| clone (local) | 6931 | 1849 |
| push `-u` (local) | 13524 | 6147 |
| the whole run (134 commands) | 189 832 | 144 115 |

Every git command the WebAssembly build runs costs about 650 ms to start in such a pod (`git --version`: 650 to 750 ms, wherever the wasm file is; a node child of a host process takes 150 to 200 ms, the same commands in WebPod's test harness about 110 ms), more than the guest's git takes for the smallest commands (`rev-parse`, `config`: 250 to 300 ms): commands that do work (checkout, merge, stash, clone, push) are two to four times as fast, one-line queries slower. A refresh of the Source Control view runs about seven commands. The start-up cost is WebPod's (reported there); nothing in WebCode adds to it.

## What runs in the guest

The package's manifest sends some of git to the guest's own git (`docs/tools.md` in webpodjs/webpod, "git"): `submodule`, `maintenance`, `credential` typed as a command, `lfs`, `send-email`, `request-pull`, `difftool`, `mergetool`, `filter-branch`, `subtree`, `instaweb`, `help`, `--help`, signed commits, merges and tags (`-S`, `-s`, `-u`) and `rebase -i`. The extension uses `submodule update` (Update Submodules) and signing when `git.enableCommitSigning` is on. In a pod without the guest's git these exit 127 and say why. To have them:

- `apk add git` in a terminal (the guest's git, emulated; its packages come through the app's proxy, `deploy/app/src/proxy/alpine.js`, and are gone the next time the pod opens unless `webcode.pod.keepSystemChanges` is on: [architecture.md](architecture.md), "Reopening a pod"): the commands above run there, the rest stays on the WebAssembly build;
- or `"git.path": "/usr/bin/git"` in the remote settings: all of the extension's git runs in the guest (slower: the table above).

External clean and smudge filters (`filter.<driver>.clean`, Git LFS's) fail on the WebAssembly build. File modes: a file git creates is not executable (`chmod +x` it); the index's modes are kept.

## Credentials

The extension answers git's prompts (a user name, a password, an SSH passphrase) from its UI: git runs `GIT_ASKPASS`, whose script asks the extension host over a unix socket (`VSCODE_GIT_IPC_HANDLE`). The extension's scripts are shell scripts; host mode runs them in the guest, whose processes cannot reach a host process's unix socket, so git got empty credentials (about 18 s later). `server/pack.mjs` puts node scripts in their place (`server/stubs/git-askpass.js` for `askpass.sh` and `ssh-askpass.sh`, `git-editor.js` for `git-editor.sh`), which host mode runs as host processes: the same prompts reach the extension (1.6 s for a user name and a password in a pod).

- HTTPS remotes: see "Remotes" below.
- SSH remotes: `ssh` is the guest's (`apk add openssh-client`); its prompts do not reach the extension (`SSH_ASKPASS` is a host path the guest does not have).
- `git credential` helpers configured by the user run as git starts them (a node helper on the host, a shell one in the guest).
- Sign-in sessions (GitHub's, from the device code flow) and extensions' secrets are kept in the app origin's IndexedDB
  (`web/src/secrets.ts`, the workbench's `secretStorageProvider`), each value encrypted with a key of that origin's that
  cannot be exported: they last over reloads and a restarted browser (VS Code for the Web without a provider keeps them
  in memory only), until the site's data is cleared. The pods' code runs on the execution origin and cannot read them.

## Remotes

The WebAssembly git's remote helper (`git-remote-https`, a node program) makes its requests with the pod's network: the browser's `fetch()`. GitHub's, GitLab's and Bitbucket's git endpoints send no CORS headers, so the page routes those hosts through the app's own CORS proxy (`web/src/network.ts`: the pod's `network.corsProxy` and a `cors-proxy` route per host), `/_proxy` on the app origin (`deploy/app/src/proxy/`, webpod's CORS proxy protocol; the dev server serves it too). A pod has one CORS proxy, so it also serves GitHub release downloads (`docs/extensions.md`, "Downloads from GitHub releases"); for git (`proxy/git.js`):

- only git's smart HTTP: `GET <repo>/info/refs?service=git-upload-pack|git-receive-pack`, `POST <repo>/git-upload-pack|git-receive-pack`, over https on port 443, to the hosts of `PROXY_GIT_HOSTS` (the Worker's; `*.example.com` takes its subdomains); anything else is 403 (but GitHub's release downloads), so it proxies nothing else on those hosts (their web pages, their APIs: `api.github.com` sends CORS headers itself);
- git's own headers go, `Authorization` too (git's credentials for that remote, from the extension's prompt or a credential helper); cookies and `Set-Cookie` do not; redirects go back to git, which follows them through the proxy, checked again;
- `PROXY_ORIGINS`: the Origins that may use it, WebCode's execution origin (where the pods' net Workers make its requests). Empty, the default in `wrangler.toml` until the execution origin's domain is set there, it answers 403 to everything: it is never a proxy for any site. The dev server allows its own execution origin (the port two above its own, on either loopback name; `WEBCODE_PROXY_ORIGINS` replaces it, and `WEBCODE_PROXY_GIT_HOSTS` the git hosts). It takes no token: the remote's own authentication is git's.
- GitHub's rate for requests without credentials: GitHub turns some of them down (429, `Retry-After: 300`) when they come from the Worker's addresses, which many share (on webpod.top, 7 of 10 anonymous `info/refs` of a public repository in a row; a private repository's 401s too), and git fails on a 429 without asking for credentials. So for github.com, a `GET` without `Authorization` is asked again from the Worker, twice at most, and still 429 (a `POST` at once: its body is read once), git gets 401 with GitHub's challenge (`WWW-Authenticate: Basic realm="GitHub"`; the body says it was GitHub's rate): git asks for credentials as for a private repository, which the GitHub extension gives from the GitHub sign-in (or offers to sign in), and with credentials the request goes through. Requests with credentials, and the other hosts', get the answer as it is.
- Credentials: git's `Authorization` for a remote (a user name and password or token from the extension's prompt or a credential helper) goes through the Worker to that remote, and only there. The Worker keeps nothing and logs nothing. A deployment of your own should not turn on request header logging for it (Workers Logs or Logpush with headers), or the credentials would be in those logs.

The page's side: `VITE_WEBCODE_PROXY` (the proxy's base URL; default `<the app's origin>/_proxy`; `off`: none) and `VITE_WEBCODE_PROXY_GIT_HOSTS` (the git hosts it routes, default `github.com,gitlab.com,bitbucket.org`: keep them the Worker's `PROXY_GIT_HOSTS`). A pod whose boot options name a CORS proxy of their own keeps it. Other hosts go as webpod routes them: a self-hosted git server with CORS headers works directly, one without needs to be added to both lists.

Checked in a `node-fast` pod (WebPod 0.3.3, Chromium) with the git proxy served locally: `git ls-remote` and `git clone --depth 1` of a public GitHub repository through it (2.5 s and 4.8 s), and a repository that needs credentials answered 401, after which git asks for them. (Locally, Chromium's local network access checks keep a page of the execution origin from a proxy on `localhost`: deployed, the proxy is on the app's public origin.)
