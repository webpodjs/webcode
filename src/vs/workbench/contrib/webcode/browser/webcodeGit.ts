/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { getWebCodeOptions } from '../../../services/webcode/common/webcodeOptions.js';
import { VIEWLET_ID as SCM_VIEWLET_ID } from '../../scm/common/scm.js';

const GIT = new ExtensionIdentifier('vscode.git');

/**
 * The git extension, in the pod's Node extension host. It activates at startup (`*`), which does not start that host
 * (patch lazy-remote-extension-host): it ran only once something else had started the host, and the Source Control
 * view of a repository said "Scanning folder for Git repositories..." for good. So it is activated by its id, which
 * starts the host, when the Source Control view opens; and once startup has finished, when a workspace folder is a
 * repository (its branch in the status bar, its files' decorations), except on a constrained device (the page's
 * `constrainedDevice`: a phone, a tablet, 4 GB of memory or less), where the host's memory counts. Not in Restricted
 * Mode, where the git extension does not run (trusting the folder activates it).
 */
class WebCodeGitContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeGit';

	private activating: Promise<void> | undefined;

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IViewsService viewsService: IViewsService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options || this.contextService.getWorkspace().folders.length === 0) {
			return;
		}
		this._register(viewsService.onDidChangeViewContainerVisibility(e => {
			if (e.id === SCM_VIEWLET_ID && e.visible) {
				this.activate('onView:' + SCM_VIEWLET_ID);
			}
		}));
		if (viewsService.isViewContainerVisible(SCM_VIEWLET_ID)) {
			this.activate('onView:' + SCM_VIEWLET_ID);
		}
		if (!options.constrainedDevice) {
			lifecycleService.when(LifecyclePhase.Eventually).then(() => this.activateForRepository());
		}
	}

	private async activateForRepository(): Promise<void> {
		for (const folder of this.contextService.getWorkspace().folders) {
			if (await this.fileService.exists(joinPath(folder.uri, '.git')).catch(() => false)) {
				this.activate('workspaceContains:.git');
				return;
			}
		}
	}

	private activate(activationEvent: string): void {
		this.activating ??= (async () => {
			await this.workspaceTrustManagementService.workspaceTrustInitialized;
			if (!this.workspaceTrustManagementService.isWorkspaceTrusted()) {
				this.activating = undefined;
				return;
			}
			await this.extensionService.whenInstalledExtensionsRegistered();
			await this.extensionService.activateById(GIT, { startup: false, extensionId: GIT, activationEvent });
		})().catch(e => {
			this.activating = undefined;
			this.logService.warn('[webcode] activating the git extension (' + activationEvent + '):', e);
		});
	}
}

registerWorkbenchContribution2(WebCodeGitContribution.ID, WebCodeGitContribution, WorkbenchPhase.AfterRestored);
