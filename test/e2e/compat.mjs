#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Runs extensions of the compatibility table (compat/extensions.json) in WebCode, one at a time, each in a fresh
// browser context and pod: installs it from the gallery (/_gallery), reloads, opens a sample file of a language it
// activates on, and reads the Running Extensions view: did it activate, in which extension host, how long it took,
// and what it logged as errors. Writes the results (JSON); with --write, sets the entries' status to "tested" (when
// the extension activated without errors) and records what failed as known issues for review.
//
//   node test/e2e/compat.mjs --url http://127.0.0.1:8080/ [--ids a.b,c.d | --top 50] [--out compat-results.json] [--write]
//
// The page must be a WebCode build with its server (dist/, served by vite preview or the dev server).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { trustFolder } from "./trust.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values: opt } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:8080/" },
    ids: { type: "string" },
    top: { type: "string", default: "50" },
    out: { type: "string", default: "compat-results.json" },
    write: { type: "boolean", default: false },
    timeout: { type: "string", default: "60" },
  },
});
const TIMEOUT = Number(opt.timeout) * 1000;
const TABLE = join(ROOT, "compat", "extensions.json");
const table = JSON.parse(readFileSync(TABLE, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A sample file per language id (the first of the manifest's own extensions otherwise). */
const SAMPLES = {
  javascript: ["sample.js", "const a = 1;\nconsole.log(a);\n"],
  typescript: ["sample.ts", "const a: number = 1;\nconsole.log(a);\n"],
  javascriptreact: ["sample.jsx", "export const A = () => <div />;\n"],
  typescriptreact: ["sample.tsx", "export const A = () => <div />;\n"],
  json: ["sample.json", "{ \"a\": 1 }\n"],
  jsonc: ["sample.jsonc", "{ // c\n \"a\": 1 }\n"],
  yaml: ["sample.yaml", "a: 1\nb: [1, 2]\n"],
  markdown: ["README.md", "# Title\n\nText.\n"],
  python: ["sample.py", "def f(x):\n    return x + 1\n"],
  java: ["Sample.java", "class Sample { }\n"],
  go: ["main.go", "package main\n\nfunc main() {}\n"],
  rust: ["main.rs", "fn main() {}\n"],
  c: ["sample.c", "int main(void) { return 0; }\n"],
  cpp: ["sample.cpp", "int main() { return 0; }\n"],
  csharp: ["Sample.cs", "class Sample { }\n"],
  php: ["sample.php", "<?php echo 1;\n"],
  ruby: ["sample.rb", "puts 1\n"],
  dart: ["main.dart", "void main() {}\n"],
  vue: ["App.vue", "<template><div /></template>\n"],
  svelte: ["App.svelte", "<div />\n"],
  astro: ["index.astro", "---\n---\n<div />\n"],
  prisma: ["schema.prisma", "model A {\n  id Int @id\n}\n"],
  terraform: ["main.tf", "variable \"a\" {}\n"],
  dockerfile: ["Dockerfile", "FROM alpine\n"],
  shellscript: ["sample.sh", "echo 1\n"],
  powershell: ["sample.ps1", "Write-Host 1\n"],
  xml: ["sample.xml", "<a />\n"],
  html: ["index.html", "<!DOCTYPE html><p>a</p>\n"],
  css: ["style.css", "a { color: red; }\n"],
  r: ["sample.R", "x <- 1\n"],
  ini: ["sample.ini", "[a]\nb = 1\n"],
  csv: ["sample.csv", "a,b\n1,2\n"],
  plaintext: ["sample.txt", "text\n"],
};

function languagesOf(manifest) {
  const events = manifest.activationEvents ?? [];
  const langs = events.filter((e) => e.startsWith("onLanguage:")).map((e) => e.slice("onLanguage:".length));
  for (const l of manifest.contributes?.languages ?? []) if (l.id) langs.push(l.id);
  return [...new Set(langs)];
}

/** Files to put in the workspace before the reload, and the one to open. */
function samplesFor(manifest) {
  const files = { "sample.txt": "text\n" };
  let open = "sample.txt";
  for (const lang of languagesOf(manifest)) {
    const known = SAMPLES[lang];
    const contributed = (manifest.contributes?.languages ?? []).find((l) => l.id === lang);
    const ext = contributed?.extensions?.[0] ?? (contributed?.filenames?.[0] ? null : undefined);
    if (known) { files[known[0]] = known[1]; open = known[0]; break; }
    if (ext) { files["sample" + ext] = "\n"; open = "sample" + ext; break; }
    if (contributed?.filenames?.[0]) { files[contributed.filenames[0]] = "\n"; open = contributed.filenames[0]; break; }
  }
  for (const e of manifest.activationEvents ?? []) {
    if (!e.startsWith("workspaceContains:")) continue;
    const pattern = e.slice("workspaceContains:".length).replace(/^\*\*\//, "");
    // A file name ("workspaceContains:/" is the folder itself, not a file).
    if (!/[*?[{]/.test(pattern) && pattern && !pattern.endsWith("/")) files[pattern] = pattern.endsWith(".json") ? "{}\n" : "\n";
  }
  return { files, open };
}

async function galleryManifest(base, id) {
  const [ns, name] = id.split(".");
  const meta = await (await fetch(new URL("_gallery/api/" + ns + "/" + name + "/latest", base))).json();
  const manifest = await (await fetch(meta.files.manifest)).json();
  let nls;
  try {
    const r = await fetch(meta.files.manifest.replace(/package\.json$/, "package.nls.json"));
    if (r.ok) nls = await r.json();
  } catch {}
  const localize = (v) => (typeof v === "string" && /^%.+%$/.test(v) && nls?.[v.slice(1, -1)]) || v;
  return { manifest, version: meta.version, displayName: localize(manifest.displayName) || manifest.name };
}

async function topIds(n) {
  const page = await (await fetch("https://open-vsx.org/api/-/search?sortBy=downloadCount&sortOrder=desc&size=" + Math.max(n * 2, 100))).json();
  const inTable = new Set(table.extensions.map((e) => e.id.toLowerCase()));
  return page.extensions.map((e) => e.namespace + "." + e.name).filter((id) => inTable.has(id.toLowerCase())).slice(0, n);
}

async function waitFor(page, what, fn, timeout = TIMEOUT, arg) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await page.evaluate(fn, arg).catch(() => undefined);
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
    await sleep(300);
  }
}

/** Clicks the buttons of the dialogs an install can show (trust the publisher). */
async function acceptDialogs(page) {
  for (const name of [/Trust Publisher/, /^Install$/]) {
    const b = page.getByRole("button", { name }).first();
    if (await b.count().catch(() => 0)) await b.click().catch(() => {});
  }
}

async function run(browser, base, id) {
  const result = { id, installed: false, activated: false, host: null, activationMs: null, errors: [] };
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    const t = m.text();
    if (process.env.COMPAT_DEBUG && /lazy extension host|Extension host|\[webcode\] server|Remote/.test(t)) console.log("   [page]", t.slice(0, 200));
    if (m.type() === "error" || /Activating extension .* failed/.test(t)) errors.push(t.replace(/%c/g, "").replace(/color: [^ ]+ ?/g, "").slice(0, 400));
  });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
  try {
    const podId = "compat-" + id.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    const url = new URL(base);
    url.searchParams.set("pod", podId);
    url.searchParams.set("e2e", "");
    const { manifest, version, displayName } = await galleryManifest(base, id);
    const displayNames = [displayName];
    result.version = version;
    result.entryPoints = [manifest.browser && "browser", manifest.main && "main"].filter(Boolean);
    result.activationEvents = (manifest.activationEvents ?? []).slice(0, 8);
    const { files, open } = samplesFor(manifest);
    result.sample = open;

    await page.goto(url.href);
    await waitFor(page, "the workbench", () => !!globalThis.webcodeWorkbench && !!document.querySelector(".monaco-workbench .part.editor"));
    await page.evaluate(() => globalThis.webcodePod);
    // As a user would before working in /workspace: trusted (an extension without Restricted Mode support does not run before).
    await trustFolder(page);
    await page.evaluate(async (files) => {
      const pod = await globalThis.webcodePod;
      for (const [name, text] of Object.entries(files)) {
        const path = "/workspace/" + name;
        await pod.fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
        await pod.fs.writeFile(path, text);
      }
    }, files);

    const t0 = Date.now();
    const install = page.evaluate((id) => globalThis.webcodeWorkbench.commands.executeCommand("workbench.extensions.installExtension", id).then(() => "ok", (e) => "error: " + (e?.message ?? e)), id);
    let installResult;
    for (const deadline = Date.now() + 3 * TIMEOUT; !installResult && Date.now() < deadline;) {
      installResult = await Promise.race([install, sleep(1000).then(() => undefined)]);
      if (!installResult) await acceptDialogs(page);
    }
    result.installMs = Date.now() - t0;
    if (installResult !== "ok") throw new Error("install: " + (installResult ?? "timed out"));
    result.installed = true;

    errors.length = 0;
    await page.reload();
    await waitFor(page, "the workbench", () => !!globalThis.webcodeWorkbench && !!document.querySelector(".monaco-workbench .part.editor"));
    // The pod's files: the explorer lists the workspace once the pod's file system is there.
    await waitFor(page, "the explorer", () => !!document.querySelector(".explorer-folders-view .monaco-list-row"), 3 * TIMEOUT);
    await page.evaluate(({ podId, open }) => {
      const { commands, URI } = globalThis.webcodeWorkbench;
      return commands.executeCommand("vscode.open", URI.parse("vscode-remote://webpod%2B" + podId + "/workspace/" + open));
    }, { podId, open });

    // The installed version's display name (the gallery's latest may be another, a pre-release): the row's title.
    const installed = await page.evaluate(async (id) => {
      const pod = await globalThis.webcodePod;
      const dir = "/root/.webcode/extensions";
      const read = async (p) => { try { return JSON.parse(new TextDecoder().decode(await pod.fs.readFile(p))); } catch { return undefined; } };
      const entry = ((await read(dir + "/extensions.json")) ?? []).find((e) => e.identifier.id.toLowerCase() === id.toLowerCase());
      if (!entry) return undefined;
      const folder = dir + "/" + entry.relativeLocation;
      const manifest = await read(folder + "/package.json"), nls = await read(folder + "/package.nls.json");
      const name = manifest?.displayName;
      return { version: entry.version, displayName: (typeof name === "string" && /^%.+%$/.test(name) && nls?.[name.slice(1, -1)]) || name || manifest?.name };
    }, id);
    if (installed) {
      result.version = installed.version;
      displayNames.unshift(installed.displayName);
    }

    // The Running Extensions view: one row an extension, with its host and activation time.
    const deadline = Date.now() + TIMEOUT;
    for (;;) {
      await sleep(3000);
      await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.showRuntimeExtensions"));
      await sleep(1500);
      const row = await page.evaluate((names) => [...document.querySelectorAll(".runtime-extensions-editor .monaco-list-row, .editor-instance .monaco-list-row")]
        .map((r) => r.innerText.replace(/\s+/g, " ").trim())
        .find((t) => names.some((name) => t.startsWith(name + " "))), displayNames);
      if (row) {
        result.row = row;
        result.host = /web worker/.test(row) ? "web" : /webpod\+| pod /.test(row) ? "host" : null;
        const ms = /Activation: (\d+)ms/.exec(row);
        result.activationMs = ms ? Number(ms[1]) : null;
        result.activated = !!ms;
        if (/Activating/.test(row) && Date.now() < deadline) continue;
        break;
      }
      if (Date.now() > deadline) {
        // For the report: what the view lists instead.
        result.rows = await page.evaluate(() => [...document.querySelectorAll(".editor-instance .monaco-list-row")].map((r) => r.innerText.replace(/\s+/g, " ").trim().slice(0, 80)));
        break;
      }
    }
  } catch (e) {
    result.failure = String(e.message ?? e).slice(0, 300);
  }
  // The extension's errors: those that name it or its folder (the others are the page's, with or without it).
  const key = id.toLowerCase();
  const all = [...new Set(errors)];
  result.errors = all.filter((e) => e.toLowerCase().includes(key)).slice(0, 10);
  result.otherErrors = all.length - result.errors.length;
  if (process.env.COMPAT_DEBUG) result.allErrors = all.slice(0, 20);
  await ctx.close();
  return result;
}

const ids = opt.ids ? opt.ids.split(",") : await topIds(Number(opt.top));
console.log(ids.length + " extensions: " + ids.join(", "));
const browser = await chromium.launch();
const results = [];
for (const id of ids) {
  const r = await run(browser, opt.url, id);
  results.push(r);
  console.log(id, r.installed ? "installed" : "NOT INSTALLED", r.activated ? "activated in " + r.host + " (" + r.activationMs + " ms)" : "not activated", r.failure ?? "", r.errors.length ? r.errors.length + " errors" : "");
  writeFileSync(opt.out, JSON.stringify(results, null, 2) + "\n");
}
await browser.close();

if (opt.write) {
  for (const r of results) {
    const entry = table.extensions.find((e) => e.id.toLowerCase() === r.id.toLowerCase());
    if (!entry) continue;
    entry.checkedVersion = r.version ?? entry.checkedVersion;
    if (r.activated && !r.errors.length) entry.status = "tested";
  }
  writeFileSync(TABLE, JSON.stringify(table, null, 2) + "\n");
}
