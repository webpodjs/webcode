// The folder or workspace the workbench opens in the pod, from the page's URL: ?folder=<path in the pod>,
// ?workspace=<path of a .code-workspace file>, ?ew=true for none; default the pod's workspace folder.
// Opening another one (File > Open Folder, Open Recent) loads the page with it: in this tab, or in a new tab,
// which then offers to take the pod over (one tab per pod, tabs.ts). The workbench keeps the recent list.
import type { WorkspaceProvider } from "./workbench";

type Workspace = { folderUri: UriLike } | { workspaceUri: UriLike } | undefined;

/** The URI type of the workbench (vs/base/common/uri), as far as the page uses it. */
interface UriLike {
	readonly scheme: string;
	readonly authority: string;
	readonly path: string;
}

interface UriModule {
	from(components: { scheme: string; authority?: string; path?: string }): UriLike;
	revive(components: unknown): UriLike;
}

/** The workspace of this page's URL, in the pod of `authority`. */
export function workspaceFromUrl(params: URLSearchParams, authority: string, defaultFolder: string, URI: UriModule): Workspace {
	const uri = (path: string) => URI.from({ scheme: "vscode-remote", authority, path });
	const folder = params.get("folder");
	const workspace = params.get("workspace");
	if (params.get("ew") === "true") {
		return undefined;
	}
	if (workspace?.startsWith("/")) {
		return { workspaceUri: uri(workspace) };
	}
	return { folderUri: uri(folder?.startsWith("/") ? folder : defaultFolder) };
}

/** The page's URL for a workspace of the pod. */
export function urlForWorkspace(current: URL, workspace: Workspace): string {
	const url = new URL(current.href);
	for (const key of ["folder", "workspace", "ew", "payload"]) {
		url.searchParams.delete(key);
	}
	if (!workspace) {
		url.searchParams.set("ew", "true");
	} else if ("folderUri" in workspace) {
		url.searchParams.set("folder", workspace.folderUri.path);
	} else {
		url.searchParams.set("workspace", workspace.workspaceUri.path);
	}
	return url.href;
}

export function createWorkspaceProvider(params: URLSearchParams, authority: string, defaultFolder: string, URI: UriModule): WorkspaceProvider {
	return {
		workspace: workspaceFromUrl(params, authority, defaultFolder, URI),
		trusted: true,
		async open(workspace: unknown, options?: { reuse?: boolean }) {
			const target = toWorkspace(workspace, authority, URI);
			if (target === null) {
				// Another pod, or not a pod's folder: nothing this page opens.
				return false;
			}
			const url = urlForWorkspace(new URL(location.href), target);
			if (options?.reuse) {
				location.href = url;
			} else {
				window.open(url, "_blank", "noopener");
			}
			return true;
		},
	};
}

/** A workspace the workbench asks to open, if it is one of this pod's; null otherwise. */
function toWorkspace(workspace: unknown, authority: string, URI: UriModule): Workspace | null {
	if (!workspace) {
		return undefined;
	}
	const w = workspace as { folderUri?: unknown; workspaceUri?: unknown };
	const uri = URI.revive(w.folderUri ?? w.workspaceUri);
	if (!uri || uri.scheme !== "vscode-remote" || uri.authority !== authority) {
		return null;
	}
	return w.folderUri ? { folderUri: uri } : { workspaceUri: uri };
}
