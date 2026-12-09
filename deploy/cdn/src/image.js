// Image proxy of the webview / extension host origin. Webviews (Markdown preview, extension READMEs) are documents
// with COEP: require-corp, so an image of another site loads only if it sends Cross-Origin-Resource-Policy, which most
// do not; COEP: credentialless would let them load without it, but Safari has no credentialless. Images rewritten to
// /_img?url=<https URL> are fetched here without credentials and answered with CORP.

const MAX_BYTES = 10 * 1024 * 1024;
const DAY = "public, max-age=86400";
const IMAGE_TYPE = /^image\/(?:png|jpe?g|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)\b/i;

const BASE = {
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-Content-Type-Options": "nosniff",
  // An SVG opened on its own here runs no script and loads nothing.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

const text = (status, body) => new Response(body + "\n", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...BASE } });

/** The URL to proxy, or null when it is not an https URL of a public host name. */
export function target(param) {
  if (!param) return null;
  let u;
  try {
    u = new URL(param);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const h = u.hostname;
  if (h === "localhost" || h.endsWith(".localhost") || /^[\d.]+$/.test(h) || h.startsWith("[") || !h.includes(".")) return null;
  return u;
}

/** Answers GET/HEAD /_img?url=…; null for other paths. */
export async function handleImage(req, { path = "/_img", fetch: doFetch = fetch } = {}) {
  const url = new URL(req.url);
  if (url.pathname !== path) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return text(405, "method not allowed");
  const t = target(url.searchParams.get("url"));
  if (!t) return text(400, "bad url");
  let res;
  try {
    res = await doFetch(t, {
      headers: { Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8" },
      redirect: "follow",
      credentials: "omit",
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
  } catch {
    return text(502, "unreachable");
  }
  if (!res.ok) return text(res.status === 404 ? 404 : 502, "upstream " + res.status);
  const type = res.headers.get("content-type") || "";
  if (!IMAGE_TYPE.test(type)) return text(415, "not an image");
  const length = Number(res.headers.get("content-length") || 0);
  if (length > MAX_BYTES) return text(413, "too large");
  const headers = { "Content-Type": type, "Cache-Control": DAY, ...BASE };
  if (req.method === "HEAD") return new Response(null, { status: 200, headers });
  // Without a length the body is counted as it streams.
  let seen = 0;
  const limit = new TransformStream({
    transform(chunk, c) {
      seen += chunk.byteLength;
      if (seen > MAX_BYTES) c.error(new Error("too large"));
      else c.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(limit), { status: 200, headers });
}
