/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// How a launch configuration of js-debug changes in WebCode. js-debug runs in the Node extension host, a WebPod host
// process, and by default starts the program with its bootloader (NODE_OPTIONS), which opens the inspector from inside
// the program and reports it over a Unix socket. A host process has no inspector: it runs again in the pod's guest,
// which neither reaches that socket nor sees the bootloader (in the server's read-only tree), so the session never
// attaches. Started with --inspect-wait=<port>, the program runs in the guest from the start and waits for the debugger,
// and js-debug attaches to its inspector on that TCP port ("attachSimplePort"), which host processes reach.

/** js-debug's types for Node programs. */
export const NODE_TYPES = ['node', 'pwa-node'];

/** js-debug's types that debug a browser: they need the browser's own debugging protocol, which a page cannot reach. */
export const BROWSER_TYPES = ['chrome', 'pwa-chrome', 'msedge', 'pwa-msedge', 'editor-browser', 'pwa-editor-browser'];

/** js-debug's type that starts a command in a JavaScript Debug Terminal, which attaches through the bootloader. */
export const TERMINAL_TYPE = 'node-terminal';

/** The first port tried for a program's inspector: Node's default. */
export const FIRST_PORT = 9229;

export interface NodeLaunchConfiguration {
	type: string;
	name: string;
	request: string;
	runtimeExecutable?: string | null;
	runtimeArgs?: string[];
	attachSimplePort?: number | null;
	stopOnEntry?: boolean | string;
	[key: string]: unknown;
}

const INSPECT = /^--inspect(-brk|-wait|-port)?(=|$)/;
const INSPECT_BRK = /^--inspect-brk(=|$)/;

/** Whether js-debug starts the program with node itself, not through npm or another tool. */
export function runsNode(runtimeExecutable: string | null | undefined): boolean {
	if (!runtimeExecutable) {
		return true;
	}
	const name = runtimeExecutable.split(/[\\/]/).pop();
	return name === 'node' || name === 'node.exe';
}

/**
 * Whether js-debug starts the program itself, through its bootloader: a launch configuration without a port to attach
 * to, and not one of the sessions js-debug starts for the program's targets (`__pendingTargetId`), which attach.
 */
export function startsProgram(config: NodeLaunchConfiguration): boolean {
	return config.request === 'launch' && !config.attachSimplePort && config.__pendingTargetId === undefined;
}

/** The lowest port from FIRST_PORT on that is not taken. */
export function freePort(taken: ReadonlySet<number>): number {
	let port = FIRST_PORT;
	while (taken.has(port)) {
		port++;
	}
	return port;
}

/**
 * The launch configuration with the program's inspector on `port`, which js-debug attaches to: --inspect-wait=<port>
 * first in runtimeArgs (the program waits for the debugger, which stops it on entry only when asked to), instead of
 * any --inspect option there (an --inspect-brk asks to stop on entry, as js-debug takes it), and `attachSimplePort`.
 * The configuration as it is when js-debug does not start the program, or another program than node does (it would
 * get the option, not the program).
 */
export function withInspectorPort(config: NodeLaunchConfiguration, port: number): NodeLaunchConfiguration {
	if (!startsProgram(config) || !runsNode(config.runtimeExecutable)) {
		return config;
	}
	const args = config.runtimeArgs ?? [];
	const result: NodeLaunchConfiguration = { ...config, attachSimplePort: port, runtimeArgs: [`--inspect-wait=${port}`, ...args.filter(a => !INSPECT.test(a))] };
	if (args.some(a => INSPECT_BRK.test(a)) && !config.stopOnEntry) {
		result.stopOnEntry = true;
	}
	return result;
}
