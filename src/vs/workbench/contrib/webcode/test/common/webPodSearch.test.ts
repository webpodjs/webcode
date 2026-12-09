/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { FileChangesEvent, FileChangeType } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IFileMatch, IFileQuery, ISearchProgressItem, ITextQuery, ITextSearchMatch, QueryType } from '../../../../services/search/common/search.js';
import { FakeWebPod, IFakeSpawn } from '../../../../services/webcode/test/common/fakeWebPod.js';
import { fixRegexNewline, getRgArgs } from '../../common/ripgrep.js';
import { FILE_LISTING_REFRESH_DELAY, getRgFilesArgs, PodRipgrep, WebPodSearchResultProvider } from '../../common/webPodSearch.js';

const folder = URI.from({ scheme: 'vscode-remote', authority: 'webpod+test', path: '/workspace' });

// `rg --json` of "hello" in a folder with src/a.ts and b.txt (ripgrep 14).
const RG_JSON = [
	'{"type":"begin","data":{"path":{"text":"./src/a.ts"}}}',
	'{"type":"match","data":{"path":{"text":"./src/a.ts"},"lines":{"text":"const hello = \\"héllo world hello\\";\\n"},"line_number":2,"absolute_offset":13,"submatches":[{"match":{"text":"hello"},"start":6,"end":11},{"match":{"text":"hello"},"start":28,"end":33}]}}',
	'{"type":"end","data":{"path":{"text":"./src/a.ts"},"binary_offset":null,"stats":{}}}',
	'{"type":"begin","data":{"path":{"text":"./b.txt"}}}',
	'{"type":"match","data":{"path":{"text":"./b.txt"},"lines":{"text":"hello again\\n"},"line_number":2,"absolute_offset":8,"submatches":[{"match":{"text":"hello"},"start":0,"end":5}]}}',
	'{"type":"end","data":{"path":{"text":"./b.txt"},"binary_offset":null,"stats":{}}}',
	'{"data":{"stats":{}},"type":"summary"}',
].join('\n') + '\n';

function textQuery(pattern: string, maxResults?: number): ITextQuery {
	return { type: QueryType.Text, folderQueries: [{ folder }], contentPattern: { pattern }, maxResults };
}

function fileQuery(filePattern: string, cacheKey?: string): IFileQuery {
	return { type: QueryType.File, folderQueries: [{ folder }], filePattern, cacheKey, sortByScore: true };
}

