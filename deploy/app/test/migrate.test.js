import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { handleMigrate, migratePage } from "../src/migrate.js";
import worker from "../src/worker.js";

const APP = "https://code.webpod.top";
const opts = { app: APP, moved: ["webpod.top"] };

test("/_migrate.html: on a former host only, when the app's origin is set", async () => {
  assert.equal(await handleMigrate(new Request("https://code.webpod.top/_migrate.html"), opts), null);
  assert.equal(await handleMigrate(new Request("https://webpod.top/_migrate.html"), { app: "", moved: ["webpod.top"] }), null);
  assert.equal(await handleMigrate(new Request("https://webpod.top/other.html"), opts), null);
  const r = await handleMigrate(new Request("https://webpod.top/_migrate.html"), opts);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  const csp = r.headers.get("Content-Security-Policy");
  assert.match(csp, /frame-ancestors https:\/\/code\.webpod\.top$/);
  assert.match(csp, /default-src 'none'/);
  // its one script, by its hash
  const html = await r.text();
  const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.ok(csp.includes("'sha256-" + createHash("sha256").update(script).digest("base64") + "'"));
  assert.equal((await handleMigrate(new Request("https://webpod.top/_migrate.html", { method: "POST" }), opts)).status, 405);
});

test("its script answers the app's origin only, and its parent only", () => {
  const html = migratePage(APP);
  assert.match(html, /const APP = "https:\/\/code\.webpod\.top";/);
  assert.match(html, /e\.origin !== APP \|\| e\.source !== parent/);
  assert.doesNotMatch(html, /postMessage\([^)]*"\*"/);
});

test("the Worker serves it on the former host", async () => {
  const env = { APP_ORIGIN: APP, MOVED_HOSTS: "webpod.top" };
  assert.equal((await worker.fetch(new Request("https://webpod.top/_migrate.html"), env)).status, 200);
});
