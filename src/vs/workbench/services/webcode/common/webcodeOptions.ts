/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IWebCodeRemoteEnvironmentOptions } from './webcodeRemoteEnvironment.js';

/**
 * The subset of a WebPod `Pod` (from `@webpodjs/sdk`) the workbench uses. The workbench does
 * not depend on the SDK package: the embedder page boots the pod and passes it in. Add the members
 * a workbench service needs here.
 */
export interface IWebPod {
	readonly id: string;
	readonly fs: IWebPodFs;
	readonly net: IWebPodNet;
	/**
	 * The boot's stages (WebPod 0.5): the pod is handed out once its workspace is served (`waitFor: "workspace"`); `host`
	 * resolves once host processes can run, and a process spawned before then is routed only then (its `runner` unset).
	 */
	readonly ready?: { readonly host: Promise<void> };
	/**
	 * Host processes' events (WebPod 0.6): `needsguest`, a pod without a guest asked for a program only Linux would run
	 * (`pid`: the host process whose spawn it was, null for the page's own).
	 */
	readonly hostExec?: { on?(event: 'needsguest', listener: (event: IWebPodNeedsGuest) => void): () => void };
	spawn(command: string, args?: string[], options?: IWebPodSpawnOptions): IWebPodProcess;
}

/** WebPod's `needsguest` event: `reason` is why it needs a guest (`not found on the host`, `native executable`, ...). */
export interface IWebPodNeedsGuest {
	readonly pid: number | null;
	readonly argv: readonly string[];
	readonly reason: string;
}

export type WebPodFileType = 'file' | 'dir' | 'symlink' | 'other';

export interface IWebPodStat {
	readonly type: WebPodFileType;
	readonly size: number;
	readonly mode: number;
	/** Milliseconds since the epoch. */
	readonly mtime: number;
}

export interface IWebPodDirEntry {
	readonly name: string;
	readonly type: WebPodFileType;
}

export interface IWebPodFsEvent {
	/** `overflow`: events were lost below `path`. */
	readonly type: 'create' | 'modify' | 'delete' | 'overflow';
	readonly path: string;
}

/** `pod.fs`: the guest's files, by absolute guest paths. */
export interface IWebPodFs {
	readFile(path: string): Promise<Uint8Array>;
	createReadStream(path: string): ReadableStream<Uint8Array>;
	writeFile(path: string, data: Uint8Array | string, options?: { mode?: number; durable?: boolean }): Promise<void>;
	readdir(path: string): Promise<IWebPodDirEntry[]>;
	mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<void>;
	rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
	stat(path: string): Promise<IWebPodStat>;
	lstat(path: string): Promise<IWebPodStat>;
	rename(from: string, to: string): Promise<void>;
	readlink(path: string): Promise<string>;
	/**
	 * `exclude` (WebPod 0.5): globs in `files.watcherExclude`'s syntax, relative to `path` (`/` first: absolute), whose
	 * changes the pod does not send.
	 */
	watch(path: string, listener: (events: IWebPodFsEvent[]) => void, options?: { recursive?: boolean; exclude?: readonly string[] }): Promise<{ close(): Promise<void> }>;
}

export type WebPodSignal = 'SIGHUP' | 'SIGINT' | 'SIGQUIT' | 'SIGKILL' | 'SIGUSR1' | 'SIGUSR2' | 'SIGTERM' | 'SIGCONT' | 'SIGSTOP' | 'SIGTSTP' | 'SIGWINCH';

export interface IWebPodSpawnOptions {
	cwd?: string;
	env?: Record<string, string>;
	pty?: boolean | { cols: number; rows: number };
	stdin?: Uint8Array | string;
	outputBuffer?: number;
}

export interface IWebPodExitStatus {
	readonly code: number | null;
	readonly signal: WebPodSignal | null;
}

export interface IWebPodProcess {
	readonly pid: Promise<number>;
	readonly stdin: WritableStream<Uint8Array>;
	readonly stdout: ReadableStream<Uint8Array>;
	readonly stderr: ReadableStream<Uint8Array>;
	readonly exit: Promise<IWebPodExitStatus>;
	kill(signal?: WebPodSignal): Promise<void>;
	resize(size: { cols: number; rows: number }): Promise<void>;
	readonly runner?: 'guest' | 'host';
}

/** A listening TCP port of the pod (`pod.net.on('listen')`). */
export interface IWebPodListen {
	readonly port: number;
	/** As the process gave it: `0.0.0.0`, `::`, `127.0.0.1`, `::1`. */
	readonly address: string;
	readonly runner: 'host' | 'guest';
	readonly pid: number | null;
	readonly command?: string;
}

