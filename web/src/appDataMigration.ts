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

/** This origin's mark: the move is done (or partly, or failed ATTEMPTS times; the page said so once). */
export const MIGRATION_KEY = "webcode.migratedFrom";
/** The tries in all (one per visit) before the page gives up and says so. */
const ATTEMPTS = 3;
const ATTEMPTS_KEY = "webcode.migrationAttempts";
/** How long the frame has to answer, and then to send its data. */
const READY_MS = 8000;
const DATA_MS = 120_000;

/** WebKit (Safari, every browser on iOS): a frame's IndexedDB is keyed by the top-level origin, not the former one's. */
const webkit = () => !("userAgentData" in navigator) && /AppleWebKit\//.test(navigator.userAgent);

interface StoreDump { name: string; keyPath: string | string[] | null; autoIncrement: boolean; indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]; keys: IDBValidKey[]; values: unknown[] }
interface DatabaseDump { name: string; version: number; stores: StoreDump[] }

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

/** What the former origin keeps besides its databases, which come one by one (restoreDatabase). */
export interface AppData { secrets: [string, string][]; localStorage: [string, string | null][] }

/** Takes the former origin's secrets and localStorage: entries this origin does not have yet. */
export async function restoreAppData(data: AppData): Promise<void> {
	if (data.secrets.length) {
		const secrets = secretStorageProvider();
		const known = new Set(await secrets.keys());
		for (const [k, v] of data.secrets) if (!known.has(k)) await secrets.set(k, v);
	}
	for (const [k, v] of data.localStorage) if (v !== null && localStorage.getItem(k) === null) localStorage.setItem(k, v);
}

/**
 * On the first visit (no MIGRATION_KEY), the former origin's data (from: its origin; none: nothing to do). Resolves
 * once it is here, or the former origin has none or has already given it, or after a failure: the next visits try
 * again, up to ATTEMPTS in all, and the page says so after the last.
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
		// The frame answers at once; its data, maybe tens of MB of the workbench's state, can take a while longer.
		let timer = setTimeout(() => finish("timed out"), READY_MS);
		let have: Promise<Set<string | undefined>> | undefined;
		let restored: Promise<void> = Promise.resolve();
		let skipped: string[] = [];
		function finish(result: string) {
			clearTimeout(timer);
			removeEventListener("message", onMessage);
			resolve(result);
		}
		async function onMessage(e: MessageEvent) {
			if (e.origin !== origin || e.source !== frame.contentWindow || typeof e.data?.type !== "string") return;
			const post = (type: string, more?: object) => frame.contentWindow?.postMessage({ type, ...more }, origin);
			if (e.data.type === "webcode-migrate:ready") {
				clearTimeout(timer);
				timer = setTimeout(() => finish("timed out"), DATA_MS);
				post("webcode-migrate:get", { databases });
			} else if (e.data.type === "webcode-migrate:database") {
				// (one at a time, in order; one that fails is left out, as one the frame could not send)
				const d = e.data.database as DatabaseDump;
				restored = restored.then(async () => {
					have ??= indexedDB.databases().then((list) => new Set(list.map((x) => x.name)));
					if (!(await have).has(d.name)) await restoreDatabase(d);
				}).catch(() => { skipped.push(d.name); });
			} else if (e.data.type === "webcode-migrate:data") {
				if (e.data.migrated) return finish("done");
				if (e.data.error) return finish(String(e.data.error));
				skipped = skipped.concat(Array.isArray(e.data.skipped) ? e.data.skipped.map(String) : []);
				try {
					await restored;
					await restoreAppData(e.data.data as AppData);
				} catch (err) {
					return finish((err as Error)?.name ?? "Error");
				}
				post("webcode-migrate:done");
			} else if (e.data.type === "webcode-migrate:marked") finish(skipped.length ? "partial: " + skipped.join(", ") : "done");
		}
		addEventListener("message", onMessage);
		document.body.append(frame);
	});
	frame.remove();
	const moved = outcome === "done" || outcome.startsWith("partial");
	if (!moved) console.warn("[webcode] the settings and sign-ins of " + origin + " did not come over: " + outcome);
	else if (outcome !== "done") console.warn("[webcode] of the data of " + origin + ", these databases did not come over: " + outcome.slice(9));
	const attempts = Number(localStorage.getItem(ATTEMPTS_KEY) ?? 0) + 1;
	if (!moved && attempts < ATTEMPTS) {
		localStorage.setItem(ATTEMPTS_KEY, String(attempts));
		return;
	}
	localStorage.removeItem(ATTEMPTS_KEY);
	localStorage.setItem(MIGRATION_KEY, JSON.stringify({ from: origin, outcome: outcome === "done" ? "done" : moved ? "partial" : "failed", at: new Date().toISOString() }));
	if (!moved) showMigrationNotice(origin, "failed");
	else if (!databases) showMigrationNotice(origin, "partial");
	else if (outcome !== "done") showMigrationNotice(origin, "some");
}

const MESSAGES = {
	partial: {
		en: "WebCode has moved here from {0}. In this browser its settings and sign-ins there cannot come over: if you used WebCode there, sign in to GitHub again and enter any secrets again. Your pods and their files are here.",
		"zh-cn": "WebCode 已从 {0} 迁移到这里。在这个浏览器中，那里的设置和登录信息无法迁移：如果你之前在那里用过 WebCode，请重新登录 GitHub 并重新填写密钥。你的 pod 和其中的文件都在这里。",
		"zh-tw": "WebCode 已從 {0} 遷移到這裡。在這個瀏覽器中，那裡的設定和登入資訊無法遷移：如果你之前在那裡用過 WebCode，請重新登入 GitHub 並重新填寫金鑰。你的 pod 和其中的檔案都在這裡。",
	},
	some: {
		en: "WebCode has moved here from {0}. Some of its data there could not come over: if a setting or a sign-in is missing, set it again here. Your pods and their files are here.",
		"zh-cn": "WebCode 已从 {0} 迁移到这里。那里的部分数据未能迁移：如果缺少某项设置或登录信息，请在这里重新设置。你的 pod 和其中的文件都在这里。",
		"zh-tw": "WebCode 已從 {0} 遷移到這裡。那裡的部分資料未能遷移：如果缺少某項設定或登入資訊，請在這裡重新設定。你的 pod 和其中的檔案都在這裡。",
	},
	failed: {
		en: "WebCode has moved here from {0}, but your settings and sign-ins there could not be brought over. Sign in to GitHub again and enter any secrets again; your pods and their files are here.",
		"zh-cn": "WebCode 已从 {0} 迁移到这里，但那里的设置和登录信息未能迁移过来。请重新登录 GitHub 并重新填写密钥；你的 pod 和其中的文件都在这里。",
		"zh-tw": "WebCode 已從 {0} 遷移到這裡，但那裡的設定和登入資訊未能遷移過來。請重新登入 GitHub 並重新填寫金鑰；你的 pod 和其中的檔案都在這裡。",
	},
	close: { en: "Close", "zh-cn": "关闭", "zh-tw": "關閉" },
};

function showMigrationNotice(origin: string, kind: "partial" | "some" | "failed"): void {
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
