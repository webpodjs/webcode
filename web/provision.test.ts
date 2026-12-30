/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { test } from "node:test";
import { partitionKey, partitionOfOrigin, partitionOrigin, partitionTemplate, sha256Hex } from "./src/partition.ts";
import { acceptsOpener } from "./src/attachOrigins.ts";
import { embedPodId } from "./src/embedOptions.ts";
import { FEATURES, deniedSetting, installExtensions, installedIds, needsGallery, parseJsonc, parseProvision, siteTabExtension, siteTabRefusal, zipEntry } from "./src/provision.ts";

test("SHA-256, as node's", () => {
  for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "x".repeat(1000), "https://example.com"]) {
    assert.equal(sha256Hex(new TextEncoder().encode(s)), createHash("sha256").update(s).digest("hex"), String(s.length));
  }
});

const PROD = "https://{key}-code.webpodapps.top";

test("a site's partition: its key, and the attach page's origin for it", () => {
  assert.equal(partitionKey("https://example.com"), "100680ad546ce6a5");
  assert.equal(partitionKey("https://example.com/x?y"), partitionKey("https://example.com"));
  // The deployment's (VITE_WEBCODE_PARTITIONS), else under the dev server's localhost names.
  const at = (protocol: string, hostname: string, port = "") => ({ protocol, hostname, port });
  assert.equal(partitionTemplate(PROD, at("https:", "code.webpod.top")), PROD);
  assert.equal(partitionTemplate(undefined, at("http:", "localhost", "5173")), "http://{key}.localhost:5173");
  assert.equal(partitionTemplate(undefined, at("http:", "x.localhost", "5173")), "http://{key}.localhost:5173");
  assert.equal(partitionTemplate(undefined, at("https:", "code.webpod.top")), undefined);
  assert.equal(partitionTemplate(undefined, at("http:", "127.0.0.1", "4173")), undefined);
  for (const bad of ["https://code.webpod.top", "https://{key}{key}.x", "https://x.top/{key}", "ftp://{key}.x"]) assert.equal(partitionTemplate(bad, at("https:", "code.webpod.top")), undefined, bad);
  assert.equal(partitionOrigin(PROD, "100680ad546ce6a5"), "https://100680ad546ce6a5-code.webpodapps.top");
  assert.equal(partitionOfOrigin(PROD, "https://100680ad546ce6a5-code.webpodapps.top"), "100680ad546ce6a5");
  assert.equal(partitionOfOrigin("http://{key}.localhost:5173", "http://100680ad546ce6a5.localhost:5173"), "100680ad546ce6a5");
  for (const origin of ["https://code.webpod.top", "https://100680ad546ce6a5-code-staging.webpodapps.top", "https://100680ad546ce6a-code.webpodapps.top", "https://x100680ad546ce6a5-code.webpodapps.top", "http://100680ad546ce6a5-code.webpodapps.top", "https://100680AD546CE6A5-code.webpodapps.top", "https://100680ad546ce6a5-code.webpodapps.top.evil.example"]) {
    assert.equal(partitionOfOrigin(PROD, origin), undefined, origin);
  }
  assert.equal(partitionOfOrigin(undefined, "https://100680ad546ce6a5-code.webpodapps.top"), undefined);
});

test("the attach page in a site's partition takes that site's pod only, whichever site it is", () => {
  const own = partitionOrigin(PROD, partitionKey("https://evil.example"));
  assert.ok(acceptsOpener("https://evil.example", own, [], PROD));
  for (const origin of ["https://other.example", "https://code.webpod.top", "https://dsh.webpod.top", "null", "http://evil.example", own]) assert.ok(!acceptsOpener(origin, own, ["https://dsh.webpod.top"], PROD), origin);
  // WebCode's own origin: the listed ones, as before.
  assert.ok(acceptsOpener("https://dsh.webpod.top", "https://code.webpod.top", ["https://dsh.webpod.top"], PROD));
  assert.ok(!acceptsOpener("https://evil.example", "https://code.webpod.top", ["https://dsh.webpod.top"], PROD));
});

test("an embed's pod: named after the site's partition", () => {
  assert.equal(embedPodId("https://docs.example", "demo"), "embed-" + partitionKey("https://docs.example") + "-demo");
});

