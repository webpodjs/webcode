// Copyright (c) WebCode contributors.
// Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliCompressSync, brotliDecompressSync, gzipSync } from "node:zlib";
import { acceptedEncodings, handlePrecompressed } from "../src/precompressed.js";
import worker, { fileHeaders } from "../src/worker.js";

const APP = "https://app.example";
const MAIN = "/vscode/0123456789012345678901234567890123456789/out/vs/workbench/workbench.web.main.internal.js";
const SOURCE = "export const main = 1;\n".repeat(100);

/** Static assets with the precompressed copies of MAIN: records what is asked, answers If-None-Match as Cloudflare's do. */
function assets(files = { [MAIN + ".br"]: brotliCompressSync(SOURCE), [MAIN + ".gz"]: gzipSync(SOURCE) }) {
  const asked = [];
  return {
    asked,
    fetch: async (r) => {
      const path = new URL(r.url).pathname;
      asked.push({ path, method: r.method, acceptEncoding: r.headers.get("Accept-Encoding"), ifNoneMatch: r.headers.get("If-None-Match") });
      const body = files[path];
      if (!body) return new Response("not found", { status: 404 });
      const etag = '"' + path.slice(-2) + body.length + '"';
      if (r.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return new Response(r.method === "HEAD" ? null : body, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(body.length), ETag: etag } });
    },
  };
}

const req = (path, init) => new Request(APP + path, init);
const bytes = async (r) => Buffer.from(await r.arrayBuffer());

test("acceptedEncodings: the names, q=0 refused, * for the rest", () => {
  assert.deepEqual(acceptedEncodings("gzip, deflate, br, zstd"), { br: true, gzip: true });
  assert.deepEqual(acceptedEncodings("gzip"), { br: false, gzip: true });
  assert.deepEqual(acceptedEncodings("br;q=1.0, gzip;q=0"), { br: true, gzip: false });
  assert.deepEqual(acceptedEncodings("*"), { br: true, gzip: true });
  assert.deepEqual(acceptedEncodings("br;q=0, *;q=0.5"), { br: false, gzip: true });
  assert.deepEqual(acceptedEncodings("identity"), { br: false, gzip: false });
  assert.deepEqual(acceptedEncodings(null), { br: false, gzip: false });
});

test("Brotli to a request that takes it: the copy's bytes as they are, with the file's headers", async () => {
  const a = assets();
  const r = await handlePrecompressed(req(MAIN, { headers: { "Accept-Encoding": "gzip, deflate, br, zstd" } }), a, fileHeaders(MAIN));
  assert.equal(r.status, 200);
  assert.deepEqual(a.asked, [{ path: MAIN + ".br", method: "GET", acceptEncoding: null, ifNoneMatch: null }]);
  assert.equal(r.headers.get("Content-Encoding"), "br");
  assert.equal(r.headers.get("Content-Type"), "text/javascript");
  assert.equal(r.headers.get("Vary"), "Accept-Encoding");
  assert.equal(r.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
  assert.ok(r.headers.get("ETag"));
  assert.equal(brotliDecompressSync(await bytes(r)).toString(), SOURCE);
});

test("gzip to a request that takes gzip alone; the gzip copy when there is no Brotli one", async () => {
  const r = await handlePrecompressed(req(MAIN, { headers: { "Accept-Encoding": "gzip" } }), assets(), fileHeaders(MAIN));
  assert.equal(r.headers.get("Content-Encoding"), "gzip");
  assert.deepEqual(await bytes(r), gzipSync(SOURCE));
  const a = assets({ [MAIN + ".gz"]: gzipSync(SOURCE) });
  const g = await handlePrecompressed(req(MAIN, { headers: { "Accept-Encoding": "br, gzip" } }), a, fileHeaders(MAIN));
  assert.deepEqual(a.asked.map((x) => x.path), [MAIN + ".br", MAIN + ".gz"]);
  assert.equal(g.headers.get("Content-Encoding"), "gzip");
});

test("a request that takes no compression: the gzip copy decompressed, without the copy's validators", async () => {
  const r = await handlePrecompressed(req(MAIN), assets(), fileHeaders(MAIN));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Encoding"), null);
  assert.equal(r.headers.get("ETag"), null);
  assert.equal(r.headers.get("Content-Type"), "text/javascript");
  assert.equal(await r.text(), SOURCE);
});

test("HEAD: no body, the copy's length; a revalidation of the same copy: 304", async () => {
  const head = await handlePrecompressed(req(MAIN, { method: "HEAD", headers: { "Accept-Encoding": "br" } }), assets(), fileHeaders(MAIN));
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get("Content-Length"), String(brotliCompressSync(SOURCE).length));
  const first = await handlePrecompressed(req(MAIN, { headers: { "Accept-Encoding": "br" } }), assets(), fileHeaders(MAIN));
  const a = assets();
  const again = await handlePrecompressed(req(MAIN, { headers: { "Accept-Encoding": "br", "If-None-Match": first.headers.get("ETag") } }), a, fileHeaders(MAIN));
  assert.equal(again.status, 304);
  assert.equal(again.body, null);
  assert.equal(again.headers.get("Content-Encoding"), "br");
  assert.equal(a.asked[0].ifNoneMatch, first.headers.get("ETag"));
});

