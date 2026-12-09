/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { RequestKind } from "./cors-proxy.js";
export const RELEASE_HOSTS: string[];
export function isReleaseDownload(method: string, url: URL): boolean;
export const releaseDownloads: RequestKind;
