#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A first visit of a build (dist/) on a slow network: serves it with vite preview, puts a slow link in front of it (an
// HTTP proxy that Chromium takes for every request, loopback included: the page, the execution origin, the frames,
// Workers), loads the page in an empty profile and says when each part was ready and what came over the link.
//
//   node test/e2e/coldstart.mjs [--profile 10m|4g|fast] [--down <kbit/s>] [--up <kbit/s>] [--rtt <ms>] [--no-edge] [--out <file>]
//
// Profiles: 10m 10 Mbit/s down, 5 up, 40 ms; 4g 4 Mbit/s, 1.5 up, 80 ms; fast no limit. The link shares its bandwidth
// fairly between the responses in flight (as TCP connections roughly do; it does not know HTTP/2's priorities). --edge
// (the default) compresses what a CDN's edge would (text, JavaScript, JSON, SVG, WebAssembly, when sent as it is):
// vite preview leaves the execution origin's files as they are, a deployment's edge does not.
// Marks, in milliseconds from the navigation's start: workbench (the editor's parts shown), hostReady and guestReady
// (the pod's stages), explorer (a file written once the pod is up is listed), serverListening, terminal (a prompt),
// nodeExtension (a command of a Node extension, git's, ran).
import http from "node:http";
import zlib from "node:zlib";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { servePreview } from "./serve.mjs";
import { acceptTrustRequest } from "./trust.mjs";

const PROFILES = { "10m": [10000, 5000, 40], "4g": [4000, 1500, 80], fast: [0, 0, 0] };
const { values: opt } = parseArgs({
  options: {
    profile: { type: "string", default: "10m" },
    down: { type: "string" }, up: { type: "string" }, rtt: { type: "string" },
    edge: { type: "boolean", default: true },
    out: { type: "string", default: "coldstart-results.json" },
    port: { type: "string", default: "8090" },
    timeout: { type: "string", default: "900" },
  },
  allowNegative: true,
});
const [pDown, pUp, pRtt] = PROFILES[opt.profile] ?? PROFILES["10m"];
const DOWN = Number(opt.down ?? pDown), UP = Number(opt.up ?? pUp), RTT = Number(opt.rtt ?? pRtt);

/** A link of kbit/s (0: no limit) shared round robin by its flows, each byte RTT/2 late. */
function link(kbit) {
  const rate = kbit * 1000 / 8, flows = [];
  let budget = 0, last = performance.now(), rr = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    budget = rate ? Math.min(budget + rate * (now - last) / 1000, Math.max(rate * 0.01, 4096)) : Infinity;
    last = now;
    for (let progress = true; budget > 0 && progress; rr++) {
      progress = false;
      for (let k = 0; k < flows.length && budget > 0; k++) {
        const f = flows[(rr + k) % flows.length], c = f[0];
        if (!c || c.at > now) continue;
        const n = Math.min(c.buf.length, 4096, Math.ceil(budget));
        c.out(c.buf.subarray(0, n));
        c.buf = c.buf.subarray(n); budget -= n; progress = true;
        if (!c.buf.length) { f.shift(); c.done(); }
      }
    }
    for (let i = flows.length - 1; i >= 0; i--) if (flows[i].closed && !flows[i].length) flows.splice(i, 1);
  }, 2);
  timer.unref();
  return () => {
    const f = [];
    flows.push(f);
    return {
      send: (buf, out = () => {}) => new Promise((done) => f.push({ at: performance.now() + RTT / 2, buf, out, done })),
      close: () => { f.closed = true; },
      // The reader went: what is queued is not sent.
      drop: () => { for (const c of f.splice(0)) c.done(); f.closed = true; },
    };
  };
}

const COMPRESSIBLE = /^(text\/|application\/(javascript|json|wasm|xml|manifest\+json)|image\/svg)/;
const traffic = { down: 0, up: 0, requests: 0, byCategory: {} };
const category = (path) =>
  path.startsWith("/webcode-server/") ? "server tree" :
  path.startsWith("/vscode/") ? (path.includes("/extensions/") ? "web extensions" : "workbench") :
  path.startsWith("/images/") ? "webpod image and boot snapshot" :
  path.startsWith("/engine/") ? "webpod engine" :
  path.startsWith("/host-exec/") ? "webpod host processes" :
  /^\/(sdk|fs-worker|net-worker)\//.test(path) ? "webpod sdk and workers" : "page";

