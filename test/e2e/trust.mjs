/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// Workspace Trust in the end-to-end tests: every folder opens in Restricted Mode (docs/workspace-trust.md), and a test
// trusts it as a user does, in the Workspace Trust editor. No switch of the page or the workbench skips it.

/** Whether the status bar shows Restricted Mode. */
export const restricted = (page) => page.evaluate(() => /Restricted Mode/.test(document.querySelector(".monaco-workbench .part.statusbar")?.textContent ?? ""));

/**
 * Trusts the open folder: Manage Workspace Trust (workbench.trust.manage), the editor's Trust button, then the editor
 * closed. Resolves once the status bar no longer shows Restricted Mode and the answer is kept.
 */
export async function trustFolder(page, timeout = 60000) {
  const deadline = Date.now() + timeout;
  const until = async (what, fn) => {
    while (!(await fn().catch(() => false))) {
      if (Date.now() > deadline) throw new Error("trusting the folder: " + what + " within " + timeout / 1000 + " s");
      await page.waitForTimeout(250);
    }
  };
  await page.evaluate(() => { void globalThis.webcodeWorkbench.commands.executeCommand("workbench.trust.manage"); });
  const button = page.locator(".workspace-trust-editor .workspace-trust-buttons-row").getByRole("button", { name: /^Trust\b/ });
  await until("the Workspace Trust editor's Trust button", async () => (await button.count()) > 0 && (await button.first().isVisible()));
  await button.first().click();
  await until("the end of Restricted Mode", async () => !(await restricted(page)));
  await page.evaluate(() => globalThis.webcodeWorkbench.commands.executeCommand("workbench.action.closeActiveEditor"));
  // The workbench writes the answer to its storage (IndexedDB) a little later (its storage's flush delay, 100 ms, and
  // the write): a reload right away loses it (Chromium aborts the write at unload, a DOMException in the log).
  await page.waitForTimeout(1500);
}

/** Answers a trust request dialog (a terminal's, a task's) with "Trust Folder & Continue", if one is open. */
export async function acceptTrustRequest(page) {
  const button = page.getByRole("button", { name: /Trust Folder & Continue/ });
  if (await button.count().catch(() => 0)) await button.first().click();
}
