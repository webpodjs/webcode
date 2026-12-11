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
import { getWebCodeOptions, IWebCodeOptions, IWebCodePodInfo, IWebCodePods } from '../../../services/webcode/common/webcodeOptions.js';

// The pods this browser keeps where WebCode's pods run (WebPod's Pod.listStorage and Pod.deleteStorage, through the
// page: IWebCodeOptions.pods): Manage Pods lists them, opens one in a tab of its own, makes a new one and deletes one;
// Delete This Pod's Local Data deletes this tab's. Not in an embed (the page gives no pods there).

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

async function deleteThis(accessor: ServicesAccessor, webcode: { readonly options: IWebCodeOptions; readonly pods: IWebCodePods }): Promise<void> {
	const dialogService = accessor.get(IDialogService);
	const progressService = accessor.get(IProgressService);
	const notificationService = accessor.get(INotificationService);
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
			await deleteThis(accessor, webcode);
		}
	}
});

interface IPodItem extends IQuickPickItem {
	readonly pod?: IWebCodePodInfo;
	readonly create?: true;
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
					await deleteThis(accessor, webcode);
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
