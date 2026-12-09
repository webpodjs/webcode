/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IRemoteAgentEnvironment } from '../../../../platform/remote/common/remoteAgentEnvironment.js';
import { IRemoteAuthorityResolverService } from '../../../../platform/remote/common/remoteAuthorityResolver.js';
import { IRemoteSocketFactoryService } from '../../../../platform/remote/common/remoteSocketFactoryService.js';
import { ISignService } from '../../../../platform/sign/common/sign.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { RemoteAgentService } from '../../remote/browser/remoteAgentService.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { IWebCodeOptions } from '../common/webcodeOptions.js';
import { createWebCodeRemoteEnvironment, differingPaths } from '../common/webcodeRemoteEnvironment.js';

/**
 * The remote agent of a pod: its environment is known in the page ({@link createWebCodeRemoteEnvironment})
 * once the pod is up, so terminals, forwarded ports and the paths of the remote folders do not wait for
 * the server. Not before: the workbench starts from its cached remote settings while there is no
 * environment, and reads the settings files of the pod once there is one. Once the server answers, its environment is the one given out:
 * it has what only the running server knows (its pid for the extension host, the log folder of this
 * session). The extension host asks for it after the server listed its extensions, by when the
 * server's answer, asked for first on the same connection, is in.
 */
export class WebCodeRemoteAgentService extends RemoteAgentService {

	private readonly localEnvironment: Promise<IRemoteAgentEnvironment>;
	private serverEnvironment: IRemoteAgentEnvironment | undefined;

	constructor(
		options: IWebCodeOptions,
		remoteSocketFactoryService: IRemoteSocketFactoryService,
		userDataProfileService: IUserDataProfileService,
		environmentService: IWorkbenchEnvironmentService,
		productService: IProductService,
		remoteAuthorityResolverService: IRemoteAuthorityResolverService,
		signService: ISignService,
		logService: ILogService,
	) {
		super(remoteSocketFactoryService, userDataProfileService, environmentService, productService, remoteAuthorityResolverService, signService, logService);
		const local = createWebCodeRemoteEnvironment(options);
		this.localEnvironment = options.pod.then(() => local, () => local);
		if (this.getConnection()) {
			// Also sets the connection's token and grace time.
			super.getRawEnvironment().then(server => {
				if (!server) {
					return;
				}
				const differing = differingPaths(local, server);
				if (differing.length) {
					logService.warn(`[webcode] The remote server's environment differs from the page's in ${differing.join(', ')}: the server was started with other folders`);
				}
				this.serverEnvironment = server;
			}, error => logService.error('[webcode] The remote server did not give its environment', error));
		}
	}

	override getRawEnvironment(): Promise<IRemoteAgentEnvironment | null> {
		return this.serverEnvironment ? Promise.resolve(this.serverEnvironment) : this.localEnvironment;
	}
}
