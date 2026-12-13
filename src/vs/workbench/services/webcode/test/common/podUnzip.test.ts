/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UNZIP_SCRIPT, unzipInPod } from '../../common/podUnzip.js';
import { IWebPod } from '../../common/webcodeOptions.js';

suite('WebCode unzip in the pod', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function fakePod(runner: 'host' | 'guest', stdout: string, code = 0) {
		const written: string[] = [];
		const removed: string[] = [];
		const spawns: { command: string; args: string[]; cwd?: string; killed: boolean }[] = [];
		const pod = {
			fs: {
				writeFile: async (path: string) => { written.push(path); },
				rm: async (path: string) => { removed.push(path); },
			},
			spawn: (command: string, args: string[], options?: { cwd?: string }) => {
				const s = { command, args, cwd: options?.cwd, killed: false };
				spawns.push(s);
				return {
					runner,
					stdout: new Response(stdout).body,
					stderr: new Response(code ? 'boom' : '').body,
					exit: Promise.resolve({ code, signal: null }),
					kill: async () => { s.killed = true; },
				};
			},
		} as unknown as IWebPod;
		return { pod, written, removed, spawns };
	}

	test('writes the archive into the folder, unpacks it with node there, removes it', async () => {
		const { pod, written, removed, spawns } = fakePod('host', '{"files":2,"size":3}');
		assert.deepStrictEqual(await unzipInPod(pod, new Uint8Array([1]), '/workspace/app', { prefix: 'extension/' }), { files: 2, size: 3 });
		assert.strictEqual(written.length, 1);
		assert.ok(written[0].startsWith('/workspace/app/.webcode-unzip-') && written[0].endsWith('.zip'));
		assert.deepStrictEqual(spawns, [{ command: 'node', args: ['-e', UNZIP_SCRIPT, written[0], '/workspace/app', 'extension/'], cwd: '/workspace/app', killed: false }]);
		assert.deepStrictEqual(removed, written);
	});

	test('refuses a node that would run in the guest (stopped), and a failed unpack', async () => {
		const guest = fakePod('guest', '');
		await assert.rejects(unzipInPod(guest.pod, new Uint8Array([1]), '/opt/x'), /in the guest/);
		assert.strictEqual(guest.spawns[0].killed, true);
		assert.deepStrictEqual(guest.removed, guest.written);

		const failed = fakePod('host', '', 1);
		await assert.rejects(unzipInPod(failed.pod, new Uint8Array([1]), '/workspace/app'), /exited with 1: boom/);
		assert.deepStrictEqual(failed.removed, failed.written);
	});

	test('spawns once host processes can run (a pod handed out with its workspace first)', async () => {
		const { pod, spawns } = fakePod('host', '{"files":1,"size":1}');
		let hostUp!: () => void;
		(pod as { ready?: { host: Promise<void> } }).ready = { host: new Promise<void>(resolve => hostUp = resolve) };
		const unzipped = unzipInPod(pod, new Uint8Array([1]), '/workspace/app');
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(spawns.length, 0);
		hostUp();
		assert.deepStrictEqual(await unzipped, { files: 1, size: 1 });
		assert.strictEqual(spawns.length, 1);
	});
});
