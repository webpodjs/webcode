// The server's files for the workbench: the server is a read-only tree of host processes (server/pack.mjs), which
// pod.fs does not see, and the workbench reads some of it itself (the static contributions of the built-in extensions
// the server runs: grammars, snippets, themes, icons). This reads them from the packed tree: its index
// (server-tree-index.*.json) says where a file is, its chunks (kept in the Cache API by their hashes, as the page
// fetched them for the pod) hold it. While the page still has the tree it gave the pod, that is read instead.
import { SERVER_APP_ROOT, chunkOffsets, decodeChunk, isChunk, serverManifest, serverTreeBytes, type ServerChunk, type ServerManifest } from "./server";

const SERVER_URL = new URL("webcode-server/", document.baseURI).href;
const CACHE = "webcode-server";
/** Chunks kept decoded (gunzipped) in memory (4 MiB or so each). */
const CHUNKS_KEPT = 4;
const S_IFMT = 0o170000, S_IFLNK = 0o120000, S_IFDIR = 0o040000;
/** The tree has no times: one for all, the same for a build. */
const MTIME = 1;

type Entry = { mode: number; offset: number; size: number };
interface Index {
	files: Map<string, Entry>;
	dirs: Map<string, Map<string, "file" | "dir" | "symlink">>;
}

interface Stat { type: "file" | "dir" | "symlink" | "other"; size: number; mode: number; mtime: number }

function error(code: string, path: string): Error {
	return Object.assign(new Error(code + ": " + path), { code });
}

/** The server's tree for `options.webcode.readOnlyTrees`, or undefined when the page has no packed server. */
export function serverTreeFiles(): { root: string } & Record<string, unknown> | undefined {
	const manifest = serverManifest();
	if (!manifest) return undefined;
	return createTreeFiles(manifest);
}

function createTreeFiles(manifestPromise: Promise<ServerManifest>) {
	let indexPromise: Promise<{ manifest: ServerManifest; index: Index }> | undefined;
	const load = () => (indexPromise ??= manifestPromise.then(async (manifest) => ({ manifest, index: await loadIndex(manifest) })));
	const chunks = new Map<string, Promise<Uint8Array>>();

	const chunk = (info: ServerChunk): Promise<Uint8Array> => {
		let c = chunks.get(info.url);
		if (!c) {
			c = readCached(new URL(info.url, SERVER_URL).href, (data) => isChunk(info, data)).then((data) => decodeChunk(info, data.buffer as ArrayBuffer));
			chunks.set(info.url, c);
			c.catch(() => chunks.delete(info.url));
			while (chunks.size > CHUNKS_KEPT) chunks.delete(chunks.keys().next().value!);
		}
		return c;
	};

	const bytes = async (manifest: ServerManifest, entry: Entry): Promise<Uint8Array> => {
		const whole = await serverTreeBytes();
		if (whole && whole.byteLength === manifest.size) return whole.slice(entry.offset, entry.offset + entry.size);
		const out = new Uint8Array(entry.size);
		const offsets = chunkOffsets(manifest);
		for (const [i, c] of manifest.chunks.entries()) {
			const start = offsets[i], end = start + (c.rawSize ?? c.size);
			if (end <= entry.offset || start >= entry.offset + entry.size) continue;
			const data = await chunk(c);
			const from = Math.max(entry.offset, start), to = Math.min(entry.offset + entry.size, end);
			out.set(data.subarray(from - start, to - start), from - entry.offset);
		}
		return out;
	};

	const root = (m: ServerManifest) => m.prefix;
	const rel = (m: ServerManifest, path: string) => (path === root(m) ? "" : path.slice(root(m).length + 1));
	const typeOf = (mode: number): Stat["type"] => ((mode & S_IFMT) === S_IFLNK ? "symlink" : (mode & S_IFMT) === S_IFDIR ? "dir" : "file");

	const lstat = async (path: string): Promise<Stat> => {
		const { manifest, index } = await load();
		const r = rel(manifest, path);
		const file = index.files.get(r);
		if (file) return { type: typeOf(file.mode), size: file.size, mode: file.mode, mtime: MTIME };
		if (index.dirs.has(r)) return { type: "dir", size: 0, mode: S_IFDIR | 0o755, mtime: MTIME };
		throw error("ENOENT", path);
	};
	const readlink = async (path: string): Promise<string> => {
		const { manifest, index } = await load();
		const file = index.files.get(rel(manifest, path));
		if (!file || typeOf(file.mode) !== "symlink") throw error("EINVAL", path);
		return new TextDecoder().decode(await bytes(manifest, file));
	};
	/** A link's target, followed until a file or folder (links in the tree point inside it). */
	const resolve = async (path: string, depth = 0): Promise<string> => {
		if (depth > 16) throw error("ELOOP", path);
		const s = await lstat(path);
		if (s.type !== "symlink") return path;
		const target = await readlink(path);
		const next = target.startsWith("/") ? target : normalize(path.slice(0, path.lastIndexOf("/")) + "/" + target);
		return resolve(next, depth + 1);
	};

	return {
		// The prefix the page expects; server.ts checks the manifest has it.
		root: SERVER_APP_ROOT,
		lstat,
		readlink,
		stat: async (path: string) => lstat(await resolve(path)),
		readdir: async (path: string) => {
			const { manifest, index } = await load();
			const r = rel(manifest, await resolve(path));
			const dir = index.dirs.get(r);
			if (!dir) throw error(index.files.has(r) ? "ENOTDIR" : "ENOENT", path);
			return [...dir].map(([name, type]) => ({ name, type }));
		},
		readFile: async (path: string) => {
			const { manifest, index } = await load();
			const real = await resolve(path);
			const r = rel(manifest, real);
			const file = index.files.get(r);
			if (!file) throw error(index.dirs.has(r) ? "EISDIR" : "ENOENT", path);
			return bytes(manifest, file);
		},
	};
}

