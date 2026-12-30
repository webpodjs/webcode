/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embed page (/embed/, docs/embedding.md): WebCode in another site's frame. A pod needs a cross-origin isolated
// page: in Chromium this one isolates itself (Document-Isolation-Policy, as deployed); in other browsers it is when the
// site's page is isolated and lets this frame be (allow="cross-origin-isolated"). Then the page waits for a click
// (unless ?autostart=1: a pod is heavy) and loads the workbench as the app's page does (main.ts, which takes the
// embed's options from the URL: embedOptions.ts). Otherwise it offers to open the project in WebCode, in a tab of its
// own. The SDK (sdk/) drives it over the parent's MessagePort (embedChannel.ts); with ?files, the project's files come
// from it, before the embed starts.
import { listenForSdk } from "./embedChannel";
import { embedderOrigin, embedOptions, embedPodId, filesPodName, onWebCodeSite, openInWebCodeUrl } from "./embedOptions";
import { type EmbedHost, embedSession } from "./embedSession";
import { parseRepo } from "./openFromUrl";
import { checkFiles, projectName } from "./projectFiles";
import { attachPod, attachedLinux } from "./attachedPod";
import { parseGitHubSession } from "./attachedGitHub";
import { parseProvision } from "./provision";
import { PARTITIONS } from "./attachOrigins";
import { partitionOfOrigin } from "./partition";

// A site's partition (partition.ts) is the attach page's for that site, which checks its opener and asks the user: no
// site embeds WebCode there (it would run in that site's storage, with a pod and a configuration of its own).
if (partitionOfOrigin(PARTITIONS, location.origin)) {
	document.body.textContent = "WebCode is not embedded from this address.";
	throw new Error("[webcode] the embed page on a site's partition");
}
// Nor in a page of WebCode's own sites (embedOptions.ts, onWebCodeSite): its frames would have their storage; nor where
// the embedding site is not known (embedderOrigin): its pods and storage are named after it.
if (window.top !== window && embedderOrigin() === "null") {
	document.body.textContent = "WebCode does not know which site embeds it: the iframe needs referrerpolicy=\"origin\" (or a browser that names the top-level page).";
	throw new Error("[webcode] the embed page in a page of an unknown site (Firefox: a frame of a frame, or a parent without a referrer)");
}
if (window.top !== window && onWebCodeSite(embedderOrigin())) {
	document.body.textContent = "WebCode is not embedded in a page of its own sites.";
	throw new Error("[webcode] the embed page in a page of WebCode's own sites (" + embedderOrigin() + ")");
}

const params = new URL(location.href).searchParams;
const options = embedOptions(params, embedderOrigin());
const openUrl = openInWebCodeUrl(params, new URL("./", document.baseURI).href);
// (attach mode: the pod is the embedding page's, which runs it: this page needs no SharedArrayBuffer)
const isolated = globalThis.crossOriginIsolated === true || options.attach;
const waitForFiles = params.has("files");
// ?provision=1: the site's settings, profile, extensions and GitHub sign-in come from the SDK (config.apply), before it starts.
const waitForProvision = params.has("provision");
let provided = false;
let started = false;
if (options.themeType === "light") document.documentElement.classList.add("light");

let attach!: (host: EmbedHost) => void;
embedSession.attach = (host) => attach(host);
const host = new Promise<EmbedHost>((resolve) => (attach = resolve));
const channel = listenForSdk(params.get("origins")?.split(",").filter(Boolean), embedderOrigin(), {
	// The project's files, once, before the embed starts (the SDK gives them again when this page loads again: then
	// they are in the pod already).
	project: (project: { name?: unknown; files?: unknown }) => {
		if (!waitForFiles || embedSession.files || started) return;
		embedSession.files = { name: projectName(project?.name ?? params.get("name")), files: checkFiles(project?.files) };
		render();
	},
	// The site's GitHub sign-in, for the workbench's GitHub session (in memory: attachedGitHub.ts); null or none: no
	// session. Once the embed has started, it is the workbench's at its next load (the SDK gives it again then).
	"github.set": (session: unknown) => {
		const github = parseGitHubSession(session);
		if (session != null && !github) throw Object.assign(new Error("github.set: not a GitHub session"), { code: "EINVAL" });
		if (started) return { applied: false };
		embedSession.github = github;
		return { applied: true };
	},
	// The site's settings, profile and extensions (provision.ts), once, before the embed starts.
	"config.apply": (config: unknown) => {
		if (started) return { applied: false };
		const { provision, dropped } = parseProvision(config, { site: true });
		for (const reason of dropped) console.warn("[webcode] left out of the site's configuration: " + reason);
		embedSession.provision = provision;
		provided = true;
		render();
		return { applied: true, dropped };
	},
	// Attach mode: the embedding page's pod, shared on the port that comes with this request (its pod.share()). The
	// embed starts once it is attached. (A reload of this page gets a new share: the SDK asks again.)
	"pod.attach": async (ports?: readonly MessagePort[]) => {
		const port = ports?.[0];
		if (!options.attach || !port) throw Object.assign(new Error("pod.attach: not an embed of the page's pod (?attach=1), or no port"), { code: "EINVAL" });
		if (started) throw Object.assign(new Error("pod.attach: the embed has a pod"), { code: "EBUSY" });
		const pod = await attachPod(port, embedderOrigin());
		await start(attachedLinux(pod));
	},
	// vm.destroy(): the pod closed, and with deleteStorage what it keeps deleted (a temporary pod keeps nothing); before
	// the embed started, what the project's pod kept from an earlier visit. The embedding page's pod (attach mode) is
	// that page's: the embed detaches from it.
	"pod.dispose": async (opts?: { deleteStorage?: unknown }) => {
		const deleteStorage = opts?.deleteStorage === true;
		if (options.attach) {
			if (deleteStorage) throw Object.assign(new Error("deleteStorage: the pod is the embedding page's"), { code: "EINVAL" });
			if (started) await (await (await host).pod).dispose();
		} else if (started) {
			await (await (await host).pod).dispose({ deleteStorage });
		} else if (deleteStorage && !options.ephemeral) {
			const { deletePodStorage } = await import("./pods");
			await deletePodStorage(embedPodId(embedderOrigin(), podName()));
		}
	},
}, host);
embedSession.onPreview = (preview) => channel.send("preview", preview);

