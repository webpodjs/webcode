/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { partitionKey, partitionOfOrigin, partitionOrigin, partitionTemplate, sha256Hex } from "./src/partition.ts";
import { acceptsOpener } from "./src/attachOrigins.ts";
import { embedPodId, legacyEmbedPodId } from "./src/embedOptions.ts";
import { FEATURES, deniedSetting, installExtensions, installedIds, needsGallery, parseProvision } from "./src/provision.ts";

test("SHA-256, as node's", () => {
  for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "x".repeat(1000), "https://example.com"]) {
    assert.equal(sha256Hex(new TextEncoder().encode(s)), createHash("sha256").update(s).digest("hex"), String(s.length));
  }
});

const PROD = "https://{key}-code.webpod.top";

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
  assert.equal(partitionOrigin(PROD, "100680ad546ce6a5"), "https://100680ad546ce6a5-code.webpod.top");
  assert.equal(partitionOfOrigin(PROD, "https://100680ad546ce6a5-code.webpod.top"), "100680ad546ce6a5");
  assert.equal(partitionOfOrigin("http://{key}.localhost:5173", "http://100680ad546ce6a5.localhost:5173"), "100680ad546ce6a5");
  for (const origin of ["https://code.webpod.top", "https://100680ad546ce6a5-code-staging.webpod.top", "https://100680ad546ce6a-code.webpod.top", "https://x100680ad546ce6a5-code.webpod.top", "http://100680ad546ce6a5-code.webpod.top", "https://100680AD546CE6A5-code.webpod.top", "https://100680ad546ce6a5-code.webpod.top.evil.example"]) {
    assert.equal(partitionOfOrigin(PROD, origin), undefined, origin);
  }
  assert.equal(partitionOfOrigin(undefined, "https://100680ad546ce6a5-code.webpod.top"), undefined);
});

test("the attach page in a site's partition takes that site's pod only, whichever site it is", () => {
  const own = partitionOrigin(PROD, partitionKey("https://evil.example"));
  assert.ok(acceptsOpener("https://evil.example", own, [], PROD));
  for (const origin of ["https://other.example", "https://code.webpod.top", "https://dsh.webpod.top", "null", "http://evil.example", own]) assert.ok(!acceptsOpener(origin, own, ["https://dsh.webpod.top"], PROD), origin);
  // WebCode's own origin: the listed ones, as before.
  assert.ok(acceptsOpener("https://dsh.webpod.top", "https://code.webpod.top", ["https://dsh.webpod.top"], PROD));
  assert.ok(!acceptsOpener("https://evil.example", "https://code.webpod.top", ["https://dsh.webpod.top"], PROD));
});

test("an embed's pod: named after the site's partition; the name before, for its storage", () => {
  assert.equal(embedPodId("https://docs.example", "demo"), "embed-" + partitionKey("https://docs.example") + "-demo");
  assert.match(legacyEmbedPodId("https://docs.example", "demo"), /^embed-[0-9a-z]{1,7}-demo$/);
  assert.notEqual(legacyEmbedPodId("https://docs.example", "demo"), embedPodId("https://docs.example", "demo"));
});

test("what a site gives: settings without Workspace Trust's, a profile of JSON, gallery ids and VSIXs", () => {
  assert.deepEqual(FEATURES, ["pod.attach", "github", "config.settings", "config.profile", "config.extensions"]);
  assert.deepEqual(parseProvision(undefined), { provision: {}, dropped: [] });
  const { provision, dropped } = parseProvision({
    settings: { "editor.fontSize": 15, "security.workspace.trust.enabled": false, "window.title": "x" },
    profile: { name: " Mine ", contents: { settings: "{}" } },
    extensions: ["ms-python.python", "Esbenp.Prettier-VSCode@10.1.0", { id: "a.b", version: "1.2.3", preRelease: true }, { vsix: new Uint8Array([1, 2]) }, "nope", { id: "a.b", version: "latest" }, { vsix: "x" }, 7],
  });
  assert.deepEqual(provision.settings, { "editor.fontSize": 15 });
  assert.deepEqual(provision.profile, { name: "Mine", contents: '{"settings":"{}"}' });
  assert.deepEqual(provision.extensions, [{ id: "ms-python.python" }, { id: "esbenp.prettier-vscode", version: "10.1.0" }, { id: "a.b", version: "1.2.3", preRelease: true }, { vsix: new Uint8Array([1, 2]), name: "extension-3.vsix" }]);
  assert.equal(dropped.length, 6);
  assert.ok(needsGallery(provision));
  assert.ok(!needsGallery({ extensions: [{ vsix: new Uint8Array(), name: "x.vsix" }] }));
  assert.ok(deniedSetting("security.workspace.trust.startupPrompt") && !deniedSetting("editor.fontSize"));
  assert.deepEqual(parseProvision({ settings: [1], profile: { contents: "not json" } }).provision, {});
  assert.equal(parseProvision({ profile: { contents: "{}" } }).provision.profile?.name, "Site");
  assert.throws(() => parseProvision({ settings: { a: "x".repeat(70000) } }), (e: { code?: string }) => e.code === "EINVAL");
  assert.throws(() => parseProvision({ extensions: Array(21).fill("a.b") }), (e: { code?: string }) => e.code === "EINVAL");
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
