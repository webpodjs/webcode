/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFiles, MAX_FILES, projectName, writeProjectFiles } from "./src/projectFiles.ts";

test("a project's files: paths in it, strings or bytes, within the limits", () => {
  const bytes = new Uint8Array([1, 2, 3]);
  assert.deepEqual(checkFiles({ "a.js": "x", "/src/b.ts": "y", "./c/d.bin": bytes }), { "a.js": "x", "src/b.ts": "y", "c/d.bin": bytes });
  for (const bad of [{ "../a": "" }, { "a/../../b": "" }, { "a//b": "" }, { "": "" }, { "a/./b": "" }]) {
    assert.throws(() => checkFiles(bad), /not a path in the project/, JSON.stringify(bad));
  }
  assert.throws(() => checkFiles({ "a.js": 1 }), /not a string or a Uint8Array/);
  assert.throws(() => checkFiles(null), /an object/);
  assert.throws(() => checkFiles(Object.fromEntries(Array.from({ length: MAX_FILES + 1 }, (_, i) => ["f" + i, ""]))), /more than/);
  assert.throws(() => checkFiles({ big: new Uint8Array(65 << 20) }), /more than 64 MB/);
});

test("a project's name: a folder's", () => {
  assert.equal(projectName("demo-1.x"), "demo-1.x");
  for (const bad of [undefined, 3, "", ".", "..", "a/b", "a b", "x".repeat(65)]) assert.equal(projectName(bad), "project", String(bad));
});

test("the files go into an empty folder, their folders first; a folder with files is left as it is", async () => {
  const calls: string[] = [];
  const fs = (entries: string[]) => ({
    readdir: async (path: string) => (calls.push("readdir " + path), entries.map((name) => ({ name, type: "file" }))),
    mkdir: async (path: string) => void calls.push("mkdir " + path),
    writeFile: async (path: string, data: string | Uint8Array) => void calls.push("write " + path + " " + String(data)),
  });
  await writeProjectFiles(fs([]), "/workspace/p", { "src/a/b.js": "1", "src/c.js": "2", "README.md": "3" });
  assert.deepEqual(calls, ["readdir /workspace/p", "mkdir /workspace/p/src", "mkdir /workspace/p/src/a", "write /workspace/p/src/a/b.js 1", "write /workspace/p/src/c.js 2", "write /workspace/p/README.md 3"]);
  calls.length = 0;
  await writeProjectFiles(fs(["README.md"]), "/workspace/p", { "README.md": "new" });
  assert.deepEqual(calls, ["readdir /workspace/p"]);
});
