/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The workbench's display language (docs/languages.md): the one picked with Configure Display Language (the
// workbench keeps it in localStorage), else the browser's, as vscode.dev does, when this build has it
// (compat/languages.json, made into the workbench's nls/ by languages.ts); English otherwise.

export interface DisplayLanguage {
	readonly locale: string;
	readonly label: string;
	readonly extensionId: string;
}

/** The display languages of this build. */
export const LANGUAGES: readonly DisplayLanguage[] = __WEBCODE_LANGUAGES__;

/** Where the workbench keeps the picked language (upstream's WebLocaleService, WebCode's WebCodeLocaleService). */
const LOCALE_KEY = "vscode.nls.locale";

/** Browser languages that name one of the packs' differently. */
const ALIASES: Record<string, string> = { "zh": "zh-cn", "zh-hans": "zh-cn", "zh-sg": "zh-cn", "zh-hant": "zh-tw", "zh-hk": "zh-tw", "zh-mo": "zh-tw" };

/** The language to show, one of LANGUAGES; undefined: English. */
export function displayLocale(picked = localStorage.getItem(LOCALE_KEY), browser = navigator.language): string | undefined {
	const wanted = (picked || browser || "en").toLowerCase();
	const has = (locale: string | undefined) => (locale && LANGUAGES.some((l) => l.locale === locale) ? locale : undefined);
	return has(wanted) ?? has(ALIASES[wanted]) ?? has(wanted.split("-")[0]);
}

/**
 * Loads the workbench's messages before the workbench: the display language's, else (English, or they fail to load)
 * the build's own. Resolves to the language.
 */
export async function loadMessages(vscode: string): Promise<string | undefined> {
	const locale = displayLocale();
	if (locale) {
		try {
			await import(/* @vite-ignore */ vscode + "nls/" + locale + "/nls.messages.js");
			return locale;
		} catch (e) {
			console.warn("[webcode] the messages of " + locale + " failed to load: English", e);
		}
	}
	await import(/* @vite-ignore */ vscode + "out/nls.messages.js");
	return undefined;
}

/** product.json's extensionsGallery.nlsBaseUrl: the built-in extensions' translations (languages.ts), or none. */
export function nlsBaseUrl(vscode: string): string {
	return LANGUAGES.length ? vscode + "nls/" : "";
}
