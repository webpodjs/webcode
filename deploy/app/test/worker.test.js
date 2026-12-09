import assert from "node:assert/strict";
import { test } from "node:test";
import { fillDisplayNames, handleGallery, rewriteUrls } from "../src/gallery.js";
import worker from "../src/worker.js";

const APP = "https://app.example";

/** A fake upstream that records requests and answers from a table. */
function upstream(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const a = answers[new URL(url).pathname] ?? { status: 404, body: "nope", type: "text/plain" };
    return new Response(a.body, { status: a.status ?? 200, headers: { "Content-Type": a.type ?? "application/json", ...(a.headers ?? {}) } });
  };
  return { calls, fetch };
}

const req = (path, init) => new Request(APP + path, init);

test("only paths below the mount point are handled", async () => {
  const u = upstream({});
  assert.equal(await handleGallery(req("/index.html"), u), null);
  assert.equal(await handleGallery(req("/_galleryx/vscode/item"), u), null);
  assert.equal(u.calls.length, 0);
});

test("extensionquery: POST forwarded with its body and allowed headers; asset URLs point back here", async () => {
  const body = '{"results":[{"extensions":[{"versions":[{"assetUri":"https://open-vsx.org/vscode/asset/a/b/1.0.0","files":[{"source":"https:\\/\\/open-vsx.org\\/api\\/a\\/b\\/1.0.0\\/file\\/icon.png"}]}]}]}]}';
  const u = upstream({ "/vscode/gallery/extensionquery": { body } });
  const r = await handleGallery(req("/_gallery/vscode/gallery/extensionquery", {
    method: "POST",
    headers: { "content-type": "application/json", "x-market-user-id": "secret-id", cookie: "a=b", "x-client-name": "WebCode" },
    body: "{\"filters\":[]}",
  }), u);
  assert.equal(r.status, 200);
  assert.equal(u.calls[0].url, "https://open-vsx.org/vscode/gallery/extensionquery");
  assert.equal(u.calls[0].init.method, "POST");
  assert.equal(new TextDecoder().decode(u.calls[0].init.body), "{\"filters\":[]}");
  const sent = u.calls[0].init.headers;
  assert.equal(sent.get("x-client-name"), "WebCode");
  assert.equal(sent.get("x-market-user-id"), null);
  assert.equal(sent.get("cookie"), null);
  const text = await r.text();
  assert.match(text, /https:\/\/app\.example\/_gallery\/vscode\/asset\/a\/b\/1\.0\.0/);
  assert.match(text, /https:\\\/\\\/app\.example\\\/_gallery\\\/api/);
  assert.doesNotMatch(text, /open-vsx\.org/);
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
});

test("a version's files are cached for a week, with the query string kept", async () => {
  const u = upstream({ "/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default": { body: "PNG", type: "image/png", headers: { "Set-Cookie": "x=y" } } });
  const r = await handleGallery(req("/_gallery/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default?redirect=true"), u);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "PNG");
  assert.equal(r.headers.get("Cache-Control"), "public, max-age=604800");
  assert.equal(r.headers.get("Set-Cookie"), null);
  assert.equal(u.calls[0].url, "https://open-vsx.org/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default?redirect=true");
  assert.deepEqual(u.calls[0].init.cf, { cacheEverything: true, cacheTtl: 604800 });
});

test("latest and the search API are not cached as immutable", async () => {
  const u = upstream({ "/api/esbenp/prettier-vscode/latest": { body: "{}", headers: { "Cache-Control": "no-cache, public" } } });
  const r = await handleGallery(req("/_gallery/api/esbenp/prettier-vscode/latest"), u);
  assert.equal(r.headers.get("Cache-Control"), "no-cache, public");
  assert.equal(u.calls[0].init.cf, undefined);
});

test("unknown paths 404, wrong methods 405, preflight 204, oversized queries 413, upstream down 502", async () => {
  const u = upstream({});
  assert.equal((await handleGallery(req("/_gallery/admin"), u)).status, 404);
  assert.equal((await handleGallery(req("/_gallery/vscode/gallery/extensionquery"), u)).status, 405);
  assert.equal((await handleGallery(req("/_gallery/vscode/unpkg/a/b/1.0.0/x", { method: "DELETE" }), u)).status, 405);
  const pre = await handleGallery(req("/_gallery/vscode/gallery/extensionquery", { method: "OPTIONS" }), u);
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get("Access-Control-Allow-Headers"), /x-market-client-id/);
  const big = await handleGallery(req("/_gallery/vscode/gallery/extensionquery", { method: "POST", body: "x".repeat(70000) }), u);
  assert.equal(big.status, 413);
  assert.equal(u.calls.length, 0);
  const down = await handleGallery(req("/_gallery/vscode/item?itemName=a.b"), { fetch: async () => { throw new Error("down"); } });
  assert.equal(down.status, 502);
});

test("HEAD has no body; a custom upstream is used as is", async () => {
  const u = upstream({ "/vscode/unpkg/a/b/1.0.0/extension/package.json": { body: "{}" } });
  const r = await handleGallery(req("/_gallery/vscode/unpkg/a/b/1.0.0/extension/package.json", { method: "HEAD" }), { ...u, upstream: "https://mirror.example/" });
  assert.equal(r.status, 200);
  assert.equal(r.body, null);
  assert.equal(u.calls[0].url, "https://mirror.example/vscode/unpkg/a/b/1.0.0/extension/package.json");
});

test("extensions without a display name get their name, publishers theirs; other JSON is left alone", async () => {
  const body = JSON.stringify({ results: [{ extensions: [
    { extensionName: "MagicPython", displayName: null, publisher: { publisherName: "magicstack", displayName: null } },
    { extensionName: "yaml", displayName: "YAML", publisher: { publisherName: "redhat", displayName: "Red Hat" } },
  ] }] });
  const u = upstream({ "/vscode/gallery/extensionquery": { body }, "/vscode/gallery/magicstack/MagicPython/latest": { body: '{"extensionName":"MagicPython","displayName":null}' } });
  const q = await (await handleGallery(req("/_gallery/vscode/gallery/extensionquery", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), u)).json();
  assert.deepEqual(q.results[0].extensions.map((e) => [e.displayName, e.publisher.displayName]), [["MagicPython", "magicstack"], ["YAML", "Red Hat"]]);
  const latest = await (await handleGallery(req("/_gallery/vscode/gallery/magicstack/MagicPython/latest"), u)).json();
  assert.equal(latest.displayName, "MagicPython");
  assert.equal(fillDisplayNames("not json"), "not json");
  assert.equal(fillDisplayNames('{"a":null}'), '{"a":null}');
});

test("rewriteUrls: plain and escaped forms", () => {
  assert.equal(rewriteUrls('"https://open-vsx.org/x" "https:\\/\\/open-vsx.org\\/y"', "https://open-vsx.org", "https://a/_g"),
    '"https://a/_g/x" "https:\\/\\/a\\/_g\\/y"');
});

test("worker: gallery under /_gallery, 404 / 405 otherwise, isolated", async () => {
  const r = await worker.fetch(req("/missing"), {});
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal((await worker.fetch(req("/missing", { method: "POST" }), {})).status, 405);
  assert.equal((await worker.fetch(req("/_gallery/nope"), {})).status, 404);
});
