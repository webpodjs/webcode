/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { isStorageError, podStorage } from "./src/podStorage.ts";

test("the pod's storage, as WebPod reports it", () => {
  assert.deepEqual(podStorage({ backend: { storage: { workspace: "no-opfs", data: "", other: 1 } } }), { workspace: "no-opfs", data: "" });
  assert.deepEqual(podStorage({ backend: { storage: { workspace: "", data: "" } } }), { workspace: "", data: "" });
  // WebPod does not say (another backend, an older WebPod).
  for (const pod of [{}, { backend: {} }, { backend: { storage: null } }, { backend: { storage: { workspace: 1 } } }]) assert.equal(podStorage(pod), null);
});

test("a boot that failed because the storage could not be confirmed", () => {
  assert.equal(isStorageError(Object.assign(new Error("x"), { code: "EIO" })), true);
  for (const e of [new Error("EIO"), { code: "ENOENT" }, null, undefined, "EIO"]) assert.equal(isStorageError(e), false);
});
