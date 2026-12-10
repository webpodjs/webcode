/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// A project of files handed to the app's page by another site (the SDK's open(), the embed's Open in WebCode): kept in
// the app origin's IndexedDB by the handoff page (handoff.ts) for the page it becomes (?import=<id>), which takes it
// once. One older than ten minutes is not taken.
import type { ProjectFiles } from "./projectFiles";

const DB = "webcode-handoff";
const STORE = "projects";
const MAX_AGE = 10 * 60 * 1000;

interface Handoff {
	readonly id: string;
	readonly time: number;
	readonly name: string;
	readonly files: ProjectFiles;
}

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function done(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = tx.onabort = () => reject(tx.error);
	});
}

/** Keeps the project; resolves to its id. Projects left there too long go. */
export async function storeHandoff(project: { name: string; files: ProjectFiles }): Promise<string> {
	const db = await open();
	const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
	const tx = db.transaction(STORE, "readwrite");
	const store = tx.objectStore(STORE);
	store.openCursor().onsuccess = (e) => {
		const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
		if (!cursor) return;
		if (Date.now() - (cursor.value as Handoff).time > MAX_AGE) cursor.delete();
		cursor.continue();
	};
	store.put({ id, time: Date.now(), name: project.name, files: project.files } satisfies Handoff);
	await done(tx);
	db.close();
	return id;
}

/** The project of `id`, taken out (once). */
export async function takeHandoff(id: string): Promise<{ name: string; files: ProjectFiles } | undefined> {
	const db = await open();
	const tx = db.transaction(STORE, "readwrite");
	const store = tx.objectStore(STORE);
	const request = store.get(id);
	store.delete(id);
	await done(tx);
	db.close();
	const handoff = request.result as Handoff | undefined;
	return handoff && Date.now() - handoff.time <= MAX_AGE ? { name: handoff.name, files: handoff.files } : undefined;
}
