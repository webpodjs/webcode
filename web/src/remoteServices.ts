// What the workbench's remote services (search, terminals, files; src/vs/workbench/contrib/webcode)
// need from the pod's boot options.
import type { ToolLock } from "@webpodjs/sdk";

/**
 * ripgrep for search (WebPod's tool package, run on the host through node): its launcher at
 * /root/.webpod/bin/rg, downloaded on first use.
 */
export const RIPGREP_TOOL: ToolLock = {
	name: "@webpodjs/tool-ripgrep",
	version: "16.0.0-wp.1",
	integrity: "sha512-nXmNcGsKyd3EnIWw1p+3LmryadtLv6rGGDrLQPe1T+4DFHLsVqFdFI1wtEzN1CpZ/rbIiWm3h1u/y/c70/kEaw==",
	commands: ["rg"],
};

/** Adds the remote services' tools to the pod's boot options. */
export function contributeRemoteServicesBootOptions<T extends { tools?: ToolLock[] }>(options: T): T {
	const tools = options.tools ?? [];
	return tools.some((t) => t.name === RIPGREP_TOOL.name) ? options : { ...options, tools: [...tools, RIPGREP_TOOL] };
}
