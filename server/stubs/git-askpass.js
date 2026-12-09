#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// In place of the git extension's askpass.sh and ssh-askpass.sh (server/pack.mjs): the same work as a node script,
// which host mode runs as a host process. The shell scripts run in the guest (backquotes, mktemp, cat), where node
// cannot reach the extension host's IPC socket, a unix socket between host processes: git got no credentials. It runs
// askpass-main.js as the shell script does (VSCODE_GIT_ASKPASS_PIPE, VSCODE_GIT_ASKPASS_TYPE by the script's name, the
// prompt's words as its arguments, as $* splits them) and prints what it wrote to the pipe file.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path");
const out = path.join(os.tmpdir(), "vscode-git-askpass-" + process.pid + "-" + Date.now());
process.env.VSCODE_GIT_ASKPASS_PIPE = out;
process.env.VSCODE_GIT_ASKPASS_TYPE = path.basename(process.argv[1]).startsWith("ssh-") ? "ssh" : "https";
const words = (s) => String(s ?? "").split(/\s+/).filter(Boolean);
const exit = process.exit.bind(process);
process.exit = (code) => {
  if (!code) try { fs.writeSync(1, fs.readFileSync(out)); } catch { code = 1; }
  try { fs.unlinkSync(out); } catch {}
  exit(code);
};
process.argv = [process.argv[0], process.env.VSCODE_GIT_ASKPASS_MAIN, ...words(process.env.VSCODE_GIT_ASKPASS_EXTRA_ARGS), ...words(process.argv.slice(2).join(" "))];
require(process.env.VSCODE_GIT_ASKPASS_MAIN);
