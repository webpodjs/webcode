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
}

/** The pod's `backend.storage`, or null when WebPod does not say. */
export function podStorage(pod: { readonly backend?: unknown }): PodStorage | null {
	const storage = (pod.backend as { storage?: Partial<PodStorage> | null } | undefined)?.storage;
	return storage && typeof storage.workspace === "string" && typeof storage.data === "string" ? { workspace: storage.workspace, data: storage.data } : null;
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

