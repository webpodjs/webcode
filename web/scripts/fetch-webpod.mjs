#!/usr/bin/env node
// Downloads the WebPod release assets the embedder page needs into web/.webpod (once per version,
// SHA-256 checked): the engine and host-exec from webpodjs/webpod's release, the images and npm's
// read-only tree from webpodjs/webpod-images' release of the same version (web/webpod.json).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const WEB = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(WEB, ".webpod");
const { version, images } = JSON.parse(readFileSync(join(WEB, "webpod.json"), "utf8"));
const stampFile = join(OUT, "version.json");
const wanted = JSON.stringify({ version, images });

if (existsSync(stampFile) && readFileSync(stampFile, "utf8") === wanted && !process.argv.includes("--force")) {
  console.error("webpod " + version + ": up to date in " + OUT);
  process.exit(0);
}

const release = (repo) => "https://github.com/webpodjs/" + repo + "/releases/download/v" + version + "/";

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ": HTTP " + res.status);
  return Buffer.from(await res.arrayBuffer());
}

async function sums(repo) {
  const text = (await get(release(repo) + "SHA256SUMS")).toString("utf8");
  return new Map(text.trim().split("\n").map((l) => l.trim().split(/\s+/).reverse().map((s) => s.replace(/^\*/, ""))));
}

async function download(repo, checksums, asset) {
  console.error("webpod: " + repo + " " + asset);
  const data = await get(release(repo) + asset);
  const expected = checksums.get(asset);
  const actual = createHash("sha256").update(data).digest("hex");
  if (!expected) throw new Error(asset + " is not in " + repo + "'s SHA256SUMS");
  if (expected !== actual) throw new Error(asset + ": SHA-256 " + actual + ", expected " + expected);
  return data;
}

// Extracts a .tar.zst or .tgz into dir with the system tar (decompressed here: no zstd needed).
async function extract(data, decompress, dir, strip = 0) {
  mkdirSync(dir, { recursive: true });
  const tar = spawn("tar", ["-x", "-C", dir, ...(strip ? ["--strip-components=" + strip] : [])], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((resolve, reject) => tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error("tar exited " + code)))));
  await pipeline(Readable.from([data]), decompress, tar.stdin);
  await done;
}

const tmp = OUT + ".tmp";
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const webpodSums = await sums("webpod");
const imageSums = await sums("webpod-images");
await extract(await download("webpod", webpodSums, "webpod-engine-qemu-wasm-" + version + ".tar.zst"), createZstdDecompress(), join(tmp, "engine"));
await extract(await download("webpod", webpodSums, "webpodjs-host-exec-" + version + ".tgz"), createGunzip(), join(tmp, "host-exec"), 2);
for (const name of images) {
  await extract(await download("webpod-images", imageSums, "webpod-image-" + name + "-" + version + ".tar.zst"), createZstdDecompress(), join(tmp, "images", name));
}
writeFileSync(join(tmp, "npm-tree.bin"), await download("webpod-images", imageSums, "webpod-npm-tree-" + version + ".bin"));
writeFileSync(join(tmp, "version.json"), wanted);
rmSync(OUT, { recursive: true, force: true });
renameSync(tmp, OUT);
console.error("webpod " + version + ": in " + OUT);
