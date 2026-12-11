/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { posix } from '../../../../base/common/path.js';
import { localize } from '../../../../nls.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../services/environment/browser/environmentService.js';
import { getWebCodeOptions } from '../../../services/webcode/common/webcodeOptions.js';
import { ITaskService } from '../../tasks/common/taskService.js';
import { TaskEventKind } from '../../tasks/common/tasks.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { onDidRefuseProgram } from '../common/webPodTerminalBackend.js';

// A pod without Linux (IWebCodeOptions.linux false, docs/design/host-only.md): a program that needs Linux is not there.
// The pod cannot tell such a program from a typo (the host shell says "not found" of both), so the first time in a page
// that a terminal's command or a task ends with 127 ("not found", from the shell's command marks), or the pod refuses a
// terminal's program (WebPod's UNSUPPORTED), a notification says why and offers to reopen the pod with Linux: the same
// pod and folder, `?linux=1`. Not in an embed, whose site chose the pod's mode: the notification says why only.

/** What `sh` says of a command it does not find. */
const NOT_FOUND = 127;

class WebCodeNeedsLinuxContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.webcodeNeedsLinux';

	private shown = false;

	constructor(
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@INotificationService private readonly notificationService: INotificationService,
		@ITerminalService terminalService: ITerminalService,
		@ITaskService taskService: ITaskService,
	) {
		super();
		const options = getWebCodeOptions(environmentService.options);
		if (!options || options.linux !== false) {
			return;
		}
		const embed = !!options.embed;
		this._register(onDidRefuseProgram(e => this.show(posix.basename(e.program), embed)));
		const finished = this._register(terminalService.createOnInstanceCapabilityEvent(TerminalCapability.CommandDetection, c => c.onCommandFinished));
		this._register(finished.event(({ data }) => {
			const program = data.exitCode === NOT_FOUND ? data.command.trim().split(/\s+/)[0] : '';
			if (program) {
				this.show(program, embed);
			}
		}));
		this._register(taskService.onDidStateChange(e => {
			if (e.kind === TaskEventKind.ProcessEnded && e.exitCode === NOT_FOUND) {
				this.show(undefined, embed, e.taskName);
			}
		}));
	}

	private show(program: string | undefined, embed: boolean, task?: string): void {
		if (this.shown) {
			return;
		}
		this.shown = true;
		const why = program
			? localize('webcode.needsLinux.program', "{0} is not found in this pod, which runs without Linux. Programs of Linux (apk, native executables) need it.", program)
			: localize('webcode.needsLinux.task', "The task {0} did not find a program in this pod, which runs without Linux. Programs of Linux (apk, native executables) need it.", task ?? '');
		if (embed) {
			this.notificationService.notify({ severity: Severity.Info, message: why });
			return;
		}
		this.notificationService.prompt(Severity.Info, why + ' ' + localize('webcode.needsLinux.reopen', "Reopen the pod with Linux?"), [{
			label: localize('webcode.needsLinux.reopenButton', "Reopen with Linux"),
			run: () => {
				const url = new URL(mainWindow.location.href);
				url.searchParams.set('linux', '1');
				mainWindow.location.assign(url.href);
			},
		}]);
	}
}

registerWorkbenchContribution2(WebCodeNeedsLinuxContribution.ID, WebCodeNeedsLinuxContribution, WorkbenchPhase.AfterRestored);
