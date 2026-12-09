/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ITerminalBackendRegistry, TerminalExtensions } from '../../../../platform/terminal/common/terminal.js';
import { ITunnelService } from '../../../../platform/tunnel/common/tunnel.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { forwardedPortsFeaturesEnabled } from '../../../services/remote/common/tunnelModel.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService, SearchProviderType } from '../../../services/search/common/search.js';
import { ITerminalInstanceService } from '../../terminal/browser/terminal.js';
import { DEFAULT_RIPGREP_COMMAND, getWebCodeOptions, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';
import { PodRipgrep, WebPodSearchResultProvider } from '../common/webPodSearch.js';
import { WebPodTerminalBackend } from '../common/webPodTerminalBackend.js';
import { watchPodPorts } from '../common/webPodPorts.js';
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
		@IFileService fileService: IFileService,
		@ILogService logService: ILogService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options) {
			return;
		}

		// Search: ripgrep in the pod for the pod's folders.
		const rg = new PodRipgrep(options.pod, options.ripgrep ?? DEFAULT_RIPGREP_COMMAND, logService);
		const search = this._register(new WebPodSearchResultProvider(options.pod, rg, fileService.onDidFilesChange));
		this._register(searchService.registerSearchResultProvider(Schemas.vscodeRemote, SearchProviderType.text, search));
		this._register(searchService.registerSearchResultProvider(Schemas.vscodeRemote, SearchProviderType.file, search));

		// Terminals: registered before the remote server's terminal backend, which then stands aside.
		const terminals = this._register(new WebPodTerminalBackend(webPodAuthority(options.podId), options.pod, options));
		Registry.as<ITerminalBackendRegistry>(TerminalExtensions.Backend).registerTerminalBackend(terminals);
		terminalInstanceService.didRegisterBackend(terminals);

		// Forwarded ports: previews of the pod, unless the page brings its own tunnel provider. Servers are
		// found in terminal output; with the pod's listen events (WebPod 0.3.4), those also tell which ports
		// listen ('hybrid': a forwarded port goes once its server stops). The guest's ports come in these
		// events only with agents that watch them: once all images do, 'process' can find servers that
		// print no URL.
		const configurations = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const outputSource = [{ overrides: { 'remote.autoForwardPortsSource': 'output' } }];
		configurations.registerDefaultConfigurations(outputSource);
		options.pod.then(pod => {
			if (this._store.isDisposed) {
				return;
			}
			const candidates = watchPodPorts(pod, ports => remoteExplorerService.onFoundNewCandidates(ports));
			if (candidates) {
				this._register(candidates);
				configurations.deregisterDefaultConfigurations(outputSource);
				configurations.registerDefaultConfigurations([{ overrides: { 'remote.autoForwardPortsSource': 'hybrid' } }]);
			}
		}, () => { });
		if (!environmentService.options?.tunnelProvider) {
			contextKeyService.createKey(forwardedPortsFeaturesEnabled.key, true);
			this._register(tunnelService.setTunnelProvider(new WebPodTunnelProvider(options.pod)));
			remoteExplorerService.setTunnelInformation({ features: { elevation: false, public: false, privacyOptions: [], protocol: false } });
		}
	}
}

registerWorkbenchContribution2(WebCodeRemoteServicesContribution.ID, WebCodeRemoteServicesContribution, WorkbenchPhase.BlockStartup);

/**
 * Lists the pod's workspace folders for quick open once the window is restored and idle, as quick open's first
 * query would (`rg --files` of a large folder takes seconds in the pod, in a host process): quick open then answers
 * at once.
 */
class WebCodeFileListingPrefetch extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeFileListingPrefetch';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IWorkspaceContextService contextService: IWorkspaceContextService,
		@ISearchService searchService: ISearchService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService logService: ILogService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		const authority = options && webPodAuthority(options.podId);
		const folders = contextService.getWorkspace().folders.filter(f => f.uri.scheme === Schemas.vscodeRemote && f.uri.authority === authority);
		if (!folders.length) {
			return;
		}
		this._register(runWhenWindowIdle(mainWindow, async () => {
			// Quick open's query, with a cache key: the pod's search keeps the listing for quick open's sessions.
			const cacheKey = generateUuid();
			const query = instantiationService.createInstance(QueryBuilder).file(folders, { cacheKey, filePattern: '', maxResults: 1 });
			try {
				await searchService.fileSearch(query);
			} catch (error) {
				logService.trace('[webcode] listing the workspace folders for quick open', error);
			} finally {
				await searchService.clearCache(cacheKey);
			}
		}));
	}
}

registerWorkbenchContribution2(WebCodeFileListingPrefetch.ID, WebCodeFileListingPrefetch, WorkbenchPhase.AfterRestored);
