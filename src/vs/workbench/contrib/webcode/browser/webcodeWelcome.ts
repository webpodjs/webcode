/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webcodeWelcome.css';
import { $, append, addDisposableListener, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService, Verbosity } from '../../../../platform/label/common/label.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { isRecentFolder, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ILifecycleService, StartupKind } from '../../../services/lifecycle/common/lifecycle.js';
import { IWebCodeService } from '../../../services/webcode/browser/webcodeService.js';
import { VITE_TEMPLATES } from './webcodeOpenFromUrl.js';

const SHOW_ON_STARTUP = 'webcode.welcome.showOnStartup';
/** The Get Started page opened once (application storage: once per browser profile, every pod). */
const GET_STARTED_SHOWN = 'webcode.getStarted.shown';

class WebCodeWelcomeInput extends EditorInput {
	static readonly ID = 'workbench.editors.webcodeWelcome';
	static readonly RESOURCE = URI.from({ scheme: Schemas.walkThrough, authority: 'webcode_welcome' });

	override get typeId(): string { return WebCodeWelcomeInput.ID; }
	override get editorId(): string | undefined { return WebCodeWelcomeInput.ID; }
	get resource(): URI { return WebCodeWelcomeInput.RESOURCE; }
	override getName(): string { return localize('webcode.welcome.title', "WebCode"); }
	override toUntyped(): IUntypedEditorInput { return { resource: WebCodeWelcomeInput.RESOURCE, options: { override: WebCodeWelcomeInput.ID, pinned: false } }; }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return super.matches(other) || other instanceof WebCodeWelcomeInput; }
}

class WebCodeGetStartedInput extends EditorInput {
	static readonly ID = 'workbench.editors.webcodeGetStarted';
	static readonly RESOURCE = URI.from({ scheme: Schemas.walkThrough, authority: 'webcode_get_started' });

	override get typeId(): string { return WebCodeGetStartedInput.ID; }
	override get editorId(): string | undefined { return WebCodeGetStartedInput.ID; }
	get resource(): URI { return WebCodeGetStartedInput.RESOURCE; }
	override getName(): string { return localize('webcode.getStarted.tab', "Get Started with WebCode"); }
	override toUntyped(): IUntypedEditorInput { return { resource: WebCodeGetStartedInput.RESOURCE, options: { override: WebCodeGetStartedInput.ID, pinned: false } }; }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return super.matches(other) || other instanceof WebCodeGetStartedInput; }
}

/**
 * The page loaded again with these parameters, the pod's kept: how WebCode opens a project from its URL. In place of this
 * page (replace): iOS's Safari keeps a page it leaves in its back-forward cache, frozen with its pod open, and the next
 * page of the same pod could not open it.
 */
function reloadWith(params: Record<string, string>): void {
	const url = new URL(mainWindow.location.href);
	for (const key of ['folder', 'workspace', 'ew', 'repo', 'ref', 'template', 'name']) {
		url.searchParams.delete(key);
	}
	for (const [key, value] of Object.entries(params)) {
		url.searchParams.set(key, value);
	}
	mainWindow.location.replace(url.href);
}

