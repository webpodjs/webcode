/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { parse } from '../../../../base/common/json.js';
import { Schemas } from '../../../../base/common/network.js';
import { posix } from '../../../../base/common/path.js';
import { Language } from '../../../../base/common/platform.js';
import { Mutable } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ILocalExtension, Metadata } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { areSameExtensions, getExtensionId, getGalleryExtensionId } from '../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { localizeManifest } from '../../../../platform/extensionManagement/common/extensionNls.js';
import { AbstractExtensionsProfileScannerService } from '../../../../platform/extensionManagement/common/extensionsProfileScannerService.js';
import { IScannedExtensionManifest, ManifestMetadata } from '../../../../platform/extensionManagement/common/extensionsScannerService.js';
import { ExtensionIdentifier, ExtensionType, IExtensionDescription, IExtensionManifest, TargetPlatform } from '../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IBrowserWorkbenchEnvironmentService } from '../../environment/browser/environmentService.js';
import { getWebCodeOptions, IWebCodeOptions, IWebPod, webPodAuthority } from '../common/webcodeOptions.js';
import { WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS } from '../common/webcodeRemoteEnvironment.js';
import { unzipInPod } from '../common/podUnzip.js';
import { readZip } from '../common/zip.js';

/** `IWorkbenchConstructionOptions.webcodeExtensions`: what the page tells the workbench about extensions. */
export interface IWebCodeExtensionsOptions {
	/**
	 * The built-in extensions of the pod's server (`builtin-extensions.json`, made with the server's package):
	 * `{ commit, appRoot, extensions: [{ path, packageJSON, packageNLS? }] }`.
	 */
	readonly builtinExtensionsUrl?: string;
}

/** `builtin-extensions.json`. */
export interface IBuiltinExtensionsManifest {
	readonly commit: string;
	readonly appRoot: string;
	readonly extensions: readonly { readonly path: string; readonly packageJSON: IExtensionManifest; readonly packageNLS?: Record<string, string> }[];
}

/** The pod is Alpine Linux on x64 (the guest), whatever runs the extension host. */
export const POD_TARGET_PLATFORM = TargetPlatform.ALPINE_X64;

/** An extension of the pod: built-in (the server's) or installed (the extensions folder). */
export interface IPodExtension {
	readonly type: ExtensionType;
	readonly manifest: IExtensionManifest;
	readonly location: URI;
	readonly metadata: Metadata | undefined;
}

class PodExtensionsProfileScanner extends AbstractExtensionsProfileScannerService { }

/**
 * The pod's extensions, read and written in the page through the file service (the pod's file system), in the
 * format of the server's extensions folder (`extensions.json`, one folder an extension), so that the server and
 * its extension host see what the page installs and the other way round.
 */
export class PodExtensions {

	readonly authority: string;
	/** `<server data folder>/extensions` in the pod. */
	readonly folder: URI;
	/** Its `extensions.json`: the server's default profile's extensions. */
	readonly profile: URI;
	/** The server's `languagepacks.json` (in its user data folder, `<server data folder>/data`). */
	private readonly languagePacks: URI;

	private readonly profileScanner: PodExtensionsProfileScanner;
	private builtin: Promise<IPodExtension[]> | undefined;
	private readonly pod: Promise<IWebPod>;

	constructor(
		options: IWebCodeOptions,
		private readonly extensionsOptions: IWebCodeExtensionsOptions | undefined,
		private readonly commit: string | undefined,
		private readonly fileService: IFileService,
		userDataProfilesService: IUserDataProfilesService,
		uriIdentityService: IUriIdentityService,
		private readonly logService: ILogService,
		/** The built-in extensions' translations of the display language (`<nlsBaseUrl>/<commit>/<version>/<language>`), when not English. */
		private readonly nlsUrl?: URI,
	) {
		this.authority = webPodAuthority(options.podId);
		this.pod = options.pod;
		const settings = options.remoteEnvironment ?? {};
		const userHome = settings.userHome ?? WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.userHome;
		const dataDir = settings.serverDataDir ?? posix.join(userHome, WEBCODE_REMOTE_ENVIRONMENT_DEFAULTS.serverDataFolderName);
		this.folder = this.remote(posix.join(dataDir, 'extensions'));
		this.languagePacks = this.remote(posix.join(dataDir, 'data', 'languagepacks.json'));
		this.profile = URI.joinPath(this.folder, 'extensions.json');
		this.profileScanner = new PodExtensionsProfileScanner(this.folder, fileService, userDataProfilesService, uriIdentityService, logService);
	}