test("what a site gives: settings without Workspace Trust's, a profile of JSON, gallery ids and VSIXs", () => {
  assert.deepEqual(FEATURES, ["pod.attach", "github", "config.settings", "config.profile", "config.extensions"]);
  const site = { site: true };
  assert.deepEqual(parseProvision(undefined, site), { provision: {}, dropped: [] });
  const { provision, dropped } = parseProvision({
    settings: { "editor.fontSize": 15, "security.workspace.trust.enabled": false, "window.title": "x" },
    profile: { name: " Mine ", contents: { keybindings: '{"keybindings":"[]","platform":3}' } },
    extensions: ["ms-python.python", "Esbenp.Prettier-VSCode@10.1.0", { id: "a.b", version: "1.2.3", preRelease: true }, { vsix: new Uint8Array([1, 2]) }, "nope", { id: "a.b", version: "latest" }, { vsix: "x" }, 7],
  }, site);
  assert.deepEqual(provision.settings, { "editor.fontSize": 15 });
  assert.deepEqual(provision.profile, { name: "Mine", contents: JSON.stringify({ keybindings: '{"keybindings":"[]","platform":3}' }) });
  assert.deepEqual(provision.extensions, [{ id: "ms-python.python" }, { id: "esbenp.prettier-vscode", version: "10.1.0" }, { id: "a.b", version: "1.2.3", preRelease: true }, { vsix: new Uint8Array([1, 2]), name: "extension-3.vsix" }]);
  assert.equal(dropped.length, 6);
  assert.ok(needsGallery(provision));
  assert.ok(!needsGallery({ extensions: [{ vsix: new Uint8Array(), name: "x.vsix" }] }));
  assert.ok(deniedSetting("security.workspace.trust.startupPrompt") && !deniedSetting("editor.fontSize"));
  for (const key of ["extensions.supportUntrustedWorkspaces", "task.allowAutomaticTasks", "remote.extensionKind", "window.title.x", "remote.extensionKind.a", "security"]) assert.ok(deniedSetting(key), key);
  for (const key of ["window.titleBarStyle", "extensions.autoUpdate", "securityx", "remote.extensionKindx"]) assert.ok(!deniedSetting(key), key);
  assert.deepEqual(parseProvision({ settings: [1], profile: { contents: "not json" } }, site).provision, {});
  assert.equal(parseProvision({ profile: { contents: "{}" } }, site).provision.profile?.name, "Site");
  assert.throws(() => parseProvision({ settings: { a: "x".repeat(70000) } }, site), (e: { code?: string }) => e.code === "EINVAL");
  assert.throws(() => parseProvision({ extensions: Array(21).fill("a.b") }, site), (e: { code?: string }) => e.code === "EINVAL");
  // Language sections too.
  assert.deepEqual(parseProvision({ settings: { "[python]": { "editor.tabSize": 4, "task.allowAutomaticTasks": "on" } } }, site).provision.settings, { "[python]": { "editor.tabSize": 4 } });
  // As nested objects, which the workbench reads as the dotted keys; other objects as they are.
  const nested = parseProvision({
    settings: {
      security: { workspace: { trust: { enabled: false } } },
      "security.workspace": { "trust.enabled": false },
      window: { title: "x", zoomLevel: 1 },
      extensions: { supportUntrustedWorkspaces: { "a.b": { supported: true } }, autoUpdate: false },
      remote: { extensionKind: { "a.b": ["ui"] } },
      task: { allowAutomaticTasks: "on" },
      "files.exclude": { "**/.git": true },
      editor: { fontSize: 16 },
      "[python]": { window: { title: "y" }, editor: { tabSize: 2 } },
      "window.title.x": 1,
    },
  }, site);
  assert.deepEqual(nested.provision.settings, {
    window: { zoomLevel: 1 },
    extensions: { autoUpdate: false },
    remote: {},
    task: {},
    "files.exclude": { "**/.git": true },
    editor: { fontSize: 16 },
    "[python]": { window: {}, editor: { tabSize: 2 } },
  });
  assert.deepEqual(nested.dropped.sort(), [
    "settings: [python].window.title may not be set",
    "settings: extensions.supportUntrustedWorkspaces may not be set",
    "settings: remote.extensionKind may not be set",
    "settings: security may not be set",
    "settings: security.workspace may not be set",
    "settings: task.allowAutomaticTasks may not be set",
    "settings: window.title may not be set",
    "settings: window.title.x may not be set",
  ]);
});

