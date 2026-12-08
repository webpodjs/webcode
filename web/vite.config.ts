import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { Connect, Plugin } from "vite";
import { defineConfig } from "vite";
import webpod from "@webpodjs/vite-plugin";
import { vscodeSources } from "./vscode-sources.ts";

const WEBPOD = resolve(import.meta.dirname, ".webpod");
const ROOT = resolve(import.meta.dirname, "..");
// The web workbench build (lib/vscode-web), served and shipped under /vscode/.
const VSCODE_WEB = resolve(process.env.WEBCODE_VSCODE_WEB ?? join(ROOT, "lib", "vscode-web"));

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

function serveDir(prefix: string, dir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = (req.url ?? "").split("?")[0];
    if (!url.startsWith(prefix)) return next();
    const file = join(dir, decodeURIComponent(url.slice(prefix.length)));
    if (!(file + sep).startsWith(dir + sep) && file !== dir) return next();
    if (!existsSync(file) || !statSync(file).isFile()) return next();
    res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.end(readFileSync(file));
  };
}

/** lib/vscode-web under /vscode/: served by vite dev and vite preview, copied into the build. */
function vscodeWeb(): Plugin {
  let outDir = "dist";
  return {
    name: "webcode:vscode-web",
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
      cpSync(VSCODE_WEB, join(outDir, "vscode"), { recursive: true });
    },
  };
}

export default defineConfig({
  server: { port: 8080 },
  preview: { port: 8080 },
  build: { target: "es2022" },
  plugins: [
    // First: its middleware sends the isolation headers, for vscodeWeb's files too.
    webpod({
      engine: join(WEBPOD, "engine"),
      images: { "node-fast": join(WEBPOD, "images", "node-fast") },
      hostExec: { dir: join(WEBPOD, "host-exec"), tree: join(WEBPOD, "npm-tree.bin") },
      // Its build: the files of the execution origin, a site of its own when deployed.
      executionOrigin: { outDir: process.env.WEBCODE_EXEC_OUT_DIR ?? "dist-exec" },
    }),
    process.env.WEBCODE_SOURCES ? vscodeSources({ root: ROOT, vscodeWeb: VSCODE_WEB, serveDir }) : vscodeWeb(),
  ],
});
