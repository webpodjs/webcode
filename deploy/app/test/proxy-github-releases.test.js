/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleCorsProxy } from "../src/proxy/cors-proxy.js";
import { gitRequests } from "../src/proxy/git.js";
import { isReleaseDownload, releaseDownloads } from "../src/proxy/github-releases.js";
import worker from "../src/worker.js";

const APP = "https://app.example";
const EXEC = "https://exec.example";
const DOWNLOAD = "https://github.com/clangd/clangd/releases/download/19.1.2/clangd-linux-19.1.2.zip";
const ASSET = "https://release-assets.githubusercontent.com/github-production-release-asset/71932349/0b6c?sp=r&sv=2018-11-09&sig=x";

/** A fake GitHub that records requests and answers each with answer(url, init); the options of the app's proxy for EXEC. */
function github(answer = () => new Response("ok")) {
  const calls = [];
  return { calls, origins: [EXEC], kinds: [gitRequests(), releaseDownloads], fetch: async (url, init) => { calls.push({ url: String(url), init }); return answer(String(url), init); } };
}

/** A request of the pod's net Worker to the proxy: the target and the client's headers. */
const proxied = (target, { method = "GET", headers = [], body, origin = EXEC } = {}) => new Request(APP + "/_proxy/v1/fetch", {
  method,
  headers: { Origin: origin, "X-Webpod-Url": target, "X-Webpod-Request-Headers": JSON.stringify(headers) },
  body,
});

test("release assets on github.com and the signed URLs they redirect to; nothing else of those hosts", () => {
  const yes = (u, m = "GET") => assert.equal(isReleaseDownload(m, new URL(u)), true, m + " " + u);
  const no = (u, m = "GET") => assert.equal(isReleaseDownload(m, new URL(u)), false, m + " " + u);
  yes(DOWNLOAD);
  yes(DOWNLOAD, "HEAD");
  yes("https://github.com/o/r/releases/latest/download/tool-linux-x64.tar.gz");
  yes(ASSET);
  yes("https://objects.githubusercontent.com/github-production-release-asset-2e65be/71932349/0b6c?X-Amz-Signature=x");
  no(DOWNLOAD, "POST");
  no(DOWNLOAD, "PUT");
  no(ASSET, "DELETE");
  no("https://github.com/o/r/releases");
  no("https://github.com/o/r/releases/tag/v1");
  no("https://github.com/o/r/releases/download/v1");
  no("https://github.com/o/r/releases/download/v1/a/b");
  no("https://github.com/o/r/archive/refs/tags/v1.zip");
  no("https://github.com/login/device/code");
  no("https://github.com/o/r/releases/download/v1/../../../settings/tokens");
  no("https://release-assets.githubusercontent.com/other/1");
  no("https://objects.githubusercontent.com/github-production-user-asset-6210df/1");
  no("https://raw.githubusercontent.com/o/r/main/README.md");
  no("https://evil.example/github-production-release-asset/1");
});

test("a download: github.com's redirect back to the client as it is, then the asset; anonymous, with the client's Range", async () => {
  const g = github((url) => (url === DOWNLOAD ? new Response(null, { status: 302, headers: { Location: ASSET } }) : new Response("PK..", { status: 206, headers: { "Content-Range": "bytes 0-3/9", "Content-Type": "application/octet-stream" } })));
  const moved = await handleCorsProxy(proxied(DOWNLOAD, { headers: [["Authorization", "token ghp_x"], ["Cookie", "user_session=x"], ["User-Agent", "clangd-installer"]] }), g);
  assert.equal(moved.status, 200);
  assert.equal(moved.headers.get("X-Webpod-Status"), "302");
  assert.deepEqual(JSON.parse(moved.headers.get("X-Webpod-Response-Headers")).find(([n]) => n === "location"), ["location", ASSET]);
  assert.equal(g.calls[0].init.redirect, "manual");
  assert.equal(g.calls[0].init.headers.get("authorization"), null);
  assert.equal(g.calls[0].init.headers.get("cookie"), null);
  assert.equal(g.calls[0].init.headers.get("user-agent"), "clangd-installer");
  const asset = await handleCorsProxy(proxied(ASSET, { headers: [["Range", "bytes=0-3"], ["Authorization", "Bearer x"]] }), g);
  assert.equal(asset.headers.get("X-Webpod-Status"), "206");
  assert.equal(g.calls[1].url, ASSET);
  assert.equal(g.calls[1].init.headers.get("range"), "bytes=0-3");
  assert.equal(g.calls[1].init.headers.get("authorization"), null);
  assert.equal(asset.headers.get("Access-Control-Allow-Origin"), EXEC);
  assert.equal(await asset.text(), "PK..");
  const head = await handleCorsProxy(proxied(ASSET, { method: "HEAD" }), g);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("github.com: git's requests keep their credentials; what is neither git's nor a download is denied, unfetched", async () => {
  const g = github();
  await handleCorsProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack", { headers: [["Authorization", "Basic dTpw"]] }), g);
  assert.equal(g.calls[0].init.headers.get("authorization"), "Basic dTpw");
  for (const [target, method] of [["https://github.com/o/r", "GET"], ["https://github.com/settings/tokens", "GET"], [DOWNLOAD, "POST"], ["https://release-assets.githubusercontent.com/x", "GET"]]) {
    const res = await handleCorsProxy(proxied(target, { method, body: method === "POST" ? "x" : undefined }), g);
    assert.equal(res.status, 403, method + " " + target);
    assert.equal(res.headers.get("X-Webpod-Proxy-Error"), "denied");
    assert.match(await res.text(), target.startsWith("https://github.com") ? /only git's smart HTTP .* and GitHub release downloads on github\.com/ : /only GitHub release downloads on release-assets/);
  }
  assert.equal(g.calls.length, 1);
  const denied = await handleCorsProxy(proxied(DOWNLOAD, { origin: "https://other.example" }), g);
  assert.equal(denied.status, 403);
  assert.equal(g.calls.length, 1);
});

test("the app's Worker serves downloads under /_proxy, for PROXY_ORIGINS", async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response("asset"); };
  try {
    const res = await worker.fetch(proxied(ASSET), { PROXY_ORIGINS: EXEC });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "asset");
    assert.deepEqual(calls, [ASSET]);
    const closed = await worker.fetch(proxied(ASSET), { PROXY_ORIGINS: "" });
    assert.equal(closed.status, 403);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});