test("null without copies, for a name that is not a compressible file's, and for other methods", async () => {
  const a = assets();
  assert.equal(await handlePrecompressed(req("/vscode/c/out/other.js", { headers: { "Accept-Encoding": "br" } }), a, {}), null);
  assert.equal(await handlePrecompressed(req("/icon.png"), a, {}), null);
  assert.equal(await handlePrecompressed(req("/folder/"), a, {}), null);
  assert.equal(await handlePrecompressed(req(MAIN, { method: "POST" }), a, {}), null);
  assert.equal(await handlePrecompressed(req(MAIN), undefined, {}), null);
  assert.deepEqual(a.asked.map((x) => x.path), ["/vscode/c/out/other.js.br", "/vscode/c/out/other.js.gz"]);
});

test("worker: a file staged as its copies, the rest 404 as before", async () => {
  const ASSETS = assets();
  const r = await worker.fetch(req(MAIN, { headers: { "Accept-Encoding": "br" } }), { ASSETS });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Encoding"), "br");
  assert.equal((await worker.fetch(req("/vscode/c/out/missing.js"), { ASSETS })).status, 404);
  assert.equal(fileHeaders("/index.html")["Cache-Control"], "no-store");
  assert.equal(fileHeaders("/")["Cache-Control"], "no-store");
  assert.equal(fileHeaders("/preview.html")["Cache-Control"], "no-store");
  assert.equal(fileHeaders("/webcode-sw.js")["Cache-Control"], "no-cache");
  assert.equal(fileHeaders("/assets/index-abc.js")["Cache-Control"], "public, max-age=31536000, immutable");
});

test("precompressed.mjs: a compressible file over the size as its copies only; the rest as it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "precompressed-"));
  try {
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "out", "big.js"), SOURCE);
    writeFileSync(join(dir, "out", "small.js"), "x");
    writeFileSync(join(dir, "big.png"), Buffer.alloc(SOURCE.length));
    const out = execFileSync(process.execPath, [join(import.meta.dirname, "..", "..", "precompressed.mjs"), dir, "1000"], { encoding: "utf8" });
    assert.match(out, /precompressed: out\/big\.js/);
    assert.equal(existsSync(join(dir, "out", "big.js")), false);
    assert.equal(brotliDecompressSync(readFileSync(join(dir, "out", "big.js.br"))).toString(), SOURCE);
    assert.ok(existsSync(join(dir, "out", "big.js.gz")));
    assert.equal(readFileSync(join(dir, "out", "small.js"), "utf8"), "x");
    assert.ok(existsSync(join(dir, "big.png")));
    assert.equal(existsSync(join(dir, "big.png.br")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
