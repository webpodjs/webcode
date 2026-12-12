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
import { isTerminalProcess, onDidRefuseProgram } from '../common/webPodTerminalBackend.js';

// A pod without Linux (IWebCodeOptions.linux false, docs/design/host-only.md): a program that needs Linux is not there.
// The first time in a page that the pod asks for one, a notification says why and offers to reopen the pod with Linux:
// the same pod and folder, `?linux=1`. Not in an embed, whose site chose the pod's mode: the notification says why only.
// What asks: WebPod's needsguest events (0.6): one whose program is there but needs Linux (a native executable, an
// interpreter of the guest's, node's options of regular node), whoever started it (an extension's language server too);
// one whose program is not on the host, only from a terminal's shell (a typed command: a program of Linux or a typo,
// which the pod cannot tell apart; not an extension's probe for a program). Before 0.6, and as well: a terminal's
// command or a task that ends with 127 ("not found", from the shell's command marks), or a terminal's program the pod
// refuses (UNSUPPORTED).

/** What `sh` says of a command it does not find. */
const NOT_FOUND = 127;
/** A needsguest event's reason for a program that is not on the host (one of Linux's, or none). */
const NOT_ON_HOST = 'not found on the host';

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
		let listening = true;
		this._register({ dispose: () => listening = false });
		options.pod.then(pod => {
			const off = pod.hostExec?.on?.('needsguest', e => {
				const program = e.argv[0] ? posix.basename(e.argv[0]) : '';
				if (program && (e.reason !== NOT_ON_HOST || isTerminalProcess(e.pid))) {
					this.show(program, embed, undefined, e.reason === NOT_ON_HOST ? undefined : e.reason);
				}
			});
			if (off) {
				if (listening) {
					this._register({ dispose: off });
				} else {
					off();
				}
			}
		}, () => { });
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

	private show(program: string | undefined, embed: boolean, task?: string, reason?: string): void {
		if (this.shown) {
			return;
		}
		this.shown = true;
		const why = program && reason
			? localize('webcode.needsLinux.needs', "{0} needs Linux ({1}), which this pod does not boot.", program, reason)
			: program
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
