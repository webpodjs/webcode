/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The attach page (/embed/attach.html, docs/embedding.md "A pod of the page's"): WebCode in a tab of its own on the pod
// of the page that opened it (the SDK's openOnPod(project, pod)), which shares it (WebPod's pod.share()). The page tells
// its opener it is there; the opener posts the share's port (once); the page attaches to the pod (attachedPod.ts) and
// loads the workbench as the app's page does (main.ts), on that pod, with ?folder= as its folder. WebCode's page cuts
// itself off from its opener (Cross-Origin-Opener-Policy): this page does not, and boots no pod.
//
// This page is WebCode's own origin (its settings, its extensions' state): only the origins of ATTACH_ORIGINS (the
// app's own, and those the deployment names) may give it a pod. It signs in to nothing itself (main.ts), as an embed;
// such a page may give it its GitHub sign-in with the pod, which the workbench then has in memory (attachedGitHub.ts).
import { ATTACH_ORIGINS, acceptsOpener } from "./attachOrigins";
import { attachPod, attachedLinux } from "./attachedPod";
import { parseGitHubSession } from "./attachedGitHub";

const VERSION = 1;
const opener = window.opener as Window | null;
const message = document.getElementById("webcode-attach")!;
document.documentElement.classList.add("webcode-attach-waiting");

if (!opener) {
	message.textContent = "This page opens WebCode on the pod of the page that opened it. No page did.";
} else {
	const onMessage = async (event: MessageEvent) => {
		if (event.source !== opener || event.data?.type !== "webcode-attach" || !event.ports[0]) return;
		removeEventListener("message", onMessage);
		if (!acceptsOpener(event.origin, location.origin, ATTACH_ORIGINS)) {
			event.ports[0].close();
			opener.postMessage({ type: "webcode-attach-result", error: event.origin + " may not open WebCode on its pod" }, event.origin);
			message.textContent = event.origin + " may not open WebCode on its pod.";
			return;
		}
		try {
			const pod = await attachPod(event.ports[0], event.origin, parseGitHubSession(event.data.github));
			opener.postMessage({ type: "webcode-attach-result" }, event.origin);
			const url = new URL(location.href);
			url.searchParams.set("linux", attachedLinux(pod) ? "1" : "0");
			history.replaceState(history.state, "", url.href);
			message.remove();
			document.documentElement.classList.remove("webcode-attach-waiting");
			await import("./main");
		} catch (e) {
			const error = String((e as Error)?.message ?? e);
			opener.postMessage({ type: "webcode-attach-result", error }, event.origin);
			message.textContent = "WebCode could not attach to the pod: " + error;
		}
	};
	addEventListener("message", onMessage);
	// (nothing secret: the opener posts the port to this page's origin only)
	opener.postMessage({ type: "webcode-attach-ready", version: VERSION }, "*");
}
