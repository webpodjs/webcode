/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptsOpener, ATTACH_ORIGINS, listOf } from "./src/attachOrigins.ts";
import { embedOptions } from "./src/embedOptions.ts";

const OWN = "https://code.webpod.top";

test("the attach origins: a comma-separated list of origins, what is not one left out", () => {
  assert.deepEqual(ATTACH_ORIGINS, ["https://dsh.webpod.top"]);
  assert.deepEqual(listOf(" https://a.example/path , http://localhost:5173,, not a url, data:text/plain,x"), ["https://a.example", "http://localhost:5173"]);
  assert.deepEqual(listOf(""), []);
});

test("the attach page takes a pod from its own origin and from the listed ones only", () => {
  const allowed = listOf("https://dsh.webpod.top");
  assert.ok(acceptsOpener(OWN, OWN, allowed));
  assert.ok(acceptsOpener("https://dsh.webpod.top", OWN, allowed));
  for (const origin of ["https://evil.example", "null", "https://dsh.webpod.top.evil.example", "http://dsh.webpod.top"]) {
    assert.ok(!acceptsOpener(origin, OWN, allowed), origin);
  }
});

test("?attach=1: the embedding page's pod", () => {
  const options = (query: string) => embedOptions(new URLSearchParams(query), "https://docs.example");
  assert.equal(options("repo=github.com/o/r").attach, false);
  assert.equal(options("repo=github.com/o/r&attach=1").attach, true);
  assert.equal(options("attach=0").attach, false);
});
