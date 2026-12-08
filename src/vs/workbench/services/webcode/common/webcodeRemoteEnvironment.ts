/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { posix } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IRemoteAgentEnvironment } from '../../../../platform/remote/common/remoteAgentEnvironment.js';
import { toUserDataProfile } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IWebCodeOptions, webPodAuthority } from './webcodeOptions.js';

/**
 * Where the pod keeps what the remote server's environment names. The page starts the server with
 * the same values (`--server-data-dir`, its install folder, `HOME`), so that the paths the workbench
 * uses before the server answers are the server's own.
 */
export interface IWebCodeRemoteEnvironmentOptions {
	/** Default `/root`. */
	readonly userHome?: string;
	/** The server's `--server-data-dir`. Default `<userHome>/.webcode`. */
	readonly serverDataDir?: string;
	/** The server's install folder. Default `/opt/webcode-server`. */
	readonly appRoot?: string;
	/** Default `/tmp`. */
	readonly tmpDir?: string;
	/** The node the server runs on. Default `/usr/local/bin/node`. */
	readonly execPath?: string;
}

export const WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS = {
	userHome: '/root',
	serverDataFolderName: '.webcode',
	appRoot: '/opt/webcode-server',
	tmpDir: '/tmp',
	execPath: '/usr/local/bin/node',
};

/**
 * The remote environment of a pod as the server would answer it, known in the page before the server
 * runs: the paths the server derives from its data folder (`server.main.ts`, `serverEnvironmentService.ts`).
 * What only the running server knows (its pid, connection token, log folder of this session, profiles
 * other than the default one) comes from the server once it answers.
 */
export function createWebCodeRemoteEnvironment(options: IWebCodeOptions): IRemoteAgentEnvironment {
	const settings = options.remoteEnvironment ?? {};
	const userHome = settings.userHome ?? WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.userHome;
	const dataDir = settings.serverDataDir ?? posix.join(userHome, WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.serverDataFolderName);
	const authority = webPodAuthority(options.podId);
	const remote = (path: string) => URI.from({ scheme: Schemas.vscodeRemote, authority, path });
	const userData = posix.join(dataDir, 'data');
	const appSettingsHome = remote(posix.join(userData, 'User'));
	const logsPath = remote(posix.join(userData, 'logs', 'webcode'));
	const defaultProfile = {
		...toUserDataProfile('__default__profile__', localize('webcode.defaultProfile', "Default"), appSettingsHome, remote(posix.join(userData, 'CachedProfilesData'))),
		isDefault: true,
	};
	return {
		pid: 0,
		connectionToken: '',
		appRoot: remote(settings.appRoot ?? WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.appRoot),
		execPath: settings.execPath ?? WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.execPath,
		tmpDir: remote(settings.tmpDir ?? WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.tmpDir),
		settingsPath: remote(posix.join(userData, 'Machine', 'settings.json')),
		mcpResource: remote(posix.join(userData, 'User', 'mcp.json')),
		logsPath,
		extensionHostLogsPath: URI.joinPath(logsPath, 'exthost1'),
		globalStorageHome: URI.joinPath(appSettingsHome, 'globalStorage'),
		workspaceStorageHome: URI.joinPath(appSettingsHome, 'workspaceStorage'),
		localHistoryHome: URI.joinPath(appSettingsHome, 'History'),
		userHome: remote(userHome),
		os: OperatingSystem.Linux,
		arch: 'x64',
		marks: [],
		useHostProxy: false,
		profiles: { all: [defaultProfile], home: URI.joinPath(appSettingsHome, 'profiles') },
		isUnsupportedGlibc: false,
	};
}

/** The fields the server and the page must agree on: a difference means the page started the server otherwise. */
export function differingPaths(local: IRemoteAgentEnvironment, server: IRemoteAgentEnvironment): string[] {
	const keys = ['appRoot', 'tmpDir', 'settingsPath', 'mcpResource', 'globalStorageHome', 'workspaceStorageHome', 'localHistoryHome', 'userHome'] as const;
	const differing: string[] = keys.filter(key => local[key].toString() !== server[key].toString());
	if (local.profiles.home.toString() !== server.profiles.home.toString()) {
		differing.push('profiles.home');
	}
	if (local.os !== server.os) {
		differing.push('os');
	}
	return differing;
}
