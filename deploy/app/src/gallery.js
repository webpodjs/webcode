// Same-origin proxy for an Open VSX gallery. The workbench is cross-origin isolated (COEP: require-corp) and Open VSX
// sends CORS headers but no Cross-Origin-Resource-Policy, so its icons and README images, loaded as no-cors images,
// would be blocked (Safari has no COEP: credentialless). Served under the app's own origin they are same-origin, and
// the gallery's JSON is rewritten so that every asset URL it hands out points back here.
// Answers are kept in a cache (the Worker's: caches.default; the dev server's: memoryCache): a version's files (VSIX,
// icons, README...) for 30 days, the queries and the latest versions for 5 minutes.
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
/** A version's files, in the browser: they never change. */
const FOREVER = "public, max-age=31536000, immutable";
/** How long the cache keeps an answer, in seconds: a version's files; what changes as extensions are published. */
const LONG = 30 * 86400, SHORT = 300;
/** Answers that change as extensions are published: the queries, the latest versions, the search. */
const CHANGING = [/^\/vscode\/gallery\/extensionquery$/, /^\/vscode\/gallery\/[^/]+\/[^/]+\/latest$/, /^\/api\/-\/(?:search|query)$/, /^\/api\/[^/-][^/]*\/[^/]+(?:\/latest)?$/];

/** How long the cache keeps the answer to a request (seconds); 0: not kept. */
export function cacheTtl(method, path) {
  if (method !== "GET" && method !== "HEAD" && !(method === "POST" && path === "/vscode/gallery/extensionquery")) return 0;
  if (method !== "POST" && IMMUTABLE.some((re) => re.test(path))) return LONG;
  return CHANGING.some((re) => re.test(path)) ? SHORT : 0;
}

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
 * @param {{ mount?: string, upstream?: string, fetch?: typeof fetch, cache?: { match(req: Request): Promise<Response | undefined>, put(req: Request, res: Response): Promise<void> }, waitUntil?: (p: Promise<unknown>) => void }} [options]
 *   cache: where answers are kept (caches.default in the Worker); waitUntil: the Worker's, to store them after answering.
 */
export async function handleGallery(req, { mount = "/_gallery", upstream = DEFAULT_UPSTREAM, fetch: doFetch = fetch, cache, waitUntil } = {}) {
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
  // Whole answers only: a range or a conditional request goes to the upstream. A query by its body.
  const ttl = cache && !headers.has("range") && !headers.has("if-none-match") && !headers.has("if-modified-since") ? cacheTtl(req.method, path) : 0;
  const key = ttl ? new Request(url.origin + url.pathname + url.search + (body ? (url.search ? "&" : "?") + "query=" + (await sha256(body)) : "")) : undefined;
  const hit = key && (await cache.match(key));
  if (hit) {
    const h = new Headers(hit.headers);
    h.set("Cache-Control", immutable ? FOREVER : "no-cache");
    h.set("X-WebCode-Cache", "hit");
    return new Response(req.method === "HEAD" ? null : hit.body, { status: hit.status, headers: h });
  }

  const target = new URL(upstream.replace(/\/+$/, "") + path);
  target.search = url.search;
  // Open VSX at times drops a connection, before its answer or in the middle of it ("terminated"): a JSON answer is read
  // whole here, and asked for once more; another one is streamed to the client, which sees the cut.
  let res, json;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await doFetch(target, { method: req.method, headers, body, redirect: "follow" });
      const type = res.headers.get("content-type") || "";
      json = req.method !== "HEAD" && /\bjson\b/.test(type) && res.status !== 304 ? await res.text() : undefined;
      break;
    } catch {
      if (attempt) return text(502, "gallery unreachable");
    }
  }

  const out = new Headers(COMMON);
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const v = res.headers.get(name);
    if (v !== null) out.set(name, v);
  }
  if (immutable && res.ok) out.set("Cache-Control", FOREVER);
  else if (!out.has("Cache-Control")) out.set("Cache-Control", "no-cache");
  if (key) out.set("X-WebCode-Cache", "miss");
  /** The answer, kept (a 200's, whole) for ttl seconds. */
  const keep = (response) => {
    if (!key || res.status !== 200 || req.method === "HEAD") return response;
    const stored = new Headers(response.headers);
    stored.set("Cache-Control", "public, max-age=" + ttl);
    stored.delete("X-WebCode-Cache");
    const put = cache.put(key, new Response(response.clone().body, { status: 200, headers: stored })).catch(() => {});
    if (waitUntil) waitUntil(put);
    return waitUntil ? response : put.then(() => response);
  };

  if (json !== undefined) {
    // Asset and file URLs in the gallery's answers point at the upstream: point them here instead.
    const base = url.origin + mount;
    if (res.ok && /^\/vscode\/gallery\/(?:extensionquery$|[^/]+\/[^/]+\/latest$)/.test(path)) json = fillDisplayNames(json);
    const rewritten = rewriteUrls(json, upstream, base);
    return keep(new Response(rewritten, { status: res.status, headers: out }));
  }
  return keep(new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: out }));
}

async function sha256(data) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A cache in memory with the Cache API's match and put, for the dev server: answers up to a quarter of maxBytes, the
 * oldest dropped past maxBytes, each kept for its Cache-Control max-age.
 */
export function memoryCache(maxBytes = 512 * 2 ** 20) {
  const entries = new Map();
  let total = 0;
  const drop = (url) => {
    total -= entries.get(url).body.byteLength;
    entries.delete(url);
  };
  return {
    async match(req) {
      const e = entries.get(req.url);
      if (!e) return undefined;
      if (Date.now() > e.expires) return void drop(req.url);
      return new Response(e.body, { status: e.status, headers: e.headers });
    },
    async put(req, res) {
      const age = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 0);
      const body = await res.arrayBuffer();
      if (!age || body.byteLength > maxBytes / 4) return;
      if (entries.has(req.url)) drop(req.url);
      for (const url of entries.keys()) {
        if (total + body.byteLength <= maxBytes) break;
        drop(url);
      }
      entries.set(req.url, { body, status: res.status, headers: [...res.headers], expires: Date.now() + age * 1000 });
      total += body.byteLength;
    },
  };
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
