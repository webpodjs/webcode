/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The origins that may open WebCode's attach page on their pod (attach.ts). On WebCode's own origin, where the user's
// settings are: the app's own, and those of VITE_WEBCODE_ATTACH_ORIGINS (comma-separated; the deployment's), by default
// WebDSH's. On a site's partition (the origin VITE_WEBCODE_PARTITIONS gives for its key, partition.ts): that site,
// whichever it is.
import { partitionKey, partitionOfOrigin, partitionTemplate } from "./partition.ts";

/** The deployment's list, besides the app's own origin. */
export const ATTACH_ORIGINS: readonly string[] = listOf(import.meta.env?.VITE_WEBCODE_ATTACH_ORIGINS ?? "https://dsh.webpod.top");

/** The deployment's partition origins, with `{key}` (partition.ts), if it has them. */
export const PARTITIONS: string | undefined = typeof location === "undefined" ? undefined : partitionTemplate(import.meta.env?.VITE_WEBCODE_PARTITIONS, location);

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

/**
 * Whether a page of `origin` may give the attach page (on `own`, its origin) its pod: on a site's partition (`partitions`'
 * origin for a key), that site's page only; on the app's origin, its own pages and the listed origins'.
 */
export function acceptsOpener(origin: string, own: string, allowed: readonly string[], partitions?: string): boolean {
	const key = partitionOfOrigin(partitions, own);
	if (key) return origin !== "null" && origin !== own && partitionKey(origin) === key;
	return origin === own || allowed.includes(origin);
}
