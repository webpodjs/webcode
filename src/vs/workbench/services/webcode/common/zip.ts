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

/** A file or folder to write into a zip archive: a folder's path ends with `/`. */
export interface IZipInput {
	readonly path: string;
	readonly data?: Uint8Array;
	/** Unix permission bits, kept in the archive (made on Unix). */
	readonly mode?: number;
	/** Milliseconds since the epoch. */
	readonly mtime?: number;
}

let crcTable: Uint32Array | undefined;

function crc32(data: Uint8Array): number {
	if (!crcTable) {
		crcTable = new Uint32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) {
				c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			}
			crcTable[n] = c >>> 0;
		}
	}
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) {
		crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(ms: number | undefined): { time: number; date: number } {
	const d = new Date(ms ?? Date.now());
	const year = Math.max(1980, d.getFullYear());
	return {
		time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
		date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
	};
}

/**
 * A zip archive of the inputs: deflated with the platform's CompressionStream (stored when that does not make it
 * smaller), UTF-8 names, Unix modes; no ZIP64 (up to 4 GiB and 65535 entries).
 */
export async function writeZip(inputs: readonly IZipInput[]): Promise<Uint8Array> {
	if (inputs.length > 0xffff) {
		throw new Error('Too many files for a zip archive without ZIP64');
	}
	const encoder = new TextEncoder();
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const input of inputs) {
		const name = encoder.encode(input.path);
		const isFolder = input.path.endsWith('/');
		const raw = isFolder ? new Uint8Array() : input.data ?? new Uint8Array();
		let method = 0;
		let body = raw;
		if (raw.length) {
			const deflated = new Uint8Array(await new Response(new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
			if (deflated.length < raw.length) {
				method = 8;
				body = deflated;
			}
		}
		if (offset + 30 + name.length + body.length > 0xffffffff) {
			throw new Error('The archive would be larger than 4 GiB');
		}
		const crc = crc32(raw);
		const { time, date } = dosTime(input.mtime);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, method, true);
		local.setUint16(10, time, true);
		local.setUint16(12, date, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, body.length, true);
		local.setUint32(22, raw.length, true);
		local.setUint16(26, name.length, true);
		parts.push(new Uint8Array(local.buffer), name, body);

		const mode = (isFolder ? 0o040000 : 0o100000) | (input.mode ?? (isFolder ? 0o755 : 0o644));
		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		entry.setUint16(4, (3 << 8) | 20, true); // made on Unix
		entry.setUint16(6, 20, true);
		entry.setUint16(8, 0x0800, true);
		entry.setUint16(10, method, true);
		entry.setUint16(12, time, true);
		entry.setUint16(14, date, true);
		entry.setUint32(16, crc, true);
		entry.setUint32(20, body.length, true);
		entry.setUint32(24, raw.length, true);
		entry.setUint16(28, name.length, true);
		entry.setUint32(38, ((mode << 16) | (isFolder ? 0x10 : 0)) >>> 0, true);
		entry.setUint32(42, offset, true);
		central.push(new Uint8Array(entry.buffer), name);
		offset += 30 + name.length + body.length;
	}
	const centralSize = central.reduce((n, c) => n + c.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, inputs.length, true);
	end.setUint16(10, inputs.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	const all = [...parts, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
	let at = 0;
	for (const c of all) {
		out.set(c, at);
		at += c.length;
	}
	return out;
}

/**
 * A path of an archive or a dropped folder as one below a folder, or undefined when it would leave it (absolute,
 * `..`) or names nothing.
 */
export function safeRelativePath(path: string): string | undefined {
	const parts = path.replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
	if (!parts.length || parts.some(p => p === '..') || path.startsWith('/')) {
		return undefined;
	}
	return parts.join('/');
}
