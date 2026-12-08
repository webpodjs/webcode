#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A pod's web server in the workbench: a server in the pod is forwarded from the Ports view, which lists it with
// its preview's address and process; Preview in Editor shows the page in the Simple Browser (a webview, under
// the page's cross-origin isolation) and Open in Browser in a new tab. Serves dist/web with vite preview unless
// --no-serve. Previews are on WebPod's preview origins (webpodsandbox.top): the test needs the network.
//
//   node test/e2e/preview.mjs [--no-serve] [--url <page>] [--executable <chromium>] [--ignore-https-errors]
//
// --ignore-https-errors: behind a TLS intercepting proxy (no timings are taken here).
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values: opt } = parseArgs({
  options: {
    serve: { type: "boolean", default: true },
    url: { type: "string", default: "http://127.0.0.1:8080/" },
    executable: { type: "string" },
    "ignore-https-errors": { type: "boolean", default: false },
  },
  allowNegative: true,
});
const PORT = 5174;
const TEXT = "webcode preview check";

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};

let server;
if (opt.serve) {
  server = spawn(process.execPath, [join(ROOT, "web", "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", "8080", "--strictPort", "--outDir", join(ROOT, "dist", "web")], { cwd: join(ROOT, "web"), stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    server.stdout.on("data", (d) => /Local:/.test(String(d)) && resolve());
    server.on("exit", (code) => reject(new Error("vite preview exited " + code)));
  });
}

const browser = await chromium.launch({ executablePath: opt.executable });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ignoreHTTPSErrors: opt["ignore-https-errors"] });
  const page = await context.newPage();
  const url = new URL(opt.url);
  url.searchParams.set("pod", "preview-check");
  url.searchParams.set("e2e", "");
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });

  // A web server in the pod (a host node process).
  await page.evaluate(async ({ port, text }) => {
    const pod = await globalThis.webcodePod;
    const p = pod.spawn("node", ["-e", `require("http").createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<h1 id=webcode-check>${text}</h1>"); }).listen(${port}, () => console.log("up"))`], { cwd: "/workspace" });
    await p.stdout.getReader().read();
  }, { port: PORT, text: TEXT });

  // Forward it from the Command Palette's Forward a Port (not awaited: it waits for the input).
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("remote.tunnel.forwardCommandPalette"); });
  await page.waitForSelector(".quick-input-widget input", { timeout: 30000 });
  await page.keyboard.type(String(PORT));
  await page.keyboard.press("Enter");
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("~remote.forwardedPorts.focus"); });
  const row = page.locator(".monaco-table-tr", { hasText: String(PORT) }).first();
  await row.waitFor({ timeout: 60000 }).catch(() => {});
  const rowText = (await row.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("ports view lists the port with its preview", /https:\/\/\S+/.test(rowText) && rowText.includes(String(PORT)), rowText.slice(0, 160));
  check("ports view names its process", rowText.includes("node"), rowText.slice(0, 160));

  // Preview in Editor: the Simple Browser's webview, the preview in a frame of it.
  const menu = async (label) => {
    await row.click({ button: "right" });
    const item = page.locator(".context-view .action-label", { hasText: label }).first();
    await item.waitFor({ state: "visible", timeout: 10000 });
    await page.waitForTimeout(300);
    await item.click();
  };
  await menu("Preview in Editor");
  let shown = false;
  for (let i = 0; i < 60 && !shown; i++) {
    for (const f of page.frames()) {
      if ((await f.evaluate(() => document.getElementById("webcode-check")?.textContent).catch(() => null)) === TEXT) shown = true;
    }
    if (!shown) await page.waitForTimeout(500);
  }
  check("Preview in Editor shows the page", shown);

  // Open in Browser: a new tab with the preview.
  const popup = context.waitForEvent("page", { timeout: 30000 }).catch(() => undefined);
  await page.keyboard.press("Escape");
  await menu("Open in Browser");
  const tab = await popup;
  const tabText = tab ? await tab.locator("#webcode-check").textContent({ timeout: 30000 }).catch(() => null) : null;
  check("Open in Browser opens the page in a tab", tabText === TEXT, tab ? tab.url() : "no tab");
  if (failures.length) await page.screenshot({ path: "preview-failure.png" });
} finally {
  await browser.close();
  if (server) {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
  }
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