function normalize(path: string): string {
	const out: string[] = [];
	for (const part of path.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") out.pop();
		else out.push(part);
	}
	return "/" + out.join("/");
}

async function loadIndex(manifest: ServerManifest): Promise<Index> {
	if (!manifest.index) throw new Error("server-tree.json has no index: pack the server again (server/pack.mjs)");
	const sha = manifest.index.sha256;
	const data = await readCached(new URL(manifest.index.url, SERVER_URL).href, async (b) => (await digest(b)) === sha);
	const list = JSON.parse(new TextDecoder().decode(data)) as [string, number, number, number][];
	const files = new Map<string, Entry>();
	const dirs = new Map<string, Map<string, "file" | "dir" | "symlink">>([["", new Map()]]);
	for (const [path, mode, offset, size] of list) {
		files.set(path, { mode, offset, size });
		const parts = path.split("/");
		for (let i = 0; i < parts.length; i++) {
			const parent = parts.slice(0, i).join("/"), name = parts[i], child = parts.slice(0, i + 1).join("/");
			let dir = dirs.get(parent);
			if (!dir) dirs.set(parent, (dir = new Map()));
			const isLast = i === parts.length - 1;
			dir.set(name, isLast ? ((mode & S_IFMT) === S_IFLNK ? "symlink" : "file") : "dir");
			if (!isLast && !dirs.has(child)) dirs.set(child, new Map());
		}
	}
	return { files, dirs };
}

async function digest(buf: ArrayBuffer): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A file named by its hash: from the Cache API, else fetched, checked (`isIt`) and kept there. */
async function readCached(url: string, isIt: (data: ArrayBuffer) => Promise<boolean>): Promise<Uint8Array> {
	const cache = await caches.open(CACHE).catch(() => undefined);
	const cached = await cache?.match(url);
	if (cached) return new Uint8Array(await cached.arrayBuffer());
	const r = await fetch(url);
	if (!r.ok) throw new Error(url + ": HTTP " + r.status);
	const buf = await r.arrayBuffer();
	if (!(await isIt(buf))) throw new Error(url + ": not the file server-tree.json names");
	await cache?.put(url, new Response(buf.slice(0))).catch(() => {});
	return new Uint8Array(buf);
}
