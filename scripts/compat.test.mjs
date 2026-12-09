import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { apiProposals, configurationDefaults, entries, extensionKind, markdown, missingTools } from "./compat.mjs";
import { isEsm, relevant, restrictedMode, zipNames } from "./compat-scan.mjs";

const e = (id, entryPoints, location, extra = {}) => ({ id, entryPoints, location, reason: "r", ...extra });

test("extensionKind: only Node-side extensions with a browser entry point need an entry", () => {
  const list = entries({ extensions: [e("a.web", ["browser", "main"], "web"), e("b.both", ["browser", "main"], "host"), e("c.node", ["main"], "host"), e("d.decl", [], "web")] });
  assert.deepEqual(extensionKind(list), { "b.both": ["workspace", "-web"] });
});

test("extensionKind: the table's replaces the computed one (a UI extension run in the pod); only known kinds", () => {
  const ui = { ...e("p.pdf", ["main"], "host"), extensionKind: ["workspace"] };
  assert.deepEqual(extensionKind(entries({ extensions: [ui, e("b.both", ["browser", "main"], "host")] })), { "p.pdf": ["workspace"], "b.both": ["workspace", "-web"] });
  assert.throws(() => entries({ extensions: [{ ...ui, extensionKind: ["local"] }] }), /extensionKind/);
  assert.throws(() => entries({ extensions: [{ ...ui, extensionKind: [] }] }), /extensionKind/);
});

test("entries: validated and sorted", () => {
  assert.deepEqual(entries({ extensions: [e("b.x", [], "web"), e("A.y", [], "web")] }).map((x) => x.id), ["A.y", "b.x"]);
  assert.throws(() => entries({ extensions: [e("nodot", [], "web")] }), /publisher\.name/);
  assert.throws(() => entries({ extensions: [e("a.b", [], "web"), e("A.B", [], "web")] }), /twice/);
  assert.throws(() => entries({ extensions: [e("a.b", [], "guest")] }), /location/);
  assert.throws(() => entries({ extensions: [e("a.b", ["browser"], "host")] }), /without a main/);
  assert.throws(() => entries({ extensions: [{ id: "a.b", entryPoints: [], location: "web" }] }), /reason/);
});

test("configurationDefaults: merged, conflicts rejected", () => {
  assert.deepEqual(configurationDefaults([e("a.b", [], "web", { settings: { x: 1 } }), e("c.d", [], "web", { settings: { y: 2, x: 1 } })]), { x: 1, y: 2 });
  assert.throws(() => configurationDefaults([e("a.b", [], "web", { settings: { x: 1 } }), e("c.d", [], "web", { settings: { x: 2 } })]), /differently/);
});

test("missingTools: the wpmTools compat/tools.json has no command for", () => {
  const tools = { tools: [{ name: "@webpodjs/tool-git", commands: ["git"] }] };
  assert.deepEqual(missingTools([e("a.b", ["main"], "host", { wpmTools: ["git"] }), e("c.d", ["main"], "host", { wpmTools: ["git", "rg"] })], tools), ["c.d: rg"]);
  const table = JSON.parse(readFileSync(new URL("../compat/extensions.json", import.meta.url), "utf8"));
  assert.deepEqual(missingTools(entries(table), JSON.parse(readFileSync(new URL("../compat/tools.json", import.meta.url), "utf8"))), []);
});

test("markdown: one row an entry, pipes escaped", () => {
  const md = markdown([e("a.b", ["main"], "host", { knownIssues: ["x | y"], wpmTools: ["git"], restrictedMode: "limited", restrictedModeNote: "no LSP" })]);
  assert.match(md, /\| `a\.b` \| main \| host \| limited: no LSP \| r \| x \\\| y \| wpm: git \|/);
});

test("the table in the repository is valid", () => {
  const list = entries(JSON.parse(readFileSync(new URL("../compat/extensions.json", import.meta.url), "utf8")));
  assert.ok(list.length > 0);
});

test("scan: ES modules, files for other platforms, zip listing", () => {
  assert.equal(isEsm({ type: "module", main: "./dist/extension.js" }), true);
  assert.equal(isEsm({ type: "module", main: "./dist/extension.cjs" }), false);
  assert.equal(isEsm({ main: "./x.mjs" }), true);
  assert.equal(isEsm({ browser: "./x.js", type: "module" }), false);
  const r = relevant({ native: ["a/win32-x64/x.node", "b/linux-x64/y.node", "c/darwin/z.node"], executables: ["bin/rg (elf)", "bin/rg.exe (pe)", "bin/linux-arm64/rg (elf)"], wasm: ["w.wasm"] });
  assert.deepEqual(r, { native: ["b/linux-x64/y.node"], executables: ["bin/rg (elf)"], wasm: ["w.wasm"] });
  // A stored (method 0) zip with one entry, "extension/a.txt".
  const name = Buffer.from("extension/a.txt"), data = Buffer.from("hi");
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(2, 20); central.writeUInt32LE(2, 24); central.writeUInt16LE(name.length, 28);
  const cdOffset = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, eocd]);
  assert.deepEqual(zipNames(zip).names.map((n) => n.name), ["extension/a.txt"]);
});

test("apiProposals: per extension, sorted; versions refused", () => {
  const list = entries({ extensions: [e("a.b", ["main"], "host", { apiProposals: ["z", "a"] }), e("c.d", [], "web")] });
  assert.deepEqual(apiProposals(list), { "a.b": ["a", "z"] });
  assert.throws(() => entries({ extensions: [e("a.b", ["main"], "host", { apiProposals: ["x@2"] })] }), /without versions/);
});

test("restrictedMode: the manifest's capabilities, else supported only without code", () => {
  assert.deepEqual(restrictedMode({ main: "m.js", capabilities: { untrustedWorkspaces: { supported: "limited", description: "d" } } }), { restrictedMode: "limited", restrictedModeNote: "d" });
  assert.deepEqual(restrictedMode({ browser: "b.js", capabilities: { untrustedWorkspaces: { supported: true } } }), { restrictedMode: "supported" });
  assert.deepEqual(restrictedMode({ main: "m.js" }), { restrictedMode: "unsupported" });
  assert.deepEqual(restrictedMode({ contributes: { themes: [] } }), { restrictedMode: "supported" });
});
