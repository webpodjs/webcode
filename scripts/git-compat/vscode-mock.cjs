/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The few vscode APIs extensions/git/src/git.ts and util.ts use at run time.
class Disposable { constructor(f) { this.f = f; } dispose() { this.f?.(); } static from(...ds) { return new Disposable(() => ds.forEach((d) => d?.dispose?.())); } }
class EventEmitter { constructor() { this.l = []; this.event = (fn) => { this.l.push(fn); return new Disposable(() => (this.l = this.l.filter((x) => x !== fn))); }; } fire(e) { for (const f of this.l) f(e); } dispose() { this.l = []; } }
class CancellationError extends Error { constructor() { super("Canceled"); this.name = "Canceled"; } }
class Uri { constructor(fsPath) { this.fsPath = fsPath; this.path = fsPath; this.scheme = "file"; } static file(p) { return new Uri(p); } toString() { return "file://" + this.fsPath; } with() { return this; } }
const settings = {};
const workspace = { getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d) }), onDidChangeConfiguration: () => new Disposable() };
module.exports = { Disposable, EventEmitter, CancellationError, Uri, workspace, l10n: { t: (s, ...a) => (typeof s === "string" ? s.replace(/\{(\d+)\}/g, (m, i) => a[i]) : s.message) }, env: {}, DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 }, __settings: settings };
