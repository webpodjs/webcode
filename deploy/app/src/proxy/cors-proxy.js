/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The app's CORS proxy for the pods, under /_proxy (webpod's CORS proxy protocol v1, docs/design/cors-proxy-protocol.md
// in webpodjs/webpod): the pod's network (its net Worker, the browser's fetch()) reaches through it the servers that
// send no CORS headers. A pod has one CORS proxy (network.corsProxy, web/src/network.ts), so this one endpoint serves
// every kind of request the pods need, and only those: git's smart HTTP (git.js), GitHub release downloads
// (github-releases.js) and Alpine's packages (alpine.js). Each kind names its hosts and its requests; anything else is
// denied before anything is fetched. https on port 443 only, without credentials in the URL, for the Origins allowed
// (WebCode's execution origin, where the pods' net Workers make their requests). Redirects go back to the client,
// which follows them through the proxy again: each is checked. Nothing here keeps or logs the requests' headers.
// Runtime-neutral (standard fetch/Request/Response): the Cloudflare Worker and the Node dev server both use it.

const MAX_HEADER_LIST = 32 * 1024;
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);
const EXPOSE = "X-Webpod-Status, X-Webpod-Status-Text, X-Webpod-Response-Headers, X-Webpod-Final-Url, X-Webpod-Proxy-Error, X-Webpod-Body-Decoded";

/** A comma-separated list's items (unset: none). */
export const listOf = (list) => String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Whether a host is one of a list's; "*.example.com" stands for its subdomains. */
export const hostAllowed = (hosts, host) => hosts.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) : host === h));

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
 * @typedef {object} RequestKind A kind of request the proxy forwards.
 * @property {string} name What it is, for the denials' messages ("git's smart HTTP").
 * @property {(host: string) => boolean} host Whether a host (lower case) is one of its hosts.
 * @property {(method: string, url: URL) => boolean} allows Whether a request to one of its hosts is one of its requests.
 * @property {boolean} [credentials] Whether the client's Authorization goes to the target (git's, for a remote); cookies never do.
 * @property {(url: URL) => number} [cacheTtl] How long the Worker's cache (Cloudflare's) may keep the target's
 *   successful responses, in seconds, for files that do not change (none by default); a 404 is kept a minute (a
 *   mirror that has not caught up yet), a server's error not at all. Node's fetch() ignores it.
 * @property {(doFetch: typeof fetch, target: URL, init: RequestInit & { headers: Headers }) => Promise<Response>} [fetch]
 *   How it fetches the target, when not with one fetch() (git's requests to GitHub: git.js).
 */

/**
 * Answers a request whose path is <mount>/v1/fetch (and its preflight); null for other paths.
 * @param {Request} req
 * @param {{ mount?: string, kinds?: RequestKind[], origins?: string[], fetch?: typeof fetch }} [options]
 *   kinds: the requests it forwards (none by default); origins: the Origins allowed to use it, WebCode's execution
 *   origin: none by default, so that it is no proxy for any site ("*" opens it).
 */
export async function handleCorsProxy(req, { mount = "/_proxy", kinds = [], origins = [], fetch: doFetch = fetch } = {}) {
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
  if (!origins.includes("*") && !origins.includes(origin)) return error(origins, origin, 403, "denied", origins.length ? "this origin may not use the proxy" : "the proxy has no allowed origins (PROXY_ORIGINS)");
  let target;
  try {
    target = new URL(req.headers.get("X-Webpod-Url") ?? "");
  } catch {
    return error(origins, origin, 400, "bad-request", "X-Webpod-Url is required and must be an absolute URL");
  }
  if (target.protocol !== "https:" || (target.port && target.port !== "443") || target.username || target.password) return error(origins, origin, 403, "denied", "https on port 443 only, without credentials in the URL");
  const host = target.hostname.toLowerCase();
  const ofHost = kinds.filter((k) => k.host(host));
  if (!ofHost.length) return error(origins, origin, 403, "denied", target.hostname + " is not a host this proxy serves");
  const kind = ofHost.find((k) => k.allows(req.method, target));
  if (!kind) return error(origins, origin, 403, "denied", "only " + ofHost.map((k) => k.name).join(" and ") + " on " + target.hostname);
  const listRaw = req.headers.get("X-Webpod-Request-Headers") ?? "[]";
  if (listRaw.length > MAX_HEADER_LIST) return error(origins, origin, 431, "request-headers-too-large", "X-Webpod-Request-Headers exceeds 32 KiB");
  let list;
  try {
    list = JSON.parse(listRaw);
    if (!Array.isArray(list)) throw new Error();
  } catch {
    return error(origins, origin, 400, "bad-request", "X-Webpod-Request-Headers must be a JSON array of [name, value]");
  }
  // The client's headers (git's Authorization: its credentials for this remote, Git-Protocol, Content-Type, Range,
  // Accept-Encoding,...); never a cookie, Authorization only for the kinds that take credentials.
  const headers = new Headers();
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [n, v] = pair.map(String);
    const lower = n.toLowerCase();
    if (HOP.has(lower) || lower === "cookie" || (lower === "authorization" && !kind.credentials)) continue;
    try { headers.append(n, v); } catch { /* not a valid header */ }
  }
  if (!headers.has("content-type") && req.headers.get("Content-Type")) headers.set("Content-Type", req.headers.get("Content-Type"));
  const post = req.method === "POST";
  let resp;
  try {
    // Redirects go back to the client (manual): it follows them through this proxy, which checks each one.
    const cf = kind.cacheTtl ? { cf: { cacheTtlByStatus: { "200-299": kind.cacheTtl(target), "404": 60, "500-599": 0 }, cacheEverything: true } } : {};
    const init = { method: req.method, headers, body: post ? req.body : undefined, redirect: "manual", ...(post ? { duplex: "half" } : {}), ...cf };
    resp = await (kind.fetch ? kind.fetch(doFetch, target, init) : doFetch(target.href, init));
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