test("a site's profile: its settings checked as settings, its UI state, extensions and MCP servers left out", () => {
  const settingsJson = ["{", "  // the site's", '  "editor.fontSize": 15, /* "a//b" */ "x.url": "http://a/*b*/,}",', '  "security.workspace.trust.enabled": false,', '  "[go]": { "window.title": "x", "editor.tabSize": 8, },', "}"].join("\n");
  const template = { name: "Site", icon: "rocket", settings: JSON.stringify({ settings: settingsJson }), keybindings: JSON.stringify({ keybindings: '[{ "key": "ctrl+k", "command": "a.b" }, // x\n { "key": "ctrl+t", "command": "workbench.trust.manage" }, { "key": "ctrl+u", "command": "-workbench.trust.configure" }, { "key": "ctrl+r", "command": "runCommands", "args": { "commands": ["workbench.trust.manage"] } },]', platform: 3 }), tasks: "{}", snippets: "{}", globalState: "{}", extensions: "[]", mcp: "{}" };
  const { provision, dropped } = parseProvision({ profile: { name: "Docs", contents: JSON.stringify(template) } }, { site: true });
  const kept = JSON.parse(provision.profile!.contents);
  assert.deepEqual(Object.keys(kept), ["name", "icon", "settings", "keybindings", "tasks", "snippets"]);
  assert.deepEqual(JSON.parse(JSON.parse(kept.settings).settings), { "editor.fontSize": 15, "x.url": "http://a/*b*/,}", "[go]": { "editor.tabSize": 8 } });
  assert.deepEqual(dropped.sort(), [
    "profile: its extensions may not be given",
    "profile: its globalState may not be given",
    "profile: its mcp may not be given",
    "profile: keybindings: a binding of -workbench.trust.configure may not be given",
    "profile: keybindings: a binding of runCommands may not be given",
    "profile: keybindings: a binding of workbench.trust.manage may not be given",
    "profile: settings: [go].window.title may not be set",
    "profile: settings: security.workspace.trust.enabled may not be set",
  ]);
  // Its keybindings without Workspace Trust's commands, the platform kept.
  assert.deepEqual(JSON.parse(kept.keybindings).platform, 3);
  assert.deepEqual(JSON.parse(JSON.parse(kept.keybindings).keybindings), [{ key: "ctrl+k", command: "a.b" }]);
  assert.equal(JSON.parse(parseProvision({ profile: { contents: { keybindings: '{"keybindings":null,"platform":3}' } } }, { site: true }).provision.profile!.contents).keybindings, '{"keybindings":null,"platform":3}');
  assert.equal(JSON.parse(parseProvision({ profile: { contents: { keybindings: "[]" } } }, { site: true }).provision.profile!.contents).keybindings, undefined);
  // Settings that are not a settings.json: none of them.
  assert.equal(JSON.parse(parseProvision({ profile: { contents: { settings: "{}" } } }, { site: true }).provision.profile!.contents).settings, undefined);
  // On WebCode's own origin (the user's storage): no profile.
  const own = parseProvision({ profile: { contents: JSON.stringify(template) }, settings: { "editor.fontSize": 15 } }, { site: false });
  assert.equal(own.provision.profile, undefined);
  assert.deepEqual(own.provision.settings, { "editor.fontSize": 15 });
  assert.deepEqual(parseJsonc(['{"a": [1, 2,], // x', ' "b": "//", /* c */ "c": "\\\\\\"",}'].join("\n")), { a: [1, 2], b: "//", c: '\\"' });
});

test("the site's extensions: those the pod has left alone, a VSIX once", async () => {
  assert.deepEqual([...installedIds('[{"identifier":{"id":"Ms-Python.Python"}},{"x":1}]')], ["ms-python.python"]);
  assert.deepEqual([...installedIds("not json")], []);
  const files = new Map<string, string | Uint8Array>([["/root/.webcode/extensions/extensions.json", '[{"identifier":{"id":"a.b"}}]']]);
  const pod = {
    fs: {
      readFile: async (path: string) => {
        const f = files.get(path);
        if (f === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return typeof f === "string" ? f : new TextDecoder().decode(f);
      },
      writeFile: async (path: string, data: Uint8Array) => void files.set(path, data),
      mkdir: async () => undefined,
    },
  };
  const calls: unknown[] = [];
  const install = async (what: string, options: unknown) => {
    calls.push([what, options]);
    if (what === "c.fails") throw new Error("not found");
  };
  const specs = [{ id: "a.b" }, { id: "c.d", version: "1.0.0" }, { id: "e.f", preRelease: true }, { id: "c.fails" }, { vsix: new Uint8Array([1]), name: "extension-4.vsix" }] as const;
  const first = await installExtensions(specs, pod, install);
  assert.deepEqual(first.installed, ["c.d@1.0.0", "e.f", "extension-4.vsix"]);
  assert.deepEqual(first.failed, [{ what: "c.fails", error: "not found" }]);
  assert.deepEqual(calls, [["c.d@1.0.0", { vsix: false }], ["e.f", { vsix: false, installPreReleaseVersion: true }], ["c.fails", { vsix: false }], ["/tmp/webcode-extensions/extension-4.vsix", { vsix: true }]]);
  // The next load: the VSIX is not installed again.
  calls.length = 0;
  await installExtensions([specs[4]], pod, install);
  assert.deepEqual(calls, []);
});

/** A ZIP archive of the files, each stored or deflated, with a comment. */
function zip(files: { name: string; data: string; deflate?: boolean }[]): Uint8Array {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), raw = Buffer.from(f.data), data = f.deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(f.deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(3, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(f.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    parts.push(local, name, Buffer.from("xyz"), data);
    offset += 30 + name.length + 3 + data.length;
  }
  const dir = Buffer.concat(central), comment = Buffer.from("a comment");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...parts, dir, end, comment]));
}

