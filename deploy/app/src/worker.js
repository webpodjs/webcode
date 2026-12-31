// The WebCode app origin's Worker (README.md). The workbench and the embed page are static assets, answered before
// this Worker runs with the headers of _headers; the Worker answers the rest: the Open VSX proxy under /_gallery,
// the pods' CORS proxy under /_proxy (git's smart HTTP, GitHub release downloads, Alpine's packages), GitHub's device
// code flow under /_auth/github, the pages at / and /embed/ (on WebCode's former host, / goes to its own: MOVED_HOSTS,
// and /_migrate.html hands its origin's data to WebCode's: migrate.js),
// the files staged as their precompressed copies (precompressed.js), 404 and 405 otherwise. Every response keeps the page cross-origin isolated.
// A site's partition, the origin PARTITIONS names for its key (https://{key}-code.webpodapps.top: docs/embedding.md, "Sites
// apart"), is the attach page's for that site's pod, served by a Worker of its own (wrangler.toml's *-sites
// environments) that answers every request there: neither the app's pages (/, the embed's: all of /embed/, and every
// other page, but the attach page and the preview tab) nor sign-in; and every answer with siteCsp, so that no document
// there frames the execution origin (nor anything but the sites' frames, SITE_FRAMES, and the previews). Nothing on
// another host its route matches (a name that looks like a partition's and is none).
import { handleGitHubAuth } from "./auth.js";
import { handleMigrate } from "./migrate.js";
import { handleGallery } from "./gallery.js";
import { handlePrecompressed } from "./precompressed.js";
import { handleCorsProxy, listOf } from "./proxy/cors-proxy.js";
import { gitRequests, hostsOf } from "./proxy/git.js";
import { releaseDownloads } from "./proxy/github-releases.js";
import { alpinePackages } from "./proxy/alpine.js";

/** Whether `origin` is a site's partition: `partitions` (an origin with {key}, as web/src/partition.ts) with 16 hex digits for the key. */
export function isPartition(partitions, origin) {
  if (!partitions || !partitions.includes("{key}")) return false;
  const [before, after] = partitions.split("{key}");
  if (!origin.startsWith(before) || !origin.endsWith(after)) return false;
  return /^[0-9a-f]{16}$/.test(origin.slice(before.length, origin.length - after.length));
}

/** Whether \`hostname\` is of the form of \`partitions\`' hosts (\`<anything>-code.webpodapps.top\`), a partition's or not. */
export function partitionLike(partitions, hostname) {
  if (!partitions || !partitions.includes("{key}")) return false;
  const [before, after] = partitions.replace(/^https?:\/\//, "").split("{key}");
  return hostname.length > before.length + after.length && hostname.startsWith(before) && hostname.endsWith(after.replace(/:\d+$/, ""));
}

const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** The pages another site's page opens in a tab, which it reaches (its opener): not isolated, not framed (_headers). */
const OPENED_PAGES = ["/embed/handoff.html", "/embed/attach.html"];

/**
 * A static file's headers (_headers'): a path with a commit or a content hash in it is cached for good; a page (an HTML
 * document) is not stored, which keeps WebKit from keeping it in its back-forward cache, frozen with its pod open (iOS's
 * Safari: a page of the same pod that follows in the tab could not open it). Other sites frame the embed page
 * (docs/embedding.md), which Chromium isolates in any page (Document-Isolation-Policy); no site frames the rest. The
 * pages another site opens are not isolated.
 */
export function fileHeaders(pathname) {
  const immutable = /^\/(?:vscode|assets)\//.test(pathname);
  const page = pathname === "/" || pathname.endsWith(".html");
  const opened = OPENED_PAGES.includes(pathname);
  const framing = pathname.startsWith("/embed/") && !opened ? { "Document-Isolation-Policy": "isolate-and-require-corp" } : { "Content-Security-Policy": "frame-ancestors 'none'" };
  const isolation = opened ? {} : ISOLATION;
  return { ...isolation, "Cross-Origin-Resource-Policy": "cross-origin", "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff", "Cache-Control": immutable ? "public, max-age=31536000, immutable" : page ? "no-store" : "no-cache", ...framing };
}

/**
 * The previews' origins (WebPod's default preview relay, https://<id>.webpodsandbox.top: deploy/README.md). (Not
 * exported: a Worker's module exports nothing but handlers and functions.)
 */
const PREVIEWS = "https://*.webpodsandbox.top";

/**
 * The Content-Security-Policy of every answer on a site's partition: frames of its own, of the sites' frames
 * (`frames`: SITE_FRAMES, the frames' site/ copies, which frame nothing else but the previews either: deploy/cdn) and
 * of the previews, no plugins; pages are not framed. Not the execution origin, whose storage there would be the
 * partitions' site's (webpodapps.top's, the partition's top-level site), one for every site's tab: the tab attaches to
 * the site's pod, it needs none. The previews are the tab's own (pod.net.expose there makes their relay in the tab): a
 * random name each, which the tab holds (WebPod's preview ids), so another site's tab has none of them. A page of another
 * origin than these in a frame there, or a navigation of one of its frames there, is blocked.
 */
export function siteCsp(frames, page) {
  return "frame-src 'self'" + (frames ? " " + frames : "") + " " + PREVIEWS + "; object-src 'none'" + (page ? "; frame-ancestors 'none'" : "");
}

/** The pages of a site's partition: the attach page, and the preview tab (a preview of the tab's, full-window). */
const PARTITION_PAGES = ["/embed/attach.html", "/preview.html"];

const notFound = () => new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION } });

