/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/webcodeWelcome.css';
import { $, append, addDisposableListener, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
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
import { IStorageService } from '../../../../platform/storage/common/storage.js';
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

/** WebCode's start page: open a repository, a template, a recent project, an import, and where things are. */
class WebCodeWelcomePage extends EditorPane {
	static readonly ID = 'workbench.editor.webcodeWelcome';

	private root!: HTMLElement;
	private repositoryInput: HTMLInputElement | undefined;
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
		const title = append(page, $('h1', undefined, 'WebCode'));
		append(title, $('span.badge', undefined, localize('webcode.welcome.preview', "Preview")));
		// A pod without Linux (webcode.pod.linux off, ?linux=0) says so.
		const linux = this.webCodeService.options?.linux !== false;
		append(page, $('.tagline', undefined, linux
			? localize('webcode.welcome.tagline', "VS Code in your browser. Your code runs in a Linux pod in this page: no server.")
			: localize('webcode.welcome.taglineNoLinux', "VS Code in your browser. Your code runs in a pod in this page, without Linux: no server.")));

		// A public preview: what does not work (yet), as the release notes say.
		const notice = append(page, $<HTMLDetailsElement>('details.preview'));
		append(notice, $('summary', undefined, localize('webcode.welcome.previewNotice', "WebCode is a public preview: some things work differently from VS Code on the desktop, and some do not work yet. Known limitations")));
		const limitations = append(notice, $('ul'));
		for (const text of [
			localize('webcode.welcome.limitDebug', "The programs you debug run in the pod, in this tab, not on your computer; debugging a browser (Chrome, Edge) is not supported."),
			localize('webcode.welcome.limitPython', "No Pylance (it is not on Open VSX): Python's language features come from basedpyright or ty."),
			localize('webcode.welcome.limitGallery', "Extensions come from Open VSX only, not from the Visual Studio Marketplace; some do not work in the pod yet."),
			localize('webcode.welcome.limitSearch', "Full-text search is slow in large repositories (tens of thousands of files)."),
			localize('webcode.welcome.limitCrash', "A file written in the last tenth of a second or so before the tab closes or crashes can be lost."),
			localize('webcode.welcome.limitPhone', "Phones and tablets have a layout of their own, not yet verified on real devices."),
			localize('webcode.welcome.limitSameSite', "Pods run in an execution origin on another site than WebCode's; in Safari and on iPhone and iPad, whose tracking prevention clears such a site's data, in the one on WebCode's own site."),
			localize('webcode.welcome.limitFrames', "Safari may clear the data of webpodjs.com, where WebCode's webviews and extension host run: nothing of yours is kept there, and they set themselves up again within seconds."),
		]) {
			append(limitations, $('li', undefined, text));
		}
		const columns = append(page, $('.columns'));
		const left = append(columns, $('.column'));
		const right = append(columns, $('.column'));

		// Open a repository.
		append(left, $('h2', undefined, localize('webcode.welcome.openRepository', "Open a repository")));
		const form = append(left, $('form.repository'));
		const input = this.repositoryInput = append(form, $<HTMLInputElement>('input', { type: 'text', spellcheck: 'false', autocomplete: 'off' }));
		input.placeholder = localize('webcode.welcome.repositoryPlaceholder', "Paste a GitHub repository's address, e.g. github.com/vitejs/vite");
		input.setAttribute('aria-label', localize('webcode.welcome.openRepository', "Open a repository"));
		append(form, $('button', { type: 'submit' }, localize('webcode.welcome.open', "Open")));
		const hint = append(left, $('.hint', undefined, localize('webcode.welcome.repositoryHint', "GitLab too, a branch or a folder (…/tree/<branch>/<folder>). Cloned into /workspace, opened in Restricted Mode.")));
		this.content.add(addDisposableListener(form, EventType.SUBMIT, async e => {
			e.preventDefault();
			const text = input.value.trim();
			// The page's parser of ?repo= says whether it takes the text.
			const ok = await this.commandService.executeCommand<boolean>('webcode.parseRepository', text).catch(() => looksLikeRepository(text));
			if (!ok) {
				hint.textContent = localize('webcode.welcome.notRepository', "This is not a repository's address: a host, an owner and a name, as github.com/owner/name.");
				hint.classList.add('error');
				return;
			}
			reloadWith({ repo: text });
		}));

		// Templates.
		append(left, $('h2', undefined, localize('webcode.welcome.templates', "Start from a template")));
		const cards = append(left, $('.templates'));
		const tsRow = append(left, $('label.typescript'));
		const ts = append(tsRow, $<HTMLInputElement>('input', { type: 'checkbox' }));
		ts.checked = true;
		append(tsRow, $('span', undefined, 'TypeScript · Vite'));
		for (const template of VITE_TEMPLATES.filter(t => !t.endsWith('-ts'))) {
			const card = append(cards, $('button.template', { type: 'button' }));
			append(card, $(`span.swatch.${template}`));
			append(card, $('span', undefined, TEMPLATE_NAMES[template] ?? template));
			this.content.add(addDisposableListener(card, EventType.CLICK, () => reloadWith({ template: 'vite-' + template + (ts.checked ? '-ts' : '') })));
		}

		// Recent projects.
		append(right, $('h2', undefined, localize('webcode.welcome.recent', "Recent projects")));
		const recent = append(right, $('.recent'));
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
			this.link(recent, localize('webcode.welcome.more', "More..."), () => this.commandService.executeCommand('workbench.action.openRecent'));
		});

		// Import.
		append(right, $('h2', undefined, localize('webcode.welcome.import', "Import")));
		const imports = append(right, $('.links'));
		this.link(imports, localize('webcode.welcome.importZip', "Import Zip..."), () => this.commandService.executeCommand('webcode.importZip'));
		this.link(imports, localize('webcode.welcome.importFolder', "Import Local Folder..."), () => this.commandService.executeCommand('webcode.importLocalFolder'));
		this.link(imports, localize('webcode.welcome.clone', "Clone with Git..."), () => this.commandService.executeCommand('git.clone'));
		this.link(imports, localize('webcode.welcome.newFolder', "New Empty Folder..."), () => this.newFolder());

		// Where things are.
		const about = append(page, $<HTMLDetailsElement>('details.about'));
		about.open = true;
		append(about, $('summary', undefined, localize('webcode.welcome.about', "What this is, where your code runs, where your data is")));
		const host = mainWindow.location.host;
		for (const [title, text] of [
			[localize('webcode.welcome.whatTitle', "What this is"), linux
				? localize('webcode.welcome.what', "VS Code for the Web with a Linux environment that runs in the browser (a WebPod pod): terminals, Node, git and extensions run in it.")
				: localize('webcode.welcome.whatNoLinux', "VS Code for the Web with an environment that runs in the browser without Linux (a WebPod pod): terminals, Node, npm, git and extensions run in it; programs that need Linux do not. The setting webcode.pod.linux boots Linux in the pod.")],
			[localize('webcode.welcome.whereTitle', "Where your code runs"), localize('webcode.welcome.where', "In this browser tab. Servers you start open on preview origins of their own, which cannot reach WebCode's storage.")],
			[localize('webcode.welcome.trustTitle', "Restricted Mode"), localize('webcode.welcome.trust', "A folder opens in Restricted Mode: WebCode runs none of its code (tasks, debugging, git, extensions that need trust) until you trust it, from Restricted Mode in the status bar or Manage in the banner. A terminal asks first.")],
			[localize('webcode.welcome.dataTitle', "Where your data is"), localize('webcode.welcome.data', "In this site's browser storage, one store a pod. WebCode has no server that keeps your projects; git and the extension gallery go through WebCode's proxies, which keep nothing.")],
			[localize('webcode.welcome.clearTitle', "How to clear it"), localize('webcode.welcome.clear', "Delete a project's folder in the Explorer, or clear {0}'s data in the browser's site settings (every pod at once).", host)],
		]) {
			const p = append(about, $('p'));
			append(p, $('strong', undefined, title));
			append(p, $('span', undefined, ' ' + text));
		}
		// The page started the pod in WebCode's own site's execution origin (the page sets it, from its setting).
		if ((mainWindow as { webcodeExecSameSite?: unknown }).webcodeExecSameSite === true) {
			append(about, $('p.warning', undefined, localize('webcode.welcome.sameSite', "This pod runs in an execution origin on WebCode's own site: the code that runs in it (npm packages, extensions) is on the same site as WebCode, so storage and cookies are less isolated from it; it can set cookies for {0}. WebCode itself uses no cookies.", host)));
		}

		// Show on startup.
		const show = append(page, $('label.startup'));
		const box = append(show, $<HTMLInputElement>('input', { type: 'checkbox' }));
		box.checked = this.configurationService.getValue<boolean>(SHOW_ON_STARTUP) !== false;
		append(show, $('span', undefined, localize('webcode.welcome.showOnStartup', "Show this page on startup")));
		this.content.add(addDisposableListener(box, EventType.CHANGE, () => this.configurationService.updateValue(SHOW_ON_STARTUP, box.checked)));

		// WebCode's version, VS Code's, the release notes.
		const footer = append(page, $('.footer'));
		const version = this.productService.webcodeVersion;
		append(footer, $('span', undefined, localize('webcode.welcome.version', "WebCode {0} (preview) · VS Code {1}", version ?? '-', this.productService.version)));
		if (version) {
			append(footer, $('span', undefined, ' · '));
			append(footer, $('a', { href: 'https://github.com/webpodjs/webcode/releases/tag/v' + version, target: '_blank', rel: 'noopener' }, localize('webcode.welcome.releaseNotes', "Release notes")));
		}
		if (this.productService.reportIssueUrl) {
			append(footer, $('span', undefined, ' · '));
			append(footer, $('a', { href: this.productService.reportIssueUrl, target: '_blank', rel: 'noopener' }, localize('webcode.welcome.reportIssue', "Report an issue")));
		}
	}

	private link(parent: HTMLElement, text: string, run: () => unknown): void {
		const a = append(append(parent, $('div')), $('a', { href: '#' }, text));
		this.content.add(addDisposableListener(a, EventType.CLICK, e => {
			e.preventDefault();
			run();
		}));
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
		this.repositoryInput?.focus();
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(WebCodeWelcomePage, WebCodeWelcomePage.ID, localize('webcode.welcome.title', "WebCode")),
	[new SyncDescriptor(WebCodeWelcomeInput)],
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

/** Opens the start page once the window is restored: no project from the page's address, no editor, not a reload (as upstream's Welcome). */
class WebCodeWelcomeStartup implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.webcodeWelcomeStartup';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService editorService: IEditorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		const params = new URL(mainWindow.location.href).searchParams;
		const fromAddress = ['folder', 'workspace', 'repo', 'template'].some(p => params.has(p));
		// A reload keeps what the window had: an editor restored a moment later (a webview's) is not replaced by this page.
		if (fromAddress || configurationService.getValue<boolean>(SHOW_ON_STARTUP) === false || lifecycleService.startupKind === StartupKind.ReloadedWindow || editorService.activeEditor) {
			return;
		}
		editorService.openEditor(instantiationService.createInstance(WebCodeWelcomeInput), { pinned: false });
	}
}

registerWorkbenchContribution2(WebCodeWelcomeStartup.ID, WebCodeWelcomeStartup, WorkbenchPhase.AfterRestored);
