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
  const sent: { type: string }[] = [];
  const tab = { postMessage(data: { type: string }) { sent.push(data); } };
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

test("openOnPod: a share for each load of WebCode's tab, the earlier one revoked; none after close()", async () => {
  const { sent, post } = page();
  const p = pod();
  const opening = openOnPod({ folder: "/workspace/app" }, p, { origin: ORIGIN });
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
  const opening = openOnPod({ folder: "/workspace/app" }, p, { origin: ORIGIN });
  post({ type: "webcode-attach-ready", version: 1 });
  post({ type: "webcode-attach-result", error: "https://app.example.com may not open WebCode on its pod" });
  await assert.rejects(opening, /may not open WebCode on its pod/);
  assert.equal(p.shares[0].revoked, true);
  post({ type: "webcode-attach-ready", version: 1 });
  assert.equal(p.shares.length, 1);
});
