/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *  Modifications copyright (c) WebCode contributors, under the same license.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { isBoolean, isUndefined, Mutable } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { AbstractExtensionManagementService, AbstractExtensionTask, IInstallExtensionTask, InstallExtensionTaskOptions, IUninstallExtensionTask, UninstallExtensionTaskOptions, toExtensionManagementError } from '../../../../platform/extensionManagement/common/abstractExtensionManagementService.js';
import { IAllowedExtensionsService, IExtensionGalleryService, IGalleryExtension, ILocalExtension, InstallOperation, InstallOptions, Metadata } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { areSameExtensions, getGalleryExtensionId } from '../../../../platform/extensionManagement/common/extensionManagementUtil.js';
import { ExtensionType, IExtensionIdentifier, IExtensionManifest, TargetPlatform } from '../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IRemoteAgentService } from '../../remote/common/remoteAgentService.js';
import { DidChangeProfileEvent, IExtensionManagementServer, IExtensionManagementServerService, IProfileAwareExtensionManagementService } from '../../extensionManagement/common/extensionManagement.js';
import { ExtensionManagementServerService } from '../../extensionManagement/common/extensionManagementServerService.js';
import { IPodExtension, IPodExtensionsService, PodExtensions, POD_TARGET_PLATFORM, toLocalExtension } from './podExtensions.js';
import { readZip } from '../common/zip.js';

/**
 * The pod's extension management, in the page: installs from the gallery (through the page's own origin) into the
 * pod's extensions folder, in the server's format, without the server. The pod has one profile of extensions, the
 * server's default one: profile locations given by the workbench are not used.
 */
export class PodExtensionManagementService extends AbstractExtensionManagementService implements IProfileAwareExtensionManagementService {

	declare readonly _serviceBrand: undefined;

	get onProfileAwareDidInstallExtensions() { return super.onDidInstallExtensions; }
	get onProfileAwareDidUninstallExtension() { return super.onDidUninstallExtension; }
	get onProfileAwareDidUpdateExtensionMetadata() { return super.onDidUpdateExtensionMetadata; }

	private readonly _onDidChangeProfile = this._register(new Emitter<DidChangeProfileEvent>());
	readonly onDidChangeProfile = this._onDidChangeProfile.event;

	constructor(
		private readonly pod: PodExtensions,
		@IExtensionGalleryService galleryService: IExtensionGalleryService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILogService logService: ILogService,
		@IProductService productService: IProductService,
		@IAllowedExtensionsService allowedExtensionsService: IAllowedExtensionsService,
		@IUserDataProfilesService userDataProfilesService: IUserDataProfilesService,
		@IFileService private readonly fileService: IFileService,
	) {
		super(galleryService, telemetryService, uriIdentityService, logService, productService, allowedExtensionsService, userDataProfilesService);
	}

	async getTargetPlatform(): Promise<TargetPlatform> {
		return POD_TARGET_PLATFORM;
	}

	async getInstalled(type?: ExtensionType): Promise<ILocalExtension[]> {
		const [builtin, installed] = await Promise.all([
			type === undefined || type === ExtensionType.System ? this.pod.scanBuiltin() : [],
			type === undefined || type === ExtensionType.User ? this.pod.scanInstalled() : [],
		]);
		return [...builtin, ...installed].map(toLocalExtension);
	}

	async getManifest(vsix: URI): Promise<IExtensionManifest> {
		const entry = readZip((await this.fileService.readFile(vsix)).value.buffer).find(e => e.path === 'extension/package.json');
		if (!entry) {
			throw new Error(`Not an extension package: ${vsix.toString()}`);
		}
		return JSON.parse(new TextDecoder().decode(await entry.read()));
	}

	async install(vsix: URI, options: InstallOptions = {}): Promise<ILocalExtension> {
		const manifest = await this.getManifest(vsix);
		const [result] = await this.installExtensions([{ manifest, extension: vsix, options }]);
		if (result?.local) {
			return result.local;
		}
		throw result?.error ?? toExtensionManagementError(new Error(`Unknown error while installing ${getGalleryExtensionId(manifest.publisher, manifest.name)}`));
	}

	installFromLocation(): Promise<ILocalExtension> { throw new Error('unsupported'); }
	async installExtensionsFromProfile(): Promise<ILocalExtension[]> { return []; }
	async copyExtensions(): Promise<void> { }
	zip(): Promise<URI> { throw new Error('unsupported'); }
	download(): Promise<URI> { throw new Error('unsupported'); }
	async cleanUp(): Promise<void> { }

	async updateMetadata(local: ILocalExtension, metadata: Partial<Metadata>): Promise<ILocalExtension> {
		const extension = await this.find(local.identifier);
		if (!extension) {
			return local;
		}
		const merged: Metadata = { ...extension.metadata, ...metadata };
		for (const key of ['isMachineScoped', 'isBuiltin', 'pinned'] as const) {
			if (merged[key] === false) {
				merged[key] = undefined;
			}
		}
		const updated = toLocalExtension(await this.pod.updateMetadata(extension, merged));
		this._onDidUpdateExtensionMetadata.fire({ local: updated, profileLocation: this.pod.profile });
		return updated;
	}

	private async find(identifier: IExtensionIdentifier): Promise<IPodExtension | undefined> {
		return (await this.pod.scanInstalled()).find(e => areSameExtensions({ id: getGalleryExtensionId(e.manifest.publisher, e.manifest.name) }, identifier));
	}

