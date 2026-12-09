#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A large repository in WebCode (Chromium): clones it into a pod (?repo=), then times the Explorer of its folder on
// a load, Quick Open (a first query, another in the same session, a new session), text searches, git status (the
// pod's git, and the git extension's refresh), the page under a flood of file changes, and the page's memory.
// Serves dist/web with vite preview (serve.mjs) unless --no-serve.
//
//   node test/e2e/bigrepo.mjs [--repo github.com/microsoft/TypeScript] [--pod <id>] [--no-serve --url <page>]
//     [--executable <chromium>] [--ca <pem>...] [--out bigrepo-results.json] [--flood 20000 | --install <command>]
//     [--queries <file names>] [--text <words>] [--profile <dir>]
//
// --profile: the browser's profile (kept): the pod, its clone among its files, lasts to the next run.
//
// --ca: a CA certificate (PEM) Chromium trusts by its public key, as the smoke test's: behind a TLS intercepting
// proxy, so that the browser caches what it downloads (ignoring certificate errors would not).
import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { trustFolder } from "./trust.mjs";
import { servePreview } from "./serve.mjs";

const { values: opt } = parseArgs({
  options: {
    repo: { type: "string", default: "github.com/microsoft/TypeScript" },
    pod: { type: "string" },
    serve: { type: "boolean", default: true },
    url: { type: "string" },
    executable: { type: "string" },
    ca: { type: "string", multiple: true, default: [] },
    out: { type: "string", default: "bigrepo-results.json" },
    flood: { type: "string", default: "20000" },
    // Files of the repository: TypeScript's compiler, in Go.
    queries: { type: "string", default: "checker.go,parser.go,emitter.go" },
    text: { type: "string", default: "createTypeChecker,function" },
    profile: { type: "string" },
    install: { type: "string" },
  },
  allowNegative: true,
});
const name = opt.repo.split("/").pop();
const folder = "/workspace/" + name;
const podId = opt.pod ?? "big-" + name.toLowerCase();
const result = { repo: opt.repo, folder, pod: podId, steps: {} };
const log = (step, value) => {
  result.steps[step] = value;
  console.log(step.padEnd(28) + " " + JSON.stringify(value));
};

const server = opt.serve ? await servePreview(8140) : undefined;
const base = server ? server.url : opt.url ?? "http://127.0.0.1:8080/";
const pageUrl = (params) => {
  const u = new URL(base);
  u.searchParams.set("pod", podId);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set("e2e", "");
  return u.href;
};

const spki = opt.ca.flatMap((file) => (readFileSync(file, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [])
  .map((pem) => createHash("sha256").update(new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" })).digest("base64")));
// A profile on disk, as a user's: the HTTP cache and the pod's storage last from one load to the next.
const profile = opt.profile ?? mkdtempSync(join(tmpdir(), "webcode-bigrepo-"));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: opt.executable,
  viewport: { width: 1400, height: 900 },
  args: spki.length ? ["--ignore-certificate-errors-spki-list=" + spki.join(",")] : [],
});
const page = context.pages()[0] ?? (await context.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message.slice(0, 300)));

/** In the page: polls cond() every 10 ms; resolves to performance.now() when it holds, or -1 after ms. */
const until = (fn, arg, ms = 600000) => page.evaluate(async ({ fn, arg, ms }) => {
  const cond = new Function("arg", "return (" + fn + ")(arg)");
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (await cond(arg)) return performance.now();
    await new Promise((r) => setTimeout(r, 10));
  }
  return -1;
}, { fn: fn.toString(), arg, ms });

