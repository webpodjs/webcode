/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleCorsProxy } from "../src/proxy/cors-proxy.js";
import { alpineCacheTtl, alpinePackages, isAlpineDownload } from "../src/proxy/alpine.js";
import { gitRequests } from "../src/proxy/git.js";
import { releaseDownloads } from "../src/proxy/github-releases.js";

const APP = "https://app.example";
const EXEC = "https://exec.example";
const INDEX = "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz";
const PACKAGE = "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/git-2.52.0-r0.apk";

/** A fake upstream that records requests; the options of the app's proxy for EXEC. */
function upstream(answer = () => new Response("ok")) {
  const calls = [];
  return { calls, origins: [EXEC], kinds: [gitRequests(), releaseDownloads, alpinePackages], fetch: async (url, init) => { calls.push({ url: String(url), init }); return answer(String(url), init); } };
}

const proxied = (target, { method = "GET", headers = [], origin = EXEC } = {}) => new Request(APP + "/_proxy/v1/fetch", {
  method,
  headers: { Origin: origin, "X-Webpod-Url": target, "X-Webpod-Request-Headers": JSON.stringify(headers) },
});

test("Alpine's repositories: GET and HEAD under /alpine/ on dl-cdn.alpinelinux.org, nothing else", () => {
  const yes = (u, m = "GET") => assert.equal(isAlpineDownload(m, new URL(u)), true, m + " " + u);
  const no = (u, m = "GET") => assert.equal(isAlpineDownload(m, new URL(u)), false, m + " " + u);
  yes(INDEX);
  yes(PACKAGE);
  yes(PACKAGE, "HEAD");
  yes("https://dl-cdn.alpinelinux.org/alpine/edge/community/aarch64/APKINDEX.tar.gz");
  no(PACKAGE, "POST");
  no(PACKAGE, "PUT");
  no("https://dl-cdn.alpinelinux.org/");
  no("https://dl-cdn.alpinelinux.org/alpine");
  no("https://dl-cdn.alpinelinux.org/other/file");
  no("https://dl-cdn.alpinelinux.org/alpine/../other/file");
  no(PACKAGE + "?x=1");
  no("https://alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz");
  no("https://dl-cdn.alpinelinux.org.evil.example/alpine/v3.24/main/x86_64/APKINDEX.tar.gz");
});

test("a package: anonymous, with the client's Range; the Worker's cache keeps packages a day, indexes five minutes, a 404 a minute", async () => {
  const u = upstream((url) => new Response(url.endsWith(".apk") ? "pkg" : "index", { headers: { "Content-Type": "application/octet-stream" } }));
  const r = await handleCorsProxy(proxied(PACKAGE, { headers: [["Authorization", "Basic x"], ["Cookie", "a=b"], ["Range", "bytes=0-2"], ["User-Agent", "apk-tools/3"]] }), u);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Webpod-Status"), "200");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), EXEC);
  assert.equal(await r.text(), "pkg");
  const { init } = u.calls[0];
  assert.equal(init.headers.get("authorization"), null);
  assert.equal(init.headers.get("cookie"), null);
  assert.equal(init.headers.get("range"), "bytes=0-2");
  assert.equal(init.headers.get("user-agent"), "apk-tools/3");
  assert.deepEqual(init.cf, { cacheTtlByStatus: { "200-299": 86400, "404": 60, "500-599": 0 }, cacheEverything: true });
  await handleCorsProxy(proxied(INDEX), u);
  assert.deepEqual(u.calls[1].init.cf, { cacheTtlByStatus: { "200-299": 300, "404": 60, "500-599": 0 }, cacheEverything: true });
  assert.equal(alpineCacheTtl(new URL(INDEX)), 300);
});

test("Alpine: other requests are denied, unfetched; git's and GitHub's requests have no cache options", async () => {
  const u = upstream();
  for (const [target, method] of [[PACKAGE, "POST"], ["https://dl-cdn.alpinelinux.org/other", "GET"]]) {
    const r = await handleCorsProxy(proxied(target, { method }), u);
    assert.equal(r.status, 403, method + " " + target);
  }
  assert.equal(u.calls.length, 0);
  await handleCorsProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack"), u);
  assert.equal(u.calls[0].init.cf, undefined);
});
