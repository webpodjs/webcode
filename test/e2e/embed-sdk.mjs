#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The embedding SDK (sdk/, docs/embedding.md) in another origin's page, imported from WebCode (/embed/sdk.js): embed()
// with a project of files, then vm.fs, vm.run, vm.editor.open, vm.diagnostics, vm.onPreview, the channel again after
// the frame reloads, destroy(); and open() of a project of files: WebCode in a tab of its own, through the handoff page.
// The embedding page is http://localhost:<port>, as in embed.mjs: an isolated one a file put into dist/web for the time
// the test runs, one that is not (for open(): its tab must reach it) from the test itself.
// Serves dist/web with vite preview (serve.mjs).
//
//   node test/e2e/embed-sdk.mjs [--executable <chromium>]
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";

const { values: opt } = parseArgs({ options: { executable: { type: "string" }, "any-webpod": { type: "boolean", default: false } } });
// linux: false needs WebPod 0.6.0 (web/webpod.json; --any-webpod: a newer WebPod's packages in place of that version's).
const [major, minor] = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "webpod.json"), "utf8")).version.split(".").map(Number);
const hostOnly = opt["any-webpod"] || major > 0 || minor >= 6;

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};
const warn = (name, ok, detail = "") => console.log((ok ? "ok   " : "WARN ") + name + (detail ? ": " + detail : ""));

const PORT = 8140;
const server = await servePreview(PORT);
const APP = "http://127.0.0.1:" + PORT;
const HOST = "http://localhost:" + PORT + "/__sdk-host";
const HOST_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web", "__sdk-host.html");
const HOST_HTML = '<!doctype html><title>host</title><body style="margin:0"><div id="demo"></div><button id="open">Open</button><script type="module">import * as sdk from "' + APP + '/embed/sdk.js"; window.sdk = sdk;</script>';
writeFileSync(HOST_FILE, HOST_HTML);

const FILES = {
  "package.json": JSON.stringify({ name: "demo", scripts: { start: "node index.js" } }),
  "index.js": "console.log('hello from the pod');\n",
  "README.md": "# Demo\n\nA project of files.\n",
  "bad.json": "{ \"a\": }\n",
};

