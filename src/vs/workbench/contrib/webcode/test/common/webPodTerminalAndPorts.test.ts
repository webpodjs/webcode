/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IProcessReadyEvent, IShellLaunchConfig, ITerminalChildProcess, ProcessPropertyType } from '../../../../../platform/terminal/common/terminal.js';
import { TunnelPrivacyId } from '../../../../../platform/tunnel/common/tunnel.js';
import { FakeWebPod } from '../../../../services/webcode/test/common/fakeWebPod.js';
import { IWebCodeOptions } from '../../../../services/webcode/common/webcodeOptions.js';
import { WebPodTerminalBackend } from '../../common/webPodTerminalBackend.js';
import { RESTORED_START_RETRY, WebPodTunnelProvider } from '../../common/webPodTunnel.js';
import { watchPodPorts } from '../../common/webPodPorts.js';
import { CandidatePort } from '../../../../services/remote/common/tunnelModel.js';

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

	test('what is typed before the pod is there reaches the shell once it starts', async () => {
		let boot!: (p: FakeWebPod) => void;
		const booting = new Promise<FakeWebPod>(r => boot = r);
		const late = store.add(new WebPodTerminalBackend('webpod+test', booting, options({ pod: booting })));
		const pty = await late.createProcess({}, '', 80, 24, '11', {}, {} as never, false);
		store.add(pty as unknown as { dispose(): void });
		const started = pty.start();
		pty.input('echo ');
		await pty.processBinary('hi');
		boot(pod);
		assert.strictEqual(await started, undefined);
		pty.input('\r');
		await tick();
		assert.strictEqual(pod.spawns[0].stdinText(), 'echo hi\r');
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

	test('the base environment is the image\'s, under the embedder\'s, read once', async () => {
		pod.onSpawn = s => {
			if (s.command === 'env') {
				s.write('PATH=/usr/local/bin:/usr/bin:/bin\0LANG=POSIX\0X=a=b\nc\0');
				s.exit(0);
			}
		};
		const expected = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', X: 'a=b\nc' };
		assert.deepStrictEqual(await backend.getEnvironment(), expected);
		assert.deepStrictEqual(await backend.getShellEnvironment(), expected);
		assert.deepStrictEqual(pod.spawns.map(s => [s.command, s.args]), [['env', ['-0']]]);

		pod.onSpawn = s => s.exit(127);
		const without = store.add(new WebPodTerminalBackend('webpod+test', Promise.resolve(pod), options()));
		assert.deepStrictEqual(await without.getEnvironment(), { LANG: 'C.UTF-8' });
	});

	test('in a pod without Linux, the base environment is node\'s: no env program to start', async () => {
		pod.onSpawn = s => {
			if (s.command === 'node') {
				s.write('PATH=/root/.webpod/bin:/usr/local/bin\0HOME=/root\0');
				s.exit(0);
			} else {
				s.exit(127);
			}
		};
		const hostOnly = store.add(new WebPodTerminalBackend('webpod+test', Promise.resolve(pod), options({ linux: false })));
		assert.deepStrictEqual(await hostOnly.getEnvironment(), { PATH: '/root/.webpod/bin:/usr/local/bin', HOME: '/root', LANG: 'C.UTF-8' });
		assert.deepStrictEqual(pod.spawns.map(s => s.command), ['node']);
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

	const store = ensureNoDisposablesAreLeakedInTestSuite();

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
		await tunnel.dispose();
		assert.deepStrictEqual(pod.unexposed, [5173]);
	});

	test('the previews of the ports forwarded in a load are served again on the next one, at their address now', async () => {
		let kept: { port: number; url: string }[] = [];
		const previews = { get: () => kept, set: (port: number, url: string) => { kept = [...kept.filter(p => p.port !== port), { port, url }]; }, delete: (port: number) => { kept = kept.filter(p => p.port !== port); } };
		const pod = new FakeWebPod();
		const first = new WebPodTunnelProvider(Promise.resolve(pod), previews);
		const a = await first.forwardPort({ remoteAddress: { host: 'localhost', port: 5173 } });
		const b = await first.forwardPort({ remoteAddress: { host: 'localhost', port: 3000 } });
		assert.deepStrictEqual(kept.map(p => p.port), [5173, 3000]);
		// Stopped by the user: not served again. Closed with the page: kept.
		await (b as { dispose(): Promise<void> }).dispose();
		first.willUnload();
		await (a as { dispose(): Promise<void> }).dispose();
		assert.deepStrictEqual(kept, [{ port: 5173, url: 'https://preview-5173.example/' }]);

		// The next load: a pod whose previews have other addresses.
		const next = new FakeWebPod();
		next.net.expose = async (port: number, options?: { startRetry?: number | boolean }) => { next.exposed.push(port); next.exposeOptions.push(options); return 'https://new-' + port + '.example/'; };
		const second = new WebPodTunnelProvider(Promise.resolve(next), previews);
		await second.restorePreviews();
		assert.deepStrictEqual(next.exposeOptions, [{ startRetry: RESTORED_START_RETRY }]);
		assert.strictEqual(await second.currentPreviewUrl('https://preview-5173.example/app/?q=1#top'), 'https://new-5173.example/app/?q=1#top');
		assert.strictEqual(await second.currentPreviewUrl('https://example.com/'), undefined);
		assert.deepStrictEqual(kept, [{ port: 5173, url: 'https://new-5173.example/' }]);
		// The workbench forwards it again (its restored forwarded ports): its server does not run, so it stays unforwarded.
		assert.strictEqual(await second.forwardPort({ remoteAddress: { host: 'localhost', port: 5173 } }), undefined);
		// Once it listens (the workbench forwards it then), it is; a new port as before.
		next.listeningPorts = [{ port: 5173, address: '::', runner: 'host' } as never];
		assert.ok(await second.forwardPort({ remoteAddress: { host: 'localhost', port: 5173 } }));
		await second.forwardPort({ remoteAddress: { host: 'localhost', port: 8080 } });
		assert.deepStrictEqual(next.exposeOptions, [{ startRetry: RESTORED_START_RETRY }, { startRetry: RESTORED_START_RETRY }, undefined]);
	});

	test('listening ports are the candidates', () => {
		const pod = new FakeWebPod();
		const reports: CandidatePort[][] = [];
		const watch = store.add(watchPodPorts(pod, c => reports.push(c))!);
		pod.emitListen('listen', { port: 5173, address: '::', runner: 'host', pid: 32770, command: 'node vite' });
		pod.emitListen('listen', { port: 8000, address: '0.0.0.0', runner: 'guest', pid: null });
		pod.emitListen('close', { port: 5173, address: '::', runner: 'host', pid: 32770 });
		pod.emitListen('close', { port: 9999, address: '::', runner: 'host', pid: 1 });
		assert.deepStrictEqual(reports, [
			// (the ports that listen already, first: none)
			[],
			[{ host: '::', port: 5173, detail: 'node vite', pid: 32770 }],
			[{ host: '::', port: 5173, detail: 'node vite', pid: 32770 }, { host: '0.0.0.0', port: 8000, detail: undefined, pid: undefined }],
			[{ host: '0.0.0.0', port: 8000, detail: undefined, pid: undefined }],
		]);
		watch.dispose();
		assert.strictEqual(pod.listeners.listen.size + pod.listeners.close.size, 0);
	});

	test('the ports the caller ignores (the workbench\'s own server\'s) are no candidates', () => {
		const pod = new FakeWebPod();
		const reports: CandidatePort[][] = [];
		const watch = store.add(watchPodPorts(pod, c => reports.push(c), e => !!e.command?.includes('/opt/webcode-server/out/server-main.js'))!);
		pod.emitListen('listen', { port: 8000, address: '127.0.0.1', runner: 'host', pid: 32768, command: 'node /opt/webcode-server/out/server-main.js --port 8000' });
		pod.emitListen('listen', { port: 5173, address: '::', runner: 'host', pid: 32770, command: 'node vite' });
		pod.emitListen('close', { port: 8000, address: '127.0.0.1', runner: 'host', pid: 32768, command: 'node /opt/webcode-server/out/server-main.js --port 8000' });
		assert.deepStrictEqual(reports, [[], [{ host: '::', port: 5173, detail: 'node vite', pid: 32770 }]]);
		watch.dispose();
	});

	test('a pod without listen events has no candidates', () => {
		const pod = new FakeWebPod();
		(pod.net as { on?: unknown }).on = undefined;
		assert.strictEqual(watchPodPorts(pod, () => { }), undefined);
	});
});
