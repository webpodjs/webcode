/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { triggerDownload } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Schemas } from '../../../../base/common/network.js';
import { posix } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { RemoteNameContext, ResourceContextKey } from '../../../common/contextkeys.js';
import { ExplorerFolderContext } from '../../files/common/files.js';
import { IWebCodeService } from '../../../services/webcode/browser/webcodeService.js';
import { unzipInPod } from '../../../services/webcode/common/podUnzip.js';
import { IWebPod, IWebPodFs, WEBPOD_AUTHORITY_PREFIX } from '../../../services/webcode/common/webcodeOptions.js';
import { IZipInput, readZip, safeRelativePath, writeZip } from '../../../services/webcode/common/zip.js';

/** A folder of the pod in the Explorer: what the commands work on. */
const PodFolderContext = ContextKeyExpr.and(ResourceContextKey.Scheme.isEqualTo(Schemas.vscodeRemote), RemoteNameContext.isEqualTo('webpod'), ExplorerFolderContext);

/** The folder a command was run on: the Explorer's item, else the first workspace folder; a pod's only. */
function targetFolder(accessor: ServicesAccessor, resource: unknown): URI | undefined {
	const uri = URI.isUri(resource) ? resource : accessor.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri;
	return uri?.scheme === Schemas.vscodeRemote && uri.authority.startsWith(WEBPOD_AUTHORITY_PREFIX) ? uri : undefined;
}

function podOf(accessor: ServicesAccessor): Promise<IWebPod> {
	const pod = accessor.get(IWebCodeService).pod;
	if (!pod) {
		throw new Error(localize('webcode.noPod', "This window has no pod."));
	}
	return pod;
}

/** How often writeInto reports: an update of the notification for each small file would slow the import down. */
const REPORT_EVERY = 50;

/** Writes files into a folder of the pod, keeping their modes, and makes their folders; reports every REPORT_EVERY files. */
async function writeInto(fs: IWebPodFs, folder: string, files: AsyncIterable<{ path: string; data: () => Promise<Uint8Array>; mode?: number }>, report: (done: number) => void, isCancelled: () => boolean): Promise<number> {
	const made = new Set<string>([folder]);
	let done = 0;
	for await (const file of files) {
		if (isCancelled()) {
			throw new CancellationError();
		}
		const rel = safeRelativePath(file.path);
		if (!rel) {
			continue;
		}
		const path = posix.join(folder, rel);
		const dir = posix.dirname(path);
		if (!made.has(dir)) {
			await fs.mkdir(dir, { recursive: true });
			made.add(dir);
		}
		await fs.writeFile(path, await file.data(), { mode: file.mode, durable: false });
		if (++done % REPORT_EVERY === 0) {
			report(done);
		}
	}
	return done;
}

registerAction2(class DownloadFolderAsZip extends Action2 {
	constructor() {
		super({
			id: 'webcode.downloadFolderAsZip',
			title: localize2('webcode.downloadFolderAsZip', "Download as Zip"),
			f1: true,
			precondition: RemoteNameContext.isEqualTo('webpod'),
			menu: { id: MenuId.ExplorerContext, group: '5b_importexport', order: 25, when: PodFolderContext },
		});
	}

	async run(accessor: ServicesAccessor, resource?: unknown): Promise<void> {
		const folder = targetFolder(accessor, resource);
		if (!folder) {
			return;
		}
		const fileService = accessor.get(IFileService);
		const progressService = accessor.get(IProgressService);
		const name = posix.basename(folder.path) || 'pod';
		let cancelled = false;
		const zip = await progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.zipping', "Making {0}.zip", name), cancellable: true }, async progress => {
			const inputs: IZipInput[] = [];
			const walk = async (dir: URI, rel: string): Promise<void> => {
				const stat = await fileService.resolve(dir, { resolveMetadata: true });
				if (rel) {
					inputs.push({ path: rel + '/', mtime: stat.mtime });
				}
				for (const child of stat.children ?? []) {
					if (cancelled) {
						throw new CancellationError();
					}
					const childRel = rel ? rel + '/' + child.name : child.name;
					if (child.isSymbolicLink) {
						continue;
					}
					if (child.isDirectory) {
						await walk(child.resource, childRel);
					} else {
						const content = await fileService.readFile(child.resource);
						inputs.push({ path: childRel, data: content.value.buffer, mtime: child.mtime, mode: child.executable ? 0o755 : 0o644 });
						if (inputs.length % 50 === 0) {
							progress.report({ message: localize('webcode.zippedFiles', "{0} files", inputs.length) });
						}
					}
				}
			};
			await walk(folder, '');
			return writeZip(inputs);
		}, () => { cancelled = true; });
		triggerDownload(zip, name + '.zip');
	}
});

