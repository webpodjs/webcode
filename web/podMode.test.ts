/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { bootsLinux } from "./src/podMode.ts";

const linux = (query: string, embed: boolean, stored: string | null = null) => bootsLinux(new URLSearchParams(query), embed, stored);

test("the app: the setting's copy, ?linux= over it for one load", () => {
  assert.equal(linux("", false), true);
  assert.equal(linux("", false, "0"), false);
  assert.equal(linux("", false, "1"), true);
  assert.equal(linux("linux=1", false, "0"), true);
  assert.equal(linux("linux=0", false), false);
  assert.equal(linux("linux=yes", false, "0"), false);
});

test("an embed boots Linux unless its URL says linux=0; the app's setting is not its", () => {
  assert.equal(linux("repo=github.com/o/r", true), true);
  assert.equal(linux("repo=github.com/o/r", true, "0"), true);
  assert.equal(linux("repo=github.com/o/r&linux=0", true), false);
});
