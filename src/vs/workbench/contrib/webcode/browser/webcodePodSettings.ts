/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { getWebCodeOptions } from '../../../services/webcode/common/webcodeOptions.js';

/** The settings, and the page's copies of them: the page boots the pod before the workbench reads its settings. */
const KEEP_SYSTEM_CHANGES = 'webcode.pod.keepSystemChanges';
const KEEP_SYSTEM_CHANGES_KEY = 'webcode.pod.keepSystemChanges';
const LINUX = 'webcode.pod.linux';
/** web/src/podMode.ts's LINUX_STORAGE_KEY: "0" when off. */
const LINUX_KEY = 'webcode.pod.linux';

/**
 * Registers the pod's settings and mirrors them to the page's storage, where the page reads them before it boots the
 * pod. `webcode.pod.linux` is the app's, not an embed's (an embed's URL says whether its pod boots Linux), and
 * `webcode.pod.keepSystemChanges` means nothing in a pod without Linux: neither is there then.
 */
class WebCodePodSettingsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodePodSettings';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IConfigurationService configurationService: IConfigurationService,
		@INotificationService notificationService: INotificationService,
		@IHostService hostService: IHostService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options) {
			return;
		}
		const linux = options.linux !== false;
		const properties: IConfigurationNode['properties'] = {};
		if (!options.embed) {
			properties[LINUX] = {
				type: 'boolean',
				default: true,
				scope: ConfigurationScope.APPLICATION,
				markdownDescription: localize('webcode.pod.linux', "Boot Linux in the pod. Off, the pod has no Linux: node, npm, npx and the tools (git, ripgrep, Python) run in the browser, and the pod opens faster, with half as much to download the first time; a program that needs Linux (`apk`, a native executable) is not there. The pod's files are the same either way. Takes effect the next time the page loads; the URL parameter `linux` (`0` or `1`) chooses for one load."),
			};
		}
		if (linux) {
			properties[KEEP_SYSTEM_CHANGES] = {
				type: 'boolean',
				default: false,
				scope: ConfigurationScope.APPLICATION,
				markdownDescription: localize('webcode.pod.keepSystemChanges', "Keep the changes made to the pod's system outside `/workspace`, `/root` and `/tmp` (packages installed with `apk`, global npm packages, files in `/etc`...) when the pod opens again. Either way the pod resumes the image's boot snapshot when it opens; off, its system is the image's again each time, and those changes are gone. Takes effect the next time the page loads; the URL parameter `keepSystem` turns it on for one load."),
			};
		}
		const node: IConfigurationNode = { id: 'webcode', title: localize('webcode', "WebCode"), type: 'object', properties };
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		registry.registerConfiguration(node);
		this._register(toDisposable(() => registry.deregisterConfigurations([node])));

		// Each returns whether the page's copy changed.
		const mirrors: [string, () => boolean][] = [];
		if (linux) {
			mirrors.push([KEEP_SYSTEM_CHANGES, () => mirror(KEEP_SYSTEM_CHANGES_KEY, configurationService.getValue<boolean>(KEEP_SYSTEM_CHANGES) === true ? '1' : undefined)]);
		}
		if (!options.embed) {
			mirrors.push([LINUX, () => mirror(LINUX_KEY, configurationService.getValue<boolean>(LINUX) === false ? '0' : undefined)]);
		}
		for (const [, write] of mirrors) {
			write();
		}
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (mirrors.some(([key, write]) => e.affectsConfiguration(key) && write())) {
				notificationService.prompt(Severity.Info, localize('webcode.pod.reload', "The pod opens with this setting the next time the page loads."), [{
					label: localize('webcode.pod.reloadNow', "Reload"),
					run: () => hostService.reload(),
				}]);
			}
		}));
	}
}

/** Sets (or, undefined, removes) a key of the page's storage; whether it changed. */
function mirror(key: string, value: string | undefined): boolean {
	const was = localStorage.getItem(key);
	if (value === undefined) {
		localStorage.removeItem(key);
	} else {
		localStorage.setItem(key, value);
	}
	return (was ?? undefined) !== value;
}

registerWorkbenchContribution2(WebCodePodSettingsContribution.ID, WebCodePodSettingsContribution, WorkbenchPhase.BlockStartup);
