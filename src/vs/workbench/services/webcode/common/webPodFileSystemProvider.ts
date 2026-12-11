/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { parse, ParsedPattern } from '../../../../base/common/glob.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { posix } from '../../../../base/common/path.js';
import { newWriteableStream, ReadableStreamEvents } from '../../../../base/common/stream.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService, createFileSystemProviderError, FileChangeType, FilePermission, FileSystemProviderCapabilities, FileSystemProviderErrorCode, FileType, IFileChange, IFileDeleteOptions, IFileOverwriteOptions, IFileReadStreamOptions, IFileSystemProviderWithFileReadStreamCapability, IFileSystemProviderWithFileReadWriteCapability, IFileWriteOptions, IStat, IWatchOptions } from '../../../../platform/files/common/files.js';
import { IWebCodeOptions, IWebCodeReadOnlyTree, IWebPod, IWebPodDirEntry, IWebPodFs, IWebPodFsEvent, IWebPodStat, WebPodFileType, webPodAuthority } from './webcodeOptions.js';

/** Maps a WebPod error (`WebPodError.code`, an errno name) to the file service's error codes. */
export function toFileSystemProviderError(error: unknown): Error {
	const code = (error as { code?: unknown } | undefined)?.code;
	const message = error instanceof Error ? error.message : String(error);
	switch (code) {
		case 'ENOENT': return createFileSystemProviderError(message, FileSystemProviderErrorCode.FileNotFound);
		case 'EEXIST': return createFileSystemProviderError(message, FileSystemProviderErrorCode.FileExists);
		case 'ENOTDIR': return createFileSystemProviderError(message, FileSystemProviderErrorCode.FileNotADirectory);
		case 'EISDIR': return createFileSystemProviderError(message, FileSystemProviderErrorCode.FileIsADirectory);
		case 'EACCES':
		case 'EPERM':
		case 'EROFS': return createFileSystemProviderError(message, FileSystemProviderErrorCode.NoPermissions);
		case 'ENOSPC': return createFileSystemProviderError(message, FileSystemProviderErrorCode.FileExceedsStorageQuota);
		case 'DISPOSED':
		case 'ENGINE_UNAVAILABLE':
		case 'AGENT_RESTARTED': return createFileSystemProviderError(message, FileSystemProviderErrorCode.Unavailable);
		default: return createFileSystemProviderError(message, FileSystemProviderErrorCode.Unknown);
	}
}

function toFileType(type: WebPodFileType): FileType {
	switch (type) {
		case 'file': return FileType.File;
		case 'dir': return FileType.Directory;
		case 'symlink': return FileType.SymbolicLink;
		default: return FileType.Unknown;
	}
}

function isNotFound(error: unknown): boolean {
	return (error as { code?: unknown } | undefined)?.code === 'ENOENT';
}

/**
 * How long a watcher gathers the pod's file events before it reports them: the pod sends them one at a time (two for
 * a new file, its create and its write), an install tens of thousands.
 */
export const WATCH_EVENTS_DELAY = 50;

/**
 * One change a path for changes in a row, by exact path (the pod's are case-sensitive): created and deleted is
 * nothing, deleted and created is a change, created and changed stays created; otherwise the later one.
 */
export function coalesceFileChanges(changes: readonly IFileChange[]): IFileChange[] {
	const byPath = new Map<string, IFileChange>();
	for (const change of changes) {
		const key = change.resource.path;
		const previous = byPath.get(key);
		if (!previous) {
			byPath.set(key, change);
		} else if (previous.type === FileChangeType.ADDED && change.type === FileChangeType.DELETED) {
			byPath.delete(key);
		} else if (previous.type === FileChangeType.DELETED && change.type === FileChangeType.ADDED) {
			byPath.set(key, { ...change, type: FileChangeType.UPDATED });
		} else if (!(previous.type === FileChangeType.ADDED && change.type === FileChangeType.UPDATED)) {
			byPath.set(key, change);
		}
	}
	return [...byPath.values()];
}

interface IWatchRequest {
	readonly path: string;
	readonly recursive: boolean;
	readonly correlationId: number | undefined;
	readonly excludes: ParsedPattern[];
	readonly includes: ParsedPattern[] | undefined;
}

/**
 * `vscode-remote://webpod+<id>/<guest path>` served by the pod's file system (`pod.fs`) straight from
 * the page: the explorer, editors and the extension hosts' `workspace.fs` work as soon as the pod has
 * booted, without a server of the workbench's in the pod.
 */
