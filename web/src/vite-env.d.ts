/// <reference types="vite/client" />

interface ImportMetaEnv {
	/** The webview and extension host frames' base URL (src/extensions.ts). */
	readonly VITE_WEBCODE_FRAMES?: string;
	/** git's CORS proxy for the pod (src/network.ts): its base URL, or "off". */
	readonly VITE_WEBCODE_GIT_PROXY?: string;
	/** The git hosts routed through it, comma-separated. */
	readonly VITE_WEBCODE_GIT_HOSTS?: string;
}

declare module "virtual:webpod" {
	import type { Pod } from "@webpodjs/sdk";
	export function bootPod(options?: Record<string, unknown>): Promise<Pod>;
	export const preview: Record<string, unknown>;
}
