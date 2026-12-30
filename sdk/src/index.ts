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
 * `Pod.boot`, merged into its own options: host processes (the server and the extension host run as WebPod's host
 * node), the pod handed out once its workspace is served, and git's remotes, GitHub's release downloads and Alpine's
 * packages through WebCode's CORS proxy at `origin` (whose PROXY_ORIGINS must list the pod's execution origin, where
 * its net Worker makes the requests).
 */
export function podOptions(options: { origin?: string } = {}): { hostExec: { node: true }; waitFor: "workspace"; network: { corsProxy: string; routes: { host: string; via: "cors-proxy" }[] } } {
	const origin = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	// (web/src/network.ts's hosts)
	const hosts = ["github.com", "gitlab.com", "bitbucket.org", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "dl-cdn.alpinelinux.org"];
	return { hostExec: { node: true }, waitFor: "workspace", network: { corsProxy: origin + "/_proxy", routes: hosts.map((host) => ({ host, via: "cors-proxy" as const })) } };
}

export interface EmbedOptions {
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
	return url.href;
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
	const size = (v: string | number | undefined, d: string) => (v === undefined ? d : typeof v === "number" ? v + "px" : v);
	iframe.style.cssText = "border:0;width:" + size(options.width, "100%") + ";height:" + size(options.height, "600px");
	iframe.src = embedUrl(options);
	const project = options.project && "files" in options.project ? options.project : undefined;
	const pod = typeof options.pod === "object" ? options.pod : undefined;
	const channel = new Channel(iframe, origin, project && { name: project.name, files: project.files }, pod);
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
		const timer = setTimeout(() => done(new EmbedError("WebCode's tab did not answer (is this page's Cross-Origin-Opener-Policy same-origin?)")), READY_TIMEOUT);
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

/**
 * Opens WebCode in a tab of its own on `pod`, a pod of this page, shared with `WEBCODE_ALLOW`: the same files and
 * processes, no pod of its own. `project`: what it opens in the pod (`{ folder }`, or a repository or a template it
 * clones or makes there; files: write them into the pod first). Call it on a click (browsers open tabs on a user's
 * gesture), from a page whose Cross-Origin-Opener-Policy keeps its opener for WebCode's tab: not `same-origin`
 * (`same-origin-allow-popups`, or none; in Chromium, Document-Isolation-Policy isolates a page and keeps it: Firefox and
 * Safari isolate a page, as a pod's needs, only with `same-origin`, so this is for Chromium). WebCode takes pods only
 * from the origins its deployment lists (VITE_WEBCODE_ATTACH_ORIGINS). Resolves once WebCode has attached; when its tab
 * loads again (Reload Window), it attaches again, on a new share. Needs WebCode 0.5.0.
 *
 * `github`: this page's GitHub sign-in, for WebCode's GitHub session in that tab (Accounts, the GitHub extension), or a
 * function that returns it (or none), asked each time the tab loads. WebCode keeps it in that tab's memory only. Its
 * `scopes` are the token's: the GitHub extension uses the session only if they are the ones it asks for
 * (`GITHUB_SCOPES`). Needs a WebCode later than 0.5.1 (CHANGELOG.md); an earlier one ignores it.
 */
export async function openOnPod(project: Exclude<Project, { files: unknown }>, pod: SharedPod, options: { origin?: string; github?: GitHubSession | (() => GitHubSession | undefined | Promise<GitHubSession | undefined>) } = {}): Promise<PodTab> {
	const origin = new URL(options.origin ?? DEFAULT_ORIGIN).origin;
	const url = new URL(embedUrl({ project, origin }));
	const tab = window.open(new URL("/embed/attach.html" + url.search, origin).href, "_blank");
	if (!tab) throw new EmbedError("the browser did not open a tab (openOnPod() needs a click)");
	// The tab's share, a new one each time the attach page loads (a Reload Window too): the tab says it is ready again,
	// and the earlier share is revoked. Listened to until close().
	let share: { revoke(): void } | undefined;
	let attached: ((error?: Error) => void) | undefined;
	const onMessage = (event: MessageEvent) => {
		if (event.source !== tab || event.origin !== origin) return;
		if (event.data?.type === "webcode-attach-ready") {
			share?.revoke();
			const s = pod.share({ allow: WEBCODE_ALLOW });
			share = s;
			const post = (github: GitHubSession | undefined) => {
				// (closed, or the tab loaded again, meanwhile)
				if (share !== s) return;
				tab.postMessage({ type: "webcode-attach", version: PROTOCOL, ...(github ? { github: { accessToken: github.accessToken, scopes: [...github.scopes], account: { id: String(github.account.id), label: github.account.label } } } : {}) }, origin, [s.port]);
			};
			const github = options.github;
			if (typeof github !== "function") post(github);
			else Promise.resolve().then(github).then(post, () => post(undefined));
		} else if (event.data?.type === "webcode-attach-result") {
			attached?.(event.data.error ? new EmbedError(String(event.data.error)) : undefined);
		}
	};
	const close = () => {
		removeEventListener("message", onMessage);
		share?.revoke();
		share = undefined;
	};
	addEventListener("message", onMessage);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => attached?.(new EmbedError("WebCode's tab did not answer (does this page's Cross-Origin-Opener-Policy keep its opener?)")), READY_TIMEOUT);
		attached = (error) => {
			attached = undefined;
			clearTimeout(timer);
			if (error) {
				close();
				reject(error);
			} else resolve();
		};
	});
	return { close };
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

	constructor(iframe: HTMLIFrameElement, origin: string, project: { name?: string; files: Readonly<Record<string, string | Uint8Array>> } | undefined, pod?: SharedPod) {
		this.iframe = iframe;
		this.origin = origin;
		this.project = project;
		this.pod = pod;
		let connect!: () => void;
		let fail!: (e: Error) => void;
		this.connected = new Promise((resolve, reject) => ((connect = resolve), (fail = reject)));
		const timer = setTimeout(() => fail(new EmbedError("WebCode's embed page did not answer (" + origin + ")")), READY_TIMEOUT);
		this.onWindowMessage = (event) => {
			if (event.source !== iframe.contentWindow || event.origin !== origin || event.data?.type !== "webcode-embed-ready") return;
			this.connect().then(() => (clearTimeout(timer), connect()), (e) => (clearTimeout(timer), fail(e)));
		};
		addEventListener("message", this.onWindowMessage);
	}

	/**
	 * A new port for the page that just loaded; the files of the project again (it waits for them); a new share of the
	 * page's pod (attach mode: one per page that attaches).
	 */
	private async connect(): Promise<void> {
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
