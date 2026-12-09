# Display languages

The web workbench shows English, Simplified and Traditional Chinese, Japanese or Korean: the language picked with **Configure Display Language**, else the browser's, as vscode.dev does, when the build has it; English otherwise. Picking English keeps it, also when the browser's language is another; **Clear Display Language Preference** goes back to following the browser.

## Where the translations come from

Microsoft's language packs (`MS-CEINTL.vscode-language-pack-*`, on Open VSX), listed in `compat/languages.json` with their version and SHA-256. They are data for the build, not extensions the workbench loads:

- `web/scripts/fetch-languages.mjs` (run by `npm run dev` and `npm run build` in `web/`) downloads them into `web/.languages/`, once per version, checked.
- `web/languages.ts` (a Vite plugin) makes, under the workbench's path, `nls/<locale>/nls.messages.js`: the workbench's messages in the order of the build's `out/nls.keys.json`, from the pack's `translations/main.i18n.json`, English where the pack has none, as VS Code's own start does with a language pack (`src/vs/base/node/nls.ts`). And for each built-in extension the pack translates, `nls/<commit>/<version>/<locale>/<id>/package` (its manifest) and `.../<id>/i18n.json` (its code's strings): where the workbench looks for them with product.json's `extensionsGallery.nlsBaseUrl`, which the page sets to `nls/`.

VS Code web asks Microsoft's service for these (vscode-unpkg, by VS Code's own commit): the messages are an array by position in one build, so only messages made from WebCode's build fit it.

A pack of 1.148 on VS Code 1.149 translates 97 % of the workbench's messages (Simplified Chinese: 29,720 of 30,620); the rest show in English. The Chinese messages are 465 KB gzipped, the English 428 KB: the page loads one of the two, before the workbench (`web/src/languages.ts`), so the first load of English is as before.

## What else is translated

- The workbench's own services (`src/vs/workbench/services/webcode/browser/webcodeLanguages.ts`): the list of Configure Display Language is the build's languages (not the gallery's), and the built-in extensions' code translations come from `nls/`, not from a gallery query per extension.
- Installed extensions: their `package.nls.<language>.json` (then `package.nls.<language without its last part>.json`), as upstream's scanner, for the pod's extensions too (`podExtensions.ts`); their `vscode.l10n` bundles (`l10n/bundle.l10n.<language>.json`) as upstream.
- The server and the Node extension host (git's messages, the server's built-in extensions...) translate with the language's pack installed in the pod: picking a language installs its pack there (as the desktop does), then the page reloads. The server finds packs in its `languagepacks.json` (`<server data folder>/data/`), which its own extension management writes when it installs one; the page installs the pod's extensions, so it writes that file itself (`podExtensions.ts`), and the server makes its translated messages (`data/clp/`) when its Node extension host starts. Without a pick (the browser's language) the pack is not installed and those stay in English.

## WebCode's own messages

The messages of WebCode's own code (`localize()` in the overlay, `src/`) are in no language pack. Their translations are in `i18n/<locale>.json`, by module and key as a pack's (`{ "vs/workbench/contrib/webcode/browser/webcodeWelcome": { "webcode.welcome.open": "打开" } }`); `web/languages.ts` takes them first, then the pack's, then English. Simplified and Traditional Chinese have the start page's (`webcodeWelcome.ts`); a message without a translation shows in English. A new message: add its key to each `i18n/<locale>.json` that WebCode translates.

## Adding a language

Add the pack to `compat/languages.json` (`locale` as the pack's `localizations[].languageId`, its native `label`, its Open VSX version and the VSIX's SHA-256), and an alias to `web/src/languages.ts` if browsers name it otherwise. Each language adds about 190 files and 2 to 3 MB to the build (the workbench's messages and the built-in extensions' translations).