/** Roughly a repository's address (host, owner, name), where the page does not say (its `webcode.parseRepository`). */
function looksLikeRepository(text: string): boolean {
	return /^(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}\/[\w.-]+\/[\w.-]+(?:[/@?#].*)?$/i.test(text.trim());
}

const TEMPLATE_NAMES: Record<string, string> = { vanilla: 'Vanilla', react: 'React', vue: 'Vue', svelte: 'Svelte', preact: 'Preact', solid: 'Solid', lit: 'Lit', qwik: 'Qwik' };

/** A link of the page: an icon (a codicon) and its text, run on a click. */
function actionLink(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, text: string, run: () => unknown): HTMLElement {
	const a = append(append(parent, $('div.action')), $('a', { href: '#', role: 'button' }));
	append(a, $('span' + ThemeIcon.asCSSSelector(icon)));
	append(a, $('span', undefined, text));
	store.add(addDisposableListener(a, EventType.CLICK, e => {
		e.preventDefault();
		run();
	}));
	return a;
}

/**
 * WebCode's start page, laid out as VS Code's Welcome: Start and Recent on the left, Import and Templates on the right.
 * What WebCode is, where the code runs and its limitations are on the Get Started page.
 */
class WebCodeWelcomePage extends EditorPane {
	static readonly ID = 'workbench.editor.webcodeWelcome';

	private root!: HTMLElement;
	private readonly content = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@ILabelService private readonly labelService: ILabelService,
		@IHostService private readonly hostService: IHostService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IWebCodeService private readonly webCodeService: IWebCodeService,
		@IProductService private readonly productService: IProductService,
	) {
		super(WebCodeWelcomePage.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.webcode-welcome'));
		this.root.tabIndex = 0;
	}

	override async setInput(input: WebCodeWelcomeInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render();
	}

	private render(): void {
		this.content.clear();
		clearNode(this.root);
		const page = append(this.root, $('.page'));
		const header = append(page, $('.header'));
		const title = append(header, $('h1', undefined, 'WebCode'));
		append(title, $('span.badge', undefined, localize('webcode.welcome.preview', "Preview")));
		// A pod without Linux (webcode.pod.linux off, ?linux=0) says so.
		const linux = this.webCodeService.options?.linux !== false;
		append(header, $('.tagline', undefined, linux
			? localize('webcode.welcome.tagline', "VS Code in your browser. Your code runs in a Linux pod in this page: no server.")
			: localize('webcode.welcome.taglineNoLinux', "VS Code in your browser. Your code runs in a pod in this page, without Linux: no server.")));

		const columns = append(page, $('.columns'));
		const left = append(columns, $('.column'));
		const right = append(columns, $('.column'));

		// Start.
		const start = append(left, $('section.start'));
		append(start, $('h2', undefined, localize('webcode.welcome.start', "Start")));
		actionLink(start, this.content, Codicon.repo, localize('webcode.welcome.openRepository', "Open Repository..."), () => this.openRepository());
		actionLink(start, this.content, Codicon.newFolder, localize('webcode.welcome.newFolder', "New Folder..."), () => this.newFolder());
		actionLink(start, this.content, Codicon.folderOpened, localize('webcode.welcome.openFolder', "Open Folder..."), () => this.commandService.executeCommand('workbench.action.files.openFolder'));

		// Recent projects.
		const recentSection = append(left, $('section.recent'));
		append(recentSection, $('h2', undefined, localize('webcode.welcome.recent', "Recent")));
		const recent = append(recentSection, $('.entries'));
		this.workspacesService.getRecentlyOpened().then(({ workspaces }) => {
			const folders = workspaces.filter(isRecentFolder).slice(0, 6);
			if (!folders.length) {
				append(recent, $('.empty', undefined, localize('webcode.welcome.noRecent', "No projects yet.")));
			}
			for (const folder of folders) {
				const row = append(recent, $('.entry'));
				const link = append(row, $('a', { href: '#' }, folder.label ?? basename(folder.folderUri)));
				append(row, $('span.detail', undefined, this.labelService.getWorkspaceLabel(folder.folderUri, { verbose: Verbosity.LONG })));
				this.content.add(addDisposableListener(link, EventType.CLICK, e => {
					e.preventDefault();
					this.hostService.openWindow([{ folderUri: folder.folderUri }], { remoteAuthority: folder.remoteAuthority || null });
				}));
			}
			if (folders.length) {
				const more = append(append(recent, $('.entry.more')), $('a', { href: '#' }, localize('webcode.welcome.more', "More...")));
				this.content.add(addDisposableListener(more, EventType.CLICK, e => {
					e.preventDefault();
					this.commandService.executeCommand('workbench.action.openRecent');
				}));
			}
		});

		// Import.
		const imports = append(right, $('section.import'));
		append(imports, $('h2', undefined, localize('webcode.welcome.import', "Import")));
		actionLink(imports, this.content, Codicon.fileZip, localize('webcode.welcome.importZip', "Import Zip..."), () => this.commandService.executeCommand('webcode.importZip'));
		actionLink(imports, this.content, Codicon.cloudUpload, localize('webcode.welcome.importFolder', "Import Local Folder..."), () => this.commandService.executeCommand('webcode.importLocalFolder'));

		// Templates: Vite's, each with its framework's logo (as the template has it, media/templates/README.md).
		const templates = append(right, $('section.templates'));
		const heading = append(templates, $('.heading'));
		append(heading, $('h2', undefined, localize('webcode.welcome.templates', "New from Template")));
		const tsRow = append(heading, $('label.typescript'));
		const ts = append(tsRow, $<HTMLInputElement>('input', { type: 'checkbox' }));
		ts.checked = true;
		append(tsRow, $('span', undefined, 'TypeScript'));
		const cards = append(templates, $('.cards'));
		for (const template of VITE_TEMPLATES.filter(t => !t.endsWith('-ts'))) {
			const card = append(cards, $('button.template', { type: 'button', title: 'Vite + ' + (TEMPLATE_NAMES[template] ?? template) }));
			append(card, $(`span.logo.${template}`));
			append(card, $('span.name', undefined, TEMPLATE_NAMES[template] ?? template));
			this.content.add(addDisposableListener(card, EventType.CLICK, () => reloadWith({ template: 'vite-' + template + (ts.checked ? '-ts' : '') })));
		}
		// (vanilla's logo is its language's)
		const language = () => cards.classList.toggle('javascript', !ts.checked);
		this.content.add(addDisposableListener(ts, EventType.CHANGE, language));
		language();

		// Show on startup; WebCode's version, VS Code's, Get Started, the release notes.
		const footer = append(page, $('.footer'));
		const show = append(footer, $('label.startup'));
		const box = append(show, $<HTMLInputElement>('input', { type: 'checkbox' }));
		box.checked = this.configurationService.getValue<boolean>(SHOW_ON_STARTUP) !== false;
		append(show, $('span', undefined, localize('webcode.welcome.showOnStartup', "Show this page on startup")));
		this.content.add(addDisposableListener(box, EventType.CHANGE, () => this.configurationService.updateValue(SHOW_ON_STARTUP, box.checked)));
		const about = append(footer, $('.about'));
		const version = this.productService.webcodeVersion;
		append(about, $('span', undefined, localize('webcode.welcome.version', "WebCode {0} (preview) · VS Code {1}", version ?? '-', this.productService.version)));
		const link = (text: string, href?: string, run?: () => unknown) => {
			append(about, $('span', undefined, ' · '));
			const a = append(about, $('a', href ? { href, target: '_blank', rel: 'noopener' } : { href: '#' }, text));
			if (run) {
				this.content.add(addDisposableListener(a, EventType.CLICK, e => {
					e.preventDefault();
					run();
				}));
			}
		};
		link(localize('webcode.welcome.getStarted', "Get Started and Known Limitations"), undefined, () => this.commandService.executeCommand('webcode.getStarted'));
		if (version) {
			link(localize('webcode.welcome.releaseNotes', "Release notes"), 'https://github.com/webpodjs/webcode/releases/tag/v' + version);
		}
		if (this.productService.reportIssueUrl) {
			link(localize('webcode.welcome.reportIssue', "Report an issue"), this.productService.reportIssueUrl);
		}
	}

	/** A repository's address, as ?repo= takes it (the page's own parser, webcode.parseRepository), and the page loads again with it. */
	private async openRepository(): Promise<void> {
		const parse = (text: string) => this.commandService.executeCommand<boolean>('webcode.parseRepository', text.trim()).catch(() => looksLikeRepository(text));
		const text = await this.quickInputService.input({
			title: localize('webcode.welcome.openRepositoryTitle', "Open Repository"),
			placeHolder: localize('webcode.welcome.repositoryPlaceholder', "Paste a GitHub repository's address, e.g. github.com/vitejs/vite"),
			prompt: localize('webcode.welcome.repositoryHint', "GitLab too, a branch or a folder (…/tree/<branch>/<folder>). Cloned into /workspace, opened in Restricted Mode."),
			ignoreFocusLost: true,
			validateInput: async value => !value.trim() || await parse(value) ? undefined : localize('webcode.welcome.notRepository', "This is not a repository's address: a host, an owner and a name, as github.com/owner/name."),
		});
		if (text?.trim() && await parse(text)) {
			reloadWith({ repo: text.trim() });
		}
	}

	private async newFolder(): Promise<void> {
		const name = await this.quickInputService.input({
			prompt: localize('webcode.welcome.newFolderPrompt', "The new folder's name, in /workspace"),
			validateInput: async value => /^[\w.-]+$/.test(value) && value !== '.' && value !== '..' ? undefined : localize('webcode.welcome.newFolderInvalid', "Letters, digits, '.', '_' and '-'."),
		});
		const pod = this.webCodeService.pod;
		if (!name || !pod) {
			return;
		}
		await (await pod).fs.mkdir('/workspace/' + name, { recursive: true });
		reloadWith({ folder: '/workspace/' + name });
	}

	layout(_dimension: Dimension): void { }

	override focus(): void {
		super.focus();
		this.root.focus();
	}
}

/**
 * What WebCode is, where the code runs, Restricted Mode, where the data is, the known limitations and the appearance, as
 * steps (VS Code's walkthroughs' layout: the steps on the left, the chosen one's text on the right; one column on a narrow
 * screen, every step's text in it). Opened by itself once, at the first start (GET_STARTED_SHOWN).
 */
class WebCodeGetStartedPage extends EditorPane {
	static readonly ID = 'workbench.editor.webcodeGetStarted';

	private root!: HTMLElement;
	private readonly content = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IWebCodeService private readonly webCodeService: IWebCodeService,
	) {
		super(WebCodeGetStartedPage.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.webcode-welcome.webcode-get-started'));
		this.root.tabIndex = 0;
	}

	override async setInput(input: WebCodeGetStartedInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render();
	}

	private render(): void {
		this.content.clear();
		clearNode(this.root);
		const page = append(this.root, $('.page'));
		const header = append(page, $('.header'));
		append(header, $('h1', undefined, localize('webcode.getStarted.title', "Get Started with WebCode")));
		const linux = this.webCodeService.options?.linux !== false;
		append(header, $('.tagline', undefined, localize('webcode.getStarted.tagline', "What WebCode is, where your code and your data are, and what does not work yet.")));
		const host = mainWindow.location.host;
		const sameSite = (mainWindow as { webcodeExecSameSite?: unknown }).webcodeExecSameSite === true;
		const steps: { id: string; icon: ThemeIcon; title: string; text: string[]; list?: string[]; warning?: string; actions?: { text: string; run: () => unknown }[] }[] = [
			{
				id: 'what', icon: Codicon.vm, title: localize('webcode.welcome.whatTitle', "What this is"),
				text: [linux
					? localize('webcode.welcome.what', "VS Code for the Web with a Linux environment that runs in the browser (a WebPod pod): terminals, Node, git and extensions run in it.")
					: localize('webcode.welcome.whatNoLinux', "VS Code for the Web with an environment that runs in the browser without Linux (a WebPod pod): terminals, Node, npm, git and extensions run in it; programs that need Linux do not. The setting webcode.pod.linux boots Linux in the pod.")],
			},
			{
				id: 'where', icon: Codicon.play, title: localize('webcode.welcome.whereTitle', "Where your code runs"),
				text: [localize('webcode.welcome.where', "In this browser tab. Servers you start open on preview origins of their own, which cannot reach WebCode's storage.")],
			},
			{
				id: 'trust', icon: Codicon.shield, title: localize('webcode.welcome.trustTitle', "Restricted Mode"),
				text: [localize('webcode.welcome.trust', "A folder opens in Restricted Mode: WebCode runs none of its code (tasks, debugging, git, extensions that need trust) until you trust it, from Restricted Mode in the status bar or Manage in the banner. A terminal asks first.")],
			},
			{
				id: 'data', icon: Codicon.database, title: localize('webcode.welcome.dataTitle', "Where your data is"),
				text: [
					localize('webcode.welcome.data', "In this site's browser storage, one store a pod. WebCode has no server that keeps your projects; git and the extension gallery go through WebCode's proxies, which keep nothing."),
					localize('webcode.welcome.clear', "Delete a project's folder in the Explorer, or clear {0}'s data in the browser's site settings (every pod at once).", host),
				],
				// The page started the pod in WebCode's own site's execution origin (the page sets it, from its setting).
				warning: sameSite ? localize('webcode.welcome.sameSite', "This pod runs in an execution origin on WebCode's own site: the code that runs in it (npm packages, extensions) is on the same site as WebCode, so storage and cookies are less isolated from it; it can set cookies for {0}. WebCode itself uses no cookies.", host) : undefined,
				actions: [{ text: localize('webcode.getStarted.managePods', "Manage Pods..."), run: () => this.commandService.executeCommand('webcode.pods.manage') }],
			},
			{
				id: 'limitations', icon: Codicon.warning, title: localize('webcode.getStarted.limitationsTitle', "Known limitations"),
				text: [localize('webcode.welcome.previewNotice', "WebCode is a public preview: some things work differently from VS Code on the desktop, and some do not work yet:")],
				list: [
					localize('webcode.welcome.limitDebug', "The programs you debug run in the pod, in this tab, not on your computer; debugging a browser (Chrome, Edge) is not supported."),
					localize('webcode.welcome.limitPython', "No Pylance (it is not on Open VSX): Python's language features come from basedpyright or ty."),
					localize('webcode.welcome.limitGallery', "Extensions come from Open VSX only, not from the Visual Studio Marketplace; some do not work in the pod yet."),
					localize('webcode.welcome.limitSearch', "Full-text search is slow in large repositories (tens of thousands of files)."),
					localize('webcode.welcome.limitCrash', "A file written in the last tenth of a second or so before the tab closes or crashes can be lost."),
					localize('webcode.welcome.limitPhone', "Phones and tablets have a layout of their own, not yet verified on real devices."),
					localize('webcode.welcome.limitSameSite', "Pods run in an execution origin on another site than WebCode's; in Safari and on iPhone and iPad, whose tracking prevention clears such a site's data, in the one on WebCode's own site."),
					localize('webcode.welcome.limitFrames', "Safari may clear the data of webpodjs.com, where WebCode's webviews and extension host run: nothing of yours is kept there, and they set themselves up again within seconds."),
				],
			},
			{
				id: 'appearance', icon: Codicon.paintcan, title: localize('webcode.getStarted.appearanceTitle', "Appearance and settings"),
				text: [localize('webcode.getStarted.appearance', "WebCode has VS Code's color themes, Dark Modern by default, and its settings; WebCode's own are under webcode (whether pods boot Linux, this start page).")],
				actions: [
					{ text: localize('webcode.getStarted.theme', "Choose a Color Theme..."), run: () => this.commandService.executeCommand('workbench.action.selectTheme') },
					{ text: localize('webcode.getStarted.settings', "WebCode's Settings"), run: () => this.commandService.executeCommand('workbench.action.openSettings', 'webcode.') },
				],
			},
		];

		const body = append(page, $('.steps'));
		const nav = append(body, $('.nav', { role: 'tablist' }));
		const detail = append(body, $('.detail'));
		const tabs: HTMLElement[] = [], sections: HTMLElement[] = [];
		const select = (i: number) => {
			tabs.forEach((t, j) => { t.classList.toggle('selected', i === j); t.setAttribute('aria-selected', String(i === j)); });
			sections.forEach((s, j) => s.classList.toggle('selected', i === j));
		};
		steps.forEach((step, i) => {
			const tab = append(nav, $('button.step', { type: 'button', role: 'tab' }));
			append(tab, $('span' + ThemeIcon.asCSSSelector(step.icon)));
			append(tab, $('span', undefined, step.title));
			this.content.add(addDisposableListener(tab, EventType.CLICK, () => select(i)));
			tabs.push(tab);
			const section = append(detail, $('section', { role: 'tabpanel' }));
			const h2 = append(section, $('h2'));
			append(h2, $('span' + ThemeIcon.asCSSSelector(step.icon)));
			append(h2, $('span', undefined, step.title));
			for (const text of step.text) {
				append(section, $('p', undefined, text));
			}
			if (step.list) {
				const ul = append(section, $('ul'));
				for (const text of step.list) {
					append(ul, $('li', undefined, text));
				}
			}
			if (step.warning) {
				append(section, $('p.warning', undefined, step.warning));
			}
			const buttons = append(section, $(step.actions?.length || i + 1 === steps.length ? '.buttons' : '.buttons.next-only'));
			for (const action of step.actions ?? []) {
				const b = append(buttons, $('button.secondary', { type: 'button' }, action.text));
				this.content.add(addDisposableListener(b, EventType.CLICK, () => action.run()));
			}
			const next = i + 1 < steps.length
				? append(buttons, $('button.primary.next', { type: 'button' }, localize('webcode.getStarted.next', "Next")))
				: append(buttons, $('button.primary.done', { type: 'button' }, localize('webcode.getStarted.done', "Open the Start Page")));
			this.content.add(addDisposableListener(next, EventType.CLICK, () => i + 1 < steps.length ? select(i + 1) : this.commandService.executeCommand('webcode.welcome')));
			sections.push(section);
		});
		select(0);
	}

	layout(_dimension: Dimension): void { }

	override focus(): void {
		super.focus();
		this.root.focus();
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(WebCodeWelcomePage, WebCodeWelcomePage.ID, localize('webcode.welcome.title', "WebCode")),
	[new SyncDescriptor(WebCodeWelcomeInput)],
);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(WebCodeGetStartedPage, WebCodeGetStartedPage.ID, localize('webcode.getStarted.tab', "Get Started with WebCode")),
	[new SyncDescriptor(WebCodeGetStartedInput)],
);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'webcode',
	properties: {
		[SHOW_ON_STARTUP]: {
			type: 'boolean',
			default: true,
			description: localize('webcode.welcome.showOnStartupSetting', "Show WebCode's start page when the window opens without a project from its address (?folder=, ?repo=, ?template=) and without editors."),
		},
	},
});
// WebCode's page in place of VS Code's Welcome at startup (Help > Welcome still opens it).
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{ overrides: { 'workbench.startupEditor': 'none' } }]);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'webcode.welcome',
			title: localize2('webcode.welcome.command', "WebCode: Start Page"),
			f1: true,
			menu: { id: MenuId.MenubarHelpMenu, group: '1_welcome', order: 0 },
		});
	}
	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(IEditorService).openEditor(accessor.get(IInstantiationService).createInstance(WebCodeWelcomeInput), { pinned: false });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'webcode.getStarted',
			title: localize2('webcode.getStarted.command', "WebCode: Get Started"),
			f1: true,
			menu: { id: MenuId.MenubarHelpMenu, group: '1_welcome', order: 1 },
		});
	}
	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(IEditorService).openEditor(accessor.get(IInstantiationService).createInstance(WebCodeGetStartedInput), { pinned: false });
	}
});

