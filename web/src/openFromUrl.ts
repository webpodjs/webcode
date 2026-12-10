/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Opening a project from the page's URL: ?repo=<git repository> (?ref=) clones it into the pod's workspace, ?template=<name>
// creates a project from a template; the workbench opens its folder (the workbench's side does the work:
// src/vs/workbench/contrib/webcode/browser/webcodeOpenFromUrl.ts). Both are one-shot: the page's URL becomes the
// folder's (?folder=), so a reload opens the folder as it is. Like every folder, it opens in Restricted Mode until the
// user trusts it (docs/workspace-trust.md).

/** What the workbench does: `options.webcode.openFromUrl`. A project of files the page has written already (`files`). */
export type OpenFromUrl =
	| { kind: "repo"; url: string; host: string; owner: string; name: string; ref?: string; path?: string; dir: string; folder: string }
	| { kind: "template"; template: string; name: string; dir: string; folder: string }
	| { kind: "files"; name: string; dir: string; folder: string };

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

/**
 * A project of files that a page gave (the embed's SDK, a handoff: projectFiles.ts), in `<workspace>/<name>`, or
 * `<name>-<suffix>` beside the user's other folders.
 */
export function filesProject(name: string, workspaceRoot: string, suffix?: string): OpenFromUrl & { kind: "files" } {
	const dir = workspaceRoot + "/" + name + (suffix ? "-" + suffix : "");
	return { kind: "files", name, dir, folder: dir };
}

/** The page's URL once the project is asked for: its folder's, without ?repo, ?ref, ?template, ?name, ?files and ?import. */
export function urlWithFolder(current: URL, folder: string): string {
	const url = new URL(current.href);
	for (const key of ["repo", "ref", "template", "name", "files", "import"]) url.searchParams.delete(key);
	url.searchParams.set("folder", folder);
	return url.href;
}
