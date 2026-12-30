/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// WebCode's embedding SDK (docs/embedding.md): WebCode in an iframe of the page, driven over a MessagePort, or a
// project opened in WebCode in a tab of its own. No dependencies; the same module is served by WebCode itself, at
// <origin>/embed/sdk.js.

/** A project: a git repository, a template, files given here, or a folder of the embed's pod. */
export type Project =
	| { readonly repo: string; readonly ref?: string }
	| { readonly template: string; readonly name?: string }
	| { readonly files: Readonly<Record<string, string | Uint8Array>>; readonly name?: string }
	| { readonly folder: string };

/**
 * A pod of this page (WebPod's `Pod`, 0.8.0 and later): the embed, or WebCode's tab, attaches to it through one of its
 * shares (`pod.share()`) and runs on it, booting none of its own. Only its `share` is used.
 */
export interface SharedPod {
	share(options: { allow: Readonly<Record<string, boolean>>; onDetach?: "hangup" | "kill" | "keep" }): { readonly port: MessagePort; revoke(): void };
}

/**
 * What WebCode asks of a pod it attaches to (the share's `allow`): its files, its processes (the server, terminals,
 * tasks), its network (the editor's connection to the server, previews), host processes' trees (the server's files).
 */
export const WEBCODE_ALLOW: Readonly<Record<string, boolean>> = Object.freeze({ fs: true, spawn: true, net: true, hostExec: true });

/**
 * What a page that boots a pod for WebCode (`embed(element, { pod })`, `openOnPod(project, pod)`) passes to
 * `Pod.boot`, merged into its own options: WebCode's image, `node-fast` (node, npm and wpm, with which WebCode
 * registers its tools: git, ripgrep, Python), unless `image` names another (WebPod 0.8.2's `Pod.boot` boots a
 * built-in image by name from its execution origin; an earlier one takes the name as a label only: boot with the Vite
 * plugin's `bootPod` there); host processes (the server and the
 * extension host run as WebPod's host node), the pod handed out once its workspace is served, and git's remotes,
 * GitHub's release downloads and Alpine's packages through WebCode's CORS proxy at `origin` (whose PROXY_ORIGINS must
 * list the pod's execution origin, where its net Worker makes the requests).
 */
export function podOptions(options: { origin?: string; image?: string } = {}): { image: string; hostExec: { node: true }; waitFor: "workspace"; network: { corsProxy: string; routes: { host: string; via: "cors-proxy" }[] } } {
	const origin = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	// (web/src/network.ts's hosts)
	const hosts = ["github.com", "gitlab.com", "bitbucket.org", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "dl-cdn.alpinelinux.org"];
	return { image: options.image ?? "node-fast", hostExec: { node: true }, waitFor: "workspace", network: { corsProxy: origin + "/_proxy", routes: hosts.map((host) => ({ host, via: "cors-proxy" as const })) } };
}

/** An extension for WebCode to install into the pod: a gallery id (Open VSX: `publisher.name`, or `publisher.name@1.2.3`), or a VSIX's bytes. */
export type ExtensionSpec = string | { readonly id: string; readonly version?: string; readonly preRelease?: boolean } | { readonly vsix: Uint8Array };

/**
 * What a site gives WebCode besides its pod, for an embed (`embed`) and for WebCode's tab on its pod (`openOnPod`) alike.
 * It is the site's, in the site's storage: none of it reaches the user's own WebCode. Needs WebCode 0.7.0 at `origin`
 * (an earlier one: an `EmbedError` of code `ENOSYS`, but for `openOnPod`'s `github`, which WebCode 0.6.0 takes).
 */
