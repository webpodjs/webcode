/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The workbench's display languages (docs/languages.md), made from the language packs of compat/languages.json
// (scripts/fetch-languages.mjs: web/.languages) for the web workbench of lib/vscode-web, under the workbench's
// path, nls/:
//   nls/<locale>/nls.messages.js        the workbench's messages, in its build's order (nls.keys.json): WebCode's own
//                                       (i18n/<locale>.json), else the pack's, else English; the page loads it in
//                                       place of out/nls.messages.js
//   nls/<commit>/<version>/<locale>/<extension id>/package     a built-in extension's manifest translations, and
//   nls/<commit>/<version>/<locale>/<extension id>/i18n.json   all of its translations: where the workbench looks
//                                       for them with product.json's extensionsGallery.nlsBaseUrl (nls/)
// Served by vite dev, written into a build.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Connect, Plugin } from "vite";

export interface DisplayLanguage {
  readonly locale: string;
  readonly label: string;
  /** The language pack's gallery id: the page installs it in the pod when the user picks the language. */
  readonly extensionId: string;
}

interface LanguagePack extends DisplayLanguage {
  readonly extension: string;
}

/** The languages a build of this workbench has: those of compat/languages.json whose pack was fetched. */
export function displayLanguages(root: string, web: string): DisplayLanguage[] {
  const { languagePacks } = JSON.parse(readFileSync(join(root, "compat", "languages.json"), "utf8")) as { languagePacks: LanguagePack[] };
  if (!existsSync(join(web, "out", "nls.keys.json"))) return [];
  return languagePacks
    .filter((lp) => existsSync(join(root, "web", ".languages", lp.locale, "package.json")))
    .map((lp) => ({ locale: lp.locale, label: lp.label, extensionId: lp.extension }));
}

/** The files of nls/, by their path below it. */
export function languageFiles(root: string, web: string, languages: DisplayLanguage[], build: { commit?: string; version?: string }): Map<string, string> {
  const files = new Map<string, string>();
  if (!languages.length) return files;
  const keys = JSON.parse(readFileSync(join(web, "out", "nls.keys.json"), "utf8")) as [string, string[]][];
  const english = JSON.parse(readFileSync(join(web, "out", "nls.messages.json"), "utf8")) as string[];
  for (const { locale } of languages) {
    const dir = join(root, "web", ".languages", locale);
    const pack = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const translations: { id: string; path: string }[] = pack.contributes.localizations.find((l: { languageId: string }) => l.languageId === locale)?.translations ?? [];
    const read = (path: string) => readFileSync(join(dir, path), "utf8");
    // As VS Code's own when it starts with a language pack (src/vs/base/node/nls.ts): each key of the build, in order.
    const main = translations.find((t) => t.id === "vscode");
    const contents: Record<string, Record<string, string>> = main ? JSON.parse(read(main.path)).contents : {};
    // The translations of WebCode's own messages (its overlay's localize() calls, which no pack has), by module and key.
    const ownFile = join(root, "i18n", locale + ".json");
    const own: Record<string, Record<string, string>> = existsSync(ownFile) ? JSON.parse(readFileSync(ownFile, "utf8")) : {};
    const messages: string[] = [];
    let i = 0;
    for (const [module, moduleKeys] of keys) {
      for (const key of moduleKeys) {
        messages.push(own[module]?.[key] ?? contents[module]?.[key] ?? english[i]);
        i++;
      }
    }
    files.set(locale + "/nls.messages.js", "globalThis._VSCODE_NLS_MESSAGES=" + JSON.stringify(messages) + ";globalThis._VSCODE_NLS_LANGUAGE=" + JSON.stringify(locale) + ";\n");
    if (!build.commit || !build.version) continue;
    const base = (id: string) => build.commit + "/" + build.version + "/" + locale + "/" + id + "/";
    for (const t of translations) {
      if (t.id === "vscode") continue;
      const text = read(t.path);
      files.set(base(t.id) + "i18n.json", text);
      files.set(base(t.id) + "package", JSON.stringify(JSON.parse(text).contents?.package ?? {}));
    }
    // The web build's built-in extensions the pack does not translate (WebCode's own, newer ones): empty
    // translations, so that the workbench, which asks for each, finds them (English) and logs no error.
    for (const id of builtinIds(web)) {
      if (files.has(base(id) + "package")) continue;
      files.set(base(id) + "i18n.json", JSON.stringify({ contents: { package: {}, bundle: {} } }));
      files.set(base(id) + "package", "{}");
    }
  }
  return files;
}

/** The ids of the web build's built-in extensions (extensions/<name>/package.json). */
function builtinIds(web: string): string[] {
  const dir = join(web, "extensions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const file = join(dir, name, "package.json");
    if (!existsSync(file)) return [];
    const { publisher, name: extension } = JSON.parse(readFileSync(file, "utf8"));
    return [(publisher + "." + extension).toLowerCase()];
  });
}

const TYPES: [RegExp, string][] = [[/\.js$/, "text/javascript; charset=utf-8"], [/./, "application/json; charset=utf-8"]];

/** nls/ under the workbench's path: /vscode/nls/ under the dev server, <path>nls/ in a build. */
export function languages(options: { root: string; web: string; path: string; build: () => { commit?: string; version?: string } }): Plugin {
  const prefix = "/vscode/nls/";
  let outDir = "dist";
  let files: Map<string, string> | undefined;
  const all = () => (files ??= languageFiles(options.root, options.web, displayLanguages(options.root, options.web), options.build()));
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = (req.url ?? "").split("?")[0];
    if (!url.startsWith(prefix)) return next();
    const text = all().get(decodeURIComponent(url.slice(prefix.length)));
    if (text === undefined) return next();
    res.setHeader("Content-Type", TYPES.find(([re]) => re.test(url))![1]);
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(text);
  };
  return {
    name: "webcode:languages",
    configResolved(config) {
      outDir = join(resolve(config.root, config.build.outDir), options.path, "nls");
    },
    configureServer: (server) => void server.middlewares.use(middleware),
    closeBundle() {
      for (const [path, text] of all()) {
        const file = join(outDir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    },
  };
}
