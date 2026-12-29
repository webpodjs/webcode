// The Node side of the editor: the VS Code server (REH) and its extension host as WebPod host processes.
//
// The server's files are a read-only tree for host processes (server/pack.mjs: server-tree.json and its chunks),
// mounted at its prefix (/opt/webcode-server) over npm's tree, the image's. The page reads the chunks it has (kept in
// the Cache API by their hashes) from its start and downloads the others once the pod is up (constrained devices: once
// the server is needed), and adds the tree to the pod's host processes once both are there (pod.hostExec.addTree). It then starts the server, listening on a port of the pod; the workbench connects to it
// through the pod (pod-socket.ts). The pod is handed out once its workspace is served (waitFor "workspace"): the
// workbench lists and reads the files before the net Worker and host processes are up; the server starts once they are
// (its spawn waits for them), and does not wait for the guest.
import type { Pod } from "@webpodjs/sdk";
import { createPodWebSocketFactory } from "./pod-socket";
import { bootsLinux, LINUX_STORAGE_KEY } from "./podMode";
import type { WebSocketFactory } from "./workbench";
import { attachedPod } from "./attachedPod";

/** Where the page serves the packed server (server-tree.json, its chunks). */
const SERVER_URL = new URL("webcode-server/", document.baseURI).href;
/** The server's port in the pod: this one, or in another page's pod (attach mode) the first free one from it. */
const PORT = 8000;

/** The first port from `from` (to `from` + 99) that is not in `used`. */
export function firstFreePort(used: Iterable<number>, from = PORT): number {
	const taken = new Set(used);
	for (let p = from; p < from + 100; p++) if (!taken.has(p)) return p;
	throw new Error("no free port for the server from " + from + " to " + (from + 99));
}
/** Where host processes see the server: server/pack.mjs's prefix. */
export const SERVER_APP_ROOT = "/opt/webcode-server";
/** The server's data (settings, logs, extensions): in the pod's home, kept in its storage. */
export const SERVER_DATA_DIR = "/root/.webcode";
const CACHE = "webcode-server";

/** server/pack.mjs's server-tree.json. */
export interface ServerManifest {
	commit: string;
	version: string;
	/** Where host processes see the server (its appRoot). */
	prefix: string;
	files: number;
	size: number;
	sha256: string;
	chunks: ServerChunk[];
	/** Where each file is in the tree (serverFiles.ts reads files of it for the workbench). */
	index?: { url: string; size: number; sha256: string };
}

/**
 * A chunk of the tree: whole entries of it, gzipped. `size` and `sha256` are the file's as served (and kept in the
 * Cache API); `offset` and `rawSize` say where its bytes go in the tree. (A chunk without `encoding`, of an older
 * pack, is the tree's bytes as they are, one after the other.)
 */
export interface ServerChunk { url: string; size: number; sha256: string; encoding?: "gzip"; offset?: number; rawSize?: number; rawSha256?: string }

/**
 * Whether bytes fetched for a chunk are it: the file as served, or its bytes already decoded (a server that sent it
 * with Content-Encoding, which the browser undid).
 */
export async function isChunk(chunk: ServerChunk, data: ArrayBuffer): Promise<boolean> {
	if (data.byteLength === chunk.size) return (await sha256(data)) === chunk.sha256;
	if (chunk.rawSha256 && data.byteLength === chunk.rawSize) return (await sha256(data)) === chunk.rawSha256;
	return false;
}

/**
 * A chunk's bytes in the tree, from the file as fetched or cached: gunzipped, unless what came is not gzip (a server
 * that sends the file with Content-Encoding, which the browser already undid).
 */
export async function decodeChunk(chunk: ServerChunk, data: ArrayBuffer): Promise<Uint8Array> {
	const b = new Uint8Array(data);
	if (chunk.encoding !== "gzip" || b[0] !== 0x1f || b[1] !== 0x8b) return b;
	const out = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
	if (chunk.rawSize !== undefined && out.byteLength !== chunk.rawSize) throw new Error(chunk.url + ": " + out.byteLength + " bytes, not " + chunk.rawSize);
	return out;
}

