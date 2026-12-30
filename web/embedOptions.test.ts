/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsEmbed, inFolder } from "./src/embedChannel.ts";
import { embedderOrigin, embedOptions, embedPodId, filesPodName, onWebCodeSite, openInWebCodeUrl } from "./src/embedOptions.ts";

const SITE = "https://docs.example";
const options = (query: string, embedder = SITE) => embedOptions(new URLSearchParams(query), embedder);

test("an embed's pod: the project's own, the same from visit to visit, unless ?pod= names one", () => {
  const a = options("repo=github.com/o/r");
  assert.match(a.podId, /^embed-[0-9a-z]+-[0-9a-z]+$/);
  assert.equal(a.podId, embedPodId(SITE, a.podName));
  assert.equal(options("repo=github.com/o/r&theme=light&autostart=1").podId, a.podId);
  // What the page puts into ?pod= when it starts: the same pod at the next load.
  assert.equal(options("folder=/workspace/r&pod=" + a.podName).podId, a.podId);
  assert.notEqual(options("repo=github.com/o/other").podId, a.podId);
  assert.notEqual(options("repo=github.com/o/r&ref=dev").podId, a.podId);
  assert.notEqual(options("template=vite-react").podId, options("template=vite-vue").podId);
  assert.equal(options("repo=github.com/o/r&pod=demo-1").podName, "demo-1");
  // Not a name the page takes (its storage, its remote authority).
  assert.equal(options("repo=github.com/o/r&pod=a%20b").podId, a.podId);
  assert.equal(options("repo=github.com/o/r&pod=" + "x".repeat(41)).podId, a.podId);
});

test("an embed's pod is the embedding site's: never the app's own, never another site's", () => {
  for (const name of ["default", "embed-x", "demo"]) {
    const id = options("pod=" + name).podId;
    assert.ok(id.startsWith("embed-") && id.endsWith("-" + name) && id !== name, id);
    assert.notEqual(options("pod=" + name, "https://other.example").podId, id);
  }
  assert.notEqual(options("repo=github.com/o/r", "https://other.example").podId, options("repo=github.com/o/r").podId);
});

test("ephemeral: a pod that keeps nothing, with a cap in MiB", () => {
  assert.equal(options("repo=github.com/o/r").ephemeral, undefined);
  assert.equal(options("repo=github.com/o/r&ephemeral=1").ephemeral, true);
  assert.deepEqual(options("repo=github.com/o/r&ephemeral=512M").ephemeral, { maxBytes: 512 * 1048576 });
  assert.deepEqual(options("ephemeral=1M").ephemeral, { maxBytes: 1048576 });
  for (const value of ["0", "", "yes", "512", "-5M", "1.5M", "0M", "9999999M"]) assert.equal(options("ephemeral=" + value).ephemeral, undefined, value);
  // The same project's pod, kept or not.
  assert.equal(options("repo=github.com/o/r&ephemeral=1").podId, options("repo=github.com/o/r").podId);
});

test("files: relative to the project's folder, in order, never above it", () => {
  assert.deepEqual(options("file=src/main.ts&file=/README.md&file=./a/b.js").files, ["src/main.ts", "README.md", "a/b.js"]);
  assert.deepEqual(options("file=../x&file=a/../../b&file=a//b&file=&file=ok").files, ["ok"]);
  assert.deepEqual(options("").files, []);
});

test("the layout: side bar, terminal, view", () => {
  assert.equal(options("").sidebar, true);
  assert.equal(options("sidebar=0").sidebar, false);
  assert.equal(options("sidebar=0").configurationDefaults["workbench.activityBar.location"], "hidden");
  assert.equal(options("view=preview").sidebar, false);
  assert.equal(options("view=preview&sidebar=1").sidebar, true);
  assert.equal(options("").terminal, undefined);
  assert.equal(options("terminal=0").terminal, false);
  assert.equal(options("terminal=1").terminal, true);
  assert.equal(options("terminal=npm%20run%20dev").terminal, "npm run dev");
  assert.deepEqual(options("view=both").configurationDefaults["remote.otherPortsAttributes"], { onAutoForward: "openPreview" });
  assert.equal(options("view=editor").configurationDefaults["remote.otherPortsAttributes"], undefined);
});

test("settings: theme, read-only, installing; always the embed's own", () => {
  assert.equal(options("theme=light").configurationDefaults["workbench.colorTheme"], "Light Modern");
  assert.equal(options("theme=light").themeType, "light");
  assert.equal(options("theme=hc").themeType, "hcDark");
  assert.equal(options("theme=Solarized%20Dark").configurationDefaults["workbench.colorTheme"], "Solarized Dark");
  assert.equal(options("theme=Solarized%20Dark").themeType, undefined);
  assert.deepEqual(options("readonly=1").configurationDefaults["files.readonlyInclude"], { "**": true });
  assert.equal(options("readonly=0").configurationDefaults["files.readonlyInclude"], undefined);
  assert.equal(options("install=auto").configurationDefaults["webcode.openFromUrl.installDependencies"], "auto");
  assert.equal(options("install=yes").configurationDefaults["webcode.openFromUrl.installDependencies"], undefined);
  assert.equal(options("").configurationDefaults["webcode.welcome.showOnStartup"], false);
  assert.equal(options("").autostart, false);
  assert.equal(options("autostart=1").autostart, true);
});

