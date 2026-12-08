/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A file of a zip archive. */
export interface IZipEntry {
	readonly path: string;
	/** Unix permission bits, when the archive has them (made on Unix); undefined otherwise. */
	readonly mode: number | undefined;
	read(): Promise<Uint8Array>;
}

/**
 * The files of a zip archive (a VSIX), read with the platform's DecompressionStream: stored and deflated entries,
 * no ZIP64, no encryption. Directories are left out.
 */
export function readZip(data: Uint8Array): IZipEntry[] {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let eocd = -1;
	for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
		if (view.getUint32(i, true) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) {
		throw new Error('Not a zip archive');
	}
	const count = view.getUint16(eocd + 10, true);
	let p = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const entries: IZipEntry[] = [];
	for (let i = 0; i < count; i++) {
		if (view.getUint32(p, true) !== 0x02014b50) {
			throw new Error('Corrupt zip archive: bad central directory');
		}
		const madeBy = view.getUint16(p + 4, true) >> 8;
		const flags = view.getUint16(p + 8, true);
		const method = view.getUint16(p + 10, true);
		const compressedSize = view.getUint32(p + 20, true);
		const size = view.getUint32(p + 24, true);
		const nameLength = view.getUint16(p + 28, true);
		const extraLength = view.getUint16(p + 30, true);
		const commentLength = view.getUint16(p + 32, true);
		const external = view.getUint32(p + 38, true);
		const offset = view.getUint32(p + 42, true);
		const path = decoder.decode(data.subarray(p + 46, p + 46 + nameLength));
		p += 46 + nameLength + extraLength + commentLength;
		if (path.endsWith('/')) {
			continue;
		}
		if (flags & 1) {
			throw new Error(`Encrypted zip entry: ${path}`);
		}
		if (method !== 0 && method !== 8) {
			throw new Error(`Unsupported compression method ${method}: ${path}`);
		}
		// Unix (3) and macOS (19) archives keep the file's mode in the high half of the external attributes.
		const unixMode = (madeBy === 3 || madeBy === 19) ? (external >>> 16) & 0o7777 : 0;
		entries.push({
			path,
			mode: unixMode || undefined,
			read: async () => {
				if (view.getUint32(offset, true) !== 0x04034b50) {
					throw new Error(`Corrupt zip archive: bad local header of ${path}`);
				}
				const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
				const raw = data.subarray(start, start + compressedSize);
				if (method === 0) {
					return raw;
				}
				const stream = new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
				const out = new Uint8Array(await new Response(stream).arrayBuffer());
				if (out.length !== size) {
					throw new Error(`Corrupt zip entry ${path}: ${out.length} bytes, expected ${size}`);
				}
				return out;
			},
		});
	}
	return entries;
}
