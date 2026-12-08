/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITunnelProvider, RemoteTunnel, TunnelOptions, TunnelPrivacyId, TunnelProtocol } from '../../../../platform/tunnel/common/tunnel.js';
import { IWebPod } from '../../../services/webcode/common/webcodeOptions.js';

/**
 * Forwards a port of the pod by serving it as a preview (`pod.net.expose`): the forwarded address is
 * the preview's URL, on an origin of its own. Only HTTP is forwarded; other protocols have no URL.
 */
export class WebPodTunnelProvider implements ITunnelProvider {

	constructor(private readonly pod: Promise<IWebPod>) { }

	forwardPort(tunnelOptions: TunnelOptions): Promise<RemoteTunnel | string | undefined> {
		return this.expose(tunnelOptions);
	}

	private async expose(tunnelOptions: TunnelOptions): Promise<RemoteTunnel | string | undefined> {
		const { port, host } = tunnelOptions.remoteAddress;
		if (!isLocalHost(host)) {
			return undefined;
		}
		try {
			const pod = await this.pod;
			const url = await pod.net.expose(port);
			return {
				tunnelRemotePort: port,
				tunnelRemoteHost: host,
				localAddress: url,
				privacy: TunnelPrivacyId.Private,
				protocol: TunnelProtocol.Https,
				// A preview stays served while the pod runs; nothing to close.
				dispose: async () => { },
			};
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}
}

function isLocalHost(host: string): boolean {
	return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '::';
}
