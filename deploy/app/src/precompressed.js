// Copyright (c) WebCode contributors.
// Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.

// Files staged as their precompressed copies only (build.sh: a compressible file over 16 MiB, where Workers static
// assets take files up to 25 MiB): <path>.br and <path>.gz, no <path>, so that a request for <path> comes to the
// Worker. It answers with the copy the request's Accept-Encoding takes, its bytes as they are (Content-Encoding, the
// Workers runtime's encodeBody "manual"), or the gzip copy decompressed for a client that takes neither. (Cloudflare hands
// the Worker an Accept-Encoding with br, and its edge decodes the Brotli copy for a client that takes no Brotli.)

/** Content types of the files that can be staged so (build.sh's compressible ones), by extension. */
const TYPES = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
};

/** The encodings a request's Accept-Encoding takes (q > 0; `*` is any). */
export function acceptedEncodings(header) {
  const q = new Map();
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const p = params.map((s) => s.trim()).find((s) => s.startsWith("q="));
    q.set(name, p ? Number(p.slice(2)) : 1);
  }
  const takes = (name) => (q.has(name) ? q.get(name) > 0 : (q.get("*") ?? 0) > 0);
  return { br: takes("br"), gzip: takes("gzip") || takes("x-gzip") };
}

/**
 * The answer for a file staged as its precompressed copies, or null (not a GET or HEAD, not a compressible file's
 * name, no copies). headers: the static files' headers for this path (_headers'), which the answer has too.
 */
export async function handlePrecompressed(req, assets, headers) {
  if (!assets || (req.method !== "GET" && req.method !== "HEAD")) return null;
  const url = new URL(req.url);
  const type = TYPES[url.pathname.match(/\.[^./]+$/)?.[0] ?? ""];
  if (!type) return null;
  const accepts = acceptedEncodings(req.headers.get("Accept-Encoding"));
  for (const encoding of accepts.br ? ["br", "gzip"] : ["gzip"]) {
    const copy = new URL(url.pathname + (encoding === "br" ? ".br" : ".gz"), url);
    // The copy's bytes: no Accept-Encoding, so that nothing compresses them again.
    const asked = new Headers();
    const etag = req.headers.get("If-None-Match");
    if (etag && (encoding !== "gzip" || accepts.gzip)) asked.set("If-None-Match", etag);
    const res = await assets.fetch(new Request(copy, { method: req.method, headers: asked }));
    if (res.status === 404) continue;
    const out = new Headers(headers);
    out.set("Content-Type", type);
    out.set("Vary", "Accept-Encoding");
    if (res.status !== 200 && res.status !== 304) return new Response(res.body, { status: res.status, headers: out });
    if (encoding === "gzip" && !accepts.gzip) {
      // A client that takes no compression (none of the browsers): the gzip copy decompressed.
      return new Response(req.method === "HEAD" ? null : res.body.pipeThrough(new DecompressionStream("gzip")), { status: 200, headers: out });
    }
    out.set("Content-Encoding", encoding);
    for (const name of ["ETag", "Last-Modified", "Content-Length"]) {
      const value = res.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(req.method === "HEAD" || res.status === 304 ? null : res.body, { status: res.status, headers: out, encodeBody: "manual" });
  }
  return null;
}
