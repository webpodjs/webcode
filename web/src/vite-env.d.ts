/// <reference types="vite/client" />

interface ImportMetaEnv {
	/** The webview and extension host frames' base URL (src/extensions.ts). */
	readonly VITE_WEBCODE_FRAMES?: string;
}

declare module "virtual:webpod" {
	import type { Pod } from "@webpodjs/sdk";
	export function bootPod(options?: Record<string, unknown>): Promise<Pod>;
	export const preview: Record<string, unknown>;
}