test("a file of a ZIP archive, stored or deflated", async () => {
  const archive = zip([{ name: "extension.vsixmanifest", data: "<x/>" }, { name: "extension/package.json", data: '{"main":"./a.js"}'.repeat(20), deflate: true }, { name: "b.txt", data: "plain" }]);
  assert.equal(new TextDecoder().decode(await zipEntry(archive, "extension/package.json")), '{"main":"./a.js"}'.repeat(20));
  assert.equal(new TextDecoder().decode(await zipEntry(archive, "b.txt")), "plain");
  assert.equal(await zipEntry(archive, "extension/README.md"), undefined);
  await assert.rejects(zipEntry(new Uint8Array(40), "b.txt"), /not a ZIP archive/);
});

test("on a site's partition, a site's extension in its pod only: no browser entry, no pack, no dependencies", async () => {
  assert.equal(siteTabRefusal({ main: "./a.js" }), undefined);
  assert.equal(siteTabRefusal({ main: "./a.js", extensionPack: [], extensionDependencies: [] }), undefined);
  assert.match(siteTabRefusal({ main: "./a.js", browser: "./web.js" }) ?? "", /browser entry/);
  assert.match(siteTabRefusal({ browser: "./web.js" }) ?? "", /browser entry/);
  assert.match(siteTabRefusal({ extensionPack: ["a.b"] }) ?? "", /extension pack/);
  assert.match(siteTabRefusal({ main: "./a.js", extensionDependencies: ["a.b"] }) ?? "", /depends on/);
  assert.equal(siteTabRefusal(null), "no manifest");

  const urls: string[] = [];
  const gallery = (async (url: string) => {
    urls.push(url);
    if (url.includes("/missing/")) return new Response("", { status: 404 });
    return Response.json(url.includes("/web/") ? { browser: "./web.js" } : { main: "./a.js" });
  }) as typeof fetch;
  assert.equal(await siteTabExtension({ id: "pub.node" }, "https://k-code.webpodapps.top/_gallery", gallery), undefined);
  assert.match((await siteTabExtension({ id: "pub.web", version: "1.2.3" }, "https://k-code.webpodapps.top/_gallery", gallery)) ?? "", /browser entry/);
  assert.equal(await siteTabExtension({ id: "pub.missing" }, "https://k-code.webpodapps.top/_gallery", gallery), "its manifest: 404 from the gallery");
  assert.deepEqual(urls, [
    "https://k-code.webpodapps.top/_gallery/api/pub/node/latest/file/package.json",
    "https://k-code.webpodapps.top/_gallery/api/pub/web/1.2.3/file/package.json",
    "https://k-code.webpodapps.top/_gallery/api/pub/missing/latest/file/package.json",
  ]);
  const vsix = (manifest: object) => zip([{ name: "extension/package.json", data: JSON.stringify(manifest), deflate: true }]);
  assert.equal(await siteTabExtension({ vsix: vsix({ main: "./a.js" }), name: "a.vsix" }, "", gallery), undefined);
  assert.match((await siteTabExtension({ vsix: vsix({ browser: "./w.js" }), name: "w.vsix" }, "", gallery)) ?? "", /browser entry/);
  assert.equal(await siteTabExtension({ vsix: zip([{ name: "x", data: "" }]), name: "x.vsix" }, "", gallery), "a VSIX without extension/package.json");
});

test("the site's extensions refused on its partition are not installed, those the pod has are not checked", async () => {
  const pod = {
    fs: {
      readFile: async (path: string) => {
        if (path.endsWith("/extensions.json")) return '[{"identifier":{"id":"has.web"}}]';
        throw new Error("ENOENT");
      },
      writeFile: async () => undefined,
      mkdir: async () => undefined,
    },
  };
  const installs: string[] = [], checked: string[] = [];
  const result = await installExtensions([{ id: "has.web" }, { id: "a.web" }, { id: "a.node" }], pod, async (what) => void installs.push(what), async (e) => {
    checked.push("id" in e ? e.id : e.name);
    return "id" in e && e.id.endsWith(".web") ? "it runs in the browser" : undefined;
  });
  assert.deepEqual(checked, ["a.web", "a.node"]);
  assert.deepEqual(installs, ["a.node"]);
  assert.deepEqual(result, { installed: ["a.node"], failed: [{ what: "a.web", error: "it runs in the browser" }] });
});
