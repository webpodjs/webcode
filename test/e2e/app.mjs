#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The page as an installable app (Chromium): its web manifest, that the browser finds it installable, its icons and
// the install command, and WebCode's start page; the workbench's script loaded once more when its import fails.
// Serves dist/web with vite preview (serve.mjs) unless --no-serve.
//
//   node test/e2e/app.mjs [--no-serve --url <page>] [--executable <chromium>]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";

const { values: opt } = parseArgs({
  options: {
    serve: { type: "boolean", default: true },
    url: { type: "string" },
    // Another Chromium than Playwright's own.
    executable: { type: "string" },
  },
  allowNegative: true,
});

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};

const server = opt.serve ? await servePreview(8100) : undefined;
const pageUrl = server ? server.url : opt.url ?? "http://127.0.0.1:8080/";

// A persistent profile: an incognito one is never installable.
const profile = mkdtempSync(join(tmpdir(), "webcode-app-"));
const context = await chromium.launchPersistentContext(profile, { headless: true, executablePath: opt.executable });
try {
  const page = context.pages()[0] ?? (await context.newPage());
  const url = new URL(pageUrl);
  url.searchParams.set("pod", "off");
  url.searchParams.set("e2e", "");
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });

  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send("Page.getAppManifest");
  check("web manifest", !!manifest.url && manifest.url.endsWith("/manifest.webmanifest") && manifest.errors.length === 0, manifest.url + " " + JSON.stringify(manifest.errors));
  const parsed = manifest.parsed ?? JSON.parse(manifest.data ?? "{}");
  const data = JSON.parse(manifest.data ?? "{}");
  check("manifest fields", data.name === "WebCode" && data.display === "standalone" && data.start_url === "./" && data.scope === "./", JSON.stringify({ name: data.name, display: data.display, start_url: data.start_url, scope: data.scope }));
  void parsed;

  // The browser's own verdict (it needs the manifest's icons to load).
  let errors;
  for (let i = 0; i < 20; i++) {
    errors = (await cdp.send("Page.getInstallabilityErrors")).installabilityErrors;
    if (!errors.length) break;
    await page.waitForTimeout(500);
  }
  check("installable", errors.length === 0, JSON.stringify(errors));

  for (const icon of data.icons ?? []) {
    const r = await page.request.get(new URL(icon.src, manifest.url).href);
    check("icon " + icon.src, r.ok() && r.headers()["content-type"] === "image/png", r.status() + " " + r.headers()["content-type"]);
  }

  // WebCode's start page opens on a load without a project in the address, and checks a repository's address. Before
  // the install command: the browser's install dialog takes the keyboard and the clicks.
  const start = await page.waitForSelector(".webcode-welcome form.repository input", { timeout: 30000 }).then(() => true, () => false);
  check("start page", start);
  if (start) {
    await page.fill(".webcode-welcome form.repository input", "not a repository");
    await page.press(".webcode-welcome form.repository input", "Enter");
    const hint = await page.waitForSelector(".webcode-welcome .hint.error", { timeout: 10000 }).then((e) => e.textContent(), () => null);
    check("start page refuses what is not a repository", !!hint, hint ?? "no error");
  }

  const ran = await page.evaluate(async () => {
    try {
      await globalThis.webcodeWorkbench.commands.executeCommand("webcode.installApp");
      return "ran";
    } catch (e) {
      return String(e);
    }
  });
  check("install command", ran === "ran", ran);

  // The workbench's script once more when its import fails: where the HTTP cache cannot keep the script (an in-memory
  // one: incognito windows), one of the page's fetch and the import that read the same download fails.
  const again = await context.newPage();
  const warned = [];
  again.on("console", (m) => m.text().includes("the workbench's script, once more") && warned.push(m.text()));
  await again.route(/\/workbench\.web\.main\.internal\.js$/, (route) => (route.request().resourceType() === "script" ? route.abort() : route.continue()));
  await again.goto(url.href, { waitUntil: "domcontentloaded" });
  const loaded = await again.waitForSelector(".monaco-workbench", { timeout: 120000 }).then(() => true, () => false);
  check("the workbench's script once more when its import fails", loaded && warned.length > 0, (warned[0] ?? "no warning").slice(0, 120));
  await again.close();
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
  await server?.stop();
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
