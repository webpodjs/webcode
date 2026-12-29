/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The wpm tools of the pod (compat/tools.json): registered once the pod is up, before the page hands it to the
// workbench, so that their commands are on PATH for the extension host and the terminals; each package is downloaded
// the first time one of its commands runs.
import type { Pod } from "@webpodjs/sdk";
import table from "../../compat/tools.json";

/** A wpm tool lock (the SDK's ToolLock). */
export interface ToolLock {
	name: string;
	version: string;
	integrity: string;
	commands: string[];
}

export const TOOLS: ToolLock[] = table.tools.map(({ name, version, integrity, commands }) => ({ name, version, integrity, commands }));

/**
 * How long a failed registration waits before it is tried again: past the two minutes after which wpm takes a lock
 * left by another wpm for abandoned.
 */
const RETRY_MS = 70_000;

/**
 * Registers the tools in a pod that is up (not with the boot's `tools`, whose failure fails the boot). A failure leaves
 * the pod up without them, and is tried again once, a little later. Such as another wpm's lock in /root/.webpod, left
 * by a tab that closed the pod while it was installing: wpm waits a minute for it, then fails. Resolves with the
 * failure's message, or undefined.
 */
export async function registerTools(pod: Pod, tools: ToolLock[]): Promise<string | undefined> {
	if (!tools.length) return undefined;
	try {
		await pod.tools.register(tools);
		return undefined;
	} catch (e) {
		console.warn("[webcode] the pod's tools:", e);
		setTimeout(() => void pod.tools.register(tools).then(
			() => console.info("[webcode] the pod's tools: registered"),
			(again) => console.warn("[webcode] the pod's tools, again:", again),
		), RETRY_MS);
		return (e as Error).message;
	}
}

/** Adds the tools to the pod's boot options (after the ones they already have). */
export function contributeToolsBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	const own = Array.isArray(options.tools) ? (options.tools as ToolLock[]) : [];
	return { ...options, tools: [...own, ...TOOLS.filter((t) => !own.some((o) => o.name === t.name))] };
}
