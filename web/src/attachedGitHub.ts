/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A GitHub sign-in from the page that opened the attach page (attach.ts; the SDK's openOnPod(project, pod, { github })):
// the account that page signed in to, given to the workbench as the GitHub authentication extension's session, so that
// the GitHub extension (its git credentials, Publish to GitHub, ...) and the Accounts menu have it. Kept in memory only:
// in this page's secrets (main.ts), not in WebCode's stored ones (secrets.ts), which the attach page does not use. Signing
// out in WebCode drops it until the tab loads again; the opener's account stays the opener's.

/** A GitHub sign-in, as the SDK passes it (openOnPod's `github`). */
export interface GitHubSession {
	readonly accessToken: string;
	/** The token's scopes. The GitHub extension uses a session only if they are the ones it asks for. */
	readonly scopes: readonly string[];
	readonly account: { readonly id: string; readonly label: string };
}

/** The session in the attach message, if it is one (it comes from another page: checked). */
export function parseGitHubSession(data: unknown): GitHubSession | undefined {
	if (!data || typeof data !== "object") return undefined;
	const { accessToken, scopes, account } = data as Record<string, unknown>;
	// (as WebDSH's embed checks it: a GitHub user's numeric id, a token without white space (it goes into git's credential
	// answers, a line each) and a label of a sensible length, scopes of up to 100 characters)
	if (typeof accessToken !== "string" || !accessToken || accessToken.length > 4096 || /\s/.test(accessToken)) return undefined;
	if (!Array.isArray(scopes) || scopes.length > 32 || !scopes.every((s) => typeof s === "string" && s.length > 0 && s.length <= 100)) return undefined;
	if (!account || typeof account !== "object") return undefined;
	const { id, label } = account as Record<string, unknown>;
	if ((typeof id !== "string" && typeof id !== "number") || !/^\d{1,20}$/.test(String(id)) || typeof label !== "string" || !label || label.length > 100) return undefined;
	return { accessToken, scopes: [...scopes], account: { id: String(id), label } };
}

/** The GitHub authentication extension's secret (its Keychain's `github.auth`), as the workbench keys extensions' secrets. */
export const GITHUB_SESSIONS_KEY = JSON.stringify({ extensionId: "vscode.github-authentication", key: "github.auth" });

/** The workbench's secrets in memory, with the session in them as the GitHub authentication extension stores its sessions. */
export function attachedSecrets(session: GitHubSession): { type: "in-memory"; get(key: string): Promise<string | undefined>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void>; keys(): Promise<string[]> } {
	const secrets = new Map<string, string>();
	secrets.set(GITHUB_SESSIONS_KEY, JSON.stringify([{ id: crypto.randomUUID(), accessToken: session.accessToken, account: { id: session.account.id, label: session.account.label }, scopes: [...session.scopes] }]));
	return {
		type: "in-memory",
		get: async (key) => secrets.get(key),
		set: async (key, value) => void secrets.set(key, value),
		delete: async (key) => void secrets.delete(key),
		keys: async () => [...secrets.keys()],
	};
}