export default {
  async fetch(req, env, ctx) {
    const { hostname, pathname, origin } = new URL(req.url);
    const partition = isPartition(env?.PARTITIONS, origin);
    if (!partition && partitionLike(env?.PARTITIONS, hostname)) return notFound();
    if (!partition) return answer(req, env, ctx, false);
    const response = await answer(req, env, ctx, true);
    const csp = siteCsp(env?.SITE_FRAMES, pathname.endsWith(".html") || pathname.endsWith("/"));
    // The answer itself where its headers can change: a copy would lose a precompressed file's encodeBody "manual"
    // (precompressed.js), and the runtime would compress its bytes once more.
    try {
      response.headers.set("Content-Security-Policy", csp);
      return response;
    } catch {
      const headers = new Headers(response.headers);
      headers.set("Content-Security-Policy", csp);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
  },
};

/** The answer to `req`; `partition`: on a site's partition (where the Worker answers every request: run_worker_first). */
async function answer(req, env, ctx, partition) {
  const { hostname, pathname, search } = new URL(req.url);
  // The zone's cache (caches.default): on a custom domain; on workers.dev it keeps nothing.
  const gallery = await handleGallery(req, { upstream: env.GALLERY_UPSTREAM || undefined, cache: globalThis.caches?.default, waitUntil: ctx && ((p) => ctx.waitUntil(p)) });
  if (gallery) return gallery;
  // On a site's partition, its pages: the attach page and the preview tab.
  if (partition && (pathname.endsWith(".html") || pathname.endsWith("/")) && !PARTITION_PAGES.includes(pathname)) return notFound();
  const proxy = await handleCorsProxy(req, { kinds: [gitRequests(hostsOf(env.PROXY_GIT_HOSTS)), releaseDownloads, alpinePackages], origins: listOf(env.PROXY_ORIGINS) });
  if (proxy) return proxy;
  const auth = partition ? null : await handleGitHubAuth(req, { clientId: env.GITHUB_CLIENT_ID || undefined });
  if (auth) return auth;
  const migrate = await handleMigrate(req, { app: env?.APP_ORIGIN, moved: listOf(env?.MOVED_HOSTS) });
  if (migrate) return migrate;
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD", ...ISOLATION } });
  }
  // WebCode's former host (MOVED_HOSTS: webpod.top): its page goes to WebCode's own (APP_ORIGIN), with its query (a
  // folder, a repository). The rest is still answered there: the embed page and what it loads, for the sites that
  // embed WebCode from there (an SDK that names it: its messages go to that origin).
  if (pathname === "/" && env?.APP_ORIGIN && listOf(env.MOVED_HOSTS).includes(hostname)) {
    return new Response(null, { status: 302, headers: { Location: new URL("/" + search, env.APP_ORIGIN).href, "Cache-Control": "no-store", ...ISOLATION } });
  }
  // The pages at / and /embed/: static assets serve files by their exact path (html_handling "none": no redirect of
  // callback.html and the like), so these come here; their index.html with its headers (_headers).
  if ((pathname === "/" || pathname === "/embed/") && env?.ASSETS && !partition) {
    const index = pathname + "index.html";
    const page = await env.ASSETS.fetch(new Request(new URL(index, req.url), { method: req.method, headers: req.headers }));
    const headers = new Headers(page.headers);
    for (const [k, v] of Object.entries(fileHeaders(index))) headers.set(k, v);
    return new Response(page.body, { status: page.status, headers });
  }
  // The embed page's relative URLs are the app's (<base href="../">) from its folder only.
  if (pathname === "/embed") {
    return new Response(null, { status: 308, headers: { Location: "/embed/" + search, "Cache-Control": "no-cache", ...ISOLATION } });
  }
  // The embed's files come here first (run_worker_first), and on a site's partition every file: there only its attach
  // page of /embed/ is answered (no site embeds WebCode there: web/src/embed.ts).
  if (pathname.startsWith("/embed/") && partition && pathname !== "/embed/attach.html") return notFound();
  const file = await handlePrecompressed(req, env?.ASSETS, fileHeaders(pathname));
  if (file) return file;
  if ((partition || pathname.startsWith("/embed/")) && env?.ASSETS) {
    const asset = await env.ASSETS.fetch(req);
    if (!asset.ok) return notFound();
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(fileHeaders(pathname))) headers.set(k, v);
    return new Response(asset.body, { status: asset.status, headers });
  }
  return notFound();
}
