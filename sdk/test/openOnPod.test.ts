/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { openOnPod } from "../src/index.ts";

const ORIGIN = "https://code.example.com";

/** This page's window as openOnPod uses it: window.open, and its message events. */
function page() {
  const events = new EventTarget();
  const sent: { type: string; github?: unknown }[] = [];
  const tab = { postMessage(data: { type: string; github?: unknown }) { sent.push(data); } };
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = { open: () => tab };
  g.addEventListener = events.addEventListener.bind(events);
  g.removeEventListener = events.removeEventListener.bind(events);
  const post = (data: unknown, source: unknown = tab, origin = ORIGIN) => {
    const event = new Event("message");
    Object.assign(event, { data, source, origin });
    events.dispatchEvent(event);
  };
  return { sent, post };
}

function pod() {
  const shares: { revoked: boolean }[] = [];
  return {
    shares,
    share() {
      const s = { revoked: false, port: {} as MessagePort, revoke() { s.revoked = true; } };
      shares.push(s);
      return s;
    },
  };
}

// WebCode's own origin (partition: "shared", for the origins its deployment lists), as before WebCode 0.7.0; a site's
// partition: provision.test.ts.
test("openOnPod: a share for each load of WebCode's tab, the earlier one revoked; none after close()", async () => {
  const { sent, post } = page();
  const p = pod();
  const opening = openOnPod({ folder: "/workspace/app" }, p, { origin: ORIGIN, partition: "shared" });
  post({ type: "webcode-attach-ready", version: 1 }, {});
  post({ type: "webcode-attach-ready", version: 1 }, undefined, "https://other.example.com");
  assert.equal(p.shares.length, 0, "only WebCode's tab, from its origin");
  post({ type: "webcode-attach-ready", version: 1 });
  post({ type: "webcode-attach-result" });
  const tab = await opening;
  assert.equal(p.shares.length, 1);
  assert.deepEqual(sent.map((m) => m.type), ["webcode-attach"]);
  // The tab loads again (Reload Window): it says it is ready again.
  post({ type: "webcode-attach-ready", version: 1 });
  assert.equal(p.shares.length, 2);
  assert.equal(p.shares[0].revoked, true);
  assert.equal(p.shares[1].revoked, false);
  assert.equal(sent.length, 2);
  tab.close();
  assert.equal(p.shares[1].revoked, true);
  post({ type: "webcode-attach-ready", version: 1 });
  assert.equal(p.shares.length, 2, "nothing after close()");
});

test("openOnPod: refused, the share is revoked and nothing more is shared", async () => {
  const { post } = page();
  const p = pod();
  const opening = openOnPod({ folder: "/workspace/app" }, p, { origin: ORIGIN, partition: "shared" });
  post({ type: "webcode-attach-ready", version: 1 });
  post({ type: "webcode-attach-result", error: "https://app.example.com may not open WebCode on its pod" });
  await assert.rejects(opening, /may not open WebCode on its pod/);
  assert.equal(p.shares[0].revoked, true);
  post({ type: "webcode-attach-ready", version: 1 });
  assert.equal(p.shares.length, 1);
});

test("openOnPod: the page's GitHub sign-in with each share, asked again for each load; none when it has none", async () => {
  const { sent, post } = page();
  const p = pod();
  type Session = { accessToken: string; scopes: string[]; account: { id: number; label: string } };
  let account: Session | undefined = { accessToken: "gho_a", scopes: ["repo", "workflow"], account: { id: 7, label: "octo" } };
  let pending: ((s: Session | undefined) => void) | undefined;
  const opening = openOnPod({ folder: "/workspace/app" }, p, { origin: ORIGIN, partition: "shared", github: () => (pending ? new Promise<Session | undefined>((resolve) => (pending = resolve)) : account) });
  post({ type: "webcode-attach-ready", version: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent[0].github, { accessToken: "gho_a", scopes: ["repo", "workflow"], account: { id: "7", label: "octo" } });
  post({ type: "webcode-attach-result" });
  const tab = await opening;
  // Signed out meanwhile: the next load gets none.
  account = undefined;
  post({ type: "webcode-attach-ready", version: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 2);
  assert.equal("github" in sent[1], false);
  // Closed before the sign-in is there: nothing is posted.
  pending = () => {};
  post({ type: "webcode-attach-ready", version: 1 });
  tab.close();
  pending({ accessToken: "gho_late", scopes: [], account: { id: 7, label: "octo" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 2);
  assert.equal(p.shares.at(-1)!.revoked, true);
});

test("openOnPod: a session given as it is", async () => {
  const { sent, post } = page();
  const opening = openOnPod({ folder: "/workspace/app" }, pod(), { origin: ORIGIN, partition: "shared", github: { accessToken: "gho_b", scopes: ["repo"], account: { id: "9", label: "cat" } } });
  post({ type: "webcode-attach-ready", version: 1 });
  assert.deepEqual(sent[0].github, { accessToken: "gho_b", scopes: ["repo"], account: { id: "9", label: "cat" } });
  post({ type: "webcode-attach-result" });
  (await opening).close();
});
