/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { displayLanguages, languageFiles } from "./languages.ts";

/** A repository with compat/languages.json, a fetched pack for zh-cn (not for ja) and a web workbench's messages. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "webcode-languages-"));
  const write = (path: string, value: unknown) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  write("compat/languages.json", { languagePacks: [
    { locale: "zh-cn", label: "中文(简体)", extension: "MS-CEINTL.vscode-language-pack-zh-hans" },
    { locale: "ja", label: "日本語", extension: "MS-CEINTL.vscode-language-pack-ja" },
  ] });
  write("web/.languages/zh-cn/package.json", { contributes: { localizations: [{ languageId: "zh-cn", translations: [
    { id: "vscode", path: "./translations/main.i18n.json" },
    { id: "vscode.git", path: "./translations/extensions/vscode.git.i18n.json" },
  ] }] } });
  write("web/.languages/zh-cn/translations/main.i18n.json", { contents: { "vs/a": { hello: "你好" }, "vs/b": { yes: "是" } } });
  write("web/.languages/zh-cn/translations/extensions/vscode.git.i18n.json", { contents: { package: { displayName: "Git" }, bundle: { "Commit": "提交" } } });
  write("vscode-web/out/nls.keys.json", [["vs/a", ["hello", "bye"]], ["vs/b", ["yes"]], ["vs/webcode", ["start", "end"]]]);
  write("vscode-web/out/nls.messages.json", ["Hello", "Bye", "Yes", "Start", "End"]);
  // WebCode's own translations: of its messages, and one over the pack's.
  write("i18n/zh-cn.json", { "vs/webcode": { start: "开始" }, "vs/b": { yes: "好" } });
  write("vscode-web/extensions/git-base/package.json", { publisher: "vscode", name: "git-base" });
  write("vscode-web/extensions/git/package.json", { publisher: "vscode", name: "git" });
  return { root, web: join(root, "vscode-web") };
}

test("the languages whose pack was fetched; none without the workbench's keys", () => {
  const { root, web } = fixture();
  assert.deepEqual(displayLanguages(root, web), [{ locale: "zh-cn", label: "中文(简体)", extensionId: "MS-CEINTL.vscode-language-pack-zh-hans" }]);
  assert.deepEqual(displayLanguages(root, join(root, "nowhere")), []);
});

test("the messages in the build's order: WebCode's own translation, else the pack's, else English; the built-in extensions' translations", () => {
  const { root, web } = fixture();
  const files = languageFiles(root, web, displayLanguages(root, web), { commit: "c1", version: "1.149.0" });
  const globals: { _VSCODE_NLS_MESSAGES?: string[]; _VSCODE_NLS_LANGUAGE?: string } = {};
  new Function("globalThis", files.get("zh-cn/nls.messages.js")!)(globals);
  assert.deepEqual(globals._VSCODE_NLS_MESSAGES, ["你好", "Bye", "好", "开始", "End"]);
  assert.equal(globals._VSCODE_NLS_LANGUAGE, "zh-cn");
  assert.deepEqual(JSON.parse(files.get("c1/1.149.0/zh-cn/vscode.git/package")!), { displayName: "Git" });
  assert.deepEqual(JSON.parse(files.get("c1/1.149.0/zh-cn/vscode.git/i18n.json")!).contents.bundle, { Commit: "提交" });
  // A built-in extension of the web build that the pack does not translate: empty translations.
  assert.equal(files.get("c1/1.149.0/zh-cn/vscode.git-base/package"), "{}");
  assert.deepEqual(JSON.parse(files.get("c1/1.149.0/zh-cn/vscode.git/package")!), { displayName: "Git" });
  // Without the build's commit: only the messages.
  assert.deepEqual([...languageFiles(root, web, displayLanguages(root, web), {}).keys()], ["zh-cn/nls.messages.js"]);
});
