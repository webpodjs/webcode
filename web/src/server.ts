// The Node side of the editor: the VS Code server (REH) and its extension host as WebPod host processes.
//
// The server's files are a read-only tree for host processes (server/pack.mjs: server-tree.json and its chunks),
// mounted at its prefix (/opt/webcode-server) over npm's tree. The page fetches its chunks (kept in the Cache API by
// their hashes) while the pod boots, and adds the tree to the pod's host processes once both are there
// (pod.hostExec.addTree). It then starts the server, listening on a port of the pod; the workbench connects to it
// through the pod (pod-socket.ts). The pod is handed out once its host processes can run (waitFor "host"): the
// server does not wait for the guest.
import type { Pod } from "@webpodjs/sdk";
import { createPodWebSocketFactory } from "./pod-socket";
import type { WebSocketFactory } from "./workbench";

/** Where the page serves the packed server (server-tree.json, its chunks). */
const SERVER_URL = new URL("webcode-server/", document.baseURI).href;
/** The server's port in the pod. */
const PORT = 8000;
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
	chunks: { url: string; size: number; sha256: string }[];
}

const params = new URL(location.href).searchParams;
const log = (...args: unknown[]) => console.info("[webcode] server:", ...args);

async function sha256(buf: ArrayBuffer): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
	const r = await fetch(url);
	if (!r.ok) throw new Error(url + ": HTTP " + r.status);
	return r.arrayBuffer();
}

/** The server's tree: its chunks' concatenation. */
async function loadServerTree(): Promise<{ manifest: ServerManifest; tree: ArrayBuffer }> {
	const t0 = performance.now();
	const manifestUrl = new URL("server-tree.json", SERVER_URL).href;
	const r = await fetch(manifestUrl, { cache: "no-cache" });
	if (!r.ok) throw new Error(manifestUrl + ": HTTP " + r.status + " (node server/pack.mjs)");
	const manifest = (await r.json()) as ServerManifest;
	if (manifest.prefix !== SERVER_APP_ROOT) throw new Error("the server is packed at " + manifest.prefix + ", the page expects " + SERVER_APP_ROOT);
	const cache = await caches.open(CACHE).catch(() => undefined);
	const out = new Uint8Array(manifest.size);
	let offset = 0;
	const urls = new Set<string>();
	await Promise.all(manifest.chunks.map((c) => {
		const at = offset, url = new URL(c.url, manifestUrl).href;
		offset += c.size;
		urls.add(url);
		return (async () => {
			let buf = await (await cache?.match(url))?.arrayBuffer();
			if (buf?.byteLength !== c.size) {
				buf = await fetchBytes(url);
				if (buf.byteLength !== c.size || (await sha256(buf)) !== c.sha256) throw new Error(url + ": not the chunk server-tree.json names");
				await cache?.put(url, new Response(buf.slice(0))).catch(() => {});
			}
			out.set(new Uint8Array(buf), at);
		})();
	}));
	// Chunks of other builds go.
	for (const k of (await cache?.keys()) ?? []) if (!urls.has(k.url)) void cache!.delete(k);
	performance.mark("webcode/serverTree");
	log("tree of " + manifest.files + " files fetched in " + Math.round(performance.now() - t0) + " ms");
	return { manifest, tree: out.buffer };
}

/** The server's tree, fetched from the page's start, in parallel with the pod's boot. */
const serverTree = loadServerTree();
serverTree.catch(() => {});

/** The packed server's manifest, once the page has it. */
export function serverManifest(): Promise<ServerManifest> {
	return serverTree.then((t) => t.manifest);
}

/**
 * Whether the pod keeps the changes made to its system (outside /workspace, $HOME and /tmp) from one load to the next:
 * ?keepSystem, or the setting webcode.pod.keepSystemChanges, which the workbench copies to the page's storage (the page
 * boots the pod before the workbench reads its settings).
 */
export function keepSystemChanges(): boolean {
	return params.has("keepSystem") || localStorage.getItem("webcode.pod.keepSystemChanges") === "1";
}

/**
 * The server's boot options: the pod is handed out once its host processes can run (the server is one), and, unless it
 * keeps its system's changes, it resumes its boot snapshot at each boot (faster: what WebCode keeps is in /workspace,
 * $HOME and /tmp).
 */
export function contributeBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	return { ...options, waitFor: "host", bootSnapshotResume: keepSystemChanges() ? "first" : "always" };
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

/** The terminals' environment: ENV, when the pod does not keep its system's changes. */
export function terminalEnv(): Record<string, string> | undefined {
	return keepSystemChanges() ? undefined : { ENV: SHELL_ENV_FILE };
}

/** Writes the terminals' shell startup file (in the pod's home: the guest's, once it is up). */
async function writeShellEnv(pod: Pod): Promise<void> {
	if (keepSystemChanges()) return;
	await pod.fs.mkdir(SERVER_DATA_DIR + "/shell", { recursive: true });
	await pod.fs.writeFile(SHELL_ENV_FILE, SHELL_ENV);
}

/** Starts the server as a host process: resolves once it listens. */
async function startServer(pod: Pod, manifest: ServerManifest): Promise<void> {
	const t0 = performance.now();
	const p = pod.spawn("node", [
		manifest.prefix + "/out/server-main.js",
		"--host", "127.0.0.1", "--port", String(PORT),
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
	log(manifest.version + " (" + manifest.commit.slice(0, 8) + ") listening on " + PORT + " after " + Math.round(performance.now() - t0) + " ms");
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
 * The workbench's connection to the server, through the pod. The server starts once the pod is up; the workbench's
 * connections wait for it.
 */
export function createWebSocketFactory(pod: Promise<Pod>): WebSocketFactory | undefined {
	const server = pod.then(async (p) => {
		const { manifest, tree } = await serverTree;
		const t0 = performance.now();
		await p.hostExec.addTree(tree, { roots: [SERVER_APP_ROOT] });
		log("tree added in " + Math.round(performance.now() - t0) + " ms");
		await startServer(p, manifest);
		void writeShellEnv(p).catch((e) => console.warn("[webcode] terminals' shell startup file:", e));
		// After it started (its folder of this start exists), off the way of the connection.
		void pruneServerLogs(p).catch((e) => console.warn("[webcode] server: removing old logs:", e));
		return p;
	});
	server.catch((e) => console.error("[webcode] server:", e));
	return createPodWebSocketFactory(async () => (await server).net.connect(PORT));
}
