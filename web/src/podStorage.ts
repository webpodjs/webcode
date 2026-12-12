/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The pod's storage as WebPod reports it (pod.backend.storage): what of the pod this tab keeps only in memory, which
// the workbench tells the user (contrib/webcode/browser/webcodePodStorage.ts); and whether a pod did not boot because
// WebPod could not confirm its storage (Pod.boot rejects with EIO, WebPod 0.4.3; EUCLEAN: its metadata log cannot be
// read), which storageError.ts says.

/** WebPod's FsEphemeral: why /workspace (`workspace`) and the rest of the pod (`data`) are not kept; "" when they are. */
export interface PodStorage {
	readonly workspace: string;
	readonly data: string;
	/**
	 * The pod had storage in the execution origin and this boot found none (WebPod 0.4.4): the browser deleted it, and
	 * the pod starts empty. When the page first saw that storage and when a boot last found it (ms since the epoch).
	 */
	readonly lost?: { readonly since: number; readonly seen: number; readonly executionHost?: string };
	/** An ephemeral pod (WebPod 0.5's `pod`): it keeps nothing, as asked; `workspace` and `data` say `memory` then. */
	readonly ephemeral?: true;
}

/** The pod's `backend.storage`, or null when WebPod does not say; executionHost: where the pod runs (its storage's site). */
export function podStorage(pod: { readonly backend?: unknown }, executionHost?: string): PodStorage | null {
	const storage = (pod.backend as { storage?: Partial<PodStorage> & { pod?: unknown } | null } | undefined)?.storage;
	if (!storage || typeof storage.workspace !== "string" || typeof storage.data !== "string") return null;
	const lost = typeof storage.lost?.since === "number" && typeof storage.lost.seen === "number" ? { since: storage.lost.since, seen: storage.lost.seen, ...(executionHost ? { executionHost } : {}) } : undefined;
	return { workspace: storage.workspace, data: storage.data, ...(lost ? { lost } : {}), ...(storage.pod === true ? { ephemeral: true as const } : {}) };
}

/** Whether the pod did not boot because WebPod could not confirm its storage. */
export function isStorageError(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === "EIO";
}

/**
 * Whether it is the pod's metadata log that cannot be read, with files in it (WebPod 0.4.3's EUCLEAN): the pod is
 * kept as it is, and opens in no later try; going on takes another pod.
 */
export function isUnreadablePod(error: unknown): boolean {
	const e = error as { code?: unknown; message?: unknown } | null;
	return e?.code === "EIO" && typeof e.message === "string" && e.message.includes("EUCLEAN: ");
}

