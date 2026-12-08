// The WebCode app origin's Worker (README.md). The workbench and the embed page are static assets, answered before
// this Worker runs with the headers of _headers; the Worker answers the rest: the Open VSX proxy under /_gallery,
// git's CORS proxy under /_git, 404 and 405 otherwise. Every response keeps the page cross-origin isolated.
import { handleGallery } from "./gallery.js";
import { handleGitProxy, hostsOf } from "./git-proxy.js";

const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default {
  async fetch(req, env) {
    const gallery = await handleGallery(req, { upstream: env.GALLERY_UPSTREAM || undefined });
    if (gallery) return gallery;
    const git = await handleGitProxy(req, { hosts: hostsOf(env.GIT_PROXY_HOSTS), origins: env.GIT_PROXY_ORIGINS ? env.GIT_PROXY_ORIGINS.split(",").map((s) => s.trim()) : undefined });
    if (git) return git;
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD", ...ISOLATION } });
    }
    return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION } });
  },
};
