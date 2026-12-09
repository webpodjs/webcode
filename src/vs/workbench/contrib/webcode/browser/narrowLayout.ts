/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import './media/narrowLayout.css';

/** Below this width of the main window (a phone upright), the narrow layout. */
export const NARROW_LAYOUT_WIDTH = 600;

export const WebCodeNarrowLayoutContext = new RawContextKey<boolean>('webcodeNarrowLayout', false, localize('webcodeNarrowLayout', "Whether the window is narrow enough for one part at a time"));

/**
 * The narrow layout, while the main window is narrower than {@link NARROW_LAYOUT_WIDTH}: one part at a time. The side
 * bar takes the editor area's place when it shows (opening an editor or the panel brings the editor area back, the
 * editor that is already active too: from the Explorer, the visible editors do not change then), the
 * panel and the secondary side bar start hidden, and the main container has the class `webcode-narrow` (larger touch
 * targets, narrowLayout.css). It follows the window: turning a phone or resizing a window crosses it either way.
 */
class WebCodeNarrowLayoutContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeNarrowLayout';

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
	) {
		super();
		const narrowKey = WebCodeNarrowLayoutContext.bindTo(contextKeyService);
		// The parts can hide once the layout is restored (the grid is made then).
		let restored = false;
		const applyToParts = (narrow: boolean) => {
			layoutService.setSideBarReplacesEditor?.(narrow);
			if (narrow) {
				layoutService.setPartHidden(true, Parts.PANEL_PART);
				layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
		};
		const update = (width: number) => {
			const narrow = width < NARROW_LAYOUT_WIDTH;
			if (narrow === narrowKey.get()) {
				return;
			}
			narrowKey.set(narrow);
			layoutService.mainContainer.classList.toggle('webcode-narrow', narrow);
			if (restored) {
				applyToParts(narrow);
			}
		};
		update(layoutService.mainContainerDimension.width);
		this._register(layoutService.onDidLayoutMainContainer(dimension => update(dimension.width)));
		this._register(editorService.onWillOpenEditor(e => {
			if (narrowKey.get() && layoutService.isVisible(Parts.SIDEBAR_PART) && editorGroupsService.getGroup(e.groupId)?.activeEditor?.matches(e.editor)) {
				layoutService.setPartHidden(false, Parts.EDITOR_PART);
			}
		}));
		layoutService.whenRestored.then(() => {
			restored = true;
			if (narrowKey.get()) {
				applyToParts(true);
			}
		});
	}
}

registerWorkbenchContribution2(WebCodeNarrowLayoutContribution.ID, WebCodeNarrowLayoutContribution, WorkbenchPhase.BlockRestore);
