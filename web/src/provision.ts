/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// What a site gives WebCode besides its pod (docs/embedding.md, "What a site gives"): settings, a profile, extensions to
// install into the pod. The embed's SDK gives it with `config.apply` before the embed starts (embed.ts), the attach page's
// opener with its pod (attach.ts). It comes from another site's page: checked here, and what it may not set left out.

/**
 * What this WebCode takes from a site, as its pages' ready messages say (the SDK checks a site's options against it):
 * the same names as WebDSH's embed. The attach page adds `partition` where the deployment has sites' partitions.
 */
export const FEATURES: readonly string[] = ["pod.attach", "github", "config.settings", "config.profile", "config.extensions"];

/** An extension to install into the pod: a gallery id (`publisher.name`, a version or not), or a VSIX's bytes. */
export type ExtensionSpec = { readonly id: string; readonly version?: string; readonly preRelease?: boolean } | { readonly vsix: Uint8Array; readonly name: string };

/** A site's settings, profile and extensions, as checked. */
export interface Provision {
	/** The workbench's default settings (the user's own in that storage still win). */
	readonly settings?: Readonly<Record<string, unknown>>;
	/** A VS Code profile (an exported `.code-profile`'s JSON), the workbench's `profile` option. */
	readonly profile?: { readonly name: string; readonly contents: string };
	readonly extensions?: readonly ExtensionSpec[];
}

/** What a site may give, at most. */
export const PROVISION_LIMITS = { settingsBytes: 64 * 1024, profileBytes: 1024 * 1024, extensions: 20, vsixBytes: 50 * 1024 * 1024 } as const;

/**
 * Settings a site may not set: Workspace Trust's (the user's choice of what runs, in the site's project too), and
 * what says whose pod the window is on (the attach page's `window.title`, attach.ts).
 */
export function deniedSetting(key: string): boolean {
	return key.startsWith("security.") || key === "window.title";
}

/** A gallery id: `publisher.name`, letters, digits, `-` and `_`. */
const EXTENSION_ID = /^[a-z0-9][a-z0-9-_]*\.[a-z0-9][a-z0-9-_]*$/i;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * The provision of a message (`config.apply`'s params, the attach message): what is well-formed of it, with the
 * reasons the rest was left out (for the console). Throws an error of code `EINVAL` when it is too large.
 */
export function parseProvision(data: unknown): { provision: Provision; dropped: string[] } {
	const dropped: string[] = [];
	if (!data || typeof data !== "object") return { provision: {}, dropped };
	const { settings, profile, extensions } = data as Record<string, unknown>;
	const out: { settings?: Record<string, unknown>; profile?: { name: string; contents: string }; extensions?: ExtensionSpec[] } = {};
	if (settings !== undefined) {
		if (!settings || typeof settings !== "object" || Array.isArray(settings)) dropped.push("settings: not an object");
		else {
			const text = JSON.stringify(settings);
			if (text.length > PROVISION_LIMITS.settingsBytes) throw invalid("settings: more than " + PROVISION_LIMITS.settingsBytes + " bytes");
			const kept: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
				if (deniedSetting(key)) dropped.push("settings: " + key + " may not be set");
				else kept[key] = value;
			}
			out.settings = kept;
		}
	}
	if (profile !== undefined) {
		const p = profile as { name?: unknown; contents?: unknown } | null;
		const contents = typeof p?.contents === "string" ? p.contents : p?.contents && typeof p.contents === "object" ? JSON.stringify(p.contents) : undefined;
		if (contents === undefined) dropped.push("profile: no contents");
		else {
			if (contents.length > PROVISION_LIMITS.profileBytes) throw invalid("profile: more than " + PROVISION_LIMITS.profileBytes + " bytes");
			try {
				JSON.parse(contents);
				const name = typeof p?.name === "string" && p.name.trim() ? p.name.trim().slice(0, 100) : "Site";
				out.profile = { name, contents };
			} catch {
				dropped.push("profile: its contents are not JSON");
			}
		}
	}
	if (extensions !== undefined) {
		if (!Array.isArray(extensions)) dropped.push("extensions: not a list");
		else {
			if (extensions.length > PROVISION_LIMITS.extensions) throw invalid("extensions: more than " + PROVISION_LIMITS.extensions);
			const specs: ExtensionSpec[] = [];
			for (const [i, e] of extensions.entries()) {
				const spec = extensionSpec(e, i);
				if (typeof spec === "string") dropped.push("extensions[" + i + "]: " + spec);
				else specs.push(spec);
			}
			out.extensions = specs;
		}
	}
	return { provision: out, dropped };
}

