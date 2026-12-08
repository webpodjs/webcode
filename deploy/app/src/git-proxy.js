/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A CORS proxy for git's smart HTTP only (webpod's CORS proxy protocol v1, docs/design/cors-proxy-protocol.md in
// webpodjs/webpod): the pod's git (its remote helper, a host process) reaches remotes through the browser's fetch(),
// and GitHub's, GitLab's and Bitbucket's git endpoints send no CORS headers. The page routes those hosts through
// <mount> (the pod's network.corsProxy, web/src/network.ts). Only git's own requests go: https on port 443, to the
// hosts allowed (GIT_PROXY_HOSTS), GET <repo>/info/refs?service=git-upload-pack|git-receive-pack and POST
// <repo>/git-upload-pack|git-receive-pack, so that it is not a proxy for anything else on those hosts, and only for
// the Origins allowed (GIT_PROXY_ORIGINS: WebCode's execution origin). git's credentials for a remote (Authorization)
// pass through it to that remote: nothing here keeps or logs them.
// Runtime-neutral (standard fetch/Request/Response): the Cloudflare Worker and the Node dev server both use it.

export const DEFAULT_HOSTS = ["github.com", "gitlab.com", "bitbucket.org"];

const MAX_HEADER_LIST = 32 * 1024;
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);
const EXPOSE = "X-Webpod-Status, X-Webpod-Status-Text, X-Webpod-Response-Headers, X-Webpod-Final-Url, X-Webpod-Proxy-Error, X-Webpod-Body-Decoded";
const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

/** A comma-separated list's items (unset: none). */
export const listOf = (list) => String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** The allowed hosts of a comma-separated list (empty or unset: the defaults); "*.example.com" allows its subdomains. */
export function hostsOf(list) {
  const hosts = String(list ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return hosts.length ? hosts : DEFAULT_HOSTS;
}
const hostAllowed = (hosts, host) => hosts.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) : host === h));

/** Whether a request is one of git's smart HTTP requests: its method and URL. */
export function isGitRequest(method, url) {
  const p = url.pathname;
  if (method === "GET" || method === "HEAD") return p.endsWith("/info/refs") && SERVICES.has(url.searchParams.get("service") ?? "");
  if (method === "POST") return [...SERVICES].some((s) => p.endsWith("/" + s));
  return false;
}

function cors(origins, origin) {
  const h = new Headers({ "Access-Control-Expose-Headers": EXPOSE, "Cross-Origin-Resource-Policy": "cross-origin", "Cache-Control": "no-store" });
  if (origins.includes("*")) h.set("Access-Control-Allow-Origin", "*");
  else if (origin && origins.includes(origin)) {
    h.set("Access-Control-Allow-Origin", origin);
    h.set("Vary", "Origin");
  }
  return h;
}

function error(origins, origin, status, kind, message) {
  const h = cors(origins, origin);
  h.set("Content-Type", "application/json");
  h.set("X-Webpod-Proxy-Error", kind);
  return new Response(JSON.stringify({ error: kind, message }), { status, headers: h });
}

/**
 * Answers a request whose path is <mount>/v1/fetch (and its preflight); null for other paths.
 * @param {Request} req
 * @param {{ mount?: string, hosts?: string[], origins?: string[], fetch?: typeof fetch }} [options]
 *   origins: the Origins allowed to use it, WebCode's execution origin (where the pods' net Workers run): none by
 *   default, so that it is no git proxy for any site ("*" opens it).
 */
export async function handleGitProxy(req, { mount = "/_git", hosts = DEFAULT_HOSTS, origins = [], fetch: doFetch = fetch } = {}) {
  const url = new URL(req.url);
  if (url.pathname !== mount + "/v1/fetch") return url.pathname === mount || url.pathname.startsWith(mount + "/") ? error(origins, null, 404, "bad-request", "not found") : null;
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") {
    const h = cors(origins, origin);
    h.set("Access-Control-Allow-Methods", "GET, HEAD, POST");
    h.set("Access-Control-Allow-Headers", "X-Webpod-Url, X-Webpod-Request-Headers, X-Webpod-Redirect, Authorization, Content-Type");
    h.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers: h });
  }
  if (!origins.includes("*") && !origins.includes(origin)) return error(origins, origin, 403, "denied", origins.length ? "this origin may not use the proxy" : "the proxy has no allowed origins (GIT_PROXY_ORIGINS)");
  let target;
  try {
    target = new URL(req.headers.get("X-Webpod-Url") ?? "");
  } catch {
    return error(origins, origin, 400, "bad-request", "X-Webpod-Url is required and must be an absolute URL");
  }
  if (target.protocol !== "https:" || (target.port && target.port !== "443") || target.username || target.password) return error(origins, origin, 403, "denied", "https on port 443 only, without credentials in the URL");
  if (!hostAllowed(hosts, target.hostname.toLowerCase())) return error(origins, origin, 403, "denied", target.hostname + " is not a git host this proxy serves");
  if (!isGitRequest(req.method, target)) return error(origins, origin, 403, "denied", "only git's smart HTTP requests (info/refs, git-upload-pack, git-receive-pack)");
  const listRaw = req.headers.get("X-Webpod-Request-Headers") ?? "[]";
  if (listRaw.length > MAX_HEADER_LIST) return error(origins, origin, 431, "request-headers-too-large", "X-Webpod-Request-Headers exceeds 32 KiB");
  let list;
  try {
    list = JSON.parse(listRaw);
    if (!Array.isArray(list)) throw new Error();
  } catch {
    return error(origins, origin, 400, "bad-request", "X-Webpod-Request-Headers must be a JSON array of [name, value]");
  }
  // git's headers (Authorization: its credentials for this remote, Git-Protocol, Content-Type, Accept-Encoding,...);
  // never a cookie.
  const headers = new Headers();
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [n, v] = pair.map(String);
    if (HOP.has(n.toLowerCase()) || n.toLowerCase() === "cookie") continue;
    try { headers.append(n, v); } catch { /* not a valid header */ }
  }
  if (!headers.has("content-type") && req.headers.get("Content-Type")) headers.set("Content-Type", req.headers.get("Content-Type"));
  let resp;
  try {
    // Redirects go back to git (manual): it follows them through this proxy, which checks each one.
    resp = await doFetch(target.href, { method: req.method, headers, body: req.method === "POST" ? req.body : undefined, redirect: "manual", ...(req.method === "POST" ? { duplex: "half" } : {}) });
  } catch (e) {
    return error(origins, origin, 502, "upstream", String(e?.message ?? e));
  }
  const lines = [];
  for (const [n, v] of resp.headers) if (n !== "set-cookie") lines.push([n, v]);
  const encoded = JSON.stringify(lines);
  if (encoded.length > MAX_HEADER_LIST) return error(origins, origin, 502, "response-headers-too-large", "the target's response headers exceed 32 KiB");
  const h = cors(origins, origin);
  h.set("X-Webpod-Status", String(resp.status));
  h.set("X-Webpod-Status-Text", resp.statusText);
  h.set("X-Webpod-Response-Headers", encoded);
  // fetch() decodes gzip, br and deflate bodies (the Workers runtime's and node's): the client drops the target's
  // Content-Encoding and Content-Length (the protocol's section 2).
  if (resp.headers.has("content-encoding")) h.set("X-Webpod-Body-Decoded", "1");
  h.set("Content-Type", "application/octet-stream");
  return new Response(req.method === "HEAD" ? null : resp.body, { status: 200, headers: h });
}
