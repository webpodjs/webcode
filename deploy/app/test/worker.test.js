import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheTtl, fillDisplayNames, handleGallery, memoryCache, rewriteUrls } from "../src/gallery.js";
import { readdirSync, readFileSync } from "node:fs";
import worker, { fileHeaders, isPartition, partitionLike, siteCsp } from "../src/worker.js";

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

test("a version's files are kept by browsers for good, with the query string kept", async () => {
  const u = upstream({ "/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default": { body: "PNG", type: "image/png", headers: { "Set-Cookie": "x=y" } } });
  const r = await handleGallery(req("/_gallery/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default?redirect=true"), u);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "PNG");
  assert.equal(r.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(r.headers.get("Set-Cookie"), null);
  assert.equal(u.calls[0].url, "https://open-vsx.org/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.Icons.Default?redirect=true");
  assert.equal(r.headers.get("X-WebCode-Cache"), null);
});

const VSIX = "/vscode/asset/esbenp/prettier-vscode/12.4.0/Microsoft.VisualStudio.Services.VSIXPackage";

test("the cache: a version's files for 30 days, then from the cache; a range or a conditional request goes upstream", async () => {
  const u = upstream({ [VSIX]: { body: "PK-zip", type: "application/octet-stream" } });
  const puts = [];
  const cache = memoryCache();
  const spy = { match: (r) => cache.match(r), put: async (r, res) => { puts.push([r.url, res.headers.get("Cache-Control")]); await cache.put(r, res); } };
  const first = await handleGallery(req("/_gallery" + VSIX + "?targetPlatform=universal"), { ...u, cache: spy });
  assert.equal(first.headers.get("X-WebCode-Cache"), "miss");
  assert.equal(await first.text(), "PK-zip");
  assert.deepEqual(puts, [[APP + "/_gallery" + VSIX + "?targetPlatform=universal", "public, max-age=2592000"]]);
  const second = await handleGallery(req("/_gallery" + VSIX + "?targetPlatform=universal"), { ...u, cache: spy });
  assert.equal(second.headers.get("X-WebCode-Cache"), "hit");
  assert.equal(second.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(await second.text(), "PK-zip");
  assert.equal(u.calls.length, 1);
  // Another platform's package is another key; a range and a revalidation go upstream, not kept.
  await handleGallery(req("/_gallery" + VSIX + "?targetPlatform=alpine-x64"), { ...u, cache: spy });
  await handleGallery(req("/_gallery" + VSIX + "?targetPlatform=universal", { headers: { range: "bytes=0-1" } }), { ...u, cache: spy });
  await handleGallery(req("/_gallery" + VSIX + "?targetPlatform=universal", { headers: { "if-none-match": "\"e\"" } }), { ...u, cache: spy });
  assert.equal(u.calls.length, 4);
  assert.equal(puts.length, 2);
});

test("the cache: queries by their body and the latest versions for 5 minutes; errors are not kept", async () => {
  const u = upstream({ "/vscode/gallery/extensionquery": { body: '{"results":[]}' }, "/vscode/gallery/a/b/latest": { body: "{}" } });
  const cache = memoryCache();
  const waited = [];
  const query = (body) => handleGallery(req("/_gallery/vscode/gallery/extensionquery", { method: "POST", headers: { "content-type": "application/json" }, body }), { ...u, cache, waitUntil: (p) => waited.push(p) });
  assert.equal((await query('{"filters":[1]}')).headers.get("X-WebCode-Cache"), "miss");
  await Promise.all(waited);
  assert.equal((await query('{"filters":[1]}')).headers.get("X-WebCode-Cache"), "hit");
  assert.equal((await query('{"filters":[2]}')).headers.get("X-WebCode-Cache"), "miss");
  assert.equal(u.calls.length, 2);
  assert.equal(cacheTtl("POST", "/vscode/gallery/extensionquery"), 300);
  assert.equal(cacheTtl("GET", "/vscode/gallery/a/b/latest"), 300);
  assert.equal(cacheTtl("GET", "/api/esbenp/prettier-vscode/12.4.0/file/esbenp.prettier-vscode-12.4.0.vsix"), 2592000);
  assert.equal(cacheTtl("GET", "/vscode/item"), 0);
  const missing = await handleGallery(req("/_gallery/vscode/gallery/c/d/latest"), { ...u, cache });
  assert.equal(missing.status, 404);
  assert.equal((await handleGallery(req("/_gallery/vscode/gallery/c/d/latest"), { ...u, cache })).headers.get("X-WebCode-Cache"), "miss");
});

test("memoryCache: an answer for its max-age, none too large, the oldest out first", async () => {
  const cache = memoryCache(40);
  const key = (n) => new Request("https://app.example/" + n);
  const answer = (body, age = 60) => new Response(body, { headers: { "Cache-Control": "public, max-age=" + age } });
  for (let n = 1; n <= 5; n++) await cache.put(key(n), answer("012345678" + n));
  assert.equal(await cache.match(key(1)), undefined);
  assert.equal(await (await cache.match(key(5))).text(), "0123456785");
  assert.equal(await (await cache.match(key(2))).text(), "0123456782");
  await cache.put(key(6), answer("x".repeat(11)));
  assert.equal(await cache.match(key(6)), undefined);
  await cache.put(key(7), answer("x", 0));
  assert.equal(await cache.match(key(7)), undefined);
});

test("latest and the search API are not kept by browsers as immutable", async () => {
  const u = upstream({ "/api/esbenp/prettier-vscode/latest": { body: "{}", headers: { "Cache-Control": "no-cache, public" } } });
  const r = await handleGallery(req("/_gallery/api/esbenp/prettier-vscode/latest"), u);
  assert.equal(r.headers.get("Cache-Control"), "no-cache, public");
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

test("a connection dropped in a JSON answer is asked for once more; twice is a 502", async () => {
  let calls = 0;
  const cut = () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"res')); c.error(new TypeError("terminated")); } }), { headers: { "Content-Type": "application/json" } });
  const flaky = async (_url, init) => (++calls === 1 ? cut() : new Response(new Uint8Array(init.body).length ? '{"results":[]}' : "", { headers: { "Content-Type": "application/json" } }));
  const r = await handleGallery(req("/_gallery/vscode/gallery/extensionquery", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), { fetch: flaky });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '{"results":[]}');
  assert.equal(calls, 2);
  calls = 0;
  const failed = await handleGallery(req("/_gallery/vscode/gallery/a/b/latest"), { fetch: async () => (calls++, cut()) });
  assert.equal(failed.status, 502);
  assert.equal(calls, 2);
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

test("worker: / is the page, index.html, with the page's headers", async () => {
  const asked = [];
  const ASSETS = { fetch: async (r) => (asked.push(new URL(r.url).pathname), new Response("<!doctype html>", { headers: { "Content-Type": "text/html", ETag: '"p"' } })) };
  const r = await worker.fetch(req("/?repo=github.com/a/b"), { ASSETS });
  assert.deepEqual(asked, ["/index.html"]);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "<!doctype html>");
  assert.equal(r.headers.get("ETag"), '"p"');
  assert.equal(r.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.equal(r.headers.get("Content-Security-Policy"), "frame-ancestors 'none'");
  assert.equal((await worker.fetch(req("/other"), { ASSETS })).status, 404);
});

test("worker: the page on WebCode's former host (MOVED_HOSTS) goes to APP_ORIGIN with its query; the embed page stays", async () => {
  const ASSETS = { fetch: async () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }) };
  const env = { ASSETS, MOVED_HOSTS: "webpod.top", APP_ORIGIN: "https://code.webpod.top" };
  const old = (path) => worker.fetch(new Request("https://webpod.top" + path), env);
  const r = await old("/?repo=github.com/a/b&file=x.ts");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "https://code.webpod.top/?repo=github.com/a/b&file=x.ts");
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.equal((await old("/")).headers.get("Location"), "https://code.webpod.top/");
  assert.equal((await old("/embed/?repo=github.com/a/b")).status, 200);
  // the new host, and a host not listed: the page
  assert.equal((await worker.fetch(new Request("https://code.webpod.top/?repo=github.com/a/b"), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://webpod.top/"), { ASSETS, MOVED_HOSTS: "webpod.top" })).status, 200);
});

test("worker: /embed/ is the embed page, which other sites may frame; /embed goes there", async () => {
  const asked = [];
  const ASSETS = { fetch: async (r) => (asked.push(new URL(r.url).pathname), new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } })) };
  const r = await worker.fetch(req("/embed/?repo=github.com/a/b"), { ASSETS });
  assert.deepEqual(asked, ["/embed/index.html"]);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal(r.headers.get("Content-Security-Policy"), null);
  assert.equal(r.headers.get("Document-Isolation-Policy"), "isolate-and-require-corp");
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  const moved = await worker.fetch(req("/embed?repo=github.com/a/b"), { ASSETS });
  assert.equal(moved.status, 308);
  assert.equal(moved.headers.get("Location"), "/embed/?repo=github.com/a/b");
  // The embed's other files: the static assets' (through the Worker: run_worker_first).
  assert.equal((await worker.fetch(req("/embed/sdk.js"), { ASSETS })).status, 200);
});

test("worker: a site's partition answers neither the app's pages, the embed nor sign-in; the attach page, the preview tab, the gallery and the files it does", async () => {
  const asked = [];
  const ASSETS = { fetch: async (r) => (asked.push(new URL(r.url).pathname), new Response("x", { headers: { "Content-Type": "text/html" } })) };
  const env = { ASSETS, GITHUB_CLIENT_ID: "id", PARTITIONS: "https://{key}-code.example", SITE_FRAMES: "https://*.frames.example/site/" };
  const site = (path, init) => worker.fetch(new Request("https://0123456789abcdef-code.example" + path, init), env);
  assert.equal((await site("/")).status, 404);
  for (const path of ["/embed/", "/embed/index.html", "/embed/index.html?attach=1", "/embed/handoff.html", "/embed/sdk.js", "/index.html", "/callback.html", "/vscode/out/x.html", "/_migrate.html"]) {
    const r = await site(path);
    assert.equal(r.status, 404, path);
    // (every answer there, with the sites' Content-Security-Policy)
    assert.match(r.headers.get("Content-Security-Policy") ?? "", /^frame-src 'self' https:\/\/\*\.frames\.example\/site\/ https:\/\/\*\.webpodsandbox\.top; object-src 'none'/, path);
  }
  assert.equal((await site("/_auth/github/login/device/code", { method: "POST" })).status, 405);
  assert.deepEqual(asked, []);
  // The attach page (/embed/* comes to the Worker first: run_worker_first), not isolated, not framed.
  const attach = await site("/embed/attach.html?folder=/workspace");
  assert.equal(attach.status, 200);
  assert.ok(asked.length > 0 && asked.every((p) => p.startsWith("/embed/attach.html")), asked.join());
  asked.length = 0;
  assert.equal(attach.headers.get("Cross-Origin-Opener-Policy"), null);
  assert.equal(attach.headers.get("Document-Isolation-Policy"), null);
  assert.equal(attach.headers.get("Content-Security-Policy"), "frame-src 'self' https://*.frames.example/site/ https://*.webpodsandbox.top; object-src 'none'; frame-ancestors 'none'");
  // The preview tab (a preview of the tab's, full-window), isolated as on WebCode's own origin, not framed; the execution
  // origin in none of them.
  const preview = await site("/preview.html?url=https://0123.webpodsandbox.top/&pod=attached-0123456789abcdef&port=5173");
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(preview.headers.get("Content-Security-Policy"), siteCsp(env.SITE_FRAMES, true));
  assert.doesNotMatch(preview.headers.get("Content-Security-Policy"), /webpodexec|exec\./);
  // The app's files there: through the Worker (run_worker_first: true), with the policy too.
  const script = await site("/assets/main-abc.js");
  assert.equal(script.status, 200);
  assert.equal(script.headers.get("Content-Security-Policy"), siteCsp(env.SITE_FRAMES, false));
  assert.equal(script.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(siteCsp("", true), "frame-src 'self' https://*.webpodsandbox.top; object-src 'none'; frame-ancestors 'none'");
  assert.equal(attach.headers.get("Cache-Control"), "no-store");
  assert.equal((await site("/_gallery/nope")).status, 404);
  // A host of the route's that is no partition: nothing.
  for (const host of ["0123456789abcdeg-code.example", "foo-code.example", "a.0123456789abcdef-code.example", "0123456789abcdef0-code.example"]) {
    assert.equal((await worker.fetch(new Request("https://" + host + "/"), env)).status, 404, host);
    assert.equal((await worker.fetch(new Request("https://" + host + "/embed/attach.html"), env)).status, 404, host);
  }
  assert.equal((await worker.fetch(new Request("http://0123456789abcdef-code.example/"), env)).status, 404, "http");
  // (a host's name is lower case in a URL)
  assert.equal((await worker.fetch(new Request("https://0123456789ABCDEF-code.example/"), env)).status, 404, "upper case: the partition's");
  // Other hosts: the app.
  for (const host of ["0123456789abcdef-code.example.other", "code.example", "0123456789abcdef-code-staging.example"]) {
    assert.equal((await worker.fetch(new Request("https://" + host + "/"), env)).status, 200, host);
  }
  // The app's embed page and its files, through the Worker, with their headers.
  const embed = await worker.fetch(new Request("https://code.example/embed/index.html"), env);
  assert.equal(embed.status, 200);
  assert.equal(embed.headers.get("Document-Isolation-Policy"), "isolate-and-require-corp");
  assert.equal(embed.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  const handoff = await worker.fetch(new Request("https://code.example/embed/handoff.html"), env);
  assert.equal(handoff.headers.get("Cross-Origin-Embedder-Policy"), null);
  const missing = { ASSETS: { fetch: async () => new Response("no", { status: 404 }) }, PARTITIONS: env.PARTITIONS };
  assert.equal((await worker.fetch(new Request("https://code.example/embed/nope.js"), missing)).status, 404);
  assert.ok(partitionLike("https://{key}-code.example", "x-code.example") && !partitionLike("https://{key}-code.example", "code.example") && !partitionLike("", "x-code.example"));
  assert.equal((await worker.fetch(new Request("https://0123456789abcdef-code.example/"), { ASSETS })).status, 200, "no PARTITIONS: none");
  assert.ok(isPartition("https://{key}-code.example", "https://0123456789abcdef-code.example"));
  assert.ok(!isPartition("https://{key}-code.example", "http://0123456789abcdef-code.example"));
  assert.ok(!isPartition("", "https://0123456789abcdef-code.example"));
});

test("worker: gallery under /_gallery, 404 / 405 otherwise, isolated", async () => {
  const r = await worker.fetch(req("/missing"), {});
  assert.equal(r.status, 404);
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal((await worker.fetch(req("/missing", { method: "POST" }), {})).status, 405);
  assert.equal((await worker.fetch(req("/_gallery/nope"), {})).status, 404);
});

test("_headers: every page of the build is not stored, as fileHeaders says", () => {
  const rules = readFileSync(new URL("../_headers", import.meta.url), "utf8");
  const web = new URL("../../../web/", import.meta.url);
  const html = (dir, prefix) => readdirSync(new URL(dir, web)).filter((f) => f.endsWith(".html")).map((f) => prefix + f);
  const pages = ["/index.html", ...html("embed/", "/embed/"), ...html("public/", "/")];
  assert.ok(pages.length >= 5, pages.join());
  for (const page of pages) {
    assert.match(rules, new RegExp("^" + page.replace(/\./g, "\\.") + "\\n  ! Cache-Control\\n  Cache-Control: no-store$", "m"), page);
    assert.equal(fileHeaders(page)["Cache-Control"], "no-store", page);
  }
});

test("the deployments' partitions: on webpodapps.top, another site than WebCode's, the sites' Workers' routes", () => {
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const section = (name) => toml.split(/^(?=\[)/m).find((s) => s.startsWith("[" + name + "]\n")) ?? "";
  const partitions = { production: "https://{key}-code.webpodapps.top", staging: "https://{key}-code-staging.webpodapps.top" };
  for (const [env, origin] of Object.entries(partitions)) {
    assert.match(section("env." + env + ".vars"), new RegExp('^PARTITIONS = "' + origin.replace(/[.{}]/g, "\\$&") + '"$', "m"), env);
    assert.match(section("env." + env + "-sites.vars"), new RegExp('^PARTITIONS = "' + origin.replace(/[.{}]/g, "\\$&") + '"$', "m"), env + "-sites");
    const host = new URL(origin.replace("{key}", "k")).hostname.replace(/^k/, "*");
    assert.match(section("env." + env + "-sites"), new RegExp('^routes = \\[\\{ pattern = "' + host.replace(/[.*]/g, "\\$&") + '/\\*", zone_name = "webpodapps.top" \\}\\]$', "m"), env + "-sites");
  }
  // None on WebCode's own zone.
  assert.doesNotMatch(toml, /-code[^"]*\.webpod\.top/);
  const deploy = readFileSync(new URL("../../deploy.sh", import.meta.url), "utf8");
  for (const [env, origin] of Object.entries(partitions)) assert.ok(deploy.includes('"$env" = ' + env + " ]; then partitions='" + origin + "'"), env);
});

test("worker: on a site's partition a precompressed file keeps its bytes as they are (encodeBody manual), with the policy", async () => {
  const bytes = new Uint8Array([0xcb, 0xff, 0xff, 0x3f, 1, 2, 3]);
  const ASSETS = { fetch: async (r) => (new URL(r.url).pathname.endsWith(".js.br") ? new Response(bytes, { headers: { ETag: '"b"' } }) : new Response("", { status: 404 })) };
  const env = { ASSETS, PARTITIONS: "https://{key}-code.example", SITE_FRAMES: "https://*.frames.example/site/" };
  // (Workers' Response takes encodeBody; node's leaves it out: what each answer was made with)
  const inits = new WeakMap();
  const Original = globalThis.Response;
  globalThis.Response = class extends Original {
    constructor(body, init) {
      super(body, init);
      inits.set(this, init);
    }
  };
  let r;
  try {
    r = await worker.fetch(new Request("https://0123456789abcdef-code.example/vscode/c/out/big.js", { headers: { "Accept-Encoding": "gzip, br" } }), env);
  } finally {
    globalThis.Response = Original;
  }
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Encoding"), "br");
  assert.equal(inits.get(r)?.encodeBody, "manual");
  assert.equal(r.headers.get("Content-Security-Policy"), siteCsp(env.SITE_FRAMES, false));
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), bytes);
});
