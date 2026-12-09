/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// git's smart HTTP, a kind of request of the app's CORS proxy (cors-proxy.js): the pod's git (its remote helper, a host
// process) reaches remotes through the browser's fetch(), and GitHub's, GitLab's and Bitbucket's git endpoints send no
// CORS headers. The page routes those hosts through the proxy (web/src/network.ts). Only git's own requests go, to the
// hosts allowed (PROXY_GIT_HOSTS): GET <repo>/info/refs?service=git-upload-pack|git-receive-pack and POST
// <repo>/git-upload-pack|git-receive-pack, so that it is not a proxy for anything else on those hosts. git's
// credentials for a remote (Authorization) pass through it to that remote. GitHub's rate for requests without
// credentials: fetchGitHub.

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

/** The body of the 401 that stands for GitHub's 429 (fetchGitHub). */
export const GITHUB_RATE_LIMITED = "GitHub turned this request without credentials down for its rate (429), from the proxy's addresses, which many share: with credentials (signed in to GitHub) it goes through.\n";

/**
 * A request to github.com, as git's go. GitHub turns some requests without credentials down for its rate (429,
 * Retry-After) when they come from the proxy's addresses, which many share; another of them may let the same request
 * through. So a GET or HEAD without Authorization is asked again, twice at most; and still 429 (a POST at once: its
 * body is read once), git gets 401 with GitHub's challenge, as for a repository that needs credentials, and asks for
 * them (the GitHub extension's sign-in, or a prompt to sign in) instead of failing: with credentials the request goes
 * through. Requests with credentials, and the other hosts' requests, get the answer as it is.
 * @type {NonNullable<import("./cors-proxy.js").RequestKind["fetch"]>}
 */
export async function fetchGitHub(doFetch, target, init) {
  let resp = await doFetch(target.href, init);
  if (resp.status !== 429 || target.hostname.toLowerCase() !== "github.com" || init.headers.has("authorization")) return resp;
  for (let retry = 0; retry < 2 && resp.status === 429 && (init.method === "GET" || init.method === "HEAD"); retry++) {
    await resp.body?.cancel();
    resp = await doFetch(target.href, init);
  }
  if (resp.status !== 429) return resp;
  await resp.body?.cancel();
  return new Response(init.method === "HEAD" ? null : GITHUB_RATE_LIMITED, { status: 401, statusText: "Unauthorized", headers: { "Content-Type": "text/plain; charset=utf-8", "WWW-Authenticate": 'Basic realm="GitHub"' } });
}

/**
 * git's smart HTTP to these hosts, with git's credentials.
 * @param {string[]} [hosts]
 * @returns {import("./cors-proxy.js").RequestKind}
 */
export const gitRequests = (hosts = DEFAULT_HOSTS) => ({ name: "git's smart HTTP (info/refs, git-upload-pack, git-receive-pack)", host: (h) => hostAllowed(hosts, h), allows: isGitRequest, credentials: true, fetch: fetchGitHub });
