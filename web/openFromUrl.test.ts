/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRepo } from "./src/openFromUrl.ts";

const github = (owner: string, name: string, extra = {}) => ({ url: "https://github.com/" + owner + "/" + name + ".git", host: "github.com", owner, name, ...extra });

test("a repository with its host, as a web or clone URL", () => {
  assert.deepEqual(parseRepo("github.com/sveltejs/realworld"), github("sveltejs", "realworld"));
  assert.deepEqual(parseRepo("https://github.com/sveltejs/realworld.git"), github("sveltejs", "realworld"));
  assert.deepEqual(parseRepo("https://github.com/vitejs/vite/tree/main/packages/create-vite"), github("vitejs", "vite", { ref: "main", path: "packages/create-vite" }));
  assert.deepEqual(parseRepo("https://github.com/vitejs/vite/blob/v7/README.md"), github("vitejs", "vite", { ref: "v7" }));
  assert.deepEqual(parseRepo("gitlab.com/group/project/-/tree/dev/src"), { url: "https://gitlab.com/group/project.git", host: "gitlab.com", owner: "group", name: "project", ref: "dev", path: "src" });
  assert.deepEqual(parseRepo("myhost/owner/name"), { url: "https://myhost/owner/name.git", host: "myhost", owner: "owner", name: "name" });
});

test("owner/name without a host is on GitHub", () => {
  assert.deepEqual(parseRepo("sveltejs/realworld"), github("sveltejs", "realworld"));
  assert.deepEqual(parseRepo(" sveltejs/realworld@main "), github("sveltejs", "realworld", { ref: "main" }));
  assert.deepEqual(parseRepo("vitejs/vite/tree/main/docs"), github("vitejs", "vite", { ref: "main", path: "docs" }));
});

test("not a repository", () => {
  for (const text of ["", "realworld", "github.com/sveltejs", "https://sveltejs/realworld", "owner/..", "owner/name@-x", "a b/c"]) {
    assert.equal(parseRepo(text), undefined, text);
  }
});
