export declare function isPartition(partitions: string | undefined, origin: string): boolean;
export declare function partitionLike(partitions: string | undefined, hostname: string): boolean;
export declare function fileHeaders(pathname: string): Record<string, string>;
export declare function siteCsp(frames: string | undefined, page: boolean): string;
declare const worker: { fetch(req: Request, env?: Record<string, unknown>, ctx?: unknown): Promise<Response> };
export default worker;