	dispose(): void {
		this.profileScanner.dispose();
	}

	private remote(path: string): URI {
		return URI.from({ scheme: Schemas.vscodeRemote, authority: this.authority, path });
	}

	/** The server's built-in extensions, from the manifest made with its package. */
	scanBuiltin(): Promise<IPodExtension[]> {
		this.builtin ??= this.doScanBuiltin().catch(e => {
			this.logService.error('[webcode] the server\'s built-in extensions', e);
			return [];
		});
		return this.builtin;
	}

	private async doScanBuiltin(): Promise<IPodExtension[]> {
		const url = this.extensionsOptions?.builtinExtensionsUrl;
		if (!url) {
			return [];
		}
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`${url}: ${response.status}`);
		}
		const manifest: IBuiltinExtensionsManifest = await response.json();
		if (this.commit && manifest.commit !== this.commit) {
			throw new Error(`${url} is for commit ${manifest.commit}, the workbench is ${this.commit}`);
		}
		return Promise.all(manifest.extensions.map(async ({ path, packageJSON, packageNLS }) => {
			const translated = this.nlsUrl && await this.fetchJson<Record<string, string>>(URI.joinPath(this.nlsUrl, getGalleryExtensionId(packageJSON.publisher, packageJSON.name), 'package'));
			const extensionManifest: Mutable<IExtensionManifest> = this.localize({ ...packageJSON }, translated || packageNLS, translated ? packageNLS : undefined);
			// The server's files are in its host processes' read-only tree, which the page cannot read: such an
			// extension never runs in the web worker extension host (the web build brings its own web extensions).
			delete extensionManifest.browser;
			return { type: ExtensionType.System, manifest: extensionManifest, location: this.remote(posix.join(manifest.appRoot, path)), metadata: undefined };
		}));
	}

	/** A JSON file of the app (a built-in extension's translations, languages.ts), or undefined. */
	private async fetchJson<T>(url: URI): Promise<T | undefined> {
		try {
			const response = await fetch(url.toString(true));
			return response.ok ? await response.json() : undefined;
		} catch {
			return undefined;
		}
	}

	/** The installed extensions (the extensions folder's `extensions.json`, less the obsolete ones). */
	async scanInstalled(): Promise<IPodExtension[]> {
		const [stored, obsolete] = await Promise.all([
			this.profileScanner.scanProfileExtensions(this.profile).catch(e => {
				this.logService.error('[webcode] the pod\'s extensions.json', e);
				return [];
			}),
			this.readJson<Record<string, boolean>>(URI.joinPath(this.folder, '.obsolete')),
		]);
		const scanned = await Promise.all(stored.map(async (e): Promise<IPodExtension | undefined> => {
			const location = e.location.scheme === Schemas.file ? this.remote(e.location.path) : e.location;
			if (obsolete?.[posix.basename(location.path)]) {
				return undefined;
			}
			const manifest = await this.readManifest(location);
			if (!manifest) {
				this.logService.warn(`[webcode] no valid package.json in ${location.toString()}`);
				return undefined;
			}
			return { type: ExtensionType.User, manifest, location, metadata: e.metadata };
		}));
		return scanned.filter((e): e is IPodExtension => !!e);
	}

	/** Built-in and installed extensions; an installed one wins over a built-in one with its id (an update of it). */
	async scanAll(): Promise<IPodExtension[]> {
		const [builtin, installed] = await Promise.all([this.scanBuiltin(), this.scanInstalled()]);
		return [...builtin.filter(b => !installed.some(i => sameId(i, b))), ...installed];
	}

	/**
	 * Unpacks a VSIX into the extensions folder and lists it in `extensions.json`, in place of another version of
	 * the extension. The files go into a temporary folder first, renamed into place once complete.
	 */
	async install(vsix: Uint8Array, metadata: Metadata): Promise<IPodExtension> {
		const entries = readZip(vsix).filter(e => e.path.startsWith('extension/'));
		const packageEntry = entries.find(e => e.path === 'extension/package.json');
		if (!packageEntry) {
			throw new Error('Not an extension package: no extension/package.json');
		}
		const manifest: IExtensionManifest = JSON.parse(new TextDecoder().decode(await packageEntry.read()));
		const id = getGalleryExtensionId(manifest.publisher, manifest.name).toLowerCase();
		const targetPlatform = metadata.targetPlatform && metadata.targetPlatform !== TargetPlatform.UNIVERSAL && metadata.targetPlatform !== TargetPlatform.UNDEFINED ? metadata.targetPlatform : undefined;
		const name = targetPlatform ? `${id}-${manifest.version}-${targetPlatform}` : `${id}-${manifest.version}`;
		const location = URI.joinPath(this.folder, name);
		const temp = URI.joinPath(this.folder, `.${generateUuid()}`);

		await this.fileService.createFolder(temp);
		try {
			let size = await unzipInPod(await this.pod, vsix, temp.path, { prefix: 'extension/' }).then(r => r.size, e => {
				this.logService.warn('[webcode] unpacking in the pod failed, unpacking in the page', e);
				return undefined;
			});
			if (size === undefined) {
				let total = 0;
				// A few files at a time: each is a round trip to the pod.
				for (let i = 0; i < entries.length; i += 16) {
					await Promise.all(entries.slice(i, i + 16).map(async entry => {
						const relative = entry.path.slice('extension/'.length);
						if (!relative || relative.split('/').some(segment => segment === '..' || segment === '')) {
							return;
						}
						const content = await entry.read();
						total += content.length;
						const target = URI.joinPath(temp, relative);
						if (entry.mode !== undefined && entry.mode & 0o111) {
							// An executable (a bundled language server...): with its mode, which the file service does not
							// write, through the pod's file system.
							await this.fileService.createFolder(URI.joinPath(target, '..'));
							await (await this.pod).fs.writeFile(target.path, content, { mode: entry.mode });
						} else {
							await this.fileService.writeFile(target, VSBuffer.wrap(content));
						}
					}));
				}
				size = total;
			}
			metadata = { ...metadata, size, installedTimestamp: metadata.installedTimestamp ?? Date.now() };
			// As upstream's installer, the metadata in package.json too, before the folder is in place: the server takes a
			// new folder without it for an extension another program put there, and lists it in extensions.json itself,
			// a second writer of that file next to this one (lost entries, a file read half rewritten).
			await this.writeManifestMetadata(temp, { installedTimestamp: metadata.installedTimestamp, targetPlatform: metadata.targetPlatform, size });
			if (await this.fileService.exists(location)) {
				await this.fileService.del(location, { recursive: true });
			}
			await this.fileService.move(temp, location, true);
		} catch (e) {
			await this.fileService.del(temp, { recursive: true }).catch(() => undefined);
			throw e;
		}

		const [english, translated] = await Promise.all([this.readJson<Record<string, string>>(URI.joinPath(location, 'package.nls.json')), this.readTranslations(location)]);
		const localized = this.localize(manifest, translated ?? english, translated ? english : undefined);
		const extension: IPodExtension = { type: ExtensionType.User, manifest: localized, location, metadata };
		const replaced = (await this.profileScanner.scanProfileExtensions(this.profile).catch(() => []))
			.filter(e => areSameExtensions(e.identifier, { id }) && !this.isSameFolder(e.location, location));
		await this.profileScanner.addExtensionsToProfile([[toExtension(extension), metadata]], this.profile);
		for (const old of replaced) {
			await this.deleteFolder(old.location);
		}
		if (manifest.contributes?.localizations?.length) {
			await this.writeLanguagePacks();
		}
		return extension;
	}

	/** Removes an extension from `extensions.json` and deletes its folder. */
	async uninstall(extension: IPodExtension): Promise<void> {
		await this.profileScanner.removeExtensionsFromProfile([{ id: getGalleryExtensionId(extension.manifest.publisher, extension.manifest.name) }], this.profile);
		await this.deleteFolder(extension.location);
		if (extension.manifest.contributes?.localizations?.length) {
			await this.writeLanguagePacks();
		}
	}

	/**
	 * The server's `languagepacks.json` from the installed language packs, as its own language pack service writes it
	 * when it installs one (`LanguagePacksCache`): the server and its Node extension host translate with it (the
	 * language of the remote extension host's start). The page installs the pod's extensions, so the server's
	 * service never sees them.
	 */
	private async writeLanguagePacks(): Promise<void> {
		const packs: Record<string, { hash: string; extensions: { extensionIdentifier: { id: string }; version: string }[]; translations: Record<string, string>; label?: string }> = {};
		for (const e of await this.scanInstalled()) {
			for (const l of e.manifest.contributes?.localizations ?? []) {
				const pack = packs[l.languageId] ??= { hash: '', extensions: [], translations: {}, label: l.localizedLanguageName ?? l.languageName };
				pack.extensions.push({ extensionIdentifier: { id: getGalleryExtensionId(e.manifest.publisher, e.manifest.name) }, version: e.manifest.version });
				for (const t of l.translations) {
					pack.translations[t.id] = posix.join(e.location.path, t.path);
				}
			}
		}
		for (const pack of Object.values(packs)) {
			// Its translated messages' cache key (the server's clp/<hash>.<language>): what changes with the packs' versions.
			const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pack.extensions.map(e => e.extensionIdentifier.id + '@' + e.version).join(',')));
			pack.hash = [...new Uint8Array(digest)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
		}
		await this.fileService.writeFile(this.languagePacks, VSBuffer.fromString(JSON.stringify(packs)));
	}

	async updateMetadata(extension: IPodExtension, metadata: Metadata): Promise<IPodExtension> {
		await this.profileScanner.updateMetadata([[toExtension(extension), metadata]], this.profile);
		return { ...extension, metadata };
	}

	private async deleteFolder(location: URI): Promise<void> {
		const target = location.scheme === Schemas.file ? this.remote(location.path) : location;
		if (!this.isSameFolder(URI.joinPath(target, '..'), this.folder)) {
			return; // only folders of the extensions folder
		}
		await this.fileService.del(target, { recursive: true }).catch(e => this.logService.warn(`[webcode] could not delete ${target.toString()}`, e));
	}

	private isSameFolder(a: URI, b: URI): boolean {
		return posix.normalize(a.path).replace(/\/$/, '') === posix.normalize(b.path).replace(/\/$/, '');
	}

	private async readManifest(location: URI): Promise<IExtensionManifest | undefined> {
		const [manifest, english, translated] = await Promise.all([
			this.readJson<IScannedExtensionManifest>(URI.joinPath(location, 'package.json')),
			this.readJson<Record<string, string>>(URI.joinPath(location, 'package.nls.json')),
			this.readTranslations(location),
		]);
		delete manifest?.__metadata;
		return manifest?.publisher && manifest.name ? this.localize(manifest as IExtensionManifest, translated ?? english, translated ? english : undefined) : undefined;
	}

	/**
	 * An extension's own translations of its manifest to the display language, as upstream's scanner finds them:
	 * `package.nls.<language>.json`, then without the language's last part (zh-cn, zh); none in English.
	 */
	private async readTranslations(location: URI): Promise<Record<string, string> | undefined> {
		if (Language.isDefaultVariant()) {
			return undefined;
		}
		for (let locale = Language.value(); locale; locale = locale.includes('-') ? locale.slice(0, locale.lastIndexOf('-')) : '') {
			const translations = await this.readJson<Record<string, string>>(URI.joinPath(location, `package.nls.${locale}.json`));
			if (translations) {
				return translations;
			}
		}
		return undefined;
	}

	/** Adds the install's metadata to an extension's package.json (`__metadata`, upstream's updateManifestMetadata). */
	private async writeManifestMetadata(location: URI, metadata: ManifestMetadata): Promise<void> {
		const resource = URI.joinPath(location, 'package.json');
		const manifest: IScannedExtensionManifest = JSON.parse((await this.fileService.readFile(resource)).value.toString());
		manifest.__metadata = { ...manifest.__metadata, ...metadata };
		await this.fileService.writeFile(resource, VSBuffer.fromString(JSON.stringify(manifest, null, '\t')));
	}

	private localize(manifest: IExtensionManifest, nls: Record<string, string> | undefined, fallback?: Record<string, string>): IExtensionManifest {
		return nls ? localizeManifest(this.logService, manifest, nls, fallback) : manifest;
	}

	private async readJson<T>(resource: URI): Promise<T | undefined> {
		try {
			return parse((await this.fileService.readFile(resource)).value.toString()) as T;
		} catch {
			return undefined;
		}
	}
}

