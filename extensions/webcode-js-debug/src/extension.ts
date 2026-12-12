/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// JavaScript debugging in WebCode: the launch configurations that cannot work from a page (a browser's) stop with a
// message. Node programs need nothing here: js-debug's bootloader opens their inspector, WebPod's host inspector, and
// they stay host processes, as js-debug's watchdog and the programs they start do (docs/debugging.md). A web extension:
// it runs in the web worker extension host, and does not start the Node one.

import * as vscode from 'vscode';

/** js-debug's types that debug a browser: they need the browser's own debugging protocol, which a page cannot reach. */
const BROWSER_TYPES = ['chrome', 'pwa-chrome', 'msedge', 'pwa-msedge', 'editor-browser', 'pwa-editor-browser'];

export function activate(context: vscode.ExtensionContext): void {
	const browser: vscode.DebugConfigurationProvider = {
		resolveDebugConfiguration() {
			void vscode.window.showErrorMessage(vscode.l10n.t('Debugging a browser is not available in WebCode: open the page in a browser tab (in the Ports view, Open in Browser) and use the browser\'s developer tools.'));
			return undefined;
		}
	};
	for (const type of BROWSER_TYPES) {
		context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider(type, browser));
	}
}
