// WebCode's former host's migration page (/_migrate.html, on MOVED_HOSTS only): WebCode's own page (APP_ORIGIN, the
// same site) frames it on a first visit (web/src/appDataMigration.ts) to take over what the former host's origin kept:
// its IndexedDB databases (the workbench's state and settings, the sign-in sessions and extensions' secrets, decrypted
// here with that origin's key) and its localStorage. A same-site frame has its origin's first-party storage (but
// WebKit's IndexedDB, which it keys by the top-level origin: there the page asks for localStorage only). The page
// answers APP_ORIGIN's frame only (frame-ancestors, and postMessage to that origin only), and only a request from its
// parent of that origin; once that page says it has the data, the former host's origin keeps a mark
// (webcode.migratedTo) and answers "migrated" from then on. Nothing is deleted: a rollback still finds it all.

/** The page's script: `APP` is the origin it answers. */
function script(app) {
  return `"use strict";
const APP = ${JSON.stringify(app)};
const MARK = "webcode.migratedTo";
const SKIP = new Set(["webcode-handoff"]);
const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
function openExisting(name) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name);
    r.onupgradeneeded = () => { r.transaction.abort(); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => (r.error && r.error.name === "AbortError" ? resolve(null) : reject(r.error));
  });
}
async function secrets(db) {
  const out = [];
  if (!db.objectStoreNames.contains("secrets") || !db.objectStoreNames.contains("keys")) return out;
  const t = db.transaction(["secrets", "keys"], "readonly");
  const key = await req(t.objectStore("keys").get("aes"));
  const names = await req(t.objectStore("secrets").getAllKeys());
  const sealed = await req(t.objectStore("secrets").getAll());
  if (!key) return out;
  for (let i = 0; i < names.length; i++) {
    try {
      out.push([String(names[i]), new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed[i].iv }, key, sealed[i].data))]);
    } catch {}
  }
  return out;
}
async function dump(db) {
  const stores = [];
  const names = [...db.objectStoreNames];
  if (!names.length) return { name: db.name, version: db.version, stores };
  const t = db.transaction(names, "readonly");
  for (const name of names) {
    const s = t.objectStore(name);
    const indexes = [...s.indexNames].map((n) => { const i = s.index(n); return { name: n, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry }; });
    stores.push({ name, keyPath: s.keyPath, autoIncrement: s.autoIncrement, indexes, keys: await req(s.getAllKeys()), values: await req(s.getAll()) });
  }
  return { name: db.name, version: db.version, stores };
}
// Each database in a message of its own, as it is read: one that cannot be sent (a value structured clone refuses
// across origins) or read is left out (skipped), not the others.
async function collect(withDatabases) {
  const skipped = [];
  let secretList = [];
  if (withDatabases && !indexedDB.databases) throw new Error("indexedDB.databases() is not supported");
  for (const { name } of withDatabases ? await indexedDB.databases() : []) {
    if (!name || SKIP.has(name)) continue;
    try {
      const db = await openExisting(name);
      if (!db) continue;
      try {
        if (name === "webcode-secrets") secretList = await secrets(db);
        else parent.postMessage({ type: "webcode-migrate:database", database: await dump(db) }, APP);
      } finally { db.close(); }
    } catch { skipped.push(name); }
  }
  const local = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k !== null && k !== MARK && !k.startsWith("vscode-web.url-callbacks[")) local.push([k, localStorage.getItem(k)]);
  }
  return { data: { secrets: secretList, localStorage: local }, skipped };
}
addEventListener("message", async (e) => {
  if (e.origin !== APP || e.source !== parent || !e.data || typeof e.data.type !== "string") return;
  if (e.data.type === "webcode-migrate:get") {
    if (localStorage.getItem(MARK)) return parent.postMessage({ type: "webcode-migrate:data", migrated: true }, APP);
    let message;
    try { message = { type: "webcode-migrate:data", ...(await collect(e.data.databases !== false)) }; } catch (err) { message = { type: "webcode-migrate:data", error: String((err && err.name) || "Error") + ": " + String((err && err.message) || err) }; }
    parent.postMessage(message, APP);
  } else if (e.data.type === "webcode-migrate:done") {
    localStorage.setItem(MARK, JSON.stringify({ to: APP, at: new Date().toISOString() }));
    parent.postMessage({ type: "webcode-migrate:marked" }, APP);
  }
});
if (parent !== window) parent.postMessage({ type: "webcode-migrate:ready" }, APP);
`;
}

/** The page: its script only, which APP_ORIGIN's page may frame. */
export function migratePage(app) {
  return "<!doctype html><meta charset=\"utf-8\"><title>WebCode</title><script>" + script(app) + "</script>\n";
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/**
 * /_migrate.html on a former host (`moved`: MOVED_HOSTS) when `app` (APP_ORIGIN) is set; null otherwise. Isolated as
 * the framing page requires (COEP, and CORP: Chromium refuses "same-site" for a frame of another port of the same host); its one script by its hash; framed by `app` only; not stored.
 */
export async function handleMigrate(req, { app, moved }) {
  const url = new URL(req.url);
  if (url.pathname !== "/_migrate.html" || !app || !moved.includes(url.hostname)) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD" } });
  const origin = new URL(app).origin;
  const html = migratePage(origin);
  const hash = await sha256(script(origin));
  return new Response(req.method === "HEAD" ? null : html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Security-Policy": "default-src 'none'; script-src 'sha256-" + hash + "'; frame-ancestors " + origin,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
