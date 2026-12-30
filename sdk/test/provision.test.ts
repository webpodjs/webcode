/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { EmbedError, embedUrl, openOnPod, partitionKey } from "../src/index.ts";

test("a site's partition: SHA-256 of its origin, the first 16 hex digits", () => {
  for (const origin of ["https://example.com", "http://localhost:8090", "https://dsh.webpod.top"]) {
    assert.equal(partitionKey(origin), createHash("sha256").update(origin).digest("hex").slice(0, 16), origin);
  }
  assert.equal(partitionKey("https://example.com"), "100680ad546ce6a5");
  // A URL: its origin's.
  assert.equal(partitionKey("https://example.com/a/b?c#d"), partitionKey("https://example.com"));
  assert.equal(partitionKey("HTTPS://Example.COM:443"), partitionKey("https://example.com"));
  assert.notEqual(partitionKey("https://a.example.com"), partitionKey("https://b.example.com"));
});

test("an embed with what the site gives waits for it: ?provision=1", () => {
  assert.equal(new URL(embedUrl({})).searchParams.get("provision"), null);
  for (const options of [{ github: null }, { settings: {} }, { profile: { contents: "{}" } }, { extensions: [] }, { github: () => undefined }]) {
    assert.equal(new URL(embedUrl(options)).searchParams.get("provision"), "1", JSON.stringify(options));
  }
});

