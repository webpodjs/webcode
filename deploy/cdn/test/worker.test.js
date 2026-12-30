import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handleImage, target } from "../src/image.js";
import worker from "../src/worker.js";

const CDN = "https://0123abcd.cdn.example";
const req = (q, init) => new Request(CDN + "/_img" + q, init);
const up = (body, type, extra = {}) => async (url, init) => {
  up.last = { url: String(url), init };
  return new Response(body, { status: extra.status ?? 200, headers: { "Content-Type": type, ...(extra.headers ?? {}) } });
};

test("target: https URLs of public host names only", () => {
  assert.equal(String(target("https://img.shields.io/badge/a.svg")), "https://img.shields.io/badge/a.svg");
  for (const u of [null, "", "http://a.example/x.png", "https://localhost/x.png", "https://a.localhost/x", "https://127.0.0.1/x", "https://[::1]/x", "https://intranet/x", "https://u:p@a.example/x", "javascript:alert(1)", "nonsense"]) {
    assert.equal(target(u), null, String(u));
  }
});

test("an image is answered with CORP, a day of cache, and no script", async () => {
  const r = await handleImage(req("?url=" + encodeURIComponent("https://img.example/a.png")), { fetch: up("PNG", "image/png", { headers: { "Set-Cookie": "a=b" } }) });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "PNG");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal(r.headers.get("Cache-Control"), "public, max-age=86400");
  assert.match(r.headers.get("Content-Security-Policy"), /sandbox/);
  assert.equal(r.headers.get("Set-Cookie"), null);
  assert.equal(up.last.init.credentials, "omit");
});

test("not an image 415, too large 413, upstream errors, bad urls, methods", async () => {
  const q = "?url=" + encodeURIComponent("https://img.example/a");
  assert.equal((await handleImage(req(q), { fetch: up("<html>", "text/html") })).status, 415);
  assert.equal((await handleImage(req(q), { fetch: up("x", "image/png", { headers: { "Content-Length": String(11 * 1024 * 1024) } }) })).status, 413);
  assert.equal((await handleImage(req(q), { fetch: up("", "text/plain", { status: 404 }) })).status, 404);
  assert.equal((await handleImage(req(q), { fetch: up("", "text/plain", { status: 500 }) })).status, 502);
  assert.equal((await handleImage(req(q), { fetch: async () => { throw new Error("x"); } })).status, 502);
  assert.equal((await handleImage(req("?url=http%3A%2F%2Fa.example%2Fx.png"))).status, 400);
  assert.equal((await handleImage(req(q, { method: "POST" }))).status, 405);
  assert.equal(await handleImage(new Request(CDN + "/other")), null);
});

test("a body without a length is cut at the limit", async () => {
  const big = new ReadableStream({ start(c) { for (let i = 0; i < 11; i++) c.enqueue(new Uint8Array(1024 * 1024)); c.close(); } });
  const r = await handleImage(req("?url=" + encodeURIComponent("https://img.example/a.gif")), { fetch: async () => new Response(big, { headers: { "Content-Type": "image/gif" } }) });
  assert.equal(r.status, 200);
  await assert.rejects(r.arrayBuffer());
});

test("worker: 404 / 405 otherwise, isolated and embeddable", async () => {
  const r = await worker.fetch(new Request(CDN + "/stable/abc/out/missing.js"));
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal((await worker.fetch(new Request(CDN + "/x", { method: "PUT" }))).status, 405);
});

test("worker: what it answers itself is no document and no redirect, below site/ too", async () => {
  for (const path of ["/site/stable/abc/out/missing.html", "/stg/site/stable/abc/out/vs/workbench/contrib/webview/browser/pre", "/site/", "/x"]) {
    for (const method of ["GET", "POST"]) {
      const r = await worker.fetch(new Request(CDN + path, { method }));
      assert.ok(r.status === 404 || r.status === 405, path);
      assert.equal(r.headers.get("Location"), null, path);
      assert.equal(r.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox", path);
      assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff", path);
    }
  }
});

test("the static files: no redirect (html_handling none, for every environment), the site/ copies' frame-src", () => {
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^\[assets\]\ndirectory = "dist\/public"\nhtml_handling = "none"$/m);
  // One [assets], the top level's, which the environments inherit.
  assert.equal(toml.match(/^\[(?:env\.[^\]]+\.)?assets\]/gm).length, 1);
  assert.doesNotMatch(toml, /not_found_handling|_redirects/);
  const headers = readFileSync(new URL("../_headers", import.meta.url), "utf8");
  for (const path of ["/site/*", "/stg/site/*"]) {
    assert.match(headers, new RegExp("^" + path.replace(/[*/]/g, "\\$&") + "\\n  Content-Security-Policy: frame-src https://\\*\\.webpodjs\\.com/site/ https://\\*\\.webpodjs\\.com/stg/site/; object-src 'none'$", "m"));
  }
});
