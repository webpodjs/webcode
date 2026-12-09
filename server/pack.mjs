#!/usr/bin/env node
// Packs the VS Code server (dist/server) for WebPod's host processes: a read-only tree (host-exec's format) that host
// processes see at the prefix, with the native addons that have no wasm build replaced by JS stubs and ripgrep by its
// wasm build (docs/architecture.md, "The server").
//
//   node server/pack.mjs [--src dist/server] [--web lib/vscode-web] [--rg <rg.wasm>] [--out dist/server-pack] [--prefix /opt/webcode-server] [--chunk 4]
//
// --rg: ripgrep's WASI build (bin/rg.wasm of @webpodjs/tool-ripgrep); by default the one server/package.json installs.
//
// Writes <out>/server-tree.json ({ commit, version, prefix, size, sha256, chunks, index }) and the chunks
// (server-tree.<sha256 prefix>.gz, each whole entries, gzipped: chunks[i] = { url, size, sha256 of the file, encoding,
// offset, rawSize and rawSha256 of its bytes in the tree }): the tree is their bytes' concatenation; its index (server-tree-index.<sha256 prefix>.json:
// [path below the prefix, mode, offset of the data in the tree, size] per file); and builtin-extensions.json
// ({ commit, appRoot, extensions: [{ path, packageJSON, packageNLS? }] }).
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url)), root = dirname(here);
const { values: opt } = parseArgs({
  options: {
    src: { type: "string", default: join(root, "dist", "server") },
    rg: { type: "string", default: join(here, "node_modules", "@webpodjs", "tool-ripgrep", "bin", "rg.wasm") },
    out: { type: "string", default: join(root, "dist", "server-pack") },
    prefix: { type: "string", default: "/opt/webcode-server" },
    chunk: { type: "string", default: "4" },
    web: { type: "string" },
  },
});
for (const [what, path] of [["--src", join(opt.src, "product.json")], ["--rg", opt.rg]]) {
  if (!lstatSync(path, { throwIfNoEntry: false })) { console.error(`pack.mjs: no ${path} (${what}; ripgrep: npm install in server/)`); process.exit(2); }
}
const src = opt.src, prefix = opt.prefix.replace(/\/$/, "");

// Left out: node itself (host processes are node), the web client (the page serves its own), native addons
// without a wasm build and what only they load.
const SKIP = [
  /^node$/, /^bin\//, /^out\/vs\/code\/browser\//, /^out\/vs\/workbench\/workbench\.web\./,
  /\.node$/, /^node_modules\/node-pty\/(build|prebuilds|deps|third_party)\//, /^node_modules\/@vscode\/deviceid\/build\//,
  /\.map$/, /^node_modules\/[^/]+(\/[^/]+)?\/(test|tests|docs|\.github)\//,
  // Signing of Microsoft's own builds; the server runs without it.
  /^node_modules\/vsda\//,
  // Copilot: Microsoft's services and native programs.
  /^extensions\/copilot\//, /^node_modules\/@microsoft\/copilot-sdk-[^/]+\//, /^node_modules\/@github\/copilot[^/]*\//,
];
// Replaced files: [path in the server, contents].
const stub = (name) => readFileSync(join(here, "stubs", name));
const REPLACE = new Map([
  ["node_modules/@vscode/spdlog/index.js", stub("spdlog.js")],
  ["node_modules/@vscode/native-watchdog/index.js", stub("native-watchdog.js")],
  ["node_modules/kerberos/lib/index.js", stub("kerberos.js")],
  // The git extension's askpass and editor scripts, which git starts: node scripts, host processes (docs/git.md).
  ["extensions/git/dist/askpass.sh", stub("git-askpass.js")],
  ["extensions/git/dist/ssh-askpass.sh", stub("git-askpass.js")],
  ["extensions/git/dist/git-editor.sh", stub("git-editor.js")],
]);
// Added files: [path, contents, mode].
const ADD = [];
// ripgrep where the server looks for it (@vscode/ripgrep up to 1.11x, @vscode/ripgrep-universal after): host mode runs
// a WASI module as a wasm process.
const RG = ["node_modules/@vscode/ripgrep/bin/rg", "node_modules/@vscode/ripgrep-universal/bin/linux-x64/rg"].filter((p) => lstatSync(join(src, p), { throwIfNoEntry: false }));
if (!RG.length) throw new Error("no ripgrep in the server");
for (const p of RG) ADD.push([p, readFileSync(opt.rg), 0o100755]);
// The native addons host mode has bindings of its own for, VS Code's builds of @parcel/watcher, @vscode/sqlite3 and
// node-pty (WebPod 0.4.1 on: a terminal of the guest's, for extensions that load VS Code's node-pty): it takes their
// paths, so the files must be there, but not their native code (an empty file at each).
const PLACEHOLDERS = ["node_modules/@parcel/watcher/build/Release/watcher.node", "node_modules/@vscode/sqlite3/build/Release/vscode-sqlite3.node", "node_modules/node-pty/build/Release/pty.node"];
for (const p of PLACEHOLDERS) if (lstatSync(join(src, p), { throwIfNoEntry: false })) ADD.push([p, Buffer.alloc(0), 0o100644]);

