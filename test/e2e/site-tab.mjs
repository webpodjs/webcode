#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// WebCode's tab on a site's pod, in the site's partition (docs/embedding.md, "Sites apart"): a site's page boots a pod
// of its own and opens WebCode on it with openOnPod(), which takes the tab on to the site's partition origin
// (http://<key>.localhost:<port> under vite preview). There, an extension the site gives (a VSIX with a browser entry
// only) installs and runs in the web worker extension host; its webview loads, framed by the tab alone (the frames'
// name is checked as deploy/cdn's Worker checks it: web/vite.config.ts, "framing"), and a frame of that name for
// another parent is a 404; no frame of the execution origin loads in the tab; a server of the site's pod shows in the
// Simple Browser and in the preview tab (preview.html of the partition). Previews are on WebPod's preview origins
// (webpodsandbox.top): the test needs the network.
// The site's page is http://127.0.0.1:<port> (its WebPod SDK from web/node_modules), WebCode http://localhost:<port>:
// the partitions are names under localhost. Serves dist/web with vite preview (serve.mjs).
// Against a deployment (--url, or WEBCODE_URL: https://staging.webpod.top, https://code.webpod.top), after a deploy: the
// site's page is https://site-tab-check.example (answered by the test), its pod on WebPod's execution origin
// (webpodexec.top), and the partition the deployment's (https://<key>-code-staging.webpodapps.top, ...).
//
//   node test/e2e/site-tab.mjs [--url <WebCode>] [--executable <chromium>] [--ignore-https-errors]
import { createHash } from "node:crypto";
import { get } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crc32 } from "node:zlib";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";

// --ignore-https-errors: behind a TLS intercepting proxy (the preview origins' service workers, too).
const { values: opt } = parseArgs({ options: { url: { type: "string", default: process.env.WEBCODE_URL }, executable: { type: "string" }, "ignore-https-errors": { type: "boolean", default: false } } });
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEBPOD_SDK = join(ROOT, "web", "node_modules", "@webpodjs", "sdk", "dist");
const WEBPOD_VERSION = JSON.parse(readFileSync(join(ROOT, "web", "webpod.json"), "utf8")).version;

