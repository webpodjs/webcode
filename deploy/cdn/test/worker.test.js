import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handleImage, target } from "../src/image.js";
import worker, { isParent, parentOriginHash, siteDocument, siteFrameSrc } from "../src/worker.js";

const SITE_FRAME_SRC = siteFrameSrc();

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
  assert.match(toml, /^\[assets\]\ndirectory = "dist\/public"\nhtml_handling = "none"\nbinding = "ASSETS"\n/m);
  // The Worker first for the sites' documents only.
  assert.match(toml, /^run_worker_first = \["\/site\/\*\.html", "\/stg\/site\/\*\.html"\]$/m);
  // One [assets], the top level's, which the environments inherit.
  assert.equal(toml.match(/^\[(?:env\.[^\]]+\.)?assets\]/gm).length, 1);
  assert.doesNotMatch(toml, /not_found_handling|_redirects/);
  assert.match(toml, /^\[env\.production\.vars\]\nSITE_PARENTS = "https:\/\/\{key\}-code\.webpodapps\.top"$/m);
  assert.match(toml, /^\[env\.staging\.vars\]\nSITE_PARENTS = "https:\/\/\{key\}-code-staging\.webpodapps\.top"$/m);
  const headers = readFileSync(new URL("../_headers", import.meta.url), "utf8");
  for (const path of ["/site/*", "/stg/site/*"]) {
    assert.ok(headers.includes(path + "\n  Content-Security-Policy: " + SITE_FRAME_SRC + "; frame-ancestors 'self' https://*.webpodapps.top\n"), path);
  }
});

const PARENTS = "https://{key}-code.webpodapps.top https://{key}-code-staging.webpodapps.top";
const TAB = "https://0123456789abcdef-code.webpodapps.top";
const OTHER = "https://fedcba9876543210-code.webpodapps.top";
const PRE = "/site/stable/abc/out/vs/workbench/contrib/webview/browser/pre/";
const HOST_IFRAME = "/site/stable/abc/out/vs/workbench/services/extensions/worker/webWorkerExtensionHostIframe.html";

/** A webview's index.html as VS Code names it for `parent` (webviewElement.ts: {{uuid}} the hash, origin the salt). */
async function webviewUrl(parent, salt = "6a1b0c2d-0000-4000-8000-000000000001", prefix = "") {
  return "https://" + (await parentOriginHash(parent, salt)) + ".webpodjs.com" + prefix + PRE + "index.html?id=1&origin=" + salt + "&parentOrigin=" + encodeURIComponent(parent);
}
/** The extension host's iframe as VS Code names it (webWorkerExtensionHost.ts: v--<hash>, parentOrigin and salt). */
async function hostUrl(parent, salt = "9f8e7d6c-0000-4000-8000-000000000002") {
  return "https://v--" + (await parentOriginHash(parent, salt)) + ".webpodjs.com" + HOST_IFRAME + "?vscodeWebWorkerExtHostId=x&parentOrigin=" + encodeURIComponent(parent) + "&salt=" + salt;
}

test("parentOriginHash: VS Code's (52 base-32 digits of SHA-256 of {parentOrigin, salt}), one DNS label", async () => {
  const h = await parentOriginHash(TAB, "s");
  assert.match(h, /^[0-9a-v]{52}$/);
  assert.equal(h, await parentOriginHash(TAB, "s"));
  assert.notEqual(h, await parentOriginHash(OTHER, "s"));
  assert.notEqual(h, await parentOriginHash(TAB, "t"));
  // The extension host's name is "v--" and the hash: 55 characters, under DNS's 63.
  assert.ok(("v--" + h).length <= 63);
});

test("isParent: a partition's origin, 16 hex digits for its key", () => {
  assert.equal(isParent(PARENTS, TAB), true);
  assert.equal(isParent(PARENTS, "https://0123456789abcdef-code-staging.webpodapps.top"), true);
  for (const o of ["https://code.webpod.top", "https://0123456789ABCDEF-code.webpodapps.top", "https://0123-code.webpodapps.top", "https://x.0123456789abcdef-code.webpodapps.top", "http://0123456789abcdef-code.webpodapps.top", TAB + ":8443"]) {
    assert.equal(isParent(PARENTS, o), false, o);
  }
  assert.equal(isParent("", TAB), false);
  assert.equal(isParent(undefined, TAB), false);
});

