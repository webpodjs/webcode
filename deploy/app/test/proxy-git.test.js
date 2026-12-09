/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleCorsProxy } from "../src/proxy/cors-proxy.js";
import { GITHUB_RATE_LIMITED, gitRequests, hostsOf, isGitRequest } from "../src/proxy/git.js";
import worker from "../src/worker.js";

const APP = "https://app.example";
const EXEC = "https://exec.example";

/** The CORS proxy with git's requests only. */
const handleGitProxy = (req, { hosts, ...options } = {}) => handleCorsProxy(req, { ...options, kinds: [gitRequests(hosts)] });

/** A fake remote that records requests and answers each with answer(url, init); the options of a proxy for EXEC. */
function remote(answer = () => new Response("ok")) {
  const calls = [];
  return { calls, origins: [EXEC], fetch: async (url, init) => { calls.push({ url: String(url), init }); return answer(String(url), init); } };
}

/** A request of the pod's net Worker to the proxy: the target and git's headers. */
const proxied = (target, { method = "GET", headers = [], body, origin = EXEC } = {}) => new Request(APP + "/_proxy/v1/fetch", {
  method,
  headers: { Origin: origin, "X-Webpod-Url": target, "X-Webpod-Request-Headers": JSON.stringify(headers), ...(body ? { "Content-Type": "application/x-git-upload-pack-request" } : {}) },
  body,
});

test("only <mount>/v1/fetch is the proxy; other paths below the mount are 404, the rest not this module's", async () => {
  const r = remote();
  assert.equal(await handleGitProxy(new Request(APP + "/index.html"), r), null);
  assert.equal(await handleGitProxy(new Request(APP + "/_proxyx/v1/fetch"), r), null);
  assert.equal((await handleGitProxy(new Request(APP + "/_proxy/v1/other"), r)).status, 404);
  assert.equal(r.calls.length, 0);
});

test("the preflight: the protocol's headers, for the allowed origins", async () => {
  const res = await handleGitProxy(new Request(APP + "/_proxy/v1/fetch", { method: "OPTIONS", headers: { Origin: EXEC } }), { origins: [EXEC] });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), EXEC);
  assert.match(res.headers.get("Access-Control-Allow-Headers"), /X-Webpod-Url, X-Webpod-Request-Headers/);
});

test("info/refs: git's headers go (Authorization too), cookies and hop-by-hop ones do not; the answer in the protocol's headers", async () => {
  const r = remote(() => new Response("001e# service=git-upload-pack\n", { status: 200, headers: { "Content-Type": "application/x-git-upload-pack-advertisement", "Content-Encoding": "gzip", "Set-Cookie": "s=1" } }));
  const res = await handleGitProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack", { headers: [["Authorization", "Basic dTpw"], ["Git-Protocol", "version=0"], ["Cookie", "a=b"], ["Host", "evil.example"], ["Connection", "close"]] }), r);
  assert.equal(res.status, 200);
  assert.equal(r.calls[0].url, "https://github.com/o/r.git/info/refs?service=git-upload-pack");
  const sent = r.calls[0].init.headers;
  assert.equal(sent.get("authorization"), "Basic dTpw");
  assert.equal(sent.get("git-protocol"), "version=0");
  assert.equal(sent.get("cookie"), null);
  assert.equal(sent.get("host"), null);
  assert.equal(sent.get("connection"), null);
  assert.equal(r.calls[0].init.redirect, "manual");
  assert.equal(res.headers.get("X-Webpod-Status"), "200");
  const list = JSON.parse(res.headers.get("X-Webpod-Response-Headers"));
  assert.deepEqual(list.find(([n]) => n === "content-type"), ["content-type", "application/x-git-upload-pack-advertisement"]);
  assert.equal(list.some(([n]) => n === "set-cookie"), false);
  assert.equal(res.headers.get("X-Webpod-Body-Decoded"), "1");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), EXEC);
  assert.match(res.headers.get("Access-Control-Expose-Headers"), /X-Webpod-Status/);
  assert.equal(await res.text(), "001e# service=git-upload-pack\n");
});