/** `pod.net`. */
export interface IWebPodNet {
	/**
	 * A URL that serves the guest's port `port` (a preview, on an origin of its own; the same for a pod and port from
	 * load to load). `startRetry`: for how many seconds a navigation answered 502, 503 or 504 shows that the server
	 * is starting and is tried again (WebPod's default 20).
	 */
	expose(port: number, options?: { startRetry?: number | boolean }): Promise<string>;
	/** Withdraws the preview of `port` (WebPod 0.3.4 and later). */
	unexpose?(port: number): void;
	/**
	 * Ports that start (`listen`) and stop (`close`) listening; a new `listen` listener first gets the
	 * open ones (WebPod 0.3.4 and later: host processes' ports; the guest's with agents that watch them).
	 */
	on?(event: 'listen' | 'close', listener: (e: IWebPodListen) => void): () => void;
	/** The ports that listen now (WebPod 0.3.4 and later). */
	listening?(): Promise<IWebPodListen[]>;
}

/**
 * Files of the pod that `pod.fs` does not see: a read-only tree of host processes (the server's, at its
 * prefix), which the page reads itself. Paths are absolute; errors carry the errno names of `pod.fs`.
 */
export interface IWebCodeReadOnlyTree {
	/** Where it is mounted, `/opt/webcode-server`: this path and the ones below it are the tree's. */
	readonly root: string;
	/** Follows links. */
	stat(path: string): Promise<IWebPodStat>;
	lstat(path: string): Promise<IWebPodStat>;
	readdir(path: string): Promise<IWebPodDirEntry[]>;
	readFile(path: string): Promise<Uint8Array>;
	readlink(path: string): Promise<string>;
}

/**
 * What the embedder page passes to the workbench as `IWorkbenchConstructionOptions.webcode`.
 */
export interface IWebCodeOptions {
	/** The pod, booting in parallel with the workbench; resolves once it is ready. */
	readonly pod: Promise<IWebPod>;
	/** The pod's id; the remote authority is `webpod+<podId>`. */
	readonly podId: string;
	/** The workspace folder, an absolute path in the pod (for example `/workspace`). */
	readonly workspaceRoot: string;
	/** The shell of terminals. Default `/bin/sh -l`. */
	readonly shell?: { readonly path: string; readonly args?: readonly string[] };
	/** Environment of terminals, over the image's. */
	readonly env?: Readonly<Record<string, string>>;
	/**
	 * How search starts ripgrep in the pod: `command` with `args` before ripgrep's own. Default
	 * {@link DEFAULT_RIPGREP_COMMAND}.
	 */
	readonly ripgrep?: { readonly command: string; readonly args?: readonly string[] };
	/** Read-only trees of host processes that the workbench reads from the page (the server's files). */
	readonly readOnlyTrees?: readonly IWebCodeReadOnlyTree[];
	/** Where the pod's remote server keeps its data; the page starts the server with the same folders. */
	readonly remoteEnvironment?: IWebCodeRemoteEnvironmentOptions;
	/** A project to clone or create in the pod, from the page's URL (`?repo=`, `?template=`): its folder is the one opened. */
	readonly openFromUrl?: IWebCodeOpenFromUrl;
	/**
	 * A page of the embedder's site that shows a preview full-window, in a frame (`?url=<preview>&pod=<id>&port=<n>`).
	 * A preview opened in a browser tab goes there: previews work only in frames of the page's site (browsers partition
	 * the preview origin's service worker by the top-level site).
	 */
	readonly previewPage?: string;
	/**
	 * What of the pod is kept only in memory in this tab, from WebPod's `pod.backend.storage` once the pod is up (null:
	 * WebPod does not say): the workbench tells the user (contrib/webcode/browser/webcodePodStorage.ts).
	 */
	readonly storage?: Promise<IWebCodePodStorage | null>;
	/**
	 * A phone, a tablet or a device of 4 GB of memory or less (the page's `constrainedDevice`): the workbench starts less
	 * on its own there (a repository folder's git extension: once the Source Control view opens, webcodeGit.ts).
	 */
	readonly constrainedDevice?: boolean;
	/** The page is WebCode's embed page (`/embed/`), in another site's frame: what its URL asks for (docs/embedding.md). */
	readonly embed?: IWebCodeEmbed;
	/** The pods kept where this page's pods run (WebPod's storage), for Manage Pods; not in an embed. */
	readonly pods?: IWebCodePods;
	/**
	 * `false`: the pod boots no Linux (WebPod's host-only pod: `webcode.pod.linux`, `?linux=0`); everything in it runs as
	 * host processes, and a program that needs Linux is not there (contrib/webcode/browser/webcodeNeedsLinux.ts).
	 * Default `true`.
	 */
	readonly linux?: boolean;
}

/** A pod that has storage where this page's pods run (WebPod's `Pod.listStorage`). */
export interface IWebCodePodInfo {
	readonly id: string;
	/** A tab has it now (this one, or another). */
	readonly inUse: boolean;
	/** About how many bytes its files hold. */
	readonly bytes?: number;
}

