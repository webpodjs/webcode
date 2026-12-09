/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// vite preview of dist/web for a check, as the smoke test serves it, on a port of the check's own: a vite left
// running by an earlier step (one that timed out) holds another. The page also takes the two ports above it (the
// preview and execution origins).
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Serves dist/web on port; resolves to its address and a function that stops the server. */
export async function servePreview(port) {
  const server = spawn(process.execPath, [join(ROOT, "web", "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--bypass-lock", "--outDir", join(ROOT, "dist", "web")], {
    cwd: join(ROOT, "web"),
    // NO_COLOR: in CI (CI=true) vite colors its output, piped too ("\x1b[1mLocal\x1b[22m:"), and its start would not be seen.
    env: { ...process.env, NO_COLOR: "1", WEBCODE_EXEC_OUT_DIR: join(ROOT, "dist", "exec"), WEBCODE_SERVER_PACK: join(ROOT, "dist", "server-pack") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  // Stopped with the check, also when the step's time limit ends it.
  const kill = () => server.exitCode === null && server.kill();
  process.once("exit", kill);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  let output = "";
  let started = false;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { kill(); reject(new Error("vite preview did not start in 60 s: " + output.slice(-1000))); }, 60000);
    // Read all along: vite stops once a pipe left unread is full.
    server.stdout.on("data", (d) => {
      if (started) return;
      output += String(d);
      if (/Local:/.test(output.replace(/\x1b\[[0-9;]*m/g, ""))) {
        started = true;
        clearTimeout(timer);
        resolve();
      }
    });
    exited.then((code) => { clearTimeout(timer); reject(new Error("vite preview exited " + code + ": " + output.slice(-1000))); });
  });
  return {
    url: "http://127.0.0.1:" + port + "/",
    stop: async () => {
      kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    },
  };
}