/** Asks for a file with the browser's file picker. */
function pickFile(accept: string): Promise<File | undefined> {
	return new Promise(resolve => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		input.addEventListener('change', () => resolve(input.files?.[0]));
		input.addEventListener('cancel', () => resolve(undefined));
		input.click();
	});
}

registerAction2(class ImportZip extends Action2 {
	constructor() {
		super({
			id: 'webcode.importZip',
			title: localize2('webcode.importZip', "Import Zip..."),
			f1: true,
			precondition: RemoteNameContext.isEqualTo('webpod'),
			menu: { id: MenuId.ExplorerContext, group: '5b_importexport', order: 26, when: PodFolderContext },
		});
	}

	async run(accessor: ServicesAccessor, resource?: unknown, file?: unknown): Promise<void> {
		const folder = targetFolder(accessor, resource);
		if (!folder) {
			return;
		}
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const logService = accessor.get(ILogService);
		const pod = await podOf(accessor);
		// A File given (tests, other commands), else the browser's picker.
		const zipFile = file instanceof Blob ? file : await pickFile('.zip,application/zip');
		if (!zipFile) {
			return;
		}
		const cts = new CancellationTokenSource();
		try {
			const count = await progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.importingZip', "Importing {0}", (zipFile as File).name ?? 'zip'), cancellable: true }, async progress => {
				const data = new Uint8Array(await zipFile.arrayBuffer());
				// The pod's node unpacks it: one write and one process, instead of a request to the pod a file.
				try {
					return (await unzipInPod(pod, data, folder.path, { token: cts.token })).files;
				} catch (e) {
					if (isCancellationError(e)) {
						throw e;
					}
					logService.warn('[webcode] unzipping in the pod failed, writing the files from the page', e);
				}
				const entries = readZip(data);
				async function* files() {
					for (const e of entries) {
						yield { path: e.path, data: () => e.read(), mode: e.mode };
					}
				}
				return writeInto(pod.fs, folder.path, files(), done => progress.report({ message: localize('webcode.importedOf', "{0} of {1} files", done, entries.length), increment: REPORT_EVERY * 100 / entries.length }), () => cts.token.isCancellationRequested);
			}, () => cts.cancel());
			notificationService.info(localize('webcode.imported', "Imported {0} files into {1}.", count, folder.path));
		} finally {
			cts.dispose();
		}
	}
});

/** Asks for a folder with the browser's file picker: its files, each with its path below the folder's parent. */
function pickFolder(): Promise<File[] | undefined> {
	return new Promise(resolve => {
		const input = document.createElement('input');
		input.type = 'file';
		input.webkitdirectory = true;
		input.multiple = true;
		input.addEventListener('change', () => resolve(input.files ? [...input.files] : undefined));
		input.addEventListener('cancel', () => resolve(undefined));
		input.click();
	});
}

registerAction2(class ImportLocalFolder extends Action2 {
	constructor() {
		super({
			id: 'webcode.importLocalFolder',
			title: localize2('webcode.importLocalFolder', "Import Local Folder..."),
			f1: true,
			precondition: RemoteNameContext.isEqualTo('webpod'),
			menu: { id: MenuId.ExplorerContext, group: '5b_importexport', order: 27, when: PodFolderContext },
		});
	}

	async run(accessor: ServicesAccessor, resource?: unknown, picked?: unknown): Promise<void> {
		const folder = targetFolder(accessor, resource);
		if (!folder) {
			return;
		}
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const fs = (await podOf(accessor)).fs;
		// Files given (tests), else the browser's folder picker (an input's: every browser has it, and it asks for
		// nothing more than the choice; File System Access's picker asked again, and in Chrome on macOS copied nothing).
		const files = Array.isArray(picked) && picked.every(f => f instanceof File) ? picked as File[] : await pickFolder();
		if (!files?.length) {
			return;
		}
		const name = (files[0].webkitRelativePath || files[0].name).split('/')[0];
		let cancelled = false;
		try {
			const count = await progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.importingFolder', "Copying {0} into the pod", name), cancellable: true }, async progress => {
				async function* entries() {
					for (const file of files!) {
						yield { path: file.webkitRelativePath || file.name, data: async () => new Uint8Array(await file.arrayBuffer()) };
					}
				}
				return writeInto(fs, folder.path, entries(), done => progress.report({ message: localize('webcode.copiedOf', "{0} of {1} files", done, files!.length), increment: REPORT_EVERY * 100 / files!.length }), () => cancelled);
			}, () => { cancelled = true; });
			notificationService.info(localize('webcode.importedFolder', "Copied {0} files into {1}.", count, posix.join(folder.path, name)));
		} catch (error) {
			if (!isCancellationError(error)) {
				notificationService.error(localize('webcode.importFolderFailed', "Copying {0} into the pod failed: {1}", name, error instanceof Error ? error.message : String(error)));
			}
		}
	}
});
