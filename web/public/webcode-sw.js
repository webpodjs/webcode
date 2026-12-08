// WebCode's service worker: answers the workbench's remote resource requests
// (<base>/_remote-resource?<uri>: icons, fonts, product icon themes of the pod's extensions) from
// the page, which reads them from the pod, and the workbench's own files (<base>/vscode/<commit>/...)
// from the Cache API. Other requests go to the network untouched.
"use strict";

const PATH = new URL("./_remote-resource", self.registration.scope).pathname;
const TIMEOUT_MS = 30000;
// A build's workbench is under vscode/<commit>/, whose files never change (web/vite.config.ts). They
// are kept in a cache of that commit's and answered from there: the browser's HTTP cache does not
// keep every one (the 25 MB main bundle is past what a memory-backed cache keeps, WebKit evicts).
const VSCODE = new URL("./vscode/", self.registration.scope).pathname;
const CACHE_PREFIX = "webcode-vscode-";
let cleaned = false;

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
	if (url.origin !== self.location.origin || event.request.method !== "GET") {
		return;
	}
	if (url.pathname === PATH) {
		event.respondWith(answer(event, url));
		return;
	}
	const commit = workbenchCommit(url);
	if (commit) {
		event.respondWith(cached(event, commit));
	}
});

function workbenchCommit(url) {
	if (!url.pathname.startsWith(VSCODE) || url.search) {
		return undefined;
	}
	const commit = url.pathname.slice(VSCODE.length).split("/")[0];
	return /^[0-9a-f]{40}$/.test(commit) ? commit : undefined;
}

async function cached(event, commit) {
	const name = CACHE_PREFIX + commit;
	if (!cleaned) {
		// The caches of the other commits go, once this one is used.
		cleaned = true;
		event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== name).map((k) => caches.delete(k)))));
	}
	const cache = await caches.open(name);
	const hit = await cache.match(event.request.url, { ignoreVary: true });
	if (hit) {
		return hit;
	}
	const response = await fetch(event.request);
	// Whole answers only (not a range, not an error): as the server sent them, with their CORP.
	if (response.status === 200) {
		event.waitUntil(cache.put(event.request.url, response.clone()).catch(() => {}));
	}
	return response;
}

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
		},
	});
}
