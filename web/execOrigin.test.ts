/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseExecutionOrigin, isAppleMobile, siteOf } from "./src/execOrigin.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
// iPadOS asks for desktop sites by default: a Mac's user agent, with a touch screen.
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const iphone = { userAgent: IPHONE, maxTouchPoints: 5 };
const desktop = { userAgent: CHROME, maxTouchPoints: 0 };
const SAME_SITE = { url: "https://exec.webpod.top/webpod/v0.4.3/", where: "ios" };
const FRAME = "https://exec.webpod.top/webpod/v0.4.3/sdk/exec-frame.html";
const choose = (config: { url: string; where: string }, platform: { userAgent: string; maxTouchPoints: number }, force?: string, host = "webpod.top") => chooseExecutionOrigin(config, platform, host, force);

test("iOS and iPadOS: iPhone, iPad, iPod, or a Mac with a touch screen", () => {
  assert.equal(isAppleMobile(IPHONE, 5), true);
  assert.equal(isAppleMobile(IPAD, 5), true);
  assert.equal(isAppleMobile("Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)", 5), true);
  assert.equal(isAppleMobile(MAC, 5), true);
  assert.equal(isAppleMobile(MAC, 0), false);
  assert.equal(isAppleMobile(CHROME, 0), false);
  assert.equal(isAppleMobile(ANDROID, 5), false);
});

test("the execution origin on WebCode's own site: on iOS and iPadOS by default", () => {
  assert.deepEqual(choose(SAME_SITE, iphone), { frame: FRAME, sameSite: true, appleMobile: true });
  assert.deepEqual(choose(SAME_SITE, { userAgent: MAC, maxTouchPoints: 5 }), { frame: FRAME, sameSite: true, appleMobile: true });
  assert.deepEqual(choose(SAME_SITE, { userAgent: MAC, maxTouchPoints: 0 }), { sameSite: false, appleMobile: false });
  assert.deepEqual(choose(SAME_SITE, desktop), { sameSite: false, appleMobile: false });
  assert.equal(choose({ ...SAME_SITE, where: "" }, { userAgent: IPAD, maxTouchPoints: 5 }).frame, FRAME);
  // Without a slash at the end.
  assert.equal(choose({ ...SAME_SITE, url: "https://exec.webpod.top/webpod/v0.4.3" }, iphone).frame, FRAME);
});

test("where the build says: every browser, none; none without its URL", () => {
  assert.equal(choose({ ...SAME_SITE, where: "all" }, desktop).frame, FRAME);
  assert.deepEqual(choose({ ...SAME_SITE, where: "none" }, iphone), { sameSite: false, appleMobile: true });
  assert.deepEqual(choose({ url: "", where: "ios" }, iphone), { sameSite: false, appleMobile: true });
});

test("a test forces either, whatever the platform", () => {
  assert.equal(choose(SAME_SITE, desktop, "same-site").frame, FRAME);
  assert.equal(choose(SAME_SITE, iphone, "cross-site").frame, undefined);
  assert.equal(choose(SAME_SITE, iphone, "other").frame, FRAME);
});

test("on the page's site or not: a staging page on workers.dev is not on exec.webpod.top's", () => {
  assert.deepEqual(choose(SAME_SITE, iphone, undefined, "webcode-app-staging.example.workers.dev"), { frame: FRAME, sameSite: false, appleMobile: true });
  assert.equal(siteOf("exec.webpod.top"), "webpod.top");
  assert.equal(siteOf("a.b.example.co.uk"), "example.co.uk");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
  assert.equal(siteOf("localhost"), "localhost");
});
