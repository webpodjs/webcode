// The Node side of the editor: the VS Code server (REH) and its extension host as WebPod host processes.
//
// The server's files are a read-only tree for host processes (server/pack.mjs: server-tree.json and its chunks),
// mounted at its prefix (/opt/webcode-server) next to npm's tree, the image's: the page fetches both (the chunks
// kept in the Cache API by their hashes) and gives them to the pod at boot (hostExec.tree). Once the pod is up the
// page starts the server, listening on a port of the pod, and the workbench connects to it through the pod
// (pod-socket.ts).
import type { Pod } from "@webpodjs/sdk";
import { createPodWebSocketFactory } from "./pod-socket";
import type { WebSocketFactory } from "./workbench";

/** Where the page serves the packed server (server-tree.json, its chunks) and npm's tree (npm-tree.bin). */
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
const log = (...args: unknown[]) => console.info("[webcode] server:", ...args);

async function sha256(buf: ArrayBuffer): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
	const r = await fetch(url);
	if (!r.ok) throw new Error(url + ": HTTP " + r.status);
	return r.arrayBuffer();
}

/** npm's tree then the server's: one buffer, as hostExec.tree takes it (the tree's format is a list of entries). */
async function loadTrees(): Promise<{ manifest: ServerManifest; tree: ArrayBuffer }> {
	const manifestUrl = new URL("server-tree.json", SERVER_URL).href;
	const [manifest, npm] = await Promise.all([
		fetch(manifestUrl, { cache: "no-cache" }).then((r) => {
			if (!r.ok) throw new Error(manifestUrl + ": HTTP " + r.status + " (node server/pack.mjs)");
			return r.json() as Promise<ServerManifest>;
		}),
		fetchBytes(new URL("npm-tree.bin", SERVER_URL).href),
	]);
	if (manifest.prefix !== SERVER_APP_ROOT) throw new Error("the server is packed at " + manifest.prefix + ", the page expects " + SERVER_APP_ROOT);
	const cache = await caches.open(CACHE).catch(() => undefined);
	const out = new Uint8Array(npm.byteLength + manifest.size);
	out.set(new Uint8Array(npm));
	const offsets = chunkOffsets(manifest);
	const urls = new Set<string>();
	await Promise.all(manifest.chunks.map((c, i) => {
		const at = npm.byteLength + offsets[i], url = new URL(c.url, manifestUrl).href;
		urls.add(url);
		return (async () => {
			// Kept as it came (checked then): either form.
			let buf = await (await cache?.match(url))?.arrayBuffer();
			if (!buf || (buf.byteLength !== c.size && buf.byteLength !== c.rawSize)) {
				buf = await fetchBytes(url);
				if (!(await isChunk(c, buf))) throw new Error(url + ": not the chunk server-tree.json names");
				await cache?.put(url, new Response(buf.slice(0))).catch(() => {});
			}
			out.set(await decodeChunk(c, buf), at);
		})();
	}));
	// The index is kept with the chunks (serverFiles.ts); those of other builds go.
	if (manifest.index) urls.add(new URL(manifest.index.url, manifestUrl).href);
	for (const k of (await cache?.keys()) ?? []) if (!urls.has(k.url)) void cache!.delete(k);
	return { manifest, tree: out.buffer };
}

let trees: Promise<{ manifest: ServerManifest; tree: ArrayBuffer }> | undefined;

/**
 * The server's part of the tree the page gave the pod, while the page has it (it may give it away in a later
 * WebPod): undefined then.
 */
export async function serverTreeBytes(): Promise<Uint8Array | undefined> {
	const t = await trees?.catch(() => undefined);
	if (!t || t.tree.byteLength < t.manifest.size) return undefined;
	return new Uint8Array(t.tree, t.tree.byteLength - t.manifest.size, t.manifest.size);
}

/** The packed server's manifest, once the page has it. */
export function serverManifest(): Promise<ServerManifest> | undefined {
	return trees?.then((t) => t.manifest);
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
 * Adds the server's read-only tree (after npm's) to the pod's boot options. On constrained devices no host Worker is
 * booted ahead (hostExec.pool 0): each idle one holds a booted node, and on an iPhone the page's process is already
 * close to what the system lets a tab have; a process then starts a little later.
 */
export async function contributeBootOptions(options: Record<string, unknown>): Promise<Record<string, unknown>> {
	trees = loadTrees();
	const { tree } = await trees;
	const hostExec = (options.hostExec ?? {}) as Record<string, unknown>;
	return { ...options, hostExec: { ...(constrainedDevice() ? { pool: 0, poolBurst: 0 } : {}), ...hostExec, tree } };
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
	// On constrained devices (or with ?lazyServer) the server starts when the workbench first opens a connection other
	// than its management one: the Node extension host's (which starts when a Node extension is needed) or a tunnel's.
	// Until then the management connection waits for it, which the workbench allows (no time limit on its socket), and
	// the page's own services (files, search, terminals, the remote environment) do without it. ?eagerServer: at once.
	const lazy = !params.has("eagerServer") && (params.has("lazyServer") || constrainedDevice());
	let wanted: (reason: string) => void = () => {};
	const needed = lazy ? new Promise<void>((resolve) => { wanted = (reason) => { log("starting: " + reason); resolve(); }; }) : Promise.resolve();
	const server = Promise.all([pod, needed]).then(async ([p]) => {
		await startServer(p, await serverManifest()!);
		// After it started (its folder of this start exists), off the way of the connection.
		void pruneServerLogs(p).catch((e) => console.warn("[webcode] server: removing old logs:", e));
		return p;
	});
	server.catch((e) => console.error("[webcode] server:", e));
	return createPodWebSocketFactory(async (debugLabel) => {
		if (!/-Management-/.test(debugLabel)) wanted("a connection " + debugLabel.replace(/-[0-9a-f-]{36}$/, ""));
		return (await server).net.connect(PORT);
	});
}
