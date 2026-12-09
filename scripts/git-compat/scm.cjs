/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// VS Code's git extension (its Git and Repository classes, extensions/git/src/git.ts, bundled with a stand-in for the
// vscode module) against a git: what the Source Control view, the diff editors, the timeline, blame and the branch,
// stash, merge, rebase and remote commands run. Prints each operation's result (what the extension parses out of git's
// output); with SCM_TIMES=1 each one's time on stderr, with SCM_COMMANDS=1 the command lines the extension ran.
//   node scm.cjs [git] [dir]       git: the git to run (a path, as git.path), dir: where the repositories go
// Built by build.mjs (docs/git.md, "Checking git"); the same output from two gits is the same Source Control view.
"use strict";
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { Git } = require("./out/git.js");
// (default: in host mode the tool package's wasm, tool/bin/git.wasm beside this script, else the git on PATH)
const gitPath = process.argv[2] || (globalThis[Symbol.for("webpod.host")] ? path.join(__dirname, "tool/bin/git.wasm") : "git");
const root = path.resolve(process.argv[3] || "scm-work");
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root + "/home", { recursive: true });
// Fixed identities and dates: the same commits, so the same hashes, whichever git makes them.
const env = { HOME: root + "/home", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test User", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test User", GIT_COMMITTER_EMAIL: "test@example.com", GIT_AUTHOR_DATE: "1700000000 +0000", GIT_COMMITTER_DATE: "1700000000 +0000", TZ: "UTC" };
Object.assign(process.env, env);
fs.writeFileSync(root + "/home/.gitconfig", "[init]\n\tdefaultBranch = main\n[user]\n\tname = Test User\n\temail = test@example.com\n");
const logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, appendLine() {}, append() {} };
const commands = [];
const out = [];
const times = [];
const clean = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Uint8Array || (x && x.type === "Buffer") ? "bytes:" + Buffer.from(x.data ?? x).toString("hex").slice(0, 64) : x instanceof Date ? x.toISOString() : typeof x === "string" ? x.split(root).join("<root>") : x)));
const say = (what, v) => out.push(what + " " + (v === undefined ? "done" : JSON.stringify(clean(v))));
async function step(what, f) {
  const t0 = process.hrtime.bigint();
  try { say(what, await f()); }
  catch (e) { say(what, { error: e.gitErrorCode ?? null, exitCode: e.exitCode ?? null, message: String(e.stderr || e.message).split(root).join("<root>").trim().split("\n")[0] }); }
  times.push([what, Number(process.hrtime.bigint() - t0) / 1e6]);
}
const write = (p, s) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };
const run = (cwd, ...args) => { try { return cp.execFileSync(gitPath, args, { cwd: path.join(root, cwd), env: process.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { out.push("run " + args.join(" ") + " failed: " + String(e.stderr).split(root).join("<root>").trim()); } };

(async () => {
  // The extension's findGit: git --version.
  const version = await new Promise((res) => {
    const c = cp.spawn(gitPath, ["--version"], { env: process.env });
    let s = "";
    c.stdout.on("data", (d) => (s += d));
    c.on("exit", () => res(s.trim().replace(/^git version /, "").replace(/\.windows.*/, "")));
  });
  out.push("version is a version " + /^\d+\.\d+\.\d+/.test(version));
  const git = new Git({ gitPath, userAgent: "git/" + version + " (webcode)", version, env: {} });
  git.onOutput.on("log", (s) => { for (const l of s.split("\n")) { const m = /^> git (.*) \[\d+ms\]/.exec(l); if (m) commands.push(m[1].split(root).join("<root>")); } });

  // A remote (bare), the work tree.
  write("work/README.md", "# demo\n\nA small project.\n");
  write("work/src/main.c", "#include <stdio.h>\nint main(void) {\n  printf(\"%d\\n\", 5);\n  return 0;\n}\n");
  write("work/src/util.c", "int add(int a, int b) { return a + b; }\n");
  write("work/bin.dat", "\u0000\u0001binary\u0000data\n");
  write("work/.gitignore", "*.log\nbuild/\n");
  write("work/app.log", "log\n");
  await step("init", () => git.init(root + "/work", { defaultBranch: "main" }));
  fs.mkdirSync(root + "/remote.git");
  await step("init bare remote", () => run("remote.git", "init", "-q", "--bare"));
  await step("getRepositoryRoot", () => git.getRepositoryRoot(root + "/work/src"));
  await step("getRepositoryDotGit", () => git.getRepositoryDotGit(root + "/work"));
  const repo = git.open(root + "/work", undefined, await git.getRepositoryDotGit(root + "/work"), logger);
  const refresh = async (label) => {
    await step(label + ": getStatus", () => repo.getStatus({ untrackedChanges: "mixed" }));
    await step(label + ": getHEADRef", () => repo.getHEADRef());
    await step(label + ": getRefs", () => repo.getRefs({ sort: "committerdate" }));
    await step(label + ": getRemotes", () => repo.getRemotes());
    await step(label + ": getStashes", () => repo.getStashes());
    await step(label + ": getWorktrees", () => repo.getWorktrees());
    await step(label + ": getSubmodules", () => repo.getSubmodules());
  };
  await refresh("empty");
  await step("getConfigs local", () => repo.getConfigs("local").then((l) => l.filter((c) => !/^core\.(filemode|symlinks|ignorecase|precomposeunicode)$/.test(c.key))));
  await step("config set", () => repo.config("set", "local", "commit.gpgsign", "false"));
  await step("config get", () => repo.config("get", "local", "commit.gpgsign"));
  await step("getCommitTemplate", () => repo.getCommitTemplate());
  // (the extension's Repository.checkIgnore: check-ignore -v -z --stdin, the paths on stdin)
  await step("check-ignore", () => new Promise((res) => {
    const c = repo.stream(["check-ignore", "-v", "-z", "--stdin"], { stdio: [null, null, null] });
    let data = "";
    c.stdout.on("data", (d) => (data += d));
    c.on("exit", (code) => res({ code, out: data.split("\0").filter(Boolean) }));
    c.stdin.end([root + "/work/app.log", root + "/work/README.md", root + "/work/build/x"].join("\0"), "utf8");
  }));
  await step("add", () => repo.add([root + "/work/README.md", root + "/work/src/main.c", root + "/work/src/util.c", root + "/work/bin.dat", root + "/work/.gitignore"]));
  await step("diffIndexWithHEAD (no HEAD)", () => repo.diffIndexWithHEAD());
  await step("commit", () => repo.commit("first commit\n\nwith a body"));
  await refresh("after the first commit");
  await step("getHEAD", () => repo.getHEAD());
  await step("getCommit", () => repo.getCommit("HEAD"));
  await step("log", () => repo.log({ maxEntries: 10 }));
  // Changes: an edit, a new file, a delete, a rename; staged and not.
  write("work/src/main.c", "#include <stdio.h>\nint main(void) {\n  /* edited */\n  printf(\"%d\\n\", 6);\n  return 0;\n}\n");
  write("work/docs/guide.md", "# Guide\n");
  fs.unlinkSync(root + "/work/bin.dat");
  fs.renameSync(root + "/work/src/util.c", root + "/work/src/math.c");
  await refresh("with changes");
  await step("diffWithHEAD", () => repo.diffWithHEAD());
  await step("diffWithHEAD file", () => repo.diffWithHEAD("src/main.c"));
  await step("diff", () => repo.diff());
  await step("buffer HEAD:src/main.c", () => repo.buffer("HEAD", "src/main.c").then((b) => b.toString()));
  await step("getObjectDetails", () => repo.getObjectDetails("HEAD", "src/main.c"));
  await step("lstree", () => repo.lstree("HEAD"));
  await step("lsfiles", () => repo.lsfiles("src/main.c"));
  await step("detectObjectType", () => repo.getObjectDetails("HEAD", "bin.dat").then((d) => repo.detectObjectType(d.object)));
  // (the uncommitted lines' date is now's)
  await step("blame", () => repo.blame("src/main.c").then((t) => t.replace(/(Not Committed Yet) \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/g, "$1 <now>")));
  await step("blame2", () => repo.blame2("src/main.c").then((l) => l.map((b) => (/^0+$/.test(b.hash) ? { ...b, authorDate: "<now>" } : b))));
  await step("add -A", () => repo.add([], { update: false }).then(() => repo.add([root + "/work/docs/guide.md", root + "/work/src/math.c"])));
  await step("diffIndexWithHEAD", () => repo.diffIndexWithHEAD());
  await step("diffIndexWithHEAD file", () => repo.diffIndexWithHEAD("src/main.c"));
  await step("diffIndexWithHEADShortStats", () => repo.diffIndexWithHEADShortStats());
  await refresh("staged");
  await step("restore staged", () => repo.restore([root + "/work/docs/guide.md"], { staged: true }));
  await step("stage (data)", () => repo.stage(root + "/work/docs/guide.md", new TextEncoder().encode("# Guide\n\nstaged by the editor\n")));
  await step("hashObject", () => repo.hashObject("hello\n"));
  await step("commit -a", () => repo.commit("second commit", { all: true }));
  await step("log after second", () => repo.log({ maxEntries: 10 }));
  await step("logFile", () => repo.logFile({ fsPath: root + "/work/src/main.c" }, {}));
  await step("diffBetween", () => repo.diffBetween("HEAD~1", "HEAD"));
  await step("diffBetweenWithStats", () => repo.diffBetweenWithStats("HEAD~1..HEAD", {}));
  await step("diffTrees", () => repo.diffTrees("HEAD~1", "HEAD"));
  await step("showChanges", () => repo.showChanges("HEAD"));
  await step("getMergeBase", () => repo.getMergeBase("HEAD", "HEAD~1"));
  await step("revParse", () => repo.revParse("HEAD~1"));
  // Branches, tags, merge, rebase, cherry-pick, revert.
  await step("branch feature", () => repo.branch("feature", true));
  write("work/src/feature.c", "int feature(void) { return 1; }\n");
  await step("add + commit on feature", () => repo.add([root + "/work/src/feature.c"]).then(() => repo.commit("feature")));
  await step("checkout main", () => repo.checkout("main", []));
  write("work/README.md", "# demo\n\nA small project, on main.\n");
  await step("commit on main", () => repo.commit("main change", { all: true }));
  await step("merge feature", () => repo.merge("feature"));
  await step("log graph", () => repo.log({ maxEntries: 20, refNames: ["main"] }));
  await step("revList", () => repo.revList("feature", "main"));
  await step("getBranch", () => repo.getBranch("feature"));
  await step("tag", () => repo.tag({ name: "v1", message: "first release" }));
  await step("tag lightweight", () => repo.tag({ name: "v1-light" }));
  await step("getRefs after tags", () => repo.getRefs({ sort: "alphabetically" }));
  await step("renameBranch", () => repo.checkout("feature", []).then(() => repo.renameBranch("feature2")).then(() => repo.checkout("main", [])));
  await step("branch topic from HEAD~1", () => repo.branch("topic", false, "HEAD~1"));
  await step("cherryPick", () => repo.checkout("topic", []).then(() => repo.cherryPick("feature2")));
  await step("rebase onto main", () => repo.rebase("main"));
  write("work/src/revert-me.c", "x\n");
  await step("revert", () => repo.add([root + "/work/src/revert-me.c"]).then(() => repo.commit("to revert")).then(() => repo.exec(["revert", "--no-edit", "HEAD"])).then((r) => r.exitCode));
  await step("checkout main again", () => repo.checkout("main", []));
  await step("deleteBranch", () => repo.deleteBranch("topic", true));
  await step("deleteTag", () => repo.deleteTag("v1-light"));
  // A conflict, its merge editor's inputs, and the abort.
  await step("branch conflict", () => repo.branch("conflict", true));
  write("work/README.md", "# demo\n\nconflict side\n");
  await step("commit conflict side", () => repo.commit("conflict side", { all: true }));
  await step("checkout main (conflict)", () => repo.checkout("main", []));
  write("work/README.md", "# demo\n\nmain side\n");
  await step("commit main side", () => repo.commit("main side", { all: true }));
  await step("merge conflict", () => repo.merge("conflict"));
  await step("status in a merge", () => repo.getStatus({}));
  await step("getMergeMessage", () => repo.getMergeMessage());
  await step("buffer :1: :2: :3:", async () => [await repo.buffer(":1", "README.md"), await repo.buffer(":2", "README.md"), await repo.buffer(":3", "README.md")].map((b) => b.toString()));
  await step("mergeAbort", () => repo.mergeAbort());
  // Stashes.
  write("work/src/main.c", "/* stashed */\n");
  write("work/new.txt", "untracked\n");
  await step("createStash", () => repo.createStash("wip", true));
  await step("getStashes", () => repo.getStashes());
  await step("showStash", () => repo.showStash(0));
  await step("applyStash", () => repo.applyStash(0));
  await step("status after apply", () => repo.getStatus({}));
  await step("clean", () => repo.clean([root + "/work/new.txt"]));
  await step("checkout -- file", () => repo.checkout("", [root + "/work/src/main.c"]));
  await step("dropStash", () => repo.dropStash(0));
  await step("reset soft", () => repo.reset("HEAD~1"));
  await step("reset hard", () => repo.reset("HEAD", true));
  // (a patch of the work tree as it is: the README's last line changed)
  { const t = fs.readFileSync(root + "/work/README.md", "utf8"); write("work/README.md", t + "patched\n"); fs.writeFileSync(root + "/readme.patch", run("work", "diff")); write("work/README.md", t); }
  await step("apply", () => repo.apply(root + "/readme.patch"));
  await step("undo (after a commit)", () => repo.commit("to undo", { all: true }).then(() => repo.undo()));
  await step("reset hard again", () => repo.reset("HEAD", true));
  // Remotes on a local path: push, fetch, pull, the remote's refs, upstreams.
  await step("addRemote", () => repo.addRemote("origin", root + "/remote.git"));
  await step("push -u", () => repo.push("origin", "main", true));
  await step("getRemotes after push", () => repo.getRemotes());
  await step("getHEADRef with upstream", () => repo.getHEADRef().then((h) => repo.getBranch(h.name)));
  await step("getRemoteRefs", () => repo.getRemoteRefs("origin"));
  await step("clone", () => git.clone(root + "/remote.git", { parentPath: root, progress: { report() {} } }));
  write("remote/later.txt", "later\n");
  run("remote", "add", "later.txt");
  run("remote", "commit", "-q", "-m", "from the clone");
  run("remote", "push", "-q", "origin", "main");
  await step("fetch", () => repo.fetch({ remote: "origin", prune: true }));
  await step("ahead/behind", () => repo.revList("main", "origin/main").then((l) => l.length));
  await step("pull", () => repo.pull(false, "origin", "main"));
  await step("log after pull", () => repo.log({ maxEntries: 3 }));
  await step("setBranchUpstream", () => repo.branch("side", false).then(() => repo.setBranchUpstream("side", "origin/main")).then(() => repo.getBranch("side")));
  await step("deleteRemoteRef", () => repo.push("origin", "side").then(() => repo.deleteRemoteRef("origin", "side")));
  await step("fetchTags", () => repo.push("origin", "v1").then(() => repo.fetchTags({ remote: "origin", tags: ["v1"] })));
  // Worktrees.
  await step("addWorktree", () => repo.addWorktree({ path: root + "/wt", commitish: "main", branch: "wt-branch" }));
  await step("getWorktrees", () => repo.getWorktrees());
  await step("deleteWorktree", () => repo.deleteWorktree(root + "/wt"));
  await refresh("at the end");
  await step("fsck", () => repo.exec(["fsck", "--strict", "--no-dangling"]).then((r) => r.exitCode));
  console.log(out.join("\n"));
  if (process.env.SCM_COMMANDS) console.error(commands.join("\n"));
  if (process.env.SCM_TIMES) console.error(times.map(([w, ms]) => ms.toFixed(1).padStart(8) + " ms  " + w).join("\n") + "\n" + times.reduce((t, [, ms]) => t + ms, 0).toFixed(0).padStart(8) + " ms  total, " + commands.length + " git commands");
})();
