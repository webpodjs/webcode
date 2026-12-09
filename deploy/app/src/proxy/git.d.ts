/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { RequestKind } from "./cors-proxy.js";
export const DEFAULT_HOSTS: string[];
export function hostsOf(list: string | undefined): string[];
export function isGitRequest(method: string, url: URL): boolean;
export const GITHUB_RATE_LIMITED: string;
export function fetchGitHub(doFetch: typeof fetch, target: URL, init: RequestInit & { headers: Headers }): Promise<Response>;
export function gitRequests(hosts?: string[]): RequestKind;
