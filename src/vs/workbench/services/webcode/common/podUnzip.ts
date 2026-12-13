/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { posix } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IWebPod } from './webcodeOptions.js';

/**
 * Unpacks a zip archive (argv[1]) into a folder (argv[2]) with node's zlib: the entries below a prefix (argv[3], or
 * all), without it; Unix modes kept, paths out of the folder left out, each folder made once (each call is a round
 * trip to the pod's file system). Prints the count of files and their size, as JSON. Stored and deflated entries, no
 * ZIP64, no encryption (as readZip).
 */
export const UNZIP_SCRIPT = [
	`const fs = require('fs'), path = require('path'), zlib = require('zlib');`,
	`const [file, dir, prefix = ''] = process.argv.slice(1), b = fs.readFileSync(file), root = path.resolve(dir), made = new Set([root]);`,
	`const mkdir = d => { if (!made.has(d)) { fs.mkdirSync(d, { recursive: true }); made.add(d); } };`,
	`let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;`,
	`if (e < 0) throw new Error('not a zip archive');`,
	`let p = b.readUInt32LE(e + 16), files = 0, size = 0; const n = b.readUInt16LE(e + 10);`,
	`for (let i = 0; i < n; i++) {`,
	`  if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt central directory');`,
	`  const madeBy = b.readUInt16LE(p + 4) >> 8, flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28);`,
	`  const xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), attrs = b.readUInt32LE(p + 38), off = b.readUInt32LE(p + 42);`,
	`  const name = b.toString('utf8', p + 46, p + 46 + nl).split(String.fromCharCode(92)).join('/'); p += 46 + nl + xl + cl;`,
	`  if (!name.startsWith(prefix)) continue;`,
	`  const target = path.resolve(root, name.slice(prefix.length));`,
	`  if (!target.startsWith(root + path.sep)) continue;`,
	`  if (name.endsWith('/')) { mkdir(target); continue; }`,
	`  if (flags & 1) throw new Error('encrypted entry: ' + name);`,
	`  const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(start, start + csize);`,
	`  const data = method === 8 ? zlib.inflateRawSync(raw) : method === 0 ? raw : null;`,
	`  if (!data) throw new Error('unsupported compression method ' + method + ': ' + name);`,
	`  const mode = (madeBy === 3 || madeBy === 19) ? (attrs >>> 16) & 0o7777 : 0;`,
	`  mkdir(path.dirname(target));`,
	`  fs.writeFileSync(target, data, mode ? { mode } : undefined);`,
	`  files++; size += data.length;`,
	`}`,
	`process.stdout.write(JSON.stringify({ files, size }));`,
].join('\n');

export interface IUnzipResult {
	readonly files: number;
	/** The files' size, unpacked. */
	readonly size: number;
}

/**
 * Unpacks a zip archive into a folder of the pod (that exists) with a host node process: one write of the archive and
 * one process, instead of a round trip to the pod a file. The process runs in the folder: node runs on the host in the
 * folders host processes share (the workspace, the home folder), elsewhere in the guest, emulated, slower than writing
 * the files from the page. Throws when it would run in the guest (the process is stopped), or when the pod has no
 * host processes: the caller writes the files from the page then.
 */
export async function unzipInPod(pod: IWebPod, zip: Uint8Array, dir: string, options: { prefix?: string; token?: CancellationToken } = {}): Promise<IUnzipResult> {
	const archive = posix.join(dir, `.webcode-unzip-${generateUuid()}.zip`);
	await pod.fs.writeFile(archive, zip);
	try {
		// Where node runs is known once host processes can.
		await pod.ready?.host;
		const p = pod.spawn('node', ['-e', UNZIP_SCRIPT, archive, dir, options.prefix ?? ''], { cwd: dir });
		if (p.runner !== 'host') {
			await p.kill().catch(() => undefined);
			throw new Error(`node would run in the ${p.runner ?? 'guest'}, not on the host`);
		}
		const cancel = options.token?.onCancellationRequested(() => p.kill().catch(() => undefined));
		try {
			const [out, err, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exit]);
			if (options.token?.isCancellationRequested) {
				throw new CancellationError();
			}
			if (status.code !== 0) {
				throw new Error(`unzipping exited with ${status.code ?? status.signal}: ${err.trim().slice(0, 500)}`);
			}
			return JSON.parse(out);
		} finally {
			cancel?.dispose();
		}
	} finally {
		await pod.fs.rm(archive, { force: true }).catch(() => undefined);
	}
}
