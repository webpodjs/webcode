// Extensions: the gallery (Open VSX through the app's own /_gallery proxy), the origin of the webview and web
// worker extension host frames, and the default settings of the compatibility table (docs/extensions.md).
import compatDefaults from "../../compat/configuration-defaults.json";

/**
 * The frames' base URL, with {{uuid}} for the name of each frame and {{quality}}/{{commit}} for the workbench's:
 * a site other than the app's (deploy/README.md). Under the dev server, a name under localhost on the page's port.
 */
const FRAMES: string = import.meta.env.VITE_WEBCODE_FRAMES ?? location.protocol + "//{{uuid}}.localhost:" + location.port + "/vscode";

export interface ExtensionOptions {
	productConfiguration: Record<string, unknown>;
	webviewEndpoint: string;
	configurationDefaults: Record<string, unknown>;
}

export function extensionOptions(): ExtensionOptions {
	const gallery = location.origin + "/_gallery";
	return {
		productConfiguration: {
			extensionsGallery: {
				serviceUrl: gallery + "/vscode/gallery",
				itemUrl: gallery + "/vscode/item",
				resourceUrlTemplate: gallery + "/vscode/unpkg/{publisher}/{name}/{version}/{path}",
				extensionUrlTemplate: gallery + "/vscode/gallery/{publisher}/{name}/latest",
				controlUrl: "",
				nlsBaseUrl: "",
			},
			webEndpointUrlTemplate: FRAMES,
		},
		webviewEndpoint: FRAMES + "/out/vs/workbench/contrib/webview/browser/pre/",
		configurationDefaults: {
			// Signatures are checked by a native module the browser does not have.
			"extensions.verifySignature": false,
			...compatDefaults,
		},
	};
}