test("siteDocument: a workbench frame's document is framed by its parent alone, a partition", async () => {
  for (const url of [await webviewUrl(TAB), await hostUrl(TAB)]) {
    assert.equal(await siteDocument(url, PARENTS), SITE_FRAME_SRC + "; frame-ancestors " + TAB, url);
  }
  // Staging's copies, with a staging partition for parent.
  const stg = "https://0123456789abcdef-code-staging.webpodapps.top";
  assert.equal(await siteDocument(await webviewUrl(stg, "s", "/stg"), PARENTS), SITE_FRAME_SRC + "; frame-ancestors " + stg);
});

test("siteDocument: none (404) for a frame named after another parent, a parent that is no partition, no parent or salt", async () => {
  // Another site's name with this site's parent, and the other way round.
  const mine = new URL(await webviewUrl(TAB, "s"));
  const theirs = new URL(await webviewUrl(OTHER, "s"));
  mine.hostname = theirs.hostname;
  assert.equal(await siteDocument(mine.href, PARENTS), null);
  const host = new URL(await hostUrl(TAB, "s"));
  host.searchParams.set("salt", "other");
  assert.equal(await siteDocument(host.href, PARENTS), null);
  // The extension host's name without its marker, a webview's with one.
  const bare = new URL(await hostUrl(TAB, "s"));
  bare.hostname = bare.hostname.slice(3);
  assert.equal(await siteDocument(bare.href, PARENTS), null);
  // WebCode's own origin, or any site, as parent: not below site/.
  for (const parent of ["https://code.webpod.top", "https://evil.example"]) {
    assert.equal(await siteDocument(await webviewUrl(parent), PARENTS), null, parent);
    assert.equal(await siteDocument(await hostUrl(parent), PARENTS), null, parent);
  }
  const noParent = new URL(await webviewUrl(TAB));
  noParent.searchParams.delete("parentOrigin");
  assert.equal(await siteDocument(noParent.href, PARENTS), null);
  const noSalt = new URL(await webviewUrl(TAB));
  noSalt.searchParams.delete("origin");
  assert.equal(await siteDocument(noSalt.href, PARENTS), null);
  // Without partitions (SITE_PARENTS empty: the top level), none at all.
  assert.equal(await siteDocument(await webviewUrl(TAB), ""), null);
  assert.equal(await siteDocument("https://x.webpodjs.com" + PRE + "fake.html?id=1", ""), null);
});

test("siteDocument: the other documents there are framed in a partition's tab, by their own origin", async () => {
  assert.equal(await siteDocument("https://x.webpodjs.com" + PRE + "fake.html?id=1", PARENTS), SITE_FRAME_SRC + "; frame-ancestors 'self' https://*.webpodapps.top");
  // Not below site/, or not a document: not this function's.
  assert.equal(await siteDocument("https://x.webpodjs.com/stable/abc/out/vs/workbench/contrib/webview/browser/pre/index.html", PARENTS), null);
  assert.equal(await siteDocument("https://x.webpodjs.com" + PRE + "service-worker.js", PARENTS), null);
});

/** Static assets that answer every path with a document of it. */
const ASSETS = { fetch: async (req) => new Response("<!doctype html>" + new URL(req.url).pathname, { headers: { "Content-Type": "text/html", "Content-Security-Policy": "frame-src static" } }) };

test("worker: a site's frame document with its parent's frame-ancestors; another site's, or a keyless one, 404 and no document", async () => {
  const env = { ASSETS, SITE_PARENTS: PARENTS };
  const ok = await worker.fetch(new Request(await hostUrl(TAB)), env);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /webWorkerExtensionHostIframe/);
  assert.equal(ok.headers.get("Content-Security-Policy"), SITE_FRAME_SRC + "; frame-ancestors " + TAB);
  const wrong = new URL(await hostUrl(TAB));
  wrong.searchParams.set("parentOrigin", OTHER);
  for (const url of [wrong.href, await hostUrl("https://code.webpod.top")]) {
    const r = await worker.fetch(new Request(url), env);
    assert.equal(r.status, 404, url);
    assert.equal(r.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox", url);
  }
  // A missing file stays a 404 that is no document.
  const missing = await worker.fetch(new Request(await webviewUrl(TAB)), { SITE_PARENTS: PARENTS, ASSETS: { fetch: async () => new Response("", { status: 404 }) } });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
});
