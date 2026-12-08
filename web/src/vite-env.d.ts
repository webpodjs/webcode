/// <reference types="vite/client" />

declare module "virtual:webpod" {
	import type { Pod } from "@webpodjs/sdk";
	export function bootPod(options?: Record<string, unknown>): Promise<Pod>;
	export const preview: Record<string, unknown>;
}
