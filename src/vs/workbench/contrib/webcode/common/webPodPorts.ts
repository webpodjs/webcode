/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { CandidatePort } from '../../../services/remote/common/tunnelModel.js';
import { IWebPod, IWebPodListen } from '../../../services/webcode/common/webcodeOptions.js';

/**
 * The pod's listening ports as port forwarding candidates, from its listen events: `report` gets the
 * whole list at each change, and first the ports that listen already (possibly none), at once: VS Code's
 * 'process' source forwards the ports that come after its first list, not those in it.
 * Undefined from {@link watchPodPorts} when the pod has no such events.
 */
export class WebPodPortCandidates extends Disposable {

	private readonly ports = new Map<string, CandidatePort>();
	private started = false;

	constructor(net: Required<Pick<IWebPod['net'], 'on'>>, private readonly report: (candidates: CandidatePort[]) => void, private readonly ignore: (e: IWebPodListen) => boolean = () => false) {
		super();
		this._register(toDisposable(net.on('listen', e => this.change(e, true))));
		this._register(toDisposable(net.on('close', e => this.change(e, false))));
		// (the open ones came first, as the listener was added)
		this.started = true;
		this.report([...this.ports.values()]);
	}

	private change(e: IWebPodListen, listening: boolean): void {
		if (this.ignore(e)) {
			return;
		}
		const key = `${e.runner}|${e.address}|${e.port}`;
		if (listening) {
			this.ports.set(key, { host: e.address, port: e.port, detail: e.command, pid: e.pid ?? undefined });
		} else if (!this.ports.delete(key)) {
			return;
		}
		if (this.started) {
			this.report([...this.ports.values()]);
		}
	}
}

/** `ignore`: ports that are no candidates (the workbench's own server's). */
export function watchPodPorts(pod: IWebPod, report: (candidates: CandidatePort[]) => void, ignore?: (e: IWebPodListen) => boolean): WebPodPortCandidates | undefined {
	const on = pod.net.on?.bind(pod.net);
	return on ? new WebPodPortCandidates({ on }, report, ignore) : undefined;
}