test("Open in WebCode: the project by URL in the app", () => {
  assert.equal(openInWebCodeUrl(new URLSearchParams("repo=github.com/o/r&ref=dev&theme=light&file=a.js&pod=x"), "https://app.example/"), "https://app.example/?repo=github.com%2Fo%2Fr&ref=dev");
  assert.equal(openInWebCodeUrl(new URLSearchParams("template=vite-react&name=app&autostart=1"), "https://app.example/"), "https://app.example/?template=vite-react&name=app");
  assert.equal(openInWebCodeUrl(new URLSearchParams("folder=/workspace/x"), "https://app.example/"), "https://app.example/");
});

test("a project of files: its pod's name from its name and files, whatever their order", () => {
  const a = filesPodName("demo", { "a.js": "1", "b.js": new Uint8Array([2]) });
  assert.match(a, /^files-[0-9a-z]+$/);
  assert.equal(options("files=1&pod=" + a).podName, a);
  assert.equal(filesPodName("demo", { "b.js": new Uint8Array([2]), "a.js": "1" }), a);
  assert.notEqual(filesPodName("demo", { "a.js": "1", "b.js": new Uint8Array([3]) }), a);
  assert.notEqual(filesPodName("other", { "a.js": "1", "b.js": new Uint8Array([2]) }), a);
  // A path and its contents are told apart.
  assert.notEqual(filesPodName("demo", { a: "bc" }), filesPodName("demo", { ab: "c" }));
});

test("the SDK's paths: in the project's folder only", () => {
  assert.equal(inFolder("/workspace/p", "src/a.js"), "/workspace/p/src/a.js");
  assert.equal(inFolder("/workspace/p", "./src//a.js"), "/workspace/p/src/a.js");
  assert.equal(inFolder("/workspace/p", "."), "/workspace/p");
  assert.equal(inFolder("/workspace/p", "/workspace/p/b"), "/workspace/p/b");
  for (const bad of ["../q", "a/../../q", "/workspace/q", "/workspace/pq", "/etc/passwd", "/"]) {
    assert.throws(() => inFolder("/workspace/p", bad), (e: { code?: string }) => e.code === "EACCES", bad);
  }
});

test("the embed's channel: from the embedding site's own page only (the origin its pods are named after)", () => {
  assert.ok(controlsEmbed("https://docs.example", "https://docs.example", undefined));
  // A frame of another origin's in the site's page (an ad, a widget): not the site's embed.
  assert.ok(!controlsEmbed("https://ads.example", "https://docs.example", undefined));
  assert.ok(!controlsEmbed("null", "null", undefined));
  assert.ok(controlsEmbed("https://docs.example", "https://docs.example", ["https://docs.example"]));
  assert.ok(!controlsEmbed("https://docs.example", "https://docs.example", ["https://other.example"]));
});

test("no embed in a page of WebCode's own sites: webpod.top's and the partitions' webpodapps.top", () => {
  for (const origin of ["https://webpod.top", "https://code.webpod.top", "https://staging.webpod.top", "https://dsh.webpod.top", "https://0123456789abcdef-code.webpodapps.top", "https://webpodapps.top", "http://a.b.webpod.top:8080"]) {
    assert.ok(onWebCodeSite(origin), origin);
  }
  for (const origin of ["https://example.com", "https://notwebpod.top", "https://webpod.top.example", "https://webpodjs.com", "https://xwebpodapps.top", "http://localhost:8091", "null", ""]) {
    assert.ok(!onWebCodeSite(origin), origin);
  }
});

test("the embedding site: the top-level page's, else the parent's referrer in a frame of the top, else not known", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, location: g.location, document: g.document };
  const at = (frame: { top: boolean; nested?: boolean; ancestors?: string[]; referrer?: string }) => {
    const top = {}, parent = frame.nested ? {} : top;
    const self = frame.top ? undefined : {};
    const win = self ?? top;
    Object.assign(win, { top, parent: frame.top ? top : parent });
    g.window = win;
    g.location = { origin: "https://code.example", ancestorOrigins: frame.ancestors };
    g.document = { referrer: frame.referrer ?? "" };
    return embedderOrigin();
  };
  try {
    assert.equal(at({ top: true }), "https://code.example");
    assert.equal(at({ top: false, ancestors: ["https://ad.example", "https://site.example"], nested: true }), "https://site.example");
    assert.equal(at({ top: false, referrer: "https://site.example/page?x" }), "https://site.example");
    // Firefox: no ancestorOrigins.
    assert.equal(at({ top: false, nested: true, referrer: "https://ad.example/" }), "null");
    assert.equal(at({ top: false, referrer: "" }), "null");
  } finally {
    Object.assign(g, saved);
  }
});
