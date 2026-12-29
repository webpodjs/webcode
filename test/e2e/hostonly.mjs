#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A pod without Linux (docs/design/host-only.md): ?linux=0 boots a host-only pod, which downloads no engine and no
// image; the explorer lists /workspace, the server's connection is up, a terminal (WebPod's host terminal and host
// shell) runs a command, node and the default tools (coreutils' ls) in it, and search finds a file's text (ripgrep's
// tool). A program that needs Linux (apk) is not found: a notification offers to reopen the pod with Linux, which loads
// the page with ?linux=1, the same pod, its files there. The setting's copy in the page's storage ("0") boots the
// pod without Linux too, without ?linux. A lock of another wpm in the pod's home: the pod opens without its tools, and a
// notification says so.
// Serves dist/web with vite preview (serve.mjs) unless --no-serve. Skipped with a WebPod before 0.6.0 (web/webpod.json),
// which has no host terminals and refuses tools in a host-only pod; --any-webpod runs it anyway (a newer WebPod's
// packages in place of that version's).
//
//   node test/e2e/hostonly.mjs [--no-serve --url <page>] [--executable <chromium>] [--ca <pem>...] [--any-webpod]
import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";
import { trustFolder } from "./trust.mjs";

const { values: opt } = parseArgs({
  options: {
    serve: { type: "boolean", default: true },
    url: { type: "string" },
    executable: { type: "string" },
    ca: { type: "string", multiple: true, default: [] },
    "any-webpod": { type: "boolean", default: false },
  },
  allowNegative: true,
});

const { version: webpod } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "webpod.json"), "utf8"));
const [major, minor] = webpod.split(".").map(Number);
if (!opt["any-webpod"] && major === 0 && minor < 6) {
  console.log("skipped: WebPod " + webpod + " has no host terminals and refuses tools in a host-only pod (0.6.0 has them)");
  process.exit(0);
}

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, what, fn, timeout = 60000, arg = undefined) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await page.evaluate(fn, arg).catch(() => undefined);
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
    await sleep(250);
  }
}

const server = opt.serve ? await servePreview(8170) : undefined;
const pageUrl = server ? server.url : opt.url ?? "http://127.0.0.1:8080/";
const POD = "hostonly-check";
const urlOf = (query) => {
  const url = new URL(pageUrl);
  url.searchParams.set("pod", POD);
  url.searchParams.set("e2e", "");
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.href;
};

/** The pod's guest: "none" in a host-only pod. */
const guestState = (page) => page.evaluate(async () => (await globalThis.webcodePod).guestState);

/**
 * The notification with text: a toast, else in the notification center (a toast hides after 10 s, and the 4th one
 * goes there at once). Its element, or null; with the texts of every notification there were, for a failure.
 */
async function notification(page, text, timeout = 30000) {
  const toast = page.locator(".notifications-toasts .notification-toast", { hasText: text }).first();
  if (await toast.waitFor({ timeout }).then(() => true, () => false)) return { item: toast };
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("notifications.showList")).catch(() => {});
  const item = page.locator(".notifications-center .notification-list-item", { hasText: text }).first();
  if (await item.waitFor({ timeout: 5000 }).then(() => true, () => false)) return { item };
  const all = await page.locator(".notifications-toasts .notification-toast, .notifications-center .notification-list-item").allTextContents().catch(() => []);
  return { item: null, all };
}

