/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// JavaScript debugging in WebCode: js-debug's Node launch configurations get an inspector port (launch.ts), and the
// ones that cannot work from a page (a browser's, the JavaScript Debug Terminal's) stop with a message. A web extension: it runs in the web worker extension host, and does not start the Node one.

import * as vscode from 'vscode';
import { BROWSER_TYPES, NODE_TYPES, NodeLaunchConfiguration, TERMINAL_TYPE, freePort, runsNode, startsProgram, withInspectorPort } from './launch';

const GUEST_NOTICE_DISMISSED = 'guestNoticeDismissed';

export function activate(context: vscode.ExtensionContext): void {
	// The inspector ports given to programs whose session has not ended.
	const ports = new Set<number>();
	let noticeShown = false;

	const node: vscode.DebugConfigurationProvider = {
		resolveDebugConfigurationWithSubstitutedVariables(_folder, debugConfiguration) {
			const config = debugConfiguration as NodeLaunchConfiguration;
			if (!startsProgram(config)) {
				return debugConfiguration;
			}
			if (!runsNode(config.runtimeExecutable)) {
				void vscode.window.showWarningMessage(vscode.l10n.t('In WebCode, the debugger attaches to a program that {0} starts only through a port: have it start node with --inspect-wait=<port>, and set "attachSimplePort" to that port in the launch configuration.', String(config.runtimeExecutable)));
				return debugConfiguration;
			}
			const port = freePort(ports);
			ports.add(port);
			if (!noticeShown && !context.globalState.get(GUEST_NOTICE_DISMISSED)) {
				noticeShown = true;
				const dismiss = vscode.l10n.t('Don\'t Show Again');
				void vscode.window.showInformationMessage(vscode.l10n.t('In WebCode, the program you debug runs in the pod\'s Linux guest, not as a host process: it starts more slowly, and the programs it starts are not debugged.'), dismiss).then(choice => {
					if (choice === dismiss) {
						void context.globalState.update(GUEST_NOTICE_DISMISSED, true);
					}
				});
			}
			return withInspectorPort(config, port);
		}
	};
	for (const type of NODE_TYPES) {
		context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider(type, node));
	}
	context.subscriptions.push(vscode.debug.onDidTerminateDebugSession(session => {
		if (!session.parentSession) {
			ports.delete(session.configuration.attachSimplePort);
		}
	}));

	const unavailable = (message: string): vscode.DebugConfigurationProvider => ({
		resolveDebugConfiguration() {
			void vscode.window.showErrorMessage(message);
			return undefined;
		}
	});
	const browser = unavailable(vscode.l10n.t('Debugging a browser is not available in WebCode: open the page in a browser tab (in the Ports view, Open in Browser) and use the browser\'s developer tools.'));
	for (const type of BROWSER_TYPES) {
		context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider(type, browser));
	}
	context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider(TERMINAL_TYPE, unavailable(vscode.l10n.t('The JavaScript Debug Terminal is not available in WebCode yet: debug the program with a launch configuration of type "node".'))));
}
