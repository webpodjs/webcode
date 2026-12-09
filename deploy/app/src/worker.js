// The WebCode app origin's Worker (README.md). The workbench and the embed page are static assets, answered before
// this Worker runs with the headers of _headers; the Worker answers the rest: the Open VSX proxy under /_gallery,
// the pods' CORS proxy under /_proxy (git's smart HTTP, GitHub release downloads, Alpine's packages), GitHub's device
// code flow under /_auth/github, 404 and 405 otherwise. Every response keeps the page cross-origin isolated.
import { handleGitHubAuth } from "./auth.js";
import { handleGallery } from "./gallery.js";
import { handleCorsProxy, listOf } from "./proxy/cors-proxy.js";
import { gitRequests, hostsOf } from "./proxy/git.js";
import { releaseDownloads } from "./proxy/github-releases.js";
import { alpinePackages } from "./proxy/alpine.js";

const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default {
  async fetch(req, env, ctx) {
    // The zone's cache (caches.default): on a custom domain; on workers.dev it keeps nothing.
    const gallery = await handleGallery(req, { upstream: env.GALLERY_UPSTREAM || undefined, cache: globalThis.caches?.default, waitUntil: ctx && ((p) => ctx.waitUntil(p)) });
    if (gallery) return gallery;
    const proxy = await handleCorsProxy(req, { kinds: [gitRequests(hostsOf(env.PROXY_GIT_HOSTS)), releaseDownloads, alpinePackages], origins: listOf(env.PROXY_ORIGINS) });
    if (proxy) return proxy;
    const auth = await handleGitHubAuth(req, { clientId: env.GITHUB_CLIENT_ID || undefined });
    if (auth) return auth;
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD", ...ISOLATION } });
    }
    return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION } });
  },
};
