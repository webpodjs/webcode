/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Alpine's packages, a kind of request of the app's CORS proxy (cors-proxy.js): the guest's apk downloads its package
// indexes and packages from dl-cdn.alpinelinux.org, which sends no CORS headers. Read-only and anonymous: GET and HEAD
// of what is under /alpine/, without the client's Authorization or cookies. A package's file is never replaced (its
// name has its version): the Worker's cache keeps it for a day; an index (APKINDEX.tar.gz) changes as packages are
// added, for five minutes (a 404 for a minute: cors-proxy.js). The page routes the host through the proxy
// (web/src/network.ts).

export const ALPINE_HOST = "dl-cdn.alpinelinux.org";

/** Whether a request is a download from Alpine's repositories: its method and URL. */
export function isAlpineDownload(method, url) {
  return (method === "GET" || method === "HEAD") && url.hostname.toLowerCase() === ALPINE_HOST && url.pathname.startsWith("/alpine/") && !url.search;
}

/** How long the Worker's cache keeps a file of the repositories, in seconds. */
export function alpineCacheTtl(url) {
  return url.pathname.endsWith("/APKINDEX.tar.gz") ? 300 : 86400;
}

/** @type {import("./cors-proxy.js").RequestKind} */
export const alpinePackages = { name: "Alpine's package repositories (/alpine/)", host: (h) => h === ALPINE_HOST, allows: isAlpineDownload, credentials: false, cacheTtl: alpineCacheTtl };