function extensionSpec(e: unknown, i: number): ExtensionSpec | string {
	if (typeof e === "string") return extensionSpec({ id: e }, i);
	if (!e || typeof e !== "object") return "not an extension";
	const { id, version, preRelease, vsix } = e as Record<string, unknown>;
	if (vsix !== undefined) {
		if (!(vsix instanceof Uint8Array)) return "vsix: not bytes";
		if (vsix.byteLength > PROVISION_LIMITS.vsixBytes) throw invalid("extensions[" + i + "]: a VSIX of more than " + PROVISION_LIMITS.vsixBytes + " bytes");
		return { vsix, name: "extension-" + i + ".vsix" };
	}
	if (typeof id !== "string") return "no id";
	// (id@version, as VS Code's command takes it)
	const [name, at] = id.split("@");
	if (!EXTENSION_ID.test(name)) return "not a gallery id: " + id;
	const v = typeof version === "string" ? version : at;
	if (v !== undefined && !VERSION.test(v)) return "not a version: " + v;
	return { id: name.toLowerCase(), ...(v ? { version: v } : {}), ...(preRelease === true ? { preRelease: true } : {}) };
}

function invalid(message: string): Error {
	return Object.assign(new Error(message), { code: "EINVAL" });
}

/** Whether installing these needs the extension gallery (an embed has none otherwise: main.ts). */
export function needsGallery(provision: Provision | undefined): boolean {
	return !!provision?.extensions?.some((e) => "id" in e);
}

/** The ids of the extensions listed in the pod's `extensions.json` (the server's format: `[{ identifier: { id } }]`). */
export function installedIds(extensionsJson: string | undefined): Set<string> {
	const ids = new Set<string>();
	try {
		const list = JSON.parse(extensionsJson ?? "[]") as { identifier?: { id?: unknown } }[];
		for (const e of Array.isArray(list) ? list : []) if (typeof e?.identifier?.id === "string") ids.add(e.identifier.id.toLowerCase());
	} catch {
		// none
	}
	return ids;
}

/** The pod's extensions folder (the server's data folder's, `~/.webcode/extensions`: docs/extensions.md). */
export const POD_EXTENSIONS = "/root/.webcode/extensions";

/** What the page does to install a provision's extensions: runs the workbench's install command for each one missing. */
export async function installExtensions(
	extensions: readonly ExtensionSpec[],
	pod: { fs: { readFile(path: string, encoding: "utf8"): Promise<string>; writeFile(path: string, data: Uint8Array): Promise<void>; mkdir(path: string, options: { recursive: boolean }): Promise<unknown> } },
	install: (idOrVsixPath: string, options: { installPreReleaseVersion?: boolean; vsix: boolean }) => Promise<unknown>,
): Promise<{ installed: string[]; failed: { what: string; error: string }[] }> {
	const have = installedIds(await pod.fs.readFile(POD_EXTENSIONS + "/extensions.json", "utf8").catch(() => undefined));
	// The VSIXs installed already (their SHA-256): a VSIX has no id until it is unpacked.
	const marker = POD_EXTENSIONS + "/.site-vsix.json";
	const done = new Set<string>(await pod.fs.readFile(marker, "utf8").then((text) => JSON.parse(text) as string[], () => []));
	const doneBefore = done.size;
	const installed: string[] = [];
	const failed: { what: string; error: string }[] = [];
	for (const e of extensions) {
		const what = "id" in e ? e.id + (e.version ? "@" + e.version : "") : e.name;
		try {
			if ("id" in e) {
				if (have.has(e.id)) continue;
				await install(what, { vsix: false, ...(e.preRelease ? { installPreReleaseVersion: true } : {}) });
			} else {
				const digest = await sha256(e.vsix);
				if (done.has(digest)) continue;
				const dir = "/tmp/webcode-extensions";
				await pod.fs.mkdir(dir, { recursive: true });
				await pod.fs.writeFile(dir + "/" + e.name, e.vsix);
				await install(dir + "/" + e.name, { vsix: true });
				done.add(digest);
			}
			installed.push(what);
		} catch (error) {
			failed.push({ what, error: String((error as Error)?.message ?? error) });
		}
	}
	if (done.size !== doneBefore) await pod.fs.writeFile(marker, new TextEncoder().encode(JSON.stringify([...done]))).catch(() => {});
	return { installed, failed };
}

async function sha256(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
