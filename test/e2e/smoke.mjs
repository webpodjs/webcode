#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// End-to-end smoke test of a build (dist/): serves it with vite preview, opens it in a browser and checks
// the editor end to end, recording when each part of the startup is ready.
//
//   node test/e2e/smoke.mjs [--browser chromium|webkit] [--out smoke-results.json] [--no-serve] [--url <page>] [--ca <pem>...]
//
// --ca: a CA certificate (PEM) Chromium trusts, by its public key (--ignore-certificate-errors-spki-list), as a TLS
// intercepting proxy's: unlike ignoreHTTPSErrors, the responses then go into the HTTP cache, and the timings are
// not those of a page that downloads its scripts again.
//
// Two loads of the page: cold (empty browser profile) and warm (the same profile, a reload). On the cold one /workspace
// opens in Restricted Mode, and the test trusts it in the Workspace Trust editor; the warm one keeps that. Between them
// the test installs a probe extension with a Node entry only into the pod and adds files to the workspace.
// Checks, on the warm load: the explorer lists /workspace, the remote connection is up, the Node extension
// host is not started before a Node extension needs it and starts when one does, a terminal runs a command,
// search finds a file's text, a Node program stops on a debugger statement, still stops 30 s later (WebPod 0.4.0
// closed idle connections between host processes and the guest after 10 s) and runs on to its end, and so does it in a
// JavaScript Debug Terminal; on a phone's screen
// (another browser, emulating one), the narrow layout: the side bar in the editor area's place, and back; a pod's storage as WebPod can
// report it (kept only in memory, not confirmed). Then a third load, with ?repo=: the repository's folder opens in Restricted Mode and
// the clone's files come into the explorer (/workspace, its parent, is trusted by then); trusted, it stays so over a reload. A fourth
// load, of a repository folder: git starts on its own (its branch in the status bar) and the Source Control view lists the
// change. Timings are milliseconds from the navigation's start, in the page.
import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, devices, webkit } from "playwright";
import { restricted, trustFolder } from "./trust.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values: opt } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    out: { type: "string", default: "smoke-results.json" },
    serve: { type: "boolean", default: true },
    url: { type: "string", default: "http://127.0.0.1:8080/" },
    timeout: { type: "string", default: "180" },
    // The whole test: past it, the results so far are written and the test fails.
    total: { type: "string", default: "600" },
    // WebPod's whole log (?podLog), kept per load and written out when a load fails. Default: in WebKit.
    "pod-log": { type: "boolean" },
    ca: { type: "string", multiple: true, default: [] },
  },
  allowNegative: true,
});
const TIMEOUT = Number(opt.timeout) * 1000;
const POD = "smoke";
const MARKS = ["workbench", "podReady", "serverListening", "remoteConnected", "explorer", "nodeExtension"];

