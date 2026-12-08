/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { fromRemoteResourceRelayPath, isEqualOrUnder, toRemoteResourceRelayUrl } from '../../common/remoteResourceRelay.js';

suite('remoteResourceRelay', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('round trip, with spaces, percent signs and a query; relative URLs resolve next to the file', () => {
		const uri = URI.from({ scheme: 'vscode-remote', authority: 'webpod+p1', path: '/root/.webcode/extensions/a b%c/dist/server.js', query: 'x=1' });
		const url = toRemoteResourceRelayUrl('https://v--abc.cdn.example', uri);
		assert.strictEqual(url, 'https://v--abc.cdn.example/vscode-remote-resource/webpod%2Bp1/root/.webcode/extensions/a%20b%25c/dist/server.js?x=1');
		const parsed = new URL(url);
		assert.strictEqual(fromRemoteResourceRelayPath(parsed.pathname, parsed.search)?.toString(), uri.toString());
		const sibling = new URL('./worker.js', url);
		assert.strictEqual(fromRemoteResourceRelayPath(sibling.pathname, sibling.search)?.path, '/root/.webcode/extensions/a b%c/dist/worker.js');
	});

	test('other paths, no authority, dot segments are refused', () => {
		assert.strictEqual(fromRemoteResourceRelayPath('/other/x', ''), undefined);
		assert.strictEqual(fromRemoteResourceRelayPath('/vscode-remote-resource/', ''), undefined);
		assert.strictEqual(fromRemoteResourceRelayPath('/vscode-remote-resource/webpod%2Bp1/root/%2E%2E/etc/passwd', ''), undefined);
	});

	test('isEqualOrUnder', () => {
		const root = URI.parse('vscode-remote://webpod%2Bp1/root/.webcode/extensions/a-1.0.0');
		assert.ok(isEqualOrUnder(URI.parse('vscode-remote://webpod%2Bp1/root/.webcode/extensions/a-1.0.0/x.js'), root));
		assert.ok(isEqualOrUnder(root, root));
		assert.ok(!isEqualOrUnder(URI.parse('vscode-remote://webpod%2Bp1/root/.webcode/extensions/a-1.0.0-evil/x.js'), root));
		assert.ok(!isEqualOrUnder(URI.parse('vscode-remote://webpod%2Bp2/root/.webcode/extensions/a-1.0.0/x.js'), root));
		assert.ok(!isEqualOrUnder(URI.parse('file:///root/.webcode/extensions/a-1.0.0/x.js'), root));
	});
});
