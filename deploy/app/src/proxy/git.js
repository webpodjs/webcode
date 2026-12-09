/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// git's smart HTTP, a kind of request of the app's CORS proxy (cors-proxy.js): the pod's git (its remote helper, a host
// process) reaches remotes through the browser's fetch(), and GitHub's, GitLab's and Bitbucket's git endpoints send no
// CORS headers. The page routes those hosts through the proxy (web/src/network.ts). Only git's own requests go, to the
// hosts allowed (PROXY_GIT_HOSTS): GET <repo>/info/refs?service=git-upload-pack|git-receive-pack and POST
// <repo>/git-upload-pack|git-receive-pack, so that it is not a proxy for anything else on those hosts. git's
// credentials for a remote (Authorization) pass through it to that remote.

import { hostAllowed } from "./cors-proxy.js";

export const DEFAULT_HOSTS = ["github.com", "gitlab.com", "bitbucket.org"];

const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

/** The allowed hosts of a comma-separated list (empty or unset: the defaults); "*.example.com" allows its subdomains. */
export function hostsOf(list) {
  const hosts = String(list ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return hosts.length ? hosts : DEFAULT_HOSTS;
}

/** Whether a request is one of git's smart HTTP requests: its method and URL. */
export function isGitRequest(method, url) {
  const p = url.pathname;
  if (method === "GET" || method === "HEAD") return p.endsWith("/info/refs") && SERVICES.has(url.searchParams.get("service") ?? "");
  if (method === "POST") return [...SERVICES].some((s) => p.endsWith("/" + s));
  return false;
}

/**
 * git's smart HTTP to these hosts, with git's credentials.
 * @param {string[]} [hosts]
 * @returns {import("./cors-proxy.js").RequestKind}
 */
export const gitRequests = (hosts = DEFAULT_HOSTS) => ({ name: "git's smart HTTP (info/refs, git-upload-pack, git-receive-pack)", host: (h) => hostAllowed(hosts, h), allows: isGitRequest, credentials: true });