export class WebPodFileSystemProvider extends Disposable implements IFileSystemProviderWithFileReadWriteCapability, IFileSystemProviderWithFileReadStreamCapability {

	readonly capabilities = FileSystemProviderCapabilities.FileReadWrite
		| FileSystemProviderCapabilities.FileReadStream
		| FileSystemProviderCapabilities.PathCaseSensitive;

	readonly onDidChangeCapabilities: Event<void> = Event.None;

	private readonly _onDidChangeFile = this._register(new Emitter<readonly IFileChange[]>());
	readonly onDidChangeFile = this._onDidChangeFile.event;

	private readonly _onDidWatchError = this._register(new Emitter<string>());
	readonly onDidWatchError = this._onDidWatchError.event;

	private readonly trees: ReadOnlyTreeFs[];

	constructor(
		private readonly pod: Promise<IWebPod>,
		private readonly authority: string,
		readOnlyTrees: readonly IWebCodeReadOnlyTree[] = [],
	) {
		super();
		this.trees = readOnlyTrees.map(t => new ReadOnlyTreeFs(t));
	}

	/** The files of `path`: a read-only tree's when it is below one, else the pod's. */
	private async fs(path: string): Promise<IWebPodFs> {
		const tree = this.trees.find(t => path === t.root || path.startsWith(t.root + '/'));
		if (tree) {
			return tree;
		}
		try {
			return (await this.pod).fs;
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	private toUri(path: string): URI {
		return URI.from({ scheme: 'vscode-remote', authority: this.authority, path });
	}

	// --- stat

	async stat(resource: URI): Promise<IStat> {
		const path = readPath(resource);
		const fs = await this.fs(path);
		try {
			const lstat = await fs.lstat(path);
			if (lstat.type !== 'symlink') {
				return this.toStat(lstat, toFileType(lstat.type));
			}
			try {
				const target = await fs.stat(path);
				return this.toStat(target, FileType.SymbolicLink | toFileType(target.type));
			} catch (error) {
				if (isNotFound(error)) {
					// A dangling link is still an entry of its folder.
					return this.toStat(lstat, FileType.SymbolicLink | FileType.Unknown);
				}
				throw error;
			}
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	private toStat(stat: IWebPodStat, type: FileType): IStat {
		let permissions: FilePermission | undefined;
		if (type & FileType.File && stat.mode & 0o111) {
			permissions = FilePermission.Executable;
		}
		return { type, size: stat.size, mtime: stat.mtime, ctime: stat.mtime, permissions };
	}

	async readdir(resource: URI): Promise<[string, FileType][]> {
		const fs = await this.fs(resource.path);
		try {
			const entries = await fs.readdir(resource.path);
			return await Promise.all(entries.map(async (entry): Promise<[string, FileType]> => {
				if (entry.type !== 'symlink') {
					return [entry.name, toFileType(entry.type)];
				}
				try {
					const target = await fs.stat(posix.join(resource.path, entry.name));
					return [entry.name, FileType.SymbolicLink | toFileType(target.type)];
				} catch {
					return [entry.name, FileType.SymbolicLink | FileType.Unknown];
				}
			}));
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	// --- read and write

	async readFile(resource: URI): Promise<Uint8Array> {
		const path = readPath(resource);
		const fs = await this.fs(path);
		try {
			return await fs.readFile(path);
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	readFileStream(resource: URI, opts: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array> {
		const stream = newWriteableStream<Uint8Array>(chunks => {
			const size = chunks.reduce((n, c) => n + c.byteLength, 0);
			const all = new Uint8Array(size);
			let offset = 0;
			for (const chunk of chunks) {
				all.set(chunk, offset);
				offset += chunk.byteLength;
			}
			return all;
		});
		(async () => {
			const path = readPath(resource);
			const fs = await this.fs(path);
			const reader = fs.createReadStream(path).getReader();
			const cancel = token.onCancellationRequested(() => reader.cancel().catch(() => { }));
			try {
				let skip = opts.position ?? 0;
				let left = opts.length ?? Infinity;
				while (left > 0 && !token.isCancellationRequested) {
					const { value, done } = await reader.read();
					if (done) {
						break;
					}
					let chunk = value;
					if (skip > 0) {
						if (skip >= chunk.byteLength) {
							skip -= chunk.byteLength;
							continue;
						}
						chunk = chunk.subarray(skip);
						skip = 0;
					}
					if (chunk.byteLength > left) {
						chunk = chunk.subarray(0, left);
					}
					left -= chunk.byteLength;
					await stream.write(chunk);
				}
				if (left > 0 || token.isCancellationRequested) {
					reader.releaseLock();
				} else {
					await reader.cancel();
				}
				stream.end();
			} catch (error) {
				stream.error(toFileSystemProviderError(error));
				stream.end();
			} finally {
				cancel.dispose();
			}
		})().catch(error => {
			stream.error(toFileSystemProviderError(error));
			stream.end();
		});
		return stream;
	}

	async writeFile(resource: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
		const fs = await this.fs(resource.path);
		const path = resource.path;
		try {
			if (!opts.create || !opts.overwrite) {
				const exists = await this.exists(path);
				if (exists && !opts.overwrite) {
					throw createFileSystemProviderError('File already exists', FileSystemProviderErrorCode.FileExists);
				}
				if (!exists && !opts.create) {
					throw createFileSystemProviderError('File does not exist', FileSystemProviderErrorCode.FileNotFound);
				}
			}
			await fs.writeFile(path, content);
		} catch (error) {
			throw isProviderError(error) ? error : toFileSystemProviderError(error);
		}
	}

	private async exists(path: string): Promise<boolean> {
		return !!await this.lstatOrUndefined(path);
	}

	private async lstatOrUndefined(path: string): Promise<IWebPodStat | undefined> {
		const fs = await this.fs(path);
		try {
			return await fs.lstat(path);
		} catch (error) {
			if (isNotFound(error)) {
				return undefined;
			}
			throw error;
		}
	}

	// --- folders and moves

	async mkdir(resource: URI): Promise<void> {
		const fs = await this.fs(resource.path);
		try {
			await fs.mkdir(resource.path);
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	async delete(resource: URI, opts: IFileDeleteOptions): Promise<void> {
		const fs = await this.fs(resource.path);
		try {
			await fs.rm(resource.path, { recursive: opts.recursive });
		} catch (error) {
			throw toFileSystemProviderError(error);
		}
	}

	async rename(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
		const fs = await this.fs(from.path);
		if (fs !== await this.fs(to.path)) {
			throw createFileSystemProviderError('Cannot move between the pod and a read-only tree', FileSystemProviderErrorCode.NoPermissions);
		}
		try {
			if (from.path !== to.path) {
				const target = await this.lstatOrUndefined(to.path);
				if (target && !opts.overwrite) {
					throw createFileSystemProviderError('File already exists', FileSystemProviderErrorCode.FileExists);
				}
				// rename(2) replaces a file in one step (an atomic save); a folder it does not replace.
				if (target?.type === 'dir') {
					await fs.rm(to.path, { recursive: true, force: true });
				}
			}
			await fs.rename(from.path, to.path);
		} catch (error) {
			throw isProviderError(error) ? error : toFileSystemProviderError(error);
		}
	}

	// --- watching

	watch(resource: URI, opts: IWatchOptions): IDisposable {
		const request: IWatchRequest = {
			path: resource.path,
			recursive: opts.recursive,
			correlationId: opts.correlationId,
			excludes: opts.excludes.map(p => parse(p)),
			// No includes (none given, or an empty list): every path.
			includes: opts.includes?.length ? opts.includes.map(p => parse(p)) : undefined,
		};
		let disposed = false;
		let watcher: { close(): Promise<void> } | undefined;
		const pending: IFileChange[] = [];
		const report = new RunOnceScheduler(() => {
			const changes = coalesceFileChanges(pending.splice(0));
			if (changes.length) {
				this._onDidChangeFile.fire(changes);
			}
		}, WATCH_EVENTS_DELAY);
		(async () => {
			const fs = await this.fs(request.path);
			const listener = (events: IWebPodFsEvent[]) => {
				pending.push(...this.toFileChanges(request, events));
				if (pending.length && !report.isScheduled()) {
					report.schedule();
				}
			};
			// The pod leaves the excluded changes out itself (WebPod 0.5); a glob it cannot take (a user's
			// files.watcherExclude) leaves them to toFileChanges.
			const w = await fs.watch(request.path, listener, { recursive: request.recursive, exclude: opts.excludes })
				.catch(() => fs.watch(request.path, listener, { recursive: request.recursive }));
			if (disposed) {
				await w.close();
			} else {
				watcher = w;
			}
		})().catch(error => {
			if (!disposed && !isNotFound(error)) {
				this._onDidWatchError.fire(`Watching ${request.path}: ${error instanceof Error ? error.message : String(error)}`);
			}
		});
		return toDisposable(() => {
			disposed = true;
			report.dispose();
			watcher?.close().catch(() => { });
			watcher = undefined;
		});
	}

	private toFileChanges(request: IWatchRequest, events: IWebPodFsEvent[]): IFileChange[] {
		const changes: IFileChange[] = [];
		for (const event of events) {
			const relative = posix.relative(request.path, event.path);
			if (relative && (relative.startsWith('..') || (!request.recursive && relative.includes('/')))) {
				continue;
			}
			// Excludes and includes are relative to the watched folder or absolute.
			if (relative && request.excludes.some(match => match(relative) || match(event.path))) {
				continue;
			}
			if (relative && request.includes && !request.includes.some(match => match(relative) || match(event.path))) {
				continue;
			}
			let type: FileChangeType;
			switch (event.type) {
				case 'create': type = FileChangeType.ADDED; break;
				case 'delete': type = FileChangeType.DELETED; break;
				// overflow: changes below the path were lost, so whoever shows it rescans it.
				default: type = FileChangeType.UPDATED; break;
			}
			changes.push({ type, resource: this.toUri(event.path), cId: request.correlationId });
		}
		return changes;
	}
}

/**
 * The pod's path a read is for. Webviews ask for an extension's local resources of a remote as
 * `vscode-remote://<authority>/vscode-resource?{"requestResourcePath":"<path>"}` (resourceLoading.ts), which the
 * remote server maps to the path (remoteFileSystemProviderServer.ts); so does the page.
 */
function readPath(resource: URI): string {
	if (resource.path === '/vscode-resource' && resource.query) {
		try {
			const path = (JSON.parse(resource.query) as { requestResourcePath?: unknown }).requestResourcePath;
			if (typeof path === 'string' && path.startsWith('/')) {
				return posix.normalize(path);
			}
		} catch {
			// not a resource request: the path as it is
		}
	}
	return resource.path;
}

function isProviderError(error: unknown): boolean {
	return error instanceof Error && error.name.endsWith('(FileSystemError)');
}

/**
 * Registers the pod's files for `vscode-remote` once the pod is up, as the workbench registers a remote
 * server's once it connected: until then the configuration starts from its cache instead of waiting
 * for the pod's settings files, and whoever needs the files (the explorer, editors) waits for the pod.
 */
export function registerWebPodFileSystemProvider(options: IWebCodeOptions, fileService: IFileService): IDisposable {
	const disposables = new DisposableStore();
	const provider = disposables.add(new WebPodFileSystemProvider(options.pod, webPodAuthority(options.podId), options.readOnlyTrees));
	const registered = options.pod.then(() => {
		if (!disposables.isDisposed) {
			disposables.add(fileService.registerProvider(Schemas.vscodeRemote, provider));
		}
	}, () => { /* the pod did not boot: no files */ });
	disposables.add(fileService.onWillActivateFileSystemProvider(e => {
		if (e.scheme === Schemas.vscodeRemote) {
			e.join(registered);
		}
	}));
	return disposables;
}

/** A read-only tree as `pod.fs`: what writes gets EROFS, a watch sees no change. */
class ReadOnlyTreeFs implements IWebPodFs {

	constructor(private readonly tree: IWebCodeReadOnlyTree) { }

	get root(): string {
		return this.tree.root;
	}

	private readOnly(path: string): never {
		throw Object.assign(new Error(`EROFS: ${path} is read-only`), { code: 'EROFS' });
	}

	readFile(path: string): Promise<Uint8Array> { return this.tree.readFile(path); }
	readdir(path: string): Promise<IWebPodDirEntry[]> { return this.tree.readdir(path); }
	stat(path: string): Promise<IWebPodStat> { return this.tree.stat(path); }
	lstat(path: string): Promise<IWebPodStat> { return this.tree.lstat(path); }
	readlink(path: string): Promise<string> { return this.tree.readlink(path); }

	createReadStream(path: string): ReadableStream<Uint8Array> {
		return new ReadableStream<Uint8Array>({
			start: async controller => {
				try {
					controller.enqueue(await this.tree.readFile(path));
					controller.close();
				} catch (error) {
					controller.error(error);
				}
			}
		});
	}

	async writeFile(path: string): Promise<void> { this.readOnly(path); }
	async mkdir(path: string): Promise<void> { this.readOnly(path); }
	async rm(path: string): Promise<void> { this.readOnly(path); }
	async rename(from: string): Promise<void> { this.readOnly(from); }

	async watch(): Promise<{ close(): Promise<void> }> {
		return { close: async () => { } };
	}
}
