import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../environment/browser/environmentService.js';
import { IWebCodeOptions, IWebPod } from '../common/webcodeOptions.js';

export const IWebCodeService = createDecorator<IWebCodeService>('webCodeService');

/**
 * The pod the embedder page booted, for workbench services. Undefined members mean the page was
 * opened without a pod (the plain web workbench).
 */
export interface IWebCodeService {
	readonly _serviceBrand: undefined;
	readonly options: IWebCodeOptions | undefined;
	readonly pod: Promise<IWebPod> | undefined;
}

export class WebCodeService implements IWebCodeService {
	declare readonly _serviceBrand: undefined;

	readonly options: IWebCodeOptions | undefined;

	constructor(@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService) {
		this.options = (environmentService.options as { webcode?: IWebCodeOptions } | undefined)?.webcode;
	}

	get pod(): Promise<IWebPod> | undefined {
		return this.options?.pod;
	}
}

registerSingleton(IWebCodeService, WebCodeService, InstantiationType.Delayed);
