/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

// The workbench's GitHub sign-in for a private repository (webcodeOpenFromUrl.ts) and the GitHub extension's, which gives
// git its credentials afterwards, must ask for the same scopes: the provider matches sessions by their scopes exactly,
// and another set made the first pull sign in again. Upstream's extension is in lib/vscode (node scripts/vscode.mjs setup).
const GITHUB_EXTENSION_AUTH = join(import.meta.dirname, "..", "lib", "vscode", "extensions", "github", "src", "auth.ts");
test("the sign-in for a private repository asks for the GitHub extension's scopes", { skip: !existsSync(GITHUB_EXTENSION_AUTH) && "no lib/vscode" }, () => {
  const scopes = (file: string, name: string) => {
    const list = readFileSync(file, "utf8").match(new RegExp("const " + name + " = \\[([^\\]]*)\\]"))?.[1];
    assert.ok(list, name + " in " + file);
    return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  };
  const workbench = join(import.meta.dirname, "..", "src", "vs", "workbench", "contrib", "webcode", "browser", "webcodeOpenFromUrl.ts");
  assert.deepEqual(scopes(workbench, "GITHUB_SCOPES"), scopes(GITHUB_EXTENSION_AUTH, "scopes"));
  const code = readFileSync(workbench, "utf8");
  assert.match(code, /updateAllowedExtensions\('github', session\.account\.label, \[\{ \.\.\.GITHUB_EXTENSION, allowed: true \}\]\)/);
  // The account is the extension's choice too: GitHub's sign-in takes several accounts (the account picker otherwise).
  assert.match(code, /updateAccountPreference\(GITHUB_EXTENSION\.id, 'github', session\.account\)/);
});
