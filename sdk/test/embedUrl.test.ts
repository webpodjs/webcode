/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { embedUrl } from "../src/index.ts";

const query = (options: Parameters<typeof embedUrl>[0]) => Object.fromEntries([...new URL(embedUrl(options)).searchParams].map(([k], _, all) => [k, all.filter(([x]) => x === k).map(([, v]) => v).join("|")]));

test("the embed page of WebCode's origin, or another", () => {
  assert.equal(embedUrl(), "https://code.webpod.top/embed/");
  assert.equal(embedUrl({ origin: "http://127.0.0.1:8080/whatever" }), "http://127.0.0.1:8080/embed/");
});

test("the project", () => {
  assert.deepEqual(query({ project: { repo: "github.com/o/r", ref: "dev" } }), { repo: "github.com/o/r", ref: "dev" });
  assert.deepEqual(query({ project: { template: "vite-react", name: "app" } }), { template: "vite-react", name: "app" });
  assert.deepEqual(query({ project: { files: { "a.js": "" }, name: "demo" } }), { files: "1", name: "demo" });
  assert.deepEqual(query({ project: { folder: "/workspace/x" } }), { folder: "/workspace/x" });
});

test("what to show", () => {
  assert.deepEqual(query({ openFile: ["src/a.ts", "README.md"], view: "both", theme: "light", sidebar: false, terminal: "npm start", readonly: true, install: "never", clickToStart: false, pod: "p" }), {
    file: "src/a.ts|README.md", view: "both", theme: "light", sidebar: "0", terminal: "npm start", readonly: "1", install: "never", autostart: "1", pod: "p",
  });
  assert.deepEqual(query({ openFile: "a.js", sidebar: true, terminal: true }), { file: "a.js", sidebar: "1", terminal: "1" });
  assert.deepEqual(query({ terminal: false, clickToStart: true, readonly: false }), { terminal: "0" });
});

test("a pod that keeps nothing, with a cap in whole MiB", () => {
  assert.deepEqual(query({ ephemeral: true }), { ephemeral: "1" });
  assert.deepEqual(query({ ephemeral: {} }), { ephemeral: "1" });
  assert.deepEqual(query({ ephemeral: { maxBytes: 512 * 1048576 } }), { ephemeral: "512M" });
  assert.deepEqual(query({ ephemeral: { maxBytes: 1000 } }), { ephemeral: "1M" });
  assert.deepEqual(query({ ephemeral: false }), {});
});

test("a pod without Linux", () => {
  assert.deepEqual(query({ linux: false }), { linux: "0" });
  assert.deepEqual(query({ linux: true }), {});
});
