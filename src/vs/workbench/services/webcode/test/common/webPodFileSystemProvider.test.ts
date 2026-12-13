/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { consumeStream } from '../../../../../base/common/stream.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileChangeType, FilePermission, FileSystemProviderErrorCode, FileType, IFileChange, toFileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { coalesceFileChanges, registerWebPodFileSystemProvider, WATCH_EVENTS_DELAY, WebPodFileSystemProvider } from '../../common/webPodFileSystemProvider.js';
import { FakeWebPod } from './fakeWebPod.js';

suite('WebPodFileSystemProvider', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const authority = 'webpod+test';
	let pod: FakeWebPod;
	let provider: WebPodFileSystemProvider;

	const uri = (path: string) => URI.from({ scheme: 'vscode-remote', authority, path });

	async function errorCode(promise: Promise<unknown>): Promise<FileSystemProviderErrorCode> {
		try {
			await promise;
		} catch (error) {
			return toFileSystemProviderErrorCode(error);
		}
		assert.fail('expected an error');
	}

	/** Until the watchers have reported what they gathered. */
	const reported = () => new Promise(r => setTimeout(r, WATCH_EVENTS_DELAY + 20));

	setup(() => {
		pod = new FakeWebPod();
		pod.fs.addDir('/workspace');
		pod.fs.addDir('/workspace/src');
		pod.fs.addFile('/workspace/src/a.ts', 'hello world');
		pod.fs.addFile('/workspace/run.sh', '#!/bin/sh', 0o755);
		pod.fs.addSymlink('/workspace/link', 'src');
		pod.fs.addSymlink('/workspace/dangling', 'nowhere');
		provider = store.add(new WebPodFileSystemProvider(Promise.resolve(pod), authority));
	});

	test('stat: files, folders and symbolic links', async () => {
		const file = await provider.stat(uri('/workspace/src/a.ts'));
		assert.strictEqual(file.type, FileType.File);
		assert.strictEqual(file.size, 11);
		assert.strictEqual(file.permissions, undefined);
		assert.strictEqual((await provider.stat(uri('/workspace/run.sh'))).permissions, FilePermission.Executable);
		assert.strictEqual((await provider.stat(uri('/workspace/src'))).type, FileType.Directory);
		assert.strictEqual((await provider.stat(uri('/workspace/link'))).type, FileType.SymbolicLink | FileType.Directory);
		assert.strictEqual((await provider.stat(uri('/workspace/dangling'))).type, FileType.SymbolicLink | FileType.Unknown);
		assert.strictEqual(await errorCode(provider.stat(uri('/workspace/missing'))), FileSystemProviderErrorCode.FileNotFound);
	});

	test('readdir: entry types, links resolved', async () => {
		assert.deepStrictEqual(await provider.readdir(uri('/workspace')), [
			['dangling', FileType.SymbolicLink | FileType.Unknown],
			['link', FileType.SymbolicLink | FileType.Directory],
			['run.sh', FileType.File],
			['src', FileType.Directory],
		]);
		assert.strictEqual(await errorCode(provider.readdir(uri('/workspace/src/a.ts'))), FileSystemProviderErrorCode.FileNotADirectory);
	});

	test('readFile and readFileStream with a range', async () => {
		assert.strictEqual(new TextDecoder().decode(await provider.readFile(uri('/workspace/src/a.ts'))), 'hello world');
		const stream = provider.readFileStream(uri('/workspace/src/a.ts'), { position: 3, length: 6 }, CancellationToken.None);
		const bytes = await consumeStream(stream, chunks => {
			const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
			let offset = 0;
			chunks.forEach(c => { all.set(c, offset); offset += c.byteLength; });
			return all;
		});
		assert.strictEqual(new TextDecoder().decode(bytes), 'lo wor');
	});

	test('webview resource requests read the path they name', async () => {
		const resource = uri('/vscode-resource').with({ query: JSON.stringify({ requestResourcePath: '/workspace/src/a.ts' }) });
		assert.strictEqual((await provider.stat(resource)).size, 11);
		assert.strictEqual(new TextDecoder().decode(await provider.readFile(resource)), 'hello world');
		const stream = provider.readFileStream(resource, {}, CancellationToken.None);
		assert.strictEqual(new TextDecoder().decode(await consumeStream(stream, chunks => chunks.reduce((a, c) => { const n = new Uint8Array(a.byteLength + c.byteLength); n.set(a); n.set(c, a.byteLength); return n; }, new Uint8Array()))), 'hello world');
	});

	test('readFileStream of a missing file ends with the error', async () => {
		const stream = provider.readFileStream(uri('/workspace/missing'), {}, CancellationToken.None);
		assert.strictEqual(await errorCode(consumeStream(stream, chunks => chunks)), FileSystemProviderErrorCode.FileNotFound);
	});

	test('writeFile: create and overwrite', async () => {
		const data = new TextEncoder().encode('new');
		await provider.writeFile(uri('/workspace/b.ts'), data, { create: true, overwrite: false, unlock: false, atomic: false });
		assert.strictEqual(new TextDecoder().decode(await pod.fs.readFile('/workspace/b.ts')), 'new');
		assert.strictEqual(await errorCode(provider.writeFile(uri('/workspace/b.ts'), data, { create: true, overwrite: false, unlock: false, atomic: false })), FileSystemProviderErrorCode.FileExists);
		assert.strictEqual(await errorCode(provider.writeFile(uri('/workspace/c.ts'), data, { create: false, overwrite: true, unlock: false, atomic: false })), FileSystemProviderErrorCode.FileNotFound);
		await provider.writeFile(uri('/workspace/b.ts'), new TextEncoder().encode('newer'), { create: false, overwrite: true, unlock: false, atomic: false });
		assert.strictEqual(new TextDecoder().decode(await pod.fs.readFile('/workspace/b.ts')), 'newer');
	});

	test('mkdir, delete and rename', async () => {
		await provider.mkdir(uri('/workspace/out'));
		assert.strictEqual(await errorCode(provider.mkdir(uri('/workspace/out'))), FileSystemProviderErrorCode.FileExists);
		await provider.rename(uri('/workspace/src'), uri('/workspace/lib'), { overwrite: false });
		assert.strictEqual((await provider.stat(uri('/workspace/lib/a.ts'))).type, FileType.File);
		assert.strictEqual(await errorCode(provider.rename(uri('/workspace/lib'), uri('/workspace/out'), { overwrite: false })), FileSystemProviderErrorCode.FileExists);
		await provider.rename(uri('/workspace/lib'), uri('/workspace/out'), { overwrite: true });
		assert.strictEqual((await provider.stat(uri('/workspace/out/a.ts'))).type, FileType.File);
		assert.strictEqual(await errorCode(provider.delete(uri('/workspace/out'), { recursive: false, useTrash: false, atomic: false })), FileSystemProviderErrorCode.Unknown);
		await provider.delete(uri('/workspace/out'), { recursive: true, useTrash: false, atomic: false });
		assert.strictEqual(await errorCode(provider.stat(uri('/workspace/out'))), FileSystemProviderErrorCode.FileNotFound);
	});

	test('rename over a file replaces it without deleting it first', async () => {
		pod.fs.addFile('/workspace/extensions.json.tmp', 'new');
		pod.fs.addFile('/workspace/extensions.json', 'old');
		const removed: string[] = [];
		const rm = pod.fs.rm.bind(pod.fs);
		pod.fs.rm = async (path, options) => { removed.push(path); return rm(path, options); };
		await provider.rename(uri('/workspace/extensions.json.tmp'), uri('/workspace/extensions.json'), { overwrite: true });
		assert.strictEqual(new TextDecoder().decode(await pod.fs.readFile('/workspace/extensions.json')), 'new');
		assert.deepStrictEqual(removed, []);
	});

	test('a pod that did not start makes the files unavailable', async () => {
		const failed = Promise.reject(Object.assign(new Error('DISPOSED: gone'), { code: 'DISPOSED' }));
		failed.catch(() => { });
		const broken = store.add(new WebPodFileSystemProvider(failed, authority));
		assert.strictEqual(await errorCode(broken.stat(uri('/workspace'))), FileSystemProviderErrorCode.Unavailable);
	});

	test('watch: event types, excludes, non-recursive and correlation', async () => {
		const changes: IFileChange[] = [];
		store.add(provider.onDidChangeFile(e => changes.push(...e)));
		const asked: unknown[] = [];
		const watch = pod.fs.watch.bind(pod.fs);
		pod.fs.watch = async (path, listener, options) => { asked.push(options); return watch(path, listener, options); };
		const recursive = provider.watch(uri('/workspace'), { recursive: true, excludes: ['**/node_modules/**'], correlationId: 7 });
		const flat = provider.watch(uri('/workspace/src'), { recursive: false, excludes: [], includes: [] });
		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(pod.fs.watcherCount, 2);
		// The pod leaves the excluded changes out itself; the provider checks them again (a pod that does not).
		assert.deepStrictEqual(asked, [{ recursive: true, exclude: ['**/node_modules/**'] }, { recursive: false, exclude: [] }]);

		await pod.fs.writeFile('/workspace/src/a.ts', 'changed');
		await pod.fs.mkdir('/workspace/node_modules');
		await pod.fs.writeFile('/workspace/node_modules/x.js', '');
		await pod.fs.rm('/workspace/run.sh');
		pod.fs.emit('overflow', '/workspace/src');
		assert.strictEqual(changes.length, 0, 'gathered first');
		await reported();

		// Each watcher's changes in one event, in order.
		assert.deepStrictEqual(changes.map(c => [c.type, c.resource.path, c.cId]), [
			[FileChangeType.UPDATED, '/workspace/src/a.ts', 7],
			[FileChangeType.DELETED, '/workspace/run.sh', 7],
			[FileChangeType.UPDATED, '/workspace/src', 7],
			[FileChangeType.UPDATED, '/workspace/src/a.ts', undefined],
			[FileChangeType.UPDATED, '/workspace/src', undefined],
		]);
		assert.strictEqual(changes[0].resource.authority, authority);

		recursive.dispose();
		flat.dispose();
		assert.strictEqual(pod.fs.watcherCount, 0);
	});

	test('watch includes', async () => {
		const changes: IFileChange[] = [];
		store.add(provider.onDidChangeFile(e => changes.push(...e)));
		const watch = provider.watch(uri('/workspace'), { recursive: true, excludes: [], includes: ['**/*.ts'] });
		await new Promise(r => setTimeout(r, 0));
		await pod.fs.writeFile('/workspace/src/a.ts', 'changed');
		await pod.fs.writeFile('/workspace/notes.md', '');
		await reported();
		assert.deepStrictEqual(changes.map(c => c.resource.path), ['/workspace/src/a.ts']);
		watch.dispose();
	});

	test('watch: a burst of the pod\'s events is one change a path, in one event', async () => {
		const events: IFileChange[][] = [];
		store.add(provider.onDidChangeFile(e => events.push([...e])));
		const watch = provider.watch(uri('/workspace'), { recursive: true, excludes: [] });
		await new Promise(r => setTimeout(r, 0));
		for (let i = 0; i < 500; i++) {
			// A new file: its create, then its write.
			pod.fs.emit('create', '/workspace/out/f' + i + '.js');
			pod.fs.emit('modify', '/workspace/out/f' + i + '.js');
		}
		pod.fs.emit('create', '/workspace/tmp.txt');
		pod.fs.emit('delete', '/workspace/tmp.txt');
		pod.fs.emit('delete', '/workspace/run.sh');
		pod.fs.emit('create', '/workspace/run.sh');
		await reported();
		assert.strictEqual(events.length, 1);
		assert.strictEqual(events[0].length, 501);
		assert.ok(events[0].slice(0, 500).every(c => c.type === FileChangeType.ADDED));
		assert.deepStrictEqual([events[0][500].type, events[0][500].resource.path], [FileChangeType.UPDATED, '/workspace/run.sh']);
		watch.dispose();
	});

	test('coalesceFileChanges: by exact path', () => {
		const change = (type: FileChangeType, path: string): IFileChange => ({ type, resource: uri(path) });
		assert.deepStrictEqual(coalesceFileChanges([
			change(FileChangeType.ADDED, '/a'), change(FileChangeType.UPDATED, '/a'),
			change(FileChangeType.UPDATED, '/b'), change(FileChangeType.DELETED, '/b'),
			change(FileChangeType.ADDED, '/c'), change(FileChangeType.DELETED, '/c'),
			change(FileChangeType.ADDED, '/D'), change(FileChangeType.ADDED, '/d'),
		]).map(c => [c.type, c.resource.path]), [
			[FileChangeType.ADDED, '/a'], [FileChangeType.DELETED, '/b'], [FileChangeType.ADDED, '/D'], [FileChangeType.ADDED, '/d'],
		]);
	});

	test('the file service reports the changes of a watched folder', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider('vscode-remote', provider));
		const added: string[] = [];
		store.add(fileService.onDidFilesChange(e => added.push(...e.rawAdded.map(r => r.path))));
		store.add(fileService.watch(uri('/workspace'), { recursive: true, excludes: ['.git/objects/**', '*/.git/objects/**'] }));
		await new Promise(r => setTimeout(r, 10));
		await pod.fs.writeFile('/workspace/new.txt', 'x');
		await reported();
		assert.deepStrictEqual(added, ['/workspace/new.txt']);
	});

	test('the files are registered once the pod is up; reading them waits for it', async () => {
		const fileService = store.add(new FileService(new NullLogService()));
		let boot!: (pod: FakeWebPod) => void;
		const booting = new Promise<FakeWebPod>(r => boot = r);
		store.add(registerWebPodFileSystemProvider({ pod: booting, podId: 'test', workspaceRoot: '/workspace' }, fileService));
		// Before: the configuration takes its cached values instead of reading files.
		assert.strictEqual(fileService.hasProvider(uri('/workspace')), false);
		const read = fileService.readFile(uri('/workspace/src/a.ts'));
		await new Promise(r => setTimeout(r, 0));
		boot(pod);
		assert.strictEqual((await read).value.toString(), 'hello world');
		assert.strictEqual(fileService.hasProvider(uri('/workspace')), true);
	});

	test('a read-only tree answers below its root, without the pod', async () => {
		const tree = new FakeWebPod().fs;
		tree.addDir('/opt');
		tree.addDir('/opt/server');
		tree.addDir('/opt/server/extensions');
		tree.addFile('/opt/server/extensions/grammar.json', '{}');
		const never = new Promise<FakeWebPod>(() => { });
		const withTree = store.add(new WebPodFileSystemProvider(never, authority, [{ root: '/opt/server', stat: p => tree.stat(p), lstat: p => tree.lstat(p), readdir: p => tree.readdir(p), readFile: p => tree.readFile(p), readlink: p => tree.readlink(p) }]));
		assert.strictEqual(new TextDecoder().decode(await withTree.readFile(uri('/opt/server/extensions/grammar.json'))), '{}');
		assert.deepStrictEqual(await withTree.readdir(uri('/opt/server/extensions')), [['grammar.json', FileType.File]]);
		assert.strictEqual((await withTree.stat(uri('/opt/server'))).type, FileType.Directory);
		assert.strictEqual(await errorCode(withTree.writeFile(uri('/opt/server/x'), new Uint8Array(), { create: true, overwrite: true, unlock: false, atomic: false })), FileSystemProviderErrorCode.NoPermissions);
		assert.strictEqual(await errorCode(withTree.delete(uri('/opt/server/extensions'), { recursive: true, useTrash: false, atomic: false })), FileSystemProviderErrorCode.NoPermissions);
		assert.strictEqual(await errorCode(withTree.stat(uri('/opt/server/missing'))), FileSystemProviderErrorCode.FileNotFound);
		withTree.watch(uri('/opt/server'), { recursive: true, excludes: [] }).dispose();
	});

	test('watch disposed before the pod answers starts nothing', async () => {
		provider.watch(uri('/workspace'), { recursive: true, excludes: [] }).dispose();
		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(pod.fs.watcherCount, 0);
	});
});
