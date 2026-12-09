#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Builds the git check (docs/git.md, "Checking git"): VS Code's git extension's Git and Repository classes
// (lib/vscode/extensions/git/src/git.ts, with a stand-in for the vscode module) and scm.cjs, which runs what the
// Source Control view, the diff editors, blame, branches, stashes and remotes run, into <out>; with --tool, the wpm git
// package of compat/tools.json unpacked into <out>/tool, which scm.cjs runs in host mode, and <out>/cmds.json for
// WebPod's host-exec harness (packages/host-exec/test/run.mjs --project <out> <out>/cmds.json).
//
//   node scripts/git-compat/build.mjs [--out dist/git-compat] [--tool]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "..", "..");
const { values: opt } = parseArgs({ options: { out: { type: "string", default: join(root, "dist", "git-compat") }, tool: { type: "boolean" } } });
const vscode = join(root, "lib", "vscode"), ext = join(vscode, "extensions", "git");
// esbuild: the extensions' own (they are bundled with it), else the build's.
const esbuildMain = ["extensions", "build", "."].map((d) => join(vscode, d, "node_modules", "esbuild", "lib", "main.js")).find((p) => existsSync(p));
for (const p of [join(ext, "src", "git.ts"), join(ext, "node_modules"), esbuildMain ?? join(vscode, "extensions", "node_modules", "esbuild")]) {
  if (!existsSync(p)) { console.error("build.mjs: no " + p + " (node scripts/build.mjs prepare install)"); process.exit(2); }
}
const { build } = await import(pathToFileURL(esbuildMain).href);
rmSync(opt.out, { recursive: true, force: true });
mkdirSync(join(opt.out, "out"), { recursive: true });
await build({
  entryPoints: [join(ext, "src", "git.ts")],
  bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "warning",
  alias: { vscode: join(here, "vscode-mock.cjs") },
  nodePaths: [join(ext, "node_modules")],
  outfile: join(opt.out, "out", "git.js"),
});
copyFileSync(join(here, "scm.cjs"), join(opt.out, "scm.cjs"));
const cmds = [{ name: "scm", args: ["scm.cjs", "", "scm-work"], timeoutMs: 600000 }, { name: "scm (times)", args: ["scm.cjs", "", "scm-times"], env: { SCM_TIMES: "1" }, compare: "code", timeoutMs: 600000 }];
writeFileSync(join(opt.out, "cmds.json"), JSON.stringify(cmds, null, 2) + "\n");
if (opt.tool) {
  const git = JSON.parse(readFileSync(join(root, "compat", "tools.json"), "utf8")).tools.find((t) => t.commands.includes("git"));
  const tgz = execFileSync("npm", ["pack", "--silent", git.name + "@" + git.version, "--pack-destination", opt.out], { encoding: "utf8" }).trim().split("\n").pop();
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(join(opt.out, tgz))).digest("base64");
  if (integrity !== git.integrity) throw new Error(tgz + ": not the integrity compat/tools.json pins");
  mkdirSync(join(opt.out, "tool"));
  execFileSync("tar", ["xzf", join(opt.out, tgz), "-C", join(opt.out, "tool"), "--strip-components=1"]);
  rmSync(join(opt.out, tgz));
}
console.log("built " + opt.out + (opt.tool ? " (with the wasm git in tool/)" : ""));
