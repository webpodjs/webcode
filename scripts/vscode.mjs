#!/usr/bin/env node
// Manages the VS Code OSS checkout in lib/vscode: the pinned upstream commit, the patch queue in
// patches/ (one commit per patch on top of the upstream commit) and the overlay: src/ and extensions/,
// copied over lib/vscode/src and lib/vscode/extensions.
//
//   node scripts/vscode.mjs setup          clone the pinned commit into lib/vscode
//   node scripts/vscode.mjs apply          reset lib/vscode to upstream, apply patches/series, copy the overlay
//   node scripts/vscode.mjs sync           copy the overlay into lib/vscode again (after editing it)
//   node scripts/vscode.mjs export         write the patch commits in lib/vscode back to patches/
//   node scripts/vscode.mjs rebase <tag>   move the patch commits onto another upstream tag
//   node scripts/vscode.mjs rebase --continue   after resolving a conflict in lib/vscode
//   node scripts/vscode.mjs status         show the checkout, the base and the patch commits
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VSCODE = join(ROOT, "lib", "vscode");
const PATCHES = join(ROOT, "patches");
const SERIES = join(PATCHES, "series");
// WebCode's files at their place in VS Code's tree: workbench sources, and built-in extensions of its own.
const OVERLAY = ["src", "extensions"];
const UPSTREAM_FILE = join(ROOT, "upstream.json");
// The upstream commit the patch commits sit on.
const BASE_REF = "refs/webcode/base";

const readUpstream = () => JSON.parse(readFileSync(UPSTREAM_FILE, "utf8"));

function git(args, opts = {}) {
  return execFileSync("git", ["-C", VSCODE, ...args], {
    encoding: "utf8",
    stdio: opts.inherit ? "inherit" : [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input: opts.input,
  });
}

function tryGit(args) {
  try {
    return git(args).trim();
  } catch {
    return null;
  }
}

function log(msg) {
  process.stderr.write("vscode: " + msg + "\n");
}

// lib/vscode is a scratch repository that is never pushed: its commits are the patch queue, made
// with a fixed identity so that a contributor's or CI's git configuration does not matter.
function configureRepo() {
  git(["config", "user.name", "webcode"]);
  git(["config", "user.email", "webcode@localhost"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "core.autocrlf", "false"]);
}

function fetchCommit(repository, ref) {
  git(["fetch", "--depth", "1", "--no-tags", repository, ref], { inherit: true });
  return git(["rev-parse", "FETCH_HEAD"]).trim();
}

function setup() {
  const { repository, tag, commit } = readUpstream();
  if (!existsSync(join(VSCODE, ".git"))) {
    mkdirSync(VSCODE, { recursive: true });
    execFileSync("git", ["init", "-q", VSCODE], { stdio: "inherit" });
  }
  configureRepo();
  if (tryGit(["cat-file", "-e", commit + "^{commit}"]) === null) {
    log("fetching " + tag + " (" + commit + ")");
    const fetched = fetchCommit(repository, "refs/tags/" + tag);
    if (fetched !== commit) {
      // A tag must not move; fall back to the commit itself.
      log("tag " + tag + " is " + fetched + ", expected " + commit + ": fetching the commit");
      fetchCommit(repository, commit);
    }
  }
  git(["update-ref", BASE_REF, commit]);
  if (tryGit(["rev-parse", "--verify", "HEAD"]) === null) {
    git(["checkout", "-q", "-B", "webcode", commit]);
  }
  log("lib/vscode is at " + git(["rev-parse", "--short", "HEAD"]).trim() + " (upstream " + tag + ")");
}

function readSeries() {
  if (!existsSync(SERIES)) return [];
  return readFileSync(SERIES, "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
}

// A patch file: a description (free text, its first line the title), then the diff.
function parsePatch(name) {
  const text = readFileSync(join(PATCHES, name), "utf8");
  const at = text.search(/^diff --git /m);
  if (at < 0) throw new Error("patches/" + name + ": no diff in it");
  const description = text.slice(0, at).trim();
  return { description, diff: text.slice(at) };
}

function copyOverlay() {
  let n = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else n++;
    }
  };
  for (const dir of OVERLAY) {
    if (!existsSync(join(ROOT, dir))) continue;
    walk(join(ROOT, dir));
    cpSync(join(ROOT, dir), join(VSCODE, dir), { recursive: true });
  }
  return n;
}

function requireCheckout() {
  if (!existsSync(join(VSCODE, ".git"))) {
    log("no checkout: run node scripts/vscode.mjs setup");
    process.exit(1);
  }
}

function apply() {
  setup();
  const { commit } = readUpstream();
  // Back to the pristine upstream tree. Ignored files (node_modules, build outputs) stay.
  git(["checkout", "-q", "-B", "webcode", commit]);
  git(["reset", "-q", "--hard", commit]);
  git(["clean", "-q", "-fd"]);
  for (const name of readSeries()) {
    const { description, diff } = parsePatch(name);
    try {
      git(["apply", "--index", "--whitespace=nowarn", "-"], { input: diff });
    } catch (e) {
      log("patches/" + name + " does not apply:\n" + (e.stderr || e.message));
      log("fix it in lib/vscode (git apply --reject, edit, git add, git commit), then run export");
      process.exit(1);
    }
    const title = name.replace(/\.diff$/, "");
    const message = description ? title + "\n\n" + description + "\n" : title + "\n";
    git(["commit", "-q", "--no-verify", "-F", "-"], { input: message });
    log("applied " + name);
  }
  const n = copyOverlay();
  log("copied " + n + " overlay files");
}