const screen = (page) => page.evaluate(() => (document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").replace(/\s+/g, " "));

/** Types a command into the terminal and waits for `expect` on its screen. */
async function run(page, command, expect, timeout = 60000) {
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
  try {
    await waitFor(page, command, (re) => new RegExp(re).test((document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").replace(/\s+/g, " ")), timeout, expect.source);
    return true;
  } catch (e) {
    console.log("     the terminal: " + JSON.stringify((await screen(page).catch(() => "")).trim().slice(-400)));
    return false;
  }
}

const spki = opt.ca.flatMap((file) => (readFileSync(file, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [])
  .map((pem) => createHash("sha256").update(new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" })).digest("base64")));
const browser = await chromium.launch({ executablePath: opt.executable, ...(spki.length ? { args: ["--ignore-certificate-errors-spki-list=" + spki.join(",")] } : {}) });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // What the pod downloads: no engine, no image.
  const guestAssets = [];
  context.on("request", (r) => { if (/\/engine\/|root\.erofs|\/boot\//.test(new URL(r.url()).pathname)) guestAssets.push(r.url()); });
  const page = await context.newPage();
  let connectedAt = 0;
  page.on("console", (m) => { if (/Creating a socket \(renderer-Management.*was successful/.test(m.text())) connectedAt ||= Date.now(); });
  await page.goto(urlOf({ linux: "0" }), { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });
  await waitFor(page, "the pod", () => !!globalThis.webcodePod, 60000);
  check("?linux=0: a pod without a guest", (await guestState(page)) === "none");
  await page.evaluate(async () => {
    const pod = await globalThis.webcodePod;
    await pod.fs.mkdir("/workspace/.vscode", { recursive: true });
    await pod.fs.writeFile("/workspace/.vscode/settings.json", JSON.stringify({ "terminal.integrated.gpuAcceleration": "off", "workbench.startupEditor": "none" }));
    await pod.fs.writeFile("/workspace/search-me.txt", "a line\nthe needle-7e2a is here\n");
  });
  const listed = await waitFor(page, "the explorer", () => document.querySelector(".explorer-folders-view .monaco-list-row") !== null, 120000).then(() => true, () => false);
  check("the explorer lists /workspace", listed);
  await trustFolder(page).catch((e) => check("trust", false, e.message));
  for (let i = 0; i < 240 && !connectedAt; i++) await sleep(500);
  check("the server's connection", connectedAt > 0);

  // A terminal: the host shell.
  // (the start page's tiles are in the editor area: not a click there)
  await waitFor(page, "the workbench's commands", () => !!globalThis.webcodeWorkbench, 60000);
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.closeAllEditors"); void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.terminal.new"); });
  await waitFor(page, "the shell's prompt", () => (document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").trim().length > 0, 120000);
  await page.locator(".terminal-wrapper .xterm").first().click();
  await waitFor(page, "the terminal's focus", () => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false, 10000);
  check("a terminal runs a command", await run(page, "echo hostonly-$((6*7))", /hostonly-42/));
  check("node in the terminal", await run(page, "node -p '\"node-\" + process.platform'", /node-linux/));
  check("the default tools: ls", await run(page, "ls /workspace", /search-me\.txt/, 120000));

  // Search: ripgrep's tool.
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.view.search"); });
  await waitFor(page, "the search view", () => !!document.querySelector(".search-view .search-widget textarea, .search-view .search-widget input"), 30000);
  await page.keyboard.type("needle-7e2a");
  await page.keyboard.press("Enter");
  const found = await waitFor(page, "a search result", () => [...document.querySelectorAll(".search-view .results .monaco-list-row")].some((r) => r.textContent?.includes("search-me.txt")), 120000).then(() => true, () => false);
  check("search finds a file's text", found);

  check("no engine or image downloaded without Linux", guestAssets.length === 0, guestAssets.slice(0, 3).join(" "));

  // Manage Pods: the tool packages the pods share (ripgrep's, which the search ran), WebPod 0.6's.
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("webcode.pods.manage"); });
  const sharedRow = page.locator(".quick-input-widget .monaco-list-row", { hasText: "Shared Tool Packages" }).first();
  const sharedListed = await sharedRow.waitFor({ timeout: 30000 }).then(() => true, () => false);
  let toolRows = [];
  if (sharedListed) {
    await sharedRow.click();
    await page.locator(".quick-input-widget .monaco-list-row", { hasText: "ripgrep" }).first().waitFor({ timeout: 30000 }).catch(() => {});
    toolRows = await page.locator(".quick-input-widget .monaco-list-row").allTextContents();
  }
  check("Manage Pods: the shared tool packages, ripgrep's in use", sharedListed && toolRows.some((t) => /ripgrep/.test(t) && /in use/.test(t)), JSON.stringify(toolRows.slice(0, 6)));
  await page.keyboard.press("Escape");

  // The settings: webcode.pod.linux, and no webcode.pod.keepSystemChanges (no system to keep).
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.openSettings", "webcode.pod"); });
  const titles = await waitFor(page, "the settings editor's rows", () => {
    const t = [...document.querySelectorAll(".settings-editor .setting-item-title")].map((e) => e.textContent ?? "");
    return t.length ? t : undefined;
  }, 30000).catch(() => []);
  check("the settings: Linux, not Keep System Changes", titles.some((t) => /Linux/.test(t)) && !titles.some((t) => /Keep System Changes/.test(t)), JSON.stringify(titles));
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.closeActiveEditor"); });

  // Nothing so far needed Linux: no notification of it (the terminal's environment once came from `env`, which a pod
  // without Linux has not got: its notification, which shows once a page, took the place of the one below).
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("notifications.showList")).catch(() => {});
  await sleep(500);
  const early = await page.locator(".notifications-toasts .notification-toast, .notifications-center .notification-list-item").allTextContents().catch(() => []);
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("notifications.hideList")).catch(() => {});
  check("no notification that the pod needs Linux before a program of Linux", !early.some((t) => /needs Linux|not found in this pod/.test(t)), JSON.stringify(early));

  // A program of Linux: the notification, and Reopen with Linux.
  await page.locator(".terminal-wrapper .xterm").first().click();
  await run(page, "apk add git", /not found/);
  const apk = await notification(page, "apk is not found in this pod");
  const shown = !!apk.item;
  check("a program of Linux: the notification", shown, shown ? "" : JSON.stringify(apk.all));
  if (shown) {
    const navigated = page.waitForEvent("framenavigated", { timeout: 60000 });
    await apk.item.locator(".monaco-button", { hasText: "Reopen with Linux" }).click();
    await navigated;
    await page.waitForSelector(".monaco-workbench", { timeout: 120000 });
    await waitFor(page, "the pod", () => !!globalThis.webcodePod, 60000);
    const url = new URL(page.url());
    const state = await guestState(page);
    const kept = await page.evaluate(async () => (await globalThis.webcodePod).fs.readFile("/workspace/search-me.txt", "utf8").then((t) => t.includes("needle-7e2a"), () => false));
    check("Reopen with Linux: ?linux=1, the same pod with a guest, its files there", url.searchParams.get("linux") === "1" && url.searchParams.get("pod") === POD && state !== "none" && kept, url.search + " guest " + state);
  }

  // The setting's copy: "0" in the page's storage, no ?linux.
  const other = await context.newPage();
  await other.goto(new URL(pageUrl).origin + "/?pod=pod-off&e2e", { waitUntil: "domcontentloaded" });
  await other.evaluate(() => localStorage.setItem("webcode.pod.linux", "0"));
  await other.reload({ waitUntil: "domcontentloaded" });
  await waitFor(other, "the pod", () => !!globalThis.webcodePod, 60000);
  check("the setting's copy off: a pod without a guest", (await guestState(other)) === "none");
  // A native executable the page starts: WebPod's needsguest event, the notification with its reason.
  await waitFor(other, "the workbench", () => !!globalThis.webcodeWorkbench, 60000);
  await other.evaluate(async () => {
    const pod = await globalThis.webcodePod;
    await pod.exec("node", ["-e", "require('fs').writeFileSync('/workspace/fake-elf', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]), { mode: 0o755 })"]);
  });
  // (again until the notification comes: the workbench listens once it is restored)
  const nativeToast = other.locator(".notifications-toasts .notification-toast", { hasText: "fake-elf needs Linux" }).first();
  let native = false;
  for (let i = 0; i < 15 && !native; i++) {
    await other.evaluate(async () => { (await globalThis.webcodePod).spawn("/workspace/fake-elf", []).exit.catch(() => {}); });
    native = await nativeToast.waitFor({ timeout: 2000 }).then(() => true, () => false);
  }
  // (a toast that came and went meanwhile is in the notification center)
  const nativeFound = native ? { item: nativeToast } : await notification(other, "fake-elf needs Linux", 1000);
  check("a native executable: the notification says it needs Linux, and why", !!nativeFound.item, nativeFound.item ? "" : JSON.stringify(nativeFound.all));
  await other.evaluate(() => localStorage.removeItem("webcode.pod.linux"));

  // A lock of another wpm in the pod's home (left by a tab that closed the pod while it was installing tools): the
  // tools' registration waits a minute for it, then fails. The pod opens without them, and a notification says so.
  const locked = await context.newPage();
  await locked.goto(new URL(pageUrl).origin + "/?pod=hostonly-lock&e2e&linux=0", { waitUntil: "domcontentloaded" });
  await waitFor(locked, "the pod", () => !!globalThis.webcodePod, 60000);
  await locked.evaluate(async () => {
    const pod = await globalThis.webcodePod;
    // (taken as wpm takes it: once a wpm of the boot's lets go of it, which removes it then)
    await pod.exec("node", ["-e", "const fs = require('fs'); fs.mkdirSync('/root/.webpod', { recursive: true }); for (;;) { try { fs.mkdirSync('/root/.webpod/.lock'); break; } catch (e) { if (e.code !== 'EEXIST') throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } }"]);
  });
  // Another tab takes the pod over: this one closes it (its home as it is, the lock in it).
  const taker = await context.newPage();
  await taker.goto(new URL(pageUrl).origin + "/?pod=hostonly-lock&e2e&linux=0", { waitUntil: "domcontentloaded" });
  await taker.getByRole("button", { name: "Use it here" }).click({ timeout: 60000 });
  await waitFor(taker, "the workbench", () => !!globalThis.webcodeWorkbench, 120000).catch(() => {});
  const up = await waitFor(taker, "the pod, the lock there", async () => !!globalThis.webcodePod && !!(await globalThis.webcodePod.then(() => true, () => false)), 150000).then(() => true, () => false);
  check("another wpm's lock: the pod opens", up);
  const toolsNotice = up ? await notification(taker, "The pod's tools (git, Python, search) could not be set up", 30000) : { item: null, all: [] };
  check("another wpm's lock: the notification that the tools could not be set up", !!toolsNotice.item, toolsNotice.item ? "" : JSON.stringify(toolsNotice.all));
  await taker.close();
  await locked.close();
} finally {
  await browser.close();
  await server?.stop();
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
