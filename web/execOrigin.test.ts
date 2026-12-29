/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseExecutionOrigin, isAppleMobile, isWebKit, siteOf } from "./src/execOrigin.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
// Chrome on an iPad: WebKit too.
const IPAD_CHROME = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
// Safari on a Mac; iPadOS asks for desktop sites by default with the same, and a touch screen.
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_EDGE = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const MAC_FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WEBKIT_LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";

const SAME_SITE = { url: "https://exec.webpod.top/webpod/v0.8.1/", where: "webkit" };
const FRAME = "https://exec.webpod.top/webpod/v0.8.1/sdk/exec-frame.html";
const on = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });
const choose = (config: { url: string; where: string }, platform: { userAgent: string; maxTouchPoints: number }, force?: string, host = "code.webpod.top") => chooseExecutionOrigin(config, platform, host, force);

test("iOS and iPadOS: iPhone, iPad, iPod, or a Mac with a touch screen", () => {
  assert.equal(isAppleMobile(IPHONE, 5), true);
  assert.equal(isAppleMobile(IPAD_CHROME, 5), true);
  assert.equal(isAppleMobile("Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)", 5), true);
  assert.equal(isAppleMobile(SAFARI, 5), true);
  assert.equal(isAppleMobile(SAFARI, 0), false);
  assert.equal(isAppleMobile(CHROME, 0), false);
  assert.equal(isAppleMobile(ANDROID, 5), false);
});

test("WebKit: Safari, and every browser on iPhone and iPad; not Chrome, Edge, Firefox or Android", () => {
  for (const [ua, touch] of [[IPHONE, 5], [IPAD_CHROME, 5], [SAFARI, 0], [SAFARI, 5], [WEBKIT_LINUX, 0]] as const) assert.equal(isWebKit(ua, touch), true, ua);
  for (const ua of [MAC_CHROME, MAC_EDGE, MAC_FIREFOX, CHROME, ANDROID]) assert.equal(isWebKit(ua, 0), false, ua);
});

test("the execution origin on WebCode's own site: in WebKit by default", () => {
  assert.deepEqual(choose(SAME_SITE, on(IPHONE, 5)), { frame: FRAME, sameSite: true, appleMobile: true, webkit: true });
  assert.deepEqual(choose(SAME_SITE, on(SAFARI)), { frame: FRAME, sameSite: true, appleMobile: false, webkit: true });
  assert.deepEqual(choose(SAME_SITE, on(MAC_CHROME)), { sameSite: false, appleMobile: false, webkit: false });
  assert.deepEqual(choose(SAME_SITE, on(CHROME)), { sameSite: false, appleMobile: false, webkit: false });
  assert.equal(choose({ ...SAME_SITE, where: "" }, on(SAFARI)).frame, FRAME);
  // Without a slash at the end.
  assert.equal(choose({ ...SAME_SITE, url: "https://exec.webpod.top/webpod/v0.8.1" }, on(IPHONE, 5)).frame, FRAME);
});

test("where the build says: iPhone and iPad, every browser, none; none without its URL", () => {
  assert.equal(choose({ ...SAME_SITE, where: "ios" }, on(IPAD_CHROME, 5)).frame, FRAME);
  assert.equal(choose({ ...SAME_SITE, where: "ios" }, on(SAFARI)).frame, undefined);
  assert.equal(choose({ ...SAME_SITE, where: "all" }, on(CHROME)).frame, FRAME);
  assert.equal(choose({ ...SAME_SITE, where: "none" }, on(IPHONE, 5)).frame, undefined);
  assert.equal(choose({ url: "", where: "webkit" }, on(SAFARI)).frame, undefined);
});

test("a test forces either, whatever the browser", () => {
  assert.equal(choose(SAME_SITE, on(CHROME), "same-site").frame, FRAME);
  assert.equal(choose(SAME_SITE, on(SAFARI), "cross-site").frame, undefined);
  assert.equal(choose(SAME_SITE, on(SAFARI), "other").frame, FRAME);
});

test("on the page's site or not: a page on workers.dev is not on exec.webpod.top's", () => {
  assert.deepEqual(choose(SAME_SITE, on(IPHONE, 5), undefined, "webcode-app-staging.example.workers.dev"), { frame: FRAME, sameSite: false, appleMobile: true, webkit: true });
  assert.equal(siteOf("staging.webpod.top"), "webpod.top");
  assert.equal(siteOf("a.b.example.co.uk"), "example.co.uk");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
  assert.equal(siteOf("localhost"), "localhost");
});