if (!isolated) {
	console.info("[webcode] this frame is not cross-origin isolated: outside Chromium, the page that embeds WebCode needs the headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp, and the iframe allow=\"cross-origin-isolated\" (docs/embedding.md)");
}
render();

/** The placeholder for where the embed is: waiting for its files, for a click, or not able to run here. */
function render(): void {
	document.querySelector(".webcode-embed")?.remove();
	const files = embedSession.files;
	const open: Action | undefined = !waitForFiles ? { label: "Open in WebCode", href: openUrl } : files ? { label: "Open in WebCode", run: () => handoff(files) } : undefined;
	if (options.attach) {
		if (!started) placeholder("Waiting for the page's pod…");
	} else if ((waitForFiles && !files) || (waitForProvision && !provided)) {
		placeholder("Waiting for the project…");
	} else if (!isolated) {
		placeholder("WebCode cannot run in this frame: open it in a tab of its own.", open);
	} else if (options.autostart) {
		void start();
	} else {
		placeholder("VS Code and a Linux pod that runs the project, in this page.", { label: "Start", run: start }, open && { ...open, secondary: true });
	}
}

/**
 * Loads the workbench. A reload of the frame (Reload Window) starts again at once, in the same pod. `linux`: an
 * attached pod's (attach mode), whether it has Linux.
 */
async function start(linux?: boolean): Promise<void> {
	if (started) return;
	started = true;
	document.querySelector(".webcode-embed")?.remove();
	document.documentElement.classList.remove("webcode-embed-waiting", "light");
	const url = new URL(location.href);
	url.searchParams.set("pod", podName());
	url.searchParams.set("autostart", "1");
	if (linux !== undefined) url.searchParams.set("linux", linux ? "1" : "0");
	history.replaceState(history.state, "", url.href);
	await import("./main");
}

/** The pod's name: a project of files has its own (unless ?pod= names one), from its name and files. */
function podName(): string {
	const files = embedSession.files;
	return files && params.get("pod") !== options.podName ? filesPodName(files.name, files.files) : options.podName;
}

/**
 * Open in WebCode for a project of files: the handoff page (handoff.ts) in a tab of its own takes them from this frame,
 * asks the user, then opens WebCode with them.
 */
function handoff(files: { name: string; files: Readonly<Record<string, string | Uint8Array>> }): void {
	const tab = window.open(new URL("embed/handoff.html", document.baseURI).href, "_blank");
	if (!tab) return;
	const onMessage = (event: MessageEvent) => {
		if (event.source !== tab || event.origin !== location.origin) return;
		if (event.data?.type === "webcode-handoff-ready") tab.postMessage({ type: "webcode-handoff", version: 1, project: files }, location.origin);
		else if (event.data?.type === "webcode-handoff-received") removeEventListener("message", onMessage);
	};
	addEventListener("message", onMessage);
}

/** The project's name, as the URL (or the SDK) gives it. */
function title(): string {
	const repo = params.get("repo");
	const r = repo ? parseRepo(repo) : undefined;
	if (r) return r.owner + "/" + r.name + (r.path ? "/" + r.path : "");
	const folder = params.get("folder")?.split("/").filter(Boolean).pop();
	return embedSession.files?.name ?? params.get("name") ?? params.get("template") ?? folder ?? "WebCode";
}

type Action = ({ label: string; run: () => unknown } | { label: string; href: string }) & { secondary?: boolean };

function placeholder(text: string, ...actions: (Action | undefined)[]): void {
	const root = document.createElement("div");
	root.className = "webcode-embed";
	const box = document.createElement("div");
	const icon = document.createElement("img");
	icon.src = "icons/code-192.png";
	icon.alt = "";
	icon.width = icon.height = 48;
	const heading = document.createElement("h1");
	heading.textContent = title();
	const message = document.createElement("p");
	message.textContent = text;
	box.append(icon, heading, message);
	for (const a of actions) if (a) box.append(action(a));
	root.append(box);
	document.body.append(root);
}

function action(a: Action): HTMLElement {
	const className = a.secondary ? "secondary" : "primary";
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
