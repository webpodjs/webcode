/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ExtensionHostKind } from '../../common/extensionHostKind.js';
import { LazyCreateExtensionHostManager } from '../../common/lazyCreateExtensionHostManager.js';
import { RemoteRunningLocation } from '../../common/extensionRunningLocation.js';
import { ActivationKind, ExtensionHostStartup, IExtensionHost, IInternalExtensionService } from '../../common/extensions.js';
import { ILifecycleService } from '../../../lifecycle/common/lifecycle.js';

function extension(id: string, activationEvents: string[], isBuiltin = true): IExtensionDescription {
	return <IExtensionDescription>{
		identifier: new ExtensionIdentifier(id),
		extensionLocation: URI.parse(`vscode-remote://webpod+test/ext/${id}`),
		name: id,
		publisher: 'test',
		version: '1.0.0',
		engines: { vscode: '*' },
		main: 'main.js',
		activationEvents,
		targetPlatform: TargetPlatform.UNDEFINED,
		isBuiltin,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		preRelease: false,
	};
}

suite('LazyCreateExtensionHostManager - LazyOnActivation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const extensions = [
		extension('test.star', ['*']),
		extension('test.startup', ['onStartupFinished']),
		extension('test.js', ['onLanguage:javascript']),
	];
	const ids = extensions.map(e => e.identifier);

	function create(startup: ExtensionHostStartup) {
		let startupFinished!: () => void;
		const eventually = new Promise<void>(resolve => startupFinished = resolve);
		const lifecycleService = { when: () => eventually } as Partial<ILifecycleService> as ILifecycleService;
		const created: string[][] = [];
		const forwarded: string[] = [];
		const extensionHost = <IExtensionHost>{
			runningLocation: new RemoteRunningLocation(),
			startup,
			extensions: null,
			onExit: Event.None,
			dispose() { },
		};
		const instantiationService = <IInstantiationService>{
			createInstance: (_ctor: unknown, _host: unknown, initialActivationEvents: string[]) => {
				created.push(initialActivationEvents);
				return {
					onDidChangeResponsiveState: Event.None,
					ready: async () => { },
					activateByEvent: async (event: string) => { forwarded.push(event); },
					activate: async () => true,
					dispose() { },
				};
			},
		};
		const manager = new LazyCreateExtensionHostManager(extensionHost, [], <IInternalExtensionService>{}, instantiationService, new NullLogService(), lifecycleService);
		const finishStartup = async () => { startupFinished(); await eventually; await new Promise(resolve => setTimeout(resolve, 0)); };
		return { manager, created, forwarded, finishStartup };
	}

	test('does not start with its extensions, nor for * and onStartupFinished', async () => {
		const { manager, created, finishStartup } = create(ExtensionHostStartup.LazyOnActivation);
		await manager.start(1, extensions, ids);
		await finishStartup();
		await manager.activateByEvent('*', ActivationKind.Normal);
		await manager.activateByEvent('onStartupFinished', ActivationKind.Normal);
		await manager.activateByEvent('onLanguage:python', ActivationKind.Normal);
		assert.deepStrictEqual(created, []);
		assert.strictEqual(manager.kind, ExtensionHostKind.Remote);
		assert.strictEqual(manager.containsExtension(new ExtensionIdentifier('test.js')), true);
		manager.dispose();
	});

	test('starts on an activation event of one of its extensions, replaying the deferred ones', async () => {
		const { manager, created, forwarded } = create(ExtensionHostStartup.LazyOnActivation);
		await manager.start(1, extensions, ids);
		await manager.activateByEvent('onStartupFinished', ActivationKind.Normal);
		await manager.activateByEvent('onLanguage:javascript', ActivationKind.Normal);
		assert.deepStrictEqual(created, [['onStartupFinished']]);
		assert.deepStrictEqual(forwarded, ['onLanguage:javascript']);
		manager.dispose();
	});

	test('starts on the activation of one of its extensions by id', async () => {
		const { manager, created } = create(ExtensionHostStartup.LazyOnActivation);
		await manager.start(1, extensions, ids);
		await manager.activate(new ExtensionIdentifier('test.other'), { startup: false, extensionId: new ExtensionIdentifier('test.other'), activationEvent: 'api' });
		assert.deepStrictEqual(created, []);
		await manager.activate(new ExtensionIdentifier('test.star'), { startup: false, extensionId: new ExtensionIdentifier('test.star'), activationEvent: 'api' });
		assert.strictEqual(created.length, 1);
		manager.dispose();
	});

	test('starts once startup has finished for an installed extension that activates at startup', async () => {
		const { manager, created, finishStartup } = create(ExtensionHostStartup.LazyOnActivation);
		const installed = extension('test.installed', ['onStartupFinished'], false);
		await manager.start(1, [...extensions, installed], [...ids, installed.identifier]);
		assert.deepStrictEqual(created, []);
		await finishStartup();
		assert.strictEqual(created.length, 1);
		manager.dispose();
	});

	test('starts when such an extension is installed after startup', async () => {
		const { manager, created, finishStartup } = create(ExtensionHostStartup.LazyOnActivation);
		await manager.start(1, extensions, ids);
		await finishStartup();
		assert.deepStrictEqual(created, []);
		const installed = extension('test.installed', ['*'], false);
		await manager.deltaExtensions({ versionId: 2, toRemove: [], toAdd: [installed], addActivationEvents: {}, myToRemove: [], myToAdd: [installed.identifier] });
		assert.strictEqual(created.length, 1);
		manager.dispose();
	});

	test('LazyAutoStart still starts with its extensions', async () => {
		const { manager, created } = create(ExtensionHostStartup.LazyAutoStart);
		await manager.start(1, extensions, ids);
		assert.strictEqual(created.length, 1);
		manager.dispose();
	});
});
