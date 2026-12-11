/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { getWebCodeOptions } from '../../../services/webcode/common/webcodeOptions.js';

/** The setting, and the page's copy of it: the page boots the pod before the workbench reads its settings. */
const KEEP_SYSTEM_CHANGES = 'webcode.pod.keepSystemChanges';
const STORAGE_KEY = 'webcode.pod.keepSystemChanges';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'webcode',
	title: localize('webcode', "WebCode"),
	type: 'object',
	properties: {
		[KEEP_SYSTEM_CHANGES]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('webcode.pod.keepSystemChanges', "Keep the changes made to the pod's system outside `/workspace`, `/root` and `/tmp` (packages installed with `apk`, global npm packages, files in `/etc`...) when the pod opens again. Either way the pod resumes the image's boot snapshot when it opens; off, its system is the image's again each time, and those changes are gone. Takes effect the next time the page loads; the URL parameter `keepSystem` turns it on for one load."),
		},
	},
});

/** Mirrors the setting to the page's storage, where the page reads it before it boots the pod. */
class WebCodePodSettingsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodePodSettings';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IConfigurationService configurationService: IConfigurationService,
		@INotificationService notificationService: INotificationService,
		@IHostService hostService: IHostService,
	) {
		super();
		if (!getWebCodeOptions(environmentService.options)) {
			return;
		}
		const write = () => {
			const keep = configurationService.getValue<boolean>(KEEP_SYSTEM_CHANGES) === true;
			const was = localStorage.getItem(STORAGE_KEY) === '1';
			if (keep) {
				localStorage.setItem(STORAGE_KEY, '1');
			} else {
				localStorage.removeItem(STORAGE_KEY);
			}
			return keep !== was;
		};
		write();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(KEEP_SYSTEM_CHANGES) && write()) {
				notificationService.prompt(Severity.Info, localize('webcode.pod.reload', "The pod opens with this setting the next time the page loads."), [{
					label: localize('webcode.pod.reloadNow', "Reload"),
					run: () => hostService.reload(),
				}]);
			}
		}));
	}
}

registerWorkbenchContribution2(WebCodePodSettingsContribution.ID, WebCodePodSettingsContribution, WorkbenchPhase.AfterRestored);
