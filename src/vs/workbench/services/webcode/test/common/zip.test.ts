/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { readZip, safeRelativePath, writeZip } from '../../common/zip.js';

suite('WebCode zip archives', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('what writeZip writes, readZip reads: files, folders, modes, deflated and stored', async () => {
		const text = new TextEncoder().encode('hello '.repeat(200));
		const tiny = new Uint8Array([1, 2, 3]);
		const zip = await writeZip([
			{ path: 'src/', mtime: Date.UTC(2026, 0, 1) },
			{ path: 'src/a.txt', data: text },
			{ path: 'bin/run.sh', data: tiny, mode: 0o755 },
			{ path: 'empty.txt', data: new Uint8Array() },
			{ path: 'ünïcode.md', data: tiny },
		]);
		const entries = readZip(zip);
		assert.deepStrictEqual(entries.map(e => [e.path, e.mode]), [['src/a.txt', 0o644], ['bin/run.sh', 0o755], ['empty.txt', 0o644], ['ünïcode.md', 0o644]]);
		assert.deepStrictEqual(await entries[0].read(), text);
		assert.deepStrictEqual(await entries[1].read(), tiny);
		assert.deepStrictEqual(await entries[2].read(), new Uint8Array());
		// Deflated when that is smaller.
		assert.ok(zip.length < text.length);
	});

	test('paths that would leave the folder are refused', () => {
		assert.strictEqual(safeRelativePath('a/b.txt'), 'a/b.txt');
		assert.strictEqual(safeRelativePath('./a//b.txt'), 'a/b.txt');
		assert.strictEqual(safeRelativePath('a\\b.txt'), 'a/b.txt');
		assert.strictEqual(safeRelativePath('../x'), undefined);
		assert.strictEqual(safeRelativePath('a/../../x'), undefined);
		assert.strictEqual(safeRelativePath('/etc/passwd'), undefined);
		assert.strictEqual(safeRelativePath(''), undefined);
	});
});
