export declare const DEFAULT_UPSTREAM: string;
export declare function handleGallery(
  req: Request,
  options?: { mount?: string; upstream?: string; fetch?: typeof fetch },
): Promise<Response | null>;
export declare function fillDisplayNames(json: string): string;
export declare function rewriteUrls(json: string, upstream: string, base: string): string;
