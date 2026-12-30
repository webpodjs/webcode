/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Where the pods run (execOrigin.ts), and what they keep there (WebPod's Pod.listStorage and Pod.deleteStorage): the
// workbench's Manage Pods and Delete This Pod's Local Data (contrib/webcode/browser/webcodePods.ts), and an embed's
// vm.destroy({ deleteStorage }) (embed.ts).
import { Pod } from "@webpodjs/sdk";
import { executionOrigin } from "virtual:webpod";
import { chooseExecutionOrigin } from "./execOrigin";

const params = new URL(location.href).searchParams;

// The build's execution origin, or the one on WebCode's own site where the build has one (in Safari and on iPhone and
// iPad by default, WEBCODE_EXEC_SAME_SITE): WebPod refuses that one unless told, as its code could then set cookies for
// WebCode's site; the start page says so (webcodeExecSameSite). ?execOrigin=same-site|cross-site: for tests only (with
// ?e2e).
export const execution = chooseExecutionOrigin(__WEBCODE_EXEC_SAME_SITE__, navigator, location.hostname, params.has("e2e") ? params.get("execOrigin") : null);
if (execution.sameSite) {
	Pod.allowSameSiteExecutionOrigin = true;
	(globalThis as { webcodeExecSameSite?: boolean }).webcodeExecSameSite = true;
}
if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodeExecution?: unknown }).webcodeExecution = execution;
/** The exec-frame.html of the execution origin the pods run in, where they keep their files; undefined: this page. */
export const executionFrame = execution.frame ?? executionOrigin ?? undefined;
/** Its host, which the page's notices about the pods' storage name. */
export const executionHost = executionFrame ? new URL(executionFrame).host : undefined;

const where = { executionOrigin: executionFrame ?? false } as const;

/** Deletes what pod `id` keeps where the pods run; EBUSY while a tab has it. */
export async function deletePodStorage(id: string): Promise<void> {
	await Pod.deleteStorage(id, where);
}

/** The ids of the pods that keep storage where the pods run. */
export async function listPodIds(): Promise<string[]> {
	return (await Pod.listStorage(where)).map((p) => p.id);
}

/** The page's URL for pod `id`: its default folder (?e2e kept, for tests). */
export function podUrl(id: string): string {
	const url = new URL(location.pathname, location.href);
	url.searchParams.set("pod", id);
	if (params.has("e2e")) url.searchParams.set("e2e", "");
	return url.href;
}

/** WebPod 0.6's shared storage (the tool packages its pods share), where the SDK has it. */
type SharedStorage = {
	listSharedStorage?(options: { executionOrigin: string | false }): Promise<{ tools: { name: string; version: string; integrity: string; bytes: number; lastUsed: number; inUse: boolean }[] }>;
	deleteSharedStorage?(options: { executionOrigin: string | false; tools: true | string[] }): Promise<{ removed: string[]; inUse: string[] }>;
};
const shared = Pod as unknown as SharedStorage;

/** The workbench's pods (IWebCodeOptions.pods): this tab's is `current`. */
export function podsOf(current: { readonly id: string; readonly pod: Promise<Pod> }) {
	return {
		...(shared.listSharedStorage && shared.deleteSharedStorage ? {
			// (an execution origin before WebPod 0.6 answers UNSUPPORTED: none to show)
			sharedTools: async () => (await shared.listSharedStorage!(where).catch((e) => { if (e?.code === "UNSUPPORTED") return { tools: [] }; throw e; })).tools,
			deleteSharedTools: (tools: readonly string[] | true) => shared.deleteSharedStorage!({ ...where, tools: tools === true ? true : [...tools] }),
		} : {}),
		list: async () => (await Pod.listStorage({ ...where, sizes: true })).map((p) => ({ id: p.id, inUse: p.inUse, ...(p.bytes !== undefined ? { bytes: p.bytes } : {}) })),
		delete: (id: string) => deletePodStorage(id),
		deleteThis: async () => {
			await (await current.pod).dispose({ deleteStorage: true });
			location.replace(podUrl(current.id));
		},
		urlOf: podUrl,
	};
}
