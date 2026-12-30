/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// What the embed page (embed.ts) and the app's page module (main.ts) share in an embed: embed.ts sets them before it
// loads main.ts.
import type { Pod } from "@webpodjs/sdk";
import type { ProjectFiles } from "./projectFiles";
import type { GitHubSession } from "./attachedGitHub";
import type { Provision } from "./provision";

/** The pod and the workbench, once main.ts made the workbench. */
export interface EmbedHost {
	readonly pod: Promise<Pod>;
	/** The project's folder in the pod. */
	readonly folder: string;
	executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
}

export const embedSession: {
	/** A project of files from the SDK (?files): main.ts writes them into the pod before the workbench reads its folder. */
	files?: { readonly name: string; readonly files: ProjectFiles };
	/** The site's settings, profile and extensions (`config.apply`, ?provision=1), before the embed starts. */
	provision?: Provision;
	/** The site's GitHub sign-in (`github.set`), in memory: the workbench's at its next load once it has started. */
	github?: GitHubSession;
	/** The pod's id, where the page goes on with the one an earlier WebCode named (embed.ts). */
	podId?: string;
	/** Called by the workbench with each port it forwards as a preview. */
	onPreview(preview: { port: number; url: string }): void;
	/** Called by main.ts once the workbench is made. */
	attach(host: EmbedHost): void;
} = { onPreview() { }, attach() { } };
