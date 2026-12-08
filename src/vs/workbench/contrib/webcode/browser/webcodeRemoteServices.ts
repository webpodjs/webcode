/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ITerminalBackendRegistry, TerminalExtensions } from '../../../../platform/terminal/common/terminal.js';
import { ITunnelService } from '../../../../platform/tunnel/common/tunnel.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { forwardedPortsFeaturesEnabled } from '../../../services/remote/common/tunnelModel.js';
import { ISearchService, SearchProviderType } from '../../../services/search/common/search.js';
import { ITerminalInstanceService } from '../../terminal/browser/terminal.js';
import { DEFAULT_RIPGREP_COMMAND, getWebCodeOptions, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';
import { PodRipgrep, WebPodSearchResultProvider } from '../common/webPodSearch.js';
import { WebPodTerminalBackend } from '../common/webPodTerminalBackend.js';
import { WebPodTunnelProvider } from '../common/webPodTunnel.js';

/**
 * Registers the pod's search, terminals and forwarded ports with the workbench when the page gives it
 * a pod (`IWorkbenchConstructionOptions.webcode`). Its file system is registered with the file
 * service at startup, before the workspace is read (`web.main.ts`).
 */
class WebCodeRemoteServicesContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeRemoteServices';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@ISearchService searchService: ISearchService,
		@ITerminalInstanceService terminalInstanceService: ITerminalInstanceService,
		@ITunnelService tunnelService: ITunnelService,
		@IRemoteExplorerService remoteExplorerService: IRemoteExplorerService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ILogService logService: ILogService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options) {
			return;
		}

		// Search: ripgrep in the pod for the pod's folders.
		const rg = new PodRipgrep(options.pod, options.ripgrep ?? DEFAULT_RIPGREP_COMMAND, logService);
		const search = this._register(new WebPodSearchResultProvider(options.pod, rg));
		this._register(searchService.registerSearchResultProvider(Schemas.vscodeRemote, SearchProviderType.text, search));
		this._register(searchService.registerSearchResultProvider(Schemas.vscodeRemote, SearchProviderType.file, search));

		// Terminals: registered before the remote server's terminal backend, which then stands aside.
		const terminals = this._register(new WebPodTerminalBackend(webPodAuthority(options.podId), options.pod, options));
		Registry.as<ITerminalBackendRegistry>(TerminalExtensions.Backend).registerTerminalBackend(terminals);
		terminalInstanceService.didRegisterBackend(terminals);

		// Forwarded ports: previews of the pod, unless the page brings its own tunnel provider. Without
		// listening events from the pod, servers are found in terminal output.
		Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{ overrides: { 'remote.autoForwardPortsSource': 'output' } }]);
		if (!environmentService.options?.tunnelProvider) {
			contextKeyService.createKey(forwardedPortsFeaturesEnabled.key, true);
			this._register(tunnelService.setTunnelProvider(new WebPodTunnelProvider(options.pod)));
			remoteExplorerService.setTunnelInformation({ features: { elevation: false, public: false, privacyOptions: [], protocol: false } });
		}
	}
}

registerWorkbenchContribution2(WebCodeRemoteServicesContribution.ID, WebCodeRemoteServicesContribution, WorkbenchPhase.BlockStartup);
