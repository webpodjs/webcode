/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// @ts-check

/// <reference lib="webworker" />

// The service worker of the web worker extension host's frame (webWorkerExtensionHostIframe.html), on the frame's
// origin. It answers the frame's remote resource URLs (/vscode-remote-resource/<authority>/<path>, see
// vs/workbench/services/webcode/common/remoteResourceRelay.ts) for the frame, its extension host worker and their
// nested workers: it asks the frame, which asks the window, which reads the file. The window's own remote resource
// URLs are on the window's origin, where the frame's requests do not reach the window's service worker.

const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {any} */ (self));
const PREFIX = '/vscode-remote-resource/';
const TIMEOUT = 30000;

sw.addEventListener('install', event => event.waitUntil(sw.skipWaiting()));
sw.addEventListener('activate', event => event.waitUntil(sw.clients.claim()));

sw.addEventListener('fetch', event => {
	const url = new URL(event.request.url);
	if (url.origin !== sw.location.origin || !url.pathname.startsWith(PREFIX)) {
		return;
	}
	if (event.request.method !== 'GET' && event.request.method !== 'HEAD') {
		return event.respondWith(new Response('Method Not Allowed', { status: 405 }));
	}
	event.respondWith(relay(url, event.request.method === 'HEAD'));
});

/**
 * @param {URL} url
 * @param {boolean} head
 * @returns {Promise<Response>}
 */
async function relay(url, head) {
	const frames = (await sw.clients.matchAll({ type: 'window', includeUncontrolled: true }))
		.filter(client => new URL(client.url).pathname.endsWith('/webWorkerExtensionHostIframe.html'));
	if (!frames.length) {
		return new Response('Not Found', { status: 404 });
	}
	const { port1, port2 } = new MessageChannel();
	/** @type {Promise<{ status: number; body?: ArrayBuffer; mime?: string }>} */
	const reply = new Promise(resolve => {
		const timer = setTimeout(() => resolve({ status: 408 }), TIMEOUT);
		port1.onmessage = event => {
			clearTimeout(timer);
			resolve(event.data);
		};
	});
	// Every frame of this origin belongs to the same window (the origin is derived from it): any of them can ask.
	frames[0].postMessage({ type: 'vscode.remoteResource', path: url.pathname, query: url.search }, [port2]);
	const { status, body, mime } = await reply;
	port1.close();
	if (status !== 200) {
		return new Response(null, { status });
	}
	return new Response(head ? null : body, {
		status: 200,
		headers: {
			'Content-Type': mime || 'application/octet-stream',
			'Cache-Control': 'no-store',
			'Cross-Origin-Resource-Policy': 'same-origin',
		},
	});
}
