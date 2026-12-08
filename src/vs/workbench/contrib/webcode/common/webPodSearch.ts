/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { asArray } from '../../../../base/common/arrays.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isEqualOrParent } from '../../../../base/common/extpath.js';
import { parseExcludeExpression } from '../../../../base/common/glob.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { relativePath } from '../../../../base/common/resources.js';
import { fuzzyContains } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Progress } from '../../../../platform/progress/common/progress.js';
import { FileSearchManager } from '../../../services/search/common/fileSearchManager.js';
import { DEFAULT_MAX_SEARCH_RESULTS, IFileMatch, IFileQuery, ISearchComplete, ISearchProgressItem, ISearchResultProvider, ITextQuery, SearchError, SearchErrorCode, serializeSearchError } from '../../../services/search/common/search.js';
import { newToOldPreviewOptions } from '../../../services/search/common/searchExtConversionTypes.js';
import { FileSearchProvider2, FileSearchProviderFolderOptions, FileSearchProviderOptions, TextSearchComplete2, TextSearchProvider2, TextSearchProviderOptions, TextSearchQuery2, TextSearchResult2 } from '../../../services/search/common/searchExtTypes.js';
import type { RipgrepTextSearchOptions } from '../../../services/search/common/searchExtTypesInternal.js';
import { TextSearchManager } from '../../../services/search/common/textSearchManager.js';
import { toCanonicalName } from '../../../services/textfile/common/encoding.js';
import { anchorGlob, getRgArgs, RipgrepParser, rgErrorMsgForDisplay } from './ripgrep.js';
import { IWebPod } from '../../../services/webcode/common/webcodeOptions.js';

/** How the workbench starts ripgrep in the pod: `command` with `args` before ripgrep's own. */
export interface IRipgrepCommand {
	readonly command: string;
	readonly args?: readonly string[];
}

interface IRipgrepRun {
	readonly stderr: string;
	readonly code: number | null;
	readonly cancelled: boolean;
}

/**
 * Runs ripgrep in the pod (WebPod's ripgrep tool, on the host's WebAssembly runtime where the pod has
 * host mode) and streams its stdout to `onData`.
 */
export class PodRipgrep {

	constructor(
		private readonly pod: Promise<IWebPod>,
		private readonly command: IRipgrepCommand,
		private readonly logService: ILogService,
	) { }

	async run(args: string[], cwd: string, onData: (data: Uint8Array) => void, token: CancellationToken): Promise<IRipgrepRun> {
		const pod = await this.pod;
		this.logService.trace(`[webcode] rg ${args.join(' ')} (cwd ${cwd})`);
		const proc = pod.spawn(this.command.command, [...(this.command.args ?? []), ...args], { cwd, outputBuffer: Infinity });
		let cancelled = false;
		const cancel = token.onCancellationRequested(() => {
			cancelled = true;
			proc.kill('SIGKILL').catch(() => { });
		});
		const stderrChunks: string[] = [];
		const readStderr = (async () => {
			const decoder = new TextDecoder();
			const reader = proc.stderr.getReader();
			let size = 0;
			for (; ;) {
				const { value, done } = await reader.read();
				if (done) {
					break;
				}
				if (size < 1e6) {
					const text = decoder.decode(value, { stream: true });
					size += text.length;
					stderrChunks.push(text);
				}
			}
		})();
		const readStdout = (async () => {
			const reader = proc.stdout.getReader();
			for (; ;) {
				const { value, done } = await reader.read();
				if (done) {
					break;
				}
				if (!cancelled) {
					onData(value);
				}
			}
		})();
		try {
			const [status] = await Promise.all([proc.exit, readStdout.catch(() => { }), readStderr.catch(() => { })]);
			return { stderr: stderrChunks.join(''), code: status.code, cancelled };
		} catch (error) {
			throw serializeSearchError(new SearchError(error instanceof Error ? error.message : String(error), SearchErrorCode.rgProcessError));
		} finally {
			cancel.dispose();
		}
	}

}

/** Text search with ripgrep's `--json` output, as the extension host's ripgrep provider does. */
export class PodRipgrepTextSearchProvider implements TextSearchProvider2 {

	readonly supportsExcludeExceptions = true;

	constructor(private readonly rg: PodRipgrep) { }

	async provideTextSearchResults(query: TextSearchQuery2, options: TextSearchProviderOptions, progress: Progress<TextSearchResult2>, token: CancellationToken): Promise<TextSearchComplete2> {
		const results = await Promise.all(options.folderOptions.map(folderOptions => this.searchFolder(query, {
			folderOptions,
			maxResults: options.maxResults,
			previewOptions: options.previewOptions,
			maxFileSize: options.maxFileSize,
			surroundingContext: options.surroundingContext,
		}, progress, token)));
		const complete: TextSearchComplete2 = { limitHit: results.some(c => c.limitHit) };
		const messages = results.flatMap(c => c.message ?? []);
		if (messages.length) {
			complete.message = messages;
		}
		return complete;
	}

