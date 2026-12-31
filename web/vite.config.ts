import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { Connect, Plugin } from "vite";
import { defineConfig, transformWithOxc } from "vite";
import webpod from "@webpodjs/vite-plugin";
import { vscodeSources } from "./vscode-sources.ts";
import { displayLanguages, languages } from "./languages.ts";
import { WEBCODE_GITHUB_CLIENT_ID, handleGitHubAuth } from "../deploy/app/src/auth.js";
import { handleGallery, memoryCache } from "../deploy/app/src/gallery.js";
import { handleCorsProxy, listOf } from "../deploy/app/src/proxy/cors-proxy.js";
import { gitRequests, hostsOf } from "../deploy/app/src/proxy/git.js";
import { releaseDownloads } from "../deploy/app/src/proxy/github-releases.js";
import { alpinePackages } from "../deploy/app/src/proxy/alpine.js";
import { handleImage } from "../deploy/cdn/src/image.js";
import { frameParent } from "../deploy/cdn/src/worker.js";
import { siteCsp } from "../deploy/app/src/worker.js";

const WEBPOD = resolve(import.meta.dirname, ".webpod");
const ROOT = resolve(import.meta.dirname, "..");
// The web workbench build (lib/vscode-web), served and shipped under /vscode/.
const VSCODE_WEB = resolve(process.env.WEBCODE_VSCODE_WEB ?? join(ROOT, "lib", "vscode-web"));
// A build's workbench goes under vscode/<commit>/ (WEBCODE_COMMIT, from scripts/build.mjs), so that its files can be
// cached for good (deploy/app/_headers); without it, and under the dev server, under vscode/.
const VSCODE_PATH = process.env.WEBCODE_COMMIT ? "vscode/" + process.env.WEBCODE_COMMIT + "/" : "vscode/";
/** The web workbench's commit and (VS Code's) version: the build's (dist/manifest.json, scripts/build.mjs; WEBCODE_COMMIT). */
function workbenchBuild(): { commit?: string; version?: string } {
  const file = join(ROOT, "dist", "manifest.json");
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return { commit: process.env.WEBCODE_COMMIT ?? manifest.commit, version: manifest.vscodeVersion };
}
// The packed server (server/pack.mjs), served and shipped under /webcode-server/ with npm's tree.
const SERVER_PACK = resolve(process.env.WEBCODE_SERVER_PACK ?? join(ROOT, "dist", "server-pack"));

const MIME: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".txt": "text/plain",
};

/**
 * Cache-Control of a build's files, as deployed (deploy/app/_headers): what a path names never changes when the path
 * has a commit or a content hash in it; the rest is revalidated.
 */
export function cacheControl(path: string): string {
  if (/^\/vscode\/[0-9a-f]{40}\/|^\/assets\/|^\/webcode-server\/server-tree\.[0-9a-f]+\.gz$/.test(path)) return "public, max-age=31536000, immutable";
  // The pages are not stored (no back-forward cache in WebKit, which would keep a page frozen with its pod open).
  return path.endsWith("/") || path.endsWith(".html") ? "no-store" : "no-cache";
}

function serveDir(prefix: string, dir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = (req.url ?? "").split("?")[0];
    if (!url.startsWith(prefix)) return next();
    const file = join(dir, decodeURIComponent(url.slice(prefix.length)));
    if (!(file + sep).startsWith(dir + sep) && file !== dir) return next();
    if (!existsSync(file) || !statSync(file).isFile()) return next();
    // A validator, as static hosts send (Cloudflare's ETag): a revalidated file that did not change is a 304, not
    // its bytes again (the page's indexes and npm's tree are revalidated on every load).
    const st = statSync(file);
    const etag = '"' + st.size.toString(36) + "-" + Math.floor(st.mtimeMs).toString(36) + '"';
    res.setHeader("ETag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
    // As deployed (deploy/app/_headers): the webview and extension host frames, on other origins, embed these files
    // and import the extension host's worker scripts (CORS requests).
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    // A build's precompressed copy (scripts/precompress.mjs) when the request takes its encoding.
    res.setHeader("Vary", "Accept-Encoding");
    const accepted = String(req.headers["accept-encoding"] ?? "").split(",").map((e) => e.trim().split(";")[0]);
    for (const [encoding, suffix] of [["br", ".br"], ["gzip", ".gz"]]) {
      if (accepted.includes(encoding) && existsSync(file + suffix)) {
        res.setHeader("Content-Encoding", encoding);
        res.end(readFileSync(file + suffix));
        return;
      }
    }
    res.end(readFileSync(file));
  };
}

