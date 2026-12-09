#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Startup timings over time: compares smoke test results (smoke.mjs --out) with the history of earlier runs and
// prints a table of each mark against the median of the last runs of the same browser, flagging regressions.
//
//   node test/e2e/trend.mjs --history smoke-history.json --result smoke-results.json [--result ...] [--append]
//                           [--last 10] [--keep 100]
//
// --append adds the results to the history (CI: runs of develop; pull requests only compare). A mark regresses when
// it is 25 % and 300 ms over the median. Results whose checks failed are shown but neither compared nor kept.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({
  options: {
    history: { type: "string", default: "smoke-history.json" },
    result: { type: "string", multiple: true, default: [] },
    append: { type: "boolean", default: false },
    last: { type: "string", default: "10" },
    keep: { type: "string", default: "100" },
  },
});
const MARKS = ["workbench", "podReady", "serverListening", "remoteConnected", "explorer", "nodeExtension"];
const LAST = Number(opt.last);

const history = existsSync(opt.history) ? JSON.parse(readFileSync(opt.history, "utf8")) : [];
const entries = opt.result.filter((f) => existsSync(f)).map((f) => {
  const r = JSON.parse(readFileSync(f, "utf8"));
  const pick = (load) => Object.fromEntries(MARKS.filter((m) => typeof r[load]?.[m] === "number").map((m) => [m, r[load][m]]));
  return {
    date: new Date().toISOString(),
    commit: r.manifest?.commit ?? process.env.GITHUB_SHA ?? "",
    ref: process.env.GITHUB_REF_NAME ?? "",
    run: process.env.GITHUB_RUN_ID ?? "",
    browser: r.browser,
    // Checks that need the internet (smoke.mjs: network) do not make a run's timings unusable.
    ok: Object.values(r.checks ?? {}).every((c) => c.ok || c.network),
    cold: pick("cold"),
    warm: pick("warm"),
  };
});

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : undefined;
};
const sec = (ms) => (ms === undefined ? "–" : (ms / 1000).toFixed(2) + " s");

let regressions = 0;
const regressed = [];
const lines = ["### WebCode startup trend", ""];
for (const e of entries) {
  const past = history.filter((h) => h.browser === e.browser && h.ok).slice(-LAST);
  lines.push("#### " + e.browser + (e.ok ? "" : " (checks failed: not compared)") + " — against the median of the last " + past.length + " runs of develop", "");
  lines.push("| load | mark | this run | median | change | last runs |", "|---|---|---|---|---|---|");
  for (const load of ["cold", "warm"]) {
    for (const m of MARKS) {
      const now = e[load][m];
      const values = past.map((h) => h[load]?.[m]).filter((v) => typeof v === "number");
      const med = median(values);
      let change = "";
      if (now !== undefined && med !== undefined) {
        const d = now - med;
        change = (d >= 0 ? "+" : "") + (d / 1000).toFixed(2) + " s";
        if (e.ok && now > med * 1.25 && d > 300) {
          change = "**" + change + " ⚠**";
          regressions++;
          // In the log too (the job summary is not in gh run view --log).
          regressed.push(e.browser + " " + load + " " + m + ": " + sec(now) + " (median " + sec(med) + ", +" + (d / 1000).toFixed(2) + " s)");
        }
      }
      if (now === undefined && med === undefined) continue;
      lines.push("| " + load + " | " + m + " | " + sec(now) + " | " + sec(med) + " | " + change + " | " + values.slice(-LAST).map((v) => (v / 1000).toFixed(1)).join(" ") + " |");
    }
  }
  lines.push("");
}
if (!entries.length) lines.push("No smoke results.", "");
if (regressions) lines.push("> [!WARNING]", "> " + regressions + " mark(s) regressed: 25 % and 300 ms over the median of the last runs.", "");
const summary = lines.join("\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
for (const line of regressed) console.log("trend: regressed " + line);
if (!regressed.length && entries.length) console.log("trend: no regression against the last runs of develop");
if (process.env.GITHUB_ACTIONS) for (const line of regressed) console.log("::warning title=Startup trend::regressed " + line);

if (opt.append) {
  const kept = [...history, ...entries.filter((e) => e.ok)].slice(-Number(opt.keep));
  writeFileSync(opt.history, JSON.stringify(kept, null, 1) + "\n");
  console.error("trend: " + kept.length + " runs in " + opt.history);
}
