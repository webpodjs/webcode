// Extensions: the gallery (Open VSX through the app's own /_gallery proxy), the origin of the webview and web
// worker extension host frames, and the default settings of the compatibility table (docs/extensions.md).
import compatDefaults from "../../compat/configuration-defaults.json";
import { nlsBaseUrl } from "./languages";

/**
 * The frames' base URL, with {{uuid}} for the name of each frame and {{quality}}/{{commit}} for the workbench's:
 * a site other than the app's (deploy/README.md). Else a name under localhost on the page's port, with the workbench's
 * path (vscode/<commit> in a build, served so by vite preview).
 */
const FRAMES: string = import.meta.env.VITE_WEBCODE_FRAMES ?? location.protocol + "//{{uuid}}.localhost:" + location.port + "/" + __WEBCODE_VSCODE_PATH__.replace(/\/$/, "");
/**
 * The frames of WebCode's tab on a site's partition (VITE_WEBCODE_SITE_FRAMES: the frames' site/ copies, which frame
 * nothing but themselves: deploy/cdn/_headers), else FRAMES.
 */
const SITE_FRAMES: string = import.meta.env.VITE_WEBCODE_SITE_FRAMES ?? FRAMES;

export interface ExtensionOptions {
	productConfiguration: Record<string, unknown>;
	webviewEndpoint: string;
	configurationDefaults: Record<string, unknown>;
	/** Read by the workbench's remote extensions scanner (src/vs/workbench/services/webcode/browser). */
	webcodeExtensions: { builtinExtensionsUrl: string };
}

/**
 * `gallery: false`: none (the workbench merges these over product.json's: its URLs are emptied, not left out). `site`:
 * WebCode's tab on a site's partition, with the sites' frames.
 */
export function extensionOptions({ gallery = true, site = false }: { gallery?: boolean; site?: boolean } = {}): ExtensionOptions {
	const frames = site ? SITE_FRAMES : FRAMES;
	const proxy = location.origin + "/_gallery";
	const url = (path: string) => (gallery ? proxy + path : "");
	return {
		productConfiguration: {
			extensionsGallery: {
				serviceUrl: url("/vscode/gallery"),
				itemUrl: url("/vscode/item"),
				resourceUrlTemplate: url("/vscode/unpkg/{publisher}/{name}/{version}/{path}"),
				extensionUrlTemplate: url("/vscode/gallery/{publisher}/{name}/latest"),
				controlUrl: "",
				nlsBaseUrl: nlsBaseUrl(new URL(__WEBCODE_VSCODE_PATH__, document.baseURI).href),
			},
			webEndpointUrlTemplate: frames,
		},
		webviewEndpoint: frames + "/out/vs/workbench/contrib/webview/browser/pre/",
		// The server's built-in extensions, listed with its package (the page lists the pod's extensions itself).
		webcodeExtensions: { builtinExtensionsUrl: new URL("webcode-server/builtin-extensions.json", document.baseURI).href },
		configurationDefaults: {
			// Signatures are checked by a native module the browser does not have.
			"extensions.verifySignature": false,
			...compatDefaults,
		},
	};
}
