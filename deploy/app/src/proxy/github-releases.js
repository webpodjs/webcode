/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// GitHub release downloads, a kind of request of the app's CORS proxy (cors-proxy.js): extensions download their
// language servers and tools from GitHub releases (clangd, ...), and neither github.com's redirect nor the asset's host
// sends CORS headers. Read-only and anonymous: GET and HEAD of a release asset on github.com
// (<owner>/<repo>/releases/download/<tag>/<file>, <owner>/<repo>/releases/latest/download/<file>) and of the signed
// URLs it redirects to (release-assets.githubusercontent.com, formerly objects.githubusercontent.com), without the
// client's Authorization or cookies. The page routes these hosts through the proxy (web/src/network.ts).

export const RELEASE_HOSTS = ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];

const ON_GITHUB = /^\/[^/]+\/[^/]+\/releases\/(?:download\/[^/]+|latest\/download)\/[^/]+$/;
const ASSET = /^\/github-production-release-asset(?:-[0-9a-f]+)?\//;

/** Whether a request is a download of a release asset: its method and URL. */
export function isReleaseDownload(method, url) {
  if (method !== "GET" && method !== "HEAD") return false;
  const host = url.hostname.toLowerCase();
  return host === "github.com" ? ON_GITHUB.test(url.pathname) : RELEASE_HOSTS.includes(host) && ASSET.test(url.pathname);
}

/** @type {import("./cors-proxy.js").RequestKind} */
export const releaseDownloads = { name: "GitHub release downloads", host: (h) => RELEASE_HOSTS.includes(h), allows: isReleaseDownload, credentials: false };