// Built-in extensions the web workbench has too, with a browser entry, run in the web worker extension host: the
// server's copies go (--web <the web workbench build>, with its extensions/). Kept: what a Node-only one depends on
// (extensions of one host only see their dependencies there), and TypeScript's, whose Node tsserver runs plugins.
const KEEP = new Set(["typescript-language-features"]);
const dropped = new Set();
if (opt.web) {
  const pkg = (dir, name) => { try { return JSON.parse(readFileSync(join(dir, "extensions", name, "package.json"), "utf8")); } catch { return null; } };
  const server = new Map(readdirSync(join(src, "extensions")).map((n) => [n, pkg(src, n)]).filter(([, p]) => p));
  const id = (p) => (p.publisher + "." + p.name).toLowerCase();
  const byId = new Map([...server].map(([n, p]) => [id(p), n]));
  for (const [name, p] of server) if (p.browser && pkg(opt.web, name)?.browser && !KEEP.has(name)) dropped.add(name);
  const need = (name) => {
    for (const dep of server.get(name).extensionDependencies ?? []) {
      const n = byId.get(dep.toLowerCase());
      if (n && dropped.delete(n)) need(n);
    }
  };
  for (const name of server.keys()) if (!dropped.has(name)) need(name);
}

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name), rel = relative(src, abs), st = lstatSync(abs);
    if (SKIP.some((re) => re.test(rel) || re.test(rel + "/"))) continue;
    if (rel.startsWith("extensions/") && dropped.has(rel.split("/")[1])) continue;
    if (st.isDirectory()) walk(abs);
    else if (st.isSymbolicLink()) files.push([rel, Buffer.from(readlinkSync(abs)), 0o120777]);
    else if (st.isFile()) files.push([rel, REPLACE.get(rel) ?? readFileSync(abs), st.mode & 0o111 ? 0o100755 : 0o100644]);
  }
};
walk(src);
const byPath = new Map(files.map((f) => [f[0], f]));
for (const f of ADD) byPath.set(f[0], f);
for (const p of REPLACE.keys()) if (!byPath.has(p)) throw new Error(p + ": not in the server");

const product = JSON.parse(readFileSync(join(src, "product.json"), "utf8"));

