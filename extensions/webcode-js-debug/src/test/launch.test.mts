/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// node --test extensions/webcode-js-debug/src/test/launch.test.mts

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freePort, runsNode, withInspectorPort } from '../launch.ts';

const launch = (extra = {}) => ({ type: 'pwa-node', name: 'Launch', request: 'launch', program: '/workspace/app.js', runtimeExecutable: 'node', runtimeArgs: [], attachSimplePort: null, ...extra });

test('a node launch gets the inspector port', () => {
	assert.deepEqual(withInspectorPort(launch({ runtimeArgs: ['--enable-source-maps'] }), 9229), launch({ runtimeArgs: ['--inspect-wait=9229', '--enable-source-maps'], attachSimplePort: 9229 }));
	assert.deepEqual(withInspectorPort(launch({ runtimeExecutable: undefined, runtimeArgs: undefined }), 9230), launch({ runtimeExecutable: undefined, runtimeArgs: ['--inspect-wait=9230'], attachSimplePort: 9230 }));
});

test('--inspect options give way; --inspect-brk stops on entry', () => {
	assert.deepEqual(withInspectorPort(launch({ runtimeArgs: ['--inspect=9333', '--inspect-port=1', '--inspect-wait'] }), 9229).runtimeArgs, ['--inspect-wait=9229']);
	assert.equal(withInspectorPort(launch({ runtimeArgs: ['--inspect'] }), 9229).stopOnEntry, undefined);
	assert.equal(withInspectorPort(launch({ runtimeArgs: ['--inspect-brk'] }), 9229).stopOnEntry, true);
	assert.equal(withInspectorPort(launch({ runtimeArgs: ['--inspect-brk=1'], stopOnEntry: 'main.js' }), 9229).stopOnEntry, 'main.js');
});

test('left as it is: attach, a port of its own, a target\'s session, another runtime', () => {
	for (const config of [launch({ request: 'attach' }), launch({ attachSimplePort: 9300 }), launch({ __pendingTargetId: 't1' }), launch({ runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'] })]) {
		assert.equal(withInspectorPort(config, 9229), config);
	}
});

test('runsNode and freePort', () => {
	assert.ok(runsNode(undefined) && runsNode(null) && runsNode('node') && runsNode('/usr/local/bin/node') && runsNode('C:\\node\\node.exe'));
	assert.ok(!runsNode('npm') && !runsNode('/usr/bin/nodemon') && !runsNode('tsx'));
	assert.equal(freePort(new Set()), 9229);
	assert.equal(freePort(new Set([9229, 9230, 9232])), 9231);
});