/** Where each chunk's bytes go in the tree. */
export function chunkOffsets(manifest: ServerManifest): number[] {
	let at = 0;
	return manifest.chunks.map((c) => { const o = c.offset ?? at; at = o + (c.rawSize ?? c.size); return o; });
}

const params = new URL(location.href).searchParams;

/**
 * Whether the pod boots Linux (podMode.ts): else it is a host-only pod, with no engine, image or boot snapshot, whose
 * terminals are WebPod's host terminals and host shell.
 */
export const LINUX = bootsLinux(params, document.documentElement.hasAttribute("data-webcode-embed"), localStorage.getItem(LINUX_STORAGE_KEY));

const log = (...args: unknown[]) => console.info("[webcode] server:", ...args);

async function sha256(buf: ArrayBuffer): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
	const r = await fetch(url);
	if (!r.ok) throw new Error(url + ": HTTP " + r.status);
	return r.arrayBuffer();
}

/**
 * When the server's chunks that are not in the Cache API may be downloaded: on a first visit they would share the
 * network with the workbench and the pod's own assets, which come first (createWebSocketFactory says when).
 */
let allowDownload!: () => void;
const downloadAllowed = new Promise<void>((resolve) => (allowDownload = resolve));

/** The server's manifest, fetched from the page's start (a small file). */
const manifestPromise = (async () => {
	const manifestUrl = new URL("server-tree.json", SERVER_URL).href;
	const r = await fetch(manifestUrl, { cache: "no-cache" });
	if (!r.ok) throw new Error(manifestUrl + ": HTTP " + r.status + " (node server/pack.mjs)");
	const manifest = (await r.json()) as ServerManifest;
	if (manifest.prefix !== SERVER_APP_ROOT) throw new Error("the server is packed at " + manifest.prefix + ", the page expects " + SERVER_APP_ROOT);
	return manifest;
})();
manifestPromise.catch(() => {});

/** The server's tree: its chunks' concatenation. Chunks in the Cache API are read at once, the others downloaded once allowed. */
async function loadServerTree(): Promise<{ manifest: ServerManifest; tree: ArrayBuffer }> {
	const t0 = performance.now();
	const manifest = await manifestPromise;
	const manifestUrl = new URL("server-tree.json", SERVER_URL).href;
	const cache = await caches.open(CACHE).catch(() => undefined);
	const out = new Uint8Array(manifest.size);
	const offsets = chunkOffsets(manifest);
	const urls = new Set<string>();
	let downloaded = 0;
	await Promise.all(manifest.chunks.map((c, i) => {
		const at = offsets[i], url = new URL(c.url, manifestUrl).href;
		urls.add(url);
		return (async () => {
			// Kept as it came (checked then): either form.
			let buf = await (await cache?.match(url))?.arrayBuffer();
			if (!buf || (buf.byteLength !== c.size && buf.byteLength !== c.rawSize)) {
				await downloadAllowed;
				buf = await fetchBytes(url);
				if (!(await isChunk(c, buf))) throw new Error(url + ": not the chunk server-tree.json names");
				await cache?.put(url, new Response(buf.slice(0))).catch(() => {});
				downloaded++;
			}
			out.set(await decodeChunk(c, buf), at);
		})();
	}));
	// The index is kept with the chunks (serverFiles.ts); those of other builds go.
	if (manifest.index) urls.add(new URL(manifest.index.url, manifestUrl).href);
	for (const k of (await cache?.keys()) ?? []) if (!urls.has(k.url)) void cache!.delete(k);
	log("tree of " + manifest.files + " files" + (downloaded ? " (" + downloaded + " of " + manifest.chunks.length + " chunks downloaded)" : "") + " in " + Math.round(performance.now() - t0) + " ms");
	return { manifest, tree: out.buffer };
}

