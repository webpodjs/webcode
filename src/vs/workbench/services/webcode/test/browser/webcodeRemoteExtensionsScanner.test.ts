/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { PodExtensions } from '../../browser/podExtensions.js';
import { WebCodeRemoteExtensionsScannerService } from '../../browser/webcodeRemoteExtensionsScanner.js';
import { readZip } from '../../common/zip.js';

/** A zip archive of `files` (text, or text and a Unix mode), deflated. */
async function zip(files: Record<string, string | [string, number]>): Promise<Uint8Array> {
	const encoder = new TextEncoder();
	const local: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const [path, value] of Object.entries(files)) {
		const [text, mode] = typeof value === 'string' ? [value, undefined] : value;
		const name = encoder.encode(path);
		const content = encoder.encode(text);
		const deflated = new Uint8Array(await new Response(new Blob([content]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
		const header = new DataView(new ArrayBuffer(30));
		header.setUint32(0, 0x04034b50, true);
		header.setUint16(8, 8, true);
		header.setUint32(18, deflated.length, true);
		header.setUint32(22, content.length, true);
		header.setUint16(26, name.length, true);
		local.push(new Uint8Array(header.buffer), name, deflated);
		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		if (mode !== undefined) {
			entry.setUint16(4, 3 << 8, true); // made on Unix
			entry.setUint32(38, (0o100000 | mode) << 16 >>> 0, true);
		}
		entry.setUint16(10, 8, true);
		entry.setUint32(20, deflated.length, true);
		entry.setUint32(24, content.length, true);
		entry.setUint16(28, name.length, true);
		entry.setUint32(42, offset, true);
		central.push(new Uint8Array(entry.buffer), name);
		offset += 30 + name.length + deflated.length;
	}
	const centralSize = central.reduce((n, a) => n + a.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, Object.keys(files).length, true);
	end.setUint16(10, Object.keys(files).length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	const parts = [...local, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
	let p = 0;
	for (const a of parts) {
		out.set(a, p);
		p += a.length;
	}
	return out;
}

suite('WebCode pod extensions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const authority = 'webpod+p1';
	const remote = (path: string) => URI.from({ scheme: Schemas.vscodeRemote, authority, path });
	const ext = '/root/.webcode/extensions';
	const realFetch = globalThis.fetch;

	teardown(() => globalThis.fetch = realFetch);

	function setup(builtin: object | undefined, commit = 'c1') {
		const logService = new NullLogService();
		const fileService = disposables.add(new FileService(logService));
		disposables.add(fileService.registerProvider(Schemas.vscodeRemote, disposables.add(new InMemoryFileSystemProvider())));
		globalThis.fetch = (async () => builtin ? new Response(JSON.stringify(builtin)) : new Response('', { status: 404 })) as typeof fetch;
		const uriIdentityService = disposables.add(new UriIdentityService(fileService));
		const modes = new Map<string, number | undefined>();
		// Its node runs in the guest (no host processes in this folder).
		const spawns: { cwd?: string; killed: boolean }[] = [];
		const spawn = (_command: string, _args: string[], options?: { cwd?: string }) => {
			const s = { cwd: options?.cwd, killed: false };
			spawns.push(s);
			return { runner: 'guest', kill: async () => { s.killed = true; } };
		};
		const fakePod = { fs: { writeFile: async (path: string, data: Uint8Array, opts?: { mode?: number }) => { modes.set(path, opts?.mode); await fileService.writeFile(remote(path), VSBuffer.wrap(data)); }, rm: (path: string) => fileService.del(remote(path)) }, spawn };
		const pod = new PodExtensions({ pod: Promise.resolve(fakePod as never), podId: 'p1', workspaceRoot: '/workspace' }, { builtinExtensionsUrl: 'https://app.example/webcode-server/builtin-extensions.json' }, commit, fileService, { defaultProfile: { extensionsResource: URI.parse('vscode-userdata:/User/extensions.json') } } as never, uriIdentityService, logService);
		disposables.add({ dispose: () => pod.dispose() });
		const scanner = new WebCodeRemoteExtensionsScannerService({ _serviceBrand: undefined, extensions: pod }, undefined as never, undefined as never, undefined as never, undefined as never, undefined as never, undefined as never, logService);
		const write = (path: string, value: unknown) => fileService.writeFile(remote(path), VSBuffer.fromString(typeof value === 'string' ? value : JSON.stringify(value)));
		return { pod, scanner, write, fileService, modes, spawns };
	}

	test('lists the server\'s built-in extensions and the installed ones, localized; no browser entry for built-ins', async () => {
		const { scanner, write } = setup({
			commit: 'c1',
			appRoot: '/opt/webcode-server',
			extensions: [
				{ path: 'extensions/git', packageJSON: { publisher: 'vscode', name: 'git', version: '1.0.0', engines: { vscode: '*' }, main: './out/main', browser: './dist/browser', displayName: '%displayName%' }, packageNLS: { displayName: 'Git' } },
				{ path: 'extensions/old', packageJSON: { publisher: 'pub', name: 'updated', version: '1.0.0', engines: { vscode: '*' } } },
			],
		});
		await write(ext + '/extensions.json', [
			{ identifier: { id: 'redhat.vscode-yaml', uuid: 'u1' }, version: '2.0.0', location: { scheme: 'file', path: ext + '/redhat.vscode-yaml-2.0.0' }, relativeLocation: 'redhat.vscode-yaml-2.0.0', metadata: { id: 'u1', targetPlatform: 'universal', publisherDisplayName: 'Red Hat' } },
			{ identifier: { id: 'pub.updated' }, version: '2.0.0', location: { scheme: 'file', path: ext + '/pub.updated-2.0.0' } },
			{ identifier: { id: 'pub.removed' }, version: '1.0.0', relativeLocation: 'pub.removed-1.0.0', location: { scheme: 'file', path: ext + '/pub.removed-1.0.0' } },
			{ identifier: { id: 'pub.broken' }, version: '1.0.0', relativeLocation: 'pub.broken-1.0.0', location: { scheme: 'file', path: ext + '/pub.broken-1.0.0' } },
		]);
		await write(ext + '/.obsolete', { 'pub.removed-1.0.0': true });
		await write(ext + '/redhat.vscode-yaml-2.0.0/package.json', { publisher: 'redhat', name: 'vscode-yaml', version: '2.0.0', engines: { vscode: '*' }, browser: './dist/web', description: '%desc%' });
		await write(ext + '/redhat.vscode-yaml-2.0.0/package.nls.json', { desc: 'YAML support' });
		await write(ext + '/pub.updated-2.0.0/package.json', { publisher: 'pub', name: 'updated', version: '2.0.0', engines: { vscode: '*' }, main: './main' });
		await write(ext + '/pub.removed-1.0.0/package.json', { publisher: 'pub', name: 'removed', version: '1.0.0', engines: { vscode: '*' } });
		await write(ext + '/pub.broken-1.0.0/package.json', 'not json {');

		const list = await scanner.scanExtensions();
		assert.deepStrictEqual(list.map(e => [e.identifier.value, e.version, e.isBuiltin, e.extensionLocation.path]), [
			['vscode.git', '1.0.0', true, '/opt/webcode-server/extensions/git'],
			['redhat.vscode-yaml', '2.0.0', false, ext + '/redhat.vscode-yaml-2.0.0'],
			['pub.updated', '2.0.0', false, ext + '/pub.updated-2.0.0'],
		]);
		assert.ok(list.every(e => e.extensionLocation.scheme === Schemas.vscodeRemote && e.extensionLocation.authority === authority));
		const [git, yaml] = list;
		assert.strictEqual(git.displayName, 'Git');
		assert.strictEqual(git.browser, undefined);
		assert.strictEqual(git.main, './out/main');
		assert.strictEqual(yaml.description, 'YAML support');
		assert.strictEqual(yaml.browser, './dist/web');
		assert.strictEqual(yaml.uuid, 'u1');
		assert.strictEqual(yaml.publisherDisplayName, 'Red Hat');
		assert.strictEqual(yaml.targetPlatform, 'universal');
		assert.deepStrictEqual(await scanner.whenExtensionsReady(), { failed: [] });
	});

	test('built-ins of another commit are left out; no extensions folder yet', async () => {
		const { scanner } = setup({ commit: 'other', appRoot: '/opt/webcode-server', extensions: [{ path: 'extensions/git', packageJSON: { publisher: 'vscode', name: 'git', version: '1.0.0', engines: { vscode: '*' } } }] });
		assert.deepStrictEqual(await scanner.scanExtensions(), []);
	});

	test('readZip: deflated entries, directories left out', async () => {
		const entries = readZip(await zip({ 'extension/package.json': '{"a":1}', 'extension/dist/x.js': 'x'.repeat(5000), 'extension.vsixmanifest': '<x/>', 'extension/bin/s': ['', 0o755] }));
		assert.deepStrictEqual(entries.map(e => [e.path, e.mode]), [['extension/package.json', undefined], ['extension/dist/x.js', undefined], ['extension.vsixmanifest', undefined], ['extension/bin/s', 0o755]]);
		assert.strictEqual(new TextDecoder().decode(await entries[1].read()), 'x'.repeat(5000));
		assert.throws(() => readZip(new Uint8Array(30)), /Not a zip/);
	});

	test('a language pack: the server\'s languagepacks.json lists its translations, until it is uninstalled', async () => {
		const { pod, fileService } = setup(undefined);
		const pack = await pod.install(await zip({
			'extension/package.json': JSON.stringify({ publisher: 'MS-CEINTL', name: 'vscode-language-pack-ja', version: '1.148.0', engines: { vscode: '*' }, contributes: { localizations: [{ languageId: 'ja', languageName: 'Japanese', localizedLanguageName: '日本語', translations: [{ id: 'vscode', path: './translations/main.i18n.json' }, { id: 'vscode.git', path: './translations/extensions/vscode.git.i18n.json' }] }] } }),
			'extension/translations/main.i18n.json': '{}',
		}), { id: 'uuid-ja', targetPlatform: 'universal' as never });
		const packs = JSON.parse((await fileService.readFile(remote('/root/.webcode/data/languagepacks.json'))).value.toString());
		assert.deepStrictEqual(Object.keys(packs), ['ja']);
		assert.strictEqual(packs.ja.label, '日本語');
		assert.deepStrictEqual(packs.ja.extensions, [{ extensionIdentifier: { id: 'ms-ceintl.vscode-language-pack-ja' }, version: '1.148.0' }]);
		assert.deepStrictEqual(packs.ja.translations, { vscode: ext + '/ms-ceintl.vscode-language-pack-ja-1.148.0/translations/main.i18n.json', 'vscode.git': ext + '/ms-ceintl.vscode-language-pack-ja-1.148.0/translations/extensions/vscode.git.i18n.json' });
		assert.match(packs.ja.hash, /^[0-9a-f]{32}$/);
		await pod.uninstall(pack);
		assert.deepStrictEqual(JSON.parse((await fileService.readFile(remote('/root/.webcode/data/languagepacks.json'))).value.toString()), {});
	});

	test('install writes the server\'s format, replaces another version, uninstall removes it', async () => {
		const { pod, scanner, fileService, modes, spawns } = setup(undefined);
		const vsix = (version: string) => zip({
			'extension/package.json': JSON.stringify({ publisher: 'Pub', name: 'web', version, engines: { vscode: '*' }, browser: './web.js', displayName: '%n%' }),
			'extension/package.nls.json': JSON.stringify({ n: 'Web ' + version }),
			'extension/web.js': ['exports.activate = () => {};', 0o644],
			'extension/bin/server': ['#!/bin/sh\n', 0o755],
			'extension/../evil.js': 'no',
		});
		await pod.install(await vsix('1.0.0'), { id: 'uuid-1', targetPlatform: 'universal' as never });
		const first = await pod.install(await vsix('1.1.0'), { id: 'uuid-1', targetPlatform: 'alpine-x64' as never });
		assert.strictEqual(first.location.path, ext + '/pub.web-1.1.0-alpine-x64');
		assert.strictEqual(first.manifest.displayName, 'Web 1.1.0');
		assert.ok(await fileService.exists(remote(ext + '/pub.web-1.1.0-alpine-x64/web.js')));
		assert.ok(await fileService.exists(remote(ext + '/pub.web-1.1.0-alpine-x64/bin/server')));
		// node would unpack in the guest (this fake pod): stopped, and the page unpacks: executables keep their mode
		// (written through the pod), other files go through the file service; the archive itself was written first.
		assert.strictEqual(spawns.length, 2);
		assert.ok(spawns.every(s => s.killed && s.cwd?.startsWith(ext + '/.')), JSON.stringify(spawns));
		const written = [...modes].filter(([p]) => !p.endsWith('.zip'));
		assert.deepStrictEqual(written.map(([, mode]) => mode), [0o755, 0o755]);
		assert.ok(written.every(([p]) => p.endsWith('/bin/server')));
		assert.strictEqual(await fileService.exists(remote(ext + '/pub.web-1.0.0')), false);
		assert.strictEqual(await fileService.exists(remote(ext + '/evil.js')), false);
		const stored = JSON.parse((await fileService.readFile(remote(ext + '/extensions.json'))).value.toString());
		assert.deepStrictEqual(stored.map((e: { identifier: { id: string }; version: string; relativeLocation: string }) => [e.identifier.id, e.version, e.relativeLocation]), [['pub.web', '1.1.0', 'pub.web-1.1.0-alpine-x64']]);
		assert.strictEqual(stored[0].metadata.id, 'uuid-1');
		assert.ok(stored[0].metadata.size > 0);
		// The metadata in package.json too (the server leaves such a folder alone), not in the scanned manifest.
		const packageJson = JSON.parse((await fileService.readFile(remote(ext + '/pub.web-1.1.0-alpine-x64/package.json'))).value.toString());
		assert.strictEqual(((await pod.scanInstalled())[0].manifest as { __metadata?: unknown }).__metadata, undefined);
		assert.deepStrictEqual(packageJson.__metadata, { installedTimestamp: stored[0].metadata.installedTimestamp, targetPlatform: 'alpine-x64', size: stored[0].metadata.size });
		assert.deepStrictEqual((await scanner.scanExtensions()).map(e => [e.identifier.value, e.version, e.displayName]), [['Pub.web', '1.1.0', 'Web 1.1.0']]);

		await pod.uninstall(first);
		assert.deepStrictEqual(await scanner.scanExtensions(), []);
		assert.strictEqual(await fileService.exists(remote(ext + '/pub.web-1.1.0-alpine-x64')), false);
		assert.deepStrictEqual((await fileService.resolve(remote(ext))).children?.map(c => c.name), ['extensions.json']);
	});
});