function sync() {
  requireCheckout();
  log("copied " + copyOverlay() + " overlay files");
}

function patchCommits() {
  const out = git(["rev-list", "--reverse", BASE_REF + "..HEAD"]).trim();
  return out ? out.split("\n") : [];
}

function exportPatches() {
  requireCheckout();
  const commits = patchCommits();
  const names = [];
  for (const c of commits) {
    const subject = git(["log", "-1", "--format=%s", c]).trim();
    const body = git(["log", "-1", "--format=%b", c]).trim();
    const name = subject.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/\.diff$/, "") + ".diff";
    if (names.includes(name)) throw new Error("two patch commits are named " + name);
    // Overlay files are copied, not patched: a patch commit must not add them.
    const diff = git(["diff-tree", "-p", "--binary", "--no-color", "--full-index", "--no-renames", c + "^", c]);
    const added = diff.match(/^\+\+\+ b\/(.*)$/gm) || [];
    for (const line of added) {
      const file = line.slice(6);
      if (OVERLAY.some((dir) => file.startsWith(dir + "/")) && existsSync(join(ROOT, file))) {
        throw new Error(name + " changes " + file + ", which is an overlay file: edit it in this repository instead");
      }
    }
    writeFileSync(join(PATCHES, name), (body ? body + "\n\n" : "") + diff);
    names.push(name);
  }
  mkdirSync(PATCHES, { recursive: true });
  for (const f of readdirSync(PATCHES)) {
    if (f.endsWith(".diff") && !names.includes(f)) rmSync(join(PATCHES, f));
  }
  writeFileSync(SERIES, names.join("\n") + (names.length ? "\n" : ""));
  log("exported " + names.length + " patches to " + relative(ROOT, PATCHES));
}

function rebase(args) {
  requireCheckout();
  const upstream = readUpstream();
  const pendingFile = join(VSCODE, ".git", "webcode-rebase.json");
  let target;
  if (args[0] === "--continue") {
    if (!existsSync(pendingFile)) throw new Error("no rebase in progress");
    target = JSON.parse(readFileSync(pendingFile, "utf8"));
    if (existsSync(join(VSCODE, ".git", "rebase-merge")) || existsSync(join(VSCODE, ".git", "rebase-apply"))) {
      try {
        execFileSync("git", ["-C", VSCODE, "-c", "core.editor=true", "rebase", "--continue"], { stdio: "inherit" });
      } catch {
        log("still conflicting: resolve, git add, then run rebase --continue again");
        process.exit(1);
      }
    }
  } else {
    const tag = args[0];
    if (!tag) throw new Error("usage: rebase <tag> | rebase --continue");
    log("fetching " + tag);
    const commit = fetchCommit(upstream.repository, "refs/tags/" + tag);
    target = { tag, commit };
    writeFileSync(pendingFile, JSON.stringify(target));
    // Overlay files are untracked; remove them so the rebase sees a clean tree.
    git(["clean", "-q", "-fd"]);
    try {
      execFileSync("git", ["-C", VSCODE, "rebase", "--onto", commit, BASE_REF, "webcode"], { stdio: "inherit" });
    } catch {
      log("conflicts: resolve them in lib/vscode, git add, then node scripts/vscode.mjs rebase --continue");
      process.exit(1);
    }
  }
  git(["update-ref", BASE_REF, target.commit]);
  writeFileSync(UPSTREAM_FILE, JSON.stringify({ ...upstream, tag: target.tag, commit: target.commit }, null, 2) + "\n");
  rmSync(pendingFile, { force: true });
  exportPatches();
  log("rebased onto " + target.tag + " (" + target.commit + "); run apply, then build and test");
}

function status() {
  const { tag, commit } = readUpstream();
  console.log("upstream: " + tag + " " + commit);
  if (!existsSync(join(VSCODE, ".git"))) {
    console.log("lib/vscode: not set up");
    return;
  }
  console.log("base:     " + (tryGit(["rev-parse", BASE_REF]) ?? "(none)"));
  console.log("HEAD:     " + git(["rev-parse", "HEAD"]).trim());
  for (const c of patchCommits()) console.log("  " + git(["log", "-1", "--format=%h %s", c]).trim());
  const dirty = git(["status", "--porcelain", "--untracked-files=no"]).trim();
  if (dirty) console.log("uncommitted changes:\n" + dirty);
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = { setup, apply, sync, export: exportPatches, rebase: () => rebase(rest), status };
if (!commands[cmd]) {
  console.error("usage: node scripts/vscode.mjs <" + Object.keys(commands).join("|") + ">");
  process.exit(2);
}
try {
  commands[cmd]();
} catch (e) {
  log(e.message);
  process.exit(1);
}
