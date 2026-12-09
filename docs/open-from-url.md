# Opening a project from the URL

`?repo=` and `?template=` on the page's URL clone a git repository or create a project from a template in the pod's workspace folder (`/workspace`), and open that folder:

| URL | What |
|---|---|
| `?repo=github.com/owner/name` | clones `https://github.com/owner/name.git` (its default branch) into `/workspace/name` |
| `?repo=github.com/owner/name@ref` | a branch, a tag, or a commit (its whole 40-digit hash: servers fetch commits by those only) |
| `?repo=github.com/owner/name&ref=feature/x` | a ref with a `/` in it (`?ref=` wins over the URL's) |
| `?repo=github.com/owner/name/some/folder` | opens that folder of the clone (a project in a monorepo) |
| `?repo=owner/name` | without a host: GitHub's (`owner/name@ref` and `owner/name/tree/<ref>/<folder>` too; a first segment with a `.` or `:` is a host) |
| `?repo=https://github.com/owner/name/tree/<ref>/<folder>` | a repository's web URL as the browser shows it (GitHub's `/tree/`, `/blob/` for a file's folder, GitLab's `/-/tree/`), or its clone URL (`.git`) |
| `?template=vite-react` | creates `/workspace/vite-react` from create-vite's `react` template |
| `?template=vite-react&name=app` | the same in `/workspace/app` |

`?pod=<id>` picks the pod as usual. Other hosts than GitHub work the same way (`?repo=gitlab.com/group/name`); what reaches them is in [git.md](git.md), "Remotes". In a URL, the ref is one segment (in `/tree/<ref>/<folder>` the one after `tree`): a ref with a `/` comes as `?ref=`. Names (the owner, the repository, folders, `name`) are letters, digits, `.`, `_` and `-`, not `.` or `..`; a ref does not start with `-`. Anything else is not taken (the console says why) and the page opens `/workspace`.

## What happens

1. The page (`web/src/openFromUrl.ts`) replaces `?repo=`, `?ref=`, `?template=` and `?name=` with `?folder=<the project's folder>` (`history.replaceState`): a reload, a bookmark or the recently opened list open the folder as it is, without cloning again. It makes the folder in the pod before the workbench reads it, so the workbench opens it from the start (in Restricted Mode: "Workspace Trust" below) and its files come in as they are written.
2. The workbench (`src/vs/workbench/contrib/webcode/browser/webcodeOpenFromUrl.ts`) clones the repository with WebPod's WebAssembly git ([git.md](git.md)), `GIT_TERMINAL_PROMPT=0`, in a notification with git's progress:
   - the default branch, a branch or a tag: `git clone --depth 1 --progress [--branch <ref>] -- <url> <folder>`;
   - a folder of the repository: git clones into empty folders only, and the page has made the one opened: the clone goes next to it (`/workspace/.<name>.clone`) with `--no-checkout`, its `.git` moves into the project's folder, and `git checkout` fills it;
   - a commit: `git init`, `remote add origin <url>`, `fetch --depth 1 origin <commit>`, `checkout --detach FETCH_HEAD` (`git clone` takes branches and tags only);
   - the folder is a clone of that repository already: it is not cloned again (nor pulled); a clone that stopped half-way (its tab was closed: no `.git/index` yet) is; a folder with files of something else is opened as it is, with a warning.

   The notification's Cancel stops git; a clone that fails or is cancelled leaves an empty folder (the workbench removes what git left), and opening the same URL again starts over.
3. A template: `npx --yes create-vite@9.4.0 <name> --template <template> --no-interactive --no-immediate` in `/workspace`, its version fixed in the workbench's `TEMPLATES` table: `vite-vanilla`, `vite-vue`, `vite-react`, `vite-preact`, `vite-lit`, `vite-svelte`, `vite-solid`, `vite-qwik`, each with a `-ts` variant. npm's registry is reached by the pod's network directly (it sends CORS headers). A folder with files in it already is opened as it is.
4. Once the folder has its files, if it has a `package.json`: a notification offers to install its dependencies (`npm install`; `pnpm install` with a `pnpm-lock.yaml`, `yarn install` with a `yarn.lock`) and, if it has a `dev` script, to install them and run it, in a terminal of the folder, once the user trusts the folder. Terminals have `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`: Corepack downloads the pnpm or yarn that the project names without asking (its prompt would wait for a key). The dev server's port is forwarded as any other (its preview in the Ports view).

Settings: `webcode.openFromUrl.installDependencies`: `prompt` (the default: the notification above), `auto` (install right away in a trusted folder, then offer to run the `dev` script in the same terminal, after the install), `never`.

## Private repositories

With a GitHub sign-in already (of the scopes below; sign-ins last over reloads, [git.md](git.md), "Credentials"), a clone from GitHub goes with its token at once, never without credentials. Without one, when an anonymous clone from GitHub fails for want of credentials (GitHub answers 401 for a private repository, as for one that does not exist), or GitHub turns it down for its rate of requests without credentials (429: the pods' requests reach it through the app's proxy, from addresses many share, and a private repository's 401s run into it soon, a public one's clone too at times: signed in, the limit does not apply), a notification offers to sign in with GitHub; the clone is tried again with the token of the workbench's GitHub sign-in (the device code flow) as an `http.<url>.extraHeader` on git's command lines (`-c`, which git's own children, its remote helper, get in `GIT_CONFIG_PARAMETERS`): it is not written into the clone's `.git/config`. Later fetches and pushes get their credentials through the git extension as usual ([git.md](git.md), "Credentials"): for github.com from the GitHub extension (`vscode.github`), which uses the same session. So the sign-in asks for that extension's scopes (`repo`, `workflow`, `user:email`, `read:user`: GitHub's sessions are matched by their scopes exactly, and one of `repo` alone made the first pull sign in again) allows the extension to use the account and makes it the extension's account (as answering its own prompt and its account picker would: GitHub's sign-in takes several accounts; Accounts, Manage Trusted Extensions): one sign-in for the clone, the pulls and the pushes. Other hosts: a clone that needs credentials fails with git's message; clone such a repository with Source Control's "Clone Repository", which asks for them.

## Workspace Trust

Like every folder ([workspace-trust.md](workspace-trust.md)), the project's folder opens in Restricted Mode until the
user trusts it. Install and "Install and run" ask for trust first. `auto` installs right away only in a trusted folder;
otherwise it shows the notification, as `prompt` does.

A link with `?repo=` or `?template=` makes a folder in the pod and opens it. Nothing of the project runs until the user trusts it and chooses to: installing its dependencies runs its install scripts, and its `dev` script is its own code. The link does not replace or change a folder that already has files in it.