const failures = [];
const check = (name, ok, detail = "") => {
  console.log((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
  if (!ok) failures.push(name);
};

const PORT = 8150;
const PREVIEW_PORT = 5176;
const TEXT = "site tab preview check";
const DEPLOYED = !!opt.url;
const APP = DEPLOYED ? new URL(opt.url).origin : "http://localhost:" + PORT;
const SITE = DEPLOYED ? "https://site-tab-check.example" : "http://127.0.0.1:" + PORT;
// The execution origin of the site's page: WebPod's, or the Vite plugin's (the other loopback name, two ports up).
const EXEC = DEPLOYED ? "https://webpodexec.top" : "http://localhost:" + (PORT + 2);
const EXEC_SITE = new URL(EXEC).hostname;
const KEY = createHash("sha256").update(SITE).digest("hex").slice(0, 16);
// The site's partition: the origin the tab goes on to (the deployment's, with KEY in its host).
let PARTITION = DEPLOYED ? "" : "http://" + KEY + ".localhost:" + PORT;

/** A zip of `files` (stored, not compressed): a VSIX. */
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const path = Buffer.from(name);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, path, data);
    central.push(entry, path);
    offset += header.length + path.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

// The site's extension: a browser entry only (no main), so it runs in the web worker extension host. Once active it
// writes where it runs into the project, opens a webview, and writes what the webview posts back.
const EXTENSION = {
  name: "site-check",
  displayName: "Site Check",
  publisher: "webcode-test",
  version: "0.0.1",
  engines: { vscode: "^1.80.0" },
  browser: "./ext.js",
  activationEvents: ["onStartupFinished"],
  capabilities: { untrustedWorkspaces: { supported: true }, virtualWorkspaces: true },
};
const EXT_JS = `const vscode = require("vscode");
exports.activate = async () => {
  const folder = vscode.workspace.workspaceFolders[0].uri;
  const write = (name, text) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, name), new TextEncoder().encode(text));
  await write("activated.txt", (typeof process === "undefined" && typeof importScripts === "function" ? "web worker" : "not a web worker") + " " + self.location.origin);
  const panel = vscode.window.createWebviewPanel("siteCheck", "Site Check", vscode.ViewColumn.One, { enableScripts: true });
  panel.webview.onDidReceiveMessage((m) => write("webview.txt", String(m)));
  panel.webview.html = '<!doctype html><meta charset="utf-8"><body><h1 id="site-check">site check</h1><script>acquireVsCodeApi().postMessage("webview " + location.origin)</script>';
};
`;
const VSIX = zip({
  "[Content_Types].xml": '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>',
  "extension.vsixmanifest": '<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="site-check" Version="0.0.1" Publisher="webcode-test"/><DisplayName>Site Check</DisplayName><Description xml:space="preserve">A check.</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.80.0"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="web"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>',
  "extension/package.json": JSON.stringify(EXTENSION, null, 2),
  "extension/ext.js": EXT_JS,
});

// The site's page: isolated for its pod with Document-Isolation-Policy (Chromium), which keeps its opener for the tab.
const SITE_HTML = `<!doctype html><meta charset="utf-8"><title>site</title><button id="open">Open in WebCode</button>
<script type="module">
import { Pod } from "/__webpod/index.js";
import * as webcode from "${APP}/embed/sdk.js";
window.booted = (async () => {
  // A host-only pod (no Linux: quicker), its Workers from the execution origin, as the Vite plugin's bootPod boots one.
  const exec = "${EXEC}/webpod/v${WEBPOD_VERSION}/";
  const { image, ...options } = webcode.podOptions({ origin: "${APP}" });
  const pod = await Pod.boot({
    ...options,
    persist: "site-tab-check",
    guest: false,
    isolation: "require",
    executionOrigin: exec + "sdk/exec-frame.html",
    engine: { fs: { url: exec + "fs-worker/worker.js", init: { podId: "site-tab-check", imageUrl: null, workspace: { localPaths: [] }, shares: ["webpod-home", "webpod-tmp", "webpod-tools"] } }, net: { url: exec + "net-worker/worker.js" } },
    hostExec: { workerUrl: exec + "host-exec/worker.js", tree: exec + "host-exec/tree.bin", node: true },
  });
  await pod.fs.mkdir("/workspace/app", { recursive: true });
  await pod.fs.writeFile("/workspace/app/README.md", "# A site's project\\n");
  window.pod = pod;
  return "booted";
})().catch((e) => "error: " + (e.code ?? "") + " " + e.message);
window.webcode = webcode;
</script>`;

/**
 * The status and headers of a GET of `url`: a deployment's, or from the server on 127.0.0.1 (Node does not resolve
 * names under localhost).
 */
const fetchHead = (url) => DEPLOYED ? fetch(url, { redirect: "manual" }).then((r) => ({ status: r.status, headers: Object.fromEntries(r.headers) })) : new Promise((resolve, reject) => {
  const u = new URL(url);
  get({ host: "127.0.0.1", port: u.port, path: u.pathname + u.search, headers: { Host: u.host } }, (res) => {
    res.resume();
    resolve({ status: res.statusCode, headers: res.headers });
  }).on("error", reject);
});

const TYPES = { ".js": "text/javascript", ".html": "text/html", ".json": "application/json", ".wasm": "application/wasm" };

const server = DEPLOYED ? undefined : await servePreview(PORT);
if (DEPLOYED) console.log("WebCode at " + APP + ", the site " + SITE + " (key " + KEY + ")");
const browser = await chromium.launch({ executablePath: opt.executable, args: ["--disable-features=LocalNetworkAccessChecks", ...(opt["ignore-https-errors"] ? ["--ignore-certificate-errors"] : [])] });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ignoreHTTPSErrors: opt["ignore-https-errors"] });
  await context.route(SITE + "/__site.html", (route) => route.fulfill({ status: 200, headers: { "Content-Type": "text/html", "Document-Isolation-Policy": "isolate-and-require-corp" }, body: SITE_HTML }));
  await context.route(SITE + "/__webpod/**", (route) => {
    const rel = normalize(new URL(route.request().url()).pathname.slice("/__webpod/".length));
    if (rel.startsWith("..")) return route.fulfill({ status: 404 });
    try {
      route.fulfill({ status: 200, headers: { "Content-Type": TYPES[extname(rel)] ?? "application/octet-stream", "Cross-Origin-Resource-Policy": "same-origin" }, body: readFileSync(join(WEBPOD_SDK, rel)) });
    } catch {
      route.fulfill({ status: 404 });
    }
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("[site] " + e.message));
  await page.goto(SITE + "/__site.html", { waitUntil: "load" });
  const booted = await page.evaluate(() => window.booted);
  check("the site's page boots its pod", booted === "booted", booted);
  // A server of the site's pod (a host node process), for the preview.
  await page.evaluate(async ({ port, text }) => {
    const p = window.pod.spawn("node", ["-e", `require("http").createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<h1 id=webcode-check>${text}</h1>"); }).listen(${port}, () => console.log("up"))`], { cwd: "/workspace/app" });
    await p.stdout.getReader().read();
  }, { port: PREVIEW_PORT, text: TEXT });

  // openOnPod(), on a click: WebCode's attach page, then the site's partition's.
  await page.evaluate(({ app, vsix }) => {
    document.getElementById("open").onclick = () => {
      window.opened = window.webcode.openOnPod({ folder: "/workspace/app" }, window.pod, { origin: app, extensions: [{ vsix: Uint8Array.from(atob(vsix), (c) => c.charCodeAt(0)) }] }).then(() => "attached", (e) => "error: " + (e.code ?? "") + " " + e.message);
    };
  }, { app: APP, vsix: VSIX.toString("base64") });
  const popup = context.waitForEvent("page", { timeout: 30000 });
  await page.click("#open");
  const tab = await popup;
  const blocked = [];
  tab.on("console", (m) => { if (/Content Security Policy|frame-ancestors|Refused to frame/i.test(m.text())) blocked.push(m.text()); });
  tab.on("pageerror", (e) => console.log("[tab] " + e.message));
  const execRequests = [];
  // (a deployment's: webpodexec.top and the names under it; the Vite plugin's: its port of the other loopback name)
  const isExec = (url) => {
    if (!DEPLOYED) return url.startsWith(EXEC + "/");
    const host = new URL(url).hostname;
    return host === EXEC_SITE || host.endsWith("." + EXEC_SITE);
  };
  tab.on("request", (r) => { if (/^https?:/.test(r.url()) && isExec(r.url())) execRequests.push(r.url()); });
  await tab.waitForURL((u) => u.pathname === "/embed/attach.html" && u.hostname.includes(KEY), { timeout: 30000 }).catch(() => {});
  if (DEPLOYED) PARTITION = new URL(tab.url()).origin;
  check("the tab goes on to the site's partition", tab.url().startsWith(PARTITION + "/embed/attach.html") && new URL(tab.url()).hostname.includes(KEY), tab.url());
  const ask = tab.locator("button", { hasText: "Open" }).first();
  if (await ask.waitFor({ timeout: 30000 }).then(() => true, () => false)) await ask.click();
  await tab.waitForSelector(".monaco-workbench", { timeout: 120000 });
  const attached = await page.evaluate(() => window.opened);
  check("openOnPod() resolves once WebCode has attached", attached === "attached", attached);

  // The site's extension: VS Code asks to trust its publisher, then installs it; it runs in the web worker host.
  const waitFile = async (name, seconds) => {
    for (let i = 0; i < seconds; i++) {
      const text = await page.evaluate((path) => window.pod.fs.readFile(path, "utf8").catch(() => null), "/workspace/app/" + name);
      if (text !== null) return text;
      const trust = tab.locator(".monaco-dialog-box button", { hasText: /Trust Publisher/ }).first();
      if (await trust.isVisible().catch(() => false)) await trust.click().catch(() => {});
      await tab.waitForTimeout(1000);
    }
    return null;
  };
  const activated = await waitFile("activated.txt", 120);
  const frameHost = (path) => tab.frames().map((f) => f.url()).find((u) => u.includes(path));
  const hostFrame = frameHost("/webWorkerExtensionHostIframe.html");
  check("the site's browser extension installs and activates in the web worker extension host", !!activated && activated.startsWith("web worker"), String(activated));
  check("the extension host's frame is named after the partition", !!hostFrame && /^https?:\/\/v--[0-9a-v]{52}\./.test(hostFrame) && new URL(hostFrame).searchParams.get("parentOrigin") === PARTITION, String(hostFrame));

  // Its webview: loaded, framed by the partition alone; the same frame named for another parent is a 404.
  const posted = await waitFile("webview.txt", 60);
  const webview = frameHost("/webview/browser/pre/index.html");
  check("the extension's webview loads in the tab and talks to the extension", !!posted && posted.startsWith("webview "), String(posted));
  if (webview) {
    const answer = await fetchHead(webview);
    check("the webview's document: framed by the partition alone", answer.status === 200 && (answer.headers["content-security-policy"] ?? "").endsWith("frame-ancestors " + PARTITION), answer.status + " " + answer.headers["content-security-policy"]);
    const other = new URL(webview);
    other.hostname = other.hostname.replace(/^[^.]+/, "0".repeat(52));
    check("a webview named for another parent: 404", (await fetchHead(other.href)).status === 404);
  } else check("the webview's frame", false, "none in the tab");

  // Previews: the server's port forwarded in the tab, in the Simple Browser, then in the partition's preview tab.
  const palette = async (command) => {
    // (not the editor's part: the extension's webview is over it)
    await tab.locator(".part.sidebar").first().click();
    await tab.keyboard.press("F1");
    await tab.waitForSelector(".quick-input-widget .quick-input-box input", { timeout: 30000 });
    await tab.keyboard.type(command);
    await tab.waitForTimeout(1000);
    await tab.keyboard.press("Enter");
  };
  await palette("Ports: Focus on Ports View");
  await tab.locator(".monaco-button", { hasText: "Forward a Port" }).first().click({ timeout: 30000 }).catch((e) => console.log("Forward a Port: " + e.message));
  // (the Ports view's own input, in its table)
  const input = tab.locator('input[placeholder^="Port number"]').first();
  await input.fill(String(PREVIEW_PORT), { timeout: 30000 }).catch((e) => console.log("the port's input: " + e.message));
  await input.press("Enter").catch(() => {});
  const row = tab.locator(".monaco-table-tr", { hasText: String(PREVIEW_PORT) }).first();
  await row.waitFor({ state: "visible", timeout: 60000 }).catch(async () => console.log("no row of the port; notifications: " + (await tab.locator(".notifications-toasts").innerText().catch(() => ""))));
  const menu = async (label) => {
    await row.click({ button: "right" });
    const item = tab.locator(".context-view .action-label", { hasText: label }).first();
    await item.waitFor({ state: "visible", timeout: 10000 });
    await tab.waitForTimeout(300);
    await item.click();
  };
  await menu("Preview in Editor").catch((e) => console.log("Preview in Editor: " + e.message));
  let shown;
  for (let i = 0; i < 60 && !shown; i++) {
    for (const f of tab.frames()) {
      if ((await f.evaluate(() => document.getElementById("webcode-check")?.textContent).catch(() => null)) === TEXT) shown = f.url();
    }
    if (!shown) await tab.waitForTimeout(500);
  }
  check("a server of the site's pod shows in the Simple Browser", !!shown && /^https:\/\/[^/]+\.webpodsandbox\.top\//.test(shown), String(shown));
  const previewTab = context.waitForEvent("page", { timeout: 30000 }).catch(() => undefined);
  await tab.keyboard.press("Escape");
  await menu("Open in Browser").catch((e) => console.log("Open in Browser: " + e.message));
  const opened = await previewTab;
  const tabText = opened ? await opened.frameLocator("#preview").locator("#webcode-check").textContent({ timeout: 30000 }).catch(() => null) : null;
  check("Open in Browser: the partition's preview tab shows it", tabText === TEXT && !!opened && opened.url().startsWith(PARTITION + "/preview.html"), opened ? opened.url() : "no tab");

  check("no frame of the execution origin in the tab", !execRequests.length && !tab.frames().some((f) => /^https?:/.test(f.url()) && isExec(f.url())), execRequests.slice(0, 3).join(" "));
  check("nothing in the tab blocked by its frame policy", !blocked.length, blocked.slice(0, 3).join(" | "));
  if (failures.length) await tab.screenshot({ path: "site-tab-failure.png" }).catch(() => {});
} finally {
  await browser.close();
  await server?.stop();
}
if (failures.length) {
  console.error(failures.length + " failed: " + failures.join(", "));
  process.exit(1);
}