	private async searchFolder(query: TextSearchQuery2, options: RipgrepTextSearchOptions, progress: Progress<TextSearchResult2>, token: CancellationToken): Promise<TextSearchComplete2> {
		const excludeExceptions = options.folderOptions.excludeExceptions ?? [];
		if (!excludeExceptions.length) {
			return this.search(query, options, progress, token);
		}

		// ripgrep does not descend into excluded folders, so a second run searches the paths that
		// exclude exceptions re-include and skips the files that the first run reported.
		const reportedPaths = new Set<string>();
		const complete = await this.search({ ...query }, options, new Progress<TextSearchResult2>(result => {
			reportedPaths.add(result.uri.path);
			progress.report(result);
		}), token);
		if (complete.limitHit || token.isCancellationRequested) {
			return complete;
		}

		const ignoreCase = !!options.folderOptions.ignoreGlobCase;
		const { isExcepted } = parseExcludeExpression(Object.fromEntries(excludeExceptions.map(exception => [`!${exception}`, true])), { ignoreCase });
		const nestedFolders = options.folderOptions.nestedFolders ?? [];
		const isReincluded = (path: string) => isExcepted(path) && !nestedFolders.some(folder => isEqualOrParent(path, folder, ignoreCase, true));
		const exceptionComplete = await this.search({ ...query }, { ...options, maxResults: Number.MAX_SAFE_INTEGER }, new Progress<TextSearchResult2>(result => {
			const path = relativePath(options.folderOptions.folder, result.uri);
			if (!reportedPaths.has(result.uri.path) && path !== undefined && isReincluded(path)) {
				progress.report(result);
			}
		}), token, excludeExceptions);

		const messages = [...asArray(complete.message ?? []), ...asArray(exceptionComplete.message ?? [])];
		return messages.length ? { limitHit: exceptionComplete.limitHit, message: messages } : { limitHit: exceptionComplete.limitHit };
	}

	private async search(query: TextSearchQuery2, options: RipgrepTextSearchOptions, progress: Progress<TextSearchResult2>, token: CancellationToken, excludeExceptions?: readonly string[]): Promise<TextSearchComplete2> {
		if (!query.pattern) {
			return { limitHit: false };
		}
		const args = getRgArgs(query, options, excludeExceptions);
		const source = new CancellationTokenSource(token);
		let limitHit = false;
		let gotData = false;
		const parser = new RipgrepParser(
			options.maxResults ?? DEFAULT_MAX_SEARCH_RESULTS,
			options.folderOptions.folder,
			newToOldPreviewOptions(options.previewOptions),
			result => progress.report(result),
			() => {
				limitHit = true;
				source.cancel();
			});
		try {
			const run = await this.rg.run(args, options.folderOptions.folder.path, data => {
				gotData = true;
				parser.handleData(data);
			}, source.token);
			if (!run.cancelled) {
				parser.flush();
				let error: SearchError | null | undefined;
				if (run.stderr && !gotData && (error = rgErrorMsgForDisplay(run.stderr))) {
					throw serializeSearchError(new SearchError(error.message, error.code));
				}
			}
			return { limitHit };
		} finally {
			source.dispose();
		}
	}
}

/**
 * Lists the files of a folder with `rg --files` and matches them to the query's pattern. A session
 * (quick open's typing) lists each folder once and filters that list as the pattern changes.
 */
export class PodRipgrepFileSearchProvider implements FileSearchProvider2 {

	private readonly sessions = new WeakMap<object, Map<string, Promise<string[]>>>();

	constructor(private readonly rg: PodRipgrep) { }

	async provideFileSearchResults(pattern: string, options: FileSearchProviderOptions, token: CancellationToken): Promise<URI[]> {
		const lists = await Promise.all(options.folderOptions.map(async folderOptions => {
			const files = await this.listFiles(folderOptions, options.session, token);
			return { folderOptions, files };
		}));
		const results: URI[] = [];
		const normalized = pattern.replace(/\\/g, '/').toLowerCase();
		for (const { folderOptions, files } of lists) {
			for (const file of files) {
				if (token.isCancellationRequested || results.length >= options.maxResults) {
					return results;
				}
				if (!normalized || fuzzyContains(file.toLowerCase(), normalized)) {
					results.push(URI.joinPath(folderOptions.folder, file));
				}
			}
		}
		return results;
	}