export interface Provision {
	/**
	 * The page's GitHub sign-in, for WebCode's GitHub session (the Accounts menu, the GitHub extension, git's credentials
	 * for github.com), or a function that returns it (or none), asked each time WebCode's page loads. WebCode keeps it in
	 * that page's memory only. Its `scopes` are the token's: the GitHub extension uses the session only if they are the
	 * ones it asks for (`GITHUB_SCOPES`). `null`: none (WebCode signs in to nothing itself in an embed, nor on a pod of
	 * the page's).
	 */
	readonly github?: GitHubSession | null | (() => GitHubSession | null | undefined | Promise<GitHubSession | null | undefined>);
	/**
	 * Default settings (`settings.json`'s keys), over WebCode's and the URL's; the user's own settings in that storage still
	 * win. Workspace Trust's (`security.*`) and `window.title` are left out. At most 64 KB as JSON.
	 */
	readonly settings?: Readonly<Record<string, unknown>>;
	/** A VS Code profile: an exported `.code-profile`'s contents (its JSON, or the object), which the workbench makes and uses. */
	readonly profile?: { readonly name?: string; readonly contents: string | object };
	/**
	 * Extensions to install into the pod (`~/.webcode/extensions`) once the editor is there, those the pod has already
	 * left alone: from the gallery (an embed then has one), or VSIXs. Up to 20, a VSIX up to 50 MB.
	 */
	readonly extensions?: readonly ExtensionSpec[];
}

export interface EmbedOptions extends Provision {
	readonly project?: Project;
	/** Files to open, relative to the project's folder; the first one is focused. */
	readonly openFile?: string | readonly string[];
	/** `both`, `preview`: the project's server in the Simple Browser as soon as its port is forwarded. */
	readonly view?: "editor" | "preview" | "both";
	/** `dark`, `light`, `hc`, or a theme's id. */
	readonly theme?: string;
	/** `false`: no activity bar, no side bar. */
	readonly sidebar?: boolean;
	/** `false`: no panel; `true`: a terminal shown; a command to run in it once the project is there and trusted. */
	readonly terminal?: boolean | string;
	/** The editor does not save. */
	readonly readonly?: boolean;
	/** Installing a project's dependencies (`webcode.openFromUrl.installDependencies`). */
	readonly install?: "auto" | "never" | "prompt";
	/** Wait for a click on Start before the pod boots (default `true`). */
	readonly clickToStart?: boolean;
	/**
	 * The pod's id: embeds with the same one share a pod. Default: the project's own. Or a pod of this page
	 * (`SharedPod`): the embed runs on it, shared with `WEBCODE_ALLOW`, and starts once attached (no click, no
	 * cross-origin isolation needed in the embed); `ephemeral` and `linux` are the pod's then. Needs WebCode 0.5.0.
	 */
	readonly pod?: string | SharedPod;
	/**
	 * A pod that keeps nothing: in memory, gone when the embed goes (each tab its own). `maxBytes`: the most its
	 * workspace and its home folder may each hold (whole MiB). Needs WebCode 0.3.0 at `origin` (an older one keeps it).
	 */
	readonly ephemeral?: boolean | { readonly maxBytes?: number };
	/**
	 * `false`: a pod without Linux (WebPod's host-only pod): node, npm and the tools run in the browser, with no engine
	 * or image to download; a native program needs Linux. Default `true`. Needs WebCode 0.3.0 at `origin` (an older
	 * one boots Linux).
	 */
	readonly linux?: boolean;
	/** WebCode's origin. Default `https://code.webpod.top`. */
	readonly origin?: string;
	/** The iframe's size (CSS: a number is pixels). Default 100% by 600px. */
	readonly width?: string | number;
	readonly height?: string | number;
}

export interface DirEntry {
	readonly name: string;
	readonly type: "file" | "dir" | "symlink" | "other";
}

export interface Stat {
	readonly type: "file" | "dir" | "symlink" | "other";
	readonly size: number;
	/** Milliseconds since the epoch. */
	readonly mtime: number;
}

/** A problem the editor reports (the Problems view's). */
export interface Problem {
	/** Relative to the project's folder. */
	readonly path: string;
	readonly line: number;
	readonly column: number;
	readonly severity: "error" | "warning" | "info" | "hint";
	readonly message: string;
	readonly source?: string;
}

/** A process of the pod: its output (stdout and stderr, as text), its exit code. */
export interface Run {
	readonly output: ReadableStream<string>;
	/** The exit code; null when a signal ended it. */
	readonly exit: Promise<number | null>;
	kill(): Promise<void>;
}

/** A port of the pod forwarded as a preview: its address. */
export interface Preview {
	readonly port: number;
	readonly url: string;
}

