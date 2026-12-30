/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embed page's URL (/embed/, docs/embedding.md): what it asks of the workbench besides the project (?repo=,
// ?template=: openFromUrl.ts) and the folder (?folder=: workspace.ts), and the embed's pod.
import { partitionKey } from "./partition.ts";

/** What an embed's URL asks for. */
export interface EmbedOptions {
	/** The pod: the embedding site's, of its name (embedPodId). */
	readonly podId: string;
	/** The pod's name: `?pod=`, else the project's own (a hash of its parameters), the same from visit to visit. */
	readonly podName: string;
	/** `?autostart=1`: start without the click. */
	readonly autostart: boolean;
	/**
	 * `?attach=1`: the embedding page's pod, which it shares with the embed (the SDK's `embed(element, { pod })`,
	 * attachedPod.ts): the embed boots none, waits for it instead of a click, and needs no cross-origin isolation.
	 */
	readonly attach: boolean;
	/**
	 * `?ephemeral=1`: a pod that keeps nothing (WebPod's ephemeral pod: in memory, gone with the page, each tab its own);
	 * `?ephemeral=<n>M`: with at most n MiB in the workspace and in the home folder each.
	 */
	readonly ephemeral?: true | { readonly maxBytes: number };
	/** `?file=` (repeated): files to open, relative to the project's folder; the first one is focused. */
	readonly files: readonly string[];
	/** `?sidebar=0` (and `?view=preview` without `?sidebar=1`): no activity bar, no side bar. */
	readonly sidebar: boolean;
	/** `?terminal=`: `0` the panel closed, `1` a terminal shown, else a command to run in it; unset, as the workbench has it. */
	readonly terminal?: boolean | string;
	/** `?theme=` dark, light or hc: the workbench's first colors, before its theme loads. */
	readonly themeType?: "dark" | "light" | "hcDark";
	/** The embed's settings (the workbench's configurationDefaults; the user's own settings in the embed still win). */
	readonly configurationDefaults: Record<string, unknown>;
}

const THEMES: Record<string, { id: string; type: "dark" | "light" | "hcDark" }> = {
	dark: { id: "Dark Modern", type: "dark" },
	light: { id: "Light Modern", type: "light" },
	hc: { id: "Default High Contrast", type: "hcDark" },
};

/** A pod's name the page takes (part of the pod's id: its storage, its remote authority `webpod+<id>`). */
const POD_NAME = /^[\w.-]{1,40}$/;

/** The parameters that say which project an embed has: the same ones, the same pod. */
const PROJECT = ["repo", "ref", "template", "name", "folder", "workspace"];

/**
 * An embed's pod: `embed-<the embedding site's partition key>-<name>` (partition.ts). Never one of the app's own
 * (`default`, the user's), and never another site's, even where the browser does not partition a frame's storage by
 * its site.
 */
export function embedPodId(embedder: string, name: string): string {
	return "embed-" + partitionKey(embedder) + "-" + name;
}

/**
 * The origin of the site that embeds the page: the top-level page's (`location.ancestorOrigins`: Chromium, Safari),
 * else, in a frame of the top-level page, the parent's (`document.referrer`: the SDK's iframe has
 * `referrerpolicy="origin"`); the page's own when it is not in a frame. "null" when it is not known (Firefox in a
 * frame of a frame, a parent whose referrer policy leaves it out): the embed page does not start then (embed.ts).
 */
export function embedderOrigin(): string {
	if (window.top === window) return location.origin;
	const ancestors = location.ancestorOrigins;
	if (ancestors?.length) return ancestors[ancestors.length - 1];
	if (window.parent !== window.top) return "null";
	try {
		return new URL(document.referrer).origin;
	} catch {
		return "null";
	}
}

/**
 * The sites of WebCode's own pages (webpod.top: code.webpod.top, staging.webpod.top) and of the sites' partitions
 * (webpodapps.top: docs/embedding.md, "Sites apart"). The browser keeps a frame's storage by the top-level site: in a
 * page of one of them the embed's frames of the execution origin and of the previews would have that site's, the user's
 * pods and previews in WebCode, or those of every site's tab.
 */
const WEBCODE_SITES = ["webpod.top", "webpodapps.top"];

