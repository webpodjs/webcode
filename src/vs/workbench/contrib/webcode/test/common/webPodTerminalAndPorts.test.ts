/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IProcessReadyEvent, IShellLaunchConfig, ITerminalChildProcess, ProcessPropertyType } from '../../../../../platform/terminal/common/terminal.js';
import { TunnelPrivacyId } from '../../../../../platform/tunnel/common/tunnel.js';
import { FakeWebPod } from '../../../../services/webcode/test/common/fakeWebPod.js';
import { IWebCodeOptions } from '../../../../services/webcode/common/webcodeOptions.js';
import { WebPodTerminalBackend } from '../../common/webPodTerminalBackend.js';
import { WebPodTunnelProvider } from '../../common/webPodTunnel.js';

const tick = () => new Promise(r => setTimeout(r, 0));

suite('WebPod terminals', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let pod: FakeWebPod;
	let backend: WebPodTerminalBackend;
	const options = (extra?: Partial<IWebCodeOptions>): IWebCodeOptions => ({ pod: Promise.resolve(pod), podId: 'test', workspaceRoot: '/workspace', env: { LANG: 'C.UTF-8' }, ...extra });

	setup(() => {
		pod = new FakeWebPod();
		pod.onSpawn = () => { };
		backend = store.add(new WebPodTerminalBackend('webpod+test', Promise.resolve(pod), options()));
	});

	async function start(config: IShellLaunchConfig = {}): Promise<{ pty: ITerminalChildProcess; data: string[]; ready: IProcessReadyEvent[]; exits: (number | undefined)[]; titles: string[] }> {
		const pty = await backend.createProcess(config, '', 80, 24, '11', { FOO: 'bar' }, {} as never, false);
		const data: string[] = [];
		const ready: IProcessReadyEvent[] = [];
		const exits: (number | undefined)[] = [];
		const titles: string[] = [];
		store.add(pty.onProcessData(e => data.push(typeof e === 'string' ? e : e.data)));
		store.add(pty.onProcessReady(e => ready.push(e)));
		store.add(pty.onProcessExit(e => exits.push(e)));
		store.add(pty.onDidChangeProperty(e => { if (e.type === ProcessPropertyType.Title) { titles.push(e.value as string); } }));
		store.add(pty as unknown as { dispose(): void });
		assert.strictEqual(await pty.start(), undefined);
		return { pty, data, ready, exits, titles };
	}

	test('a terminal is a login shell with a PTY in the workspace', async () => {
		const { pty, data, ready, titles } = await start();
		const spawn = pod.spawns[0];
		assert.strictEqual(spawn.command, '/bin/sh');
		assert.deepStrictEqual(spawn.args, ['-l']);
		assert.deepStrictEqual(spawn.options.pty, { cols: 80, rows: 24 });
		assert.strictEqual(spawn.options.cwd, '/workspace');
		assert.deepStrictEqual(spawn.options.env, { LANG: 'C.UTF-8', FOO: 'bar', TERM_PROGRAM: 'vscode' });
		assert.deepStrictEqual(ready, [{ pid: 100, cwd: '/workspace', windowsPty: undefined }]);
		assert.deepStrictEqual(titles, ['sh']);

		// UTF-8 split across chunks reaches the terminal whole.
		const euro = new TextEncoder().encode('€');
		spawn.write('$ ');
		spawn.write(euro.subarray(0, 1));
		spawn.write(euro.subarray(1));
		await tick();
		assert.strictEqual(data.join(''), '$ €');

		pty.input('ls\r');
		pty.resize(100, 30);
		pty.resize(100, 30);
		await tick();
		assert.strictEqual(spawn.stdinText(), 'ls\r');
		assert.deepStrictEqual(spawn.resizes, [{ cols: 100, rows: 30 }]);
	});

	test('a launch config picks the shell, arguments and folder', async () => {
		await start({ executable: '/bin/bash', args: ['--norc'], cwd: '/workspace/app', env: { FOO: null, X: '1' } });
		const spawn = pod.spawns[0];
		assert.strictEqual(spawn.command, '/bin/bash');
		assert.deepStrictEqual(spawn.args, ['--norc']);
		assert.strictEqual(spawn.options.cwd, '/workspace/app');
		assert.deepStrictEqual(spawn.options.env, { LANG: 'C.UTF-8', X: '1', TERM_PROGRAM: 'vscode' });
	});

	test('exit codes, signals and shutdown', async () => {
		const first = await start();
		pod.spawns[0].exit(3);
		await tick();
		assert.deepStrictEqual(first.exits, [3]);

		const second = await start();
		second.pty.shutdown(false);
		await tick();
		assert.deepStrictEqual(pod.spawns[1].kills, ['SIGHUP']);
		assert.deepStrictEqual(second.exits, [129]);

		const third = await start();
		third.pty.sendSignal('SIGINT');
		third.pty.sendSignal('NOT_A_SIGNAL');
		third.pty.sendSignal('toString');
		await tick();
		assert.deepStrictEqual(pod.spawns[2].kills, ['SIGINT']);
	});

	test('a pod that did not start fails the launch', async () => {
		const failed = Promise.reject(new Error('no engine'));
		failed.catch(() => { });
		const broken = store.add(new WebPodTerminalBackend('webpod+test', failed, options()));
		const pty = await broken.createProcess({}, '', 80, 24, '11', {}, {} as never, false);
		store.add(pty as unknown as { dispose(): void });
		assert.deepStrictEqual(await pty.start(), { message: 'The pod did not start: no engine' });
	});

	test('profiles: the configured ones and the pod shell, one default', async () => {
		assert.deepStrictEqual((await backend.getProfiles({ bash: { path: '/bin/bash' }, broken: null }, undefined)).map(p => [p.profileName, p.path, p.isDefault]), [
			['bash', '/bin/bash', false],
			['sh', '/bin/sh', true],
		]);
		assert.deepStrictEqual((await backend.getProfiles({ bash: { path: ['/bin/bash', '/usr/bin/bash'] } }, 'bash')).map(p => [p.profileName, p.isDefault]), [
			['bash', true],
			['sh', false],
		]);
		const custom = store.add(new WebPodTerminalBackend('webpod+test', Promise.resolve(pod), options({ shell: { path: '/bin/zsh' } })));
		assert.strictEqual(await custom.getDefaultSystemShell(), '/bin/zsh');
	});
});

suite('WebPod ports', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a local port is forwarded as its preview', async () => {
		const pod = new FakeWebPod();
		const provider = new WebPodTunnelProvider(Promise.resolve(pod));
		const tunnel = await provider.forwardPort({ remoteAddress: { host: 'localhost', port: 5173 } });
		assert.ok(tunnel && typeof tunnel === 'object');
		assert.strictEqual(tunnel.localAddress, 'https://preview-5173.example/');
		assert.strictEqual(tunnel.tunnelRemotePort, 5173);
		assert.strictEqual(tunnel.privacy, TunnelPrivacyId.Private);
		assert.strictEqual(await provider.forwardPort({ remoteAddress: { host: 'example.com', port: 80 } }), undefined);
		assert.deepStrictEqual(pod.exposed, [5173]);
	});
});