/** An error of the embed: `code` is the pod's errno name (`ENOENT`...) when it has one. */
export class EmbedError extends Error {
	readonly code?: string;
	constructor(message: string, code?: string) {
		super(message);
		this.name = "EmbedError";
		this.code = code;
	}
}

/**
 * The embed. Its calls wait until the embed has started (Start, or `clickToStart: false`): the pod and the editor are
 * there then. Paths are relative to the project's folder (an absolute one must be in it).
 */
export interface VM {
	readonly iframe: HTMLIFrameElement;
	readonly fs: {
		readFile(path: string): Promise<string>;
		readFile(path: string, encoding: null): Promise<Uint8Array>;
		writeFile(path: string, data: string | Uint8Array): Promise<void>;
		readdir(path: string): Promise<DirEntry[]>;
		mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
		rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
		stat(path: string): Promise<Stat>;
	};
	/** Runs a command of the pod in the project's folder (or `cwd`, relative to it). */
	run(command: string, args?: readonly string[], options?: { cwd?: string; env?: Readonly<Record<string, string>> }): Run;
	/** Called with each port forwarded as a preview, the ones forwarded already first. Returns a function that stops it. */
	onPreview(listener: (preview: Preview) => void): () => void;
	/** The problems the editor reports in the project. */
	diagnostics(): Promise<Problem[]>;
	readonly editor: {
		open(path: string, options?: { line?: number; column?: number }): Promise<void>;
	};
	/**
	 * Removes the iframe. `deleteStorage`: first the embed closes its pod and deletes what the pod keeps in the site's
	 * storage (its files, settings, tools; an ephemeral pod keeps nothing), also when it has not started (what an earlier
	 * visit kept); the iframe goes whether that worked or not. Needs WebCode 0.3.0 at `origin` (an older one fails with
	 * `ENOSYS`).
	 */
	destroy(options?: { deleteStorage?: boolean }): Promise<void>;
}

const DEFAULT_ORIGIN = "https://code.webpod.top";
const PROTOCOL = 1;
/** How long the embed page has to say it is there. */
const READY_TIMEOUT = 30000;

/** The URL of the embed page with `options`: for a site that writes the iframe itself (a project of files needs embed()). */
export function embedUrl(options: EmbedOptions = {}): string {
	const url = new URL("/embed/", options.origin ?? DEFAULT_ORIGIN);
	const set = (key: string, value: string | undefined) => value !== undefined && url.searchParams.set(key, value);
	const project = options.project;
	if (project && "repo" in project) {
		set("repo", project.repo);
		set("ref", project.ref);
	} else if (project && "template" in project) {
		set("template", project.template);
		set("name", project.name);
	} else if (project && "files" in project) {
		set("files", "1");
		set("name", project.name);
	} else if (project && "folder" in project) {
		set("folder", project.folder);
	}
	const files = typeof options.openFile === "string" ? [options.openFile] : options.openFile ?? [];
	for (const file of files) url.searchParams.append("file", file);
	set("view", options.view);
	set("theme", options.theme);
	set("sidebar", options.sidebar === undefined ? undefined : options.sidebar ? "1" : "0");
	set("terminal", options.terminal === undefined ? undefined : options.terminal === true ? "1" : options.terminal === false ? "0" : options.terminal);
	set("readonly", options.readonly ? "1" : undefined);
	set("install", options.install);
	set("autostart", options.clickToStart === false ? "1" : undefined);
	if (typeof options.pod === "object") set("attach", "1");
	else set("pod", options.pod);
	const maxBytes = typeof options.ephemeral === "object" ? options.ephemeral.maxBytes : undefined;
	set("ephemeral", !options.ephemeral ? undefined : maxBytes ? Math.ceil(maxBytes / 1048576) + "M" : "1");
	set("linux", options.linux === false ? "0" : undefined);
	// (the embed waits for them: config.apply)
	set("provision", provides(options) ? "1" : undefined);
	return url.href;
}

/** Whether `options` give WebCode anything of the site's besides its pod (Provision). */
function provides(options: Provision): boolean {
	return options.github !== undefined || options.settings !== undefined || options.profile !== undefined || options.extensions !== undefined;
}

