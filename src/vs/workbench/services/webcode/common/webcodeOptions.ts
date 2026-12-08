/**
 * The subset of a WebPod `Pod` (from `@webpodjs/sdk`) the workbench uses. The workbench does
 * not depend on the SDK package: the embedder page boots the pod and passes it in. Add the members
 * a workbench service needs here.
 */
export interface IWebPod {
	readonly id: string;
}

/**
 * What the embedder page passes to the workbench as `IWorkbenchConstructionOptions.webcode`.
 */
export interface IWebCodeOptions {
	/** The pod, booting in parallel with the workbench; resolves once it is ready. */
	readonly pod: Promise<IWebPod>;
	/** The pod's id; the remote authority is `webpod+<podId>`. */
	readonly podId: string;
	/** The workspace folder, an absolute path in the pod (for example `/workspace`). */
	readonly workspaceRoot: string;
}

export const WEBPOD_AUTHORITY_PREFIX = 'webpod+';

export function webPodAuthority(podId: string): string {
	return WEBPOD_AUTHORITY_PREFIX + podId;
}

/** The pod id of a `webpod+<podId>` authority, or undefined for any other authority. */
export function parseWebPodAuthority(authority: string | undefined): string | undefined {
	return authority?.startsWith(WEBPOD_AUTHORITY_PREFIX) ? authority.slice(WEBPOD_AUTHORITY_PREFIX.length) : undefined;
}