function sameId(a: IPodExtension, b: IPodExtension): boolean {
	return getExtensionId(a.manifest.publisher, a.manifest.name).toLowerCase() === getExtensionId(b.manifest.publisher, b.manifest.name).toLowerCase();
}

export function toExtensionDescription(e: IPodExtension): IExtensionDescription {
	const id = getExtensionId(e.manifest.publisher, e.manifest.name);
	return {
		id,
		identifier: new ExtensionIdentifier(id),
		isBuiltin: e.type === ExtensionType.System,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		extensionLocation: e.location,
		uuid: e.metadata?.id,
		targetPlatform: e.metadata?.targetPlatform ?? TargetPlatform.UNDEFINED,
		publisherDisplayName: e.metadata?.publisherDisplayName,
		preRelease: !!e.metadata?.preRelease,
		...e.manifest,
	};
}

function toExtension(e: IPodExtension) {
	return {
		type: e.type,
		isBuiltin: e.type === ExtensionType.System,
		identifier: { id: getGalleryExtensionId(e.manifest.publisher, e.manifest.name), uuid: e.metadata?.id },
		manifest: e.manifest,
		location: e.location,
		targetPlatform: e.metadata?.targetPlatform ?? TargetPlatform.UNDEFINED,
		publisherDisplayName: e.metadata?.publisherDisplayName,
		isValid: true,
		validations: [],
		preRelease: !!e.metadata?.preRelease,
	};
}