/** The page's memory: the JS heap (CDP) and, cross-origin isolated, the user agent's measure of the page. */
async function memory(step) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable").catch(() => {});
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics").catch(() => ({ metrics: [] }))).metrics.map((m) => [m.name, m.value]));
  await cdp.detach().catch(() => {});
  const ua = await page.evaluate(async () => {
    if (!crossOriginIsolated || !performance.measureUserAgentSpecificMemory) return undefined;
    const m = await Promise.race([performance.measureUserAgentSpecificMemory(), new Promise((r) => setTimeout(() => r(undefined), 30000))]);
    return m?.bytes;
  }).catch(() => undefined);
  let rss;
  try {
    // The browser's processes: those of this profile.
    const ps = execFileSync("ps", ["-eo", "rss=,args="], { encoding: "utf8" });
    rss = ps.split("\n").filter((l) => l.includes(profile) || l.includes("--type=")).reduce((n, l) => n + (parseInt(l, 10) || 0), 0) * 1024;
  } catch { /* no ps */ }
  log("memory: " + step, { jsHeapMB: Math.round((metrics.JSHeapUsedSize ?? 0) / 2 ** 20), pageMB: ua && Math.round(ua / 2 ** 20), browserRssMB: rss && Math.round(rss / 2 ** 20), nodes: metrics.Nodes });
}

