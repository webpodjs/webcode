/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// WebCode's move to its own host (VITE_WEBCODE_MIGRATE_FROM: its former origin, https://webpod.top): what that origin
// kept (the workbench's state and settings in IndexedDB, the sign-in sessions and extensions' secrets, localStorage)
// comes over on the first visit here, before the workbench opens any of it. The former host's migration page
// (deploy/app/src/migrate.js), framed hidden, reads it there: the same site, so the frame has that origin's own
// storage; but WebKit keys a frame's IndexedDB by the top-level origin, so there only localStorage comes over and the
// page says what did not. Messages go to and come from that origin and that frame only; the secrets are only in those messages and
// this page's memory until the secret storage seals them again (secrets.ts), never in a URL or a log. What this origin
// has already is kept. Pods are not moved: they are the execution origin's, the same for both hosts.
import { displayLocale } from "./languages";
import { secretStorageProvider } from "./secrets";

/** This origin's mark: the move is done (or failed, and was reported once). */
export const MIGRATION_KEY = "webcode.migratedFrom";
const WAIT_MS = 8000;

/** WebKit (Safari, every browser on iOS): a frame's IndexedDB is keyed by the top-level origin, not the former one's. */
const webkit = () => !("userAgentData" in navigator) && /AppleWebKit\//.test(navigator.userAgent);

interface StoreDump { name: string; keyPath: string | string[] | null; autoIncrement: boolean; indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]; keys: IDBValidKey[]; values: unknown[] }
interface DatabaseDump { name: string; version: number; stores: StoreDump[] }
/** What the migration page sends. */
export interface AppData { databases: DatabaseDump[]; secrets: [string, string][]; localStorage: [string, string | null][] }

const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** Writes a database this origin does not have, as it was there: its version, stores, indexes and records. */
async function restoreDatabase(d: DatabaseDump): Promise<void> {
	const open = indexedDB.open(d.name, d.version);
	open.onupgradeneeded = () => {
		for (const s of d.stores) {
			const store = open.result.createObjectStore(s.name, { keyPath: s.keyPath ?? undefined, autoIncrement: s.autoIncrement });
			for (const i of s.indexes) store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
		}
	};
	const db = await req(open);
	try {
		const names = d.stores.map((s) => s.name);
		if (!names.length) return;
		const t = db.transaction(names, "readwrite");
		const done = new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });
		for (const s of d.stores) {
			const store = t.objectStore(s.name);
			s.values.forEach((v, i) => { if (s.keyPath === null) store.put(v, s.keys[i]); else store.put(v); });
		}
		await done;
	} finally {
		db.close();
	}
}

/** Takes the former origin's data: databases and entries this origin does not have yet. */
export async function restoreAppData(data: AppData): Promise<void> {
	const have = new Set((await indexedDB.databases()).map((d) => d.name));
	for (const d of data.databases) if (!have.has(d.name)) await restoreDatabase(d);
	if (data.secrets.length) {
		const secrets = secretStorageProvider();
		const known = new Set(await secrets.keys());
		for (const [k, v] of data.secrets) if (!known.has(k)) await secrets.set(k, v);
	}
	for (const [k, v] of data.localStorage) if (v !== null && localStorage.getItem(k) === null) localStorage.setItem(k, v);
}

/**
 * On the first visit (no MIGRATION_KEY), the former origin's data (from: its origin; none: nothing to do). Resolves
 * once it is here, or the former origin has none or has already given it, or after a failure, which the page says once.
 */
