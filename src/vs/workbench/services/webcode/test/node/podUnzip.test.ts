/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { UNZIP_SCRIPT } from '../../common/podUnzip.js';
import { writeZip } from '../../common/zip.js';

suite('WebCode unzip in the pod (the script, run with node)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	setup(() => { dir = mkdtempSync(join(tmpdir(), 'webcode-unzip-')); });
	teardown(() => rmSync(dir, { recursive: true, force: true }));

	const unzip = (archive: string, out: string, prefix?: string) => JSON.parse(execFileSync(process.execPath, ['-e', UNZIP_SCRIPT, archive, out, ...(prefix === undefined ? [] : [prefix])], { encoding: 'utf8' }));

	test('files, folders and modes; paths out of the folder left out', async () => {
		const text = new TextEncoder().encode('hello '.repeat(200));
		const archive = join(dir, 'a.zip');
		writeFileSync(archive, await writeZip([
			{ path: 'src/', mtime: Date.UTC(2026, 0, 1) },
			{ path: 'src/a.txt', data: text },
			{ path: 'bin/run.sh', data: new Uint8Array([35, 33]), mode: 0o755 },
			{ path: 'empty/' },
			{ path: '../evil.txt', data: new Uint8Array([1]) },
			{ path: '/abs.txt', data: new Uint8Array([1]) },
		]));
		const out = join(dir, 'out');
		mkdirSync(out);
		assert.deepStrictEqual(unzip(archive, out), { files: 2, size: text.length + 2 });
		assert.deepStrictEqual(readFileSync(join(out, 'src/a.txt')), Buffer.from(text));
		assert.strictEqual(statSync(join(out, 'bin/run.sh')).mode & 0o777, 0o755);
		assert.strictEqual(statSync(join(out, 'src/a.txt')).mode & 0o777, 0o644);
		assert.ok(statSync(join(out, 'empty')).isDirectory());
		assert.strictEqual(existsSync(join(dir, 'evil.txt')), false);
		assert.strictEqual(existsSync(join(out, 'abs.txt')), false);
	});

	test('the entries below a prefix, without it (a VSIX\'s extension/)', async () => {
		const archive = join(dir, 'x.vsix');
		writeFileSync(archive, await writeZip([
			{ path: 'extension.vsixmanifest', data: new Uint8Array([1]) },
			{ path: 'extension/package.json', data: new TextEncoder().encode('{}') },
		]));
		const out = join(dir, 'ext');
		mkdirSync(out);
		assert.deepStrictEqual(unzip(archive, out, 'extension/'), { files: 1, size: 2 });
		assert.strictEqual(readFileSync(join(out, 'package.json'), 'utf8'), '{}');
		assert.strictEqual(existsSync(join(out, 'extension.vsixmanifest')), false);
	});
});