/** The pods' storage, where this page's pods run: the execution origin's. */
export interface IWebCodePods {
	list(): Promise<readonly IWebCodePodInfo[]>;
	/** Deletes what a pod keeps; fails with `EBUSY` while a tab has it. */
	delete(id: string): Promise<void>;
	/** Closes this tab's pod and deletes what it keeps, then loads the page again: the pod starts empty. */
	deleteThis(): Promise<void>;
	/** The page's URL for a pod (in a tab of its own). */
	urlOf(id: string): string;
	/** The tool packages the pods share where they run (WebPod 0.6's `Pod.listSharedStorage`); absent before. */
	sharedTools?(): Promise<readonly IWebCodeSharedTool[]>;
	/** Deletes shared tool packages, by integrity (`true`: all); those a pod uses stay (`inUse`). */
	deleteSharedTools?(tools: readonly string[] | true): Promise<{ readonly removed: readonly string[]; readonly inUse: readonly string[] }>;
}

/** A tool package the pods share (WebPod's `SharedToolInfo`). */
export interface IWebCodeSharedTool {
	readonly name: string;
	readonly version: string;
	readonly integrity: string;
	readonly bytes: number;
	/** When a pod last used it (ms since the epoch). */
	readonly lastUsed: number;
	readonly inUse: boolean;
}

/**
 * Why a part of the pod's storage is not kept (WebPod's `FsEphemeral`); `''`: it is. `workspace`: /workspace
 * (`shared`: kept, by another tab of the pod that serves it to this one); `data`: the rest of the pod's files.
 */
export interface IWebCodePodStorage {
	readonly workspace: '' | 'locked' | 'no-opfs' | 'shared' | 'stalled' | string;
	readonly data: '' | 'locked' | 'memory' | 'stalled' | string;
	/**
	 * The pod had storage in its execution origin (`executionHost`) and this boot found none: the browser deleted it (ms
	 * since the epoch: when the page first saw it, and when a boot last found it).
	 */
	readonly lost?: { readonly since: number; readonly seen: number; readonly executionHost?: string };
	/** An ephemeral pod (an embed's `ephemeral`): it keeps nothing, as the page asked. */
	readonly ephemeral?: boolean;
}

/** What an embed's URL asks of the workbench (`?file=`, `?sidebar=`, `?terminal=`). */
export interface IWebCodeEmbed {
	/** Files to open (absolute paths in the pod) once the project is there; the first one is focused. */
	readonly files: readonly string[];
	/** `false`: the side bar hidden. */
	readonly sidebar: boolean;
	/**
	 * `false`: the panel closed; `true`: a terminal of the folder shown; a command: run in a terminal of the folder
	 * once the project is there and the folder is trusted, in place of the offer to install the project's dependencies.
	 */
	readonly terminal?: boolean | string;
	/** Called with each port the workbench forwards as a preview (the embed's SDK, `vm.onPreview`). */
	readonly onPreview?: (preview: { readonly port: number; readonly url: string }) => void;
	/** `?ephemeral`: the pod keeps nothing (each tab its own, gone with the page). */
	readonly ephemeral?: boolean;
}

/**
 * `?repo=` (a git repository to clone into `dir`) or `?template=` (a template to make in `dir`); `folder` is opened.
 * `files`: a project of files that the page has written into `dir` already (the embed's SDK, a handoff).
 */
export type IWebCodeOpenFromUrl =
	| { readonly kind: 'repo'; readonly url: string; readonly host: string; readonly owner: string; readonly name: string; readonly ref?: string; readonly path?: string; readonly dir: string; readonly folder: string }
	| { readonly kind: 'template'; readonly template: string; readonly name: string; readonly dir: string; readonly folder: string }
	| { readonly kind: 'files'; readonly name: string; readonly dir: string; readonly folder: string };

/**
 * ripgrep as WebPod's tool package (`wpm install rg`) through host node: its launcher run by
 * `node` is a host process that runs ripgrep's WebAssembly on the host. (`pod.spawn('rg')` would
 * start the launcher in the guest first.) Change it once `pod.spawn` runs tool packages on the host.
 */
export const DEFAULT_RIPGREP_COMMAND = { command: 'node', args: ['/root/.webpod/bin/rg'] };

/** git as WebPod's tool package (compat/tools.json), through host node as ripgrep: how the workbench runs git itself. */
export const DEFAULT_GIT_COMMAND = { command: 'node', args: ['/root/.webpod/bin/git'] };

export const WEBPOD_AUTHORITY_PREFIX = 'webpod+';

export function webPodAuthority(podId: string): string {
	return WEBPOD_AUTHORITY_PREFIX + podId;
}

/** The pod id of a `webpod+<podId>` authority, or undefined for any other authority. */
export function parseWebPodAuthority(authority: string | undefined): string | undefined {
	return authority?.startsWith(WEBPOD_AUTHORITY_PREFIX) ? authority.slice(WEBPOD_AUTHORITY_PREFIX.length) : undefined;
}

/** `options.webcode` of the workbench's construction options, when the page gave a pod. */
export function getWebCodeOptions(options: object | undefined): IWebCodeOptions | undefined {
	const webcode = (options as { webcode?: IWebCodeOptions } | undefined)?.webcode;
	return webcode?.pod && typeof webcode.podId === 'string' ? webcode : undefined;
}
