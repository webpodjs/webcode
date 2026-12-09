/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Language } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionGalleryService } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { areSameExtensions } from '../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { ExtensionType } from '../../../../platform/extensions/common/extensions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILanguagePackItem, ILanguagePackService, LanguagePackBaseService } from '../../../../platform/languagePacks/common/languagePacks.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IBrowserWorkbenchEnvironmentService } from '../../environment/browser/environmentService.js';
import { IExtensionManagementServerService } from '../../extensionManagement/common/extensionManagement.js';
import { IHostService } from '../../host/browser/host.js';
import { ILocaleService } from '../../localization/common/locale.js';

/** `IWorkbenchConstructionOptions.webcodeLanguages`: the build's display languages (web/src/languages.ts). */
export interface IWebCodeLanguagesOptions {
	readonly languages: readonly { readonly locale: string; readonly label: string; readonly extensionId: string }[];
}

function languagesOf(environmentService: IBrowserWorkbenchEnvironmentService): IWebCodeLanguagesOptions['languages'] {
	return (environmentService.options as { webcodeLanguages?: IWebCodeLanguagesOptions } | undefined)?.webcodeLanguages?.languages ?? [];
}

/** Where the page reads the picked language (web/src/languages.ts), as upstream's WebLocaleService keeps it. */
const LOCALE_KEY = 'vscode.nls.locale';
const EXTENSION_ID_KEY = 'vscode.nls.languagePackExtensionId';

/**
 * The display languages are the build's (docs/languages.md): it has their messages and the built-in extensions'
 * translations under nlsBaseUrl, so neither the list nor the translations come from the gallery.
 */
export class WebCodeLanguagePacksService extends LanguagePackBaseService {

	private readonly languages: IWebCodeLanguagesOptions['languages'];

	constructor(
		@IExtensionGalleryService extensionGalleryService: IExtensionGalleryService,
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IProductService private readonly productService: IProductService,
	) {
		super(extensionGalleryService);
		this.languages = languagesOf(environmentService);
	}

	override async getAvailableLanguages(): Promise<ILanguagePackItem[]> {
		return [
			...this.languages.map(l => ({ ...this.createQuickPickItem(l.locale, l.label), extensionId: l.extensionId })),
			this.createQuickPickItem('en', 'English'),
		];
	}

	getInstalledLanguages(): Promise<ILanguagePackItem[]> {
		return Promise.resolve([]);
	}

	async getBuiltInExtensionTranslationsUri(id: string, language: string): Promise<URI | undefined> {
		const nlsBaseUrl = this.productService.extensionsGallery?.nlsBaseUrl;
		if (!nlsBaseUrl || !this.productService.commit || !this.languages.some(l => l.locale === language)) {
			return undefined;
		}
		return URI.joinPath(URI.parse(nlsBaseUrl), this.productService.commit, this.productService.version, language, id.toLowerCase(), 'i18n.json');
	}
}

/**
 * Upstream's WebLocaleService (the picked language in localStorage and a cookie, then a reload), and the language's
 * pack installed in the pod when the user picks one: the server and the Node extension host translate with it
 * (git's, TypeScript's... messages), as the desktop installs it.
 */
export class WebCodeLocaleService implements ILocaleService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IDialogService private readonly dialogService: IDialogService,
		@IHostService private readonly hostService: IHostService,
		@IProductService private readonly productService: IProductService,
		@IExtensionManagementServerService private readonly extensionManagementServerService: IExtensionManagementServerService,
		@IExtensionGalleryService private readonly galleryService: IExtensionGalleryService,
		@IProgressService private readonly progressService: IProgressService,
		@ILogService private readonly logService: ILogService,
	) { }

	async setLocale(languagePackItem: ILanguagePackItem, _skipDialog = false): Promise<void> {
		const locale = languagePackItem.id;
		if (locale && locale !== 'en') {
			localStorage.setItem(LOCALE_KEY, locale);
			document.cookie = `${LOCALE_KEY}=${locale};path=/;max-age=3153600000`;
			if (languagePackItem.extensionId) {
				localStorage.setItem(EXTENSION_ID_KEY, languagePackItem.extensionId);
			}
		} else {
			// English, also when the browser's language is another: kept, so that the page does not follow the browser.
			localStorage.setItem(LOCALE_KEY, 'en');
			localStorage.removeItem(EXTENSION_ID_KEY);
		}
		const installed = locale && locale !== 'en' && languagePackItem.extensionId ? await this.installInPod(languagePackItem.extensionId) : false;
		if ((locale || 'en') === Language.value() && !installed) {
			return;
		}
		await this.askToReload(languagePackItem.label);
	}

	async clearLocalePreference(): Promise<void> {
		localStorage.removeItem(LOCALE_KEY);
		localStorage.removeItem(EXTENSION_ID_KEY);
		document.cookie = `${LOCALE_KEY}=;path=/;max-age=0`;
		await this.askToReload(undefined);
	}

	/** Installs a language pack in the pod, unless it is there; resolves to whether it installed it. */
	private async installInPod(extensionId: string): Promise<boolean> {
		const server = this.extensionManagementServerService.remoteExtensionManagementServer;
		if (!server) {
			return false;
		}
		try {
			const installed = await server.extensionManagementService.getInstalled(ExtensionType.User);
			if (installed.some(e => areSameExtensions(e.identifier, { id: extensionId }))) {
				return false;
			}
			const [gallery] = await this.galleryService.getExtensions([{ id: extensionId }], CancellationToken.None);
			if (!gallery) {
				return false;
			}
			await this.progressService.withProgress({ location: ProgressLocation.Notification, title: localize('webcode.installLanguagePack', "Installing the language pack {0}", gallery.displayName) }, () => server.extensionManagementService.installFromGallery(gallery));
			return true;
		} catch (e) {
			// The workbench is translated without it; the server and the Node extension host stay in English.
			this.logService.error('[webcode] the language pack', extensionId, e);
			return false;
		}
	}

	private async askToReload(label: string | undefined): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			type: 'info',
			message: localize('webcode.reloadDisplayLanguage', "To change the display language, {0} needs to reload", this.productService.nameLong),
			detail: label ? localize('webcode.reloadDisplayLanguageDetail', "Press the reload button to refresh the page and set the display language to {0}.", label) : localize('webcode.clearDisplayLanguageDetail', "Press the reload button to refresh the page and use your browser's language."),
			primaryButton: localize({ key: 'webcode.reload', comment: ['&& denotes a mnemonic character'] }, "&&Reload"),
		});
		if (confirmed) {
			this.hostService.restart();
		}
	}
}

registerSingleton(ILanguagePackService, WebCodeLanguagePacksService, InstantiationType.Delayed);
registerSingleton(ILocaleService, WebCodeLocaleService, InstantiationType.Delayed);