// What the page logs, and the DOM, as marks in the page's own clock.
const MARKER = () => {
  const marks = (globalThis.__smoke = { marks: {}, log: [], podLog: [] });
  const mark = (name) => { if (!(name in marks.marks)) marks.marks[name] = Math.round(performance.now()); };
  const rules = [
    [/^\[webcode\] pod .* ready/, "podReady"],
    [/^\[webcode\] server: .*listening on/, "serverListening"],
    [/Creating a socket \(renderer-Management.*was successful/, "remoteConnected"],
    [/Creating lazy extension host \(Remote\)/, "nodeExtensionHost"],
    [/WEBCODE-SMOKE-PROBE activated/, "nodeExtension"],
    // Failures the checks would only see as timeouts.
    [/The Web Worker Extension Host did not start/, "webWorkerHostStuck"],
    [/Extension host \(LocalWebWorker\) terminated unexpectedly/, "webWorkerHostCrashed"],
  ];
  for (const level of ["log", "info", "debug", "warn", "error"]) {
    const original = console[level];
    console[level] = function (...args) {
      const text = args.map((a) => (typeof a === "string" ? a : String(a))).join(" ");
      for (const [re, name] of rules) if (re.test(text)) mark(name);
      // Errors, and WebCode's own messages, for the results.
      if ((level === "error" || /\[webcode\]/.test(text)) && marks.log.length < 200) marks.log.push(Math.round(performance.now()) + " " + text.replace(/%c/g, "").slice(0, 300));
      if (/^\[webpod /.test(text) && marks.podLog.length < 5000) marks.podLog.push(Math.round(performance.now()) + " " + text.slice(0, 500));
      return original.apply(this, args);
    };
  }
  const check = () => {
    if (document.querySelector(".monaco-workbench .part.editor")) mark("workbench");
    // An entry of the workspace folder (the folder itself is the view's header).
    if (document.querySelector(".explorer-folders-view .monaco-list-row")) mark("explorer");
  };
  new MutationObserver(check).observe(document, { subtree: true, childList: true });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** page.evaluate, or undefined after ms: a page whose main thread is busy does not answer at all. */
function evaluateWithin(page, fn, arg, ms = 10000) {
  return Promise.race([page.evaluate(fn, arg).catch(() => undefined), sleep(ms).then(() => undefined)]);
}

async function waitFor(page, what, fn, timeout = TIMEOUT, arg = undefined) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await evaluateWithin(page, fn, arg);
    if (v) return v;
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
    await sleep(200);
  }
}

const marksOf = (page) => page.evaluate(() => ({
  ...globalThis.__smoke.marks,
  // VS Code's own startup marks.
  vscode: Object.fromEntries(performance.getEntriesByType("mark").filter((m) => m.name.startsWith("code/")).map((m) => [m.name, Math.round(m.startTime)])),
}));

async function load(page, url, until) {
  await page.goto(url);
  for (const name of until) await waitFor(page, name, (n) => n in globalThis.__smoke.marks, TIMEOUT, name);
  return marksOf(page);
}

// The probe: a Node-only extension (no browser entry) activated by opening an .ini file.
const PROBE_DIR = "/root/.webcode/extensions/webcode.smoke-probe-0.0.1";
const PROBE = {
  "package.json": JSON.stringify({ name: "smoke-probe", publisher: "webcode", version: "0.0.1", engines: { vscode: "^1.90.0" }, main: "extension.js", activationEvents: ["onLanguage:ini"], extensionKind: ["workspace"] }),
  "extension.js": "exports.activate = () => { console.log('WEBCODE-SMOKE-PROBE activated on node ' + process.version); require('fs').writeFileSync('/workspace/.smoke-probe', process.version); };\n",
};

async function setUp(page) {
  await page.evaluate(async ({ dir, files }) => {
    const pod = await globalThis.webcodePod;
    await pod.fs.mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) await pod.fs.writeFile(dir + "/" + name, text);
    await pod.fs.writeFile("/root/.webcode/extensions/extensions.json", JSON.stringify([{ identifier: { id: "webcode.smoke-probe" }, version: "0.0.1", location: { $mid: 1, scheme: "file", path: dir }, relativeLocation: "webcode.smoke-probe-0.0.1", metadata: { installedTimestamp: Date.now(), source: "vsix" } }]));
    await pod.fs.mkdir("/workspace/.vscode", { recursive: true });
    // The DOM renderer, whose rows the test reads.
    await pod.fs.writeFile("/workspace/.vscode/settings.json", JSON.stringify({ "terminal.integrated.gpuAcceleration": "off", "workbench.startupEditor": "none" }));
    await pod.fs.writeFile("/workspace/probe.ini", "[smoke]\nkey = value\n");
    await pod.fs.writeFile("/workspace/search-me.txt", "a line\nthe needle-5c1d is here\nanother line\n");
    // (where it runs: a host process has globalThis[Symbol.for("webpod.host")])
    await pod.fs.writeFile("/workspace/debug-me.js", "const answer = 41 + 1;\ndebugger;\nconsole.log('debugged-' + answer + (globalThis[Symbol.for('webpod.host')] ? ' on the host' : ' in the guest'));\n");
    await pod.fs.writeFile("/workspace/.vscode/launch.json", JSON.stringify({ version: "0.2.0", configurations: [{ type: "node", request: "launch", name: "debug-me", program: "${workspaceFolder}/debug-me.js" }] }));
  }, { dir: PROBE_DIR, files: PROBE });
}

async function openInExplorer(page, name) {
  await page.locator(".explorer-folders-view .monaco-list-row", { hasText: name }).first().dblclick({ timeout: 30000 });
}