/** The server's tree, from the page's start; the page lets go of it once added to the pod's host processes. */
let serverTree: Promise<{ manifest: ServerManifest; tree?: ArrayBuffer }> = loadServerTree();
serverTree.catch(() => {});
/** The tree once the page has all of it, until added. */
let serverTreeLoaded: ArrayBuffer | undefined;
void serverTree.then((t) => { serverTreeLoaded = t.tree; }, () => {});

/** The server's tree if the page has all of it now (until it is added to the pod's host processes), else undefined. */
export async function serverTreeBytes(): Promise<Uint8Array | undefined> {
	return serverTreeLoaded ? new Uint8Array(serverTreeLoaded) : undefined;
}

/** The packed server's manifest, once the page has it. */
export function serverManifest(): Promise<ServerManifest> {
	return manifestPromise;
}

/**
 * Phones and tablets, and devices with at most 4 GB of memory (WebPod's own test for its smaller defaults there): see
 * contributeBootOptions.
 */
export function constrainedDevice(nav: Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean } } = navigator): boolean {
	if (typeof nav.deviceMemory === "number" && nav.deviceMemory <= 4) return true;
	if (nav.userAgentData?.mobile === true) return true;
	// iPadOS says it is a Mac: touch tells them apart.
	return /iPhone|iPad|iPod|Android|Mobile/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

/**
 * Whether the pod keeps the changes made to its system (outside /workspace, $HOME and /tmp) from one load to the next:
 * ?keepSystem, or the setting webcode.pod.keepSystemChanges, which the workbench copies to the page's storage (the page
 * boots the pod before the workbench reads its settings).
 */
export function keepSystemChanges(): boolean {
	// A host-only pod has no system of its own.
	if (!LINUX) return false;
	return params.has("keepSystem") || localStorage.getItem("webcode.pod.keepSystemChanges") === "1";
}

/**
 * The server's boot options. The pod is handed out once its workspace is served (the server, a host process, starts
 * once host processes can run: pod.ready.host). It resumes its boot snapshot at each boot (WebPod 0.5's are taken
 * before the data disk), and, unless it keeps its system's changes, with the snapshot's data disk again: what WebCode
 * keeps is in /workspace, $HOME and /tmp. A host-only pod (LINUX false) has neither image nor snapshot: `guest: false`. On
 * constrained devices no host Worker is booted ahead (hostExec.pool 0): each idle one holds a booted node, and on an
 * iPhone the page's process is already close to what the system lets a tab have; a process then starts a little later.
 */
export function contributeBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	const hostExec = (options.hostExec ?? {}) as Record<string, unknown>;
	return {
		...options,
		...(LINUX ? { image: "node-fast", bootSnapshotResume: keepSystemChanges() ? "first" : "always" } : { guest: false }),
		waitFor: "workspace",
		hostExec: { ...(constrainedDevice() ? { pool: 0, poolBurst: 0 } : {}), ...hostExec },
	};
}

/** The terminals' shell startup file (sh's ENV), when the pod does not keep its system's changes. */
export const SHELL_ENV_FILE = SERVER_DATA_DIR + "/shell/env.sh";
const SHELL_ENV = `# WebCode: read by the terminals' shell (ENV). This pod resumes its boot snapshot each time it opens: what
# changes outside /workspace, /root and /tmp is gone then. The first apk that installs says so once.
apk() {
	case "$1" in
	add | del | upgrade | fix)
		if [ ! -e ${SERVER_DATA_DIR}/shell/.apk-notice ]; then
			printf '\\033[33mWebCode: packages installed with apk are gone the next time this pod opens. To keep them, turn on the setting webcode.pod.keepSystemChanges (or open the page with ?keepSystem).\\033[0m\\n' >&2
			: > ${SERVER_DATA_DIR}/shell/.apk-notice
		fi ;;
	esac
	command apk "$@"
}
`;

