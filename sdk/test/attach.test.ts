/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { WEBCODE_ALLOW, embedUrl, podOptions } from "../src/index.ts";

test("an embed on a pod of the page: ?attach=1, not a pod's name", () => {
  const pod = { share: () => ({ port: undefined as unknown as MessagePort, revoke() {} }) };
  const url = new URL(embedUrl({ pod, project: { folder: "/workspace/app" } }));
  assert.equal(url.searchParams.get("attach"), "1");
  assert.equal(url.searchParams.get("pod"), null);
  assert.equal(url.searchParams.get("folder"), "/workspace/app");
  assert.equal(new URL(embedUrl({ pod: "p" })).searchParams.get("attach"), null);
});

test("what WebCode asks of a pod it attaches to, and of its boot", () => {
  assert.deepEqual({ ...WEBCODE_ALLOW }, { fs: true, spawn: true, net: true, hostExec: true });
  assert.ok(Object.isFrozen(WEBCODE_ALLOW));
  const o = podOptions({ origin: "https://code.example.com/x" });
  assert.deepEqual(o.hostExec, { node: true });
  assert.equal(o.waitFor, "workspace");
  assert.equal(o.network.corsProxy, "https://code.example.com/_proxy");
  assert.ok(o.network.routes.some((r) => r.host === "github.com" && r.via === "cors-proxy"));
  assert.equal(podOptions().network.corsProxy, "https://code.webpod.top/_proxy");
  // WebCode's image (node, npm, wpm: its tools), unless the page names another.
  assert.equal(o.image, "node-fast");
  assert.equal(podOptions({ image: "node" }).image, "node");
  assert.equal({ ...podOptions(), image: "alpine" }.image, "alpine");
});