/** The features a site's options need of WebCode (its pages' ready messages list those it has). */
function needs(options: Provision): string[] {
	return [
		...(options.github !== undefined ? ["github"] : []),
		...(options.settings !== undefined ? ["config.settings"] : []),
		...(options.profile !== undefined ? ["config.profile"] : []),
		...(options.extensions !== undefined ? ["config.extensions"] : []),
	];
}

/** `config.apply`'s params: the provision as it goes over the channel. */
function configOf(options: Provision): Record<string, unknown> {
	return {
		...(options.settings !== undefined ? { settings: options.settings } : {}),
		...(options.profile !== undefined ? { profile: { name: options.profile.name, contents: typeof options.profile.contents === "string" ? options.profile.contents : JSON.stringify(options.profile.contents) } } : {}),
		...(options.extensions !== undefined ? { extensions: options.extensions.map((e) => (typeof e === "string" ? { id: e } : e)) } : {}),
	};
}

/** The GitHub session of `github` (asked now, when it is a function), as it goes over the channel; null: none. */
async function githubOf(github: Provision["github"]): Promise<Record<string, unknown> | null> {
	return sessionOf(typeof github === "function" ? await Promise.resolve().then(github).catch(() => undefined) : github);
}

function sessionOf(session: GitHubSession | null | undefined): Record<string, unknown> | null {
	return session ? { accessToken: session.accessToken, scopes: [...session.scopes], account: { id: String(session.account.id), label: session.account.label } } : null;
}

/** An EmbedError of code ENOSYS when WebCode (its page's `features`) lacks one that `options` need. */
function missing(features: readonly string[], options: Provision, what: string): EmbedError | undefined {
	const lacking = needs(options).filter((f) => !features.includes(f));
	return lacking.length ? new EmbedError(what + " lacks " + lacking.join(", ") + " (it needs WebCode 0.7.0)", "ENOSYS") : undefined;
}

/**
 * Replaces `element` (or the element of that id) with an iframe of WebCode's embed page, and resolves once the embed
 * is there to be driven (it may still wait for Start).
 */
export async function embed(element: HTMLElement | string, options: EmbedOptions = {}): Promise<VM> {
	const target = typeof element === "string" ? document.getElementById(element) : element;
	if (!target) throw new EmbedError("no element " + String(element));
	const origin = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	const iframe = document.createElement("iframe");
	if (target.id) iframe.id = target.id;
	iframe.title = "WebCode";
	iframe.allow = "cross-origin-isolated; clipboard-read; clipboard-write";
	// The embed page names its pods after the embedding site: where the browser does not name the top-level page
	// (Firefox), the referrer is its only word for it.
	iframe.referrerPolicy = "origin";
	const size = (v: string | number | undefined, d: string) => (v === undefined ? d : typeof v === "number" ? v + "px" : v);
	iframe.style.cssText = "border:0;width:" + size(options.width, "100%") + ";height:" + size(options.height, "600px");
	iframe.src = embedUrl(options);
	const project = options.project && "files" in options.project ? options.project : undefined;
	const pod = typeof options.pod === "object" ? options.pod : undefined;
	const channel = new Channel(iframe, origin, project && { name: project.name, files: project.files }, pod, options);
	target.replaceWith(iframe);
	await channel.connected;
	return channel.vm();
}

/**
 * Opens `project` in WebCode in a tab of its own: the user's own WebCode, which the page has no hold on afterwards.
 * Call it on a click: browsers open tabs on a user's gesture. A project of files goes through WebCode's handoff page,
 * which asks the user first; it resolves once that page has the files. The page must not cut itself off from the tabs
 * it opens (Cross-Origin-Opener-Policy: same-origin does).
 */
