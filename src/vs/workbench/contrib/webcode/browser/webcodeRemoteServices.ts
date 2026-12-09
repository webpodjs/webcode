/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ITerminalBackendRegistry, TerminalExtensions } from '../../../../platform/terminal/common/terminal.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { extractLocalHostUriMetaDataForPortMapping, ITunnelService } from '../../../../platform/tunnel/common/tunnel.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { forwardedPortsFeaturesEnabled, TunnelSource } from '../../../services/remote/common/tunnelModel.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService, SearchProviderType } from '../../../services/search/common/search.js';
import { ITerminalInstanceService } from '../../terminal/browser/terminal.js';
import { DEFAULT_RIPGREP_COMMAND, getWebCodeOptions, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';
import { PodRipgrep, WebPodSearchResultProvider } from '../common/webPodSearch.js';
import { WebPodTerminalBackend } from '../common/webPodTerminalBackend.js';
import { watchPodPorts } from '../common/webPodPorts.js';
import { IPreviewPort, IPreviewPorts, WebPodTunnelProvider } from '../common/webPodTunnel.js';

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
		@IOpenerService openerService: IOpenerService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IFileService fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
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
			const tunnels = new WebPodTunnelProvider(options.pod, this.previewPorts(options.podId));
			this._register(addDisposableListener(mainWindow, 'pagehide', () => tunnels.willUnload()));
			this._register(tunnelService.setTunnelProvider(tunnels));
			tunnels.restorePreviews().catch(error => logService.warn('[webcode] serving the previews of the last load again', error));
			// A preview's address of the earlier load, at its address now (a restored Simple Browser asks).
			this._register(CommandsRegistry.registerCommand('webcode.currentPreviewUrl', (_accessor, url: unknown) => typeof url === 'string' ? tunnels.currentPreviewUrl(url) : undefined));
			remoteExplorerService.setTunnelInformation({ features: { elevation: false, public: false, privacyOptions: [], protocol: false } });
			// http://localhost:<port>/ is the pod's port: opened (a terminal's link, the Simple Browser, openExternal,
			// asExternalUri) at its preview, the port forwarded first if it is not yet. As the desktop does for a remote.
			this._register(openerService.registerExternalUriResolver({
				resolveExternalUri: async (uri, resolveOptions) => {
					const local = resolveOptions?.allowTunneling ? extractLocalHostUriMetaDataForPortMapping(uri) : undefined;
					if (!local) {
						return undefined;
					}
					const tunnel = await remoteExplorerService.forward({ remote: { host: 'localhost', port: local.port }, source: { source: TunnelSource.User, description: localize('webcode.tunnel.opened', "Opened") } });
					if (!tunnel || typeof tunnel === 'string') {
						return undefined;
					}
					const preview = URI.parse(tunnel.localAddress);
					return { resolved: preview.with({ path: preview.path.replace(/\/$/, '') + uri.path, query: uri.query, fragment: uri.fragment }), dispose: () => { } };
				},
			}));
		}
	}

	/** The pod's forwarded ports, in the browser's storage: their previews are served again on the next load. */
	private previewPorts(podId: string): IPreviewPorts {
		const key = 'webcode.previewPorts.' + podId;
		const get = (): IPreviewPort[] => {
			try {
				const ports: unknown = JSON.parse(this.storageService.get(key, StorageScope.APPLICATION, '[]'));
				return Array.isArray(ports) ? ports.filter((p): p is IPreviewPort => Number.isInteger(p?.port) && p.port > 0 && p.port < 65536 && typeof p.url === 'string') : [];
			} catch {
				return [];
			}
		};
		const store = (ports: IPreviewPort[]) => this.storageService.store(key, JSON.stringify(ports), StorageScope.APPLICATION, StorageTarget.MACHINE);
		return {
			get,
			set: (port, url) => store([...get().filter(p => p.port !== port), { port, url }]),
			delete: port => store(get().filter(p => p.port !== port)),
		};
	}
}

registerWorkbenchContribution2(WebCodeRemoteServicesContribution.ID, WebCodeRemoteServicesContribution, WorkbenchPhase.BlockStartup);

/**
 * Lists the pod's workspace folders for quick open once the window is idle after startup, as quick open's first
 * query would (`rg --files` of a large folder takes seconds in the pod): quick open then answers at once.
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

registerWorkbenchContribution2(WebCodeFileListingPrefetch.ID, WebCodeFileListingPrefetch, WorkbenchPhase.Eventually);
