/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
export interface RequestKind {
  name: string;
  host(host: string): boolean;
  allows(method: string, url: URL): boolean;
  credentials?: boolean;
  cacheTtl?(url: URL): number;
}
export function listOf(list: string | undefined): string[];
export function hostAllowed(hosts: string[], host: string): boolean;
export function handleCorsProxy(req: Request, options?: { mount?: string; kinds?: RequestKind[]; origins?: string[]; fetch?: typeof fetch }): Promise<Response | null>;
