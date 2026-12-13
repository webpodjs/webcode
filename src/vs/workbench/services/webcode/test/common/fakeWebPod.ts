/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../../base/common/path.js';
import { IWebPod, IWebPodListen, IWebPodDirEntry, IWebPodFs, IWebPodFsEvent, IWebPodProcess, IWebPodSpawnOptions, IWebPodStat, WebPodFileType, WebPodSignal } from '../../common/webcodeOptions.js';

class FakeWebPodError extends Error {
	constructor(readonly code: string, message: string) {
		super(`${code}: ${message}`);
	}
}

type Node = { type: 'file'; data: Uint8Array; mode: number; mtime: number } | { type: 'dir'; mtime: number } | { type: 'symlink'; target: string; mtime: number };

/** An in-memory pod file system with the errors and events of `pod.fs`. */
export class FakeWebPodFs implements IWebPodFs {
	readonly nodes = new Map<string, Node>([['/', { type: 'dir', mtime: 1 }]]);
	private readonly watchers = new Set<{ path: string; recursive: boolean; listener: (events: IWebPodFsEvent[]) => void }>();
	private clock = 1000;

	private resolve(path: string, follow = true, depth = 0): string {
		if (depth > 8) {
			throw new FakeWebPodError('ELOOP', path);
		}
		const node = this.nodes.get(path);
		if (follow && node?.type === 'symlink') {
			return this.resolve(posix.resolve(posix.dirname(path), node.target), true, depth + 1);
		}
		return path;
	}

	private get(path: string, follow = true): Node {
		const node = this.nodes.get(this.resolve(path, follow));
		if (!node) {
			throw new FakeWebPodError('ENOENT', path);
		}
		return node;
	}

	private parentDir(path: string): void {
		const parent = this.nodes.get(this.resolve(posix.dirname(path)));
		if (!parent) {
			throw new FakeWebPodError('ENOENT', posix.dirname(path));
		}
		if (parent.type !== 'dir') {
			throw new FakeWebPodError('ENOTDIR', posix.dirname(path));
		}
	}

	emit(type: IWebPodFsEvent['type'], path: string): void {
		for (const w of this.watchers) {
			const rel = posix.relative(w.path, path);
			if (path === w.path || (!rel.startsWith('..') && (w.recursive || !rel.includes('/')))) {
				w.listener([{ type, path }]);
			}
		}
	}

	addFile(path: string, content: string, mode = 0o644): void {
		this.nodes.set(path, { type: 'file', data: new TextEncoder().encode(content), mode, mtime: this.clock++ });
	}

	addDir(path: string): void {
		this.nodes.set(path, { type: 'dir', mtime: this.clock++ });
	}

	addSymlink(path: string, target: string): void {
		this.nodes.set(path, { type: 'symlink', target, mtime: this.clock++ });
	}

	async readFile(path: string): Promise<Uint8Array> {
		const node = this.get(path);
		if (node.type !== 'file') {
			throw new FakeWebPodError('EISDIR', path);
		}
		return node.data.slice();
	}

	createReadStream(path: string): ReadableStream<Uint8Array> {
		let offset = 0;
		return new ReadableStream<Uint8Array>({
			pull: async controller => {
				const data = await this.readFile(path);
				if (offset >= data.byteLength) {
					controller.close();
					return;
				}
				controller.enqueue(data.subarray(offset, offset + 4));
				offset += 4;
			}
		});
	}

	async writeFile(path: string, data: Uint8Array | string, options?: { mode?: number }): Promise<void> {
		this.parentDir(path);
		const target = this.resolve(path);
		const existing = this.nodes.get(target);
		if (existing?.type === 'dir') {
			throw new FakeWebPodError('EISDIR', path);
		}
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice();
		this.nodes.set(target, { type: 'file', data: bytes, mode: options?.mode ?? (existing?.type === 'file' ? existing.mode : 0o644), mtime: this.clock++ });
		this.emit(existing ? 'modify' : 'create', target);
	}

	async readdir(path: string): Promise<IWebPodDirEntry[]> {
		const dir = this.resolve(path);
		const node = this.get(dir, false);
		if (node.type !== 'dir') {
			throw new FakeWebPodError('ENOTDIR', path);
		}
		const entries: IWebPodDirEntry[] = [];
		for (const [p, n] of this.nodes) {
			if (p !== '/' && posix.dirname(p) === dir) {
				entries.push({ name: posix.basename(p), type: n.type as WebPodFileType });
			}
		}
		return entries.sort((a, b) => a.name.localeCompare(b.name));
	}

