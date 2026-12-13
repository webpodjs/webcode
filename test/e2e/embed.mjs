#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embed page (/embed/, docs/embedding.md) in another origin's page: in a page that is not cross-origin isolated, or
// that does not let the frame be, the embed isolated by Document-Isolation-Policy in Chromium (its pod runs host
// processes there), a placeholder with Open in WebCode in WebKit; in one that is and does, click to start, then the
// workbench with what the URL asks (files, side bar, theme, panel, a command in a terminal once trusted) in the pod of
// the embed's project, the same from load to load, without sign-in; the app's own page refuses to be framed.
// The embedding page is http://localhost:<port> (the other loopback name than the app's): vite preview's execution
// origin lets the app's origins frame it, on either name. An isolated one is a file the test puts into dist/web for the
// time it runs (WebKit gives a page made by the test itself no SharedArrayBuffer), one that is not comes from the test.
// Serves dist/web with vite preview (serve.mjs).
//
//   node test/e2e/embed.mjs [--browser chromium|webkit] [--executable <browser>]
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
import { servePreview } from "./serve.mjs";

const { values: opt } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, executable: { type: "string" } } });

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};
// WebKit keeps nothing of a frame of another site from one load to the next (its pod's files neither): the checks of
// a later load that read the files of an earlier one only warn there.
const later = opt.browser === "webkit" ? (name, ok, detail = "") => console.log((ok ? "ok   " : "WARN ") + name + (detail ? ": " + detail : "")) : check;

const PORT = 8130;
const server = await servePreview(PORT);
const APP = "http://127.0.0.1:" + PORT;
const HOST = "http://localhost:" + PORT + "/__embed-host";
const HOST_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web", "__embed-host.html");

