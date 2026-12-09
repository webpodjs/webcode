export declare const DEFAULT_UPSTREAM: string;
export interface GalleryCache {
  match(req: Request): Promise<Response | undefined>;
  put(req: Request, res: Response): Promise<void>;
}
export declare function handleGallery(
  req: Request,
  options?: { mount?: string; upstream?: string; fetch?: typeof fetch; cache?: GalleryCache; waitUntil?: (p: Promise<unknown>) => void },
): Promise<Response | null>;
export declare function cacheTtl(method: string, path: string): number;
export declare function memoryCache(maxBytes?: number): GalleryCache;
export declare function fillDisplayNames(json: string): string;
export declare function rewriteUrls(json: string, upstream: string, base: string): string;
