// One tab per pod: the pod's host processes (the server, its extension host, node in terminals) run only in
// the tab that holds the pod's workspace (WebPod's shareTabs), so WebCode opens a pod in one tab at a time. A
// Web Lock per pod says which tab has it; another tab of the same pod offers to take it over: the tab that has
// it closes its pod (its workspace goes to the next holder) and the new tab starts afresh (server, terminals
// and extension host included). Editors' unsaved changes come back from the workbench's backups.

const LOCK_PREFIX = "webcode-pod:";
const CHANNEL_PREFIX = "webcode-pod:";

type Message = { type: "takeover"; from: string };

/**
 * Says that this tab shows another page's pod (attach mode: that page holds it), for the page's life: the preview tab
 * (public/preview.html) looks for this pod's lock, held by any tab, to tell whether the previews still have a tab. A
 * shared hold: tabs attached to the same pod each have one.
 */
export function showPod(podId: string): void {
	if (!("locks" in navigator)) return;
	void navigator.locks.request(LOCK_PREFIX + podId, { mode: "shared" }, () => new Promise<void>(() => { }));
}

/** This tab's hold of a pod. */
export interface PodTab {
	/** Called once when another tab asks for the pod: close it, then the hold is released. */
	onTakeover(close: () => Promise<void>): void;
}

/**
 * Holds the pod for this tab before anything boots it. Resolves at once when no other tab has it; otherwise
 * shows the takeover prompt and resolves once the user took it over and the other tab let it go.
 */
export async function holdPod(podId: string): Promise<PodTab> {
	if (!("locks" in navigator) || typeof BroadcastChannel !== "function") {
		return { onTakeover() { } };
	}
	const name = LOCK_PREFIX + podId;
	const channel = new BroadcastChannel(CHANNEL_PREFIX + podId);
	const self = Math.random().toString(36).slice(2);
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	const hold = (wait: boolean) => new Promise<boolean>((resolve) => {
		void navigator.locks.request(name, wait ? {} : { ifAvailable: true }, async (lock) => {
			resolve(!!lock);
			if (lock) {
				await released;
			}
		});
	});

	if (!(await hold(false))) {
		await prompt(podId);
		channel.postMessage({ type: "takeover", from: self } satisfies Message);
		showOverlay(podId, "Waiting for the other tab to close the pod…", undefined);
		await hold(true);
		hideOverlay();
	}

	let close: (() => Promise<void>) | undefined;
	channel.onmessage = async (event: MessageEvent<Message>) => {
		if (event.data?.type !== "takeover" || event.data.from === self) {
			return;
		}
		channel.onmessage = null;
		showOverlay(podId, "This pod is open in another tab now.", { label: "Use it here", run: () => location.reload() });
		try {
			await close?.();
		} catch (e) {
			console.error("[webcode] closing the pod for another tab", e);
		}
		release();
	};
	// A page that goes into the back/forward cache (Safari keeps it there frozen, with what it holds) lets go of the
	// pod, as WebPod lets go of its storage and locks then: another tab can open it. The page loads again when it comes
	// back (WebPod reloads it too, its pod released).
	addEventListener("pagehide", (event) => {
		if (event.persisted) {
			channel.onmessage = null;
			release();
		}
	});
	addEventListener("pageshow", (event) => {
		if (event.persisted) {
			location.reload();
		}
	});
	return {
		onTakeover(c) {
			close = c;
		},
	};
}

/** Asks whether to take the pod over from the tab that has it. Resolves when the user chooses so. */
function prompt(podId: string): Promise<void> {
	return new Promise((resolve) => showOverlay(podId, "This pod is open in another tab. A pod runs in one tab at a time.", { label: "Use it here", run: resolve }));
}

let overlay: HTMLElement | undefined;

function showOverlay(podId: string, text: string, action: { label: string; run: () => void } | undefined): void {
	hideOverlay();
	overlay = document.createElement("div");
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-label", text);
	overlay.style.cssText = "position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px;background:rgba(30,30,30,.92);color:#ccc;font:14px system-ui,sans-serif";
	const title = document.createElement("div");
	title.style.cssText = "font-size:16px;color:#fff";
	title.textContent = "WebCode — pod " + podId;
	const message = document.createElement("div");
	message.textContent = text;
	overlay.append(title, message);
	if (action) {
		const button = document.createElement("button");
		button.textContent = action.label;
		button.style.cssText = "padding:6px 14px;border:0;border-radius:2px;background:#0e639c;color:#fff;font:inherit;cursor:pointer";
		button.onclick = () => action.run();
		overlay.append(button);
		queueMicrotask(() => button.focus());
	}
	document.body.append(overlay);
}

function hideOverlay(): void {
	overlay?.remove();
	overlay = undefined;
}
