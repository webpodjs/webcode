#!/usr/bin/env node
// Builds WebCode: the web workbench (vscode-web) and the server (vscode-reh) from one checkout and
// one commit, then the embedder page.
//
//   node scripts/build.mjs [steps...] [--no-apply] [--no-min] [--no-precompress]
//
// Steps, in order (default: all):
//   prepare  apply the patches and the overlay (scripts/vscode.mjs apply), stamp product.json
//   install  pnpm install in lib/vscode (skipped while its lockfile is unchanged)
//   web      gulp vscode-web-min    -> lib/vscode-web
//   server   gulp vscode-reh-<target>-min -> lib/vscode-reh-<target>
//   dist     dist/server (the server without its node binary) and dist/manifest.json (WebCode's version, VS Code's,
//            the commit)
//   server-pack  server/pack.mjs     -> dist/server-pack, the server for WebPod's host processes
//   embedder vite build of web/   -> dist/web, with lib/vscode-web under dist/web/vscode/<commit> and
//            dist/server-pack under dist/web/webcode-server; then .br and .gz copies (scripts/precompress.mjs)
//
// Environment: WEBCODE_SERVER_TARGET (default linux-x64), BUILD_SOURCEVERSION (default: this
// repository's HEAD; the workbench and the server must be built with the same one).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LIB = join(ROOT, "lib");
const VSCODE = join(LIB, "vscode");
const DIST = join(ROOT, "dist");
const STEPS = ["prepare", "install", "web", "server", "dist", "server-pack", "embedder"];

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const steps = argv.filter((a) => !a.startsWith("--"));
for (const s of steps) if (!STEPS.includes(s)) throw new Error("unknown step " + s + " (" + STEPS.join(", ") + ")");
const run = (s) => steps.length === 0 || steps.includes(s);
const min = flags.has("--no-min") ? "" : "-min";
const serverTarget = process.env.WEBCODE_SERVER_TARGET || "linux-x64";

function sh(cmd, args, opts = {}) {
  console.error("> " + cmd + " " + args.join(" ") + (opts.cwd ? "   (in " + opts.cwd + ")" : ""));
  execFileSync(cmd, args, { stdio: "inherit", ...opts, env: { ...process.env, ...opts.env } });
}

function commit() {
  if (process.env.BUILD_SOURCEVERSION) return process.env.BUILD_SOURCEVERSION;
  return execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Objects merge key by key; arrays and other values replace; null deletes the key.
function merge(base, overlay) {
  const out = { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    if (v === null) delete out[k];
    else if (isObject(v) && isObject(out[k])) out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

function prepare() {
  if (!flags.has("--no-apply")) sh("node", [join(ROOT, "scripts", "vscode.mjs"), "apply"]);
  // product.json: upstream's with product/product.json on top (uncommitted in lib/vscode, so
  // that apply and export leave it alone).
  const upstream = JSON.parse(execFileSync("git", ["-C", VSCODE, "show", "HEAD:product.json"], { encoding: "utf8" }));
  const overlay = JSON.parse(readFileSync(join(ROOT, "product", "product.json"), "utf8"));
  writeFileSync(join(VSCODE, "product.json"), JSON.stringify(merge(upstream, overlay), null, "\t") + "\n");
  // Product resources (icons, web manifest) replace upstream's.
  cpSync(join(ROOT, "product", "resources"), join(VSCODE, "resources"), { recursive: true });
}

/** npm ci in dir, again whenever its package-lock.json (or Node's version) changed since the last one. */
function npmCi(dir) {
  const hash = createHash("sha256").update(readFileSync(join(dir, "package-lock.json"))).update(process.version).digest("hex");
  const stamp = join(dir, "node_modules", ".webcode-install");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === hash) return;
  sh("npm", ["ci"], { cwd: dir });
  writeFileSync(stamp, hash);
}

function install() {
  const lock = readFileSync(join(VSCODE, "pnpm-lock.yaml"));
  const hash = createHash("sha256").update(lock).update(process.version).digest("hex");
  const stamp = join(VSCODE, "node_modules", ".webcode-install");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === hash) {
    console.error("install: up to date");
    return;
  }
  sh("pnpm", ["install", "--frozen-lockfile"], { cwd: VSCODE });
  writeFileSync(stamp, hash);
}

const gulp = (task) => sh("pnpm", ["run", "gulp", task], { cwd: VSCODE, env: { BUILD_SOURCEVERSION: commit(), VSCODE_QUALITY: "stable" } });

function builtCommit() {
  const manifest = join(DIST, "manifest.json");
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).commit : commit();
}

function embedder() {
  const web = join(ROOT, "web");
  npmCi(web);
  rmSync(join(DIST, "web"), { recursive: true, force: true });
  rmSync(join(DIST, "exec"), { recursive: true, force: true });
  sh("npm", ["run", "build", "--", "--outDir", join(DIST, "web"), "--emptyOutDir"], {
    cwd: web,
    // The workbench's path has the commit it was built with (dist/manifest.json's, the server's: the same build).
    env: { WEBCODE_VSCODE_WEB: join(LIB, "vscode-web"), WEBCODE_EXEC_OUT_DIR: join(DIST, "exec"), WEBCODE_COMMIT: builtCommit() },
  });
  if (!flags.has("--no-precompress")) sh("node", [join(ROOT, "scripts", "precompress.mjs"), join(DIST, "web")]);
}

function serverPack() {
  const server = join(ROOT, "server");
  npmCi(server);
  // The web workbench's built-in extensions with a browser entry run there: the server's copies stay out.
  sh("node", [join(server, "pack.mjs"), "--src", join(DIST, "server"), "--web", join(LIB, "vscode-web"), "--out", join(DIST, "server-pack")]);
}

function dist() {
  const server = join(LIB, "vscode-reh-" + serverTarget);
  const product = JSON.parse(readFileSync(join(server, "product.json"), "utf8"));
  rmSync(join(DIST, "server"), { recursive: true, force: true });
  // The server runs on WebPod's node: its own node binary stays out.
  cpSync(server, join(DIST, "server"), { recursive: true, filter: (src) => src !== join(server, "node") });
  const upstream = JSON.parse(readFileSync(join(ROOT, "upstream.json"), "utf8"));
  // version: WebCode's (product/product.json's webcodeVersion, its releases' tags); vscodeVersion: the workbench's.
  const manifest = { version: product.webcodeVersion, vscodeVersion: product.version, commit: product.commit, quality: product.quality, upstream, serverTarget };
  writeFileSync(join(DIST, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.error("dist: " + JSON.stringify(manifest));
}

mkdirSync(DIST, { recursive: true });
if (run("prepare")) prepare();
if (run("install")) install();
if (run("web")) gulp("vscode-web" + min);
if (run("server")) gulp("vscode-reh-" + serverTarget + min);
if (run("dist")) dist();
if (run("server-pack")) serverPack();
if (run("embedder")) embedder();