/**
 * The terminals' environment. Corepack downloads the package manager a project names (pnpm, yarn) without asking: its
 * prompt would wait for a key in Install's terminal, which looks stuck. ENV: when the pod does not keep its system's
 * changes. A host-only pod's shell (WebPod's host shell) has no apk to warn of; it marks its prompts and commands for
 * the terminals' shell integration when asked to (WEBPOD_SHELL_INTEGRATION).
 */
export function terminalEnv(): Record<string, string> {
	if (!LINUX) return { COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", WEBPOD_SHELL_INTEGRATION: "1" };
	return { COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", ...(keepSystemChanges() ? {} : { ENV: SHELL_ENV_FILE }) };
}

/** Writes the terminals' shell startup file (in the pod's home: the guest's, once it is up). */
async function writeShellEnv(pod: Pod): Promise<void> {
	if (!LINUX || keepSystemChanges()) return;
	await pod.fs.mkdir(SERVER_DATA_DIR + "/shell", { recursive: true });
	await pod.fs.writeFile(SHELL_ENV_FILE, SHELL_ENV);
}

/** Adds the server's tree to the pod's host processes, once both are there; the page then lets go of its copy. */
async function addServerTree(pod: Pod): Promise<ServerManifest> {
	const { manifest, tree } = await serverTree;
	if (tree) {
		const t0 = performance.now();
		await pod.hostExec.addTree(tree, { roots: [SERVER_APP_ROOT] });
		serverTree = Promise.resolve({ manifest });
		serverTreeLoaded = undefined;
		log("tree added in " + Math.round(performance.now() - t0) + " ms");
	}
	return manifest;
}

/**
 * Starts the server as a host process: resolves with its port once it listens. In another page's pod (attach mode)
 * that page, or another WebCode attached to the pod, may listen on PORT already: the first free port from it.
 */
async function startServer(pod: Pod, manifest: ServerManifest): Promise<number> {
	const t0 = performance.now();
	const port = attachedPod() ? firstFreePort((await pod.net.listening()).map((l) => l.port)) : PORT;
	const p = pod.spawn("node", [
		manifest.prefix + "/out/server-main.js",
		"--host", "127.0.0.1", "--port", String(port),
		// Only this page reaches the port (through its pod): no token.
		"--without-connection-token", "--accept-server-license-terms",
		"--server-data-dir", SERVER_DATA_DIR,
		// The login shell's environment would be read in the guest: the pod's own is the one to use.
		"--force-disable-user-env",
		"--log", params.get("serverLog") ?? "info",
	// VSCODE_CLI: the terminal host resolves a login shell's environment unless it is set (it does not take
	// --force-disable-user-env), and waits 10 s for the guest's shell.
	], { cwd: "/workspace", env: { HOME: "/root", VSCODE_CLI: "1" } });
	const td = new TextDecoder();
	let listening!: () => void, failed!: (e: Error) => void;
	const ready = new Promise<void>((resolve, reject) => { listening = resolve; failed = reject; });
	const pump = async (stream: ReadableStream<Uint8Array>, write: (text: string) => void) => {
		const reader = stream.getReader();
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return;
			const text = td.decode(value, { stream: true });
			write(text);
			if (text.includes("Extension host agent listening on")) listening();
		}
	};
	void pump(p.stdout, (t) => console.debug("[webcode] server:", t.trimEnd())).catch(() => {});
	void pump(p.stderr, (t) => console.warn("[webcode] server:", t.trimEnd())).catch(() => {});
	p.exit.then((e) => failed(new Error("the server exited: " + JSON.stringify(e))), failed);
	await ready;
	log(manifest.version + " (" + manifest.commit.slice(0, 8) + ") listening on " + port + " after " + Math.round(performance.now() - t0) + " ms");
	return port;
}

/** The server's log folders kept: it makes one per start (<data dir>/data/logs/<start time>), and removes none. */
const KEEP_LOGS = 3;

/**
 * Removes the server's log folders of earlier starts but the last KEEP_LOGS (the folder of this start comes later, with
 * its first log), in a host process of its own.
 */
async function pruneServerLogs(pod: Pod): Promise<void> {
	const script = "const fs = require('fs'), path = require('path'), [dir, keep] = process.argv.slice(1);" +
		"let names; try { names = fs.readdirSync(dir).filter((n) => /^\\d{8}T\\d{6}$/.test(n)).sort(); } catch { process.exit(0); }" +
		"for (const n of names.slice(0, -Number(keep))) fs.rmSync(path.join(dir, n), { recursive: true, force: true });";
	const r = await pod.exec("node", ["-e", script, SERVER_DATA_DIR + "/data/logs", String(KEEP_LOGS)], { cwd: "/workspace" });
	if (r.code !== 0) console.warn("[webcode] server: removing old logs:", r.stderr.trim());
}

/**
 * Whether the server starts when the workbench first needs it rather than at once: on constrained devices and in
 * another page's pod (attach mode: that page's processes have the memory first), or with ?lazyServer; ?eagerServer: at
 * once. See createWebSocketFactory.
 */
function lazyServer(): boolean {
	return !params.has("eagerServer") && (params.has("lazyServer") || constrainedDevice() || attachedPod() !== undefined);
}

let downloadWhenSet = false;
/** When the server's chunks that are not cached may download, unless the server starts lazily (then: once needed). */
export function downloadServerWhen(when: Promise<unknown>): void {
	downloadWhenSet = true;
	if (!lazyServer()) void when.then(allowDownload, allowDownload);
}

/**
 * The workbench's connection to the server, through the pod. The server starts once the pod is up; the workbench's
 * connections wait for it.
 */
export function createWebSocketFactory(pod: Promise<Pod>): WebSocketFactory | undefined {
	// On constrained devices (or with ?lazyServer) the server starts when the workbench first opens a connection other
	// than its management one: the Node extension host's (which starts when a Node extension is needed) or a tunnel's.
	// Until then the management connection waits for it, which the workbench allows (no time limit on its socket), and
	// the page's own services (files, search, terminals, the remote environment) do without it. ?eagerServer: at once.
	const lazy = lazyServer();
	let wanted: (reason: string) => void = () => {};
	const needed = lazy ? new Promise<void>((resolve) => { wanted = (reason) => { log("starting: " + reason); resolve(); }; }) : Promise.resolve();
	// The server's chunks that are not cached download when downloadServerWhen said (by default once the pod's guest is
	// up: the pod's assets first), on constrained devices once the server is needed. The tree goes to the pod as soon
	// as both are there: the page's copy goes then.
	if (lazy) void needed.then(allowDownload);
	else if (!downloadWhenSet) void pod.then((p) => (LINUX ? p.ready.guest : p.ready.host)).then(allowDownload, allowDownload);
	const tree = pod.then(addServerTree);
	tree.catch(() => {});
	void pod.then(writeShellEnv).catch((e) => console.warn("[webcode] terminals' shell startup file:", e));
	const server = Promise.all([pod, needed, tree]).then(async ([p, , manifest]) => {
		const port = await startServer(p, manifest);
		// After it started (its folder of this start exists), off the way of the connection.
		void pruneServerLogs(p).catch((e) => console.warn("[webcode] server: removing old logs:", e));
		return { pod: p, port };
	});
	server.catch((e) => console.error("[webcode] server:", e));
	return createPodWebSocketFactory(async (debugLabel) => {
		if (!/-Management-/.test(debugLabel)) wanted("a connection " + debugLabel.replace(/-[0-9a-f-]{36}$/, ""));
		const { pod: p, port } = await server;
		return p.net.connect(port);
	});
}