	async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
		if (this.nodes.has(path)) {
			if (options?.recursive) {
				return;
			}
			throw new FakeWebPodError('EEXIST', path);
		}
		if (options?.recursive && !this.nodes.has(posix.dirname(path))) {
			await this.mkdir(posix.dirname(path), options);
		}
		this.parentDir(path);
		this.nodes.set(path, { type: 'dir', mtime: this.clock++ });
		this.emit('create', path);
	}

	async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
		const node = this.nodes.get(path);
		if (!node) {
			if (options?.force) {
				return;
			}
			throw new FakeWebPodError('ENOENT', path);
		}
		const children = [...this.nodes.keys()].filter(p => p.startsWith(path + '/'));
		if (node.type === 'dir' && children.length && !options?.recursive) {
			throw new FakeWebPodError('ENOTEMPTY', path);
		}
		for (const child of children) {
			this.nodes.delete(child);
		}
		this.nodes.delete(path);
		this.emit('delete', path);
	}

	private toStat(node: Node): IWebPodStat {
		switch (node.type) {
			case 'file': return { type: 'file', size: node.data.byteLength, mode: node.mode, mtime: node.mtime };
			case 'dir': return { type: 'dir', size: 4096, mode: 0o755, mtime: node.mtime };
			default: return { type: 'symlink', size: node.target.length, mode: 0o777, mtime: node.mtime };
		}
	}

	async stat(path: string): Promise<IWebPodStat> {
		return this.toStat(this.get(path));
	}

	async lstat(path: string): Promise<IWebPodStat> {
		return this.toStat(this.get(path, false));
	}

	async rename(from: string, to: string): Promise<void> {
		const node = this.nodes.get(from);
		if (!node) {
			throw new FakeWebPodError('ENOENT', from);
		}
		this.parentDir(to);
		const moved = [...this.nodes].filter(([p]) => p === from || p.startsWith(from + '/'));
		for (const [p] of moved) {
			this.nodes.delete(p);
		}
		for (const [p, n] of moved) {
			this.nodes.set(to + p.slice(from.length), n);
		}
		this.emit('delete', from);
		this.emit('create', to);
	}

	async readlink(path: string): Promise<string> {
		const node = this.get(path, false);
		if (node.type !== 'symlink') {
			throw new FakeWebPodError('EINVAL', path);
		}
		return node.target;
	}

	async watch(path: string, listener: (events: IWebPodFsEvent[]) => void, options?: { recursive?: boolean; exclude?: readonly string[] }): Promise<{ close(): Promise<void> }> {
		this.get(path);
		const watcher = { path, recursive: !!options?.recursive, listener };
		this.watchers.add(watcher);
		return { close: async () => { this.watchers.delete(watcher); } };
	}

	get watcherCount(): number {
		return this.watchers.size;
	}
}

export interface IFakeSpawn {
	readonly command: string;
	readonly args: string[];
	readonly options: IWebPodSpawnOptions;
	readonly stdinText: () => string;
	readonly kills: WebPodSignal[];
	readonly resizes: { cols: number; rows: number }[];
	/** Writes to the process's stdout. */
	write(text: string | Uint8Array): void;
	writeStderr(text: string): void;
	exit(code: number | null, signal?: WebPodSignal | null): void;
}

/**
 * A pod whose processes the test plays: `onSpawn` gets each one and writes its output and exit.
 */
export class FakeWebPod implements IWebPod {
	readonly id = 'test';
	readonly fs = new FakeWebPodFs();
	readonly spawns: IFakeSpawn[] = [];
	readonly exposed: number[] = [];
	readonly exposeOptions: ({ startRetry?: number | boolean } | undefined)[] = [];
	/** What `net.listening()` answers. */
	listeningPorts: IWebPodListen[] = [];
	readonly unexposed: number[] = [];
	readonly listeners = { listen: new Set<(e: IWebPodListen) => void>(), close: new Set<(e: IWebPodListen) => void>() };
	onSpawn: (spawn: IFakeSpawn) => void = s => s.exit(0);

	readonly net = {
		expose: async (port: number, options?: { startRetry?: number | boolean }) => {
			this.exposed.push(port);
			this.exposeOptions.push(options);
			return `https://preview-${port}.example/`;
		},
		unexpose: (port: number) => {
			this.unexposed.push(port);
		},
		listening: async () => this.listeningPorts,
		on: (event: 'listen' | 'close', listener: (e: IWebPodListen) => void) => {
			this.listeners[event].add(listener);
			return () => { this.listeners[event].delete(listener); };
		},
	};

	/** A process of the pod starts or stops listening. */
	emitListen(event: 'listen' | 'close', e: IWebPodListen): void {
		this.listeners[event].forEach(l => l(e));
	}

	spawn(command: string, args: string[] = [], options: IWebPodSpawnOptions = {}): IWebPodProcess {
		let stdout!: ReadableStreamDefaultController<Uint8Array>;
		let stderr!: ReadableStreamDefaultController<Uint8Array>;
		let resolveExit!: (status: { code: number | null; signal: WebPodSignal | null }) => void;
		const exit = new Promise<{ code: number | null; signal: WebPodSignal | null }>(r => resolveExit = r);
		const stdin: Uint8Array[] = [];
		const encoder = new TextEncoder();
		let ended = false;
		const kills: WebPodSignal[] = [];
		const resizes: { cols: number; rows: number }[] = [];
		const end = (code: number | null, signal: WebPodSignal | null = null) => {
			if (!ended) {
				ended = true;
				stdout.close();
				stderr.close();
				resolveExit({ code, signal });
			}
		};
		const spawn: IFakeSpawn = {
			command, args, options, kills, resizes,
			stdinText: () => new TextDecoder().decode(concat(stdin)),
			write: text => { if (!ended) { stdout.enqueue(typeof text === 'string' ? encoder.encode(text) : text); } },
			writeStderr: text => { if (!ended) { stderr.enqueue(encoder.encode(text)); } },
			exit: (code, signal = null) => end(code, signal),
		};
		const proc: IWebPodProcess = {
			pid: Promise.resolve(100 + this.spawns.length),
			stdin: new WritableStream<Uint8Array>({ write: chunk => { stdin.push(chunk); } }),
			stdout: new ReadableStream<Uint8Array>({ start: c => { stdout = c; } }),
			stderr: new ReadableStream<Uint8Array>({ start: c => { stderr = c; } }),
			exit,
			kill: async (signal: WebPodSignal = 'SIGTERM') => {
				kills.push(signal);
				end(null, signal);
			},
			resize: async size => { resizes.push(size); },
			runner: 'guest',
		};
		this.spawns.push(spawn);
		queueMicrotask(() => this.onSpawn(spawn));
		return proc;
	}
}

function concat(chunks: Uint8Array[]): Uint8Array {
	const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
	let offset = 0;
	for (const chunk of chunks) {
		all.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return all;
}
