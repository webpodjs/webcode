/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgress, IProgressService, IProgressStep, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { AccountsActivityActionViewItem } from '../../../browser/parts/globalCompositeBar.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAuthenticationAccessService } from '../../../services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationExtensionsService, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { DEFAULT_GIT_COMMAND, getWebCodeOptions, IWebCodeEmbed, IWebCodeOpenFromUrl, IWebPod, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';
import { ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';

const INSTALL = 'webcode.openFromUrl.installDependencies';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'webcodeOpenFromUrl',
	title: localize('webcode', "WebCode"),
	type: 'object',
	properties: {
		[INSTALL]: {
			type: 'string',
			enum: ['prompt', 'auto', 'never'],
			enumDescriptions: [
				localize('webcode.install.prompt', "Ask whether to install them."),
				localize('webcode.install.auto', "Install them in a terminal right away."),
				localize('webcode.install.never', "Do not install them."),
			],
			default: 'prompt',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('webcode.install', "When a project opened from the page's URL (`?repo=`, `?template=`) has a `package.json`: whether to install its dependencies."),
		},
	},
});

/**
 * Templates (`?template=<name>`): a command that makes the project in its folder, run in the workspace folder with the
 * project's name. create-vite's, at a fixed version.
 */
const CREATE_VITE = 'create-vite@9.4.0';
export const VITE_TEMPLATES = ['vanilla', 'vanilla-ts', 'vue', 'vue-ts', 'react', 'react-ts', 'preact', 'preact-ts', 'lit', 'lit-ts', 'svelte', 'svelte-ts', 'solid', 'solid-ts', 'qwik', 'qwik-ts'];
const TEMPLATES: Record<string, (name: string) => { command: string; args: string[] }> = Object.fromEntries(VITE_TEMPLATES.map(t => [
	'vite-' + t,
	(name: string) => ({ command: 'npx', args: ['--yes', CREATE_VITE, name, '--template', t, '--no-interactive', '--no-immediate'] }),
]));

/**
 * The GitHub sign-in's scopes: the GitHub extension's (vscode.github, extensions/github/src/auth.ts), which gives git
 * its credentials for github.com afterwards. The provider matches sessions by their scopes exactly: a session of fewer
 * scopes would leave git's first fetch or push to ask for a second sign-in.
 */
const GITHUB_SCOPES = ['repo', 'workflow', 'user:email', 'read:user'];
const GITHUB_EXTENSION = { id: 'vscode.github', name: 'GitHub' };

/** git's answers that mean the repository needs credentials (GitHub answers an anonymous clone of a private repository as of one that is not there). */
const AUTH_FAILURE = /Authentication failed|could not read Username|terminal prompts disabled|Repository not found|returned error: 40[134]|HTTP 40[134]/i;
/**
 * git's answer when GitHub turns a request without credentials down for its rate (429): the pods' requests reach it
 * through the app's proxy, from addresses many share, and a private repository's 401s run into it soon. Signed in, the
 * request is let through.
 */
const RATE_LIMITED = /rate limited|returned error: 429|HTTP 429/i;

/** git clone's progress lines, and how much of the whole each phase is. */
const PHASES: [RegExp, number, number][] = [
	[/^remote: (Enumerating|Counting|Compressing) objects:\s+(\d+)%/, 0, 10],
	[/^Receiving objects:\s+(\d+)%/, 10, 70],
	[/^Resolving deltas:\s+(\d+)%/, 80, 10],
	[/^Updating files:\s+(\d+)%/, 90, 10],
];

interface RunResult { readonly code: number | null; readonly output: string; readonly cancelled?: boolean }

/** Runs a process of the pod; its stderr's lines (split at CR too, as progress meters write them) go to `onLine`. */
async function run(pod: IWebPod, command: string, args: string[], options: { cwd: string; env?: Record<string, string> }, onLine?: (line: string) => void, cancel?: Promise<void>): Promise<RunResult> {
	const p = pod.spawn(command, args, options);
	void cancel?.then(() => p.kill('SIGTERM').catch(() => { }));
	let output = '';
	const pump = async (stream: ReadableStream<Uint8Array>, lines: boolean) => {
		const td = new TextDecoder();
		const reader = stream.getReader();
		let pending = '';
		for (; ;) {
			const { value, done } = await reader.read();
			if (done) {
				break;
			}
			const text = td.decode(value, { stream: true });
			output = (output + text).slice(-8192);
			if (lines && onLine) {
				pending += text;
				const parts = pending.split(/[\r\n]/);
				pending = parts.pop() ?? '';
				for (const line of parts) {
					if (line.trim()) {
						onLine(line.trim());
					}
				}
			}
		}
	};
	const [exit] = await Promise.all([p.exit, pump(p.stdout, false), pump(p.stderr, true)]);
	return { code: exit.code, output };
}