export async function migrateAppData(from: string | undefined): Promise<void> {
	if (!from || localStorage.getItem(MIGRATION_KEY) !== null) return;
	const origin = new URL(from).origin;
	if (origin === location.origin || !indexedDB.databases) return;
	const databases = !webkit();
	const frame = document.createElement("iframe");
	frame.hidden = true;
	frame.setAttribute("aria-hidden", "true");
	frame.src = origin + "/_migrate.html";
	const outcome = await new Promise<string>((resolve) => {
		const timer = setTimeout(() => finish("timed out"), WAIT_MS);
		function finish(result: string) {
			clearTimeout(timer);
			removeEventListener("message", onMessage);
			resolve(result);
		}
		async function onMessage(e: MessageEvent) {
			if (e.origin !== origin || e.source !== frame.contentWindow || typeof e.data?.type !== "string") return;
			const post = (type: string, more?: object) => frame.contentWindow?.postMessage({ type, ...more }, origin);
			if (e.data.type === "webcode-migrate:ready") post("webcode-migrate:get", { databases });
			else if (e.data.type === "webcode-migrate:data") {
				if (e.data.migrated) return finish("done");
				if (e.data.error) return finish(String(e.data.error));
				try {
					await restoreAppData(e.data.data as AppData);
				} catch (err) {
					return finish((err as Error)?.name ?? "Error");
				}
				post("webcode-migrate:done");
			} else if (e.data.type === "webcode-migrate:marked") finish("done");
		}
		addEventListener("message", onMessage);
		document.body.append(frame);
	});
	frame.remove();
	localStorage.setItem(MIGRATION_KEY, JSON.stringify({ from: origin, outcome: outcome === "done" ? "done" : "failed", at: new Date().toISOString() }));
	if (outcome !== "done") console.warn("[webcode] the settings and sign-ins of " + origin + " did not come over: " + outcome);
	if (outcome !== "done" || !databases) showMigrationNotice(origin, outcome === "done" ? "partial" : "failed");
}

const MESSAGES = {
	partial: {
		en: "WebCode has moved here from {0}. In this browser its settings and sign-ins there cannot come over: if you used WebCode there, sign in to GitHub again and enter any secrets again. Your pods and their files are here.",
		"zh-cn": "WebCode 已从 {0} 迁移到这里。在这个浏览器中，那里的设置和登录信息无法迁移：如果你之前在那里用过 WebCode，请重新登录 GitHub 并重新填写密钥。你的 pod 和其中的文件都在这里。",
		"zh-tw": "WebCode 已從 {0} 遷移到這裡。在這個瀏覽器中，那裡的設定和登入資訊無法遷移：如果你之前在那裡用過 WebCode，請重新登入 GitHub 並重新填寫金鑰。你的 pod 和其中的檔案都在這裡。",
	},
	failed: {
		en: "WebCode has moved here from {0}, but your settings and sign-ins there could not be brought over. Sign in to GitHub again and enter any secrets again; your pods and their files are here.",
		"zh-cn": "WebCode 已从 {0} 迁移到这里，但那里的设置和登录信息未能迁移过来。请重新登录 GitHub 并重新填写密钥；你的 pod 和其中的文件都在这里。",
		"zh-tw": "WebCode 已從 {0} 遷移到這裡，但那裡的設定和登入資訊未能遷移過來。請重新登入 GitHub 並重新填寫金鑰；你的 pod 和其中的檔案都在這裡。",
	},
	close: { en: "Close", "zh-cn": "关闭", "zh-tw": "關閉" },
};

function showMigrationNotice(origin: string, kind: "partial" | "failed"): void {
	const locale = displayLocale();
	const l = locale === "zh-cn" || locale === "zh-tw" ? locale : "en";
	const bar = document.createElement("div");
	bar.setAttribute("role", "alert");
	bar.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483000;display:flex;gap:12px;align-items:center;max-width:calc(100vw - 32px);padding:10px 14px;border-radius:8px;background:#252526;color:#ccc;box-shadow:0 4px 16px rgb(0 0 0 / 40%);font:13px/1.5 system-ui,sans-serif";
	const text = document.createElement("span");
	text.textContent = MESSAGES[kind][l].replace("{0}", new URL(origin).host);
	const close = document.createElement("button");
	close.type = "button";
	close.textContent = MESSAGES.close[l];
	close.style.cssText = "padding:4px 10px;border:1px solid #555;border-radius:4px;background:#0e639c;color:#fff;font:inherit;cursor:pointer";
	close.onclick = () => bar.remove();
	bar.append(text, close);
	document.body.append(bar);
}
