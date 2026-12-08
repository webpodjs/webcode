// The workbench's URL callbacks (IURLCallbackProvider): a sign-in that opens another site comes back to
// callback.html on the app's origin, which hands the URL to the workbench through localStorage. The page is cross-origin
// isolated (COOP: same-origin), so the window a sign-in opens has no opener to post to; both share the app's storage.
// The same mechanism as upstream's web workbench (src/vs/code/browser/workbench/workbench.ts).
import type { UriComponents } from "./workbench";

type Listener = (uri: unknown) => void;

const KEYS = ["scheme", "authority", "path", "query", "fragment"] as const;
const storageKey = (id: number) => "vscode-web.url-callbacks[" + id + "]";

export interface UrlCallbackProvider {
	readonly onCallback: (listener: Listener) => { dispose(): void };
	create(options?: Partial<UriComponents>): unknown;
}

/** `revive` turns the stored components into the workbench's URI; `parse` parses a URL string into one. */
export function createUrlCallbackProvider(
	callbackUrl: string,
	uri: { revive(components: UriComponents): unknown; parse(value: string): unknown },
): UrlCallbackProvider {
	let nextId = 0;
	const pending = new Set<number>();
	const listeners = new Set<Listener>();
	let listening = false;

	const check = () => {
		for (const id of [...pending]) {
			const value = localStorage.getItem(storageKey(id));
			if (value === null) continue;
			pending.delete(id);
			localStorage.removeItem(storageKey(id));
			try {
				const revived = uri.revive(JSON.parse(value));
				for (const l of listeners) l(revived);
			} catch (e) {
				console.error("[webcode] bad URL callback", e);
			}
		}
		if (!pending.size && listening) {
			window.removeEventListener("storage", check);
			listening = false;
		}
	};

	return {
		onCallback(listener) {
			listeners.add(listener);
			return { dispose: () => void listeners.delete(listener) };
		},
		create(options = {}) {
			const id = ++nextId;
			const url = new URL(callbackUrl);
			url.searchParams.set("vscode-reqid", String(id));
			for (const key of KEYS) {
				const value = options[key];
				if (value) url.searchParams.set("vscode-" + key, value);
			}
			localStorage.removeItem(storageKey(id));
			pending.add(id);
			if (!listening) {
				window.addEventListener("storage", check);
				listening = true;
			}
			return uri.parse(url.href);
		},
	};
}
