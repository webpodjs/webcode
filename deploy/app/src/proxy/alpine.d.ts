/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { RequestKind } from "./cors-proxy.js";
export const ALPINE_HOST: string;
export function isAlpineDownload(method: string, url: URL): boolean;
export function alpineCacheTtl(url: URL): number;
export const alpinePackages: RequestKind;