// See embed.mjs: the embedding page comes from no address.
const browser = await chromium.launch({ executablePath: opt.executable, args: ["--disable-features=LocalNetworkAccessChecks"] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.route(HOST + "?*", (route) => route.fulfill({ status: 200, headers: { "Content-Type": "text/html" }, body: HOST_HTML }));
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("[host] " + e.message));
  await page.goto(HOST + ".html", { waitUntil: "load" });
  await page.waitForFunction(() => window.sdk, null, { timeout: 30000 });

  // embed(): the iframe in place of the element, a project of files, started at once.
  const embedded = await page.evaluate(async ({ files, app }) => {
    window.vm = await window.sdk.embed("demo", { project: { files, name: "demo" }, openFile: ["index.js"], clickToStart: false, terminal: false, origin: app, height: 760 });
    window.previews = [];
    window.vm.onPreview((p) => window.previews.push(p));
    // At once, before the workbench is restored: the call waits for the start, then the workbench's command is there.
    window.early = window.vm.editor.open("README.md").then(() => "opened", (e) => e.message);
    const iframe = document.getElementById("demo");
    return { tag: iframe.tagName, src: iframe.src, allow: iframe.allow };
  }, { files: FILES, app: APP });
  check("embed() puts the iframe in the element's place", embedded.tag === "IFRAME" && embedded.src.startsWith(APP + "/embed/?files=1&name=demo") && embedded.allow.includes("cross-origin-isolated"), JSON.stringify(embedded));
  const frame = page.frames().find((f) => f.url().startsWith(APP + "/embed/"));
  await frame.waitForSelector(".monaco-workbench", { timeout: 120000 });
  const indicator = frame.locator(".statusbar-item", { hasText: /^\s*pod / }).first();
  await indicator.waitFor({ timeout: 60000 }).catch(() => {});
  const podId = ((await indicator.textContent().catch(() => "")) ?? "").trim().replace(/^pod /, "");
  check("the project's pod is its files' own, of the embedding site", /^embed-[0-9a-z]+-files-[0-9a-z]+$/.test(podId) && /[?&]pod=files-[0-9a-z]+/.test(frame.url()) && !/[?&]files=/.test(frame.url()) && /folder=%2Fworkspace%2Fdemo/.test(frame.url()), podId + " " + frame.url());
  const tab = await frame.locator(".tabs-container .tab", { hasText: "index.js" }).first().waitFor({ timeout: 60000 }).then(() => true, () => false);
  check("the files are in the pod's folder before the workbench reads it; openFile opens one", tab);
  const early = await page.evaluate(() => window.early);
  check("vm.editor.open at once: it waits for the start", early === "opened", early);

  // vm.fs: the project's folder only.
  const fs = await page.evaluate(async () => {
    const vm = window.vm;
    const text = await vm.fs.readFile("index.js");
    await vm.fs.writeFile("src/new.txt", "written by the page");
    const entries = (await vm.fs.readdir("src")).map((e) => e.name + ":" + e.type);
    const bytes = await vm.fs.readFile("src/new.txt", null);
    const stat = await vm.fs.stat("src/new.txt");
    const outside = await vm.fs.readFile("../../etc/passwd").then(() => "read", (e) => e.code);
    const missing = await vm.fs.readFile("missing.txt").then(() => "read", (e) => e.code);
    await vm.fs.mkdir("tmp/a", { recursive: true });
    await vm.fs.rm("tmp", { recursive: true });
    const gone = await vm.fs.stat("tmp").then(() => "there", (e) => e.code);
    return { text, entries, bytes: bytes instanceof Uint8Array ? bytes.length : typeof bytes, stat: stat.type + ":" + stat.size, outside, missing, gone };
  });
  check("vm.fs reads, writes, lists, makes and removes in the project's folder", fs.text === FILES["index.js"] && JSON.stringify(fs.entries) === JSON.stringify(["new.txt:file"]) && fs.bytes === 19 && fs.stat === "file:19" && fs.gone === "ENOENT", JSON.stringify(fs));
  check("vm.fs: nothing outside the project's folder; the pod's errno names", fs.outside === "EACCES" && fs.missing === "ENOENT", JSON.stringify(fs));

  // vm.run: output and exit code.
  const run = await page.evaluate(async () => {
    const r = window.vm.run("node", ["index.js"]);
    let output = "";
    for await (const text of r.output) output += text;
    const failed = await window.vm.run("sh", ["-c", "echo oops >&2; exit 3"]);
    let err = "";
    for await (const text of failed.output) err += text;
    return { output, code: await r.exit, err, failedCode: await failed.exit };
  });
  check("vm.run: its output and exit code", run.output.includes("hello from the pod") && run.code === 0 && run.err.includes("oops") && run.failedCode === 3, JSON.stringify(run));

  // vm.editor.open, vm.diagnostics.
  await page.evaluate(() => window.vm.editor.open("bad.json", { line: 1, column: 8 }));
  const opened = await frame.locator(".tabs-container .tab.active", { hasText: "bad.json" }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
  check("vm.editor.open opens the file", opened);
  let problems = [];
  for (let i = 0; i < 30 && !problems.some((p) => p.path === "bad.json"); i++) {
    await page.waitForTimeout(1000);
    problems = await page.evaluate(() => window.vm.diagnostics());
  }
  const bad = problems.find((p) => p.path === "bad.json");
  check("vm.diagnostics: the problems of the project's files", !!bad && bad.severity === "error" && bad.line === 1 && typeof bad.message === "string", JSON.stringify(problems));

  // vm.onPreview: a server's port, forwarded as a preview (from the Command Palette's Forward a Port, as preview.mjs).
  await page.evaluate(() => { window.server = window.vm.run("node", ["-e", "require('http').createServer((q, s) => s.end('hi')).listen(3000)"]); });
  await frame.locator(".part.editor").first().click();
  await page.keyboard.press("F1");
  await frame.waitForSelector(".quick-input-widget .quick-input-box input", { timeout: 30000 });
  await page.keyboard.type("Forward a Port");
  await page.waitForTimeout(1000);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1000);
  await page.keyboard.type("3000");
  await page.keyboard.press("Enter");
  let previews = [];
  for (let i = 0; i < 40 && !previews.some((p) => p.port === 3000); i++) {
    await page.waitForTimeout(1000);
    previews = await page.evaluate(() => window.previews);
  }
  warn("vm.onPreview: the server's port and its preview's address", previews.some((p) => p.port === 3000 && /^https?:\/\//.test(p.url)), JSON.stringify(previews));
  await page.evaluate(() => window.server.kill());

  // The frame loads again (Reload Window): the channel connects again; the files written are there.
  await frame.evaluate(() => location.reload());
  await page.waitForTimeout(3000);
  const again = page.frames().find((f) => f.url().startsWith(APP + "/embed/"));
  await again.waitForSelector(".monaco-workbench", { timeout: 120000 });
  const after = await page.evaluate(async () => window.vm.fs.readFile("src/new.txt").catch((e) => "error: " + e.message));
  check("after a reload of the frame: the same channel, the same pod", after === "written by the page", after);

  await page.evaluate(() => window.vm.destroy());
  check("destroy() removes the iframe", !(await page.locator("iframe").count()));

  // A new embed of an element of its own; resolves with the embed's frame once its workbench is there.
  const embedAgain = async (options) => {
    await page.evaluate(async ({ options, app }) => {
      const element = document.createElement("div");
      document.body.prepend(element);
      window.vm = await window.sdk.embed(element, { clickToStart: false, terminal: false, origin: app, height: 760, ...options });
    }, { options, app: APP });
    const f = page.frames().find((x) => x.url().startsWith(APP + "/embed/"));
    await f.waitForSelector(".monaco-workbench", { timeout: 120000 });
    return f;
  };
  const podLabel = async (f) => {
    const item = f.locator(".statusbar-item", { hasText: /^\s*(temporary )?pod / }).first();
    await item.waitFor({ timeout: 60000 }).catch(() => {});
    return ((await item.textContent().catch(() => "")) ?? "").trim();
  };

  // destroy({ deleteStorage: true }): the pod's files go with it; the same project's embed then starts from its files.
  {
    await embedAgain({ project: { files: FILES, name: "demo" } });
    await page.evaluate(() => window.vm.fs.writeFile("kept.txt", "kept until deleted"));
    const destroyed = await page.evaluate(() => window.vm.destroy({ deleteStorage: true }).then(() => "done", (e) => "error: " + e.message));
    check("destroy({ deleteStorage: true }) resolves, the iframe gone", destroyed === "done" && !(await page.locator("iframe").count()), destroyed);
    await embedAgain({ project: { files: FILES, name: "demo" } });
    const after = await page.evaluate(async () => ({ kept: await window.vm.fs.readFile("kept.txt").then(() => "there", (e) => e.code), index: await window.vm.fs.readFile("index.js").catch((e) => e.code) }));
    check("after it, the project's pod starts again from its files", after.kept === "ENOENT" && after.index === FILES["index.js"], JSON.stringify(after));
    await page.evaluate(() => window.vm.destroy());
  }

  // ephemeral: a temporary pod, which keeps nothing: what was written is gone after a reload of the frame.
  {
    const f = await embedAgain({ project: { files: FILES, name: "demo" }, ephemeral: true });
    const label = await podLabel(f);
    check("ephemeral: the pod says it is temporary", /^temporary pod embed-/.test(label), label);
    await page.evaluate(() => window.vm.fs.writeFile("scratch.txt", "gone after a reload"));
    await f.evaluate(() => location.reload());
    await page.waitForTimeout(3000);
    const again = page.frames().find((x) => x.url().startsWith(APP + "/embed/"));
    await again.waitForSelector(".monaco-workbench", { timeout: 120000 });
    const after = await page.evaluate(async () => ({ scratch: await window.vm.fs.readFile("scratch.txt").then(() => "there", (e) => e.code), index: await window.vm.fs.readFile("index.js").catch((e) => e.code) }));
    check("ephemeral: after a reload, the project's files only", after.scratch === "ENOENT" && after.index === FILES["index.js"], JSON.stringify(after));
    const notice = await again.locator(".statusbar-item", { hasText: /not saved/ }).count();
    check("ephemeral: no notice that the pod is not saved", notice === 0, String(notice));
    await page.evaluate(() => window.vm.destroy());
  }

  // linux: false: a pod without Linux (no apk), the same project's pod; vm.run there (node, and sh: the host shell).
  if (hostOnly) {
    const f = await embedAgain({ project: { files: FILES, name: "demo" }, linux: false });
    const run = await page.evaluate(async () => {
      const out = async (r) => { let output = ""; for await (const text of r.output) output += text; return { output, code: await r.exit.catch((e) => e.code ?? String(e)) }; };
      return { sh: await out(window.vm.run("sh", ["-c", "node index.js && echo shell-$((6*7))"])), apk: await out(window.vm.run("sh", ["-c", "apk --version"])) };
    });
    const linux = new URL(f.url()).searchParams.get("linux");
    check("linux: false: linux=0, no apk; vm.run there", linux === "0" && run.sh.code === 0 && run.sh.output.includes("hello from the pod") && run.sh.output.includes("shell-42") && run.apk.code === 127, JSON.stringify(run));
    await page.evaluate(() => window.vm.destroy());
  }

  // open(): a project of files in WebCode, in a tab of its own (from a page that is not isolated: its tab reaches it).
  await page.goto(HOST + "?plain", { waitUntil: "load" });
  await page.waitForFunction(() => window.sdk, null, { timeout: 30000 });
  await page.evaluate(({ app }) => {
    document.getElementById("open").onclick = () => { window.opened = window.sdk.open({ files: { "hello.txt": "handed over\n", "src/a.js": "1;\n" }, name: "handed" }, { origin: app }).then(() => "done", (e) => "error: " + e.message); };
  }, { app: APP });
  const popup = context.waitForEvent("page", { timeout: 30000 });
  await page.click("#open");
  const tabPage = await popup;
  // The handoff page asks first, with the site that gives the project and its files.
  const ask = tabPage.locator("button.primary", { hasText: "Open" });
  const asked = await ask.waitFor({ timeout: 30000 }).then(() => true, () => false);
  const text = await tabPage.locator("#message").textContent().catch(() => "");
  check("the handoff page asks the user, with the site and the files", asked && text.includes("http://localhost:" + PORT) && text.includes("handed: 2 files"), text);
  check("open() resolves once WebCode's tab has the files", (await page.evaluate(() => window.opened)) === "done");
  if (asked) await ask.click();
  await tabPage.waitForURL(/\/\?.*folder=%2Fworkspace%2Fhanded-[0-9a-f]{4}/, { timeout: 60000 }).catch(() => {});
  const openedUrl = tabPage.url();
  check("open(): the handoff page, then WebCode with ?folder= of a new folder", /^http:\/\/127\.0\.0\.1:\d+\/\?folder=%2Fworkspace%2Fhanded-[0-9a-f]{4}$/.test(openedUrl), openedUrl);
  await tabPage.waitForSelector(".monaco-workbench", { timeout: 120000 });
  const row = await tabPage.locator(".explorer-folders-view .monaco-list-row", { hasText: "hello.txt" }).first().waitFor({ timeout: 60000 }).then(() => true, () => false);
  check("the project's files in the user's pod", row);
  const restricted = await tabPage.locator(".statusbar-item", { hasText: "Restricted Mode" }).first().waitFor({ timeout: 60000 }).then(() => true, () => false);
  check("the folder is under Workspace Trust", restricted);
} finally {
  await browser.close();
  await server.stop();
  rmSync(HOST_FILE, { force: true });
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
