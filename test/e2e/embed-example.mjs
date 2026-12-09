#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embedding example (docs/examples/embed) against a deployed WebCode, end to end: the page served on localhost as
// another site would (its serve.mjs), the SDK from WebCode, Start, vm.run, vm.fs with vm.editor.open, vm.diagnostics,
// npm start in a terminal once trusted with its preview (vm.onPreview), and open() through the handoff page (not from
// an isolated page). Not in CI: it needs the deployment (staging, before a release).
//
//   node test/e2e/embed-example.mjs [--webcode https://staging.webpod.top] [--browser chromium|webkit] [--isolated]
//     [--executable <path>] [--port 8090] [--shots <path prefix>]
//   (--isolated: the page cross-origin isolated, as Firefox and Safari need; WebKit needs it)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as playwright from "playwright";

const { values: opt } = parseArgs({ options: { webcode: { type: "string", default: "https://staging.webpod.top" }, browser: { type: "string", default: "chromium" }, executable: { type: "string" }, isolated: { type: "boolean" }, port: { type: "string", default: "8090" }, shots: { type: "string" } } });
const SERVE = fileURLToPath(new URL("../../docs/examples/embed/serve.mjs", import.meta.url));
const server = spawn(process.execPath, [SERVE, "--port", opt.port, ...(opt.isolated ? ["--isolated"] : [])], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => (server.stdout.once("data", resolve), server.once("exit", (code) => reject(new Error("serve.mjs exited: " + code)))));

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};
const browser = await playwright[opt.browser].launch({ executablePath: opt.executable });
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(0) + " s";
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, locale: "en-US" });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("[page] " + e.message));
  const waitLog = (re, timeout = 60000) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById("log").textContent), re.source, { timeout }).then(() => true, () => false);
  const status = () => page.textContent("#status");
  await page.goto("http://localhost:" + opt.port + "/?webcode=" + encodeURIComponent(opt.webcode));
  const connected = await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Connected"), null, { timeout: 60000 }).then(() => true, () => false);
  check("the page imports the SDK from WebCode; the embed connects", connected, await status());
  const pageIsolated = await page.evaluate(() => crossOriginIsolated);
  const frame = page.frames().find((f) => f.url().startsWith(opt.webcode + "/embed/"));
  check("the embed frame is cross-origin isolated", await frame.evaluate(() => crossOriginIsolated), "the page itself: " + pageIsolated);
  await frame.click("button.primary", { timeout: 30000 });
  const started = await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Started"), null, { timeout: 300000 }).then(() => true, () => false);
  check("Start: the pod has the project", started, secs() + "; " + (await status()));
  await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
  const indicator = frame.locator(".statusbar-item", { hasText: /^\s*pod / }).first();
  await indicator.waitFor({ timeout: 60000 }).catch(() => {});
  const podId = ((await indicator.textContent().catch(() => "")) ?? "").trim();
  check("the embed's pod is the site's, of its files", /^pod embed-[0-9a-z]+-files-[0-9a-z]+$/.test(podId), podId + " " + frame.url());
  const tabs = await frame.locator(".tabs-container .tab", { hasText: "index.js" }).first().waitFor({ timeout: 60000 }).then(() => true, () => false);
  check("openFile: index.js open", tabs);

  await page.click("#run");
  check("Run: vm.run's output and exit code", await waitLog(/Hello from the pod, Node v\d+[\s\S]*\(exit 0\)/), secs());
  // The terminal's command: once the folder is trusted.
  const trust = frame.locator(".monaco-dialog-box .monaco-button", { hasText: "Trust Folder" });
  const asked = await trust.first().waitFor({ timeout: 90000 }).then(() => true, () => false);
  check("terminal: npm start asks for trust first", asked);
  if (asked) await trust.first().click();
  await page.click("#greet");
  const greeted = await waitLog(/says Hi now/);
  const active = await frame.locator(".tabs-container .tab.active", { hasText: "index.js" }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  let shown = "";
  for (let i = 0; i < 20 && !shown.includes('"Hi"'); i++) {
    shown = (await frame.locator(".tabs-container .tab.active", { hasText: "index.js" }).count()) ? await frame.locator(".editor-group-container.active .view-lines").first().textContent().catch(() => "") : "";
    if (!shown.includes('"Hi"')) await page.waitForTimeout(500);
  }
  check("Change the greeting: vm.fs.writeFile, vm.editor.open", greeted && active && shown.includes('"Hi"'), shown.slice(0, 80));
  await page.click("#run");
  check("Run again: the file as written", await waitLog(/Hi from the pod/));
  await page.click("#problems");
  check("Problems: vm.diagnostics", await waitLog(/no problems|\w+:\d+:\d+ /), "");
  if (opt.shots) await page.screenshot({ path: opt.shots + "-1.png" });

  const previewed = await waitLog(/preview of port 3000: https?:\/\//, 120000);
  const previewLine = ((await page.textContent("#log")).match(/preview of port 3000: \S+/) ?? [""])[0];
  check("npm start in a terminal: vm.onPreview gives the forwarded port's address", previewed, previewLine + " " + secs());
  const browserTab = await frame.locator(".tabs-container .tab", { hasText: /Simple Browser|localhost:3000|3000/ }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  check("view=both: the preview beside the editor", browserTab);
  if (opt.shots) {
    await page.waitForTimeout(4000);
    await page.screenshot({ path: opt.shots + "-2.png" });
  }

  if (!pageIsolated) {
    const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 30000 }), page.click("#open")]);
    const tabLog = [];
    tab.on("console", (m) => tabLog.push("[" + m.type() + "] " + m.text().slice(0, 200)));
    tab.on("pageerror", (e) => tabLog.push("[pageerror] " + e.message));
    tab.on("framenavigated", (f) => f === tab.mainFrame() && tabLog.push("navigated " + f.url()));
    const ask = tab.locator("button.primary", { hasText: "Open" });
    const asked = await ask.waitFor({ timeout: 30000 }).then(() => true, () => false);
    const text = (await tab.locator("#message").textContent().catch(() => "")) ?? "";
    check("Open in WebCode: the handoff page asks, with the site and the files", asked && text.includes("http://localhost:" + opt.port) && text.includes("hello: 4 files"), text.slice(0, 160));
    if (asked) await ask.click();
    await tab.waitForURL(/\/\?.*folder=%2Fworkspace%2Fhello-[0-9a-f]{4}/, { timeout: 60000 }).catch(() => {});
    check("then WebCode with a new folder of the user's pod", /\/\?folder=%2Fworkspace%2Fhello-[0-9a-f]{4}$/.test(tab.url()), tab.url());
    await tab.waitForSelector(".monaco-workbench", { timeout: 180000 }).catch(() => {});
    const row = await tab.locator(".explorer-folders-view .monaco-list-row", { hasText: "server.js" }).first().waitFor({ timeout: 120000 }).then(() => true, () => false);
    const restricted = await tab.locator(".statusbar-item", { hasText: "Restricted Mode" }).first().waitFor({ timeout: 60000 }).then(() => true, () => false);
    check("the files there, in Restricted Mode", row && restricted, secs());
    if (!(row && restricted)) console.log(tabLog.filter((l) => !/ERR color|INFO color|\[debug\]/.test(l)).slice(-30).join("\n"));
    if (opt.shots) await tab.screenshot({ path: opt.shots + "-3.png" });
  }
} catch (e) {
  check("no error", false, e.message);
} finally {
  await browser.close();
  server.kill();
}
console.log(failures.length ? failures.length + " failed: " + failures.join(", ") : "all ok");
process.exit(failures.length ? 1 : 0);