test("git-upload-pack and git-receive-pack: POST with the body; a redirect goes back to git as it is", async () => {
  const r = remote((url) => (url.includes("moved") ? new Response(null, { status: 301, headers: { Location: "https://gitlab.com/o/r.git/info/refs?service=git-upload-pack" } }) : new Response("PACK")));
  const res = await handleGitProxy(proxied("https://gitlab.com/o/r.git/git-upload-pack", { method: "POST", body: "0032want 0123\n0000" }), r);
  assert.equal(res.status, 200);
  assert.equal(r.calls[0].init.method, "POST");
  assert.equal(await new Response(r.calls[0].init.body).text(), "0032want 0123\n0000");
  assert.equal(r.calls[0].init.headers.get("content-type"), "application/x-git-upload-pack-request");
  assert.equal(await res.text(), "PACK");
  assert.equal((await handleGitProxy(proxied("https://bitbucket.org/o/r.git/git-receive-pack", { method: "POST", body: "x" }), r)).status, 200);
  const moved = await handleGitProxy(proxied("https://gitlab.com/o/moved/info/refs?service=git-upload-pack"), r);
  assert.equal(moved.status, 200);
  assert.equal(moved.headers.get("X-Webpod-Status"), "301");
  assert.deepEqual(JSON.parse(moved.headers.get("X-Webpod-Response-Headers")).find(([n]) => n === "location"), ["location", "https://gitlab.com/o/r.git/info/refs?service=git-upload-pack"]);
});