export async function open(project: Project, options: { origin?: string } = {}): Promise<void> {
	const origin = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	if (!("files" in project)) {
		const url = new URL(embedUrl({ project, origin }));
		window.open(new URL("/" + url.search, origin).href, "_blank", "noopener");
		return;
	}
	// WebCode's page cuts itself off from its opener (Cross-Origin-Opener-Policy): a page of its own takes the files.
	const tab = window.open(origin + "/embed/handoff.html", "_blank");
	if (!tab) throw new EmbedError("the browser did not open a tab (open() needs a click)");
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => done(new EmbedError("WebCode's tab did not answer (is this page's Cross-Origin-Opener-Policy same-origin?)", "ETIMEDOUT")), READY_TIMEOUT);
		const done = (error?: Error) => {
			clearTimeout(timer);
			removeEventListener("message", onMessage);
			if (error) reject(error);
			else resolve();
		};
		const onMessage = (event: MessageEvent) => {
			if (event.source !== tab || event.origin !== origin) return;
			if (event.data?.type === "webcode-handoff-ready") {
				tab.postMessage({ type: "webcode-handoff", version: PROTOCOL, project: { name: project.name, files: project.files } }, origin);
			} else if (event.data?.type === "webcode-handoff-received") {
				done(event.data.error ? new EmbedError(String(event.data.error)) : undefined);
			}
		};
		addEventListener("message", onMessage);
	});
}

/** A GitHub sign-in of this page's, for WebCode's tab on its pod (openOnPod's `github`). */
export interface GitHubSession {
	/** An OAuth token of the account. */
	readonly accessToken: string;
	/** The token's scopes. */
	readonly scopes: readonly string[];
	readonly account: { readonly id: string | number; readonly label: string };
}

/** The scopes VS Code's GitHub extension asks for: a session of a token with these is the one it uses. */
export const GITHUB_SCOPES: readonly string[] = Object.freeze(["repo", "workflow", "user:email", "read:user"]);

/** WebCode in a tab of its own on a pod of this page (openOnPod): ends with `close()`, or when either page goes. */
export interface PodTab {
	/** Ends WebCode's hold on the pod (its share): its server and terminals end, and the tab's workbench loses its server. */
	close(): void;
}

/** openOnPod's options: WebCode's origin, where its tab keeps its storage, and what the page gives besides its pod. */
export interface PodTabOptions extends Provision {
	/** WebCode's origin. Default `https://code.webpod.top`. */
	readonly origin?: string;
	/**
	 * Where WebCode's tab keeps its settings and the workbench's state. `site` (the default): this site's partition, an
	 * origin of its own that WebCode's deployment names for the site's key (`partitionKey(location.origin)`; on
	 * code.webpod.top, `https://<key>-code.webpodapps.top`), apart from the user's WebCode and from other sites; any site
	 * may, and the user is asked once there. `shared`: WebCode's own origin, with the user's settings, for the origins
	 * WebCode's deployment lists only (VITE_WEBCODE_ATTACH_ORIGINS), as before WebCode 0.7.0.
	 */
	readonly partition?: "site" | "shared";
}

/**
 * The partition of a site (`origin`: an origin, or a URL), as WebCode and WebDSH name it: SHA-256 of the origin, its
 * first 16 hex digits. Its pods in an embed are `embed-<key>-<name>`; WebCode's tab on its pods is on the origin
 * WebCode's deployment names for the key (`https://<key>-code.webpodapps.top`).
 */
export function partitionKey(origin: string): string {
	let serialized: string;
	try {
		serialized = new URL(origin).origin;
	} catch {
		serialized = origin;
	}
	return sha256Hex(new TextEncoder().encode(serialized)).slice(0, 16);
}

/**
 * Opens WebCode in a tab of its own on `pod`, a pod of this page, shared with `WEBCODE_ALLOW`: the same files and
 * processes, no pod of its own. `project`: what it opens in the pod (`{ folder }`, or a repository or a template it
 * clones or makes there; files: write them into the pod first). Call it on a click (browsers open tabs on a user's
 * gesture), from a page whose Cross-Origin-Opener-Policy keeps its opener for WebCode's tab: not `same-origin`
 * (`same-origin-allow-popups`, or none; in Chromium, Document-Isolation-Policy isolates a page and keeps it: Firefox and
 * Safari isolate a page, as a pod's needs, only with `same-origin`, so this is for Chromium). Resolves once WebCode has
 * attached (in a site's partition the first time, once the user chose Open there); when its tab loads again (Reload
 * Window), it attaches again, on a new share, with what `options` give asked again. Needs WebCode 0.5.0; `github`
 * 0.6.0; the partition and the rest of Provision 0.7.0.
 */
