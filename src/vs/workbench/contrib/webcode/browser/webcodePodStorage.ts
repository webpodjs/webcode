/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fromNow } from '../../../../base/common/date.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService, IPromptChoice, Severity } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { getWebCodeOptions, IWebCodePodStorage, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';

const SHOW = 'webcode.podStorage.show';

/** Why a part of the pod is not kept, and what the user can do (WebPod's FsEphemeral reasons). */
function reason(why: string): { readonly text: string; readonly reload: boolean } {
	switch (why) {
		case 'locked': return { text: localize('webcode.podStorage.locked', "another tab or window of this pod holds its storage. Close the pod's other tabs, then reload this one."), reload: true };
		case 'no-opfs': return { text: localize('webcode.podStorage.noOpfs', "the browser gives this page no file storage (a private window, or the site's storage blocked or cleared). Download your work before you close the tab; in a normal window it is kept."), reload: false };
		case 'stalled': return { text: localize('webcode.podStorage.stalled', "the browser's storage for this site did not answer. Reload; if it happens again, download your work, then clear this site's data."), reload: true };
		default: return { text: localize('webcode.podStorage.memory', "the browser's storage for this site is not available to it ({0}). Download your work before you close the tab.", why), reload: false };
	}
}

/**
 * Tells the user when this tab's pod keeps something only in memory (options.webcode.storage, from WebPod's
 * pod.backend.storage: web/src/podStorage.ts): /workspace (`workspace`, but `shared`: another tab of the pod holds it
 * and serves it), or the rest of the pod's files, its tools and WebCode's settings in it (`data`). A status bar entry
 * stays; a notification says why and what to do, with Download as Zip of /workspace and, where it helps, Reload.
 */
class WebCodePodStorageContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodePodStorage';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options?.storage) {
			return;
		}
		const workspace = URI.from({ scheme: 'vscode-remote', authority: webPodAuthority(options.podId), path: '/workspace' });
		options.storage.then(storage => {
			if (storage && !this._store.isDisposed) {
				this.show(storage, workspace);
			}
		}, () => { });
	}

	private show(storage: IWebCodePodStorage, workspace: URI): void {
		// Asked for (an embed's temporary pod): nothing to tell.
		if (storage.ephemeral) {
			return;
		}
		if (storage.lost) {
			this.showDeleted(storage.lost);
		}
		const lost = storage.workspace && storage.workspace !== 'shared' ? 'workspace' : storage.data ? 'data' : undefined;
		if (!lost) {
			return;
		}
		const why = reason(lost === 'workspace' ? storage.workspace : storage.data);
		const message = lost === 'workspace'
			? localize('webcode.podStorage.workspaceLost', "This tab's /workspace is not saved: {0}", why.text)
			: localize('webcode.podStorage.dataLost', "This tab's pod does not keep its other files (installed tools, /root, WebCode's settings in the pod): {0}", why.text);
		const choices: IPromptChoice[] = [
			{ label: localize('webcode.podStorage.download', "Download /workspace as Zip"), run: () => this.commandService.executeCommand('webcode.downloadFolderAsZip', workspace) },
			...(why.reload ? [{ label: localize('webcode.podStorage.reload', "Reload"), run: () => this.hostService.reload() }] : []),
		];
		const notify = () => this.notificationService.prompt(Severity.Warning, message, choices, { sticky: true });
		this._register(CommandsRegistry.registerCommand(SHOW, () => notify()));
		const label = lost === 'workspace' ? localize('webcode.podStorage.statusWorkspace', "/workspace not saved") : localize('webcode.podStorage.statusData', "Pod not saved");
		this._register(this.statusbarService.addEntry({
			name: localize('webcode.podStorage.statusName', "Pod Storage"),
			text: '$(warning) ' + label,
			ariaLabel: message,
			tooltip: message,
			command: SHOW,
			kind: 'warning',
		}, 'webcode.podStorage', StatusbarAlignment.LEFT, 10000));
		notify();
	}

	/**
	 * The pod's storage was there at an earlier boot and is gone (WebPod's `lost`, kept by execution origin): the browser
	 * deleted it, the user clearing the site's data or Safari's tracking prevention (an execution origin on another site
	 * than WebCode's). The pod starts empty, and what this boot keeps is kept: a notification, no status bar entry.
	 */
	private showDeleted(lost: NonNullable<IWebCodePodStorage['lost']>): void {
		const host = lost.executionHost ?? localize('webcode.podStorage.executionSite', "the site the pod runs on");
		this.notificationService.prompt(Severity.Warning, localize('webcode.podStorage.deleted', "The browser deleted this pod's files (last opened {0}): /workspace and the rest of the pod start empty. Its site's data was cleared, or Safari's tracking prevention deleted the storage of {1}, a site you do not visit directly. To keep your work, push it to a remote or download it as a zip.", fromNow(lost.seen, true), host), [], { sticky: true });
	}
}

registerWorkbenchContribution2(WebCodePodStorageContribution.ID, WebCodePodStorageContribution, WorkbenchPhase.AfterRestored);