test("anything but git's smart HTTP to the allowed hosts over https is denied, and nothing is fetched", async () => {
  const r = remote();
  for (const [target, method] of [
    ["https://example.com/o/r.git/info/refs?service=git-upload-pack", "GET"],
    ["https://github.com.evil.example/o/r.git/info/refs?service=git-upload-pack", "GET"],
    ["http://github.com/o/r.git/info/refs?service=git-upload-pack", "GET"],
    ["https://github.com:8443/o/r.git/info/refs?service=git-upload-pack", "GET"],
    ["https://u:p@github.com/o/r.git/info/refs?service=git-upload-pack", "GET"],
    ["https://github.com/o/r", "GET"],
    ["https://github.com/login/oauth/access_token", "POST"],
    ["https://github.com/o/r.git/info/refs?service=git-upload-archive", "GET"],
    ["https://github.com/o/r.git/info/refs?service=git-upload-pack", "POST"],
    ["https://github.com/o/r.git/git-upload-pack", "GET"],
    ["https://github.com/o/r.git/git-upload-pack", "PUT"],
  ]) {
    const res = await handleGitProxy(proxied(target, { method, body: method === "GET" ? undefined : "x" }), r);
    assert.equal(res.status, 403, method + " " + target);
    assert.equal(res.headers.get("X-Webpod-Proxy-Error"), "denied");
  }
  assert.equal((await handleGitProxy(new Request(APP + "/_proxy/v1/fetch", { headers: { Origin: EXEC, "X-Webpod-Url": "not a url" } }), r)).status, 400);
  assert.equal((await handleGitProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack", { headers: "x" }), r)).status, 400);
  assert.equal(r.calls.length, 0);
});

test("hosts: the defaults, a list, subdomains of a wildcard; origins: only the listed ones", async () => {
  assert.deepEqual(hostsOf(undefined), ["github.com", "gitlab.com", "bitbucket.org"]);
  assert.deepEqual(hostsOf(" git.example.org , *.example.net "), ["git.example.org", "*.example.net"]);
  const r = remote();
  const opts = { hosts: hostsOf("*.example.net"), origins: [EXEC], fetch: r.fetch };
  assert.equal((await handleGitProxy(proxied("https://git.example.net/r.git/info/refs?service=git-receive-pack"), opts)).status, 200);
  assert.equal((await handleGitProxy(proxied("https://github.com/r.git/info/refs?service=git-receive-pack"), opts)).status, 403);
  const other = await handleGitProxy(proxied("https://git.example.net/r.git/info/refs?service=git-receive-pack", { origin: "https://other.example" }), opts);
  assert.equal(other.status, 403);
  assert.equal(other.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(r.calls.length, 1);
  assert.equal(isGitRequest("HEAD", new URL("https://h/r/info/refs?service=git-upload-pack")), true);
});

test("closed by default: no allowed origins, nothing fetched; '*' opens it", async () => {
  const r = remote();
  const res = await handleGitProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack"), { fetch: r.fetch });
  assert.equal(res.status, 403);
  assert.match(await res.text(), /PROXY_ORIGINS/);
  assert.equal((await handleGitProxy(proxied("https://github.com/o/r.git/info/refs?service=git-upload-pack"), { fetch: r.fetch, origins: ["*"] })).status, 200);
  assert.equal(r.calls.length, 1);
});

test("the app's Worker serves it under /_proxy with PROXY_GIT_HOSTS and PROXY_ORIGINS", async () => {
  const env = { PROXY_GIT_HOSTS: "git.example.org", PROXY_ORIGINS: EXEC + ", https://other.example" };
  const res = await worker.fetch(proxied("https://example.com/r.git/info/refs?service=git-upload-pack"), env);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /example\.com is not a host this proxy serves/);
  const other = await worker.fetch(proxied("https://git.example.org/r.git/git-upload-archive", { method: "POST", body: "x" }), env);
  assert.match(await other.text(), /only git's smart HTTP/);
  const closed = await worker.fetch(proxied("https://git.example.org/r.git/info/refs?service=git-upload-pack"), { PROXY_GIT_HOSTS: "git.example.org", PROXY_ORIGINS: "" });
  assert.match(await closed.text(), /PROXY_ORIGINS/);
});

/** GitHub's answers, in turn (the last one again once they run out); 429 as its edge's limit by address answers. */
const answers = (...statuses) => remote(() => {
  const status = statuses.length > 1 ? statuses.shift() : statuses[0];
  return status === 429
    ? new Response("<html>Too many requests</html>", { status, headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": "300" } })
    : new Response(status === 200 ? "001e# service=git-upload-pack\n" : "", { status, headers: status === 401 ? { "WWW-Authenticate": 'Basic realm="GitHub"' } : {} });
});
const INFO_REFS = "https://github.com/o/r.git/info/refs?service=git-upload-pack";
const statusOf = (res) => res.headers.get("X-Webpod-Status");
const headerOf = (res, name) => JSON.parse(res.headers.get("X-Webpod-Response-Headers")).find(([n]) => n === name)?.[1];

test("GitHub's 429 to a GET without credentials: asked again, twice at most, from the Worker", async () => {
  const r = answers(429, 429, 200);
  const res = await handleGitProxy(proxied(INFO_REFS), r);
  assert.equal(statusOf(res), "200");
  assert.equal(await res.text(), "001e# service=git-upload-pack\n");
  assert.equal(r.calls.length, 3);
});

test("still 429: git gets 401 with GitHub's challenge, so that it asks for credentials; the body says why", async () => {
  const r = answers(429);
  const res = await handleGitProxy(proxied(INFO_REFS), r);
  assert.equal(r.calls.length, 3);
  assert.equal(statusOf(res), "401");
  assert.equal(headerOf(res, "www-authenticate"), 'Basic realm="GitHub"');
  assert.equal(await res.text(), GITHUB_RATE_LIMITED);
  assert.match(GITHUB_RATE_LIMITED, /rate \(429\)/);
});

test("a POST without credentials: 401 at once (its body is not asked again)", async () => {
  const r = answers(429);
  const res = await handleGitProxy(proxied("https://github.com/o/r.git/git-upload-pack", { method: "POST", body: "0032want 0123\n" }), r);
  assert.equal(r.calls.length, 1);
  assert.equal(statusOf(res), "401");
});

test("with credentials, another git host, or another answer than 429: as it is, asked once", async () => {
  const withCredentials = answers(429);
  assert.equal(statusOf(await handleGitProxy(proxied(INFO_REFS, { headers: [["Authorization", "Basic dTpw"]] }), withCredentials)), "429");
  assert.equal(withCredentials.calls.length, 1);
  const gitlab = answers(429);
  assert.equal(statusOf(await handleGitProxy(proxied("https://gitlab.com/o/r.git/info/refs?service=git-upload-pack"), gitlab)), "429");
  assert.equal(gitlab.calls.length, 1);
  const missing = answers(401);
  const res = await handleGitProxy(proxied(INFO_REFS), missing);
  assert.equal(statusOf(res), "401");
  assert.equal(await res.text(), "");
  assert.equal(missing.calls.length, 1);
});
