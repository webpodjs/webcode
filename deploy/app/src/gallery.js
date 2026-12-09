// Same-origin proxy for an Open VSX gallery. The workbench is cross-origin isolated (COEP: require-corp) and Open VSX
// sends CORS headers but no Cross-Origin-Resource-Policy, so its icons and README images, loaded as no-cors images,
// would be blocked (Safari has no COEP: credentialless). Served under the app's own origin they are same-origin, and
// the gallery's JSON is rewritten so that every asset URL it hands out points back here.
// Runtime-neutral (standard fetch/Request/Response): the Cloudflare Worker and the Node dev server both use it.

export const DEFAULT_UPSTREAM = "https://open-vsx.org";

/** Paths (below the mount point) that are forwarded, and the methods each accepts. */
const ROUTES = [
  { re: /^\/vscode\/gallery\/extensionquery$/, methods: ["POST"] },
  { re: /^\/vscode\/gallery\/(?:publishers|vscode)\//, methods: ["GET", "HEAD"] },
  { re: /^\/vscode\/gallery\/[^/]+\/[^/]+\/latest$/, methods: ["GET", "HEAD"] },
  { re: /^\/vscode\/item$/, methods: ["GET", "HEAD"] },
  { re: /^\/vscode\/(?:unpkg|asset)\//, methods: ["GET", "HEAD"] },
  { re: /^\/api\/-\/(?:search|query)$/, methods: ["GET", "HEAD"] },
  { re: /^\/api\/[^/-][^/]*\/[^/]+(?:\/[^/]+)*$/, methods: ["GET", "HEAD"] },
];

/** Responses that never change for a URL: a given version's files. */
const IMMUTABLE = [
  /^\/vscode\/(?:unpkg|asset)\/[^/]+\/[^/]+\/\d[^/]*\//,
  /^\/api\/[^/]+\/[^/]+\/(?:[^/]+\/)?\d[^/]*\/file\//,
];

const FORWARDED_REQUEST_HEADERS = [
  "accept", "content-type", "if-none-match", "if-modified-since", "range",
  "x-market-client-id", "x-client-name", "x-client-version", "x-client-commit",
];
const FORWARDED_RESPONSE_HEADERS = [
  "content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges", "content-disposition",
];
const MAX_QUERY_BYTES = 64 * 1024;
const WEEK = "public, max-age=604800";

const COMMON = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-Content-Type-Options": "nosniff",
};

const text = (status, body, extra = {}) =>
  new Response(body + "\n", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...COMMON, ...extra } });

/**
 * Answers a request whose path starts with `mount` (e.g. "/_gallery") from `upstream`.
 * Returns null when the path is not below `mount`.
 * @param {Request} req
 * @param {{ mount?: string, upstream?: string, fetch?: typeof fetch }} [options]
 */
export async function handleGallery(req, { mount = "/_gallery", upstream = DEFAULT_UPSTREAM, fetch: doFetch = fetch } = {}) {
  const url = new URL(req.url);
  if (url.pathname !== mount && !url.pathname.startsWith(mount + "/")) return null;
  const path = url.pathname.slice(mount.length) || "/";
  const route = ROUTES.find((r) => r.re.test(path));
  if (!route || path.includes("/../") || path.includes("/./")) return text(404, "not found");

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...COMMON,
        "Access-Control-Allow-Methods": route.methods.join(", "),
        "Access-Control-Allow-Headers": FORWARDED_REQUEST_HEADERS.join(", "),
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (!route.methods.includes(req.method)) return text(405, "method not allowed", { Allow: route.methods.join(", ") });

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const v = req.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  let body;
  if (req.method === "POST") {
    body = await req.arrayBuffer();
    if (body.byteLength > MAX_QUERY_BYTES) return text(413, "query too large");
  }

  const immutable = req.method !== "POST" && IMMUTABLE.some((re) => re.test(path));
  const target = new URL(upstream.replace(/\/+$/, "") + path);
  target.search = url.search;
  let res;
  try {
    res = await doFetch(target, {
      method: req.method,
      headers,
      body,
      redirect: "follow",
      // Cloudflare's edge cache; ignored elsewhere.
      cf: immutable ? { cacheEverything: true, cacheTtl: 604800 } : undefined,
    });
  } catch {
    return text(502, "gallery unreachable");
  }

  const out = new Headers(COMMON);
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const v = res.headers.get(name);
    if (v !== null) out.set(name, v);
  }
  if (immutable && res.ok) out.set("Cache-Control", WEEK);
  else if (!out.has("Cache-Control")) out.set("Cache-Control", "no-cache");

  const type = res.headers.get("content-type") || "";
  if (req.method !== "HEAD" && /\bjson\b/.test(type) && res.status !== 304) {
    // Asset and file URLs in the gallery's answers point at the upstream: point them here instead.
    const base = url.origin + mount;
    let json = await res.text();
    if (res.ok && /^\/vscode\/gallery\/(?:extensionquery$|[^/]+\/[^/]+\/latest$)/.test(path)) json = fillDisplayNames(json);
    const rewritten = rewriteUrls(json, upstream, base);
    return new Response(rewritten, { status: res.status, headers: out });
  }
  return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: out });
}

/**
 * Open VSX answers null for the display name of an extension without one (and of its publisher); the workbench takes
 * them for strings (the install dialog's links, labels): its name in their place, as the Marketplace answers.
 * Gallery extensions of an extensionquery answer, or one of a /latest answer; other JSON is left as it is.
 */
export function fillDisplayNames(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return json;
  }
  let filled = false;
  const fill = (e) => {
    if (!e || typeof e !== "object" || typeof e.extensionName !== "string") return;
    if (!e.displayName) {
      e.displayName = e.extensionName;
      filled = true;
    }
    if (e.publisher && typeof e.publisher === "object" && !e.publisher.displayName) {
      e.publisher.displayName = e.publisher.publisherName;
      filled = true;
    }
  };
  if (Array.isArray(data?.results)) for (const r of data.results) for (const e of r?.extensions ?? []) fill(e);
  else fill(data);
  return filled ? JSON.stringify(data) : json;
}

/** Replaces the upstream origin in JSON text, in plain and in JSON-escaped (\/) form. */
export function rewriteUrls(json, upstream, base) {
  const from = upstream.replace(/\/+$/, "");
  return json.split(from + "/").join(base + "/").split(from.replaceAll("/", "\\/") + "\\/").join(base.replaceAll("/", "\\/") + "\\/");
}
