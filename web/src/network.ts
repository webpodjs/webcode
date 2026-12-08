/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The pod's network: git's remotes on the hosts of the app's git proxy (deploy/app/src/git-proxy.js, /_git) go
// through it, as webpod's CORS proxy (their git endpoints send no CORS headers, docs/git.md "Remotes"); everything
// else as webpod routes it by default.

/** The proxy's base URL (its protocol's <base>/v1/fetch); "off": none. */
const GIT_PROXY: string = import.meta.env.VITE_WEBCODE_GIT_PROXY ?? location.origin + "/_git";
/** The hosts routed through it: the Worker's GIT_PROXY_HOSTS. */
export const GIT_HOSTS: string[] = (import.meta.env.VITE_WEBCODE_GIT_HOSTS ?? "github.com,gitlab.com,bitbucket.org").split(",").map((s) => s.trim()).filter(Boolean);

interface Network {
	corsProxy?: unknown;
	routes?: unknown[];
	[k: string]: unknown;
}

/** Adds the git proxy and its routes to the pod's boot options, unless they name a CORS proxy of their own. */
export function contributeNetworkBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	const network = (options.network ?? {}) as Network;
	if (GIT_PROXY === "off" || network.corsProxy || options.network === false) return options;
	return {
		...options,
		network: { ...network, corsProxy: GIT_PROXY, routes: [...(network.routes ?? []), ...GIT_HOSTS.map((host) => ({ host, via: "cors-proxy" }))] },
	};
}
