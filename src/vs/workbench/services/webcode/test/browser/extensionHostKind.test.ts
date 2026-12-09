/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionKind } from '../../../../../platform/environment/common/environment.js';
import { ExtensionIdentifier, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { determineExtensionHostKinds, ExtensionHostKind } from '../../../extensions/common/extensionHostKind.js';
import { BrowserExtensionHostKindPicker } from '../../../extensions/browser/extensionService.js';

suite('determineExtensionHostKinds: dependencies of remote extensions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function ext(id: string, kinds: ExtensionKind[], extensionDependencies?: string[], typescriptServerPlugins?: { name: string }[]): IExtensionDescription & { kinds: ExtensionKind[] } {
		return {
			...(typescriptServerPlugins ? { contributes: { typescriptServerPlugins } as IExtensionDescription['contributes'] } : {}),
			id, identifier: new ExtensionIdentifier(id), name: id.split('.')[1], publisher: id.split('.')[0], version: '1.0.0', engines: { vscode: '*' },
			isBuiltin: true, isUserBuiltin: false, isUnderDevelopment: false, extensionLocation: URI.parse('vscode-remote://webpod%2Bp/' + id),
			targetPlatform: TargetPlatform.UNDEFINED, preRelease: false, extensionDependencies, kinds,
		};
	}

	function determine(local: ReturnType<typeof ext>[], remote: ReturnType<typeof ext>[], typeScriptServerPlugins = true) {
		const kinds = determineExtensionHostKinds(local, remote, e => (e as ReturnType<typeof ext>).kinds, (_id, k, l, r, p) => BrowserExtensionHostKindPicker.pickRunningLocation(k, l, r, p), typeScriptServerPlugins);
		return Object.fromEntries([...kinds].map(([key, kind]) => [key, kind]));
	}

	test('a dependency installed both ways follows a remote extension; chains too; web ones stay', () => {
		const result = determine(
			[ext('vscode.git-base', ['web']), ext('pub.webonly', ['web'])],
			[ext('vscode.git-base', ['workspace']), ext('vscode.git', ['workspace'], ['vscode.git-base']), ext('vscode.github', ['workspace'], ['vscode.git']), ext('pub.uses-web', ['workspace'], ['pub.webonly'])],
		);
		assert.deepStrictEqual(result, {
			'vscode.git-base': ExtensionHostKind.Remote,
			'pub.webonly': ExtensionHostKind.LocalWebWorker,
			'vscode.git': ExtensionHostKind.Remote,
			'vscode.github': ExtensionHostKind.Remote,
			'pub.uses-web': ExtensionHostKind.Remote,
		});
	});

	test('without a remote dependent, a web capable extension stays in the web worker extension host', () => {
		assert.deepStrictEqual(determine([ext('vscode.git-base', ['web'])], [ext('vscode.git-base', ['workspace'])]), { 'vscode.git-base': ExtensionHostKind.LocalWebWorker });
	});

	test('an extension with TypeScript server plugins takes the TypeScript extension to the remote extension host', () => {
		const typescript = ['vscode.typescript-language-features', ['workspace', 'web']] as const;
		const vue = ext('svelte.svelte-vscode', ['workspace', 'web'], undefined, [{ name: 'typescript-svelte-plugin' }]);
		assert.deepStrictEqual(determine([ext(typescript[0], [...typescript[1]])], [ext(typescript[0], [...typescript[1]]), vue, ext('pub.other', ['workspace', 'web'])]), {
			'vscode.typescript-language-features': ExtensionHostKind.Remote,
			'svelte.svelte-vscode': ExtensionHostKind.Remote,
			'pub.other': ExtensionHostKind.LocalWebWorker,
		});
		// without one, or without the TypeScript extension in the remote extension host, it stays
		assert.deepStrictEqual(determine([ext(typescript[0], [...typescript[1]])], [ext(typescript[0], [...typescript[1]])]), { 'vscode.typescript-language-features': ExtensionHostKind.LocalWebWorker });
		assert.deepStrictEqual(determine([ext(typescript[0], [...typescript[1]])], [vue]), { 'vscode.typescript-language-features': ExtensionHostKind.LocalWebWorker, 'svelte.svelte-vscode': ExtensionHostKind.LocalWebWorker });
		// in Restricted Mode (an untrusted folder) they stay where they are
		assert.deepStrictEqual(determine([ext(typescript[0], [...typescript[1]])], [ext(typescript[0], [...typescript[1]]), vue], false), { 'vscode.typescript-language-features': ExtensionHostKind.LocalWebWorker, 'svelte.svelte-vscode': ExtensionHostKind.LocalWebWorker });
		// Vue (Official) sets its plugins when it activates
		assert.deepStrictEqual(determine([ext(typescript[0], [...typescript[1]])], [ext(typescript[0], [...typescript[1]]), ext('Vue.volar', ['workspace'])]), { 'vscode.typescript-language-features': ExtensionHostKind.Remote, 'vue.volar': ExtensionHostKind.Remote });
	});
});
