# Workspace Trust

Every folder opens in Restricted Mode until the user trusts it: `/workspace`, the folders a link makes (`?repo=`,
`?template=`, [open-from-url.md](open-from-url.md)) and any other folder of the pod. A project's files can be code
that runs as soon as something reads them (an ESLint or Prettier configuration in JavaScript, a task, a debug
configuration, a TypeScript plugin in `node_modules`), and the pod holds the user's other projects and credentials.

The page turns VS Code's Workspace Trust on (`enableWorkspaceTrust`, `web/src/main.ts`) and leaves out its modal at
startup (`security.workspace.trust.startupPrompt`: `never`): the folder opens in Restricted Mode, with its banner and
"Restricted Mode" in the status bar. The user trusts it from there (the Workspace Trust editor's Trust), or from the
prompt that something needing trust shows ("Trust Folder & Continue"): a terminal, a task, debugging, Install of a
project from a link.

## Folders in folders

A trusted folder's subfolders are trusted too, and every project is in `/workspace`: opening `/workspace` itself and
trusting it trusts all that is in it, the projects in it included (an ESLint configuration in one of them runs when
its files are linted in that window). To have a project in Restricted Mode, open the project's own folder.

A project a link opens (`?repo=`, `?template=`), or a project of files that another site hands over (an embed's Open in
WebCode, the SDK's `open()`: [embedding.md](embedding.md)), is the exception: the workbench records its folder as not
trusted (patch `workspace-trust-own-folder`), so that it opens in Restricted Mode even when `/workspace` is trusted,
until the user trusts it in its own window; a project the user trusted that way keeps its trust when a link opens it
again. The workbench records it at startup, before it first works out the folder's trust (once the pod's remote
authority is resolved): from trusted to untrusted afterwards, VS Code reloads the window (a remote workspace's
extensions restart so), and the reload, whose URL has the folder alone, left the clone undone.

## Where the answer is kept

The workbench keeps it in its storage in the browser (this site's), by the folder's URI,
`vscode-remote://webpod+<pod>/<path>`: per pod and folder, and a trusted folder's subfolders are trusted too. It lasts
over reloads, a closed tab and a restarted browser, as the pod does; clearing the site's data clears both. The
Workspace Trust editor (Manage Workspace Trust) lists the trusted folders and takes them back.

## What Restricted Mode holds back

| What | In Restricted Mode |
|---|---|
| Terminal | A new terminal asks for trust first (the terminal is where code runs). |
| Tasks, npm scripts, debugging | Ask for trust; nothing runs without it. |
| Git, Source Control, GitLens | The built-in git extension does not run: no Source Control until the folder is trusted. |
| TypeScript and JavaScript | Limited (product.json's `extensionUntrustedWorkspaceSupport`): the built-in TypeScript only, not the folder's `typescript` or its tsserver plugins. Extensions with TypeScript server plugins (Vue, Svelte, ...) do not take TypeScript to the Node extension host ([extensions.md](extensions.md)); once the folder is trusted, a notification offers the reload that does. |
| Other extensions | As their manifest says (`capabilities.untrustedWorkspaces`): the compatibility table's "Restricted Mode" column ([extensions.md](extensions.md)). Without a word, an extension with code does not run. |
| Settings | The folder's settings that VS Code marks restricted are ignored. |

Browsing, editing, search, the Explorer, the extension gallery and installing extensions work as in a trusted folder.

## Tests

The end-to-end tests trust a folder as a user does, in the Workspace Trust editor or the trust prompt
(`test/e2e/trust.mjs`); the smoke test checks that `/workspace` opens in Restricted Mode and that the trust lasts over a
reload. Neither the page nor the workbench has a switch that skips Workspace Trust: a link could use it.
