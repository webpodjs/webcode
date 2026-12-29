/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The origins that may open WebCode's attach page on their pod (attach.ts): the app's own, and those of
// VITE_WEBCODE_ATTACH_ORIGINS (comma-separated; the deployment's), by default WebDSH's.

/** The deployment's list, besides the app's own origin. */
export const ATTACH_ORIGINS: readonly string[] = listOf(import.meta.env?.VITE_WEBCODE_ATTACH_ORIGINS ?? "https://dsh.webpod.top");

/** The origins of a comma-separated list (each normalized; what is not an origin left out). */
export function listOf(text: string): string[] {
	const out: string[] = [];
	for (const item of text.split(",").map((s) => s.trim()).filter(Boolean)) {
		try {
			const origin = new URL(item).origin;
			if (origin !== "null") out.push(origin);
		} catch {
			// not an origin
		}
	}
	return out;
}

/** Whether a page of `origin` may give the attach page (on `own`, the app's origin) its pod. */
export function acceptsOpener(origin: string, own: string, allowed: readonly string[]): boolean {
	return origin === own || allowed.includes(origin);
}
