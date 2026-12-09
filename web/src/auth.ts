// Sign-in: URL callbacks back to the page (src/urlCallback.ts), GitHub's device code flow through the app's own
// origin (/_auth/github, deploy/app/src/auth.js; patch github-device-code-proxy), and the sessions kept over reloads
// (src/secrets.ts).
import { secretStorageProvider } from "./secrets";
import { createUrlCallbackProvider } from "./urlCallback";
import type { WorkbenchModule } from "./workbench";

export function authOptions(workbench: WorkbenchModule): Record<string, unknown> {
	return {
		urlCallbackProvider: createUrlCallbackProvider(new URL("callback.html", document.baseURI).href, workbench.URI),
		codeExchangeProxyEndpoints: { github: new URL("_auth/github/", location.origin).href },
		secretStorageProvider: secretStorageProvider(),
	};
}
