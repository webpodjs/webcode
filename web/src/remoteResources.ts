// The workbench's remote resources (icons, fonts, themes of the pod's extensions: what VS Code loads
// by URL) are answered from the page, through the pod's files: the service worker
// (public/webcode-sw.js) hands each request at <base>/_remote-resource to the page, and the
// workbench (IWorkbenchConstructionOptions.remoteResourceProvider) reads the file and responds.
import type { RemoteResourceProvider, RemoteResourceRequest } from "./workbench";

const SW_URL = new URL("webcode-sw.js", document.baseURI);
const RESOURCE_PATH = new URL("_remote-resource", document.baseURI).pathname;
/** How long the first visit waits for the service worker to take the page. */
const CLAIM_TIMEOUT_MS = 3000;

type Listener = (request: RemoteResourceRequest) => void;

/**
 * Registers the service worker and makes the provider. Resolves once the worker controls the page (at
 * once after the first visit), or after a short wait without one: the workbench then works without
 * the pod's extension resources until the next load.
 */
export async function createRemoteResourceProvider(): Promise<RemoteResourceProvider | undefined> {
	if (!("serviceWorker" in navigator)) {
		return undefined;
	}
	const listeners = new Set<Listener>();
	const pending: RemoteResourceRequest[] = [];
	navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
		const data = event.data as { type?: string; url?: string } | undefined;
		const port = event.ports[0];
		if (data?.type !== "webcode-remote-resource" || !data.url || !port) {
			return;
		}
		const url = new URL(data.url);
		const request: RemoteResourceRequest = {
			// The workbench reads the query as written in the URL (it decodes it itself).
			uri: { scheme: url.protocol.slice(0, -1), authority: url.host, path: url.pathname, query: url.search.slice(1), fragment: "" },
			respondWith(status, body, headers) {
				port.postMessage({ status, body, headers }, [body.buffer as ArrayBuffer]);
			},
		};
		if (listeners.size) {
			listeners.forEach((l) => l(request));
		} else {
			pending.push(request);
		}
	});
	navigator.serviceWorker.startMessages();
	try {
		await navigator.serviceWorker.register(SW_URL, { scope: new URL("./", document.baseURI).pathname });
	} catch (e) {
		console.error("[webcode] the service worker for remote resources did not register", e);
		return undefined;
	}
	if (!navigator.serviceWorker.controller) {
		const taken = new Promise<void>((resolve) => navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true }));
		const claim = navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage("webcode-claim"));
		await Promise.race([taken, claim.then(() => taken), new Promise((resolve) => setTimeout(resolve, CLAIM_TIMEOUT_MS))]);
	}
	return {
		path: RESOURCE_PATH,
		onDidReceiveRequest(listener: Listener) {
			listeners.add(listener);
			pending.splice(0).forEach((r) => listener(r));
			return { dispose: () => listeners.delete(listener) };
		},
	};
}
