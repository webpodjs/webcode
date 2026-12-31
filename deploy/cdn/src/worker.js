// The webview and web worker extension host origin's Worker (README.md): one name a webview under the domain
// (`{{uuid}}`), the files of each commit as static assets (webview `pre/` and the extension host iframe), answered
// before this Worker runs with the headers of _headers. The Worker answers the rest: the image proxy, the documents of
// the sites' copies (below site/: `siteDocument`), 404 and 405.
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

/**
 * What the sites' copies frame (also _headers' /site/*): those copies, and the previews (the Simple Browser's frame of
 * a preview in WebCode's tab on a site's partition). Not the execution origin. (Not exported: a Worker's module exports
 * nothing but handlers and functions.)
 */
const SITE_FRAME_SRC = "frame-src https://*.webpodjs.com/site/ https://*.webpodjs.com/stg/site/ https://*.webpodsandbox.top; object-src 'none'";

/** The two documents a workbench frames below site/, by the end of their path, and the query parameter of each one's salt. */
const ENTRIES = [
  { path: "/vs/workbench/contrib/webview/browser/pre/index.html", salt: "origin", marker: "" },
  { path: "/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html", salt: "salt", marker: "v--" },
];

/**
 * VS Code's name of a frame for `parentOrigin` (src/vs/base/browser/iframe.ts, parentOriginHash, which the frames
 * check themselves): SHA-256 of {parentOrigin, salt}, in base 32, 52 digits.
 */
export async function parentOriginHash(parentOrigin, salt) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ parentOrigin, salt })));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return BigInt("0x" + hex).toString(32).padStart(52, "0");
}

/** Whether `origin` is one of `parents` (space-separated origins with {key}: 16 hex digits for it). */
export function isParent(parents, origin) {
  return (parents ?? "").split(/\s+/).filter((p) => p.includes("{key}")).some((p) => {
    const [before, after] = p.split("{key}");
    return origin.startsWith(before) && origin.endsWith(after) && /^[0-9a-f]{16}$/.test(origin.slice(before.length, origin.length - after.length));
  });
}

/** The frame-ancestors source of `parents`' sites: their host with its first label a wildcard (https://*.webpodapps.top). */
function parentSites(parents) {
  return [...new Set((parents ?? "").split(/\s+/).filter((p) => p.includes("{key}")).map((p) => p.replace(/^(https?:\/\/)[^.]*\./, "$1*.")))].join(" ");
}

/**
 * The Content-Security-Policy of a document below site/ (the frames of WebCode's tab on a site's partition), else null
 * (not one, or not a partition's: answered 404, no document). `parents`: the partitions' origins (SITE_PARENTS, with
 * {key}). A workbench's frame (the webview's index.html, the extension host's iframe) is named after its parent's
 * origin (its `parentOrigin`, with a salt: `parentOriginHash`) and talks to that origin only; it is framed by that
 * origin alone here (`frame-ancestors`): a site's tab, not another site's. The other documents there (the webview's
 * inner fake.html) are framed by their own origin's in a partition's tab.
 */
export async function siteDocument(url, parents) {
  const u = new URL(url);
  if (!/^\/(?:stg\/)?site\//.test(u.pathname) || !u.pathname.endsWith(".html")) return null;
  const sites = parentSites(parents);
  if (!sites) return null;
  const parent = await frameParent(url, parents);
  if (parent === undefined) return SITE_FRAME_SRC + "; frame-ancestors 'self' " + sites;
  return parent && SITE_FRAME_SRC + "; frame-ancestors " + parent;
}

/**
 * The parent of a workbench's frame (the webview's index.html, the extension host's iframe) at `url`: its
 * `parentOrigin`, if that is one of `parents` and the frame's host is named after it (`parentOriginHash`); else null.
 * Not such a frame: undefined. (Also the dev server's, for the frames of its partitions: web/vite.config.ts.)
 */
export async function frameParent(url, parents) {
  const u = new URL(url);
  const entry = ENTRIES.find((e) => u.pathname.endsWith(e.path));
  if (!entry) return undefined;
  const parent = u.searchParams.get("parentOrigin");
  const salt = u.searchParams.get(entry.salt);
  if (!parent || salt === null || !isParent(parents, parent)) return null;
  return u.hostname.split(".")[0] === entry.marker + (await parentOriginHash(parent, salt)) ? parent : null;
}

/** SITE_FRAME_SRC, for the tests. */
export function siteFrameSrc() {
  return SITE_FRAME_SRC;
}

const notFound = () => new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION, ...NOT_A_DOCUMENT } });

export default {
  async fetch(req, env) {
    const image = await handleImage(req);
    if (image) return image;
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed\n", { status: 405, headers: { "Content-Type": "text/plain", Allow: "GET, HEAD", ...ISOLATION, ...NOT_A_DOCUMENT } });
    }
    // The sites' documents come here first (wrangler.toml's run_worker_first): their file, with the policy of its frame.
    const { pathname } = new URL(req.url);
    if (/^\/(?:stg\/)?site\/.*\.html$/.test(pathname)) {
      const csp = await siteDocument(req.url, env?.SITE_PARENTS);
      if (!csp || !env?.ASSETS) return notFound();
      const file = await env.ASSETS.fetch(req);
      if (!file.ok) return notFound();
      const headers = new Headers(file.headers);
      headers.set("Content-Security-Policy", csp);
      return new Response(file.body, { status: file.status, headers });
    }
    return notFound();
  },
};
