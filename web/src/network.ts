/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The pod's network: git's remotes, GitHub's release downloads and Alpine's packages (the guest's apk) go through the
// app's CORS proxy (/_proxy, deploy/app/src/proxy/), as webpod's CORS proxy: their git endpoints, release assets and
// package repositories send no CORS headers (docs/git.md "Remotes", docs/extensions.md "Downloads from GitHub
// releases", docs/python.md). Everything else goes as webpod routes it by default.

/** The proxy's base URL (its protocol's <base>/v1/fetch); "off": none. */
const PROXY: string = import.meta.env.VITE_WEBCODE_PROXY ?? location.origin + "/_proxy";
/** The git hosts routed through it: the Worker's PROXY_GIT_HOSTS. */
const GIT_HOSTS: string[] = (import.meta.env.VITE_WEBCODE_PROXY_GIT_HOSTS ?? "github.com,gitlab.com,bitbucket.org").split(",").map((s) => s.trim()).filter(Boolean);
/** GitHub's release downloads: github.com and the hosts of its signed asset URLs (deploy/app/src/proxy/github-releases.js). */
const RELEASE_HOSTS = ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];
/** Alpine's package repositories, the guest's apk's (deploy/app/src/proxy/alpine.js). */
const ALPINE_HOSTS = ["dl-cdn.alpinelinux.org"];

interface Network {
	corsProxy?: unknown;
	routes?: unknown[];
	[k: string]: unknown;
}

/** Adds the CORS proxy and its routes to the pod's boot options, unless they name a CORS proxy of their own. */
export function contributeNetworkBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	const network = (options.network ?? {}) as Network;
	if (PROXY === "off" || network.corsProxy || options.network === false) return options;
	return {
		...options,
		network: { ...network, corsProxy: PROXY, routes: [...(network.routes ?? []), ...[...new Set([...GIT_HOSTS, ...RELEASE_HOSTS, ...ALPINE_HOSTS])].map((host) => ({ host, via: "cors-proxy" }))] },
	};
}
