#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The pods this browser keeps (contrib/webcode/browser/webcodePods.ts): Manage Pods lists this tab's pod and another
// one, and deletes the other's local data (its files gone at its next open); Delete This Pod's Local Data deletes this
// tab's and loads the page again, the pod empty.
// Serves dist/web with vite preview (serve.mjs) unless --no-serve.
//
//   node test/e2e/pods.mjs [--no-serve --url <page>] [--executable <chromium>]
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";

const { values: opt } = parseArgs({
  options: {
    serve: { type: "boolean", default: true },
    url: { type: "string" },
    executable: { type: "string" },
  },
  allowNegative: true,
});

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};

const server = opt.serve ? await servePreview(8150) : undefined;
const pageUrl = server ? server.url : opt.url ?? "http://127.0.0.1:8080/";
const podUrl = (pod) => {
  const url = new URL(pageUrl);
  url.searchParams.set("pod", pod);
  url.searchParams.set("e2e", "");
  return url.href;
};
const A = "pods-check-a";
const B = "pods-check-b";

/** Opens pod `id` in `page` and writes a file into its /workspace. */
async function openWithFile(page, id, file) {
  await page.goto(podUrl(id), { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });
  await page.evaluate(async (file) => {
    const pod = await globalThis.webcodePod;
    await pod.fs.writeFile("/workspace/" + file, "kept until deleted\n");
  }, file);
}

const fileThere = (page, file) => page.evaluate(async (file) => {
  const pod = await globalThis.webcodePod;
  return pod.fs.stat("/workspace/" + file).then(() => true, () => false);
}, file);

const command = (page, id) => page.evaluate((id) => { void globalThis.webcodeWorkbench.commands.executeCommand(id); }, id);

/** Manage Pods' rows: their labels and descriptions, once it lists the pods. */
async function managePods(page) {
  await command(page, "webcode.pods.manage");
  const rows = page.locator(".quick-input-widget .monaco-list-row");
  await page.waitForFunction(() => [...document.querySelectorAll(".quick-input-widget .monaco-list-row")].length > 1 && !document.querySelector(".quick-input-widget .quick-input-progress.active"), null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(500);
  return rows;
}

async function confirmDelete(page) {
  const button = page.locator(".monaco-dialog-box .monaco-button", { hasText: /^Delete$/ });
  await button.first().waitFor({ timeout: 30000 });
  await button.first().click();
}

const browser = await chromium.launch({ executablePath: opt.executable });
try {
  const context = await browser.newContext();
  // Pod B, with a file, then closed: kept in this browser.
  const other = await context.newPage();
  await openWithFile(other, B, "b.txt");
  await other.close();
  // Pod A, this tab's.
  const page = await context.newPage();
  await openWithFile(page, A, "a.txt");

  let rows = await managePods(page);
  const listed = await rows.allTextContents();
  check("Manage Pods lists this tab's pod and another one", listed.some((t) => t.includes(A) && t.includes("this tab")) && listed.some((t) => t.includes(B)), JSON.stringify(listed));

  // Delete B's local data (its row's trash button, then the dialog).
  const row = rows.filter({ hasText: B }).first();
  await row.hover();
  await row.locator(".action-label.codicon-trash").click();
  await confirmDelete(page);
  const deleted = await page.locator(".notifications-toasts .notification-toast", { hasText: "was deleted" }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  check("Delete Local Data of another pod: done", deleted);
  rows = await managePods(page);
  const after = await rows.allTextContents();
  check("the deleted pod is no longer listed", !after.some((t) => t.includes(B)), JSON.stringify(after));
  await page.keyboard.press("Escape");

  // B opens empty.
  const b = await context.newPage();
  await b.goto(podUrl(B), { waitUntil: "domcontentloaded" });
  await b.waitForSelector(".monaco-workbench", { timeout: 120000 });
  check("the deleted pod opens empty", !(await fileThere(b, "b.txt")));
  await b.close();

  // Delete This Pod's Local Data: the page loads again, the pod empty.
  check("this tab's pod has its file", await fileThere(page, "a.txt"));
  const reloaded = page.waitForEvent("framenavigated", { timeout: 60000 });
  await command(page, "webcode.pods.deleteThis");
  await confirmDelete(page);
  await reloaded;
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });
  await page.waitForFunction(() => globalThis.webcodePod, null, { timeout: 60000 });
  check("Delete This Pod's Local Data: the page loads again, the pod empty", !(await fileThere(page, "a.txt")) && new URL(page.url()).searchParams.get("pod") === A, page.url());
} finally {
  await browser.close();
  await server?.stop();
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
