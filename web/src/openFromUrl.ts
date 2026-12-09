/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Opening a project from the page's URL: ?repo=<git repository> (?ref=) clones it into the pod's workspace, ?template=<name>
// creates a project from a template; the workbench opens its folder (the workbench's side does the work:
// src/vs/workbench/contrib/webcode/browser/webcodeOpenFromUrl.ts). Both are one-shot: the page's URL becomes the
// folder's (?folder=), so a reload opens the folder as it is. Such folders, and the ones in them, open under Workspace
// Trust whenever they are opened: in Restricted Mode until the user trusts them (the workbench keeps that answer).

/** What the workbench does: `options.webcode.openFromUrl`. */
export type OpenFromUrl =
	| { kind: "repo"; url: string; host: string; owner: string; name: string; ref?: string; path?: string; dir: string; folder: string }
	| { kind: "template"; template: string; name: string; dir: string; folder: string };

/** A name of a folder (an owner, a repository, a project): not `.` or `..`. */
const NAME = /^(?!\.\.?$)[\w.-]+$/;

/** A branch, a tag or a commit, as git takes it on its command line (not an option). */
const REF = /^(?!-)[\w./-]+$/;

/**
 * A repository as the URL gives it: `github.com/owner/name[@ref][/path]`, or a web or clone URL
 * (`https://github.com/owner/name[.git][/tree/<ref>/<path>]`, `/blob/<ref>/<file>`: its folder, GitLab's
 * `/-/tree/<ref>/<path>`). The ref is one segment: one with slashes comes as `?ref=`. `owner/name[@ref]` (and
 * `owner/name/tree/<ref>/<path>`), without a host, is on GitHub.
 */
export function parseRepo(text: string): { url: string; host: string; owner: string; name: string; ref?: string; path?: string } | undefined {
	const withScheme = /^[a-z+]+:\/\//i.test(text.trim());
	let parts = text.trim().replace(/^[a-z+]+:\/\//i, "").replace(/[?#].*$/, "").split("/").filter(Boolean);
	if (!withScheme && parts.length >= 2 && !/[.:]/.test(parts[0]) && (parts.length === 2 || parts[2] === "tree" || parts[2] === "blob")) {
		parts = ["github.com", ...parts];
	}
	if (parts.length < 3) return undefined;
	const [host, owner, repo, ...rest] = parts;
	let [name, ref] = repo.replace(/\.git$/, "").split("@", 2) as [string, string | undefined];
	if (rest[0] === "-") rest.shift();
	let path = rest;
	if ((rest[0] === "tree" || rest[0] === "blob") && rest.length > 1) {
		ref ??= rest[1];
		path = rest.slice(2, rest[0] === "blob" ? -1 : undefined);
	}
	if (!/^[a-z\d][\w.-]*(:\d+)?$/i.test(host) || !NAME.test(owner) || !NAME.test(name) || (ref !== undefined && !REF.test(ref)) || !path.every((p) => NAME.test(p))) return undefined;
	return { url: "https://" + host + "/" + owner + "/" + name + ".git", host, owner, name, ...(ref ? { ref } : {}), ...(path.length ? { path: path.join("/") } : {}) };
}

/** The project the URL asks for, if any (and the URL has no folder of its own). */
export function openFromUrl(params: URLSearchParams, workspaceRoot: string): OpenFromUrl | undefined {
	if (params.has("folder") || params.has("workspace") || params.get("ew") === "true") return undefined;
	const repo = params.get("repo");
	if (repo) {
		const r = parseRepo(repo);
		const ref = params.get("ref") ?? r?.ref;
		if (!r || (ref !== undefined && !REF.test(ref))) {
			console.warn("[webcode] ?repo: not a repository: " + repo + (params.has("ref") ? " ?ref=" + params.get("ref") : ""));
			return undefined;
		}
		const dir = workspaceRoot + "/" + r.name;
		return { kind: "repo", ...r, ...(ref ? { ref } : {}), dir, folder: r.path ? dir + "/" + r.path : dir };
	}
	const template = params.get("template");
	if (template) {
		const name = params.get("name") ?? template;
		if (!NAME.test(template) || !NAME.test(name)) return undefined;
		const dir = workspaceRoot + "/" + name;
		return { kind: "template", template, name, dir, folder: dir };
	}
	return undefined;
}

/** The page's URL once the project is asked for: its folder's, without ?repo, ?ref, ?template and ?name. */
export function urlWithFolder(current: URL, folder: string): string {
	const url = new URL(current.href);
	for (const key of ["repo", "ref", "template", "name"]) url.searchParams.delete(key);
	url.searchParams.set("folder", folder);
	return url.href;
}

/** The folders of each pod that came from a URL (localStorage: pod id to folders). */
const FROM_URL = "webcode.openedFromUrl";

function foldersFromUrl(): Record<string, string[]> {
	try {
		return JSON.parse(localStorage.getItem(FROM_URL) ?? "{}") ?? {};
	} catch {
		return {};
	}
}

/** Remembers that the folder `dir` of the pod `podId` came from a URL. */
export function rememberFromUrl(podId: string, dir: string): void {
	const all = foldersFromUrl();
	if (!(all[podId] ?? []).includes(dir)) {
		all[podId] = [...(all[podId] ?? []), dir];
		localStorage.setItem(FROM_URL, JSON.stringify(all));
	}
}

/** Whether the folder `folder` of the pod `podId` came from a URL, or is in one that did. */
export function isFromUrl(podId: string, folder: string): boolean {
	return (foldersFromUrl()[podId] ?? []).some((dir) => folder === dir || folder.startsWith(dir + "/"));
}
