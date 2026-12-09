/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Where the pods run: WebPod's execution origin (deploy/README.md). The build's, on another site than WebCode's
// (webpodexec.top), or the one on WebCode's own site (exec.webpod.top) where the build gives one: in WebKit by default
// (Safari, and every browser on iOS and iPadOS), whose tracking prevention (ITP) clears all the data of a site that is
// only ever a frame of another one, never visited itself: every pod with it. Its code is then on WebCode's site (it
// could set cookies for it; WebCode uses none): WebPod refuses such an origin unless the page allows it, and the start
// page says what it means.

/** The build's execution origin on WebCode's own site (WEBCODE_EXEC_SAME_SITE_URL), and where it is used (WEBCODE_EXEC_SAME_SITE). */
export interface SameSiteConfig {
	/** The directory of its files (sdk/exec-frame.html, ...); "" when the build has none. */
	readonly url: string;
	/** `webkit` (the default): Safari and every browser on iPhone and iPad; `ios`: iPhone and iPad; `all`; `none`. */
	readonly where: string;
}

export interface ExecutionChoice {
	/** The exec-frame.html of the execution origin on WebCode's own site; undefined: the build's (the Vite plugin's). */
	readonly frame?: string;
	/** That origin is on the page's site (not so for a page elsewhere, a staging one): WebPod is to allow it, the start page to say so. */
	readonly sameSite: boolean;
	/** iPhone, iPad (also an iPad that says it is a Mac) or iPod: WebKit, in every browser there. */
	readonly appleMobile: boolean;
	/** WebKit: Safari (and other browsers on it, as their user agents say), or any browser on iPhone and iPad. */
	readonly webkit: boolean;
}

/** iOS or iPadOS: an iPhone, iPad or iPod in the user agent, or a Mac's with a touch screen (iPadOS asks for desktop sites). */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
	return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** WebKit: iOS or iPadOS (every browser there), or Safari's user agent elsewhere (not Chrome's, Edge's, Opera's, Firefox's, Android's). */
export function isWebKit(userAgent: string, maxTouchPoints: number): boolean {
	return isAppleMobile(userAgent, maxTouchPoints) || (/AppleWebKit\//.test(userAgent) && /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Firefox\/|Android/.test(userAgent));
}

/**
 * A host's site, as WebPod tells one (its checkSite): the host itself for an IP address or a single label, else its last
 * two labels, three under a short second-level name of a country (co.uk, com.au).
 */
export function siteOf(host: string): string {
	const h = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (/^[\d.]+$/.test(h) || h.includes(":")) return h;
	const labels = h.split(".");
	if (labels.length < 2) return h;
	const short = labels[labels.length - 2].length <= 3 && labels[labels.length - 1].length === 2;
	return labels.slice(short ? -3 : -2).join(".");
}

/**
 * The execution origin for this browser, on a page of `pageHost`. `force` (tests only: the page takes it with
 * ?e2e): `same-site` or `cross-site`, whatever the platform.
 */
export function chooseExecutionOrigin(config: SameSiteConfig, platform: { userAgent: string; maxTouchPoints: number }, pageHost: string, force?: string | null): ExecutionChoice {
	const appleMobile = isAppleMobile(platform.userAgent, platform.maxTouchPoints);
	const webkit = isWebKit(platform.userAgent, platform.maxTouchPoints);
	const where = config.where || "webkit";
	const wanted = force === "same-site" ? true : force === "cross-site" ? false : where === "all" || (where === "webkit" && webkit) || (where === "ios" && appleMobile);
	if (!wanted || !config.url) return { sameSite: false, appleMobile, webkit };
	const frame = new URL("sdk/exec-frame.html", config.url.endsWith("/") ? config.url : config.url + "/");
	return { frame: frame.href, sameSite: siteOf(frame.hostname) === siteOf(pageHost), appleMobile, webkit };
}
