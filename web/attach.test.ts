/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptsOpener, ATTACH_ORIGINS, listOf } from "./src/attachOrigins.ts";
import { embedOptions } from "./src/embedOptions.ts";
import { attachedSecrets, GITHUB_SESSIONS_KEY, parseGitHubSession } from "./src/attachedGitHub.ts";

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

test("the opener's GitHub sign-in: taken as the SDK passes it, anything else left out", () => {
  const session = { accessToken: "gho_x", scopes: ["repo", "workflow", "user:email", "read:user"], account: { id: 7, label: "octo" } };
  assert.deepEqual(parseGitHubSession(session), { ...session, account: { id: "7", label: "octo" } });
  for (const bad of [undefined, null, "gho_x", {}, { ...session, accessToken: "" }, { ...session, scopes: "repo" }, { ...session, scopes: [1] }, { ...session, account: undefined }, { ...session, account: { id: "", label: "octo" } }, { ...session, account: { id: 7 } }, { ...session, account: { id: {}, label: "octo" } }, { ...session, account: { id: "octo", label: "octo" } }, { ...session, account: { id: 7, label: "x".repeat(101) } }, { ...session, accessToken: "x".repeat(4097) }, { ...session, scopes: Array(33).fill("repo") }, { ...session, accessToken: "gho_x\npassword=y" }, { ...session, accessToken: "gho x" }, { ...session, scopes: [""] }, { ...session, scopes: ["x".repeat(101)] }]) {
    assert.equal(parseGitHubSession(bad), undefined, JSON.stringify(bad));
  }
});

test("the workbench's secrets in attach mode: in memory, with the session where the GitHub authentication extension reads its sessions", async () => {
  const secrets = attachedSecrets({ accessToken: "gho_x", scopes: ["repo"], account: { id: "7", label: "octo" } });
  assert.equal(secrets.type, "in-memory");
  assert.equal(GITHUB_SESSIONS_KEY, '{"extensionId":"vscode.github-authentication","key":"github.auth"}');
  assert.deepEqual(await secrets.keys(), [GITHUB_SESSIONS_KEY]);
  const [stored, ...rest] = JSON.parse((await secrets.get(GITHUB_SESSIONS_KEY))!);
  assert.equal(rest.length, 0);
  assert.equal(typeof stored.id, "string");
  assert.deepEqual({ ...stored, id: undefined }, { id: undefined, accessToken: "gho_x", account: { id: "7", label: "octo" }, scopes: ["repo"] });
  // Signing out in WebCode: gone from memory.
  await secrets.delete(GITHUB_SESSIONS_KEY);
  assert.equal(await secrets.get(GITHUB_SESSIONS_KEY), undefined);
  await secrets.set("other", "v");
  assert.deepEqual(await secrets.keys(), ["other"]);
});
