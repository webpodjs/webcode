// The Node side of the editor (the VS Code server and its extension host on WebPod's host
// processes): what it adds to the pod's boot options, and how the workbench connects to it.
import type { Pod } from "@webpodjs/sdk";
import type { WebSocketFactory } from "./workbench";

/** Adds what the server needs (hostExec's read-only tree, environment...) to the pod's boot options. */
export function contributeBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	return options;
}

/**
 * The workbench's connection to the server, through the pod. Undefined: no server yet, and the
 * page opens the workbench without a remote.
 */
export function createWebSocketFactory(_pod: Promise<Pod>): WebSocketFactory | undefined {
	return undefined;
}