/** Whether `origin` is of one of WebCode's sites (WEBCODE_SITES): its host is the site's name or one under it. */
export function onWebCodeSite(origin: string): boolean {
	let host: string;
	try {
		host = new URL(origin).hostname;
	} catch {
		return false;
	}
	return WEBCODE_SITES.some((site) => host === site || host.endsWith("." + site));
}

/** The options of the embed page's URL, in a page of `embedder` (embedderOrigin). */
export function embedOptions(params: URLSearchParams, embedder: string): EmbedOptions {
	const pod = params.get("pod");
	const podName = pod && POD_NAME.test(pod) ? pod : hash(JSON.stringify(PROJECT.map((p) => params.get(p))));
	const view = params.get("view");
	const sidebar = params.has("sidebar") ? params.get("sidebar") !== "0" : view !== "preview";
	const terminal = params.get("terminal");
	const theme = params.get("theme");
	const known = theme ? THEMES[theme] : undefined;
	const install = params.get("install");
	const ephemeral = params.get("ephemeral");
	const mib = Number(/^([1-9]\d{0,5})M$/.exec(ephemeral ?? "")?.[1] ?? 0);
	return {
		podId: embedPodId(embedder, podName),
		podName,
		autostart: params.get("autostart") === "1",
		attach: params.get("attach") === "1",
		...(mib ? { ephemeral: { maxBytes: mib * 1048576 } } : ephemeral === "1" ? { ephemeral: true as const } : {}),
		files: params.getAll("file").map(relativePath).filter((f): f is string => f !== undefined).slice(0, 20),
		sidebar,
		...(terminal === null || terminal === "" ? {} : { terminal: terminal === "0" ? false : terminal === "1" ? true : terminal }),
		...(known ? { themeType: known.type } : {}),
		configurationDefaults: {
			// Not the app: no start page.
			"webcode.welcome.showOnStartup": false,
			"workbench.colorTheme": theme && theme.length <= 100 ? known?.id ?? theme : THEMES.dark.id,
			...(sidebar ? {} : { "workbench.activityBar.location": "hidden" }),
			...(params.get("readonly") === "1" ? { "files.readonlyInclude": { "**": true } } : {}),
			...(install === "auto" || install === "never" || install === "prompt" ? { "webcode.openFromUrl.installDependencies": install } : {}),
			// The project's server in the Simple Browser as soon as its port is forwarded, beside the editor.
			...(view === "both" || view === "preview" ? { "remote.otherPortsAttributes": { onAutoForward: "openPreview" } } : {}),
		},
	};
}

/** The URL of "Open in WebCode": the same project in the app, in a tab of its own (by URL: ?repo=, ?template=). */
export function openInWebCodeUrl(params: URLSearchParams, appRoot: string): string {
	const url = new URL(appRoot);
	for (const key of ["repo", "ref", "template", "name"]) {
		const value = params.get(key);
		if (value) url.searchParams.set(key, value);
	}
	return url.href;
}

/** A path below the project's folder: no `..`, no empty or `.` segment (a leading `/` or `./` is dropped). */
function relativePath(path: string): string | undefined {
	const segments = path.replace(/^\.?\/+/, "").split("/");
	return segments.every((s) => s !== "" && s !== "." && s !== "..") ? segments.join("/") : undefined;
}

/**
 * The pod's name for a project of files from the SDK (?files), unless ?pod= names one: one of its own, from its name
 * and files, the same from visit to visit while they stay the same.
 */
export function filesPodName(name: string, files: Readonly<Record<string, string | Uint8Array>>): string {
	const parts: (string | Uint8Array)[] = [name];
	for (const path of Object.keys(files).sort()) parts.push("\0" + path + "\0", files[path]);
	return "files-" + hash(...parts);
}

/** FNV-1a, 32 bits, in base 36, of strings (their UTF-16 code units) and bytes. */
function hash(...parts: (string | Uint8Array)[]): string {
	let h = 0x811c9dc5;
	for (const part of parts) {
		for (let i = 0; i < part.length; i++) {
			h ^= typeof part === "string" ? part.charCodeAt(i) : part[i];
			h = Math.imul(h, 0x01000193);
		}
	}
	return (h >>> 0).toString(36);
}