export async function openOnPod(project: Exclude<Project, { files: unknown }>, pod: SharedPod, options: PodTabOptions = {}): Promise<PodTab> {
	const app = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	const search = new URL(embedUrl({ project, origin: app })).search;
	// WebCode's own attach page first: its ready message names the deployment's partition origins, and the tab goes on
	// to this site's (`site`), which is the one to answer then.
	let origin = app;
	const tab = window.open(new URL("/embed/attach.html" + search, app).href, "_blank");
	if (!tab) throw new EmbedError("the browser did not open a tab (openOnPod() needs a click)");
	// The tab's share, a new one each time the attach page loads (a Reload Window too): the tab says it is ready again,
	// and the earlier share is revoked. Listened to until close().
	let share: { revoke(): void } | undefined;
	let attached: ((error?: Error) => void) | undefined;
	let ready = false;
	// (READY_TIMEOUT again for the partition's page, a second load)
	let waitAgain = () => {};
	const onMessage = (event: MessageEvent) => {
		if (event.source !== tab || event.origin !== origin) return;
		if (event.data?.type === "webcode-attach-ready") {
			ready = true;
			share?.revoke();
			share = undefined;
			// (WebCode 0.6.0 lists no features, and takes github)
			const features: string[] = Array.isArray(event.data.features) ? event.data.features : ["pod.attach", "github"];
			const error = missing(features, options, "WebCode at " + origin);
			if (error) return void attached?.(error);
			if (options.partition !== "shared" && origin === app) {
				const site = typeof event.data.partitions === "string" ? partitionOrigin(event.data.partitions, location.origin) : undefined;
				if (!site) return void attached?.(new EmbedError("WebCode at " + app + " has no sites' partitions (it needs WebCode 0.7.0, deployed with them; or partition: \"shared\")", "ENOSYS"));
				origin = site;
				ready = false;
				tab.location.href = new URL("/embed/attach.html" + search, site).href;
				waitAgain();
				return;
			}
			const s = pod.share({ allow: WEBCODE_ALLOW });
			share = s;
			const post = (github: Record<string, unknown> | null) => {
				// (closed, or the tab loaded again, meanwhile)
				if (share !== s) return;
				const provision = configOf(options);
				tab.postMessage({ type: "webcode-attach", version: PROTOCOL, ...(github ? { github } : {}), ...(Object.keys(provision).length ? { provision } : {}) }, origin, [s.port]);
			};
			if (typeof options.github === "function") void githubOf(options.github).then(post);
			else post(sessionOf(options.github));
		} else if (event.data?.type === "webcode-attach-result") {
			attached?.(event.data.error ? new EmbedError(String(event.data.error), typeof event.data.code === "string" ? event.data.code : undefined) : undefined);
		}
	};
	const close = () => {
		removeEventListener("message", onMessage);
		share?.revoke();
		share = undefined;
	};
	addEventListener("message", onMessage);
	await new Promise<void>((resolve, reject) => {
		// The tab has READY_TIMEOUT to say it is there; then as long as it is open (the user chooses there, in a site's
		// partition the first time).
		let timer: ReturnType<typeof setTimeout> | undefined;
		waitAgain = () => {
			clearTimeout(timer);
			timer = setTimeout(() => ready || attached?.(new EmbedError("WebCode's tab did not answer (does this page's Cross-Origin-Opener-Policy keep its opener?)", "ETIMEDOUT")), READY_TIMEOUT);
		};
		waitAgain();
		const watch = setInterval(() => tab.closed && attached?.(new EmbedError("WebCode's tab was closed", "ECANCELED")), 1000);
		attached = (error) => {
			attached = undefined;
			clearTimeout(timer);
			clearInterval(watch);
			if (error) {
				close();
				reject(error);
			} else resolve();
		};
	});
	return { close };
}

/** The origin of WebCode's tab for the pods of `site`: WebCode's partition origins (`https://{key}-code.webpodapps.top`) for its key. */
function partitionOrigin(partitions: string, site: string): string | undefined {
	try {
		const url = new URL(partitions.replace("{key}", partitionKey(site)));
		return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(partitionKey(site)) ? url.origin : undefined;
	} catch {
		return undefined;
	}
}

