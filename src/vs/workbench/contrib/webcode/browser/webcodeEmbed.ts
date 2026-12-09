/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { IRemoteExplorerService } from '../../../services/remote/common/remoteExplorerService.js';
import { Tunnel } from '../../../services/remote/common/tunnelModel.js';
import { getWebCodeOptions, webPodAuthority } from '../../../services/webcode/common/webcodeOptions.js';

/** A problem of the Problems view, as the embed's SDK gives it (sdk/src/index.ts, `Problem`). */
interface IEmbedProblem {
	readonly path: string;
	readonly line: number;
	readonly column: number;
	readonly severity: 'error' | 'warning' | 'info' | 'hint';
	readonly message: string;
	readonly source?: string;
}

const SEVERITY: Record<MarkerSeverity, IEmbedProblem['severity']> = {
	[MarkerSeverity.Error]: 'error',
	[MarkerSeverity.Warning]: 'warning',
	[MarkerSeverity.Info]: 'info',
	[MarkerSeverity.Hint]: 'hint',
};

/**
 * What the embed's SDK asks of the workbench (docs/embedding.md; the page's side is web/src/embedChannel.ts): the
 * project's problems (`webcode.embed.diagnostics`), a file of it opened (`webcode.embed.open`), and the ports
 * forwarded as previews (`options.webcode.embed.onPreview`). Only on the embed page.
 */
class WebCodeEmbedContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeEmbed';

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IMarkerService markerService: IMarkerService,
		@IEditorService editorService: IEditorService,
		@IRemoteExplorerService remoteExplorerService: IRemoteExplorerService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		const embed = options?.embed;
		if (!options || !embed) {
			return;
		}
		const authority = webPodAuthority(options.podId);
		const folder = options.workspaceRoot;
		this._register(CommandsRegistry.registerCommand('webcode.embed.diagnostics', (): IEmbedProblem[] => markerService.read()
			.filter(m => m.resource.scheme === 'vscode-remote' && m.resource.authority === authority && m.resource.path.startsWith(folder + '/'))
			.map(m => ({
				path: m.resource.path.slice(folder.length + 1),
				line: m.startLineNumber,
				column: m.startColumn,
				severity: SEVERITY[m.severity] ?? 'info',
				message: m.message,
				...(m.source ? { source: m.source } : {}),
			}))));
		this._register(CommandsRegistry.registerCommand('webcode.embed.open', async (_accessor, path: string, line?: number, column?: number) => {
			const resource = URI.from({ scheme: 'vscode-remote', authority, path: path.startsWith('/') ? path : folder + '/' + path });
			const selection = typeof line === 'number' ? { startLineNumber: line, startColumn: typeof column === 'number' ? column : 1 } : undefined;
			await editorService.openEditor({ resource, options: { pinned: true, ...(selection ? { selection } : {}) } });
		}));
		const onPreview = embed.onPreview;
		if (onPreview) {
			const model = remoteExplorerService.tunnelModel;
			const report = (tunnel: Tunnel) => onPreview({ port: tunnel.remotePort, url: tunnel.localUri.toString(true) });
			for (const tunnel of model.forwarded.values()) {
				report(tunnel);
			}
			this._register(model.onForwardPort(tunnel => tunnel && report(tunnel)));
		}
	}
}

// Before the workbench is restored (its editors, once the pod's server is up): the SDK's calls come once the pod is.
registerWorkbenchContribution2(WebCodeEmbedContribution.ID, WebCodeEmbedContribution, WorkbenchPhase.BlockRestore);
