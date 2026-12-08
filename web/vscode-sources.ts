// Source mode (WEBCODE_SOURCES=1 vite, "npm run dev:sources"): the page runs the workbench from
// lib/vscode/out, VS Code's transpiled sources, instead of the bundle in lib/vscode-web. The dev
// server keeps out/ up to date (VS Code's transpiler in watch mode) and copies the overlay (src/)
// into lib/vscode/src as it changes, so a reload shows a change in a few seconds.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Connect, HtmlTagDescriptor, Plugin } from "vite";

export interface SourcesOptions {
  /** The repository root (upstream checkout in lib/vscode, overlay in src/). */
  root: string;
  /** The web workbench build, for its web extensions and resources. */
  vscodeWeb: string;
  serveDir(prefix: string, dir: string): Connect.NextHandleFunction;
}

function listCss(dir: string, base = dir, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) listCss(p, base, out);
    else if (entry.endsWith(".css")) out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
}

/** The web extensions of the build, as the workbench's builtin extension scanner reads them in source mode. */
function builtinExtensions(extensionsDir: string): unknown[] {
  if (!existsSync(extensionsDir)) return [];
  const result = [];
  for (const name of readdirSync(extensionsDir)) {
    const dir = join(extensionsDir, name);
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const nls = join(dir, "package.nls.json");
    const readme = readdirSync(dir).find((f) => /^readme(\.md)?$/i.test(f));
    const changelog = readdirSync(dir).find((f) => /^changelog(\.md)?$/i.test(f));
    result.push({
      extensionPath: name,
      packageJSON: JSON.parse(readFileSync(manifest, "utf8")),
      packageNLS: existsSync(nls) ? JSON.parse(readFileSync(nls, "utf8")) : undefined,
      readmePath: readme ? name + "/" + readme : undefined,
      changelogPath: changelog ? name + "/" + changelog : undefined,
    });
  }
  return result;
}

function watchOverlay(overlay: string, target: string, log: (msg: string) => void): () => void {
  const watcher = watch(overlay, { recursive: true }, (_event, file) => {
    if (!file) return;
    const from = join(overlay, file.toString());
    if (!existsSync(from) || statSync(from).isDirectory()) return;
    const to = join(target, file.toString());
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    log("src/" + file + " copied");
  });
  return () => watcher.close();
}

export function vscodeSources(options: SourcesOptions): Plugin {
  const vscode = join(options.root, "lib", "vscode");
  const out = join(vscode, "out");
  const children: ChildProcess[] = [];
  const closers: (() => void)[] = [];
  return {
    name: "webcode:vscode-sources",
    apply: "serve",
    configureServer(server) {
      const log = (msg: string) => server.config.logger.info("webcode: " + msg, { timestamp: true });
      // The overlay first, then the transpiler (it transpiles the overlay's files too).
      cpSync(join(options.root, "src"), join(vscode, "src"), { recursive: true });
      closers.push(watchOverlay(join(options.root, "src"), join(vscode, "src"), log));
      const transpiler = spawn(process.execPath, ["build/next/index.ts", "transpile", "--watch"], { cwd: vscode, stdio: "inherit" });
      children.push(transpiler);
      server.httpServer?.on("close", () => {
        for (const c of children) c.kill();
        for (const close of closers) close();
      });
      // The workbench's files: out/ and node_modules/ of the checkout, the rest (web extensions,
      // icons) from the web build.
      server.middlewares.use(options.serveDir("/vscode/out/", out));
      server.middlewares.use(options.serveDir("/vscode/node_modules/", join(vscode, "node_modules")));
      server.middlewares.use(options.serveDir("/vscode/", options.vscodeWeb));
    },
    transformIndexHtml() {
      // Out of sources, a module imports its CSS: the import map points each CSS file at a
      // module that adds it to the page (as VS Code's workbench-dev.html does).
      const css = existsSync(out) ? listCss(out) : [];
      const imports: Record<string, string> = {};
      for (const file of css) {
        const url = "/vscode/out/" + file;
        imports[url] = "data:text/javascript," + encodeURIComponent("globalThis._VSCODE_CSS_LOAD(" + JSON.stringify(url) + ");");
      }
      const product = JSON.parse(readFileSync(join(vscode, "product.json"), "utf8"));
      const pkg = JSON.parse(readFileSync(join(vscode, "package.json"), "utf8"));
      const extensions = builtinExtensions(join(options.vscodeWeb, "extensions"));
      const tags: HtmlTagDescriptor[] = [
        { tag: "meta", attrs: { id: "vscode-workbench-builtin-extensions", "data-settings": JSON.stringify(extensions) }, injectTo: "head-prepend" },
        { tag: "style", attrs: { id: "vscode-css-modules", type: "text/css", media: "screen" }, injectTo: "head-prepend" },
        {
          tag: "script",
          children:
            "globalThis._VSCODE_CSS_LOAD = (url) => document.getElementById('vscode-css-modules').sheet.insertRule('@import url(' + url + ');');\n" +
            "globalThis.__WEBCODE_SOURCES__ = " + JSON.stringify({ product: { ...product, version: pkg.version } }) + ";",
          injectTo: "head-prepend",
        },
        { tag: "script", attrs: { type: "importmap" }, children: JSON.stringify({ imports }), injectTo: "head-prepend" },
      ];
      return tags;
    },
  };
}
