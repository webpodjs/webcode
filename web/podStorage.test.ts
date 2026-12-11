/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { isStorageError, isUnreadablePod, podStorage } from "./src/podStorage.ts";

test("the pod's storage, as WebPod reports it", () => {
  assert.deepEqual(podStorage({ backend: { storage: { workspace: "no-opfs", data: "", other: 1 } } }), { workspace: "no-opfs", data: "" });
  assert.deepEqual(podStorage({ backend: { storage: { workspace: "", data: "" } } }), { workspace: "", data: "" });
  // An ephemeral pod: nothing kept, as asked.
  assert.deepEqual(podStorage({ backend: { storage: { workspace: "memory", data: "memory", pod: true } } }), { workspace: "memory", data: "memory", ephemeral: true });
  // WebPod does not say (another backend, an older WebPod).
  for (const pod of [{}, { backend: {} }, { backend: { storage: null } }, { backend: { storage: { workspace: 1 } } }]) assert.equal(podStorage(pod), null);
});

test("a boot that failed because the storage could not be confirmed", () => {
  assert.equal(isStorageError(Object.assign(new Error("x"), { code: "EIO" })), true);
  for (const e of [new Error("EIO"), { code: "ENOENT" }, null, undefined, "EIO"]) assert.equal(isStorageError(e), false);
});

test("a pod whose metadata log cannot be read (EUCLEAN): no try opens it", () => {
  const euclean = Object.assign(new Error("EUCLEAN: default: its metadata log cannot be read, but files are in it: not opened, and nothing in it changed or deleted"), { code: "EIO" });
  assert.equal(isUnreadablePod(euclean), true);
  assert.equal(isStorageError(euclean), true);
  assert.equal(isUnreadablePod(Object.assign(new Error("the storage did not answer"), { code: "EIO" })), false);
  assert.equal(isUnreadablePod(Object.assign(new Error("EUCLEAN: x"), { code: "ENOENT" })), false);
});
