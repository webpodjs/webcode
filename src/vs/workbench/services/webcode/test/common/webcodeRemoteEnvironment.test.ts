/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IWebCodeOptions } from '../../common/webcodeOptions.js';
import { createWebCodeRemoteEnvironment, differingPaths } from '../../common/webcodeRemoteEnvironment.js';

suite('WebCode remote environment', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const options = (extra?: Partial<IWebCodeOptions>): IWebCodeOptions => ({ pod: new Promise(() => { }), podId: 'abc', workspaceRoot: '/workspace', ...extra });

	test('the server paths of its default data folder', () => {
		const env = createWebCodeRemoteEnvironment(options());
		assert.strictEqual(env.os, OperatingSystem.Linux);
		assert.strictEqual(env.userHome.toString(true), 'vscode-remote://webpod+abc/root');
		assert.strictEqual(env.settingsPath.toString(true), 'vscode-remote://webpod+abc/root/.webcode/data/Machine/settings.json');
		assert.strictEqual(env.globalStorageHome.path, '/root/.webcode/data/User/globalStorage');
		assert.strictEqual(env.workspaceStorageHome.path, '/root/.webcode/data/User/workspaceStorage');
		assert.strictEqual(env.localHistoryHome.path, '/root/.webcode/data/User/History');
		assert.strictEqual(env.profiles.home.path, '/root/.webcode/data/User/profiles');
		assert.strictEqual(env.profiles.all.length, 1);
		assert.strictEqual(env.profiles.all[0].isDefault, true);
		assert.strictEqual(env.profiles.all[0].settingsResource.path, '/root/.webcode/data/User/settings.json');
		assert.strictEqual(env.appRoot.path, '/opt/webcode-server');
	});

	test('folders given by the page', () => {
		const env = createWebCodeRemoteEnvironment(options({ remoteEnvironment: { userHome: '/home/me', appRoot: '/srv/code' } }));
		assert.strictEqual(env.settingsPath.path, '/home/me/.webcode/data/Machine/settings.json');
		assert.strictEqual(env.appRoot.path, '/srv/code');
		const other = createWebCodeRemoteEnvironment(options({ remoteEnvironment: { serverDataDir: '/data' } }));
		assert.strictEqual(other.settingsPath.path, '/data/data/Machine/settings.json');
	});

	test('a server started with other folders is told apart', () => {
		const local = createWebCodeRemoteEnvironment(options());
		const server = { ...createWebCodeRemoteEnvironment(options({ remoteEnvironment: { serverDataDir: '/root/.vscode-server' } })), pid: 42 };
		assert.deepStrictEqual(differingPaths(local, { ...local, pid: 42 }), []);
		assert.deepStrictEqual(differingPaths(local, server), ['settingsPath', 'mcpResource', 'globalStorageHome', 'workspaceStorageHome', 'localHistoryHome', 'profiles.home']);
	});
});
