/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';

/**
 * Remote resources of the web worker extension host, on its frame's own origin: its service worker
 * (`webWorkerExtensionHostServiceWorker.js`) answers these URLs with the files the window reads for it. The frame is on
 * another origin than the window, whose remote resource URLs (`resourceUriProvider`) the frame cannot fetch.
 *
 * `<origin>/vscode-remote-resource/<authority>/<path>`: a path, so that URLs relative to a script resolve.
 */
export const REMOTE_RESOURCE_RELAY_PREFIX = '/vscode-remote-resource/';

/** The URL on `origin` of a `vscode-remote` URI. */
export function toRemoteResourceRelayUrl(origin: string, uri: URI): string {
	const path = uri.path.split('/').map(encodeURIComponent).join('/');
	return origin + REMOTE_RESOURCE_RELAY_PREFIX + encodeURIComponent(uri.authority) + (path.startsWith('/') ? path : '/' + path) + (uri.query ? '?' + uri.query : '');
}

/** The `vscode-remote` URI of a relay URL's path and query, or undefined for another path. */
export function fromRemoteResourceRelayPath(pathname: string, search: string): URI | undefined {
	if (!pathname.startsWith(REMOTE_RESOURCE_RELAY_PREFIX)) {
		return undefined;
	}
	const rest = pathname.slice(REMOTE_RESOURCE_RELAY_PREFIX.length);
	const slash = rest.indexOf('/');
	if (slash <= 0) {
		return undefined;
	}
	try {
		const authority = decodeURIComponent(rest.slice(0, slash));
		const path = rest.slice(slash).split('/').map(decodeURIComponent).join('/');
		if (path.split('/').some(segment => segment === '..' || segment === '.')) {
			return undefined;
		}
		return URI.from({ scheme: Schemas.vscodeRemote, authority, path, query: search.replace(/^\?/, '') });
	} catch {
		return undefined;
	}
}

/** Whether `uri` is `root` or below it (same scheme and authority, path prefix by segments). */
export function isEqualOrUnder(uri: URI, root: URI): boolean {
	if (uri.scheme !== root.scheme || uri.authority.toLowerCase() !== root.authority.toLowerCase()) {
		return false;
	}
	const base = root.path.endsWith('/') ? root.path : root.path + '/';
	return uri.path === root.path || uri.path.startsWith(base);
}