/** lib/vscode-web under /vscode/: served by vite dev and vite preview, copied into the build (under VSCODE_PATH). */
function vscodeWeb(): Plugin {
  let outDir = "dist";
  return {
    name: "webcode:vscode-web",
    transformIndexHtml: {
      order: "pre",
      handler: (html, ctx) => (ctx.server ? html : html.replaceAll('"/vscode/', '"/' + VSCODE_PATH)),
    },
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      if (!existsSync(join(VSCODE_WEB, "out"))) {
        config.logger.warn("webcode: no web workbench in " + VSCODE_WEB + ": run node scripts/build.mjs prepare install web");
      }
    },
    configureServer(server) {
      server.middlewares.use(serveDir("/vscode/", VSCODE_WEB));
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveDir("/vscode/", join(outDir, "vscode")));
    },
    closeBundle() {
      // Not the bundle of upstream's sessions (agents) window, which WebCode does not open: 25 MB, near the 25 MiB
      // a file can have on Cloudflare's static assets.
      const unused = /[\\/]vs[\\/]sessions[\\/]sessions\.web\.main\.internal\.(?:js|css)$/;
      cpSync(VSCODE_WEB, join(outDir, VSCODE_PATH), { recursive: true, filter: (src) => !unused.test(src) });
    },
  };
}

/**
 * The app's icons under /icons/ (the web manifest's, public/manifest.webmanifest), from product/resources: at the
 * app's root, not under the workbench's versioned path, so that an installed app keeps its icon across builds.
 */
function webcodeIcons(): Plugin {
  const ICONS = join(ROOT, "product", "resources", "server");
  const FILES = ["code-192.png", "code-512.png"];
  let outDir = "dist";
  return {
    name: "webcode:icons",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(serveDir("/icons/", ICONS));
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveDir("/icons/", join(outDir, "icons")));
    },
    closeBundle() {
      mkdirSync(join(outDir, "icons"), { recursive: true });
      for (const f of FILES) cpSync(join(ICONS, f), join(outDir, "icons", f));
    },
  };
}

/** The packed server under /webcode-server/ (web/src/server.ts): served by vite dev and vite preview, copied into the build. */
function webcodeServer(): Plugin {
  let outDir = "dist";
  return {
    name: "webcode:server",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      if (!existsSync(join(SERVER_PACK, "server-tree.json"))) {
        config.logger.warn("webcode: no packed server in " + SERVER_PACK + ": run node scripts/build.mjs server dist, then node server/pack.mjs (docs/development.md)");
      }
    },
    configureServer(server) {
      server.middlewares.use(serveDir("/webcode-server/", SERVER_PACK));
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveDir("/webcode-server/", join(outDir, "webcode-server")));
    },
    closeBundle() {
      if (!existsSync(join(SERVER_PACK, "server-tree.json"))) return;
      cpSync(SERVER_PACK, join(outDir, "webcode-server"), { recursive: true });
    },
  };
}

/**
 * The Open VSX proxy under /_gallery and the pods' CORS proxy under /_proxy (git's smart HTTP, GitHub release
 * downloads, Alpine's packages), as the app origin's Worker serves them (deploy/app/src/gallery.js, proxy/;
 * WEBCODE_PROXY_GIT_HOSTS and WEBCODE_PROXY_ORIGINS: the Worker's PROXY_GIT_HOSTS and PROXY_ORIGINS, by default the
 * dev execution origin: the port two above the server's, on either loopback name), and the image proxy under /_img,
 * as the frames' origin serves it (deploy/cdn/src/image.js): under the dev server the frames are on names under
 * localhost of the same server; GitHub's device code flow under /_auth/github (deploy/app/src/auth.js), with
 * WebCode's OAuth app (WEBCODE_GITHUB_CLIENT_ID overrides its client id).
 */
