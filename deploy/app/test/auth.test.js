import assert from "node:assert/strict";
import { test } from "node:test";
import { handleGitHubAuth } from "../src/auth.js";

const APP = "https://app.example";
const req = (path, init) => new Request(APP + path, init);
function github(answer = { body: '{"device_code":"d","user_code":"U-1","verification_uri":"https://github.com/login/device","interval":5}' }) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(answer.body, { status: answer.status ?? 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
  };
  return { calls, fetch };
}

test("other paths are not handled; unknown ones 404, wrong methods 405, preflight 204", async () => {
  const g = github();
  assert.equal(await handleGitHubAuth(req("/_gallery/x"), g), null);
  assert.equal((await handleGitHubAuth(req("/_auth/github/user"), { ...g, clientId: "c" })).status, 404);
  assert.equal((await handleGitHubAuth(req("/_auth/github/login/device/code"), { ...g, clientId: "c" })).status, 405);
  const pre = await handleGitHubAuth(req("/_auth/github/login/device/code", { method: "OPTIONS" }), g);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(g.calls.length, 0);
});

test("not configured: 503", async () => {
  const r = await handleGitHubAuth(req("/_auth/github/login/device/code?client_id=x&scope=repo", { method: "POST" }), github());
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "not_configured");
});

test("device code: WebCode's client id, the scope kept, other parameters dropped, CORS on the answer", async () => {
  const g = github();
  const r = await handleGitHubAuth(req("/_auth/github/login/device/code?client_id=microsofts&scope=read%3Auser%20repo&redirect_uri=https%3A%2F%2Fevil", { method: "POST", headers: { Accept: "application/json" } }), { ...g, clientId: "webcode-id" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal((await r.json()).user_code, "U-1");
  assert.equal(g.calls[0].url, "https://github.com/login/device/code");
  const sent = new URLSearchParams(g.calls[0].init.body);
  assert.equal(sent.get("client_id"), "webcode-id");
  assert.equal(sent.get("scope"), "read:user repo");
  assert.equal(sent.get("redirect_uri"), null);
  assert.equal(g.calls[0].init.headers.Accept, "application/json");
});

test("access token: device grant only; form and JSON bodies; GitHub's status kept", async () => {
  const g = github({ body: '{"error":"authorization_pending"}' });
  const ok = await handleGitHubAuth(req("/_auth/github/login/oauth/access_token?client_id=x&device_code=d1&grant_type=urn:ietf:params:oauth:grant-type:device_code", { method: "POST" }), { ...g, clientId: "c" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).error, "authorization_pending");
  assert.equal(new URLSearchParams(g.calls[0].init.body).get("device_code"), "d1");
  const viaJson = await handleGitHubAuth(req("/_auth/github/login/oauth/access_token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: "d2", grant_type: "urn:ietf:params:oauth:grant-type:device_code" }) }), { ...g, clientId: "c" });
  assert.equal(viaJson.status, 200);
  assert.equal(new URLSearchParams(g.calls[1].init.body).get("device_code"), "d2");
  const code = await handleGitHubAuth(req("/_auth/github/login/oauth/access_token?code=abc&grant_type=authorization_code", { method: "POST" }), { ...g, clientId: "c" });
  assert.equal(code.status, 400);
  assert.equal(g.calls.length, 2);
  const down = await handleGitHubAuth(req("/_auth/github/login/device/code", { method: "POST" }), { clientId: "c", fetch: async () => { throw new Error("x"); } });
  assert.equal(down.status, 502);
});

test("GitHub's 429 (its rate, from the Worker's shared addresses): asked again, twice at most, with the same body", async () => {
  const statuses = [429, 429, 200];
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(init.body);
    const status = statuses.shift() ?? 429;
    return new Response(status === 200 ? '{"device_code":"d","user_code":"U-1"}' : '{"code":"429","message":"Access to this site has been restricted."}', { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
  };
  const r = await handleGitHubAuth(req("/_auth/github/login/device/code?client_id=x&scope=repo", { method: "POST" }), { fetch, clientId: "webcode-id" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user_code, "U-1");
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls).size, 1);
  const always = await handleGitHubAuth(req("/_auth/github/login/oauth/access_token?client_id=x&device_code=d&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code", { method: "POST" }), { fetch, clientId: "webcode-id" });
  assert.equal(always.status, 429);
  assert.equal(calls.length, 6);
});