/** Whether there is anything but folders below `path`. */
async function hasFiles(pod: IWebPod, path: string): Promise<boolean> {
	for (const entry of await pod.fs.readdir(path).catch(() => [])) {
		if (entry.type !== 'dir' || await hasFiles(pod, path + '/' + entry.name)) {
			return true;
		}
	}
	return false;
}

/** Removes everything below `dir` but the folders of `path` (the one the workbench has open): what a clone left. */
async function clear(pod: IWebPod, dir: string, path: readonly string[]): Promise<void> {
	for (const entry of await pod.fs.readdir(dir).catch(() => [])) {
		if (entry.type === 'dir' && entry.name === path[0]) {
			await clear(pod, dir + '/' + entry.name, path.slice(1));
		} else {
			await pod.fs.rm(dir + '/' + entry.name, { recursive: true, force: true }).catch(() => { });
		}
	}
}

/**
 * Opens a project from the page's URL (`options.webcode.openFromUrl`, web/src/openFromUrl.ts): clones the repository
 * of `?repo=` into its folder, or makes the project of `?template=` there, with its progress and errors in a
 * notification; then offers to install its dependencies and run its dev script in a terminal (forwarded ports do the
 * rest). The workbench has the folder open from the start (the page makes it before the workbench reads it), and its
 * files come in as they are written. On the embed page (`options.webcode.embed`, docs/embedding.md), also what the
 * embed's URL asks for: its layout, and once the project is there its files and its terminal.
 */
class WebCodeOpenFromUrlContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeOpenFromUrl';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IProgressService private readonly progressService: IProgressService,
		@INotificationService private readonly notificationService: INotificationService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IAuthenticationAccessService private readonly authenticationAccessService: IAuthenticationAccessService,
		@IAuthenticationExtensionsService private readonly authenticationExtensionsService: IAuthenticationExtensionsService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IEditorService private readonly editorService: IEditorService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		const project = options?.openFromUrl;
		const embed = options?.embed;
		if (!options || (!project && !embed)) {
			return;
		}
		const authority = webPodAuthority(options.podId);
		const folder = project?.folder ?? options.workspaceRoot;
		if (embed) {
			this.layOut(embed, folder, authority);
		}
		options.pod.then(pod => project ? this.open(pod, project, authority, DEFAULT_GIT_COMMAND, embed) : this.startEmbed(pod, embed!, folder, authority)).catch(e => {
			this.logService.error('[webcode] opening ' + folder + ':', e);
			this.notificationService.error(localize('webcode.open.failed', "Could not open the project: {0}", String(e?.message ?? e)));
		});
	}

	private async open(pod: IWebPod, project: IWebCodeOpenFromUrl, authority: string, git: { command: string; args?: readonly string[] }, embed: IWebCodeEmbed | undefined): Promise<void> {
		// (Its trust: WebCodeOpenFromUrlTrustContribution.) No sign-in in an embed (docs/embedding.md): a repository from
		// GitHub is neither cloned with a sign-in nor offered one. A project of files is there already (the page wrote them:
		// a handoff, the embed's SDK).
		const made = project.kind === 'repo' ? await this.clone(pod, project, git, !embed) : project.kind === 'template' ? await this.fromTemplate(pod, project) : true;
		if (made && embed) {
			await this.startEmbed(pod, embed, project.folder, authority, project);
		} else if (made) {
			await this.offerToStart(pod, project, authority);
		}
	}

	/** An embed's layout, at once: the side bar hidden (`?sidebar=0`), the panel closed (`?terminal=0`) or a terminal of the folder shown (`?terminal=1`). */
	private layOut(embed: IWebCodeEmbed, folder: string, authority: string): void {
		if (!embed.sidebar) {
			this.layoutService.setPartHidden(true, Parts.SIDEBAR_PART);
		}
		if (embed.terminal === false) {
			this.layoutService.setPartHidden(true, Parts.PANEL_PART);
		} else if (embed.terminal === true) {
			void this.terminalService.createTerminal({ cwd: URI.from({ scheme: 'vscode-remote', authority, path: folder }) }).then(t => this.terminalService.revealTerminal(t));
		}
	}

	/**
	 * An embed's project is there: its files open (the first one focused; one that is not there is left out), and its
	 * command runs in a terminal of the folder once the folder is trusted; without a command, the offer to install the
	 * project's dependencies, as for any project from a URL.
	 */
	private async startEmbed(pod: IWebPod, embed: IWebCodeEmbed, folder: string, authority: string, project?: IWebCodeOpenFromUrl): Promise<void> {
		const files: string[] = [];
		for (const path of embed.files) {
			if (await pod.fs.stat(path).then(s => s.type === 'file', () => false)) {
				files.push(path);
			}
		}
		if (files.length) {
			await this.editorService.openEditors(files.map((path, i) => ({ resource: URI.from({ scheme: 'vscode-remote', authority, path }), options: { pinned: true, inactive: i > 0, preserveFocus: i > 0 } })));
		}
		const command = embed.terminal;
		if (typeof command === 'string') {
			const name = folder.split('/').pop();
			if (await this.trusted(localize('webcode.embed.trust', "This page runs {0} in a terminal of {1}: that runs the project's own code. Trust its authors to run it.", command, name))) {
				const terminal = await this.terminalService.createTerminal({ cwd: URI.from({ scheme: 'vscode-remote', authority, path: folder }) });
				await this.terminalService.revealTerminal(terminal);
				await terminal.sendText(command, true);
			}
		} else if (project) {
			await this.offerToStart(pod, project, authority);
		}
	}

	/** Whether the folder is trusted: at once, or once the user trusts it when asked (with `message`). */
	private async trusted(message: string): Promise<boolean> {
		await this.workspaceTrustManagementService.workspaceTrustInitialized;
		return this.workspaceTrustManagementService.isWorkspaceTrusted() || !!await this.workspaceTrustRequestService.requestWorkspaceTrust({ message });
	}

	/**
	 * What is in the project's folder already: nothing (or only the empty folders the page made), this repository's
	 * clone, one that stopped half-way (its tab was closed: it has no index yet), or something else.
	 */
	private async existing(pod: IWebPod, project: IWebCodeOpenFromUrl): Promise<'empty' | 'clone' | 'partial' | 'other'> {
		if (project.kind === 'repo') {
			const config = await pod.fs.readFile(project.dir + '/.git/config').then(b => new TextDecoder().decode(b), () => '');
			if (config.toLowerCase().includes((project.host + '/' + project.owner + '/' + project.name).toLowerCase())) {
				return await pod.fs.stat(project.dir + '/.git/index').then(() => 'clone' as const, () => 'partial' as const);
			}
		}
		return await hasFiles(pod, project.dir) ? 'other' : 'empty';
	}

	private async clone(pod: IWebPod, project: IWebCodeOpenFromUrl & { kind: 'repo' }, git: { command: string; args?: readonly string[] }, signIn: boolean): Promise<boolean> {
		const state = await this.existing(pod, project);
		if (state === 'clone') {
			return true;
		}
		if (state === 'other') {
			this.notificationService.warn(localize('webcode.clone.notEmpty', "{0} is not empty and is not a clone of {1}: it is opened as it is.", project.dir, project.owner + '/' + project.name));
			return false;
		}
		if (state === 'partial') {
			await clear(pod, project.dir, project.path?.split('/') ?? []);
		}
		const title = project.owner + '/' + project.name + (project.ref ? '@' + project.ref : '');
		// Signed in with GitHub already (sign-ins last, web/src/secrets.ts): the clone goes with it at once, never
		// without credentials, which GitHub limits (RATE_LIMITED).
		const signedIn = signIn && project.host === 'github.com' ? await this.gitHubSession() : undefined;
		let result = await this.cloneOnce(pod, project, git, title, signedIn);
		const rateLimited = RATE_LIMITED.test(result.output);
		if (signIn && !signedIn && result.code !== 0 && !result.cancelled && (AUTH_FAILURE.test(result.output) || rateLimited) && project.host === 'github.com') {
			const token = await this.askGitHub(title, rateLimited);
			if (token) {
				result = await this.cloneOnce(pod, project, git, title, token);
			}
		}
		if (result.code === 0) {
			return true;
		}
		if (!result.cancelled) {
			const last = result.output.trim().split(/[\r\n]+/).filter(l => /fatal|error/i.test(l)).pop() ?? result.output.trim().split(/[\r\n]+/).pop() ?? '';
			this.notificationService.error(localize('webcode.clone.failed', "Could not clone {0}: {1}", title, last));
		}
		return false;
	}

	/** A shallow clone (depth 1) of the default branch, a branch or a tag, or a fetch of a commit, with its progress in a notification. */
	private cloneOnce(pod: IWebPod, project: IWebCodeOpenFromUrl & { kind: 'repo' }, git: { command: string; args?: readonly string[] }, title: string, token: string | undefined): Promise<RunResult> {
		// A token is on git's command lines only (and so in the GIT_CONFIG_PARAMETERS of git's own children, its remote
		// helper's): not in the clone's .git/config.
		const auth = token ? ['-c', 'http.https://' + project.host + '/.extraheader=AUTHORIZATION: basic ' + btoa('x-access-token:' + token)] : [];
		// Servers fetch a commit by its whole hash only.
		const commit = project.ref && /^[0-9a-f]{40}$/i.test(project.ref) ? project.ref : undefined;
		const branch = project.ref && !commit ? ['--branch', project.ref] : [];
		const env = { GIT_TERMINAL_PROMPT: '0' };
		const parent = project.dir.slice(0, project.dir.lastIndexOf('/')) || '/';
		const staging = parent + '/.' + project.name + '.clone';
		let cancelled = false;
		let onCancel!: () => void;
		const cancel = new Promise<void>(resolve => onCancel = () => { cancelled = true; resolve(); });
		return this.progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.clone.title', "Cloning {0}", title), cancellable: true }, async (progress: IProgress<IProgressStep>) => {
			let done = 0;
			const onLine = (line: string) => {
				for (const [re, start, weight] of PHASES) {
					const m = re.exec(line);
					if (m) {
						const now = start + weight * Number(m[m.length - 1]) / 100;
						progress.report({ message: line.replace(/^remote: /, ''), increment: Math.max(0, now - done) });
						done = Math.max(done, now);
						return;
					}
				}
			};
			const gitRun = (args: string[], cwd = project.dir) => run(pod, git.command, [...(git.args ?? []), ...auth, ...args], { cwd, env }, onLine, cancel);
			let steps: (() => Promise<RunResult>)[];
			if (commit) {
				// A repository of its own, which takes that commit only (git clone takes branches and tags).
				steps = [
					() => gitRun(['init', '-q']),
					() => gitRun(['remote', 'add', 'origin', project.url]),
					() => gitRun(['fetch', '--depth', '1', '--progress', 'origin', commit]),
					() => gitRun(['checkout', '--detach', 'FETCH_HEAD']),
				];
			} else if (!project.path) {
				steps = [() => gitRun(['clone', '--depth', '1', '--progress', ...branch, '--', project.url, project.dir], parent)];
			} else {
				// The folder opened is one of the clone's, which the page made (with the clone's) before the workbench
				// opened it, and git clones into empty folders only: the clone goes next to it without a checkout, its .git
				// moves in, and a checkout fills the folder.
				steps = [
					async () => {
						await pod.fs.rm(staging, { recursive: true, force: true }).catch(() => { });
						return gitRun(['clone', '--depth', '1', '--progress', '--no-checkout', ...branch, '--', project.url, staging], parent);
					},
					async () => {
						await pod.fs.rename(staging + '/.git', project.dir + '/.git');
						await pod.fs.rm(staging, { recursive: true, force: true });
						return { code: 0, output: '' };
					},
					() => gitRun(['checkout']),
				];
			}
			let result: RunResult = { code: 0, output: '' };
			for (const step of steps) {
				result = await step();
				if (result.code !== 0 || cancelled) {
					// What git left (it does not always remove it itself when it is stopped).
					await clear(pod, project.dir, project.path?.split('/') ?? []);
					await pod.fs.rm(staging, { recursive: true, force: true }).catch(() => { });
					break;
				}
			}
			return { ...result, cancelled };
		}, () => onCancel());
	}

	/** The token of a GitHub sign-in of the GitHub extension's scopes, if there is one; nothing is asked. */
	private async gitHubSession(): Promise<string | undefined> {
		try {
			return (await this.authenticationService.getSessions('github', GITHUB_SCOPES))[0]?.accessToken;
		} catch (e) {
			this.logService.info('[webcode] no GitHub sign-in for the clone', e);
			return undefined;
		}
	}

	/** A GitHub token with access to private repositories, from the user's sign-in (asked for when there is none). */
	private async askGitHub(title: string, rateLimited: boolean): Promise<string | undefined> {
		const signIn = localize('webcode.clone.signIn', "Sign in with GitHub");
		const message = rateLimited
			? localize('webcode.clone.rateLimited', "GitHub limits requests without credentials from here and turned down the clone of {0}: sign in with GitHub to clone it (signed in, the limit does not apply).", title)
			: localize('webcode.clone.private', "{0} could not be cloned without signing in: it may be private.", title);
		const choice = await new Promise<boolean>(resolve => {
			this.notificationService.prompt(Severity.Info, message, [
				{ label: signIn, run: () => resolve(true) },
			], { onCancel: () => resolve(false), sticky: true });
		});
		if (!choice) {
			return undefined;
		}
		try {
			const sessions = await this.authenticationService.getSessions('github', GITHUB_SCOPES);
			const session = sessions[0] ?? await this.authenticationService.createSession('github', GITHUB_SCOPES);
			// The sign-in is the workbench's, no extension's: the GitHub extension may use the account too, without asking
			// (as if its own prompt had been answered: the access is kept with the account's, Manage Trusted Extensions).
			this.authenticationAccessService.updateAllowedExtensions('github', session.account.label, [{ ...GITHUB_EXTENSION, allowed: true }]);
			// And the account is its choice: GitHub's sign-in takes several accounts, so without one the extension asks again
			// (its prompt, then the account picker) although it may use the account.
			this.authenticationExtensionsService.updateAccountPreference(GITHUB_EXTENSION.id, 'github', session.account);
			return session.accessToken;
		} catch (e) {
			this.notificationService.error(localize('webcode.clone.signInFailed', "Signing in with GitHub failed: {0}", String((e as Error)?.message ?? e)));
			return undefined;
		}
	}

	private async fromTemplate(pod: IWebPod, project: IWebCodeOpenFromUrl & { kind: 'template' }): Promise<boolean> {
		const make = TEMPLATES[project.template];
		if (!make) {
			this.notificationService.error(localize('webcode.template.unknown', "There is no template {0}. Templates: {1}.", project.template, Object.keys(TEMPLATES).join(', ')));
			return false;
		}
		const state = await this.existing(pod, project);
		if (state !== 'empty') {
			return true;
		}
		const { command, args } = make(project.name);
		const parent = project.dir.slice(0, project.dir.lastIndexOf('/')) || '/';
		const result = await this.progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.template.title', "Creating {0} from the template {1}", project.name, project.template) },
			() => run(pod, command, args, { cwd: parent }));
		if (result.code !== 0) {
			this.notificationService.error(localize('webcode.template.failed', "Could not create {0}: {1}", project.name, result.output.trim().split(/[\r\n]+/).pop() ?? ''));
			return false;
		}
		return true;
	}

	/**
	 * Offers to install the project's dependencies, and to run its dev script, in a terminal of its folder. Installing
	 * runs the project's install scripts, and its dev script is its code: in a folder under Workspace Trust (the page
	 * turns it on for folders from a URL), only once the user trusts it.
	 */
	private async offerToStart(pod: IWebPod, project: IWebCodeOpenFromUrl, authority: string): Promise<void> {
		const manifest = await pod.fs.readFile(project.folder + '/package.json').then(b => JSON.parse(new TextDecoder().decode(b)) as { scripts?: Record<string, string> }, () => undefined);
		const setting = this.configurationService.getValue<string>(INSTALL) ?? 'prompt';
		if (!manifest || setting === 'never') {
			return;
		}
		const files = new Set((await pod.fs.readdir(project.folder).catch(() => [])).map(e => e.name));
		const install = files.has('pnpm-lock.yaml') ? 'pnpm install' : files.has('yarn.lock') ? 'yarn install' : 'npm install';
		const dev = manifest.scripts?.dev ? (install.startsWith('npm') ? 'npm run dev' : install.split(' ')[0] + ' dev') : undefined;
		const name = project.folder.split('/').pop();
		await this.workspaceTrustManagementService.workspaceTrustInitialized;
		const trust = () => this.trusted(localize('webcode.start.trust', "Installing {0}'s dependencies runs its install scripts, and its dev script is its own code. Trust its authors to run them.", name));
		let terminal: ITerminalInstance | undefined;
		// One terminal: a command sent while the one before runs waits for it, as typed ahead.
		const send = async (commands: string[]) => {
			if (!await trust()) {
				return;
			}
			if (!terminal || terminal.isDisposed) {
				terminal = await this.terminalService.createTerminal({ cwd: URI.from({ scheme: 'vscode-remote', authority, path: project.folder }) });
			}
			await this.terminalService.revealTerminal(terminal);
			await terminal.sendText(commands.join(' && '), true);
		};
		if (setting === 'auto' && this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			await send([install]);
			if (dev) {
				this.notificationService.prompt(Severity.Info, localize('webcode.start.devPrompt', "{0}'s dependencies are being installed. Run {1} once they are?", name, dev), [
					{ label: localize('webcode.start.dev', "Run {0}", dev), run: () => send([dev]) },
				]);
			}
			return;
		}
		this.notificationService.prompt(Severity.Info, localize('webcode.start.prompt', "{0} has a package.json. Install its dependencies?", name), [
			{ label: localize('webcode.start.install', "Install ({0})", install), run: () => send([install]) },
			...(dev ? [{ label: localize('webcode.start.installDev', "Install and run {0}", dev), run: () => send([install, dev]) }] : []),
		]);
	}
}

