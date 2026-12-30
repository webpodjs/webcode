/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The SDK's channel on the embed page (docs/embedding.md, sdk/): a MessagePort that the parent window gives, and
// only it, of the embedding site's origin, which the embed's pods and storage are named after (embedderOrigin: the
// top-level page's): a frame of another origin's in that site's page (an ad, a widget) does not drive that site's pods.
// And of the origins of ?origins=, when the URL lists them. Requests `{ id, method, params }` are answered
// `{ id, result }` or `{ id, error }`; events go as `{ event, data }`. The pod's files are the project folder's only.
import type { EmbedHost } from "./embedSession";
import { FEATURES } from "./provision.ts";

const PROTOCOL = 1;

type Handler = (...params: any[]) => unknown;

/** Whether the parent window, of `origin`, may drive the embed of `embedder`'s (embedderOrigin), given ?origins=. */
export function controlsEmbed(origin: string, embedder: string, allowed: readonly string[] | undefined): boolean {
	return origin !== "null" && origin === embedder && (!allowed || allowed.includes(origin));
}

/**
 * Waits for the parent window's port, then answers it: `before` at once, the rest once the embed has started. A
 * request's transferred ports (the pod's share, attach mode) come to its handler after its params.
 */
export function listenForSdk(allowed: readonly string[] | undefined, embedder: string, before: Record<string, Handler>, host: Promise<EmbedHost>): { send(event: string, data: unknown): void } {
	let port: MessagePort | undefined;
	const send = (event: string, data: unknown) => port?.postMessage({ event, data });
	const handlers = { ...before, ...started(host, send) };
	if (window.parent !== window) {
		addEventListener("message", (event) => {
			if (event.source !== window.parent || event.data?.type !== "webcode-embed-connect" || !event.ports[0]) return;
			if (!controlsEmbed(event.origin, embedder, allowed)) {
				console.warn("[webcode] " + event.origin + " may not drive this embed: " + (event.origin !== embedder ? "the site's page is " + embedder + "'s" : "not in ?origins="));
				return;
			}
			// The parent connects again when this page loads again; a page has one port.
			port?.close();
			port = event.ports[0];
			const p = port;
			p.onmessage = async (e: MessageEvent<{ id: number; method: string; params?: unknown[] }>) => {
				const { id, method, params = [] } = e.data ?? {};
				const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
				try {
					if (!handler) throw Object.assign(new Error("no method " + method), { code: "ENOSYS" });
					p.postMessage({ id, result: await handler(...params, ...(e.ports.length ? [e.ports] : [])) });
				} catch (error) {
					const err = error as { message?: string; code?: string };
					p.postMessage({ id, error: { message: String(err?.message ?? error), ...(typeof err?.code === "string" ? { code: err.code } : {}) } });
				}
			};
		});
		window.parent.postMessage({ type: "webcode-embed-ready", version: PROTOCOL, features: FEATURES }, "*");
	}
	return { send };
}

/** `path` in the project's folder: relative to it, or absolute in it; never above it. */
export function inFolder(folder: string, path: string): string {
	const full = path.startsWith("/") ? path : folder + "/" + path;
	const segments: string[] = [];
	for (const s of full.split("/")) {
		if (s === "" || s === ".") continue;
		if (s === "..") throw Object.assign(new Error(path + ": not in the project's folder"), { code: "EACCES" });
		segments.push(s);
	}
	const resolved = "/" + segments.join("/");
	if (resolved !== folder && !resolved.startsWith(folder + "/")) throw Object.assign(new Error(path + ": not in the project's folder"), { code: "EACCES" });
	return resolved;
}

/** What the SDK asks once the embed has started: the pod's files and processes, the workbench's problems and editors. */
function started(host: Promise<EmbedHost>, send: (event: string, data: unknown) => void): Record<string, Handler> {
	const runs = new Map<number, { kill(signal?: string): Promise<void> }>();
	let nextRun = 1;
	const fs = async () => {
		const h = await host;
		const pod = await h.pod;
		return { fs: pod.fs, at: (path: string) => inFolder(h.folder, path) };
	};
	return {
		"fs.readFile": async (path: string, encoding: "utf8" | null) => {
			const { fs: f, at } = await fs();
			return encoding === null ? f.readFile(at(path)) : f.readFile(at(path), "utf8");
		},
		"fs.writeFile": async (path: string, data: string | Uint8Array) => {
			const { fs: f, at } = await fs();
			const file = at(path);
			await f.mkdir(file.slice(0, file.lastIndexOf("/")) || "/", { recursive: true });
			await f.writeFile(file, data);
		},
		"fs.readdir": async (path: string) => {
			const { fs: f, at } = await fs();
			return (await f.readdir(at(path))).map((e) => ({ name: e.name, type: e.type }));
		},
		"fs.mkdir": async (path: string, options: { recursive?: boolean }) => {
			const { fs: f, at } = await fs();
			await f.mkdir(at(path), { recursive: !!options?.recursive });
		},
		"fs.rm": async (path: string, options: { recursive?: boolean; force?: boolean }) => {
			const { fs: f, at } = await fs();
			await f.rm(at(path), { recursive: !!options?.recursive, force: !!options?.force });
		},
		"fs.stat": async (path: string) => {
			const { fs: f, at } = await fs();
			const s = await f.stat(at(path));
			return { type: s.type, size: s.size, mtime: s.mtime };
		},
		run: async (command: string, args: string[], options: { cwd?: string; env?: Record<string, string> }) => {
			const h = await host;
			const pod = await h.pod;
			const process = pod.spawn(String(command), (args ?? []).map(String), { cwd: inFolder(h.folder, options?.cwd ?? "."), ...(options?.env ? { env: options.env } : {}) });
			const id = nextRun++;
			runs.set(id, process);
			// After the answer: the SDK knows the id before its output comes.
			setTimeout(() => void pump(id, process), 0);
			return id;
		},
		"run.kill": async (id: number) => {
			await runs.get(id)?.kill();
		},
		diagnostics: async () => (await host).executeCommand("webcode.embed.diagnostics"),
		"editor.open": async (path: string, options: { line?: number; column?: number }) => {
			const h = await host;
			inFolder(h.folder, path);
			await h.executeCommand("webcode.embed.open", path, options?.line, options?.column);
		},
	};

	async function pump(id: number, process: { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exit: Promise<{ code: number | null }> }): Promise<void> {
		const read = async (stream: ReadableStream<Uint8Array>) => {
			const decoder = new TextDecoder();
			for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
				const text = decoder.decode(chunk, { stream: true });
				if (text) send("run.output", { id, text });
			}
		};
		await Promise.all([read(process.stdout), read(process.stderr)]).catch(() => { });
		const { code } = await process.exit;
		runs.delete(id);
		send("run.exit", { id, code });
	}
}