function proxies(): Plugin {
  // The gallery's answers, as the Worker keeps them in its cache (WEBCODE_GALLERY_CACHE=off: none).
  const galleryCache = process.env.WEBCODE_GALLERY_CACHE === "off" ? undefined : memoryCache();
  let proxyOrigins: string[] = [];
  const origins = (port: number | undefined) => listOf(process.env.WEBCODE_PROXY_ORIGINS).length ? listOf(process.env.WEBCODE_PROXY_ORIGINS) : ["localhost", "127.0.0.1"].map((h) => "http://" + h + ":" + ((port ?? 8080) + 2));
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url ?? "";
    const isGallery = url.startsWith("/_gallery/"), isProxy = url.startsWith("/_proxy/"), isAuth = url.startsWith("/_auth/");
    if (!isGallery && !isProxy && !isAuth && !url.startsWith("/_img?")) return next();
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      try {
        const headers = new Headers();
        // Over HTTP/2 (an https dev server), Node lists the pseudo-headers too, and the host is :authority.
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !k.startsWith(":")) headers.set(k, v);
        const method = req.method ?? "GET";
        const host = req.headers.host ?? req.headers[":authority"] ?? "localhost";
        const scheme = (req.socket as { encrypted?: boolean }).encrypted ? "https://" : "http://";
        const request = new Request(scheme + host + req.url, {
          method,
          headers,
          body: method === "POST" ? Buffer.concat(chunks) : undefined,
        });
        const response = (isGallery
          ? await handleGallery(request, { upstream: process.env.WEBCODE_GALLERY_UPSTREAM, cache: galleryCache })
          : isProxy
            ? await handleCorsProxy(request, { kinds: [gitRequests(hostsOf(process.env.WEBCODE_PROXY_GIT_HOSTS)), releaseDownloads, alpinePackages], origins: proxyOrigins })
            : isAuth
              ? await handleGitHubAuth(request, { clientId: process.env.WEBCODE_GITHUB_CLIENT_ID ?? WEBCODE_GITHUB_CLIENT_ID })
              : await handleImage(request)) ?? new Response("not found\n", { status: 404 });
        // Read whole before the status goes out: an upstream that drops the connection midway is a 502.
        let data: Buffer;
        try {
          data = Buffer.from(await response.arrayBuffer());
        } catch {
          res.statusCode = 502;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          return res.end("upstream failed\n");
        }
        res.statusCode = response.status;
        response.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(data);
      } catch (e) {
        next(e);
      }
    });
  };
  return {
    name: "webcode:proxies",
    configureServer: (server) => {
      proxyOrigins = origins(server.config.server.port);
      server.middlewares.use(middleware);
    },
    configurePreviewServer: (server) => {
      proxyOrigins = origins(server.config.preview.port);
      server.middlewares.use(middleware);
    },
  };
}

/**
 * Framing, as deployed (deploy/app/_headers, worker.js): the embed page (/embed/) is the one page of the app that other
 * sites may frame (their isolated pages: Cross-Origin-Resource-Policy), and other sites import the SDK from there; the
 * app's other pages refuse it. Their HTML only: under the dev server and vite preview the workbench's frames are served
 * from this server too, on names under localhost. The handoff page and the attach page are not isolated: their opener,
 * another site's page, must reach them (handoff.ts, attach.ts).
 *
 * The sites' partitions (`http://<key>.localhost:<port>`, partition.ts) as deployed (deploy/app/src/worker.js,
 * `siteCsp`; deploy/cdn/src/worker.js, `siteDocument`): their pages frame the workbench's frames (here, names under
 * localhost) and the previews, not the execution origin (the other loopback name); a workbench's frame of a partition
 * is framed by that partition alone, once its name is checked, else 404.
 */
function framing(): Plugin {
  const ISOLATION = /^cross-origin-(opener|embedder)-policy$/i;
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? "/").split("?")[0];
    const host = req.headers.host ?? "localhost";
    const port = /:(\d+)$/.exec(host)?.[1] ?? "";
    const frames = "http://*.localhost" + (port ? ":" + port : "");
    const partitions = "http://{key}.localhost" + (port ? ":" + port : "");
    const parent = new URL(req.url ?? "/", "http://" + host).searchParams.get("parentOrigin");
    if (parent && /^http:\/\/[0-9a-f]{16}\.localhost(:\d+)?$/.test(parent) && host.endsWith(".localhost" + (port ? ":" + port : ""))) {
      void frameParent("http://" + host + req.url, partitions).then((ancestor) => {
        if (ancestor === null) return void res.writeHead(404, { "Content-Type": "text/plain" }).end("not found\n");
        if (ancestor) res.setHeader("Content-Security-Policy", siteCsp(frames, false) + "; frame-ancestors " + ancestor);
        next();
      }, next);
      return;
    }
    const partition = /^[0-9a-f]{16}\.localhost(:\d+)?$/.test(host);
    if (path === "/embed/handoff.html" || path === "/embed/attach.html") {
      const setHeader = res.setHeader.bind(res);
      res.setHeader = (name, value) => (ISOLATION.test(name) ? res : setHeader(name, value));
      res.setHeader("Content-Security-Policy", partition ? siteCsp(frames, true) : "frame-ancestors 'none'");
    } else if (partition && (path === "/" || path.endsWith(".html"))) {
      res.setHeader("Content-Security-Policy", siteCsp(frames, true));
    } else if (path.startsWith("/embed/")) {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Access-Control-Allow-Origin", "*");
      // Chromium isolates the embed in any page with it, as the local execution origin's frame isolates itself.
      res.setHeader("Document-Isolation-Policy", "isolate-and-require-corp");
    } else if (path === "/" || /^\/[^/]+\.html$/.test(path)) {
      res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    }
    next();
  };
  return {
    name: "webcode:framing",
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  };
}

