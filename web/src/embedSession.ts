/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// What the embed page (embed.ts) and the app's page module (main.ts) share in an embed: embed.ts sets them before it
// loads main.ts.
import type { Pod } from "@webpodjs/sdk";
import type { ProjectFiles } from "./projectFiles";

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
	/** Called by the workbench with each port it forwards as a preview. */
	onPreview(preview: { port: number; url: string }): void;
	/** Called by main.ts once the workbench is made. */
	attach(host: EmbedHost): void;
} = { onPreview() { }, attach() { } };
