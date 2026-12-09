#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Writes a Brotli (.br) and a gzip (.gz) copy next to each compressible file of a page build, for servers that send
// a file's precompressed copy when the request accepts it (vite preview here: web/vite.config.ts, precompressed).
//
//   node scripts/precompress.mjs <dir> [<subdir>...]   (default subdirs: all of <dir>)
//
// Compressible: text and WebAssembly (by extension) and the server's read-only trees (webcode-server/*.bin, mostly
// JavaScript), from 1 KiB on, when the copy is at least 10 % smaller. The WebPod image and engine stay as they are:
// they are served with Range requests.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const COMPRESSIBLE = /\.(?:js|mjs|cjs|css|html|json|map|svg|txt|md|wasm|ttf|xml|tmLanguage|plist)$/i;
const TREES = /(?:^|\/)webcode-server\/[^/]+\.bin$/;
const SKIP = /(?:^|\/)webpod\//;
const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

const [dir, ...subdirs] = process.argv.slice(2);
if (!dir) {
  console.error("usage: node scripts/precompress.mjs <dir> [<subdir>...]");
  process.exit(2);
}

const files = [];
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    const rel = relative(dir, p).split("\\").join("/");
    if (SKIP.test(rel + "/")) continue;
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if ((COMPRESSIBLE.test(name) || TREES.test(rel)) && st.size >= 1024) files.push(p);
  }
};
for (const s of subdirs.length ? subdirs : ["."]) walk(join(dir, s));

let input = 0, outBr = 0, outGz = 0, written = 0;
const t0 = Date.now();
// Largest first, a few at a time (zlib runs them on libuv's thread pool).
files.sort((a, b) => statSync(b).size - statSync(a).size);
let next = 0;
async function worker() {
  while (next < files.length) {
    const file = files[next++];
    const data = readFileSync(file);
    const [br, g] = await Promise.all([
      brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
      gz(data, { level: 9 }),
    ]);
    input += data.length;
    if (br.length <= data.length * 0.9) { writeFileSync(file + ".br", br); outBr += br.length; written++; } else outBr += data.length;
    if (g.length <= data.length * 0.9) { writeFileSync(file + ".gz", g); outGz += g.length; } else outGz += data.length;
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
const mb = (n) => (n / 1048576).toFixed(1) + " MiB";
console.error("precompress: " + files.length + " files, " + mb(input) + " -> brotli " + mb(outBr) + ", gzip " + mb(outGz) + " (" + written + " .br) in " + ((Date.now() - t0) / 1000).toFixed(1) + " s");
