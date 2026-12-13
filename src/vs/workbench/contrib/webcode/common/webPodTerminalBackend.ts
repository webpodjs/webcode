/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { posix } from '../../../../base/common/path.js';
import { PerformanceMark } from '../../../../base/common/performance.js';
import { IProcessEnvironment, OperatingSystem } from '../../../../base/common/platform.js';
import { IProcessDataEvent, IProcessProperty, IProcessPropertyMap, IProcessReadyEvent, IPtyHostLatencyMeasurement, IShellLaunchConfig, ITerminalBackend, ITerminalChildProcess, ITerminalLaunchError, ITerminalLaunchResult, ITerminalProcessOptions, ITerminalProfile, ITerminalsLayoutInfo, ITerminalsLayoutInfoById, ProcessPropertyType, TerminalIcon, TitleEventSource } from '../../../../platform/terminal/common/terminal.js';
import { IProcessDetails } from '../../../../platform/terminal/common/terminalProcess.js';
import { IWebCodeOptions, IWebPod, IWebPodProcess, WebPodSignal } from '../../../services/webcode/common/webcodeOptions.js';

const DEFAULT_SHELL = { path: '/bin/sh', args: ['-l'] };

/**
 * A terminal's program that the pod refused with WebPod's `UNSUPPORTED` (a pod without Linux has no native program):
 * contrib/webcode/browser/webcodeNeedsLinux.ts offers to reopen the pod with Linux.
 */
const onDidRefuseProgramEmitter = new Emitter<{ readonly program: string; readonly reason: string }>();
export const onDidRefuseProgram = onDidRefuseProgramEmitter.event;

/** The pids of the terminals' processes (their shells) while they run: a program one of them asked for was typed. */
const terminalPids = new Set<number>();
export function isTerminalProcess(pid: number | null): boolean {
	return pid !== null && terminalPids.has(pid);
}

/** Linux's signal numbers of the signals a terminal sends, for exit codes of 128 + n. */
const SIGNAL_NUMBERS: Record<string, number | undefined> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGUSR2: 12, SIGTERM: 15, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20, SIGWINCH: 28 };

/**
 * Terminals of a pod: each one a process with a PTY in the guest (`pod.spawn(shell, { pty })`), its
 * node, npm and npx handed to the host by the image's node shim. They live as long as the page.
 */
export class WebPodTerminalBackend extends Disposable implements ITerminalBackend {

	readonly isResponsive = true;
	readonly whenReady = Promise.resolve();
	setReady(): void { }

	readonly onPtyHostUnresponsive = Event.None;
	readonly onPtyHostResponsive = Event.None;
	readonly onPtyHostRestart = Event.None;
	readonly onDidRequestDetach: Event<{ requestId: number; workspaceId: string; instanceId: number }> = Event.None;

	private nextId = 1;
	private imageEnv: Promise<Record<string, string>> | undefined;

	constructor(
		readonly remoteAuthority: string,
		private readonly pod: Promise<IWebPod>,
		private readonly options: IWebCodeOptions,
	) {
		super();
	}

	private get shell() {
		return this.options.shell ?? DEFAULT_SHELL;
	}

	async createProcess(shellLaunchConfig: IShellLaunchConfig, cwd: string, cols: number, rows: number, _unicodeVersion: '6' | '11', env: IProcessEnvironment, _options: ITerminalProcessOptions, _shouldPersist: boolean): Promise<ITerminalChildProcess> {
		const executable = shellLaunchConfig.executable ?? this.shell.path;
		const args = shellLaunchConfig.executable
			? (typeof shellLaunchConfig.args === 'string' ? [shellLaunchConfig.args] : shellLaunchConfig.args ?? [])
			: [...(this.shell.args ?? [])];
		const initialCwd = toGuestPath(shellLaunchConfig.cwd) ?? (cwd || this.options.workspaceRoot);
		const processEnv: Record<string, string> = { ...this.options.env };
		for (const source of [env, shellLaunchConfig.env]) {
			for (const [key, value] of Object.entries(source ?? {})) {
				if (typeof value === 'string') {
					processEnv[key] = value;
				} else if (value === null) {
					delete processEnv[key];
				}
			}
		}
		processEnv.TERM_PROGRAM = 'vscode';
		return new WebPodPty(this.nextId++, this.pod, executable, args, initialCwd, processEnv, cols, rows);
	}

	async attachToProcess(): Promise<ITerminalChildProcess | undefined> { return undefined; }
	async attachToRevivedProcess(): Promise<ITerminalChildProcess | undefined> { return undefined; }
	async listProcesses(): Promise<IProcessDetails[]> { return []; }
	async getLatency(): Promise<IPtyHostLatencyMeasurement[]> { return []; }

	async getDefaultSystemShell(_osOverride?: OperatingSystem): Promise<string> {
		return this.shell.path;
	}