try {
  // The clone (or the pod's clone of an earlier run).
  let t = Date.now();
  await page.goto(pageUrl({ repo: opt.repo }), { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 180000 });
  const cloned = await until(async (folder) => {
    const pod = await globalThis.webcodePod;
    return pod.fs.stat(folder + "/.git/index").then(() => true, () => false);
  }, folder, 30 * 60000);
  const files = await page.evaluate(async (folder) => {
    const pod = await globalThis.webcodePod;
    const p = pod.spawn("node", ["/root/.webpod/bin/git", "ls-files"], { cwd: folder, outputBuffer: Infinity });
    const out = await new Response(p.stdout).text();
    await p.exit;
    return out.split("\n").filter(Boolean).length;
  }, folder);
  log("clone", { ms: cloned < 0 ? -1 : Date.now() - t, files });
  await memory("after clone");

  // The folder on a load: the workbench, then the Explorer's rows of the folder. It opens in Restricted Mode: trusted
  // after the first load (the git extension does not run in Restricted Mode).
  for (const load of ["load 1", "load 2"]) {
    await page.goto(pageUrl({ folder }), { waitUntil: "domcontentloaded" });
    const workbench = await until(() => !!document.querySelector(".monaco-workbench"));
    const explorer = await until(() => document.querySelectorAll(".explorer-folders-view .monaco-list-row").length > 5);
    log("explorer: " + load, { workbenchMs: Math.round(workbench), explorerMs: Math.round(explorer) });
    if (load === "load 1") await trustFolder(page);
  }
  await memory("folder open");

  // Quick Open: a query in a new session lists the folder's files (rg --files); another in the same session uses
  // that list; a new session lists them again.
  const queries = opt.queries.split(",");
  const rowFor = (query) => [...document.querySelectorAll(".quick-input-widget .monaco-list-row")].some((r) => (r.getAttribute("aria-label") ?? r.textContent).includes(query));
  const closeQuickOpen = async () => {
    await page.keyboard.press("Escape");
    await until(() => getComputedStyle(document.querySelector(".quick-input-widget")).display === "none", undefined, 10000);
  };
  const quickOpen = async (query, session) => {
    const t0 = Date.now();
    if (session !== "same") {
      await page.evaluate((query) => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.quickOpen", query); }, query);
    } else {
      await page.locator(".quick-input-widget .quick-input-box input").fill(query);
    }
    const ok = await until(rowFor, query, 300000);
    log("quick open: " + query + " (" + session + " session)", { ms: ok < 0 ? -1 : Date.now() - t0 });
  };
  await quickOpen(queries[0], "new");
  await quickOpen(queries[1], "same");
  await closeQuickOpen();
  await quickOpen(queries[2], "new");
  await closeQuickOpen();
  // As a user would: the first query of a load some time after it (the file list is made once the window is idle).
  await page.goto(pageUrl({ folder }), { waitUntil: "domcontentloaded" });
  await until(() => document.querySelectorAll(".explorer-folders-view .monaco-list-row").length > 5);
  await page.waitForTimeout(15000);
  await quickOpen(queries[0], "first, 15 s after a load");
  await closeQuickOpen();

  // Text search, in the Search view: until its message has the counts and the search is over.
  for (const query of opt.text.split(",")) {
    await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("search.action.clearSearchResults")).catch(() => {});
    await until(() => !/results? in/.test(document.querySelector(".search-view .messages")?.textContent ?? ""), undefined, 10000);
    const res = await page.evaluate(async (query) => {
      const t0 = performance.now();
      void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.findInFiles", { query, triggerSearch: true, isRegex: false, isCaseSensitive: true, filesToInclude: "", filesToExclude: "" });
      let message = "";
      // Searching: the view's title has Cancel Search (its stop icon) instead of Refresh.
      const searching = () => !!document.querySelector(".codicon-search-stop");
      while (!searching() && performance.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 5));
      while (performance.now() - t0 < 600000) {
        message = document.querySelector(".search-view .messages")?.textContent ?? "";
        if (!searching() && /results? in \d|No results/.test(message)) return { ms: performance.now() - t0, message };
        await new Promise((r) => setTimeout(r, 10));
      }
      return { ms: -1, message };
    }, query);
    log("search: " + query, { ms: Math.round(res.ms), message: res.message.replace(/ - Open in editor.*/, "").trim() });
  }
  await memory("after searches");

  // git status: the pod's git (WebPod's tool package, run by host node as the workbench runs it), twice; the git
  // extension's refresh.
  for (const run of ["1", "2"]) {
    const res = await page.evaluate(async (folder) => {
      const pod = await globalThis.webcodePod;
      const t0 = performance.now();
      const p = pod.spawn("node", ["/root/.webpod/bin/git", "status", "--porcelain=v1", "-uall"], { cwd: folder, outputBuffer: Infinity });
      const out = await new Response(p.stdout).text();
      const status = await p.exit;
      return { ms: performance.now() - t0, code: status.code, lines: out.split("\n").filter(Boolean).length };
    }, folder);
    log("git status " + run, { ms: Math.round(res.ms), code: res.code, changes: res.lines });
  }
  const refresh = await page.evaluate(async () => {
    const t0 = performance.now();
    try {
      await globalThis.webcodeWorkbench.commands.executeCommand("git.refresh");
      return { ms: performance.now() - t0 };
    } catch (e) {
      return { ms: -1, error: String(e) };
    }
  });
  log("git extension: refresh", { ms: Math.round(refresh.ms), error: refresh.error });

  // A flood of file changes: an install (--install, a shell command in the folder), else files written by a host
  // process in node_modules (the watcher's excludes) and in a source folder. Meanwhile: the page's timers and long
  // tasks, and the file events the pod sends the page (a watcher of the folder of its own).
  const flood = Number(opt.flood);
  const floodScript = "const fs = require('fs'), path = require('path'); const [root, n] = [process.argv[1], +process.argv[2]];" +
    "for (let i = 0; i < n; i++) { const d = path.join(root, i % 5 ? 'node_modules/flood/p' + (i % 400) : 'flood-src/d' + (i % 80)); if (i < 480) fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f' + i + '.js'), 'module.exports = ' + i + ';\\n'); }";
  const [cmd, args, label] = opt.install ? ["sh", ["-c", opt.install], "install: " + opt.install] : ["node", ["-e", floodScript, folder, String(flood)], "flood: write " + flood + " files"];
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("workbench.view.explorer"));
  const res = await page.evaluate(async ({ folder, cmd, args }) => {
    const pod = await globalThis.webcodePod;
    const lags = [];
    let longTasks = 0, longTaskMs = 0, events = 0, batches = 0;
    const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) { longTasks++; longTaskMs += e.duration; } });
    observer.observe({ entryTypes: ["longtask"] });
    const watcher = await pod.fs.watch(folder, (ev) => { batches++; events += ev.length; }, { recursive: true });
    let last = performance.now();
    const timer = setInterval(() => { const now = performance.now(); lags.push(now - last - 50); last = now; }, 50);
    const t0 = performance.now();
    const p = pod.spawn(cmd, args, { cwd: folder, outputBuffer: Infinity });
    const [out, err, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exit]);
    const runMs = performance.now() - t0;
    // Settled: the page's timers on time again for a second.
    let settled = performance.now();
    while (performance.now() - settled < 1000 && performance.now() - t0 < 600000) {
      await new Promise((r) => setTimeout(r, 100));
      if (lags.length && lags[lags.length - 1] > 100) settled = performance.now();
    }
    const settleMs = performance.now() - t0;
    clearInterval(timer);
    observer.disconnect();
    await watcher.close();
    lags.sort((a, b) => a - b);
    return { code: status.code, out: out.slice(-300), err: err.slice(-300), runMs, settleMs, maxLag: lags[lags.length - 1], p95Lag: lags[Math.floor(lags.length * 0.95)], longTasks, longTaskMs, events, batches };
  }, { folder, cmd, args });
  log(label, { runMs: Math.round(res.runMs), settledMs: Math.round(res.settleMs), maxLagMs: Math.round(res.maxLag), p95LagMs: Math.round(res.p95Lag), longTasks: res.longTasks, longTaskMs: Math.round(res.longTaskMs), events: res.events, batches: res.batches, code: res.code, err: res.code ? res.err : undefined });
  const count = await page.evaluate(async (folder) => {
    const pod = await globalThis.webcodePod;
    const p = pod.spawn("node", ["-e", "let n=0;const w=d=>{for(const e of require('fs').readdirSync(d,{withFileTypes:true})){if(e.isDirectory())w(d+'/'+e.name);else n++}};try{w('node_modules')}catch{};console.log(n)"], { cwd: folder });
    const out = await new Response(p.stdout).text();
    await p.exit;
    return Number(out.trim());
  }, folder);
  log("node_modules files", { count });
  if (!opt.install) {
    const shown = await until(() => [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].some((r) => r.textContent.includes("flood-src")), undefined, 60000);
    log("flood: Explorer shows it", { ok: shown >= 0 });
  }
  await memory("after flood");
  // Quick Open and a search again, the files of node_modules there (search.exclude leaves them out).
  await quickOpen(queries[0], "new");
  await closeQuickOpen();
  if (!opt.install) {
    await page.evaluate(async (folder) => {
      const pod = await globalThis.webcodePod;
      await pod.fs.rm(folder + "/node_modules/flood", { recursive: true, force: true });
      await pod.fs.rm(folder + "/flood-src", { recursive: true, force: true });
    }, folder);
  }
} finally {
  result.errors = errors.slice(0, 20);
  writeFileSync(opt.out, JSON.stringify(result, null, 2) + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = Object.entries(result.steps).map(([step, value]) => "| " + step + " | " + Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => k + ": " + (typeof v === "string" ? v.replace(/[|\n]/g, " ") : v)).join(", ") + " |");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### Large repository: " + opt.repo + "\n\n| Step | |\n|---|---|\n" + rows.join("\n") + "\n\n");
  }
  await page.screenshot({ path: "bigrepo-final.png" }).catch(() => {});
  await context.close();
  if (!opt.profile) rmSync(profile, { recursive: true, force: true });
  await server?.stop();
}
// A step that did not come to its end (-1) or did not see what it waited for fails the check.
const failed = Object.entries(result.steps).filter(([, v]) => v.ms === -1 || v.ok === false || (v.code !== undefined && v.code !== 0 && !opt.install)).map(([k]) => k);
if (failed.length) {
  console.error(failed.length + " failed: " + failed.join(", "));
  process.exitCode = 1;
}
