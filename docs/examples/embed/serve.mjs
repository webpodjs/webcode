#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Serves the example page (index.html) at http://localhost:<port>/ (8090 by default), as a site would. Chromium runs the
// embed in it as it is; --isolated sends Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy, which Firefox and
// Safari need, and then open() cannot reach WebCode's tab (docs/embedding.md).
//
//   node docs/examples/embed/serve.mjs [--isolated] [--port <port>]
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({ options: { isolated: { type: "boolean" }, port: { type: "string", default: "8090" } } });
const isolation = opt.isolated ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } : {};

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (path !== "/" && path !== "/index.html") return void res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ...isolation });
  res.end(readFileSync(new URL("index.html", import.meta.url)));
}).listen(Number(opt.port), "localhost", () => console.log("http://localhost:" + opt.port + "/" + (opt.isolated ? " (cross-origin isolated)" : "")));