	protected getCurrentExtensionsManifestLocation(): URI {
		return this.pod.profile;
	}

	protected async copyExtension(extension: ILocalExtension): Promise<ILocalExtension> { return extension; }
	protected async moveExtension(extension: ILocalExtension): Promise<ILocalExtension> { return extension; }
	protected async removeExtension(): Promise<void> { }
	protected async deleteExtension(): Promise<void> { }

	protected createInstallExtensionTask(manifest: IExtensionManifest, extension: URI | IGalleryExtension, options: InstallExtensionTaskOptions): IInstallExtensionTask {
		return new InstallPodExtensionTask(manifest, extension, { ...options, profileLocation: this.pod.profile }, this.pod, this.fileService, () => this.find({ id: getGalleryExtensionId(manifest.publisher, manifest.name) }));
	}

	protected createUninstallExtensionTask(extension: ILocalExtension, options: UninstallExtensionTaskOptions): IUninstallExtensionTask {
		return new UninstallPodExtensionTask(extension, { ...options, profileLocation: this.pod.profile }, this.pod, () => this.find(extension.identifier));
	}
}

class InstallPodExtensionTask extends AbstractExtensionTask<ILocalExtension> implements IInstallExtensionTask {

	readonly identifier: IExtensionIdentifier;
	readonly source: URI | IGalleryExtension;
	readonly profileLocation: URI;

	private _operation = InstallOperation.Install;
	get operation() { return isUndefined(this.options.operation) ? this._operation : this.options.operation; }

	constructor(
		readonly manifest: IExtensionManifest,
		private readonly extension: URI | IGalleryExtension,
		readonly options: InstallExtensionTaskOptions,
		private readonly pod: PodExtensions,
		private readonly fileService: IFileService,
		private readonly findExisting: () => Promise<IPodExtension | undefined>,
	) {
		super();
		this.profileLocation = options.profileLocation;
		this.identifier = URI.isUri(extension) ? { id: getGalleryExtensionId(manifest.publisher, manifest.name) } : extension.identifier;
		this.source = extension;
	}

	protected async doRun(token: CancellationToken): Promise<ILocalExtension> {
		const existing = await this.findExisting();
		if (existing) {
			this._operation = InstallOperation.Update;
		}
		const metadata: Metadata = { ...existing?.metadata };
		metadata.isMachineScoped = this.options.isMachineScoped || metadata.isMachineScoped;
		let vsix: Uint8Array;
		if (URI.isUri(this.extension)) {
			vsix = (await this.fileService.readFile(this.extension)).value.buffer;
			metadata.source = 'vsix';
		} else {
			const gallery = this.extension;
			const response = await fetch(gallery.assets.download.uri);
			if (!response.ok) {
				throw new Error(`Downloading ${gallery.identifier.id} failed: ${response.status}`);
			}
			vsix = new Uint8Array(await response.arrayBuffer());
			metadata.id = gallery.identifier.uuid;
			metadata.publisherId = gallery.publisherId;
			metadata.publisherDisplayName = gallery.publisherDisplayName;
			metadata.targetPlatform = gallery.properties.targetPlatform;
			metadata.isPreReleaseVersion = gallery.properties.isPreReleaseVersion;
			metadata.hasPreReleaseVersion = metadata.hasPreReleaseVersion || gallery.properties.isPreReleaseVersion;
			metadata.private = gallery.private;
			metadata.preRelease = isBoolean(this.options.preRelease) ? this.options.preRelease : this.options.installPreReleaseVersion || gallery.properties.isPreReleaseVersion || metadata.preRelease;
			metadata.source = 'gallery';
		}
		metadata.updated = !!existing;
		metadata.installedTimestamp = Date.now();
		metadata.pinned = this.options.installGivenVersion ? true : (this.options.pinned ?? metadata.pinned);
		if (token.isCancellationRequested) {
			throw new Error('Cancelled');
		}
		return toLocalExtension(await this.pod.install(vsix, metadata));
	}
}

class UninstallPodExtensionTask extends AbstractExtensionTask<void> implements IUninstallExtensionTask {

	constructor(
		readonly extension: ILocalExtension,
		readonly options: UninstallExtensionTaskOptions,
		private readonly pod: PodExtensions,
		private readonly findExisting: () => Promise<IPodExtension | undefined>,
	) {
		super();
	}

	protected async doRun(): Promise<void> {
		const existing = await this.findExisting();
		if (existing) {
			await this.pod.uninstall(existing);
		}
	}
}

/**
 * Upstream's servers, with the pod's extension management as the remote one when the page gave the workbench a pod
 * (whether or not the remote server is connected yet).
 */
export class WebCodeExtensionManagementServerService extends ExtensionManagementServerService {

	constructor(
		@IPodExtensionsService podExtensionsService: IPodExtensionsService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILabelService labelService: ILabelService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
	) {
		super(remoteAgentService, labelService, instantiationService);
		const pod = podExtensionsService.extensions;
		if (pod) {
			const extensionManagementService = instantiationService.createInstance(PodExtensionManagementService, pod);
			const server: IExtensionManagementServer = {
				id: 'remote',
				extensionManagementService,
				get label() { return labelService.getHostLabel(Schemas.vscodeRemote, pod.authority) || localize('webcode.pod', "Pod"); },
			};
			(this as Mutable<this>).remoteExtensionManagementServer = server;
		}
	}
}

registerSingleton(IExtensionManagementServerService, WebCodeExtensionManagementServerService, InstantiationType.Delayed);
