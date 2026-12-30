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

/** Workspace Trust's neighbours: what lets code run in Restricted Mode, or elsewhere than in the pod. */
const TRUST_SETTINGS = new Set(["extensions.supportUntrustedWorkspaces", "extensions.supportVirtualWorkspaces", "task.allowAutomaticTasks", "remote.extensionKind"]);

/**
 * Settings a site may not set: Workspace Trust's and its neighbours' (the user's choice of what runs, in the site's
 * project too), and what says whose pod the window is on (the attach page's `window.title`, attach.ts).
 */
export function deniedSetting(key: string): boolean {
	return ["security", ...TRUST_SETTINGS, "window.title"].some((denied) => key === denied || key.startsWith(denied + "."));
}

/** Whether a denied setting is below `path` (`window`, `extensions`: an object there may hold one). */
function holdsDenied(path: string): boolean {
	return [...TRUST_SETTINGS, "window.title"].some((key) => key.startsWith(path + "."));
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * `settings` without what a site may not set, also in its language sections (`"[python]": { ... }`) and as nested
 * objects (`{ "security": { "workspace": { "trust": { "enabled": false } } } }`, which the workbench reads as the
 * dotted key). Other object values (`files.exclude`'s) are kept as they are. `path`: the dotted key of `settings`.
 */
function allowedSettings(settings: Record<string, unknown>, where: string, dropped: string[], path = ""): Record<string, unknown> {
	const kept: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(settings)) {
		const full = path ? path + "." + key : key;
		if (!path && /^\[.*\]$/.test(key) && isObject(value)) kept[key] = allowedSettings(value, where + key + ".", dropped);
		else if (deniedSetting(full)) dropped.push(where + full + " may not be set");
		else if (holdsDenied(full)) {
			if (isObject(value)) kept[key] = allowedSettings(value, where, dropped, full);
			else dropped.push(where + full + " may not be set");
		}
		else kept[key] = value;
	}
	return kept;
}

/** A gallery id: `publisher.name`, letters, digits, `-` and `_`. */
const EXTENSION_ID = /^[a-z0-9][a-z0-9-_]*\.[a-z0-9][a-z0-9-_]*$/i;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * The provision of a message (`config.apply`'s params, the attach message): what is well-formed of it, with the
 * reasons the rest was left out (for the console). Throws an error of code `EINVAL` when it is too large. `site`:
 * whether the page's storage is the site's (an embed, a site's partition), where the workbench keeps a profile; on
 * WebCode's own origin, the user's, it takes none.
 */
export function parseProvision(data: unknown, { site }: { site: boolean }): { provision: Provision; dropped: string[] } {
	const dropped: string[] = [];
	if (!data || typeof data !== "object") return { provision: {}, dropped };
	const { settings, profile, extensions } = data as Record<string, unknown>;
	const out: { settings?: Record<string, unknown>; profile?: { name: string; contents: string }; extensions?: ExtensionSpec[] } = {};
	if (settings !== undefined) {
		if (!settings || typeof settings !== "object" || Array.isArray(settings)) dropped.push("settings: not an object");
		else {
			const text = JSON.stringify(settings);
			if (text.length > PROVISION_LIMITS.settingsBytes) throw invalid("settings: more than " + PROVISION_LIMITS.settingsBytes + " bytes");
			out.settings = allowedSettings(JSON.parse(text) as Record<string, unknown>, "settings: ", dropped);
		}
	}
	if (profile !== undefined) {
		const p = profile as { name?: unknown; contents?: unknown } | null;
		const contents = typeof p?.contents === "string" ? p.contents : p?.contents && typeof p.contents === "object" ? JSON.stringify(p.contents) : undefined;
		if (contents === undefined) dropped.push("profile: no contents");
		else if (!site) dropped.push("profile: kept among the user's own profiles here: a site's only in its own storage (an embed, its partition)");
		else {
			if (contents.length > PROVISION_LIMITS.profileBytes) throw invalid("profile: more than " + PROVISION_LIMITS.profileBytes + " bytes");
			const kept = profileContents(contents, dropped);
			if (kept !== undefined) {
				const name = typeof p?.name === "string" && p.name.trim() ? p.name.trim().slice(0, 100) : "Site";
				out.profile = { name, contents: kept };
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

/** A profile's resources a site may give: its settings (as `settings`, checked), keybindings, tasks and snippets. */
const PROFILE_RESOURCES = ["settings", "keybindings", "tasks", "snippets"];

/**
 * A `.code-profile`'s JSON (VS Code's profile template: each resource a string of JSON) with what a site may give of
 * it: its settings without the ones it may not set; neither its UI state (`globalState`: the workbench's storage), nor
 * its extensions or MCP servers, which would not go into the pod (a site's extensions are `extensions`). Undefined
 * when it is not one.
 */
function profileContents(contents: string, dropped: string[]): string | undefined {
	let template: Record<string, unknown>;
	try {
		template = JSON.parse(contents);
		if (!template || typeof template !== "object" || Array.isArray(template)) throw new Error();
	} catch {
		dropped.push("profile: its contents are not a profile's JSON");
		return undefined;
	}
	const out: Record<string, unknown> = {};
	if (typeof template.name === "string") out.name = template.name;
	if (typeof template.icon === "string") out.icon = template.icon;
	for (const [key, value] of Object.entries(template)) {
		if (key === "name" || key === "icon") continue;
		if (!PROFILE_RESOURCES.includes(key)) {
			dropped.push("profile: its " + key + " may not be given");
			continue;
		}
		if (typeof value !== "string") {
			dropped.push("profile: its " + key + " is not a resource");
			continue;
		}
		if (key === "keybindings") {
			const kept = profileKeybindings(value, dropped);
			if (kept !== undefined) out.keybindings = kept;
			continue;
		}
		if (key !== "settings") {
			out[key] = value;
			continue;
		}
		// (its settings: {"settings": the settings.json's text}, which has comments)
		try {
			const resource = JSON.parse(value) as { settings?: unknown };
			if (typeof resource?.settings !== "string") throw new Error();
			const settings = parseJsonc(resource.settings);
			if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error();
			out.settings = JSON.stringify({ settings: JSON.stringify(allowedSettings(settings as Record<string, unknown>, "profile: settings: ", dropped), null, "\t") });
		} catch {
			dropped.push("profile: its settings are not a settings.json");
		}
	}
	return JSON.stringify(out);
}

/**
 * A profile's keybindings resource (`{"keybindings": the keybindings.json's text, "platform"}`) without the bindings
 * of Workspace Trust's commands (`workbench.trust.*`), also as another command's arguments (`runCommands`).
 */
function profileKeybindings(value: string, dropped: string[]): string | undefined {
	try {
		const resource = JSON.parse(value) as { keybindings?: unknown; platform?: unknown };
		// (none: the profile has no keybindings.json)
		if (resource?.keybindings === null) return value;
		if (typeof resource?.keybindings !== "string") throw new Error();
		const bindings = parseJsonc(resource.keybindings);
		if (!Array.isArray(bindings)) throw new Error();
		const kept = bindings.filter((binding) => {
			if (!JSON.stringify(binding ?? null).includes("workbench.trust")) return true;
			dropped.push("profile: keybindings: a binding of " + String((binding as { command?: unknown })?.command) + " may not be given");
			return false;
		});
		return JSON.stringify({ ...resource, keybindings: JSON.stringify(kept, null, "\t") });
	} catch {
		dropped.push("profile: its keybindings are not a keybindings.json");
		return undefined;
	}
}

/** JSON with comments and trailing commas (settings.json's), parsed. */
export function parseJsonc(text: string): unknown {
	// Comments out (strings kept as they are), then the commas before a closing bracket.
	const strip = (s: string, outside: (s: string, i: number) => { text: string; next: number } | undefined): string => {
		let out = "";
		for (let i = 0; i < s.length; ) {
			if (s[i] === '"') {
				let j = i + 1;
				while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
				out += s.slice(i, j + 1);
				i = j + 1;
				continue;
			}
			const r = outside(s, i);
			if (r) {
				out += r.text;
				i = r.next;
			} else out += s[i++];
		}
		return out;
	};
	const uncommented = strip(text, (s, i) => {
		if (s.startsWith("//", i)) {
			const end = s.indexOf("\n", i);
			return { text: "\n", next: end < 0 ? s.length : end + 1 };
		}
		if (s.startsWith("/*", i)) {
			const end = s.indexOf("*/", i + 2);
			return { text: " ", next: end < 0 ? s.length : end + 2 };
		}
		return undefined;
	});
	const closing = /\s*[}\]]/y;
	return JSON.parse(strip(uncommented, (s, i) => {
		if (s[i] !== ",") return undefined;
		closing.lastIndex = i + 1;
		return closing.test(s) ? { text: "", next: i + 1 } : undefined;
	}));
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

/**
 * What the page does to install a provision's extensions: runs the workbench's install command for each one missing.
 * `refuse`: why an extension is not installed (its manifest's), if it is not (`siteTabExtension`, on a site's partition).
 */
export async function installExtensions(
	extensions: readonly ExtensionSpec[],
	pod: { fs: { readFile(path: string, encoding: "utf8"): Promise<string>; writeFile(path: string, data: Uint8Array): Promise<void>; mkdir(path: string, options: { recursive: boolean }): Promise<unknown> } },
	install: (idOrVsixPath: string, options: { installPreReleaseVersion?: boolean; vsix: boolean }) => Promise<unknown>,
	refuse?: (e: ExtensionSpec) => Promise<string | undefined>,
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
			if ("id" in e ? have.has(e.id) : done.has(await sha256(e.vsix))) continue;
			const reason = await refuse?.(e);
			if (reason) throw new Error(reason);
			if ("id" in e) {
				await install(what, { vsix: false, ...(e.preRelease ? { installPreReleaseVersion: true } : {}) });
			} else {
				const digest = await sha256(e.vsix);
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

/** A manifest's (package.json's) reason not to install it in WebCode's tab on a site's partition, if any. */
export function siteTabRefusal(manifest: unknown): string | undefined {
	if (!manifest || typeof manifest !== "object") return "no manifest";
	const m = manifest as { browser?: unknown; extensionPack?: unknown; extensionDependencies?: unknown };
	// Code of the site's in the browser (the web worker extension host), beside its pod: not on its partition.
	if (m.browser !== undefined) return "it runs in the browser (a browser entry): on a site's partition a site's extensions run in its pod only";
	// What they would bring is not checked.
	if (Array.isArray(m.extensionPack) && m.extensionPack.length) return "an extension pack: list its extensions instead";
	if (Array.isArray(m.extensionDependencies) && m.extensionDependencies.length) return "it depends on other extensions: list them instead";
	return undefined;
}

/**
 * Why a site's extension is not installed in WebCode's tab on its partition (siteTabRefusal), from its manifest: a
 * VSIX's own, a gallery extension's from the gallery (`gallery`: the page's /_gallery, Open VSX's API), of its version
 * or the latest.
 */
export async function siteTabExtension(e: ExtensionSpec, gallery: string, fetcher: typeof fetch = fetch): Promise<string | undefined> {
	try {
		if ("vsix" in e) {
			const json = await zipEntry(e.vsix, "extension/package.json");
			return json ? siteTabRefusal(JSON.parse(new TextDecoder().decode(json))) : "a VSIX without extension/package.json";
		}
		const [publisher, name] = e.id.split(".");
		const response = await fetcher(gallery + "/api/" + encodeURIComponent(publisher) + "/" + encodeURIComponent(name) + "/" + (e.version ?? "latest") + "/file/package.json");
		if (!response.ok) return "its manifest: " + response.status + " from the gallery";
		return siteTabRefusal(await response.json());
	} catch (error) {
		return "its manifest: " + String((error as Error)?.message ?? error);
	}
}

/** The bytes of the file `name` in a ZIP archive (a VSIX), else undefined: stored or deflated, no ZIP64. */
export async function zipEntry(zip: Uint8Array, name: string): Promise<Uint8Array | undefined> {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	// The end of the central directory: 22 bytes and a comment of up to 64 KiB, at the end.
	let end = -1;
	for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
		if (view.getUint32(i, true) === 0x06054b50) {
			end = i;
			break;
		}
	}
	if (end < 0) throw new Error("not a ZIP archive");
	const entries = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const wanted = new TextEncoder().encode(name);
	for (let n = 0; n < entries; n++) {
		if (at + 46 > zip.length || view.getUint32(at, true) !== 0x02014b50) throw new Error("a broken ZIP archive");
		const method = view.getUint16(at + 10, true);
		const size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLength = view.getUint16(at + 32, true);
		const local = view.getUint32(at + 42, true);
		const entryName = zip.subarray(at + 46, at + 46 + nameLength);
		if (entryName.length === wanted.length && entryName.every((b, i) => b === wanted[i])) {
			if (local + 30 > zip.length || view.getUint32(local, true) !== 0x04034b50) throw new Error("a broken ZIP archive");
			const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
			const data = zip.subarray(start, start + size);
			if (method === 0) return data;
			if (method !== 8) throw new Error("a ZIP entry of method " + method);
			const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
			return new Uint8Array(await new Response(stream).arrayBuffer());
		}
		at += 46 + nameLength + extraLength + commentLength;
	}
	return undefined;
}
