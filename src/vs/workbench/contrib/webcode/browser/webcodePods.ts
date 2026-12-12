/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { windowOpenNoOpener } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputButton, IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { getWebCodeOptions, IWebCodeOptions, IWebCodePodInfo, IWebCodePods, IWebCodeSharedTool } from '../../../services/webcode/common/webcodeOptions.js';

// The pods this browser keeps where WebCode's pods run (WebPod's Pod.listStorage and Pod.deleteStorage, through the
// page: IWebCodeOptions.pods): Manage Pods lists them, opens one in a tab of its own, makes a new one and deletes one;
// Delete This Pod's Local Data deletes this tab's. Not in an embed (the page gives no pods there). With WebPod 0.6 it
// lists the tool packages the pods share too (Pod.listSharedStorage: each kept once for every pod), and deletes those no
// pod uses (a pod downloads one again when it next runs a command of it).

const HasPods = new RawContextKey<boolean>('webcode.podStorage', false);

/** A pod's name the page takes in `?pod=` (part of the pod's storage and its remote authority). */
const POD_NAME = /^[\w.-]{1,40}$/;

function webcodeOf(accessor: ServicesAccessor): { readonly options: IWebCodeOptions; readonly pods: IWebCodePods } | undefined {
	const options = getWebCodeOptions(accessor.get(IBrowserWorkbenchEnvironmentService).options);
	return options?.pods ? { options, pods: options.pods } : undefined;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isBusy(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === 'EBUSY';
}

/** Asks before a pod's files go: nothing brings them back. */
async function confirmDelete(dialogService: IDialogService, id: string, current: boolean): Promise<boolean> {
	const { confirmed } = await dialogService.confirm({
		type: 'warning',
		message: current
			? localize('webcode.pods.deleteThisMessage', "Delete the local data of this pod, {0}?", id)
			: localize('webcode.pods.deleteMessage', "Delete the local data of pod {0}?", id),
		detail: localize('webcode.pods.deleteDetail', "Its /workspace, its home folder (settings, extensions, tools) and everything else in it are deleted from this browser, and cannot be brought back. Push your work to a remote or download it as a zip first.") + (current ? '\n\n' + localize('webcode.pods.deleteThisDetail', "The page then loads again, with the pod empty.") : ''),
		primaryButton: localize({ key: 'webcode.pods.deleteButton', comment: ['&& denotes a mnemonic'] }, "&&Delete"),
	});
	return confirmed;
}

/** (its services taken while the command runs: an accessor is not valid after it) */
async function deleteThis({ dialogService, progressService, notificationService }: { readonly dialogService: IDialogService; readonly progressService: IProgressService; readonly notificationService: INotificationService }, webcode: { readonly options: IWebCodeOptions; readonly pods: IWebCodePods }): Promise<void> {
	if (!await confirmDelete(dialogService, webcode.options.podId, true)) {
		return;
	}
	try {
		await progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.pods.deleting', "Deleting the local data of pod {0}...", webcode.options.podId) }, () => webcode.pods.deleteThis());
	} catch (error) {
		notificationService.error(localize('webcode.pods.deleteFailed', "The local data of pod {0} was not deleted: {1}", webcode.options.podId, errorText(error)));
	}
}

registerAction2(class DeleteThisPod extends Action2 {
	constructor() {
		super({
			id: 'webcode.pods.deleteThis',
			title: localize2('webcode.pods.deleteThis', "Delete This Pod's Local Data..."),
			category: localize2('webcode.category', "WebCode"),
			f1: true,
			precondition: HasPods,
			menu: { id: MenuId.StatusBarRemoteIndicatorMenu, group: 'remote_10_webpod_pods', order: 2, when: HasPods },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const webcode = webcodeOf(accessor);
		if (webcode) {
			await deleteThis({ dialogService: accessor.get(IDialogService), progressService: accessor.get(IProgressService), notificationService: accessor.get(INotificationService) }, webcode);
		}
	}
});

interface IPodItem extends IQuickPickItem {
	readonly pod?: IWebCodePodInfo;
	readonly create?: true;
	readonly shared?: readonly IWebCodeSharedTool[];
}

interface IToolItem extends IQuickPickItem {
	readonly tool?: IWebCodeSharedTool;
	readonly unused?: true;
}

/** The services the shared tools' pickers use, taken while the command runs (an accessor is not valid after it). */
interface IToolServices {
	readonly quickInputService: IQuickInputService;
	readonly dialogService: IDialogService;
	readonly notificationService: INotificationService;
}

/** Deletes shared tool packages (true: every one no pod uses), after asking; says what went. */
async function deleteSharedTools({ dialogService, notificationService }: IToolServices, pods: IWebCodePods, tools: readonly IWebCodeSharedTool[] | true): Promise<void> {
	if (!pods.deleteSharedTools) {
		return;
	}
	const { confirmed } = await dialogService.confirm({
		type: 'warning',
		message: tools === true
			? localize('webcode.pods.deleteToolsMessage', "Delete the shared tool packages that no pod uses?")
			: localize('webcode.pods.deleteToolMessage', "Delete the shared tool package {0}?", tools.map(t => t.name + ' ' + t.version).join(', ')),
		detail: localize('webcode.pods.deleteToolsDetail', "The pods in this browser share each tool package (git, ripgrep, Python, ...). A pod downloads one again the next time it runs a command of it."),
		primaryButton: localize({ key: 'webcode.pods.deleteButton', comment: ['&& denotes a mnemonic'] }, "&&Delete"),
	});
	if (!confirmed) {
		return;
	}
	try {
		const r = await pods.deleteSharedTools(tools === true ? true : tools.map(t => t.integrity));
		notificationService.info(r.inUse.length
			? localize('webcode.pods.toolsDeletedInUse', "{0} shared tool packages were deleted; {1} in use were kept.", r.removed.length, r.inUse.length)
			: localize('webcode.pods.toolsDeleted', "{0} shared tool packages were deleted.", r.removed.length));
	} catch (error) {
		notificationService.error(localize('webcode.pods.toolsDeleteFailed', "The shared tool packages were not deleted: {0}", errorText(error)));
	}
}

/** The shared tool packages, each with its size and whether a pod uses it; deletes one, or every unused one. */
async function manageSharedTools(services: IToolServices, pods: IWebCodePods, tools: readonly IWebCodeSharedTool[]): Promise<void> {
	const { quickInputService } = services;
	const remove: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.trash), tooltip: localize('webcode.pods.deleteTool', "Delete...") };
	const unused = tools.filter(t => !t.inUse);
	const items: (IToolItem | IQuickPickSeparator)[] = [
		...(unused.length ? [{ label: localize('webcode.pods.deleteUnused', "Delete Unused Tool Packages..."), description: ByteSize.formatSize(unused.reduce((n, t) => n + t.bytes, 0)), iconClass: ThemeIcon.asClassName(Codicon.trash), unused: true as const }, { type: 'separator' as const }] : []),
		...[...tools].sort((a, b) => b.bytes - a.bytes).map(tool => ({
			tool,
			label: tool.name + ' ' + tool.version,
			description: [ByteSize.formatSize(tool.bytes), tool.inUse ? localize('webcode.pods.toolInUse', "in use") : tool.lastUsed ? localize('webcode.pods.toolLastUsed', "last used {0}", new Date(tool.lastUsed).toLocaleDateString()) : undefined].filter(Boolean).join(' · '),
			buttons: tool.inUse ? [] : [remove],
		})),
	];
	const picked = await new Promise<{ tool?: IWebCodeSharedTool; unused?: true } | undefined>(resolve => {
		const picker = quickInputService.createQuickPick<IToolItem>({ useSeparators: true });
		picker.title = localize('webcode.pods.toolsTitle', "Shared Tool Packages");
		picker.placeholder = localize('webcode.pods.toolsPlaceholder', "The tool packages the pods in this browser share");
		picker.items = items;
		let result: { tool?: IWebCodeSharedTool; unused?: true } | undefined;
		picker.onDidAccept(() => { const item = picker.selectedItems[0]; if (item?.unused) { result = { unused: true }; } picker.hide(); });
		picker.onDidTriggerItemButton(({ item }) => { if (item.tool) { result = { tool: item.tool }; } picker.hide(); });
		picker.onDidHide(() => { picker.dispose(); resolve(result); });
		picker.show();
	});
	if (picked?.unused) {
		await deleteSharedTools(services, pods, true);
	} else if (picked?.tool) {
		await deleteSharedTools(services, pods, [picked.tool]);
	}
}

registerAction2(class ManagePods extends Action2 {
	constructor() {
		super({
			id: 'webcode.pods.manage',
			title: localize2('webcode.pods.manage', "Manage Pods..."),
			category: localize2('webcode.category', "WebCode"),
			f1: true,
			precondition: HasPods,
			menu: { id: MenuId.StatusBarRemoteIndicatorMenu, group: 'remote_10_webpod_pods', order: 1, when: HasPods },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const webcode = webcodeOf(accessor);
		if (!webcode) {
			return;
		}
		const { options, pods } = webcode;
		const quickInputService = accessor.get(IQuickInputService);
		const dialogService = accessor.get(IDialogService);
		const notificationService = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);
		const open: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.linkExternal), tooltip: localize('webcode.pods.open', "Open in a New Tab") };
		const remove: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.trash), tooltip: localize('webcode.pods.delete', "Delete Local Data...") };
		const openPod = (id: string) => windowOpenNoOpener(pods.urlOf(id));

		const picker = quickInputService.createQuickPick<IPodItem>({ useSeparators: true });
		picker.title = localize('webcode.pods.title', "Pods in This Browser");
		picker.placeholder = localize('webcode.pods.placeholder', "Open a pod in a new tab, or delete one's local data");
		picker.matchOnDescription = true;
		const load = async () => {
			picker.busy = true;
			try {
				const list = (await pods.list()).filter(p => !p.id.startsWith('embed-'));
				if (!list.some(p => p.id === options.podId)) {
					list.unshift({ id: options.podId, inUse: true });
				}
				const shared = pods.sharedTools ? await pods.sharedTools().catch(() => []) : [];
				const items: (IPodItem | IQuickPickSeparator)[] = [{ label: localize('webcode.pods.new', "New Pod..."), iconClass: ThemeIcon.asClassName(Codicon.add), create: true }, { type: 'separator' }];
				for (const pod of list) {
					const current = pod.id === options.podId;
					const where = current ? localize('webcode.pods.thisTab', "this tab") : pod.inUse ? localize('webcode.pods.otherTab', "open in another tab") : undefined;
					items.push({
						pod,
						label: pod.id,
						iconClass: ThemeIcon.asClassName(current ? Codicon.check : Codicon.vm),
						description: [pod.bytes !== undefined ? ByteSize.formatSize(pod.bytes) : undefined, where].filter(Boolean).join(' · '),
						buttons: current ? [remove] : pod.inUse ? [open] : [open, remove],
					});
				}
				if (shared.length) {
					items.push({ type: 'separator', label: localize('webcode.pods.sharedSeparator', "shared by the pods") }, {
						shared,
						label: localize('webcode.pods.sharedTools', "Shared Tool Packages"),
						iconClass: ThemeIcon.asClassName(Codicon.tools),
						description: localize('webcode.pods.sharedToolsDescription', "{0} packages · {1}", shared.length, ByteSize.formatSize(shared.reduce((n, t) => n + t.bytes, 0))),
					});
				}
				picker.items = items;
			} catch (error) {
				picker.hide();
				notificationService.error(localize('webcode.pods.listFailed', "The pods could not be listed: {0}", errorText(error)));
			} finally {
				picker.busy = false;
			}
		};
		const disposables = [
			picker.onDidAccept(async () => {
				const item = picker.selectedItems[0];
				picker.hide();
				if (item?.create) {
					const name = await quickInputService.input({
						title: localize('webcode.pods.newTitle', "New Pod"),
						prompt: localize('webcode.pods.newPrompt', "The new pod's name: it opens in a new tab."),
						validateInput: async value => !POD_NAME.test(value) ? localize('webcode.pods.newInvalid', "Letters, digits, '.', '_' and '-', at most 40.") : undefined,
					});
					if (name) {
						openPod(name);
					}
				} else if (item?.shared) {
					await manageSharedTools({ quickInputService, dialogService, notificationService }, pods, item.shared);
				} else if (item?.pod && item.pod.id !== options.podId) {
					openPod(item.pod.id);
				}
			}),
			picker.onDidTriggerItemButton(async ({ item, button }) => {
				if (!item.pod) {
					return;
				}
				if (button === open) {
					openPod(item.pod.id);
					return;
				}
				if (item.pod.id === options.podId) {
					picker.hide();
					await deleteThis({ dialogService, progressService, notificationService }, webcode);
					return;
				}
				picker.hide();
				if (!await confirmDelete(dialogService, item.pod.id, false)) {
					return;
				}
				try {
					await pods.delete(item.pod.id);
					notificationService.info(localize('webcode.pods.deleted', "The local data of pod {0} was deleted.", item.pod.id));
				} catch (error) {
					notificationService.error(isBusy(error)
						? localize('webcode.pods.busy', "Pod {0} is open in another tab: close it there first.", item.pod.id)
						: localize('webcode.pods.deleteFailed', "The local data of pod {0} was not deleted: {1}", item.pod.id, errorText(error)));
				}
			}),
		];
		picker.onDidHide(() => {
			for (const d of disposables) {
				d.dispose();
			}
			picker.dispose();
		});
		picker.show();
		await load();
	}
});

/** Makes the commands available where the page gives the pods' storage. */
class WebCodePodsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodePods';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		HasPods.bindTo(contextKeyService).set(!!getWebCodeOptions(environmentService.options)?.pods);
	}
}

registerWorkbenchContribution2(WebCodePodsContribution.ID, WebCodePodsContribution, WorkbenchPhase.BlockRestore);
