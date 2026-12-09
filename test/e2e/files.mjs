#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A pod's folders in and out of the browser: Download as Zip of a folder (the archive the browser downloads, its
// files and modes), and Import Zip of it into another folder (the files in the pod, an executable kept executable,
// unpacked by the pod's node), and Import Local Folder of a folder given to the browser's picker.
// Serves dist/web with vite preview (serve.mjs) unless --no-serve.
//
//   node test/e2e/files.mjs [--no-serve --url <page>] [--executable <chromium>]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const server = opt.serve ? await servePreview(8120) : undefined;
const pageUrl = server ? server.url : opt.url ?? "http://127.0.0.1:8080/";

const browser = await chromium.launch({ executablePath: opt.executable });
try {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const url = new URL(pageUrl);
  url.searchParams.set("pod", "files-check");
  url.searchParams.set("e2e", "");
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".monaco-workbench", { timeout: 120000 });

  await page.evaluate(async () => {
    const pod = await globalThis.webcodePod;
    await pod.fs.rm("/workspace/project", { recursive: true, force: true });
    await pod.fs.rm("/workspace/copy", { recursive: true, force: true });
    await pod.fs.mkdir("/workspace/project/src", { recursive: true });
    await pod.fs.writeFile("/workspace/project/src/index.js", "console.log('hello');\n".repeat(50));
    await pod.fs.writeFile("/workspace/project/run.sh", "#!/bin/sh\necho run\n", { mode: 0o755 });
    await pod.fs.mkdir("/workspace/project/empty", { recursive: true });
    await pod.fs.mkdir("/workspace/copy", { recursive: true });
  });

  // The Explorer's context menu of a folder of the pod has the commands.
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.files.action.refreshFilesExplorer"); });
  const row = page.locator(".explorer-folders-view .monaco-list-row", { hasText: "project" }).first();
  await row.waitFor({ timeout: 60000 });
  await row.click({ button: "right" });
  await page.locator(".context-view .action-label").first().waitFor({ timeout: 10000 });
  const items = await page.$$eval(".context-view .action-label", (els) => els.map((e) => e.textContent.trim()));
  check("a folder's context menu has Download as Zip and Import Zip", items.includes("Download as Zip") && items.includes("Import Zip..."), JSON.stringify(items.filter(Boolean)));
  await page.keyboard.press("Escape");

  // Download as Zip.
  const download = page.waitForEvent("download", { timeout: 60000 });
  await page.evaluate(() => {
    const { URI, commands } = globalThis.webcodeWorkbench;
    void commands.executeCommand("webcode.downloadFolderAsZip", URI.from({ scheme: "vscode-remote", authority: "webpod+files-check", path: "/workspace/project" }));
  });
  const file = await download;
  const path = await file.path();
  const zip = readFileSync(path);
  check("Download as Zip names the archive after the folder", file.suggestedFilename() === "project.zip", file.suggestedFilename());
  const names = [];
  for (let i = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])), p = zip.readUInt32LE(i + 16), n = zip.readUInt16LE(i + 10); n > 0; n--) {
    const len = zip.readUInt16LE(p + 28);
    names.push(zip.subarray(p + 46, p + 46 + len).toString());
    p += 46 + len + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  check("the archive has the folder's files and folders", ["empty/", "run.sh", "src/", "src/index.js"].every((n) => names.includes(n)), JSON.stringify(names));

  // Import Zip of it into another folder.
  const imported = await page.evaluate(async (bytes) => {
    const { URI, commands } = globalThis.webcodeWorkbench;
    const zipFile = new File([new Uint8Array(bytes)], "project.zip", { type: "application/zip" });
    await commands.executeCommand("webcode.importZip", URI.from({ scheme: "vscode-remote", authority: "webpod+files-check", path: "/workspace/copy" }), zipFile);
    const pod = await globalThis.webcodePod;
    const text = new TextDecoder().decode(await pod.fs.readFile("/workspace/copy/src/index.js"));
    const run = await pod.fs.stat("/workspace/copy/run.sh");
    const empty = await pod.fs.stat("/workspace/copy/empty").then((s) => s.type, () => "none");
    const names = (await pod.fs.readdir("/workspace/copy")).map((e) => e.name).sort();
    return { lines: text.split("\n").length - 1, mode: run.mode & 0o777, empty, names };
  }, [...zip]);
  check("Import Zip writes the files into the folder", imported.lines === 50, JSON.stringify(imported));
  check("an executable stays executable", imported.mode === 0o755, imported.mode.toString(8));
  // The pod's node unpacked it (the page leaves empty folders out), and the archive it was given is gone.
  check("Import Zip unpacks in the pod", imported.empty === "dir" && JSON.stringify(imported.names) === JSON.stringify(["empty", "run.sh", "src"]), JSON.stringify(imported));

  // Import Local Folder: a folder given to the browser's folder picker.
  const local = mkdtempSync(join(tmpdir(), "webcode-local-"));
  mkdirSync(join(local, "picked", "src"), { recursive: true });
  writeFileSync(join(local, "picked", "a.txt"), "a");
  writeFileSync(join(local, "picked", "src", "b.txt"), "b");
  const chooser = page.waitForEvent("filechooser", { timeout: 30000 });
  await page.evaluate(() => {
    const { URI, commands } = globalThis.webcodeWorkbench;
    void commands.executeCommand("webcode.importLocalFolder", URI.from({ scheme: "vscode-remote", authority: "webpod+files-check", path: "/workspace/copy" }));
  });
  await (await chooser).setFiles(join(local, "picked"));
  const copied = await page.evaluate(async () => {
    const pod = await globalThis.webcodePod;
    for (let i = 0; i < 120; i++) {
      const text = await pod.fs.readFile("/workspace/copy/picked/src/b.txt").then((b) => new TextDecoder().decode(b), () => null);
      if (text) return text;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  });
  check("Import Local Folder copies the folder", copied === "b", String(copied));
  rmSync(local, { recursive: true, force: true });
} finally {
  await browser.close();
  await server?.stop();
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
