/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The wpm tools of the pod (compat/tools.json): registered at boot, so that their commands are on PATH for the
// extension host and the terminals; each package is downloaded the first time one of its commands runs.
import table from "../../compat/tools.json";

/** A wpm tool lock (the SDK's ToolLock). */
export interface ToolLock {
	name: string;
	version: string;
	integrity: string;
	commands: string[];
}

export const TOOLS: ToolLock[] = table.tools.map(({ name, version, integrity, commands }) => ({ name, version, integrity, commands }));

/** Adds the tools to the pod's boot options (after the ones they already have). */
export function contributeToolsBootOptions(options: Record<string, unknown>): Record<string, unknown> {
	const own = Array.isArray(options.tools) ? (options.tools as ToolLock[]) : [];
	return { ...options, tools: [...own, ...TOOLS.filter((t) => !own.some((o) => o.name === t.name))] };
}
