// WebCode's service worker: answers the workbench's remote resource requests
// (<base>/_remote-resource?<uri>: icons, fonts, product icon themes of the pod's extensions) from
// the page, which reads them from the pod. Other requests go to the network untouched.
"use strict";

const PATH = new URL("./_remote-resource", self.registration.scope).pathname;
const TIMEOUT_MS = 30000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
// A page that loaded while the worker activated asks to be taken.
self.addEventListener("message", (event) => {
	if (event.data === "webcode-claim") {
		event.waitUntil(self.clients.claim());
	}
});

self.addEventListener("fetch", (event) => {
	const url = new URL(event.request.url);
	// (resources of the page's only: never a document, which would be a pod's file in WebCode's origin, without the
	// origin's headers; a site's partition answers every document with its frame-src: deploy/app/src/worker.js)
	if (url.origin !== self.location.origin || url.pathname !== PATH || event.request.method !== "GET" || event.request.mode === "navigate") {
		return;
	}
	event.respondWith(answer(event, url));
});

async function answer(event, url) {
	// The page that asked; a worker of the page (the extension host) asks its page.
	const client = (event.clientId && (await self.clients.get(event.clientId))) || (await pageClient());
	if (!client) {
		return response(503, "no page to read the pod");
	}
	const channel = new MessageChannel();
	const reply = new Promise((resolve) => {
		const timer = setTimeout(() => resolve({ status: 504, body: new TextEncoder().encode("the page did not answer"), headers: {} }), TIMEOUT_MS);
		channel.port1.onmessage = (e) => {
			clearTimeout(timer);
			resolve(e.data);
		};
	});
	client.postMessage({ type: "webcode-remote-resource", url: url.href }, [channel.port2]);
	const { status, body, headers } = await reply;
	return response(status, body, headers);
}

async function pageClient() {
	const all = await self.clients.matchAll({ type: "window" });
	return all[0];
}

function response(status, body, headers = {}) {
	return new Response(typeof body === "string" ? new TextEncoder().encode(body) : body, {
		status,
		headers: {
			...headers,
			// Readable by the page under COEP require-corp, and by the extension host's origin.
			"Cross-Origin-Resource-Policy": "cross-origin",
			"Access-Control-Allow-Origin": "*",
			"Cache-Control": "no-store",
			// Not a document, whatever its type says (an icon, a font): no script, no frame, if it were opened as one.
			"Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