	async getProfiles(profiles: unknown, defaultProfile: unknown): Promise<ITerminalProfile[]> {
		const result: ITerminalProfile[] = [];
		if (profiles && typeof profiles === 'object') {
			for (const [profileName, value] of Object.entries(profiles as Record<string, unknown>)) {
				const profile = value as { path?: string | string[]; args?: string | string[]; env?: ITerminalProfile['env']; icon?: ITerminalProfile['icon']; color?: string; overrideName?: boolean } | null;
				const path = Array.isArray(profile?.path) ? profile.path[0] : profile?.path;
				if (profile && path) {
					result.push({ profileName, path, args: profile.args, env: profile.env, icon: profile.icon, color: profile.color, overrideName: profile.overrideName, isDefault: profileName === defaultProfile });
				}
			}
		}
		const name = posix.basename(this.shell.path);
		if (!result.some(p => p.profileName === name)) {
			result.push({ profileName: name, path: this.shell.path, args: this.shell.args ? [...this.shell.args] : undefined, isDefault: false });
		}
		if (!result.some(p => p.isDefault)) {
			result.find(p => p.profileName === name)!.isDefault = true;
		}
		return result;
	}

	async getWslPath(original: string): Promise<string> { return original; }
	/**
	 * The terminals' base environment: the image's, under the embedder's. Extensions' environment changes
	 * (a PATH entry before the others) apply to it; without the image's PATH, PATH would be the extension's entry alone.
	 */
	async getEnvironment(): Promise<IProcessEnvironment> { return { ...await this.imageEnvironment(), ...this.options.env }; }
	async getShellEnvironment(): Promise<IProcessEnvironment | undefined> { return this.getEnvironment(); }

	private imageEnvironment(): Promise<Record<string, string>> {
		this.imageEnv ??= this.pod.then(pod => readEnvironment(pod, this.options.linux !== false)).catch(() => ({}));
		return this.imageEnv;
	}
	async setTerminalLayoutInfo(_layoutInfo?: ITerminalsLayoutInfoById): Promise<void> { }
	async updateTitle(_id: number, _title: string, _titleSource: TitleEventSource): Promise<void> { }
	async updateIcon(_id: number, _userInitiated: boolean, _icon: TerminalIcon, _color?: string): Promise<void> { }
	async setNextCommandId(_id: number, _commandLine: string, _commandId: string): Promise<void> { }
	async getTerminalLayoutInfo(): Promise<ITerminalsLayoutInfo | undefined> { return undefined; }
	async getPerformanceMarks(): Promise<PerformanceMark[]> { return []; }
	async reduceConnectionGraceTime(): Promise<void> { }
	async requestDetachInstance(): Promise<IProcessDetails | undefined> { return undefined; }
	async acceptDetachInstanceReply(): Promise<void> { }
	async persistTerminalState(): Promise<void> { }
	async installAutoReply(): Promise<void> { }
	async uninstallAllAutoReplies(): Promise<void> { }
	restartPtyHost(): void { }
}

/**
 * The environment a process of the pod starts with: `env -0`'s, the guest's program. A pod without Linux has no such
 * program to start (WebPod refuses it, and tells the page the pod needs Linux for it: the workbench's notification), and
 * its shell's env is a builtin: node's, a host process.
 */
async function readEnvironment(pod: IWebPod, linux: boolean): Promise<Record<string, string>> {
	const proc = linux
		? pod.spawn('env', ['-0'])
		: pod.spawn('node', ['-e', 'process.stdout.write(Object.entries(process.env).map(([k, v]) => k + "=" + v + "\\0").join(""))']);
	const decoder = new TextDecoder();
	const reader = proc.stdout.getReader();
	let text = '';
	for (; ;) {
		const { value, done } = await reader.read();
		if (done) {
			break;
		}
		text += decoder.decode(value, { stream: true });
	}
	text += decoder.decode();
	const env: Record<string, string> = {};
	if ((await proc.exit).code !== 0) {
		return env;
	}
	for (const entry of text.split('\0')) {
		const eq = entry.indexOf('=');
		if (eq > 0) {
			env[entry.slice(0, eq)] = entry.slice(eq + 1);
		}
	}
	return env;
}

function toGuestPath(cwd: IShellLaunchConfig['cwd']): string | undefined {
	if (!cwd) {
		return undefined;
	}
	return typeof cwd === 'string' ? cwd : cwd.path;
}

/** One terminal's process: a PTY in the pod. */
export class WebPodPty extends Disposable implements ITerminalChildProcess {

	readonly shouldPersist = false;

	private readonly _onProcessData = this._register(new Emitter<IProcessDataEvent | string>());
	readonly onProcessData = this._onProcessData.event;
	private readonly _onProcessReady = this._register(new Emitter<IProcessReadyEvent>());
	readonly onProcessReady = this._onProcessReady.event;
	private readonly _onDidChangeProperty = this._register(new Emitter<IProcessProperty>());
	readonly onDidChangeProperty = this._onDidChangeProperty.event;
	private readonly _onProcessExit = this._register(new Emitter<number | undefined>());
	readonly onProcessExit = this._onProcessExit.event;