export function toLocalExtension(e: IPodExtension): ILocalExtension {
	const metadata = e.metadata ?? {};
	return {
		...toExtension(e),
		readmeUrl: URI.joinPath(e.location, 'README.md'),
		changelogUrl: URI.joinPath(e.location, 'CHANGELOG.md'),
		isWorkspaceScoped: false,
		isMachineScoped: !!metadata.isMachineScoped,
		isApplicationScoped: !!metadata.isApplicationScoped,
		publisherId: metadata.publisherId ?? null,
		installedTimestamp: metadata.installedTimestamp,
		isPreReleaseVersion: !!metadata.isPreReleaseVersion,
		hasPreReleaseVersion: !!metadata.hasPreReleaseVersion,
		private: !!metadata.private,
		preRelease: !!metadata.preRelease,
		updated: !!metadata.updated,
		pinned: !!metadata.pinned,
		forceAutoUpdate: false,
		source: metadata.source ?? (metadata.id ? 'gallery' : 'vsix'),
		size: metadata.size ?? 0,
	};
}

export const IPodExtensionsService = createDecorator<IPodExtensionsService>('webcodePodExtensionsService');

export interface IPodExtensionsService {
	readonly _serviceBrand: undefined;
	/** The pod's extensions, when the page gave the workbench a pod. */
	readonly extensions: PodExtensions | undefined;
}

export class PodExtensionsService extends Disposable implements IPodExtensionsService {
	declare readonly _serviceBrand: undefined;

	readonly extensions: PodExtensions | undefined;

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IProductService productService: IProductService,
		@IFileService fileService: IFileService,
		@IUserDataProfilesService userDataProfilesService: IUserDataProfilesService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILogService logService: ILogService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (options) {
			const extensionsOptions = (environmentService.options as { webcodeExtensions?: IWebCodeExtensionsOptions } | undefined)?.webcodeExtensions;
			// As upstream's built-in extensions scanner: the translations of the display language, at nlsBaseUrl.
			const nlsBaseUrl = productService.extensionsGallery?.nlsBaseUrl;
			const nlsUrl = nlsBaseUrl && productService.commit && !Language.isDefaultVariant() ? URI.joinPath(URI.parse(nlsBaseUrl), productService.commit, productService.version, Language.value()) : undefined;
			const extensions = this.extensions = new PodExtensions(options, extensionsOptions, productService.commit, fileService, userDataProfilesService, uriIdentityService, logService, nlsUrl);
			this._register({ dispose: () => extensions.dispose() });
		}
	}
}

registerSingleton(IPodExtensionsService, PodExtensionsService, InstantiationType.Delayed);
