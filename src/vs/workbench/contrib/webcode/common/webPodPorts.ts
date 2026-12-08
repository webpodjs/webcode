/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { CandidatePort } from '../../../services/remote/common/tunnelModel.js';
import { IWebPod, IWebPodListen } from '../../../services/webcode/common/webcodeOptions.js';

/**
 * The pod's listening ports as port forwarding candidates, from its listen events: `report` gets the
 * whole list at each change. Undefined from {@link watchPodPorts} when the pod has no such events.
 */
export class WebPodPortCandidates extends Disposable {

	private readonly ports = new Map<string, CandidatePort>();

	constructor(net: Required<Pick<IWebPod['net'], 'on'>>, private readonly report: (candidates: CandidatePort[]) => void) {
		super();
		this._register(toDisposable(net.on('listen', e => this.change(e, true))));
		this._register(toDisposable(net.on('close', e => this.change(e, false))));
	}

	private change(e: IWebPodListen, listening: boolean): void {
		const key = `${e.runner}|${e.address}|${e.port}`;
		if (listening) {
			this.ports.set(key, { host: e.address, port: e.port, detail: e.command, pid: e.pid ?? undefined });
		} else if (!this.ports.delete(key)) {
			return;
		}
		this.report([...this.ports.values()]);
	}
}

export function watchPodPorts(pod: IWebPod, report: (candidates: CandidatePort[]) => void): WebPodPortCandidates | undefined {
	const on = pod.net.on?.bind(pod.net);
	return on ? new WebPodPortCandidates({ on }, report) : undefined;
}
