/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Attach mode (docs/embedding.md, "A pod of the page's"): the pod is another page's, which shares it (WebPod's
// pod.share()): the embed page's parent (/embed/?attach=1, embed.ts) or the window that opened the attach page
// (/embed/attach.html, attach.ts). That page booted it; WebCode attaches to it (Pod.attach), boots none and holds none of its
// storage, and its own processes (the server, terminals) end when WebCode goes. The entry page sets it before it
// loads main.ts.
import { Pod } from "@webpodjs/sdk";
import type { GitHubSession } from "./attachedGitHub";
import type { Provision } from "./provision";

/** WebPod's Pod.attach (0.8.0 and later). */
type Attach = (port: MessagePort, options?: { timeoutMs?: number }) => Promise<Pod>;

/** What the page that shares its pod gave with it, besides the pod. */
export interface AttachGiven {
	/** Its GitHub sign-in (attachedGitHub.ts). */
	readonly github?: GitHubSession;
	/** Its settings, profile and extensions (provision.ts). */
	readonly provision?: Provision;
	/** The attach page is that site's partition (the deployment's partition origin for its key: partition.ts), not WebCode's own origin. */
	readonly partition?: boolean;
}

let attached: ({ pod: Pod; from: string } & AttachGiven) | undefined;

/**
 * Attaches to the pod shared on `port` by `from` (an origin, for the page to say whose pod it is), with what that
 * page gave with it.
 */
export async function attachPod(port: MessagePort, from: string, given: AttachGiven = {}): Promise<Pod> {
	const attach = (Pod as unknown as { attach?: Attach }).attach;
	if (typeof attach !== "function") throw new Error("attaching to another page's pod needs WebPod 0.8.0 or later");
	const pod = await attach.call(Pod, port);
	attached = { pod, from, ...given };
	return pod;
}

/** The pod this page attached to (attach mode), else undefined. */
export function attachedPod(): ({ readonly pod: Pod; readonly from: string } & AttachGiven) | undefined {
	return attached;
}

/** Whether the pod has Linux (a guest): the page's ?linux=, as for a pod it boots (podMode.ts). */
export function attachedLinux(pod: Pod): boolean {
	return pod.guestState !== "none";
}
