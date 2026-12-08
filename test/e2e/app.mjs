#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The page as an installable app (Chromium): its web manifest, that the browser finds it installable, its icons and
// the install command. Serves dist/web with vite preview unless --no-serve.
//
//   node test/e2e/app.mjs [--no-serve] [--url <page>] [--executable <chromium>]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values: opt } = parseArgs({
  options: {
    serve: { type: "boolean", default: true },
    url: { type: "string", default: "http://127.0.0.1:8080/" },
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

let server;
if (opt.serve) {
  server = spawn(process.execPath, [join(ROOT, "web", "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", "8080", "--strictPort", "--outDir", join(ROOT, "dist", "web")], { cwd: join(ROOT, "web"), stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    server.stdout.on("data", (d) => /Local:/.test(String(d)) && resolve());
    server.on("exit", (code) => reject(new Error("vite preview exited " + code)));
  });
}

// A persistent profile: an incognito one is never installable.
const profile = mkdtempSync(join(tmpdir(), "webcode-app-"));
const context = await chromium.launchPersistentContext(profile, { headless: true, executablePath: opt.executable });
try {
  const page = context.pages()[0] ?? (await context.newPage());
  const url = new URL(opt.url);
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

  const ran = await page.evaluate(async () => {
    try {
      await globalThis.webcodeWorkbench.commands.executeCommand("webcode.installApp");
      return "ran";
    } catch (e) {
      return String(e);
    }
  });
  check("install command", ran === "ran", ran);
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
  if (server) {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
  }
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