	private listFiles(folderOptions: FileSearchProviderFolderOptions, session: unknown, token: CancellationToken): Promise<string[]> {
		const key = JSON.stringify([folderOptions.folder.toString(), folderOptions.includes, folderOptions.excludes, folderOptions.followSymlinks, folderOptions.useIgnoreFiles]);
		let cache: Map<string, Promise<string[]>> | undefined;
		if (session && typeof session === 'object') {
			cache = this.sessions.get(session);
			if (!cache) {
				cache = new Map();
				this.sessions.set(session, cache);
			}
			const cached = cache.get(key);
			if (cached) {
				return cached;
			}
		}
		// A cached listing outlives the query that started it: only a query without a session cancels it.
		const list = this.runListing(folderOptions, cache ? CancellationToken.None : token);
		if (cache) {
			cache.set(key, list);
			list.catch(() => cache.delete(key));
		}
		return list;
	}

	private async runListing(folderOptions: FileSearchProviderFolderOptions, token: CancellationToken): Promise<string[]> {
		const files: string[] = [];
		const decoder = new TextDecoder();
		let rest = '';
		const run = await this.rg.run(getRgFilesArgs(folderOptions), folderOptions.folder.path, data => {
			const text = rest + decoder.decode(data, { stream: true });
			const lines = text.split('\n');
			rest = lines.pop() ?? '';
			for (const line of lines) {
				if (line) {
					files.push(line.startsWith('./') ? line.slice(2) : line);
				}
			}
		}, token);
		rest += decoder.decode();
		if (rest) {
			files.push(rest.startsWith('./') ? rest.slice(2) : rest);
		}
		// Exit 1: no files. Errors on some paths (permissions) still list the others.
		if (run.code !== 0 && run.code !== 1 && !files.length && !run.cancelled && run.stderr) {
			throw serializeSearchError(new SearchError(run.stderr.split('\n')[0], SearchErrorCode.rgProcessError));
		}
		return files;
	}
}

/** ripgrep's arguments to list the files of a folder for file search. */
export function getRgFilesArgs(folderOptions: FileSearchProviderFolderOptions): string[] {
	const args = ['--files', '--hidden', '--case-sensitive', '--no-require-git', '--no-config'];
	for (const include of folderOptions.includes) {
		args.push('-g', anchorGlob(include));
	}
	for (const exclude of folderOptions.excludes) {
		const pattern = typeof exclude === 'string' ? exclude : exclude.pattern;
		args.push('-g', `!${anchorGlob(pattern)}`);
	}
	if (!folderOptions.useIgnoreFiles.local) {
		args.push('--no-ignore');
	} else if (!folderOptions.useIgnoreFiles.parent) {
		args.push('--no-ignore-parent');
	}
	if (!folderOptions.useIgnoreFiles.global) {
		args.push('--no-ignore-global');
	}
	if (folderOptions.followSymlinks) {
		args.push('--follow');
	}
	return args;
}

/**
 * The workbench's search for `vscode-remote://webpod+<id>` folders: text search and file search run
 * ripgrep in the pod from the page, without an extension host.
 */
export class WebPodSearchResultProvider extends Disposable implements ISearchResultProvider {

	private readonly fileSearchManager = new FileSearchManager();
	private readonly textProvider: PodRipgrepTextSearchProvider;
	private readonly fileProvider: PodRipgrepFileSearchProvider;

	constructor(
		private readonly pod: Promise<IWebPod>,
		rg: PodRipgrep,
	) {
		super();
		this.textProvider = new PodRipgrepTextSearchProvider(rg);
		this.fileProvider = new PodRipgrepFileSearchProvider(rg);
	}

	async getAIName(): Promise<string | undefined> {
		return undefined;
	}

	async textSearch(query: ITextQuery, onProgress?: (p: ISearchProgressItem) => void, token = CancellationToken.None): Promise<ISearchComplete> {
		const collector = new ResultCollector(onProgress);
		const manager = new TextSearchManager({ query, provider: this.textProvider }, {
			readdir: async resource => (await (await this.pod).fs.readdir(resource.path)).map(e => e.name),
			toCanonicalName: encoding => toCanonicalName(encoding),
		}, 'textSearchProvider');
		const stats = await manager.search(matches => matches.forEach(m => collector.add(m)), token);
		return { ...stats, results: collector.results() };
	}

	async fileSearch(query: IFileQuery, token = CancellationToken.None): Promise<ISearchComplete> {
		const collector = new ResultCollector();
		const stats = await this.fileSearchManager.fileSearch(query, this.fileProvider, matches => matches.forEach(m => collector.add(m)), token);
		return { ...stats, results: collector.results() };
	}

	async clearCache(cacheKey: string): Promise<void> {
		this.fileSearchManager.clearCache(cacheKey);
	}
}

class ResultCollector {
	private readonly matches = new Map<string, IFileMatch>();

	constructor(private readonly onProgress?: (p: ISearchProgressItem) => void) { }

	add(match: IFileMatch): void {
		const key = match.resource.toString();
		const existing = this.matches.get(key);
		if (existing) {
			if (existing.results && match.results) {
				existing.results.push(...match.results);
			}
		} else {
			this.matches.set(key, match);
		}
		this.onProgress?.(match);
	}

	results(): IFileMatch[] {
		return [...this.matches.values()];
	}
}

