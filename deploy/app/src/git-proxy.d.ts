/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
export const DEFAULT_HOSTS: string[];
export function hostsOf(list: string | undefined): string[];
export function listOf(list: string | undefined): string[];
export function isGitRequest(method: string, url: URL): boolean;
export function handleGitProxy(req: Request, options?: { mount?: string; hosts?: string[]; origins?: string[]; fetch?: typeof fetch }): Promise<Response | null>;
