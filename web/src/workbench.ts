// The parts of the web workbench's API (vs/workbench/workbench.web.main.internal) the page uses.
// The full types are IWorkbenchConstructionOptions in lib/vscode/src/vs/workbench/browser/web.api.ts.

export interface UriComponents {
	scheme: string;
	authority?: string;
	path?: string;
	query?: string;
	fragment?: string;
}

export interface WorkspaceProvider {
	readonly workspace: { folderUri: unknown } | { workspaceUri: unknown } | undefined;
	readonly trusted: boolean | undefined;
	open(workspace: unknown, options?: { reuse?: boolean; payload?: object }): Promise<boolean>;
}

/** A socket of the remote connection: what the workbench's ISocketFactory returns. */
export type WebSocketFactory = { create(url: string, debugLabel: string): unknown };

/** A request of the workbench for a remote resource (IRemoteResourceRequest). */
export interface RemoteResourceRequest {
	uri: UriComponents;
	respondWith(statusCode: number, body: Uint8Array, headers: Record<string, string>): void;
}

/** IRemoteResourceProvider: where the workbench's remote resource requests arrive. */
export interface RemoteResourceProvider {
	readonly path: string;
	onDidReceiveRequest(listener: (request: RemoteResourceRequest) => void): { dispose(): void };
}

export interface ConstructionOptions {
	remoteAuthority?: string;
	webSocketFactory?: WebSocketFactory;
	workspaceProvider?: WorkspaceProvider;
	webviewEndpoint?: string;
	configurationDefaults?: Record<string, unknown>;
	productConfiguration?: Record<string, unknown>;
	remoteResourceProvider?: RemoteResourceProvider;
	[key: string]: unknown;
}

export interface WorkbenchModule {
	create(domElement: HTMLElement, options: ConstructionOptions): { readonly commands: unknown };
	URI: {
		from(components: UriComponents): { readonly scheme: string; readonly authority: string; readonly path: string };
		revive(components: unknown): { readonly scheme: string; readonly authority: string; readonly path: string };
		parse(value: string): { readonly scheme: string; readonly authority: string; readonly path: string };
	};
	/** The workbench's window (vs/workbench/browser/web.factory.ts): its notifications. */
	window: { showInformationMessage(message: string): Promise<unknown> };
	/** The workbench's commands (vs/workbench/browser/web.factory.ts). */
	commands: { executeCommand(command: string, ...args: unknown[]): Promise<unknown> };
}
