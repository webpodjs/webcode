#!/usr/bin/env node
// Scans Open VSX extensions for where they can run in WebCode, as a starting point for compat/extensions.json.
// For each extension: its manifest (main/browser entry points, extensionKind, ESM, declared dependencies), the
// target platforms it is published for, and with --deep the files in its universal (or alpine-x64) package
// (native modules, executables, wasm). It only suggests; entries of compat/extensions.json are checked by hand.
// Usage: node scripts/compat-scan.mjs [--top N] [--ids a.b,c.d] [--deep] [--json out.json] [--upstream URL]
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const parse = () => parseArgs({
  options: {
    top: { type: "string", default: "100" },
    ids: { type: "string" },
    deep: { type: "boolean", default: false },
    json: { type: "string" },
    upstream: { type: "string", default: "https://open-vsx.org" },
  },
}).values;
let args = { upstream: "https://open-vsx.org" };
let API = "https://open-vsx.org/api";

async function json(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

async function topIds(n) {
  const ids = [];
  for (let offset = 0; ids.length < n; offset += 100) {
    const page = await json(`${API}/-/search?sortBy=downloadCount&sortOrder=desc&size=100&offset=${offset}`);
    if (!page.extensions.length) break;
    for (const e of page.extensions) ids.push(`${e.namespace}.${e.name}`);
  }
  return ids.slice(0, n);
}

/** Names of the files in a zip, from its central directory. */
export function zipNames(buf) {
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip");
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count && b.readUInt32LE(p) === 0x02014b50; i++) {
    const nameLen = b.readUInt16LE(p + 28), extraLen = b.readUInt16LE(p + 30), commentLen = b.readUInt16LE(p + 32);
    names.push({ name: b.toString("utf8", p + 46, p + 46 + nameLen), method: b.readUInt16LE(p + 10), size: b.readUInt32LE(p + 24), offset: b.readUInt32LE(p + 42), csize: b.readUInt32LE(p + 20) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { b, names };
}

/** The first bytes of a zip entry (to tell executables by their magic number). */
function head(b, e, n = 4) {
  const lh = e.offset;
  const start = lh + 30 + b.readUInt16LE(lh + 26) + b.readUInt16LE(lh + 28);
  const raw = b.subarray(start, start + e.csize);
  try {
    const data = e.method === 8 ? inflateRawSync(raw, { finishFlush: 2 /* Z_SYNC_FLUSH: a prefix is enough */ }) : raw;
    return data.subarray(0, n);
  } catch {
    return Buffer.alloc(0);
  }
}

const MAGIC = [
  [[0x7f, 0x45, 0x4c, 0x46], "elf"],
  [[0xcf, 0xfa, 0xed, 0xfe], "mach-o"],
  [[0xca, 0xfe, 0xba, 0xbe], "mach-o"],
  [[0x4d, 0x5a], "pe"],
  [[0x00, 0x61, 0x73, 0x6d], "wasm"],
];
const kindOf = (h) => MAGIC.find(([m]) => m.every((x, i) => h[i] === x))?.[1];

async function files(meta) {
  const url = meta.files?.download;
  if (!url) return null;
  const r = await fetch(url);
  if (!r.ok) return null;
  const { b, names } = zipNames(await r.arrayBuffer());
  const found = { native: [], executables: [], wasm: [] };
  for (const e of names) {
    if (!e.name.startsWith("extension/") || e.name.endsWith("/")) continue;
    const n = e.name.slice("extension/".length);
    if (/\.node$/.test(n)) { found.native.push(n); continue; }
    if (/\.wasm$/.test(n)) { found.wasm.push(n); continue; }
    if (/\.(?:js|cjs|mjs|json|md|txt|map|ts|css|html|png|svg|jpg|gif|woff2?|ttf|tmLanguage|yml|yaml|lock)$/i.test(n)) continue;
    const k = kindOf(head(b, e));
    if (k === "wasm") found.wasm.push(n);
    else if (k) found.executables.push(`${n} (${k})`);
  }
  return found;
}

/** Files built for other platforms than the pod's (linux x64, musl): they never load there. */
const OTHER_PLATFORM = /(?:^|[/._-])(?:win32|windows|win|darwin|mac|macos|osx|arm64|aarch64|armhf|ia32|x86(?!_64))(?:[/._-]|$)/i;

/** The native modules and executables that a pod would load: Linux x64 ones (ELF). */
export function relevant(f) {
  if (!f) return null;
  return {
    native: f.native.filter((n) => !OTHER_PLATFORM.test(n)),
    executables: f.executables.filter((n) => n.endsWith(" (elf)") && !OTHER_PLATFORM.test(n)),
    wasm: f.wasm,
  };
}

/** Whether the Node entry point is an ES module. */
export const isEsm = (m) => !!m.main && (/\.mjs$/.test(m.main) || (m.type === "module" && !/\.cjs$/.test(m.main)));

/**
 * How it runs in Restricted Mode (an untrusted folder): its manifest's capabilities.untrustedWorkspaces, else VS Code's
 * default, supported for an extension without code and not otherwise.
 */
export function restrictedMode(m) {
  const u = m.capabilities?.untrustedWorkspaces;
  const supported = u?.supported ?? (!m.main && !m.browser);
  return { restrictedMode: supported === "limited" ? "limited" : supported ? "supported" : "unsupported", ...(u?.description ? { restrictedModeNote: u.description } : {}) };
}

export function suggest(m, files, platforms) {
  const flags = [];
  const f = relevant(files);
  const esm = isEsm(m);
  if (esm) flags.push("esm");
  if (f?.native.length) flags.push("native-module");
  if (f?.executables.length) flags.push("executable");
  if (platforms.some((p) => p !== "universal" && p !== "web")) flags.push("platform-specific");
  if (m.contributes?.debuggers) flags.push("debugger");
  let location;
  if (m.browser) location = "web";
  else if (!m.main) location = "web"; // declarative (themes, grammars, snippets, packs)
  else if (esm) location = "unsupported";
  else location = "host";
  return { location, flags, ...restrictedMode(m) };
}

async function main() {
args = parse();
API = args.upstream.replace(/\/+$/, "") + "/api";
const ids = args.ids ? args.ids.split(",") : await topIds(Number(args.top));
const out = [];
for (const id of ids) {
  const [ns, name] = id.split(".");
  try {
    const meta = await json(`${API}/${ns}/${name}`);
    const platforms = Object.keys(meta.downloads || { [meta.targetPlatform || "universal"]: 1 });
    const base = `${API}/${ns}/${name}/${platforms.includes("universal") ? "" : "alpine-x64/"}${meta.version}/file/`;
    const manifest = await json(base + "package.json").catch(() => json(meta.files.manifest));
    // A localized description (%key%): its English text.
    const u = manifest.capabilities?.untrustedWorkspaces;
    const key = /^%(.+)%$/.exec(u?.description ?? "")?.[1];
    if (key) u.description = (await json(`${args.upstream.replace(/\/+$/, "")}/vscode/unpkg/${ns}/${name}/${meta.version}/extension/package.nls.json`).catch(() => ({})))[key] ?? u.description;
    const f = args.deep ? await files(platforms.includes("alpine-x64") ? await json(`${API}/${ns}/${name}/alpine-x64/${meta.version}`) : meta) : null;
    const s = suggest(manifest, f, platforms);
    out.push({
      id, version: meta.version, downloads: meta.downloadCount, main: manifest.main ?? null, browser: manifest.browser ?? null,
      extensionKind: manifest.extensionKind ?? null, platforms, ...s, ...(f ? { files: f } : {}),
    });
    process.stderr.write(`${id}: ${s.location} ${s.flags.join(",")}\n`);
  } catch (e) {
    out.push({ id, error: String(e.message || e) });
    process.stderr.write(`${id}: error ${e.message || e}\n`);
  }
}
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + "\n");
const rows = out.filter((e) => !e.error).map((e) => `| ${e.id} | ${e.location} | ${e.browser ? "browser" : ""}${e.browser && e.main ? " + " : ""}${e.main ? "main" : ""} | ${e.restrictedMode} | ${e.flags.join(", ")} |`);
process.stdout.write(["| Extension | Suggested | Entry points | Restricted Mode | Flags |", "|---|---|---|---|---|", ...rows].join("\n") + "\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
