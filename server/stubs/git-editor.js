#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// In place of the git extension's git-editor.sh (server/pack.mjs): git-editor-main.js, with the arguments the shell
// script gives it, in a host process (the shell script would run in the guest, which cannot reach the extension host's
// IPC socket).
"use strict";
const words = (s) => String(s ?? "").split(/\s+/).filter(Boolean);
process.argv = [process.argv[0], process.env.VSCODE_GIT_EDITOR_MAIN, ...words(process.env.VSCODE_GIT_EDITOR_EXTRA_ARGS), ...process.argv.slice(2)];
require(process.env.VSCODE_GIT_EDITOR_MAIN);
