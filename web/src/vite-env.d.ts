/// <reference types="vite/client" />

/** Where the workbench is, relative to the page: vscode/<commit>/ in a build (vite.config.ts), else vscode/. */
declare const __WEBCODE_VSCODE_PATH__: string;

/** The build's execution origin on WebCode's own site, and where it is used (vite.config.ts, execOrigin.ts). */
declare const __WEBCODE_EXEC_SAME_SITE__: { url: string; where: string };

/** The display languages of the build (vite.config.ts, languages.ts). */
declare const __WEBCODE_LANGUAGES__: { locale: string; label: string; extensionId: string }[];

interface ImportMetaEnv {
	/** The webview and extension host frames' base URL (src/extensions.ts). */
	readonly VITE_WEBCODE_FRAMES?: string;
	/** Those of WebCode's tab on a site's partition: the frames' site/ copies (src/extensions.ts). */
	readonly VITE_WEBCODE_SITE_FRAMES?: string;
	/** The pod's CORS proxy (src/network.ts): its base URL, or "off". */
	readonly VITE_WEBCODE_PROXY?: string;
	/** The git hosts routed through it, comma-separated. */
	readonly VITE_WEBCODE_PROXY_GIT_HOSTS?: string;
	/** WebCode's former origin, whose data the first visit takes over (src/appDataMigration.ts). */
	readonly VITE_WEBCODE_MIGRATE_FROM?: string;
	/** The origins that may open the attach page on WebCode's own origin, comma-separated (src/attachOrigins.ts). */
	readonly VITE_WEBCODE_ATTACH_ORIGINS?: string;
	/** The sites' partition origins, with {key} in the host (src/partition.ts): https://{key}-code.webpodapps.top. */
	readonly VITE_WEBCODE_PARTITIONS?: string;
}

declare module "virtual:webpod" {
	import type { Pod } from "@webpodjs/sdk";
	export function bootPod(options?: Record<string, unknown>): Promise<Pod>;
	export const preview: Record<string, unknown>;
	/** The execution origin's exec-frame.html, where the pods run and keep their files; null: in this page. */
	export const executionOrigin: string | null;
}
