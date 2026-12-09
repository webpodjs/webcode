/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The handoff page (/embed/handoff.html, docs/embedding.md): a project of files from the page that opened it, another
// site's (the SDK's open()) or an embed's (Open in WebCode). WebCode's page cuts itself off from its opener
// (Cross-Origin-Opener-Policy): this page does not. It tells its opener it is ready and takes the project the opener
// posts (once); then it asks the user, with the site and the files, and on Open keeps the project (handoffStore.ts)
// and becomes WebCode's page with ?import=<id>, which opens it in a new folder of the user's pod, under Workspace
// Trust. Nothing is imported without that click, on this page.
import { storeHandoff } from "./handoffStore";
import { checkFiles, projectName, type ProjectFiles } from "./projectFiles";

const opener = window.opener as Window | null;
const message = document.getElementById("message")!;

if (!opener) {
	message.textContent = "This page opens a project that another page gives WebCode. Nothing was given.";
} else {
	const onMessage = (event: MessageEvent) => {
		if (event.source !== opener || event.data?.type !== "webcode-handoff") return;
		removeEventListener("message", onMessage);
		try {
			const files = checkFiles(event.data.project?.files);
			opener.postMessage({ type: "webcode-handoff-received" }, event.origin);
			ask(event.origin, projectName(event.data.project?.name), files);
		} catch (e) {
			const error = String((e as Error)?.message ?? e);
			opener.postMessage({ type: "webcode-handoff-received", error }, event.origin);
			message.textContent = "The project could not be opened: " + error;
		}
	};
	addEventListener("message", onMessage);
	opener.postMessage({ type: "webcode-handoff-ready", version: 1 }, "*");
}

/** Asks whether to open the project that `origin` gives; opens it on Open. */
function ask(origin: string, name: string, files: ProjectFiles): void {
	const count = Object.keys(files).length;
	const bytes = Object.values(files).reduce((n, f) => n + (typeof f === "string" ? new TextEncoder().encode(f).length : f.byteLength), 0);
	message.textContent = origin + " gives WebCode a project, " + name + ": " + count + (count === 1 ? " file, " : " files, ") + size(bytes) + ". Open it in a new folder of your pod? It opens in Restricted Mode: nothing of it runs until you trust it.";
	const open = button("Open", true);
	const cancel = button("Cancel", false);
	open.onclick = async () => {
		open.disabled = cancel.disabled = true;
		try {
			const id = await storeHandoff({ name, files });
			location.replace(new URL("./?import=" + id, document.baseURI).href);
		} catch (e) {
			message.textContent = "The project could not be kept: " + String((e as Error)?.message ?? e);
		}
	};
	cancel.onclick = () => {
		open.remove();
		cancel.remove();
		message.textContent = "Nothing was opened. You can close this tab.";
	};
	open.focus();
}

function button(label: string, primary: boolean): HTMLButtonElement {
	const b = document.createElement("button");
	b.textContent = label;
	b.className = primary ? "primary" : "";
	document.body.append(b);
	return b;
}

function size(bytes: number): string {
	return bytes < 1024 ? bytes + " B" : bytes < 1 << 20 ? Math.round(bytes / 1024) + " KB" : (bytes / (1 << 20)).toFixed(1) + " MB";
}
