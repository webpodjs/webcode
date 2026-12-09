/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embed page (/embed/, docs/embedding.md): WebCode in another site's frame. A pod needs a cross-origin isolated
// page: in Chromium this one isolates itself (Document-Isolation-Policy, as deployed); in other browsers it is when the
// site's page is isolated and lets this frame be (allow="cross-origin-isolated"). Then the page waits for a click
// (unless ?autostart=1: a pod is heavy) and loads the workbench as the app's page does (main.ts, which takes the
// embed's options from the URL: embedOptions.ts). Otherwise it offers to open the project in WebCode, in a tab of its
// own.
import { embedderOrigin, embedOptions, openInWebCodeUrl } from "./embedOptions";
import { parseRepo } from "./openFromUrl";

const params = new URL(location.href).searchParams;
const options = embedOptions(params, embedderOrigin());
const openUrl = openInWebCodeUrl(params, new URL("./", document.baseURI).href);
if (options.themeType === "light") document.documentElement.classList.add("light");

if (globalThis.crossOriginIsolated !== true) {
	console.info("[webcode] this frame is not cross-origin isolated: outside Chromium, the page that embeds WebCode needs the headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp, and the iframe allow=\"cross-origin-isolated\" (docs/embedding.md)");
	placeholder("WebCode cannot run in this frame: open it in a tab of its own.", { label: "Open in WebCode", href: openUrl });
} else if (options.autostart) {
	void start();
} else {
	placeholder("VS Code and a Linux pod that runs the project, in this page.", { label: "Start", run: start }, { label: "Open in WebCode", href: openUrl });
}

/** Loads the workbench. A reload of the frame (Reload Window) starts again at once, in the same pod. */
async function start(): Promise<void> {
	document.querySelector(".webcode-embed")?.remove();
	document.documentElement.classList.remove("webcode-embed-waiting", "light");
	const url = new URL(location.href);
	url.searchParams.set("pod", options.podName);
	url.searchParams.set("autostart", "1");
	history.replaceState(history.state, "", url.href);
	await import("./main");
}

/** The project's name, as the URL gives it. */
function projectName(): string {
	const repo = params.get("repo");
	const r = repo ? parseRepo(repo) : undefined;
	if (r) return r.owner + "/" + r.name + (r.path ? "/" + r.path : "");
	const folder = params.get("folder")?.split("/").filter(Boolean).pop();
	return params.get("name") ?? params.get("template") ?? folder ?? "WebCode";
}

type Action = { label: string; run: () => unknown } | { label: string; href: string };

function placeholder(text: string, primary: Action, secondary?: Action): void {
	const root = document.createElement("div");
	root.className = "webcode-embed";
	const box = document.createElement("div");
	const icon = document.createElement("img");
	icon.src = "icons/code-192.png";
	icon.alt = "";
	icon.width = icon.height = 48;
	const title = document.createElement("h1");
	title.textContent = projectName();
	const message = document.createElement("p");
	message.textContent = text;
	box.append(icon, title, message, action(primary, "primary"));
	if (secondary) box.append(action(secondary, "secondary"));
	root.append(box);
	document.body.append(root);
}

function action(a: Action, className: string): HTMLElement {
	if ("href" in a) {
		const link = document.createElement("a");
		link.className = className;
		link.href = a.href;
		link.target = "_blank";
		link.rel = "noopener";
		link.textContent = a.label;
		return link;
	}
	const button = document.createElement("button");
	button.className = className;
	button.textContent = a.label;
	button.onclick = () => void a.run();
	return button;
}
