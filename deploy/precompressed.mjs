#!/usr/bin/env node
// Copyright (c) WebCode contributors.
// Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.

// Stages a site's large compressible files as their precompressed copies only (build.sh): each file over <min> bytes
// with a compressible extension becomes <file>.br and <file>.gz (Brotli 11, gzip 9), about a fifth of its size, and
// <file> goes; the app's Worker answers requests for it (app/src/precompressed.js). Workers static assets take files
// up to 25 MiB: the workbench's main bundle is close to that.
//
//   node deploy/precompressed.mjs <dir> <min bytes>
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// The extensions app/src/precompressed.js has a Content-Type for.
const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|map|svg|txt|wasm)$/i;

const dir = process.argv[2];
const min = Number(process.argv[3]);
if (!dir || !(min > 0)) {
  console.error("usage: node deploy/precompressed.mjs <dir> <min bytes>");
  process.exit(2);
}

const mib = (n) => (n / 1048576).toFixed(1) + " MiB";
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
for (const file of walk(dir)) {
  if (!COMPRESSIBLE.test(file)) continue;
  const size = statSync(file).size;
  if (size <= min) continue;
  const data = readFileSync(file);
  const br = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
  const gz = gzipSync(data, { level: 9 });
  writeFileSync(file + ".br", br);
  writeFileSync(file + ".gz", gz);
  rmSync(file);
  console.log("precompressed: " + relative(dir, file) + ", " + mib(size) + " -> Brotli " + mib(br.length) + ", gzip " + mib(gz.length));
}