const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of `data`, in lowercase hex (synchronous: openOnPod needs the key in a click's handler). */
function sha256Hex(data: Uint8Array): string {
	const length = data.length;
	const blocks = Math.ceil((length + 9) / 64);
	const bytes = new Uint8Array(blocks * 64);
	bytes.set(data);
	bytes[length] = 0x80;
	const view = new DataView(bytes.buffer);
	view.setUint32(bytes.length - 8, Math.floor(length / 0x20000000));
	view.setUint32(bytes.length - 4, (length * 8) >>> 0);
	const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
	const w = new Uint32Array(64);
	for (let block = 0; block < blocks; block++) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(block * 64 + i * 4);
		for (let i = 16; i < 64; i++) {
			const a = w[i - 15], b = w[i - 2];
			const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
			const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
		}
		let [a, b, c, d, e, f, g, hh] = h;
		for (let i = 0; i < 64; i++) {
			const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
			const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
			const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
			const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
			hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
		}
		h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
	}
	return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

/** The embed's MessagePort, connected again when the embed page loads again (Reload Window). */
class Channel {
	readonly connected: Promise<void>;
	private port: MessagePort | undefined;
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private readonly runs = new Map<number, { output: ReadableStreamDefaultController<string>; exit(code: number | null): void }>();
	private readonly previews = new Set<(preview: Preview) => void>();
	private readonly forwarded = new Map<number, Preview>();
	private readonly onWindowMessage: (event: MessageEvent) => void;
	private readonly iframe: HTMLIFrameElement;
	private readonly origin: string;
	private readonly project: { name?: string; files: Readonly<Record<string, string | Uint8Array>> } | undefined;
	/** A pod of this page the embed runs on (attach mode), and its share with the embed page that loaded last. */
	private readonly pod: SharedPod | undefined;
	private share: { revoke(): void } | undefined;
	/** What the site gives besides its pod (Provision), given again each time the embed page loads. */
	private readonly provision: Provision;

	constructor(iframe: HTMLIFrameElement, origin: string, project: { name?: string; files: Readonly<Record<string, string | Uint8Array>> } | undefined, pod: SharedPod | undefined, provision: Provision) {
		this.iframe = iframe;
		this.origin = origin;
		this.project = project;
		this.pod = pod;
		this.provision = provision;
		let connect!: () => void;
		let fail!: (e: Error) => void;
		this.connected = new Promise((resolve, reject) => ((connect = resolve), (fail = reject)));
		const timer = setTimeout(() => fail(new EmbedError("WebCode's embed page did not answer (" + origin + ")", "ETIMEDOUT")), READY_TIMEOUT);
		this.onWindowMessage = (event) => {
			if (event.source !== iframe.contentWindow || event.origin !== origin || event.data?.type !== "webcode-embed-ready") return;
			const features: string[] = Array.isArray(event.data.features) ? event.data.features : [];
			this.connect(features).then(() => (clearTimeout(timer), connect()), (e) => (clearTimeout(timer), fail(e)));
		};
		addEventListener("message", this.onWindowMessage);
	}

	/**
	 * A new port for the page that just loaded; the files of the project again (it waits for them); a new share of the
	 * page's pod (attach mode: one per page that attaches); the site's GitHub sign-in (asked again), settings, profile and
	 * extensions, before the embed starts (it waits for them: ?provision=1).
	 */
	private async connect(features: readonly string[]): Promise<void> {
		this.port?.close();
		this.share?.revoke();
		this.share = undefined;
		for (const p of this.pending.values()) p.reject(new EmbedError("the embed loaded again"));
		this.pending.clear();
		const { port1, port2 } = new MessageChannel();
		this.port = port1;
		port1.onmessage = (event) => this.receive(event.data);
		this.iframe.contentWindow!.postMessage({ type: "webcode-embed-connect", version: PROTOCOL }, this.origin, [port2]);
		if (this.project) await this.request("project", this.project);
		if (provides(this.provision)) {
			const error = missing(features, this.provision, "WebCode's embed page at " + this.origin);
			if (error) throw error;
			if (this.provision.github !== undefined) await this.request("github.set", await githubOf(this.provision.github));
			await this.request("config.apply", configOf(this.provision));
		}
		if (this.pod) {
			const share = this.pod.share({ allow: WEBCODE_ALLOW });
			this.share = share;
			// (it answers once attached: the embed starts then)
			void this.requestWith([share.port], "pod.attach").catch(() => {});
		}
	}

	private receive(message: { id?: number; result?: unknown; error?: { message: string; code?: string }; event?: string; data?: any }): void {
		if (message.id !== undefined) {
			const p = this.pending.get(message.id);
			this.pending.delete(message.id);
			if (message.error) p?.reject(new EmbedError(message.error.message, message.error.code));
			else p?.resolve(message.result);
		} else if (message.event === "preview") {
			this.forwarded.set(message.data.port, message.data);
			for (const l of this.previews) l(message.data);
		} else if (message.event === "github.request" && this.provision.github !== undefined) {
			// (the embed asks for the site's GitHub sign-in again: WebDSH's embed does when git's credentials are refused)
			void githubOf(this.provision.github).then((session) => this.request("github.set", session)).catch(() => {});
		} else if (message.event === "run.output") {
			this.runs.get(message.data.id)?.output.enqueue(message.data.text);
		} else if (message.event === "run.exit") {
			const run = this.runs.get(message.data.id);
			this.runs.delete(message.data.id);
			run?.output.close();
			run?.exit(message.data.code);
		}
	}

	request(method: string, ...params: unknown[]): Promise<any> {
		return this.requestWith([], method, ...params);
	}

	/** A request whose message transfers `transfer` (a share's port). */
	private requestWith(transfer: Transferable[], method: string, ...params: unknown[]): Promise<any> {
		const port = this.port;
		if (!port) return Promise.reject(new EmbedError("the embed is not connected"));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			port.postMessage({ id, method, params }, transfer);
		});
	}

	vm(): VM {
		const fs = {
			readFile: (path: string, encoding?: null) => this.request("fs.readFile", path, encoding === null ? null : "utf8"),
			writeFile: (path: string, data: string | Uint8Array) => this.request("fs.writeFile", path, data),
			readdir: (path: string) => this.request("fs.readdir", path),
			mkdir: (path: string, options?: { recursive?: boolean }) => this.request("fs.mkdir", path, options ?? {}),
			rm: (path: string, options?: { recursive?: boolean; force?: boolean }) => this.request("fs.rm", path, options ?? {}),
			stat: (path: string) => this.request("fs.stat", path),
		} as VM["fs"];
		return {
			iframe: this.iframe,
			fs,
			run: (command, args = [], options = {}) => this.run(command, args, options),
			onPreview: (listener) => {
				this.previews.add(listener);
				for (const p of this.forwarded.values()) listener(p);
				return () => void this.previews.delete(listener);
			},
			diagnostics: () => this.request("diagnostics"),
			editor: { open: (path, options) => this.request("editor.open", path, options ?? {}) },
			destroy: async (options = {}) => {
				// A pod of this page (attach mode) is this page's to dispose: the embed only lets go of it.
				if (options.deleteStorage && this.pod) throw new EmbedError("deleteStorage: the pod is this page's (dispose it)", "EINVAL");
				try {
					// The embed closes its pod and deletes what it keeps; without deleteStorage the iframe just goes.
					if (options.deleteStorage && this.port) await this.request("pod.dispose", { deleteStorage: true });
				} finally {
					this.close();
				}
			},
		};
	}

	private close(): void {
		removeEventListener("message", this.onWindowMessage);
		this.port?.close();
		this.port = undefined;
		this.share?.revoke();
		this.share = undefined;
		this.iframe.remove();
	}

	private run(command: string, args: readonly string[], options: { cwd?: string; env?: Readonly<Record<string, string>> }): Run {
		let output!: ReadableStreamDefaultController<string>;
		const stream = new ReadableStream<string>({ start: (c) => void (output = c) });
		let exited!: (code: number | null) => void;
		let failed!: (e: Error) => void;
		const exit = new Promise<number | null>((resolve, reject) => ((exited = resolve), (failed = reject)));
		const started: Promise<number> = this.request("run", command, [...args], options).then((id: number) => {
			this.runs.set(id, { output, exit: exited });
			return id;
		});
		started.catch((e) => {
			output.error(e);
			failed(e);
		});
		return { output: stream, exit, kill: async () => void (await this.request("run.kill", await started)) };
	}
}
