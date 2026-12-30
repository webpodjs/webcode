/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The attach page (/embed/attach.html, docs/embedding.md "A pod of the page's"): WebCode in a tab of its own on the pod
// of the page that opened it (the SDK's openOnPod(project, pod)), which shares it (WebPod's pod.share()). The page tells
// its opener it is ready; the opener posts the share's port (once), with what it gives besides (its GitHub sign-in, its
// settings, profile and extensions); the page attaches to the pod (attachedPod.ts) and loads the workbench as the app's
// page does (main.ts), on that pod, with ?folder= as its folder. WebCode's page cuts itself off from its opener
// (Cross-Origin-Opener-Policy): this page does not, and boots no pod.
//
// On WebCode's own origin (its settings, its extensions' state: the user's) only the origins of ATTACH_ORIGINS (the
// app's own, and those the deployment names) may give it a pod. On a site's partition, the deployment's partition origin
// for that site's key (PARTITIONS: `https://{key}-code.webpodapps.top`, partition.ts), an origin of that site's alone, any
// site may: its own. Its ready message on WebCode's own origin gives the SDK the partition origins, and the SDK takes the
// tab there. On the partition the page asks the user once whether to open WebCode on that site's pod, and the window's
// title says whose pod it is. It signs in to
// nothing itself (main.ts), as an embed; the opener may give it its GitHub sign-in, which the workbench then has in
// memory (attachedGitHub.ts).
import { ATTACH_ORIGINS, PARTITIONS, acceptsOpener } from "./attachOrigins";
import { attachPod, attachedLinux } from "./attachedPod";
import { parseGitHubSession } from "./attachedGitHub";
import { partitionOfOrigin } from "./partition";
import { FEATURES, parseProvision } from "./provision";

const VERSION = 1;
const opener = window.opener as Window | null;
const message = document.getElementById("webcode-attach")!;
const partition = partitionOfOrigin(PARTITIONS, location.origin);
document.documentElement.classList.add("webcode-attach-waiting");

if (!opener) {
	message.textContent = "This page opens WebCode on the pod of the page that opened it. No page did.";
} else {
	const onMessage = async (event: MessageEvent) => {
		if (event.source !== opener || event.data?.type !== "webcode-attach" || !event.ports[0]) return;
		removeEventListener("message", onMessage);
		const port = event.ports[0];
		const fail = (error: string, code: string, shown = error) => {
			port.close();
			opener.postMessage({ type: "webcode-attach-result", error, code }, event.origin);
			message.textContent = shown;
		};
		if (!acceptsOpener(event.origin, location.origin, ATTACH_ORIGINS, PARTITIONS)) {
			const error = event.origin + " may not open WebCode on its pod" + (partition ? " here" : "");
			return fail(error, "EACCES", error + ".");
		}
		// (all of it checked before the user is asked)
		let given;
		try {
			const { provision, dropped } = parseProvision(event.data.provision, { site: !!partition });
			for (const reason of dropped) console.warn("[webcode] left out of the site's configuration: " + reason);
			given = { provision, ...(partition ? { partition: true } : {}) };
		} catch (e) {
			return fail(String((e as Error)?.message ?? e), "EINVAL");
		}
		const github = parseGitHubSession(event.data.github);
		if (event.data.github != null && !github) return fail("github: not a GitHub session", "EINVAL");
		if (partition && !(await allowed(event.origin))) return fail("the user did not open WebCode on " + event.origin + "'s pod", "EPERM", "WebCode was not opened.");
		try {
			const pod = await attachPod(port, event.origin, { ...given, ...(github ? { github } : {}) });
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
	opener.postMessage({ type: "webcode-attach-ready", version: VERSION, features: PARTITIONS ? [...FEATURES, "partition"] : FEATURES, ...(PARTITIONS && !partition ? { partitions: PARTITIONS } : {}) }, "*");
}

/** The user's choice, once for this site (its partition keeps it): open WebCode on its pod, or not. */
async function allowed(origin: string): Promise<boolean> {
	const KEY = "webcode.attach.allowed";
	if (localStorage.getItem(KEY) === origin) return true;
	const host = new URL(origin).host;
	message.replaceChildren();
	const text = document.createElement("p");
	text.textContent = host + " opens WebCode on its pod.";
	const detail = document.createElement("p");
	detail.className = "detail";
	detail.textContent = "Its files and processes, with settings kept for " + host + " only: none of your WebCode's.";
	const buttons = document.createElement("div");
	const open = document.createElement("button");
	open.className = "primary";
	open.textContent = "Open";
	const cancel = document.createElement("button");
	cancel.textContent = "Cancel";
	buttons.append(open, cancel);
	message.append(text, detail, buttons);
	open.focus();
	const yes = await new Promise<boolean>((resolve) => {
		open.onclick = () => resolve(true);
		cancel.onclick = () => resolve(false);
	});
	message.replaceChildren();
	message.textContent = yes ? "Opening WebCode on " + host + "'s pod…" : "";
	if (yes) localStorage.setItem(KEY, origin);
	return yes;
}