/** The slow link as an HTTP proxy. */
async function startProxy() {
  const downLink = link(DOWN), upLink = link(UP);
  const server = http.createServer(async (req, res) => {
    traffic.requests++;
    const url = new URL(req.url);
    const up = upLink();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    await up.send(Buffer.concat([Buffer.from(req.method + " " + req.url + JSON.stringify(req.headers)), body]));
    up.close();
    traffic.up += body.length;
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    const host = url.hostname === "localhost" || url.hostname.endsWith(".localhost") ? "127.0.0.1" : url.hostname;
    const out = http.request({ host, port: url.port || 80, method: req.method, path: url.pathname + url.search, headers }, async (r) => {
      const flow = downLink(), rh = { ...r.headers };
      let stream = r;
      if (opt.edge && !rh["content-encoding"] && r.statusCode === 200 && COMPRESSIBLE.test(String(rh["content-type"] ?? "")) && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
        stream = r.pipe(zlib.createGzip({ level: 6 }));
        rh["content-encoding"] = "gzip";
        delete rh["content-length"];
      }
      let n = 200, gone = false;
      res.on("close", () => { if (!res.writableFinished) { gone = true; flow.drop(); r.destroy(); } });
      await flow.send(Buffer.alloc(n));
      res.writeHead(r.statusCode, r.statusMessage, rh);
      try {
        for await (const c of stream) {
          if (gone) break;
          await flow.send(c, (part) => { n += part.length; res.write(part); });
        }
      } catch { /* the reader went */ }
      flow.close();
      res.end();
      traffic.down += n;
      const k = category(url.pathname);
      traffic.byCategory[k] = (traffic.byCategory[k] ?? 0) + n;
    });
    out.on("error", (e) => { res.writeHead(502); res.end(String(e)); });
    out.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, close: () => server.close() };
}

const MARKER = () => {
  const marks = (globalThis.__cold = {});
  const mark = (n) => { if (!(n in marks)) marks[n] = Math.round(performance.now()); };
  const rules = [[/^\[webcode\] server: .*listening on/, "serverListening"], [/^COLD host/, "hostReady"], [/^COLD guest/, "guestReady"]];
  for (const level of ["log", "info", "debug", "warn", "error"]) {
    const original = console[level];
    console[level] = function (...args) { const t = args.map(String).join(" "); for (const [re, n] of rules) if (re.test(t)) mark(n); return original.apply(this, args); };
  }
  new MutationObserver(() => {
    if (document.querySelector(".monaco-workbench .part.editor")) mark("workbench");
    if ([...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].some((r) => r.textContent.includes("cold-start.md"))) mark("explorer");
    if ((document.querySelector(".terminal-wrapper .xterm-rows")?.textContent ?? "").trim()) mark("terminal");
  }).observe(document, { subtree: true, childList: true, characterData: true });
};

async function main() {
  const preview = await servePreview(Number(opt.port));
  const proxy = await startProxy();
  const browser = await chromium.launch({ proxy: { server: "http://127.0.0.1:" + proxy.port, bypass: "<-loopback>" } });
  const limit = setTimeout(() => { console.error("coldstart: more than " + opt.timeout + " s"); process.exit(1); }, Number(opt.timeout) * 1000);
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(MARKER);
    const page = await context.newPage();
    const marks = () => page.evaluate(() => globalThis.__cold).catch(() => ({}));
    const until = async (name) => { for (;;) { const m = await marks(); if (m?.[name] !== undefined) return; await new Promise((r) => setTimeout(r, 250)); } };
    await page.goto(preview.url + "?pod=coldstart&e2e");
    await page.waitForFunction(() => globalThis.webcodePod, null, { timeout: 0 });
    await page.evaluate(async () => {
      const pod = await globalThis.webcodePod;
      console.log("COLD host");
      void pod.ready.guest.then(() => console.log("COLD guest"));
      await pod.fs.writeFile("/workspace/cold-start.md", "# cold start\n");
      await pod.fs.mkdir("/workspace/.vscode", { recursive: true });
      // The DOM renderer, whose rows say when the prompt is there.
      await pod.fs.writeFile("/workspace/.vscode/settings.json", JSON.stringify({ "terminal.integrated.gpuAcceleration": "off" }));
    });
    await until("explorer");
    // The terminal asks for trust first (/workspace opens in Restricted Mode): the answer a user gives.
    await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.terminal.new"); });
    while (!(await marks())?.terminal) { await acceptTrustRequest(page); await new Promise((r) => setTimeout(r, 250)); }
    await page.evaluate(async () => { await globalThis.webcodeWorkbench.commands.executeCommand("git.refresh").catch(() => {}); globalThis.__cold.nodeExtension = Math.round(performance.now()); });
    await until("serverListening");
    const result = { profile: { down: DOWN, up: UP, rtt: RTT, edge: opt.edge }, marks: await marks(), traffic };
    writeFileSync(opt.out, JSON.stringify(result, null, 2) + "\n");
    const s = (ms) => (ms === undefined ? "–" : (ms / 1000).toFixed(1) + " s");
    console.log("link " + (DOWN ? DOWN / 1000 + " Mbit/s down, " + UP / 1000 + " up, " + RTT + " ms" : "unlimited"));
    for (const k of ["workbench", "hostReady", "explorer", "guestReady", "terminal", "serverListening", "nodeExtension"]) console.log(k.padEnd(16) + s(result.marks[k]));
    console.log("downloaded " + (traffic.down / 1e6).toFixed(1) + " MB in " + traffic.requests + " requests");
    for (const [k, v] of Object.entries(traffic.byCategory).sort((a, b) => b[1] - a[1])) console.log("  " + k.padEnd(32) + (v / 1e6).toFixed(1) + " MB");
  } finally {
    clearTimeout(limit);
    await browser.close();
    proxy.close();
    await preview.stop();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
