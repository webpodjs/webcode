#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Downloads the language packs of compat/languages.json from Open VSX into web/.languages (once per version, SHA-256
// checked) and keeps what the build makes the workbench's messages from (languages.ts): each pack's package.json and
// translations/ (docs/languages.md).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const WEB = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(WEB, ".languages");
const { languagePacks } = JSON.parse(readFileSync(join(WEB, "..", "compat", "languages.json"), "utf8"));

/** The entries of a zip archive whose names start with a prefix: [name, data]. Stored and deflated entries. */
function unzip(b, prefix) {
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip archive");
  const out = [];
  for (let i = 0, p = b.readUInt32LE(e + 16), n = b.readUInt16LE(e + 10); i < n; i++) {
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28);
    const off = b.readUInt32LE(p + 42), name = b.toString("utf8", p + 46, p + 46 + nl);
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (!name.startsWith(prefix) || name.endsWith("/") || name.split("/").includes("..")) continue;
    const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(start, start + size);
    out.push([name, method === 8 ? inflateRawSync(raw) : raw]);
  }
  return out;
}

for (const lp of languagePacks) {
  const dir = join(OUT, lp.locale);
  const stamp = join(dir, "version.json");
  const wanted = JSON.stringify({ extension: lp.extension, version: lp.version, sha256: lp.sha256 });
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted && !process.argv.includes("--force")) continue;
  const [publisher, name] = lp.extension.split(".");
  const url = "https://open-vsx.org/api/" + publisher + "/" + name + "/" + lp.version + "/file/" + lp.extension + "-" + lp.version + ".vsix";
  console.error("languages: " + lp.extension + " " + lp.version);
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ": HTTP " + res.status);
  const vsix = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(vsix).digest("hex");
  if (actual !== lp.sha256) throw new Error(lp.extension + " " + lp.version + ": SHA-256 " + actual + ", expected " + lp.sha256);
  const tmp = dir + ".tmp";
  rmSync(tmp, { recursive: true, force: true });
  for (const [entry, data] of unzip(vsix, "extension/")) {
    if (entry !== "extension/package.json" && !entry.startsWith("extension/translations/")) continue;
    const file = join(tmp, entry.slice("extension/".length));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  writeFileSync(join(tmp, "version.json"), wanted);
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
}
console.error("languages: " + languagePacks.map((lp) => lp.locale).join(", ") + " in " + OUT);
