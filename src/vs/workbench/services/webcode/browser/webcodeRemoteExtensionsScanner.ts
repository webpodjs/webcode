/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *  Modifications copyright (c) WebCode contributors, under the same license.
 *--------------------------------------------------------------------------------------------*/

import * as platform from '../../../../base/common/platform.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Mutable } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { InstallExtensionSummary } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionDescription } from '../../../../platform/extensions/common/extensions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRemoteExtensionsScannerService, RemoteExtensionsScannerChannelName } from '../../../../platform/remote/common/remoteExtensionsScanner.js';
import { IBrowserWorkbenchEnvironmentService } from '../../environment/browser/environmentService.js';
import { IWorkbenchExtensionManagementService } from '../../extensionManagement/common/extensionManagement.js';
import { IActiveLanguagePackService } from '../../localization/common/locale.js';
import { IRemoteAgentService } from '../../remote/common/remoteAgentService.js';
import { IRemoteUserDataProfilesService } from '../../userDataProfile/common/remoteUserDataProfiles.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { IPodExtensionsService, toExtensionDescription } from './podExtensions.js';

/**
 * The pod's (remote) extensions, listed in the page instead of by the remote server: the window waits for them
 * (search, the Restored phase), and the server starts later than the workbench. The server's extension host gets
 * this list from the window as usual. Without a pod, the remote server lists them, as upstream.
 */
export class WebCodeRemoteExtensionsScannerService implements IRemoteExtensionsScannerService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IPodExtensionsService private readonly podExtensionsService: IPodExtensionsService,
		@IBrowserWorkbenchEnvironmentService private readonly environmentService: IBrowserWorkbenchEnvironmentService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@IRemoteUserDataProfilesService private readonly remoteUserDataProfilesService: IRemoteUserDataProfilesService,
		@IActiveLanguagePackService private readonly activeLanguagePackService: IActiveLanguagePackService,
		@IWorkbenchExtensionManagementService private readonly extensionManagementService: IWorkbenchExtensionManagementService,
		@ILogService private readonly logService: ILogService,
	) { }

	async whenExtensionsReady(): Promise<InstallExtensionSummary> {
		if (this.podExtensionsService.extensions) {
			return { failed: [] };
		}
		return this.withChannel(channel => channel.call<InstallExtensionSummary>('whenExtensionsReady'), { failed: [] });
	}

	async scanExtensions(): Promise<IExtensionDescription[]> {
		const pod = this.podExtensionsService.extensions;
		if (!pod) {
			return this.scanWithServer();
		}
		return (await pod.scanAll()).map(toExtensionDescription);
	}

	/** Upstream's `RemoteExtensionsScannerService.scanExtensions`. */
	private async scanWithServer(): Promise<IExtensionDescription[]> {
		try {
			const languagePack = await this.activeLanguagePackService.getExtensionIdProvidingCurrentLocale();
			return await this.withChannel(async channel => {
				const profileLocation = this.userDataProfileService.currentProfile.isDefault ? undefined : (await this.remoteUserDataProfilesService.getRemoteProfile(this.userDataProfileService.currentProfile)).extensionsResource;
				const scanned = await channel.call<Mutable<IExtensionDescription>[]>('scanExtensions', [
					platform.language,
					profileLocation,
					this.extensionManagementService.getInstalledWorkspaceExtensionLocations(),
					this.environmentService.extensionDevelopmentLocationURI,
					languagePack,
				]);
				scanned.forEach(extension => extension.extensionLocation = URI.revive(extension.extensionLocation));
				return scanned;
			}, []);
		} catch (error) {
			this.logService.error(error);
			return [];
		}
	}

	private withChannel<R>(callback: (channel: IChannel) => Promise<R>, fallback: R): Promise<R> {
		const connection = this.remoteAgentService.getConnection();
		if (!connection) {
			return Promise.resolve(fallback);
		}
		return connection.withChannel(RemoteExtensionsScannerChannelName, callback);
	}
}

registerSingleton(IRemoteExtensionsScannerService, WebCodeRemoteExtensionsScannerService, InstantiationType.Delayed);
