/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { windowOpenNoOpener, windowOpenWithSuccess } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import Severity from '../../../../base/common/severity.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { getWebCodeOptions } from '../../../services/webcode/common/webcodeOptions.js';

/**
 * A preview of the pod opened in a browser tab (Open in Browser of a forwarded port, a link to its address) opens the
 * embedder's preview page instead, which shows it in a frame: a preview's service worker is registered by the pod's
 * page, in a frame, and browsers partition it by the top-level site, so in a tab of its own the preview's origin has
 * none (WebKit's then says to open it from the app). Preview in Editor does not come here (an external opener).
 */
class WebCodePreviewTabContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodePreviewTab';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IOpenerService openerService: IOpenerService,
		@IRemoteExplorerService remoteExplorerService: IRemoteExplorerService,
		@INotificationService notificationService: INotificationService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		const previewPage = options?.previewPage;
		if (!options || !previewPage) {
			return;
		}
		this._register(openerService.registerOpener({
			open: async resource => {
				const uri = typeof resource === 'string' ? URI.parse(resource) : resource;
				if (uri.scheme !== 'https' && uri.scheme !== 'http') {
					return false;
				}
				const tunnel = [...remoteExplorerService.tunnelModel.forwarded.values()].find(t => t.localUri.scheme === uri.scheme && t.localUri.authority === uri.authority);
				if (!tunnel) {
					return false;
				}
				const page = new URL(previewPage);
				page.searchParams.set('url', uri.toString(true));
				page.searchParams.set('pod', options.podId);
				page.searchParams.set('port', String(tunnel.remotePort));
				const href = page.href;
				if (!windowOpenWithSuccess(href)) {
					// Blocked (no user gesture left after the awaits before): a click on the notification is one.
					notificationService.prompt(Severity.Info, localize('webcode.previewTab.blocked', "The browser blocked the tab of port {0}'s preview.", tunnel.remotePort), [
						{ label: localize('webcode.previewTab.open', "Open"), run: () => windowOpenNoOpener(href) },
					]);
				}
				return true;
			}
		}));
	}
}

registerWorkbenchContribution2(WebCodePreviewTabContribution.ID, WebCodePreviewTabContribution, WorkbenchPhase.BlockRestore);