	private process: IWebPodProcess | undefined;
	private writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
	/** What was typed before the process was there (the pod still booting): written to it once it is. */
	private pending: Uint8Array[] | undefined = [];
	private readonly encoder = new TextEncoder();
	private exited = false;

	constructor(
		readonly id: number,
		private readonly pod: Promise<IWebPod>,
		private readonly executable: string,
		private readonly args: string[],
		private readonly cwd: string,
		private readonly env: Record<string, string>,
		private cols: number,
		private rows: number,
	) {
		super();
	}

	async start(): Promise<ITerminalLaunchError | ITerminalLaunchResult | undefined> {
		let pod: IWebPod;
		try {
			pod = await this.pod;
		} catch (error) {
			return { message: `The pod did not start: ${error instanceof Error ? error.message : String(error)}` };
		}
		const proc = pod.spawn(this.executable, this.args, { cwd: this.cwd, env: this.env, pty: { cols: this.cols, rows: this.rows } });
		this.process = proc;
		this.writer = proc.stdin.getWriter();
		for (const bytes of this.pending ?? []) {
			this.writer.write(bytes).catch(() => { });
		}
		this.pending = undefined;
		let pid: number;
		try {
			pid = await proc.pid;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			if ((error as { code?: unknown } | null)?.code === 'UNSUPPORTED') {
				onDidRefuseProgramEmitter.fire({ program: this.executable, reason });
			}
			return { message: `Starting ${this.executable} failed: ${reason}` };
		}
		this.pumpOutput(proc);
		terminalPids.add(pid);
		proc.exit.finally(() => terminalPids.delete(pid)).catch(() => { });
		proc.exit.then(status => {
			this.onExit(status.code ?? (status.signal ? 128 + (SIGNAL_NUMBERS[status.signal] ?? 0) : undefined));
		}, () => this.onExit(undefined));
		this._onProcessReady.fire({ pid, cwd: this.cwd, windowsPty: undefined });
		this._onDidChangeProperty.fire({ type: ProcessPropertyType.Title, value: posix.basename(this.executable) });
		return undefined;
	}

	private async pumpOutput(proc: IWebPodProcess): Promise<void> {
		const decoder = new TextDecoder();
		const reader = proc.stdout.getReader();
		try {
			for (; ;) {
				const { value, done } = await reader.read();
				if (done) {
					break;
				}
				const text = decoder.decode(value, { stream: true });
				if (text) {
					this._onProcessData.fire(text);
				}
			}
			const rest = decoder.decode();
			if (rest) {
				this._onProcessData.fire(rest);
			}
		} catch {
			// The stream ends with the process.
		}
	}

	private onExit(code: number | undefined): void {
		if (!this.exited) {
			this.exited = true;
			this._onProcessExit.fire(code);
		}
	}

	shutdown(immediate: boolean): void {
		this.process?.kill(immediate ? 'SIGKILL' : 'SIGHUP').catch(() => { });
	}

	input(data: string): void {
		this.write(this.encoder.encode(data));
	}

	private write(bytes: Uint8Array): void {
		if (this.writer) {
			this.writer.write(bytes).catch(() => { });
		} else {
			this.pending?.push(bytes);
		}
	}

	sendSignal(signal: string): void {
		if (Object.hasOwn(SIGNAL_NUMBERS, signal)) {
			this.process?.kill(signal as WebPodSignal).catch(() => { });
		}
	}

	async processBinary(data: string): Promise<void> {
		const bytes = new Uint8Array(data.length);
		for (let i = 0; i < data.length; i++) {
			bytes[i] = data.charCodeAt(i) & 0xff;
		}
		this.write(bytes);
	}

	resize(cols: number, rows: number): void {
		if (cols === this.cols && rows === this.rows) {
			return;
		}
		this.cols = cols;
		this.rows = rows;
		this.process?.resize({ cols, rows }).catch(() => { });
	}

	clearBuffer(): void { }
	acknowledgeDataEvent(_charCount: number): void { }
	async setUnicodeVersion(_version: '6' | '11'): Promise<void> { }
	async getInitialCwd(): Promise<string> { return this.cwd; }
	async getCwd(): Promise<string> { return this.cwd; }

	async refreshProperty<T extends ProcessPropertyType>(type: T): Promise<IProcessPropertyMap[T]> {
		switch (type) {
			case ProcessPropertyType.Cwd:
			case ProcessPropertyType.InitialCwd:
				return this.cwd as IProcessPropertyMap[T];
			case ProcessPropertyType.Title:
				return posix.basename(this.executable) as IProcessPropertyMap[T];
			default:
				return undefined as IProcessPropertyMap[T];
		}
	}

	async updateProperty<T extends ProcessPropertyType>(_type: T, _value: IProcessPropertyMap[T]): Promise<void> { }

	override dispose(): void {
		if (!this.exited) {
			this.shutdown(true);
		}
		this.writer?.releaseLock();
		super.dispose();
	}
}