suite('WebPod search', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let pod: FakeWebPod;
	let search: WebPodSearchResultProvider;
	let filesChanged: Emitter<FileChangesEvent>;

	setup(() => {
		pod = new FakeWebPod();
		pod.fs.addDir('/workspace');
		filesChanged = store.add(new Emitter<FileChangesEvent>());
		search = store.add(new WebPodSearchResultProvider(Promise.resolve(pod), new PodRipgrep(Promise.resolve(pod), { command: 'rg' }, new NullLogService()), filesChanged.event));
	});

	function answer(handler: (spawn: IFakeSpawn) => void) {
		pod.onSpawn = handler;
	}

	test('text search runs rg --json in the folder and maps byte offsets to columns', async () => {
		answer(s => {
			// Delivered in pieces that cut lines and characters apart.
			const bytes = new TextEncoder().encode(RG_JSON);
			const text = new TextDecoder().decode(bytes);
			s.write(text.slice(0, 101));
			s.write(text.slice(101, 333));
			s.write(text.slice(333));
			s.exit(0);
		});
		const progress: ISearchProgressItem[] = [];
		const complete = await search.textSearch(textQuery('hello'), p => progress.push(p));

		assert.strictEqual(pod.spawns.length, 1);
		const spawn = pod.spawns[0];
		assert.strictEqual(spawn.command, 'rg');
		assert.strictEqual(spawn.options.cwd, '/workspace');
		assert.ok(spawn.args.includes('--json'));
		assert.deepStrictEqual(spawn.args.slice(-3), ['--', 'hello', '.']);

		const byPath = new Map(complete.results.map(r => [r.resource.path, r]));
		assert.deepStrictEqual([...byPath.keys()].sort(), ['/workspace/b.txt', '/workspace/src/a.ts']);
		assert.strictEqual(byPath.get('/workspace/src/a.ts')!.resource.authority, 'webpod+test');
		const match = byPath.get('/workspace/src/a.ts')!.results![0] as ITextSearchMatch;
		assert.deepStrictEqual(match.rangeLocations.map(r => [r.source.startLineNumber, r.source.startColumn, r.source.endColumn]), [[1, 6, 11], [1, 27, 32]]);
		assert.strictEqual(complete.limitHit, false);
		assert.strictEqual(progress.length, 2);
	});

	test('text search stops ripgrep at the result limit', async () => {
		answer(s => s.write(RG_JSON));
		const complete = await search.textSearch(textQuery('hello', 2));
		assert.strictEqual(complete.limitHit, true);
		assert.deepStrictEqual(pod.spawns[0].kills, ['SIGKILL']);
		assert.strictEqual(complete.results.reduce((n, r) => n + (r.results?.length ?? 0), 0), 1);
	});

	test('text search reports ripgrep regex errors', async () => {
		answer(s => {
			s.writeStderr('regex parse error:\n    (\n    ^\nerror: unclosed group\n');
			s.exit(2);
		});
		await assert.rejects(search.textSearch({ ...textQuery('('), contentPattern: { pattern: '(', isRegExp: true } }), /Regex parse error/);
	});

	test('text search cancelled kills ripgrep', async () => {
		const source = new CancellationTokenSource();
		answer(() => source.cancel());
		await search.textSearch(textQuery('hello'), undefined, source.token).catch(() => { });
		assert.deepStrictEqual(pod.spawns[0].kills, ['SIGKILL']);
		source.dispose();
	});

	const paths = (results: IFileMatch[]) => results.map(r => r.resource.path).sort();

	test('file search lists the folder once for the sessions and filters by the pattern', async () => {
		answer(s => {
			s.write('./src/app.ts\n./src/b');
			s.write('ar.ts\n./README.md\n');
			s.exit(0);
		});
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('', 'k'))).results), ['/workspace/README.md', '/workspace/src/app.ts', '/workspace/src/bar.ts']);
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('sapp', 'k'))).results), ['/workspace/src/app.ts']);
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('readme', 'k'))).results), ['/workspace/README.md']);
		assert.strictEqual(pod.spawns.length, 1);
		assert.ok(pod.spawns[0].args.includes('--files'));

		// Another session (quick open again): the same listing.
		await search.clearCache('k');
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('app', 'k2'))).results), ['/workspace/src/app.ts']);
		assert.strictEqual(pod.spawns.length, 1);

		// A query of its own lists the folder for itself.
		await search.fileSearch(fileQuery('app'));
		assert.strictEqual(pod.spawns.length, 2);
	});

	test('file search lists a folder again once files were added or deleted there', () => runWithFakedTimers({}, async () => {
		let listing = './src/app.ts\n';
		answer(s => {
			s.write(listing);
			s.exit(0);
		});
		await search.fileSearch(fileQuery('', 'k'));
		listing += './src/new.ts\n';
		// A change of a file, or out of the folder: nothing to list again.
		filesChanged.fire(new FileChangesEvent([{ type: FileChangeType.UPDATED, resource: URI.joinPath(folder, 'src/app.ts') }], false));
		filesChanged.fire(new FileChangesEvent([{ type: FileChangeType.ADDED, resource: folder.with({ path: '/root/x' }) }], false));
		await timeout(FILE_LISTING_REFRESH_DELAY * 2);
		assert.strictEqual(pod.spawns.length, 1);

		filesChanged.fire(new FileChangesEvent([{ type: FileChangeType.ADDED, resource: URI.joinPath(folder, 'src/new.ts') }], false));
		// Until the folder's listing is made again, the one before.
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('', 'k2'))).results), ['/workspace/src/app.ts']);
		await timeout(FILE_LISTING_REFRESH_DELAY * 2);
		assert.strictEqual(pod.spawns.length, 2);
		assert.deepStrictEqual(paths((await search.fileSearch(fileQuery('', 'k3'))).results), ['/workspace/src/app.ts', '/workspace/src/new.ts']);
	}));

	test('file search arguments', () => {
		assert.deepStrictEqual(getRgFilesArgs({
			folder, includes: ['src/**'], excludes: ['**/node_modules', { baseUri: folder, pattern: 'out' }], followSymlinks: true,
			useIgnoreFiles: { local: true, parent: false, global: false },
		}), ['--files', '--hidden', '--case-sensitive', '--no-require-git', '--no-config', '-g', '/src/**', '-g', '!**/node_modules', '-g', '!/out', '--no-ignore-parent', '--no-ignore-global', '--follow']);
	});

	test('text search arguments match the extension host engine', () => {
		const args = getRgArgs({ pattern: 'a\\nb', isRegExp: true }, {
			folderOptions: { folder, includes: [], excludes: ['**/node_modules'], followSymlinks: false, encoding: 'utf8', useIgnoreFiles: { local: true, parent: true, global: true } },
			maxResults: 100, previewOptions: { matchLines: 1, charsPerLine: 100 }, maxFileSize: undefined, surroundingContext: 0,
		});
		assert.deepStrictEqual(args, ['--hidden', '--no-require-git', '--ignore-case', '-g', '!**/node_modules', '--crlf', '--engine', 'auto', '--regexp', 'a(?:\\r?\\n)b', '--no-config', '--json', '--', '.']);
		assert.strictEqual(fixRegexNewline('[^\\n]\\\\n'), '[^\\n]\\\\n');
	});
});