/**
 * Opens a page once the window is restored, without a project from the page's address, without an editor, not on a
 * reload (as upstream's Welcome): Get Started the first time, the start page after it. A first start with a project from
 * the address (a link to a repository) offers Get Started in a notification instead. Not in an embed.
 */
class WebCodeWelcomeStartup implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.webcodeWelcomeStartup';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService editorService: IEditorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IStorageService storageService: IStorageService,
		@INotificationService notificationService: INotificationService,
		@ICommandService commandService: ICommandService,
		@IWebCodeService webCodeService: IWebCodeService,
	) {
		if (webCodeService.options?.embed) {
			return;
		}
		const params = new URL(mainWindow.location.href).searchParams;
		const fromAddress = ['folder', 'workspace', 'repo', 'template'].some(p => params.has(p));
		// A reload keeps what the window had: an editor restored a moment later (a webview's) is not replaced by this page.
		const quiet = fromAddress || lifecycleService.startupKind === StartupKind.ReloadedWindow || !!editorService.activeEditor;
		if (!storageService.getBoolean(GET_STARTED_SHOWN, StorageScope.APPLICATION, false)) {
			storageService.store(GET_STARTED_SHOWN, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
			// At once, not at the storage's next flush: a page left or loaded again right away would show it again.
			void storageService.flush();
			if (!quiet) {
				editorService.openEditor(instantiationService.createInstance(WebCodeGetStartedInput), { pinned: false });
			} else {
				notificationService.prompt(Severity.Info, localize('webcode.getStarted.notification', "New to WebCode? Get Started says where your code runs, where your data is and what does not work yet."), [
					{ label: localize('webcode.getStarted.open', "Get Started"), run: () => commandService.executeCommand('webcode.getStarted') },
				]);
			}
			return;
		}
		if (quiet || configurationService.getValue<boolean>(SHOW_ON_STARTUP) === false) {
			return;
		}
		editorService.openEditor(instantiationService.createInstance(WebCodeWelcomeInput), { pinned: false });
	}
}

registerWorkbenchContribution2(WebCodeWelcomeStartup.ID, WebCodeWelcomeStartup, WorkbenchPhase.AfterRestored);
