/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize } from '../../../../nls.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkspacesService, isRecentFolder } from '../../../../platform/workspaces/common/workspaces.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { getWebCodeOptions, parseWebPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';

/**
 * Labels of the folders of pods: "workspace [pod default]". Every pod has a /workspace, so without the pod's name
 * the recently opened folders of different pods look alike. Registered for this window's pod and for each pod in
 * the recently opened list. An embed's temporary pod (`ephemeral`) says so: "pod demo (temporary)".
 */
class WebCodeLabelsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeLabels';

	private readonly registered = new Set<string>();
	private readonly temporary: string | undefined;

	constructor(
		@ILabelService private readonly labelService: ILabelService,
		@IWorkspacesService workspacesService: IWorkspacesService,
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IStorageService storageService: IStorageService,
	) {
		super();
		this.temporary = getWebCodeOptions(environmentService.options)?.embed?.ephemeral ? environmentService.remoteAuthority : undefined;
		this.register(environmentService.remoteAuthority);
		// The list as stored (the browser's workspaces service's), at once: the welcome page renders it before
		// getRecentlyOpened would answer.
		const stored = storageService.get('recently.opened', StorageScope.APPLICATION);
		for (const match of stored?.matchAll(/vscode-remote:\/\/(webpod(?:%2B|\+)[^/"]+)/gi) ?? []) {
			this.register(decodeURIComponent(match[1]));
		}
		const fromRecents = async () => {
			for (const recent of (await workspacesService.getRecentlyOpened()).workspaces) {
				this.register(isRecentFolder(recent) ? recent.folderUri.authority : recent.workspace.configPath.authority);
			}
		};
		fromRecents();
		this._register(workspacesService.onDidChangeRecentlyOpened(fromRecents));
	}

	private register(authority: string | undefined): void {
		const podId = parseWebPodAuthority(authority);
		if (podId === undefined || this.registered.has(authority!)) {
			return;
		}
		this.registered.add(authority!);
		this._register(this.labelService.registerFormatter({
			scheme: Schemas.vscodeRemote,
			authority,
			formatting: {
				label: '${path}',
				separator: '/',
				tildify: true,
				normalizeDriveLetter: false,
				workspaceSuffix: authority === this.temporary ? localize('webcode.podSuffixTemporary', "pod {0} (temporary)", podId) : localize('webcode.podSuffix', "pod {0}", podId),
			},
		}));
	}
}

registerWorkbenchContribution2(WebCodeLabelsContribution.ID, WebCodeLabelsContribution, WorkbenchPhase.BlockRestore);
