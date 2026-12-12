/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Whether the pod boots Linux, or is a host-only pod (WebPod's `guest: false`: node, npm and the tools as host
// processes, no engine or image): docs/design/host-only.md, "The switch".

/** The page's copy of the setting `webcode.pod.linux` ("0": off), which the workbench writes (webcodePodSettings.ts). */
export const LINUX_STORAGE_KEY = "webcode.pod.linux";

/**
 * Whether the pod boots Linux: `?linux=0` or `?linux=1` for this load (an embed's `linux` parameter, the SDK's
 * `linux: false`); else an embed does, and the app as its setting says (`stored`: the page's copy of it).
 */
export function bootsLinux(params: URLSearchParams, embed: boolean, stored: string | null): boolean {
	const linux = params.get("linux");
	if (linux === "0") return false;
	if (linux === "1") return true;
	return embed || stored !== "0";
}
