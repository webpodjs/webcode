/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITunnelProvider, RemoteTunnel, TunnelOptions, TunnelPrivacyId, TunnelProtocol } from '../../../../platform/tunnel/common/tunnel.js';
import { IWebPod } from '../../../services/webcode/common/webcodeOptions.js';

/** How long a restored preview waits for its server to run again, seconds. */
export const RESTORED_START_RETRY = 3600;

/** A port whose preview a pod served, and the preview's URL then. */
export interface IPreviewPort {
	readonly port: number;
	readonly url: string;
}

/** The ports whose previews a pod serves, kept from load to load. */
export interface IPreviewPorts {
	get(): IPreviewPort[];
	set(port: number, url: string): void;
	delete(port: number): void;
}

/**
 * Forwards a port of the pod by serving it as a preview (`pod.net.expose`): the forwarded address is
 * the preview's URL, on an origin of its own. Only HTTP is forwarded; other protocols have no URL.
 *
 * The ports forwarded in a load are served again in the next (`restorePreviews`), and a preview's address of that
 * load maps to its address now (`currentPreviewUrl`): an editor restored with the window (the Simple Browser) shows
 * the preview, not WebPod's "pod not running" of the earlier address. Their server went with the earlier load: until
 * it runs again, such a preview says that the server is starting, and loads itself again, for an hour.
 */
export class WebPodTunnelProvider implements ITunnelProvider {

	/** Closing at the page's unload: the forwarded ports are kept for the next load. */
	private unloading = false;

	/** The ports of the earlier load, by port: their URL then. */
	private readonly restored: Map<number, string>;
	private readonly exposing = new Map<number, Promise<string>>();
	/** The restored ports the workbench has not forwarded again yet (its restored forwarded ports, at startup). */
	private readonly unchecked: Set<number>;

	constructor(private readonly pod: Promise<IWebPod>, private readonly previews?: IPreviewPorts) {
		this.restored = new Map((previews?.get() ?? []).map(p => [p.port, p.url]));
		this.unchecked = new Set(this.restored.keys());
	}

	/** The page goes away: tunnels disposed from now on stay in the list of previews. */
	willUnload(): void {
		this.unloading = true;
	}

	/** Serves again the previews of the ports this pod forwarded in the earlier load. */
	async restorePreviews(): Promise<void> {
		await Promise.all([...this.restored.keys()].map(port => this.exposeRestored(port).catch(() => undefined)));
	}

	/** `url` of a preview of the earlier load, at its address now; undefined for another URL. */
	async currentPreviewUrl(url: string): Promise<string | undefined> {
		let target: URL;
		try {
			target = new URL(url);
		} catch {
			return undefined;
		}
		for (const [port, then] of this.restored) {
			const base = new URL(then);
			if (base.origin === target.origin && target.pathname.startsWith(base.pathname)) {
				const now = new URL(await this.exposeRestored(port));
				return new URL(target.pathname.slice(base.pathname.length) + target.search + target.hash, now).href;
			}
		}
		return undefined;
	}

	private exposeRestored(port: number): Promise<string> {
		let url = this.exposing.get(port);
		if (!url) {
			url = this.pod.then(pod => pod.net.expose(port, { startRetry: RESTORED_START_RETRY }));
			url.then(u => this.previews?.set(port, u), () => this.exposing.delete(port));
			this.exposing.set(port, url);
		}
		return url;
	}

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
			// The workbench forwards again the ports of the earlier load: one whose server did not run again stays
			// unforwarded (the Ports view would offer the address of a server that is gone); once it listens, it is
			// forwarded as any other. Its preview is served all the same (restorePreviews), for a restored editor.
			if (this.unchecked.delete(port) && pod.net.listening && !(await pod.net.listening()).some(l => l.port === port)) {
				return undefined;
			}
			const url = await pod.net.expose(port, this.restored.has(port) ? { startRetry: RESTORED_START_RETRY } : undefined);
			this.previews?.set(port, url);
			return {
				tunnelRemotePort: port,
				tunnelRemoteHost: host,
				localAddress: url,
				privacy: TunnelPrivacyId.Private,
				protocol: TunnelProtocol.Https,
				dispose: async () => {
					pod.net.unexpose?.(port);
					if (!this.unloading) {
						this.previews?.delete(port);
					}
				},
			};
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}
}

function isLocalHost(host: string): boolean {
	return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '::';
}