/** A page with openOnPod's tab: what it opened, what it posted the tab, and the tab's messages. */
function page() {
  const listeners = new Set<(event: unknown) => void>();
  const posted: { message: any; origin: string; transfer?: unknown[] }[] = [];
  const opened: string[] = [];
  const tab = { closed: false, location: { set href(url: string) { opened.push(url); } }, postMessage: (message: unknown, origin: string, transfer?: unknown[]) => void posted.push({ message, origin, transfer }) };
  const g = globalThis as Record<string, unknown>;
  g.window = { open: (url: string) => (opened.push(url), tab) };
  g.location = { origin: "https://app.example" };
  g.addEventListener = (_: string, l: (event: unknown) => void) => void listeners.add(l);
  g.removeEventListener = (_: string, l: (event: unknown) => void) => void listeners.delete(l);
  const from = (origin: string, data: unknown) => {
    for (const l of [...listeners]) l({ source: tab, origin, data });
  };
  const shares: { revoked: boolean }[] = [];
  const pod = { share: () => { const s = { port: {} as MessagePort, revoked: false, revoke() { s.revoked = true; } }; shares.push(s); return s; } };
  return { tab, opened, posted, from, pod, shares, listeners };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const FEATURES = ["pod.attach", "github", "config.settings", "config.profile", "config.extensions", "partition"];

test("openOnPod: WebCode's tab in the site's partition, with what it gives", async () => {
  const p = page();
  const key = partitionKey("https://app.example");
  const site = "https://" + key + "-code.example";
  const done = openOnPod({ folder: "/workspace/app" }, p.pod, { origin: "https://code.example", github: () => ({ accessToken: "t", scopes: ["repo"], account: { id: 7, label: "octo" } }), settings: { "editor.fontSize": 15 }, extensions: ["a.b", { vsix: new Uint8Array([1]) }], profile: { name: "P", contents: { settings: "{}" } } });
  // WebCode's own attach page first, which names the partition origins: the tab goes on to the site's.
  assert.equal(new URL(p.opened[0]).origin, "https://code.example");
  assert.equal(new URL(p.opened[0]).searchParams.get("folder"), "/workspace/app");
  // (not the tab's origin yet)
  p.from(site, { type: "webcode-attach-ready", version: 1, features: FEATURES });
  assert.equal(p.opened.length, 1);
  p.from("https://code.example", { type: "webcode-attach-ready", version: 1, features: FEATURES, partitions: "https://{key}-code.example" });
  assert.equal(p.opened.length, 2);
  assert.equal(new URL(p.opened[1]).origin, site);
  assert.equal(new URL(p.opened[1]).pathname, "/embed/attach.html");
  assert.equal(new URL(p.opened[1]).searchParams.get("folder"), "/workspace/app");
  assert.equal(p.posted.length, 0);
  assert.equal(p.shares.length, 0);
  // Now WebCode's own origin is not the tab's.
  p.from("https://code.example", { type: "webcode-attach-ready", version: 1, features: FEATURES, partitions: "https://{key}-code.example" });
  assert.equal(p.opened.length, 2);
  p.from(site, { type: "webcode-attach-ready", version: 1, features: FEATURES });
  await tick();
  assert.equal(p.posted.length, 1);
  const { message, origin, transfer } = p.posted[0];
  assert.equal(origin, site);
  assert.equal(transfer?.length, 1);
  assert.equal(message.type, "webcode-attach");
  assert.deepEqual(message.github, { accessToken: "t", scopes: ["repo"], account: { id: "7", label: "octo" } });
  assert.deepEqual(message.provision, { settings: { "editor.fontSize": 15 }, extensions: [{ id: "a.b" }, { vsix: new Uint8Array([1]) }], profile: { name: "P", contents: '{"settings":"{}"}' } });
  p.from(site, { type: "webcode-attach-result" });
  const tab = await done;
  // The tab loads again: a new share, the earlier one revoked.
  p.from(site, { type: "webcode-attach-ready", version: 1, features: FEATURES });
  await tick();
  assert.equal(p.shares.length, 2);
  assert.ok(p.shares[0].revoked && !p.shares[1].revoked);
  tab.close();
  assert.ok(p.shares[1].revoked);
  assert.equal(p.listeners.size, 0);
});

test("openOnPod: shared, on WebCode's own origin; an earlier WebCode without what the site gives", async () => {
  const p = page();
  const done = openOnPod({ folder: "/w" }, p.pod, { origin: "https://code.example", partition: "shared", settings: { a: 1 } });
  assert.equal(new URL(p.opened[0]).origin, "https://code.example");
  // WebCode 0.6.0: no features (the pod, and github).
  p.from("https://code.example", { type: "webcode-attach-ready", version: 1 });
  await assert.rejects(done, (e: EmbedError) => e instanceof EmbedError && e.code === "ENOSYS" && /config\.settings/.test(e.message));
  assert.equal(p.posted.length, 0);
  assert.equal(p.shares.length, 0);
});

test("openOnPod: a WebCode without sites' partitions", async () => {
  const p = page();
  const done = openOnPod({ folder: "/w" }, p.pod, { origin: "https://code.example" });
  p.from("https://code.example", { type: "webcode-attach-ready", version: 1, features: ["pod.attach", "github", "config.settings", "config.profile", "config.extensions"] });
  await assert.rejects(done, (e: EmbedError) => e.code === "ENOSYS" && /partitions/.test(e.message));
  assert.equal(p.opened.length, 1);
  assert.equal(p.shares.length, 0);
});

test("openOnPod: the user does not open it (an error with its code)", async () => {
  const p = page();
  const site = "https://" + partitionKey("https://app.example") + "-code.example";
  const done = openOnPod({ folder: "/w" }, p.pod, { origin: "https://code.example" });
  p.from("https://code.example", { type: "webcode-attach-ready", version: 1, features: ["pod.attach", "partition"], partitions: "https://{key}-code.example" });
  p.from(site, { type: "webcode-attach-ready", version: 1, features: ["pod.attach", "partition"] });
  await tick();
  assert.equal(p.posted[0].message.github, undefined);
  assert.equal(p.posted[0].message.provision, undefined);
  p.from(site, { type: "webcode-attach-result", error: "the user did not open WebCode", code: "EPERM" });
  await assert.rejects(done, (e: EmbedError) => e.code === "EPERM");
  assert.ok(p.shares[0].revoked);
});