// The embedding page comes from the test (route.fulfill), from no address: Chromium takes it for a public one, and would
// not let it frame the loopback one of the app (Local Network Access).
const browser = opt.browser === "webkit"
  ? await webkit.launch({ executablePath: opt.executable })
  : await chromium.launch({ executablePath: opt.executable, args: ["--disable-features=LocalNetworkAccessChecks"] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  // The embedding page: an iframe of the embed with the query given, in a page that is isolated or not.
  let host = { isolated: true, allow: true, src: "" };
  const html = () => '<!doctype html><title>host</title><body style="margin:0"><iframe id="embed" src="' + host.src + '"' + (host.allow ? ' allow="cross-origin-isolated"' : "") + ' style="width:1200px;height:800px;border:0"></iframe>';
  await context.route(HOST + "?*", (route) => route.fulfill({ status: 200, headers: { "Content-Type": "text/html" }, body: html() }));
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("[host] " + e.message));
  const open = async (h) => {
    host = { isolated: true, allow: true, ...h };
    if (host.isolated) writeFileSync(HOST_FILE, html());
    await page.goto((host.isolated ? HOST + ".html" : HOST) + "?" + Math.random().toString(36).slice(2), { waitUntil: "domcontentloaded" });
    const handle = await page.waitForSelector("#embed");
    const frame = await handle.contentFrame();
    await frame.waitForLoadState("domcontentloaded");
    return frame;
  };
  const embed = (query) => APP + "/embed/?" + query;
  // The pod of the workbench in the frame: its remote indicator's (pod <id>).
  const podOf = async (frame) => {
    const item = frame.locator(".statusbar-item", { hasText: /^\s*pod / }).first();
    await item.waitFor({ timeout: 60000 }).catch(() => {});
    return ((await item.textContent().catch(() => "")) ?? "").trim().replace(/^pod /, "");
  };

  // Not isolated: in Chromium the embed isolates itself (Document-Isolation-Policy, as deployed), and so does the
  // execution origin's frame: click to start, then the pod with host processes. Elsewhere the placeholder, and Open in
  // WebCode with the project.
  for (const [name, h] of [["a page that is not isolated", { isolated: false }], ["an isolated page that does not let the frame be", { allow: false }]]) {
    const frame = await open({ ...h, src: embed("repo=github.com/octocat/Hello-World&ref=master&theme=light") });
    if (opt.browser !== "webkit") {
      const start = frame.locator(".webcode-embed button");
      await start.waitFor({ timeout: 30000 });
      check("in " + name + ": isolated by Document-Isolation-Policy, click to start", await frame.evaluate(() => crossOriginIsolated));
      continue;
    }
    const link = frame.locator(".webcode-embed a.primary");
    await link.waitFor({ timeout: 30000 });
    const state = await frame.evaluate(() => ({ isolated: crossOriginIsolated, start: !!document.querySelector(".webcode-embed button"), title: document.querySelector(".webcode-embed h1")?.textContent }));
    const href = await link.getAttribute("href");
    check("in " + name + ": a placeholder with Open in WebCode", !state.isolated && !state.start && href === APP + "/?repo=github.com%2Foctocat%2FHello-World&ref=master" && state.title === "octocat/Hello-World", JSON.stringify({ ...state, href }));
  }

  // Chromium, a page that is not isolated: the pod runs host processes there.
  if (opt.browser !== "webkit") {
    const frame = await open({ isolated: false, src: embed("folder=/workspace/dip&e2e&autostart=1") });
    await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
    const r = await frame.evaluate(async () => {
      const pod = await globalThis.webcodePod;
      const p = pod.spawn("node", ["-e", "console.log(process.version)"], { cwd: "/workspace" });
      const [out, exit] = await Promise.all([new Response(p.stdout).text(), p.exit]);
      return { code: exit.code, out: out.trim(), runner: p.runner };
    }).catch((e) => ({ error: String(e) }));
    check("in a page that is not isolated: host processes run in the embed's pod", r.code === 0 && r.runner === "host" && /^v\d+/.test(r.out ?? ""), JSON.stringify(r));
  }

  // The app's own page: not framed.
  {
    await open({ src: APP + "/?pod=frame-check" });
    await page.waitForTimeout(2000);
    const url = page.frames().find((f) => f !== page.mainFrame())?.url();
    check("the app's page refuses to be framed", !url || !url.startsWith(APP), String(url));
  }

  // Isolated: click to start; the workbench in the project's pod, without sign-in, under Workspace Trust.
  const query = "folder=/workspace/demo&e2e";
  let podId;
  {
    const frame = await open({ src: embed(query) });
    const start = frame.locator(".webcode-embed button");
    await start.waitFor({ timeout: 30000 });
    check("in an isolated page that lets the frame be: click to start", await frame.evaluate(() => crossOriginIsolated) && !(await frame.locator(".monaco-workbench").count()));
    await start.click();
    await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
    podId = await podOf(frame);
    const name = new URL(frame.url()).searchParams.get("pod");
    check("the embed's pod is the embedding site's, of its project", /^embed-[0-9a-z]+-[0-9a-z]+$/.test(podId) && podId.endsWith("-" + name) && new URL(frame.url()).searchParams.get("autostart") === "1", podId + " " + frame.url());
    await frame.evaluate(async () => {
      const pod = await globalThis.webcodePod;
      await pod.fs.mkdir("/workspace/demo/src", { recursive: true });
      // Durable at once: the next load is a moment later.
      await pod.fs.writeFile("/workspace/demo/hello.txt", "hello from the embed\n", { durable: true });
      await pod.fs.writeFile("/workspace/demo/src/a.js", "console.log(1);\n", { durable: true });
    });
    await frame.locator(".statusbar-item", { hasText: "Restricted Mode" }).first().waitFor({ timeout: 60000 }).then(() => check("the folder is in Restricted Mode", true), () => check("the folder is in Restricted Mode", false));
    const accounts = await frame.locator(".activitybar .action-item .codicon-accounts-view-bar-icon").count();
    check("no Accounts menu", accounts === 0, String(accounts));
    check("no start page", !(await frame.locator(".tab", { hasText: "WebCode" }).count()));
  }

  // Again, started at once, with files, a light theme, no side bar, no panel: the same pod, with the files written.
  {
    const frame = await open({ src: embed(query + "&autostart=1&file=hello.txt&file=src/a.js&file=missing.txt&theme=light&sidebar=0&terminal=0") });
    await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
    check("autostart: no click", !(await frame.locator(".webcode-embed").count()));
    check("the same project, the same pod", (await podOf(frame)) === podId, frame.url());
    const tabs = frame.locator(".tabs-container .tab");
    await tabs.filter({ hasText: "a.js" }).first().waitFor({ timeout: 60000 }).catch(() => {});
    // The theme of the frame's last load (the one above, the default dark one) comes first, from the storage, until
    // the theme extension's are in and Light Modern is applied.
    await frame.waitForFunction(() => document.querySelector(".monaco-workbench")?.classList.contains("vs"), null, { timeout: 30000 }).catch(() => {});
    const state = await frame.evaluate(() => ({
      tabs: [...document.querySelectorAll(".tabs-container .tab")].map((t) => t.getAttribute("aria-label")?.split(",")[0]),
      active: document.querySelector(".tabs-container .tab.active")?.getAttribute("aria-label")?.split(",")[0],
      light: document.querySelector(".monaco-workbench")?.classList.contains("vs"),
      sidebar: !!document.querySelector(".part.sidebar")?.checkVisibility(),
      activitybar: !!document.querySelector(".part.activitybar")?.checkVisibility(),
      panel: !!document.querySelector(".part.panel")?.checkVisibility(),
    }));
    later("files open, the first one focused, a missing one left out", JSON.stringify(state.tabs) === JSON.stringify(["hello.txt", "a.js"]) && state.active === "hello.txt", JSON.stringify(state));
    check("theme=light", state.light === true, state.light ? "" : await frame.evaluate(async () => {
      // the workbench's classes, and the user's settings the frame keeps (VS Code for the Web's IndexedDB)
      const classes = document.querySelector(".monaco-workbench")?.className ?? "no workbench";
      const settings = [];
      try {
        const db = await new Promise((resolve, reject) => { const r = indexedDB.open("vscode-web-db"); r.onsuccess = () => resolve(r.result); r.onerror = reject; });
        for (const store of db.objectStoreNames) {
          const keys = await new Promise((resolve) => { const r = db.transaction(store).objectStore(store).getAllKeys(); r.onsuccess = () => resolve(r.result); });
          for (const key of keys.filter((k) => /settings\.json$/.test(String(k)))) {
            const value = await new Promise((resolve) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => resolve(r.result); });
            settings.push(key + ": " + (value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value)).slice(0, 300));
          }
        }
      } catch (e) { settings.push(String(e)); }
      // where the frame is (a load after the one checked?), the theme the state keeps, the pod's settings files
      const nav = location.href + " (" + (performance.getEntriesByType("navigation")[0]?.type ?? "?") + ", " + Math.round(performance.now()) + " ms)";
      let cached = "?";
      try {
        const db = await new Promise((resolve, reject) => { const r = indexedDB.open("vscode-web-state-db-global"); r.onsuccess = () => resolve(r.result); r.onerror = reject; });
        const value = await new Promise((resolve) => { const r = db.transaction("ItemTable").objectStore("ItemTable").get("colorThemeData"); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(undefined); });
        cached = String(value ?? "none").match(/"settingsId":"[^"]*"/)?.[0] ?? String(value ?? "none").slice(0, 80);
      } catch (e) { cached = String(e); }
      const pod = await globalThis.webcodePod;
      const files = [];
      for (const dir of ["/root/.webcode/data/User", "/root/.webcode/data/Machine", "/workspace/demo/.vscode"]) {
        const entries = await pod.fs.readdir(dir).catch(() => []);
        for (const e of entries) if (/\.json$/.test(e.name)) files.push(dir + "/" + e.name + ": " + new TextDecoder().decode(await pod.fs.readFile(dir + "/" + e.name).catch(() => new Uint8Array())).slice(0, 200));
      }
      return classes + " | " + (settings.join(" ; ") || "no settings.json") + " | " + nav + " | cached " + cached + " | pod " + (files.join(" ; ") || "no settings files");
    }));
    check("sidebar=0: no side bar, no activity bar", !state.sidebar && !state.activitybar, JSON.stringify(state));
    check("terminal=0: no panel", !state.panel);
  }

  // ?pod=default: the embed's own pod of that name, not the app's default pod.
  {
    const frame = await open({ src: embed("pod=default&e2e&autostart=1") });
    await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
    const id = await podOf(frame);
    check("?pod=default is the embed's own pod", /^embed-[0-9a-z]+-default$/.test(id), id);
  }

  // A command for the terminal: run once the folder is trusted.
  {
    const frame = await open({ src: embed(query + "&autostart=1&terminal=" + encodeURIComponent("echo embed-ok > /workspace/demo/out.txt")) });
    await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
    const trust = frame.locator(".monaco-dialog-box .monaco-button", { hasText: "Trust Folder" });
    const asked = await trust.first().waitFor({ timeout: 90000 }).then(() => true, () => false);
    check("terminal=<command>: asks for trust first", asked);
    if (asked) await trust.first().click();
    let out = "";
    for (let i = 0; i < 60 && !out; i++) {
      await page.waitForTimeout(1000);
      out = await frame.evaluate(async () => new TextDecoder().decode(await (await globalThis.webcodePod).fs.readFile("/workspace/demo/out.txt").catch(() => new Uint8Array())));
    }
    later("terminal=<command>: run in the folder once trusted", out.trim() === "embed-ok", JSON.stringify(out));
  }
} finally {
  await browser.close();
  await server.stop();
  rmSync(HOST_FILE, { force: true });
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