// The built-in extensions the server scans (extensions/*/package.json), for the page: it lists them before the
// server is up (the read-only tree is not in pod.fs). Their package.json and package.nls.json as they are.
const satisfies = (range, version) => {
  if (range === "*") return true;
  const m = /^(\^|>=)?\s*(\d+)\.(\d+)\.(\d+)/.exec(range), v = version.split(".").map(Number);
  if (!m) return true;
  const want = [Number(m[2]), Number(m[3]), Number(m[4])];
  const cmp = v[0] - want[0] || v[1] - want[1] || v[2] - want[2];
  return m[1] === "^" ? v[0] === want[0] && cmp >= 0 : cmp >= 0;
};
const builtins = [];
for (const name of readdirSync(join(src, "extensions")).sort()) {
  const dir = "extensions/" + name, pj = byPath.get(dir + "/package.json");
  if (dropped.has(name)) continue;
  if (!pj) continue;
  const packageJSON = JSON.parse(pj[1].toString("utf8")), nls = byPath.get(dir + "/package.nls.json");
  const range = packageJSON.engines?.vscode;
  if (range && !satisfies(range, product.version)) throw new Error(dir + ": engines.vscode " + range + " does not take " + product.version);
  builtins.push({ path: dir, packageJSON, ...(nls ? { packageNLS: JSON.parse(nls[1].toString("utf8")) } : {}) });
}
// The tree's entries, and their chunks: each chunk is whole entries (a tree of its own), of chunkSize or a little more
// (an entry larger than that is one chunk), gzipped: the server's files are mostly JavaScript, and the chunks are
// served as they are (application/octet-stream, which CDNs leave uncompressed).
const chunkSize = Number(opt.chunk) * 1024 * 1024;
const raw = [[]];
let rawSize = 0;
const parts = [];
// The tree's index, for the page to read a file of it without the whole tree: [path below the prefix, mode, offset of
// its data in the tree, its size] (a link's data is its target).
const index = [];
let size = 0;
for (const [rel, data, mode] of [...byPath.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  const p = Buffer.from(prefix + "/" + rel), h = Buffer.alloc(12);
  h.writeUInt32LE(p.length, 0);
  const head = Buffer.concat([h.subarray(0, 4), p, Buffer.alloc(8)]);
  head.writeUInt32LE(mode, 4 + p.length);
  head.writeUInt32LE(data.length, 8 + p.length);
  if (rawSize >= chunkSize) { raw.push([]); rawSize = 0; }
  parts.push(head, data);
  raw.at(-1).push(head, data);
  rawSize += head.length + data.length;
  index.push([rel, mode, size + head.length, data.length]);
  size += head.length + data.length;
}
const tree = Buffer.concat(parts, size);
rmSync(opt.out, { recursive: true, force: true });
mkdirSync(opt.out, { recursive: true });
// { url, size, sha256 }: the file as served (gzipped); offset, rawSize and rawSha256: its bytes in the tree (what a
// server that sends the file with Content-Encoding hands the page).
const chunks = [];
let offset = 0;
for (const entries of raw.filter((e) => e.length)) {
  const c = Buffer.concat(entries), gz = gzipSync(c, { level: 9 }), sha256 = createHash("sha256").update(gz).digest("hex");
  const name = "server-tree." + sha256.slice(0, 16) + ".gz";
  writeFileSync(join(opt.out, name), gz);
  chunks.push({ url: name, size: gz.length, sha256, encoding: "gzip", offset, rawSize: c.length, rawSha256: createHash("sha256").update(c).digest("hex") });
  offset += c.length;
}
const indexJson = Buffer.from(JSON.stringify(index));
const indexSha = createHash("sha256").update(indexJson).digest("hex");
const indexName = "server-tree-index." + indexSha.slice(0, 16) + ".json";
writeFileSync(join(opt.out, indexName), indexJson);
const manifest = {
  commit: product.commit, version: product.version, quality: product.quality, prefix, files: byPath.size, size: tree.length,
  sha256: createHash("sha256").update(tree).digest("hex"), chunks,
  index: { url: indexName, size: indexJson.length, sha256: indexSha },
};
writeFileSync(join(opt.out, "server-tree.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(opt.out, "builtin-extensions.json"), JSON.stringify({ commit: product.commit, appRoot: prefix, extensions: builtins }) + "\n");
if (dropped.size) console.log("left to the web workbench: " + [...dropped].sort().join(", "));
const served = chunks.reduce((n, c) => n + c.size, 0);
console.log(`${builtins.length} built-in extensions, ${byPath.size} files, ${(tree.length / 1048576).toFixed(1)} MiB in ${chunks.length} chunks (${(served / 1048576).toFixed(1)} MiB gzipped): ${opt.out}/server-tree.json`);
