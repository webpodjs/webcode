export declare function parentOriginHash(parentOrigin: string, salt: string): Promise<string>;
export declare function isParent(parents: string | undefined, origin: string): boolean;
export declare function siteDocument(url: string, parents: string | undefined): Promise<string | null>;
export declare function frameParent(url: string, parents: string | undefined): Promise<string | null | undefined>;
export declare function siteFrameSrc(): string;
declare const worker: { fetch(req: Request, env?: { SITE_PARENTS?: string; ASSETS?: { fetch(req: Request): Promise<Response> } }): Promise<Response> };
export default worker;