/**
 * The SDK (sdk/src/index.ts, one module without imports) at /embed/sdk.js, for sites that import it from WebCode: as
 * JavaScript, served by vite dev and vite preview, written into the build.
 */
function sdk(): Plugin {
  const SOURCE = join(ROOT, "sdk", "src", "index.ts");
  const javascript = async () => (await transformWithOxc(readFileSync(SOURCE, "utf8"), SOURCE, { lang: "ts" })).code;
  let outDir = "dist";
  const send = (res: import("node:http").ServerResponse, code: string) => {
    res.setHeader("Content-Type", "text/javascript");
    res.end(code);
  };
  return {
    name: "webcode:sdk",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => ((req.url ?? "").split("?")[0] === "/embed/sdk.js" ? void javascript().then((code) => send(res, code), next) : next()));
    },
    async closeBundle() {
      mkdirSync(join(outDir, "embed"), { recursive: true });
      writeFileSync(join(outDir, "embed", "sdk.js"), await javascript());
    },
  };
}

/** vite preview sends a build's files with the Cache-Control they have when deployed. */
function cacheHeaders(): Plugin {
  return {
    name: "webcode:cache-headers",
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader("Cache-Control", cacheControl((req.url ?? "/").split("?")[0]));
        next();
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  server: { port: 8080 },
  preview: { port: 8080 },
  build: {
    target: "es2022",
    // The app's page, the embed page, the handoff page and the attach page (embed/, docs/embedding.md).
    rolldownOptions: { input: { main: resolve(import.meta.dirname, "index.html"), embed: resolve(import.meta.dirname, "embed", "index.html"), handoff: resolve(import.meta.dirname, "embed", "handoff.html"), attach: resolve(import.meta.dirname, "embed", "attach.html") } },
  },
  define: {
    __WEBCODE_VSCODE_PATH__: JSON.stringify(command === "build" ? VSCODE_PATH : "vscode/"),
    // A deployment's execution origin on WebCode's own site (deploy/README.md, src/execOrigin.ts; set by deploy.sh):
    // WEBCODE_EXEC_SAME_SITE_URL, and where it is used, WEBCODE_EXEC_SAME_SITE (webkit, the default; ios; all; none).
    __WEBCODE_EXEC_SAME_SITE__: JSON.stringify({ url: process.env.WEBCODE_EXEC_SAME_SITE_URL ?? "", where: process.env.WEBCODE_EXEC_SAME_SITE ?? "webkit" }),
    // The display languages of this build (languages.ts); none with the workbench from sources, which has no bundle.
    __WEBCODE_LANGUAGES__: JSON.stringify(process.env.WEBCODE_SOURCES ? [] : displayLanguages(ROOT, VSCODE_WEB)),
  },
  plugins: [
    cacheHeaders(),
    framing(),
    // First: its middleware sends the isolation headers, for vscodeWeb's files too.
    webpod({
      engine: join(WEBPOD, "engine"),
      images: { "node-fast": join(WEBPOD, "images", "node-fast") },
      hostExec: { dir: join(WEBPOD, "host-exec"), tree: join(WEBPOD, "npm-tree.bin") },
      // Its build: the files of the execution origin, a site of its own when deployed. WEBCODE_EXEC_URL: the deployed
      // execution origin a build boots its pods in, where its files are (deploy/README.md: https://webpodexec.top/, which
      // has this WebPod version's under webpod/v<version>/, as the build's dist/exec); unset, the one vite preview serves.
      executionOrigin: { outDir: process.env.WEBCODE_EXEC_OUT_DIR ?? "dist-exec", ...(process.env.WEBCODE_EXEC_URL ? { url: process.env.WEBCODE_EXEC_URL } : {}) },
    }),
    process.env.WEBCODE_SOURCES ? vscodeSources({ root: ROOT, vscodeWeb: VSCODE_WEB, serveDir }) : vscodeWeb(),
    languages({ root: ROOT, web: VSCODE_WEB, path: VSCODE_PATH, build: workbenchBuild }),
    webcodeServer(),
    webcodeIcons(),
    sdk(),
    proxies(),
  ],
}));
