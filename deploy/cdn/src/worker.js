// The webview and web worker extension host origin's Worker (README.md): one name a webview under the domain
// (`{{uuid}}`), the files of each commit as static assets (webview `pre/` and the extension host iframe), answered
// before this Worker runs with the headers of _headers. The Worker answers the rest: the image proxy, 404 and 405.
// Nothing here redirects (wrangler.toml: html_handling = "none"): a frame-src of a path (the site/ copies' policy)
// matches any path after a redirect.
import { handleImage } from "./image.js";

const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

// What the Worker answers itself is no document, wherever it is (below site/ too, whose files have a frame-src of their
// own): no script, no frame, if a frame opened it.
const NOT_A_DOCUMENT = {
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

export default {
  async fetch(req) {
    const image = await handleImage(req);
    if (image) return image;
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed\n", { status: 405, headers: { "Content-Type": "text/plain", Allow: "GET, HEAD", ...ISOLATION, ...NOT_A_DOCUMENT } });
    }
    return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION, ...NOT_A_DOCUMENT } });
  },
};