async function checkTerminal(page) {
  await page.locator(".monaco-workbench .part.editor").first().click();
  await page.keyboard.press("Control+Backquote");
  await waitFor(page, "a terminal", () => !!document.querySelector(".terminal-wrapper .xterm-rows"), 60000);
  // The shell's prompt first.
  await waitFor(page, "the shell's prompt", () => (document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").trim().length > 0, 60000);
  await page.locator(".terminal-wrapper .xterm").first().click();
  // The keys go to the terminal once it has the focus: in WebKit it took it after the first keys had gone (the shell
  // got "ke-$((6*7))" of "echo smoke-$((6*7))").
  await waitFor(page, "the terminal's focus", () => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false, 10000);
  // What the terminal shows, for a failure's message: whether the keys reached the shell (its echo) or the output
  // did not come.
  const screen = () => evaluateWithin(page, () => (document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(-300));
  const withScreen = async (promise) => {
    try {
      return await promise;
    } catch (e) {
      throw new Error(e.message + " (the terminal: " + JSON.stringify(await screen().catch(() => null)) + ", focus: " + (await evaluateWithin(page, () => document.activeElement?.className ?? "").catch(() => "?")) + ")");
    }
  };
  await page.keyboard.type("echo smoke-$((6*7))");
  await withScreen(waitFor(page, "the typed command's echo", () => (document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").replace(/\s+/g, " ").includes("echo smoke-$((6*7))"), 30000));
  await page.keyboard.press("Enter");
  await withScreen(waitFor(page, "the command's output", () => /smoke-42/.test(document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? ""), 60000));
}

async function checkSearch(page) {
  await page.locator(".monaco-workbench .part.editor").first().click();
  await page.keyboard.press("Control+Shift+F");
  const searchInput = () => !!document.querySelector(".search-view .search-widget textarea, .search-view .search-widget input");
  // WebKit may give the shortcut to the page: the activity bar's search view instead.
  await waitFor(page, "the search view", searchInput, 5000).catch(async () => {
    await page.locator(".activitybar .codicon-search-view-icon").first().click();
    await waitFor(page, "the search view", searchInput, 25000);
    await page.locator(".search-view .search-widget textarea, .search-view .search-widget input").first().click();
  });
  await page.keyboard.type("needle-5c1d");
  await page.keyboard.press("Enter");
  return waitFor(page, "a search result", () => {
    const rows = [...document.querySelectorAll(".search-view .results .monaco-list-row")].map((r) => r.textContent);
    return rows.some((t) => t.includes("search-me.txt")) && rows.length;
  }, 60000);
}

// F5 on debug-me.js (launch.json's debug-me): js-debug in the Node extension host, the program a host process too, on
// WebPod's host inspector, started with js-debug's bootloader (docs/debugging.md).
const DEBUG_HOLD_MS = 30000;

async function checkDebug(page) {
  // Not awaited in the page: the start command's promise lasts as long as the session starts.
  const command = (id) => page.evaluate((id) => { void globalThis.webcodeWorkbench.commands.executeCommand(id); }, id);
  // The editor's line of the top stack frame (the Run and Debug view need not be the one shown).
  const pausedOnDebugger = () => !!document.querySelector(".monaco-editor .debug-top-stack-frame-line");
  let t = Date.now();
  await command("workbench.action.debug.start");
  await waitFor(page, "the stop on the debugger statement", pausedOnDebugger, 120000);
  const pausedMs = Date.now() - t;
  await sleep(DEBUG_HOLD_MS);
  if (!(await page.evaluate(pausedOnDebugger))) throw new Error("the session did not stay paused for " + DEBUG_HOLD_MS + " ms");
  t = Date.now();
  await command("workbench.action.debug.continue");
  await waitFor(page, "the program's output after Continue", () => /debugged-42/.test(document.querySelector(".repl")?.textContent ?? ""), 60000);
  if (!(await page.evaluate(() => /debugged-42 on the host/.test(document.querySelector(".repl")?.textContent ?? "")))) throw new Error("the program did not run on the host: " + (await page.evaluate(() => (document.querySelector(".repl")?.textContent ?? "").slice(-200))));
  return { pausedMs, continuedMs: Date.now() - t };
}

// A JavaScript Debug Terminal (js-debug's bootloader in the terminal's environment): node debug-me.js there stops on
// its debugger statement and runs on to its end once continued, its output in the terminal.
async function checkDebugTerminal(page) {
  const command = (id, ...args) => page.evaluate(([id, args]) => { void globalThis.webcodeWorkbench.commands.executeCommand(id, ...args); }, [id, args]);
  const pausedOnDebugger = () => !!document.querySelector(".monaco-editor .debug-top-stack-frame-line");
  let t = Date.now();
  await command("extension.js-debug.createDebuggerTerminal", "node debug-me.js");
  await waitFor(page, "the stop on the debugger statement in the JavaScript Debug Terminal", pausedOnDebugger, 120000);
  const pausedMs = Date.now() - t;
  t = Date.now();
  await command("workbench.action.debug.continue");
  await waitFor(page, "the program's output in the terminal", () => [...document.querySelectorAll(".terminal-wrapper .xterm-rows")].some((e) => /debugged-42/.test(e.textContent ?? "")), 60000);
  // (where node ran: a terminal's shell in the guest hands it to the host with an image of WebPod 0.6.0 or later)
  const where = await page.evaluate(() => /debugged-42 on the host/.test([...document.querySelectorAll(".terminal-wrapper .xterm-rows")].map((e) => e.textContent).join(" ")) ? "host" : "guest");
  return { pausedMs, continuedMs: Date.now() - t, where };
}

// The narrow layout (contrib/webcode/browser/narrowLayout.ts) on an emulated phone, in a browser of its own: the editor
// area alone, the side bar in its place (Explorer), the editor area back when a file opens.
async function checkPhone(type) {
  const phone = await type.launch({ timeout: 120000 });
  try {
    const page = await (await phone.newContext({ ...devices["iPhone 15"] })).newPage();
    await page.goto(opt.url + "?pod=" + POD + "-phone&e2e");
    await waitFor(page, "the pod", () => !!globalThis.webcodePod, TIMEOUT);
    // An iPhone: the page takes it for iOS, where it boots the pods in the execution origin on WebCode's own site
    // when the build has one (web/src/execOrigin.ts; this build has none).
    const execution = await page.evaluate(() => globalThis.webcodeExecution);
    if (!execution?.appleMobile) throw new Error("the iPhone is not taken for iOS: " + JSON.stringify(execution));
    await page.evaluate(async () => (await globalThis.webcodePod).fs.writeFile("/workspace/phone.txt", "on a phone\n"));
    const widths = () => page.evaluate(() => {
      const width = (part) => Math.round(document.querySelector(".monaco-workbench .part." + part)?.getBoundingClientRect().width ?? 0);
      return { window: innerWidth, sidebar: width("sidebar"), editor: width("editor") };
    });
    await waitFor(page, "the narrow layout, the editor area alone", () => !!document.querySelector(".monaco-workbench.webcode-narrow.nosidebar .part.editor"), TIMEOUT);
    // The start page opens once the window is restored (a new pod): an editor that opens gives it the side bar's place, so
    // the Explorer is opened after it.
    await waitFor(page, "the start page", () => !!document.querySelector(".webcode-welcome"), 30000).catch(() => {});
    const start = await widths();
    await page.locator(".activitybar .codicon-explorer-view-icon").first().tap();
    await waitFor(page, "the side bar in the editor area's place", () => !!document.querySelector(".monaco-workbench.webcode-narrow.nomaineditorarea .part.sidebar"), 30000);
    const explorer = await widths();
    if (explorer.editor !== 0 || explorer.sidebar < explorer.window / 2) throw new Error("the side bar is not in the editor area's place: " + JSON.stringify(explorer));
    // The explorer lays itself out again once the side bar has the editor area's place: the row is tapped once a finger
    // on its middle would land on it, not on the section's header above it while the list is still moving.
    const hit = () => {
      const row = [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].find((r) => r.textContent.trim() === "phone.txt");
      if (!row) return "no row";
      const box = row.getBoundingClientRect();
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return at && row.contains(at) ? "" : "covered by " + (at ? at.tagName.toLowerCase() + "." + [...at.classList].join(".") : "nothing");
    };
    let covered = "";
    for (const deadline = Date.now() + 30000; (covered = await page.evaluate(hit)) && Date.now() < deadline; ) await sleep(200);
    if (covered) throw new Error("phone.txt in the explorer cannot be tapped: " + covered);
    await page.locator(".explorer-folders-view .monaco-list-row", { hasText: "phone.txt" }).first().tap({ timeout: 30000 });
    await waitFor(page, "the editor area back", () => !!document.querySelector(".monaco-workbench.webcode-narrow.nosidebar:not(.nomaineditorarea) .part.editor .monaco-editor"), 30000);
    return { start, explorer, file: await widths() };
  } finally {
    await phone.close();
  }
}

// The pod's storage as WebPod can report it (web/src/podStorage.ts), set by the page's init script (globalThis.webcodeTest,
// which a link cannot set), in a page of its own: a tab whose /workspace is kept only in memory says so (a status bar
// entry, a notification with Download as Zip); a pod whose storage WebPod could not confirm (EIO) is not opened, and the
// page says that nothing was deleted, with Try again.
// A pod of each check's own: a page just closed may still hold its pod's lock (one tab per pod), and the next page would
// offer to take the pod over.
async function checkStorage(context, pod, test, check) {
  const page = await context.newPage();
  try {
    await page.addInitScript((t) => { globalThis.webcodeTest = t; }, test);
    await page.goto(opt.url + "?pod=" + pod + "&e2e");
    return await check(page);
  } finally {
    await page.close();
  }
}

const storageNotice = (page) => waitFor(page, "the notice that /workspace is not saved", () => {
  const status = document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? "";
  const notification = [...document.querySelectorAll(".notification-list-item")].map((n) => n.textContent).join(" ");
  return /\/workspace not saved/.test(status) && /This tab's \/workspace is not saved: the browser gives this page no file storage/.test(notification) && /Download \/workspace as Zip/.test(notification);
}, TIMEOUT);

// A pod whose storage the browser deleted since a boot found it (WebPod's lost): a notification says so, and no status bar
// entry (what this boot writes is kept).
const storageDeleted = (page) => waitFor(page, "the notice that the browser deleted the pod's files", () => {
  const status = document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? "";
  const notification = [...document.querySelectorAll(".notification-list-item")].map((n) => n.textContent).join(" ");
  return /The browser deleted this pod's files \(last opened .*ago\)/.test(notification) && !/not saved/.test(status);
}, TIMEOUT);

const storageError = (page) => waitFor(page, "the page that the pod's storage could not be opened", () => {
  const text = document.querySelector(".webcode-storage-error")?.textContent ?? "";
  return /could not open this pod's storage/.test(text) && /Nothing was deleted/.test(text) && /Try again/.test(text) && !/Open a new pod/.test(text);
}, TIMEOUT);

// A pod whose metadata log cannot be read (EUCLEAN): no try opens it; a new pod does, and this one stays.
const unreadablePod = async (page) => {
  await waitFor(page, "the page that the pod cannot be opened", () => {
    const text = document.querySelector(".webcode-storage-error")?.textContent ?? "";
    return /This pod cannot be opened/.test(text) && /nothing in it was changed or deleted/.test(text) && /Do not clear the browser's data/.test(text) && /Open a new pod/.test(text);
  }, TIMEOUT);
  await page.locator(".webcode-storage-error button", { hasText: "Open a new pod" }).click();
  await waitFor(page, "a new pod's page", (old) => {
    const pod = new URL(location.href).searchParams.get("pod");
    return !!pod && pod !== old && pod.startsWith(old + "-");
  }, 30000, POD + "-unreadable");
};

// ?repo= of a small public repository (through the preview's /_proxy): the page opens its folder (?folder=), the
// workbench clones it there, under Workspace Trust.
const REPO = { query: "repo=github.com/octocat/Hello-World", folder: "/workspace/Hello-World", file: "README" };

async function checkOpenFromUrl(page) {
  await page.goto(opt.url + "?pod=" + POD + "&e2e&" + REPO.query);
  await waitFor(page, "the folder's URL", (folder) => new URL(location.href).searchParams.get("folder") === folder, 60000, REPO.folder);
  await waitFor(page, "Restricted Mode", () => /Restricted Mode/.test(document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? ""), 60000);
  await waitFor(page, "the clone in the explorer", (file) => [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].some((r) => r.textContent.trim() === file), 120000, REPO.file);
  // Restricted Mode although /workspace, its parent, is trusted (the cold load trusted it); trusted on its own, it stays
  // so over a reload.
  await trustFolder(page);
  await page.reload();
  await waitFor(page, "the folder after the reload", (file) => [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].some((r) => r.textContent.trim() === file), 120000, REPO.file);
  // The workbench works out the folder's trust once the pod's remote connection is up, after the explorer has its
  // files: Restricted Mode until then.
  await waitFor(page, REPO.folder + " out of Restricted Mode after the reload (still in it)", () => !/Restricted Mode/.test(document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? ""), 60000);
}

// A repository folder (under /workspace, trusted), loaded: the git extension starts in the pod's Node extension host
// on its own (contrib/webcode/browser/webcodeGit.ts): its branch in the status bar (a desktop's, not a constrained
// device's), and the Source Control view lists its change, not "Scanning folder for Git repositories..." for good.
const SCM_REPO = "/workspace/scm-repo";

async function checkSourceControl(page) {
  await page.evaluate(async (dir) => {
    const pod = await globalThis.webcodePod;
    // A repository as git init leaves it, without git.
    for (const d of ["objects/info", "objects/pack", "refs/heads", "refs/tags"]) await pod.fs.mkdir(dir + "/.git/" + d, { recursive: true });
    await pod.fs.writeFile(dir + "/.git/HEAD", "ref: refs/heads/main\n");
    await pod.fs.writeFile(dir + "/.git/config", "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n");
    await pod.fs.writeFile(dir + "/hello.txt", "hello\n");
  }, SCM_REPO);
  await sleep(2000);
  await page.goto(opt.url + "?pod=" + POD + "&e2e&folder=" + encodeURIComponent(SCM_REPO));
  await waitFor(page, "the repository's folder", () => [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].some((r) => r.textContent.trim() === "hello.txt"), 120000);
  await waitFor(page, "the repository's branch in the status bar (the git extension started on its own)", () => /\bmain\b/.test(document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? ""), 120000);
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("workbench.view.scm"));
  await waitFor(page, "the repository's change in the Source Control view", () => [...document.querySelectorAll(".scm-view .monaco-list-row")].some((r) => /hello\.txt/.test(r.textContent)), 60000);
}

let result = { checks: {} };
let failed = false;

/** promise, or an error after ms: the browser's start has no time limit of its own past its launch. */
function within(promise, ms, what) {
  return Promise.race([promise, sleep(ms).then(() => { throw new Error(what + " took more than " + ms / 1000 + " s"); })]);
}

async function main() {
  let server, page, browser;
  // From the start: also a browser that does not start ends the test with its results.
  const timer = setTimeout(() => finish("the test took more than " + opt.total + " s"), Number(opt.total) * 1000);
  timer.unref?.();
  if (opt.serve) {
    // vite itself (not through npx, whose kill would leave it running).
    server = spawn(process.execPath, [join(ROOT, "web", "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", "8080", "--strictPort", "--bypass-lock", "--outDir", join(ROOT, "dist", "web")], {
      cwd: join(ROOT, "web"),
      env: { ...process.env, NO_COLOR: "1", WEBCODE_EXEC_OUT_DIR: join(ROOT, "dist", "exec"), WEBCODE_SERVER_PACK: join(ROOT, "dist", "server-pack") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    process.on("exit", () => server.kill());
    await new Promise((resolve, reject) => {
      // Colors (CI sets FORCE_COLOR) put escape sequences inside "Local:".
      server.stdout.on("data", (d) => { process.stderr.write(d); if (/Local:/.test(String(d).replace(/\x1b\[[0-9;]*m/g, ""))) resolve(); });
      server.on("exit", (code) => reject(new Error("vite preview exited " + code)));
    });
  }
  const type = opt.browser === "webkit" ? webkit : chromium;
  // Every certificate of each PEM file, by the SHA-256 of its public key.
  const spki = opt.ca.flatMap((file) => (readFileSync(file, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [])
    .map((pem) => createHash("sha256").update(new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" })).digest("base64")));
  // A profile on disk, as a user's: its HTTP cache and storage (the pod's OPFS) last from the cold load to the warm
  // one (WebKit's ephemeral contexts do not keep a pod's files over a reload).
  const profile = mkdtempSync(join(tmpdir(), "webcode-smoke-"));
  console.error("smoke: starting " + opt.browser);
  const context = await within(type.launchPersistentContext(profile, {
    viewport: { width: 1400, height: 900 },
    ...(spki.length && opt.browser !== "webkit" ? { args: ["--ignore-certificate-errors-spki-list=" + spki.join(",")] } : {}),
  }), 120000, "starting " + opt.browser);
  browser = { version: () => context.browser()?.version() ?? opt.browser, close: async () => { await context.close(); rmSync(profile, { recursive: true, force: true }); } };
  await within(context.addInitScript(MARKER), 30000, "the init script");
  page = context.pages()[0] ?? (await within(context.newPage(), 60000, "a new page"));
  console.error("smoke: " + opt.browser + " " + browser.version() + " started");
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 300)));
  if (process.env.SMOKE_VERBOSE) page.on("console", (m) => console.error("[page] " + m.text().replace(/%c/g, "").replace(/\s+/g, " ").slice(0, 300)));
  const podLog = opt["pod-log"] ?? opt.browser === "webkit";
  const url = opt.url + "?pod=" + POD + "&e2e" + (podLog ? "&podLog" : "");
  result = { ...result, browser: opt.browser, version: browser.version(), errors };
  try {
    result.manifest = JSON.parse(readFileSync(join(ROOT, "dist", "manifest.json"), "utf8"));
  } catch { /* no dist/manifest.json: --url elsewhere */ }
  // A check that needs the internet (network: true) is reported, but its failure does not fail the test: GitHub
  // or the proxy being slow is not WebCode's regression.
  const step = async (name, fn, { network = false } = {}) => {
    if (finishing) return;
    const t = Date.now();
    try {
      const value = await fn();
      result.checks[name] = { ok: true, ms: Date.now() - t, ...(value !== undefined && value !== true ? { value } : {}) };
    } catch (e) {
      if (!network) failed = true;
      const marks = (await evaluateWithin(page, () => globalThis.__smoke.marks)) ?? {};
      const why = ["webWorkerHostStuck", "webWorkerHostCrashed"].filter((m) => m in marks).map((m) => m + " at " + marks[m] + " ms");
      result.checks[name] = { ok: false, ms: Date.now() - t, error: e.message + (why.length ? " (" + why.join(", ") + ")" : ""), ...(network ? { network: true } : {}) };
      await Promise.race([page.screenshot({ path: "smoke-" + name + ".png" }).catch(() => {}), sleep(10000)]);
      if (podLog && /Load$/.test(name)) {
        // The load's WebPod log, and the pod's boot timeline if it got that far.
        const dump = await evaluateWithin(page, async () => {
          const pod = await Promise.race([globalThis.webcodePod, new Promise((r) => setTimeout(() => r(undefined), 2000))]).catch(() => undefined);
          return { podLog: globalThis.__smoke.podLog, timeline: pod?.backend?.timeline ?? null };
        }, undefined, 15000);
        if (dump) {
          const file = "smoke-podlog-" + opt.browser + "-" + name + ".txt";
          writeFileSync(file, dump.podLog.join("\n") + "\n\n--- pod.backend.timeline\n" + JSON.stringify(dump.timeline, null, 1) + "\n");
          console.error("smoke: " + name + ": WebPod's log in " + file + " (" + dump.podLog.length + " lines)");
        }
      }
    }
    console.error((result.checks[name].ok ? "ok   " : "FAIL ") + name + " (" + result.checks[name].ms + " ms)" + (result.checks[name].error ? ": " + result.checks[name].error : ""));
  };
  await step("coldLoad", async () => { result.cold = await load(page, url, ["workbench", "podReady", "serverListening", "explorer"]); });
  await step("restrictedMode", async () => { await waitFor(page, "Restricted Mode in the status bar", () => /Restricted Mode/.test(document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? ""), 60000); });
  await step("trust", () => trustFolder(page));
  await step("setUp", async () => { await waitFor(page, "the pod", () => !!globalThis.webcodePod, 30000); await setUp(page); });
  await step("warmLoad", async () => { result.warm = await load(page, url, ["workbench", "podReady", "serverListening", "remoteConnected", "explorer"]); });
  await step("trustKept", async () => { if (await restricted(page)) throw new Error("/workspace is in Restricted Mode again after the reload"); });
  // A desktop browser: the build's execution origin, on another site (web/src/execOrigin.ts; this build has no other).
  await step("executionOrigin", async () => {
    const execution = await page.evaluate(() => ({ choice: globalThis.webcodeExecution, sameSite: globalThis.webcodeExecSameSite === true }));
    if (!execution.choice || execution.choice.appleMobile || execution.choice.frame || execution.sameSite) throw new Error("not the build's execution origin: " + JSON.stringify(execution));
    // WebKit is Safari's engine: there the page would choose the execution origin on WebCode's own site (this build has none).
    if (execution.choice.webkit !== (opt.browser === "webkit")) throw new Error(opt.browser + " is " + (execution.choice.webkit ? "" : "not ") + "taken for WebKit");
  });
  await step("lazyNodeExtensionHost", async () => {
    await sleep(5000);
    const early = await page.evaluate(() => globalThis.__smoke.marks.nodeExtensionHost);
    if (early !== undefined) throw new Error("the Node extension host started before a Node extension needed it (at " + early + " ms)");
    await openInExplorer(page, "probe.ini");
    try {
      await waitFor(page, "the probe extension's activation", () => "nodeExtension" in globalThis.__smoke.marks, 90000);
    } catch (e) {
      // What the pod has of the probe, and whether its host started at all.
      const state = await evaluateWithin(page, async (dir) => {
        const pod = await globalThis.webcodePod;
        const read = (p) => pod.fs.readFile(p, "utf8").then((t) => t.length + " bytes", (err) => "missing (" + (err?.code ?? err?.message ?? err) + ")");
        return "extensions.json " + (await read("/root/.webcode/extensions/extensions.json")) + ", probe package.json " + (await read(dir + "/package.json")) + ", host " + ("nodeExtensionHost" in globalThis.__smoke.marks ? "started" : "not started");
      }, PROBE_DIR, 15000);
      throw new Error(e.message + (state ? " (" + state + ")" : ""));
    }
    result.warm = await marksOf(page);
  });
  await step("terminal", () => checkTerminal(page));
  await step("search", () => checkSearch(page));
  await step("debug", () => checkDebug(page));
  await step("debugTerminal", () => checkDebugTerminal(page));
  await step("phone", () => checkPhone(type));
  await step("storageNotice", () => checkStorage(context, POD + "-storage", { podStorage: { workspace: "no-opfs", data: "" } }, storageNotice));
  await step("storageDeleted", () => checkStorage(context, POD + "-deleted", { podStorage: { workspace: "", data: "", lost: { since: Date.now() - 9 * 86400000, seen: Date.now() - 8 * 86400000 } } }, storageDeleted));
  await step("storageError", () => checkStorage(context, POD + "-storage-error", { podBootError: { code: "EIO", message: "the pod's storage could not be confirmed (a test)" } }, storageError));
  await step("unreadablePod", () => checkStorage(context, POD + "-unreadable", { podBootError: { code: "EIO", message: "EUCLEAN: " + POD + "-unreadable: its metadata log cannot be read, but there is data in it: not opened, and nothing in it changed or deleted (a test)" } }, unreadablePod));
  await step("openFromUrl", () => checkOpenFromUrl(page), { network: true });
  await step("sourceControl", () => checkSourceControl(page));
  await finish();

  // The results so far, also when the test runs out of time (reason): the page's log and a screenshot, if the page
  // still answers.
  async function finish(reason) {
    if (finishing) return;
    finishing = true;
    if (reason) {
      failed = true;
      result.checks.total = { ok: false, ms: Date.now() - started, error: reason };
      console.error("FAIL total: " + reason);
    }
    if (page) {
      result.pageErrors = (await evaluateWithin(page, () => globalThis.__smoke.log)) ?? [];
      await Promise.race([page.screenshot({ path: "smoke-final.png" }).catch(() => {}), sleep(10000)]);
    }
    if (browser) await Promise.race([browser.close().catch(() => {}), sleep(15000)]);
    // Wait until vite is gone, so that a run right after this one gets its port.
    if (server && server.exitCode === null) await Promise.race([new Promise((resolve) => { server.once("exit", resolve); server.kill(); }), sleep(5000)]);
    report();
  }
}

let finishing = false;
const started = Date.now();

function report() {
  writeFileSync(opt.out, JSON.stringify(result, null, 2) + "\n");
  const row = (load) => MARKS.map((m) => (result[load]?.[m] !== undefined ? (result[load][m] / 1000).toFixed(2) + " s" : "–")).join(" | ");
  const failedChecks = Object.entries(result.checks).filter(([, v]) => !v.ok);
  const summary = [
    "### WebCode smoke test (" + result.browser + " " + result.version + ")",
    "",
    ...(failedChecks.length ? ["> [!WARNING]", "> **" + failedChecks.length + " failed:** " + failedChecks.map(([k, v]) => k + (v.network ? " [network: does not fail the test]" : "") + " (" + v.error + ")").join("; "), ""] : []),
    "| load | " + MARKS.join(" | ") + " |",
    "|---|" + MARKS.map(() => "---").join("|") + "|",
    "| cold | " + row("cold") + " |",
    "| warm | " + row("warm") + " |",
    "",
    "| check | result | time |",
    "|---|---|---|",
    ...Object.entries(result.checks).map(([k, v]) => "| " + k + " | " + (v.ok ? "ok" : (v.network ? "failed (network, does not fail the test): " : "**failed**: ") + v.error) + " | " + v.ms + " ms |"),
    "",
    "Times are from the navigation's start, in the page; on a CI runner they show trends, not real-world startup.",
    "",
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  // Annotations on the run, seen without opening the summary.
  if (process.env.GITHUB_ACTIONS) for (const [k, v] of failedChecks) console.log("::warning title=Smoke test: " + k + "::" + v.error.replace(/\r?\n/g, " "));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  failed = true;
  result.checks.start = { ok: false, ms: Date.now() - started, error: String(e?.message ?? e) };
  report();
});
