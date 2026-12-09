#!/usr/bin/env node
// Generates what the extension compatibility table (compat/extensions.json) decides:
//   product/product.json         "extensionKind": the extensions that must not run in the web worker extension host;
//                                 "extensionEnabledApiProposals": the proposed APIs enabled for the table's extensions
//   compat/configuration-defaults.json   the default settings the table's entries need (the embed page passes them
//                                 to the workbench as configurationDefaults)
//   docs/extensions.md           the table, between its markers
// Usage: node scripts/compat.mjs [--check]   (--check: fail if a generated file is not up to date)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const LOCATIONS = ["web", "host", "unsupported"];
const ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/i;

/** Validates the table; returns its entries sorted by id. */
export function entries(table) {
  const seen = new Set();
  const out = [];
  for (const e of table.extensions) {
    const where = `compat/extensions.json: ${e.id ?? "(no id)"}`;
    if (!ID.test(e.id ?? "")) throw new Error(`${where}: id must be publisher.name`);
    const key = e.id.toLowerCase();
    if (seen.has(key)) throw new Error(`${where}: listed twice`);
    seen.add(key);
    if (!LOCATIONS.includes(e.location)) throw new Error(`${where}: location must be one of ${LOCATIONS.join(", ")}`);
    if (!e.reason) throw new Error(`${where}: reason is required`);
    if (!Array.isArray(e.entryPoints) || e.entryPoints.some((p) => p !== "browser" && p !== "main")) throw new Error(`${where}: entryPoints must list "browser" and/or "main"`);
    if (e.location === "host" && !e.entryPoints.includes("main")) throw new Error(`${where}: runs in the Node extension host without a main entry point`);
    for (const k of ["knownIssues", "wpmTools"]) if (e[k] !== undefined && !Array.isArray(e[k])) throw new Error(`${where}: ${k} must be an array`);
    if (e.settings !== undefined && (typeof e.settings !== "object" || Array.isArray(e.settings))) throw new Error(`${where}: settings must be an object`);
    if (e.extensionKind !== undefined && (!Array.isArray(e.extensionKind) || !e.extensionKind.length || e.extensionKind.some((k) => !["ui", "workspace", "web"].includes(k)))) throw new Error(`${where}: extensionKind must list "ui", "workspace" or "web"`);
    if (e.apiProposals !== undefined && (!Array.isArray(e.apiProposals) || e.apiProposals.some((p) => typeof p !== "string" || p.includes("@")))) throw new Error(`${where}: apiProposals must be proposal names, without versions`);
    out.push(e);
  }
  return out.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));
}

/**
 * product.json's extensionKind. The web worker extension host comes first for every extension with a browser entry
 * point (a patch of the workbench); product.json lists the ones of those that must run in the Node extension host.
 * The others need no entry: without a browser entry point an extension runs in the Node extension host anyway, unless
 * its manifest says "ui" (a local one, which WebCode has not): the table's extensionKind replaces the manifest's then.
 */
export function extensionKind(list) {
  const kinds = {};
  for (const e of list) {
    if (e.extensionKind) kinds[e.id] = [...e.extensionKind];
    else if (e.location === "host" && e.entryPoints.includes("browser")) kinds[e.id] = ["workspace", "-web"];
  }
  return kinds;
}

/** The table's wpmTools that compat/tools.json (the tools the page registers in the pod) does not have. */
export function missingTools(list, tools) {
  const commands = new Set(tools.tools.flatMap((t) => t.commands));
  return list.flatMap((e) => (e.wpmTools ?? []).filter((t) => !commands.has(t)).map((t) => `${e.id}: ${t}`));
}

/** product.json's extensionEnabledApiProposals: what the table enables for each extension (the extension's own list wins otherwise). */
export function apiProposals(list) {
  const out = {};
  for (const e of list) if (e.apiProposals?.length) out[e.id] = [...e.apiProposals].sort();
  return out;
}

/** The proposals of the VS Code checkout (lib/vscode), or null without one. */
export function knownProposals(root) {
  const file = join(root, "lib/vscode/src/vs/platform/extensions/common/extensionsApiProposals.ts");
  if (!existsSync(file)) return null;
  return new Set([...readFileSync(file, "utf8").matchAll(/^\t([A-Za-z0-9]+): \{$/gm)].map((m) => m[1]));
}

export function configurationDefaults(list) {
  const out = {};
  for (const e of list) {
    for (const [k, v] of Object.entries(e.settings ?? {})) {
      if (k in out && JSON.stringify(out[k]) !== JSON.stringify(v)) throw new Error(`compat/extensions.json: ${e.id} sets ${k} differently from another entry`);
      out[k] = v;
    }
  }
  return out;
}

const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
export function markdown(list) {
  const restricted = (e) => (e.restrictedMode ?? "") + (e.restrictedModeNote ? ": " + e.restrictedModeNote : "");
  const rows = list.map((e) => `| \`${e.id}\` | ${e.entryPoints.join(", ") || "none"} | ${e.location} | ${cell(restricted(e))} | ${cell(e.reason)} | ${cell((e.knownIssues ?? []).join("; "))} | ${cell([...(e.wpmTools ?? []).map((t) => `wpm: ${t}`), ...(e.replacements ?? [])].join("; "))} |`);
  return ["| Extension | Entry points | Runs in | Restricted Mode | Why | Known issues | Needs |", "|---|---|---|---|---|---|---|", ...rows].join("\n");
}

const BEGIN = "<!-- compat:begin (generated by scripts/compat.mjs from compat/extensions.json) -->";
const END = "<!-- compat:end -->";

function main() {
  const list = entries(JSON.parse(readFileSync(join(root, "compat/extensions.json"), "utf8")));
  const missing = missingTools(list, JSON.parse(readFileSync(join(root, "compat/tools.json"), "utf8")));
  if (missing.length) throw new Error(`compat/extensions.json: wpmTools that compat/tools.json does not register: ${missing.join(", ")}`);
  const outputs = [];

  const productPath = join(root, "product/product.json");
  const product = existsSync(productPath) ? JSON.parse(readFileSync(productPath, "utf8")) : {};
  product.extensionKind = extensionKind(list);
  product.extensionEnabledApiProposals = apiProposals(list);
  // The proposals must exist in this VS Code (a proposal is finalized or dropped from one release to the next).
  const known = knownProposals(root);
  if (known) {
    const unknown = list.flatMap((e) => (e.apiProposals ?? []).filter((p) => !known.has(p)).map((p) => e.id + ": " + p));
    if (unknown.length) throw new Error("compat/extensions.json: proposals that this VS Code does not have:\n  " + unknown.join("\n  "));
  } else console.warn("compat: no lib/vscode, the proposals are not checked against VS Code's");
  outputs.push([productPath, JSON.stringify(product, null, "\t") + "\n"]);

  outputs.push([join(root, "compat/configuration-defaults.json"), JSON.stringify(configurationDefaults(list), null, 2) + "\n"]);

  const docPath = join(root, "docs/extensions.md");
  const doc = readFileSync(docPath, "utf8");
  const a = doc.indexOf(BEGIN), b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error(`docs/extensions.md: no ${BEGIN} ... ${END}`);
  outputs.push([docPath, doc.slice(0, a + BEGIN.length) + "\n" + markdown(list) + "\n" + doc.slice(b)]);

  let stale = 0;
  for (const [path, text] of outputs) {
    const now = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (now === text) continue;
    if (check) {
      console.error(`${path.slice(root.length + 1)} is not up to date: run node scripts/compat.mjs`);
      stale++;
    } else writeFileSync(path, text);
  }
  if (stale) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
