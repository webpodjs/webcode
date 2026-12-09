/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The workbench's secrets (sign-in sessions: GitHub's token; extensions' SecretStorage), kept in this origin's IndexedDB
// so that they last over reloads and a restarted browser: without a secretStorageProvider, VS Code for the Web keeps
// them in memory only. Each value is encrypted (AES-GCM) with a key of this origin's that cannot be exported, kept in
// the same database: what is on disk is no plain token. A script of this origin could still use the key; the pods'
// code runs on the execution origin, another site, and cannot open this database.

const DB = "webcode-secrets";
const SECRETS = "secrets";
const KEYS = "keys";

function request<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

function open(): Promise<IDBDatabase> {
	const r = indexedDB.open(DB, 1);
	r.onupgradeneeded = () => {
		r.result.createObjectStore(SECRETS);
		r.result.createObjectStore(KEYS);
	};
	return request(r);
}

async function store(db: IDBDatabase, name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
	return db.transaction(name, mode).objectStore(name);
}

/** The origin's key: made on first use, not extractable (IndexedDB keeps the CryptoKey itself). */
async function cryptoKey(db: IDBDatabase): Promise<CryptoKey> {
	const found = await request((await store(db, KEYS, "readonly")).get("aes"));
	if (found) return found as CryptoKey;
	const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
	// Another tab may have made one meanwhile: the first one stays.
	const keys = await store(db, KEYS, "readwrite");
	const again = await request(keys.get("aes"));
	if (again) return again as CryptoKey;
	await request(keys.put(key, "aes"));
	return key;
}

interface Sealed { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }

export interface SecretStorageProvider {
	readonly type: "persisted";
	get(key: string): Promise<string | undefined>;
	set(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
	keys(): Promise<string[]>;
}

export function secretStorageProvider(): SecretStorageProvider {
	let ready: Promise<{ db: IDBDatabase; key: CryptoKey }> | undefined;
	const init = () => (ready ??= open().then(async (db) => ({ db, key: await cryptoKey(db) })));
	return {
		type: "persisted",
		async get(name) {
			const { db, key } = await init();
			const sealed = (await request((await store(db, SECRETS, "readonly")).get(name))) as Sealed | undefined;
			if (!sealed) return undefined;
			try {
				return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data));
			} catch {
				// Sealed with a key that is gone (the site's data partly cleared): as if there were none.
				return undefined;
			}
		},
		async set(name, value) {
			const { db, key } = await init();
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
			await request((await store(db, SECRETS, "readwrite")).put({ iv, data } satisfies Sealed, name));
		},
		async delete(name) {
			const { db } = await init();
			await request((await store(db, SECRETS, "readwrite")).delete(name));
		},
		async keys() {
			const { db } = await init();
			return (await request((await store(db, SECRETS, "readonly")).getAllKeys())).map(String);
		},
	};
}