registerWorkbenchContribution2(WebCodeOpenFromUrlContribution.ID, WebCodeOpenFromUrlContribution, WorkbenchPhase.AfterRestored);

/**
 * The trust of a project the link opens: not trusted, also under a trusted /workspace (patch workspace-trust-own-folder),
 * unless the user trusted that folder itself; it opens in Restricted Mode until the user trusts it. Set at startup,
 * before the workspace's trust is first worked out (once the pod's remote authority is resolved): a change from trusted
 * to untrusted afterwards reloads the window (a remote workspace's extensions restart so), and the reload, whose URL
 * has the folder alone, would leave the clone undone.
 */
class WebCodeOpenFromUrlTrustContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeOpenFromUrlTrust';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IWorkspaceTrustManagementService workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILogService logService: ILogService,
	) {
		const options = getWebCodeOptions(environmentService.options);
		const project = options?.openFromUrl;
		if (!options || !project) {
			return;
		}
		const dir = URI.from({ scheme: 'vscode-remote', authority: webPodAuthority(options.podId), path: project.dir });
		if (workspaceTrustManagementService.getTrustedUris().some(uri => uriIdentityService.extUri.isEqual(uri, dir))) {
			return;
		}
		workspaceTrustManagementService.setUrisTrust([dir], false).catch(e => logService.error('[webcode] the trust of ' + project.dir + ':', e));
	}
}

registerWorkbenchContribution2(WebCodeOpenFromUrlTrustContribution.ID, WebCodeOpenFromUrlTrustContribution, WorkbenchPhase.BlockStartup);

/** No Accounts menu in an embed: it signs in to nothing (docs/embedding.md). Before the activity bar is made. */
class WebCodeEmbedAccountsContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeEmbedAccounts';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IStorageService storageService: IStorageService,
	) {
		if (getWebCodeOptions(environmentService.options)?.embed) {
			storageService.store(AccountsActivityActionViewItem.ACCOUNTS_VISIBILITY_PREFERENCE_KEY, false, StorageScope.PROFILE, StorageTarget.USER);
		}
	}
}

registerWorkbenchContribution2(WebCodeEmbedAccountsContribution.ID, WebCodeEmbedAccountsContribution, WorkbenchPhase.BlockStartup);
