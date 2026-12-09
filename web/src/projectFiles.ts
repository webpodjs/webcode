/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A project of files that a page gives (the embed's SDK, docs/embedding.md; a handoff to the app's page, handoff.ts):
// checked, then written into the pod's folder before the workbench reads it.

/** Paths relative to the project's folder, to their contents. */
export type ProjectFiles = Readonly<Record<string, string | Uint8Array>>;

/** A project's name, its folder's: letters, digits, `.`, `_` and `-`, not `.` or `..`; `project` otherwise. */
export function projectName(name: unknown): string {
	return typeof name === "string" && /^(?!\.\.?$)[\w.-]{1,64}$/.test(name) ? name : "project";
}

/** At most this many files, of this many bytes in all. */
export const MAX_FILES = 10000;
export const MAX_BYTES = 64 << 20;

/**
 * The files, if they are a project's: relative paths without `.`, `..` or empty segments (a leading `/` or `./` is
 * dropped), strings or bytes, within the limits. Throws with what is wrong otherwise.
 */
export function checkFiles(files: unknown): Record<string, string | Uint8Array> {
	if (!files || typeof files !== "object") throw new Error("files: an object of paths to contents");
	const entries = Object.entries(files as Record<string, unknown>);
	if (entries.length > MAX_FILES) throw new Error("files: more than " + MAX_FILES);
	const checked: Record<string, string | Uint8Array> = {};
	let bytes = 0;
	for (const [path, data] of entries) {
		const segments = path.replace(/^\.?\/+/, "").split("/");
		if (!segments.every((s) => s !== "" && s !== "." && s !== "..")) throw new Error("files: not a path in the project: " + path);
		if (typeof data !== "string" && !(data instanceof Uint8Array)) throw new Error("files: " + path + ": not a string or a Uint8Array");
		bytes += typeof data === "string" ? data.length * 3 : data.byteLength;
		if (bytes > MAX_BYTES) throw new Error("files: more than " + (MAX_BYTES >> 20) + " MB");
		checked[segments.join("/")] = data;
	}
	return checked;
}

/** The pod's files, as far as writing a project uses them. */
interface PodFs {
	readdir(path: string): Promise<{ name: string; type: string }[]>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
	writeFile(path: string, data: string | Uint8Array): Promise<void>;
}

/** Writes the files into `folder`, unless it has files already (an earlier visit's, with the user's changes). */
export async function writeProjectFiles(fs: PodFs, folder: string, files: ProjectFiles): Promise<void> {
	if ((await fs.readdir(folder).catch(() => [])).length) return;
	const dirs = new Set<string>();
	for (const path of Object.keys(files)) {
		for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) dirs.add(path.slice(0, i));
	}
	for (const dir of [...dirs].sort()) await fs.mkdir(folder + "/" + dir, { recursive: true });
	const entries = Object.entries(files);
	for (let i = 0; i < entries.length; i += 16) {
		await Promise.all(entries.slice(i, i + 16).map(([path, data]) => fs.writeFile(folder + "/" + path, data)));
	}
}
