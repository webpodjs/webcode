// The WebCode page: boots the pod and the web workbench in parallel.
//
// Query parameters: ?pod=<id> picks the pod (default "default"); ?pod=off opens the plain web
// workbench without a pod; ?linux=0 / ?linux=1 a pod without Linux or with it, for this load (podMode.ts); ?folder=<path>, ?workspace=<path> or ?ew=true what it opens (workspace.ts); ?repo=<git
// repository> or ?template=<name> a project to clone or create, then open (openFromUrl.ts). The embed page (embed.ts)
// loads this module too, with the embed's own parameters (embedOptions.ts).
import type { Pod } from "@webpodjs/sdk";
import { bootPod } from "virtual:webpod";
import { createRemoteResourceProvider } from "./remoteResources";
import { contributeRemoteServicesBootOptions } from "./remoteServices";
import { LINUX, SERVER_APP_ROOT, constrainedDevice, contributeBootOptions, createWebSocketFactory, downloadServerWhen, terminalEnv } from "./server";
import { authOptions } from "./auth";
import { migrateAppData } from "./appDataMigration";
import { browserCommands, setUpBrowserIntegration } from "./browser";
import { extensionOptions } from "./extensions";
import { LANGUAGES, loadMessages } from "./languages";
import { serverTreeFiles } from "./serverFiles";
import { contributeToolsBootOptions, registerTools, type ToolLock } from "./tools";
import { contributeNetworkBootOptions } from "./network";
import { holdPod } from "./tabs";
import { phoneConfigurationDefaults, preventPageZoom } from "./phone";
import { createWorkspaceProvider } from "./workspace";
import { filesProject, openFromUrl, parseRepo, urlWithFolder } from "./openFromUrl";
import { isStorageError, podStorage, type PodStorage } from "./podStorage";
import { showStorageError } from "./storageError";
import { execution, executionHost, podsOf } from "./pods";
import { embedderOrigin, embedOptions } from "./embedOptions";
import { embedSession } from "./embedSession";
import { takeHandoff } from "./handoffStore";
import { writeProjectFiles } from "./projectFiles";
import { attachedPod } from "./attachedPod";
import { attachedSecrets } from "./attachedGitHub";
import { installExtensions, needsGallery, siteTabExtension } from "./provision";
import { partitionKey, partitionOfOrigin } from "./partition";
import { PARTITIONS } from "./attachOrigins";
import { TOOLS } from "./tools";
import { RIPGREP_TOOL } from "./remoteServices";
import type { ConstructionOptions, WorkbenchModule } from "./workbench";

const VSCODE = new URL(__WEBCODE_VSCODE_PATH__, document.baseURI).href;
const WORKSPACE_ROOT = "/workspace";

const params = new URL(location.href).searchParams;
// The embed page (/embed/, embed.ts): in another site's frame, with a pod of that site's (docs/embedding.md).
const embed = document.documentElement.hasAttribute("data-webcode-embed") ? embedOptions(params, embedderOrigin()) : undefined;
// Attach mode (attachedPod.ts): another page's pod, which it shares with this one (/embed/?attach=1, /embed/attach.html).
const attached = attachedPod();
// A site's partition (partition.ts) is the attach page's for that site's pod: not WebCode's app (its own pods, sign-in),
// nor its embed (embed.ts).
if ((embed || !attached) && partitionOfOrigin(PARTITIONS, location.origin)) {
	document.body.textContent = "This address is WebCode on a site's pod: the site opens it.";
	throw new Error("[webcode] a site's partition, without its pod");
}
const podParam = params.get("pod");
const withPod = embed !== undefined || attached !== undefined || podParam !== "off";
// Another page's pod (attach mode): named after that page's site, whose workbench state is then its own.
const podId = embed?.podId ?? (attached ? "attached-" + partitionKey(attached.from) : podParam && podParam !== "off" ? podParam : "default");
// What the site gives besides its pod (an embed's SDK, the attach page's opener): its GitHub sign-in, its settings,
// profile and extensions (provision.ts).
const github = embed ? embedSession.github : attached?.github;
const provision = embed ? embedSession.provision : attached?.provision;
// The page's query as it came: an embed's project (the URL becomes the project folder's).
const query = location.search;
// For tests (?e2e): a pod's storage as WebPod can report it, a boot that fails as it can (test/e2e/smoke.mjs). The
// test's init script sets them: a link cannot.
const test = params.has("e2e") ? (globalThis as { webcodeTest?: { podStorage?: PodStorage; podBootError?: { code: string; message: string } } }).webcodeTest : undefined;

// The workbench's script (26 MB, 5 MB compressed): how fast it comes says how the rest loads. Chromium: fetched from the
// page's start and timed; the module's import then reads that download from the HTTP cache, also while it is in flight.
// Other browsers would download it again for the import (WebKit does not cache a file that large, also not over
// reloads, nor keep a modulepreload's module while the pod boots): there the import is the one download, and is timed.
const WORKBENCH_SCRIPT = VSCODE + "out/vs/workbench/workbench.web.main.internal.js";
const CHROMIUM = !!(navigator as Navigator & { userAgentData?: unknown }).userAgentData;
const workbenchScript = CHROMIUM ? probeNetwork(WORKBENCH_SCRIPT) : undefined;

// Installing the app, the keyboard in full screen (browser.ts): not in an embed, which is not the app.
if (!embed) setUpBrowserIntegration();

// WebCode's former host's data (settings, sign-ins, secrets), on the first visit to this one: before the workbench
// opens any of it (appDataMigration.ts). Not in an embed, whose storage is its own, nor on another page's pod (attach
// mode: the page is up on it already).
if (!embed && !attached) await migrateAppData(import.meta.env.VITE_WEBCODE_MIGRATE_FROM);

// One tab per pod: wait until this tab has the pod before anything boots it. An embed's temporary pod is each tab's own,
// and another page's pod (attach mode) that page's.
const tab = withPod && !embed?.ephemeral && !attached ? await holdPod(podId) : undefined;

// ?repo= / ?template=: the project's folder is what the workbench opens; the page's URL becomes that folder's, so that a
// reload opens it as it is (the workbench clones or creates it: openFromUrl.ts). A project of files, from the embed's
// SDK (embedSession.ts) or handed to this page by another site (?import=, handoffStore.ts), is written by the page.
const importId = withPod && !embed && !attached ? params.get("import") : null;
const given = embed ? embedSession.files : importId ? await takeHandoff(importId).catch(() => undefined) : undefined;
const project = !withPod ? undefined : given ? filesProject(given.name, WORKSPACE_ROOT, importId?.slice(0, 4)) : openFromUrl(params, WORKSPACE_ROOT);
if (project) {
	// An embed's temporary pod has nothing of it at the next load: its URL keeps the project, made again then.
	if (!embed?.ephemeral) history.replaceState(history.state, "", urlWithFolder(new URL(location.href), project.folder));
	params.set("folder", project.folder);
}

// The service worker for the pod's extension resources, first: a first visit waits for it to take the page.
const remoteResourceProvider = withPod ? createRemoteResourceProvider() : undefined;

// Source mode (vscode-sources.ts): the workbench from VS Code's transpiled sources, which load
// their own CSS and have no message bundle.
const sources = (globalThis as { __WEBCODE_SOURCES__?: { product: Record<string, unknown> } }).__WEBCODE_SOURCES__;

/** The workbench's scripts. */
async function loadWorkbench(): Promise<WorkbenchModule> {
	(globalThis as { _VSCODE_FILE_ROOT?: string })._VSCODE_FILE_ROOT = VSCODE + "out/";
	if (!sources) {
		loadCss(VSCODE + "out/vs/workbench/workbench.web.main.internal.css");
		await loadMessages(VSCODE);
	}
	// Chromium, on a slow network: once the page's own fetch has it all (from the HTTP cache then).
	if (workbenchScript && !(await workbenchScript.fast)) await workbenchScript.loaded;
	// Once more if it fails, as a download of its own (a module's URL that failed fails again): in Chromium, where the
	// HTTP cache cannot keep the script (an in-memory cache: incognito windows, Playwright's contexts), one of the two
	// that read the same download fails with ERR_CACHE_WRITE_FAILURE, the page's fetch or this import.
	return import(/* @vite-ignore */ WORKBENCH_SCRIPT).catch((e) => {
		console.warn("[webcode] the workbench's script, once more:", e);
		return import(/* @vite-ignore */ WORKBENCH_SCRIPT + "?again");
	});
}
const workbenchModule = loadWorkbench();
// Whether the network is fast. Outside Chromium: the workbench is in within 5 s (its 5 MB at about 13-16 Mbit/s or more,
// and its module evaluated), or from the cache.
const fastNetwork = workbenchScript?.fast ?? Promise.race([
	workbenchModule.then(() => true, () => true),
	new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
]);

// The pod: it boots while the workbench loads (outside Chromium once the workbench is in: that says the network is
// fast), unless the network is slow (the workbench's script from the network at
// under 13-16 Mbit/s). Then the pod's assets (about 80 MB on a first visit) would share the link with it, and the first
// screen wait for them all: the pod boots once the workbench is there.
let pod: Promise<Pod> | undefined;
/** Why the pod's tools could not be registered at its boot (registerTools), if they could not. */
let toolsFailure: string | undefined;
if (attached) {
	// Booted by the page that shares it: WebCode's tools are registered in it here (once it is up, for a pod of its own too).
	pod = Promise.resolve(attached.pod);
	void attached.pod.tools.register([...TOOLS, RIPGREP_TOOL]).catch((e: { code?: string }) =>
		// A pod of an image without node or wpm (WebPod's default one: the node and node-fast images carry them) has none.
		e?.code === "ENOENT" || e?.code === "UNSUPPORTED"
			? console.info("[webcode] the pod's tools (git, Python, search): none, its image has no node or wpm (" + String((e as Error).message ?? e) + ")")
			: console.warn("[webcode] the pod's tools:", e),
	);
	// The server starts once needed (server.ts lazyServer): its chunks download then.
	downloadServerWhen(Promise.resolve());
	if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodePod?: Promise<Pod> }).webcodePod = pod;
	console.info("[webcode] attached to the pod of " + attached.from + (attached.github ? ", with its GitHub sign-in (" + attached.github.account.label + ")" : "") + (attached.partition ? ", in its partition" : ""));
} else if (withPod) {
	// ?podLog: all of WebPod's log (engine, FS and net Workers, host processes) on the console, not only warnings.
	const onLog = params.has("podLog") ? { onLog: (level: string, text: string) => console.info("[webpod " + level + "] " + text) } : {};
	const options = contributeNetworkBootOptions(contributeToolsBootOptions(contributeRemoteServicesBootOptions(contributeBootOptions({ id: podId, hostExec: { node: true, ...onLog }, ...onLog, ...(execution.frame ? { executionOrigin: execution.frame } : {}), ...(embed?.ephemeral ? { ephemeral: embed.ephemeral } : {}) }))));
	// The tools once the pod is up (registerTools): a failure to register them leaves the pod up without them. `tools: []`
	// in the boot, as the image's would be registered there otherwise.
	const { tools: podTools, ...rest } = options as Record<string, unknown> & { tools?: ToolLock[] };
	const boot = test?.podBootError ? () => Promise.reject(Object.assign(new Error(test.podBootError!.message), { code: test.podBootError!.code })) : () => bootPod({ ...rest, tools: [] }).then(async (p) => {
		toolsFailure = await registerTools(p, podTools ?? []);
		return p;
	});
	pod = fastNetwork.then((fast) => (fast ? undefined : workbenchModule.catch(() => undefined))).then(boot);
	// The server's tree (25 MB): on a fast network at once, on a slow one after the pod's assets (the files and a
	// terminal show sooner, Node extensions come a little later). A host-only pod's are host-exec's: then at once.
	const started = pod;
	downloadServerWhen(fastNetwork.then((fast) => (fast ? undefined : started.then((p) => (LINUX ? p.ready.guest : p.ready.host)))));
	// For tests (?e2e) and the console under vite dev.
	if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodePod?: Promise<Pod> }).webcodePod = pod;
	const booting = pod;
	tab?.onTakeover(async () => (await booting).dispose());
	pod.then(
		(p) => console.info("[webcode] pod " + podId + " ready", p),
		(e) => {
			console.error("[webcode] pod " + podId + " failed to boot", e);
			// WebPod could not confirm the pod's storage: the page says so, and nothing else is done to the pod. Going on in
			// another pod: a new id, the rest of the URL (its folder is this pod's) left out; an embed's project kept.
			if (isStorageError(e)) {
				const newPod = new URL(location.pathname + (embed ? query : ""), location.href);
				newPod.searchParams.set("pod", podParam && podParam !== "off" ? podParam.slice(0, 32) + "-" + Math.random().toString(36).slice(2, 6) : "pod-" + Math.random().toString(36).slice(2, 6));
				showStorageError(podId, e, { newPod: newPod.href, executionHost });
			}
		},
	);
}

preventPageZoom();

function loadCss(href: string): void {
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = href;
	document.head.appendChild(link);
}

/**
 * Fetches a large file and says early whether the network is fast: its body (as decoded) comes at 64 Mbit/s or more
 * between its first and third MB, about 13-16 Mbit/s of Brotli or gzip on the wire (or it comes from the cache). The
 * first MB is not timed: TCP starts slowly. A file shorter than that counts as fast, as does a failed fetch (the page
 * loads it again, as before).
 */
function probeNetwork(url: string): { fast: Promise<boolean>; loaded: Promise<void> } {
	let decide!: (fast: boolean) => void;
	const fast = new Promise<boolean>((resolve) => (decide = resolve));
	const loaded = (async () => {
		try {
			const res = await fetch(url);
			const reader = res.body!.getReader();
			let bytes = 0, from = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				bytes += value.byteLength;
				if (!from && bytes >= 1 << 20) from = performance.now();
				if (from && bytes >= 3 << 20) decide(((bytes - (1 << 20)) * 8) / Math.max(performance.now() - from, 1) / 1000 >= 64);
			}
		} catch (e) {
			console.warn("[webcode] the workbench's script:", e);
		}
		decide(true);
	})();
	return { fast, loaded };
}

async function main(): Promise<void> {
	const workbench = await workbenchModule;

	const webSocketFactory = pod && createWebSocketFactory(pod);
	const remoteAuthority = webSocketFactory ? "webpod+" + podId : undefined;
	// An embed has no extension gallery (docs/embedding.md), unless the site lists extensions of it to install.
	// On a site's partition, the workbench's frames are the sites' (extensions.ts: they frame neither the execution origin
	// nor the previews).
	const extensions = extensionOptions({ gallery: !embed || needsGallery(provision), site: !!attached?.partition });
	const provider = remoteAuthority
		? createWorkspaceProvider(params, remoteAuthority, WORKSPACE_ROOT, workbench.URI)
		: { workspace: undefined, trusted: true, open: async () => false };
	// An embed opens its project only: not another folder (Open Folder, Open Recent).
	const workspaceProvider = embed ? { ...provider, open: async () => false } : provider;
	// Terminals start in the folder the workbench opened.
	const opened = workspaceProvider.workspace && "folderUri" in workspaceProvider.workspace ? (workspaceProvider.workspace.folderUri as { path: string }).path : WORKSPACE_ROOT;
	const serverFiles = pod ? serverTreeFiles() : undefined;
	// The project's folder exists before the workbench reads it (the workbench's pod is this one): it is filled in later.
	const workbenchPod = pod && project ? pod.then(async (p) => {
		await p.fs.mkdir(project.folder, { recursive: true }).catch(() => {});
		if (given) await writeProjectFiles(p.fs, project.folder, given.files);
		return p;
	}) : pod;
	if (import.meta.env.DEV) (globalThis as { webcodeServerFiles?: unknown }).webcodeServerFiles = serverFiles;
	const options: ConstructionOptions = {
		commands: [
			...(embed ? [] : browserCommands((message) => void workbench.window.showInformationMessage(message))),
			// For the start page's repository field: whether ?repo= takes the text.
			{ id: "webcode.parseRepository", handler: (text: unknown) => typeof text === "string" && parseRepo(text) !== undefined },
		],
		// No sign-in in an embed, nor in another page's pod (attach mode: its extension host is that page's): no URL
		// callbacks, no GitHub device code flow (docs/embedding.md). The site may give its GitHub sign-in (the embed's
		// SDK, the page that shares its pod): then the workbench's secrets are in memory, with that session
		// (attachedGitHub.ts).
		...(embed || attached ? (github ? { secretStorageProvider: attachedSecrets(github) } : {}) : authOptions(workbench)),
		// The site's profile (an exported .code-profile): the workbench makes it and uses it.
		...(provision?.profile ? { profile: provision.profile } : {}),
		webviewEndpoint: extensions.webviewEndpoint,
		webcodeExtensions: extensions.webcodeExtensions,
		// Read by the workbench's language services (src/vs/workbench/services/webcode/browser/webcodeLanguages.ts).
		webcodeLanguages: { languages: LANGUAGES },
		remoteAuthority,
		webSocketFactory,
		remoteResourceProvider: remoteAuthority ? await remoteResourceProvider : undefined,
		workspaceProvider,
		// Every folder is under Workspace Trust (docs/workspace-trust.md): Restricted Mode until the user trusts it.
		enableWorkspaceTrust: true,
		productConfiguration: { ...sources?.product, ...extensions.productConfiguration },
		configurationDefaults: {
			// The build has no Copilot: hide the chat and inline suggestions it would provide.
			"chat.disableAIFeatures": true,
			// The secondary side bar is chat's: without it, an empty column (a third of an iPad's width).
			"workbench.secondarySideBar.defaultVisibility": "hidden",
			// Without chat, nothing reads its customization files: do not look for them (agents, skills, hooks,
			// instructions in ~/.copilot, ~/.claude, ~/.agents and the workspace). In the pod's home each look
			// is a request to the guest, at the moment the pod comes up and the server starts.
			"chat.promptFilesLocations": false,
			"chat.instructionsFilesLocations": false,
			"chat.modeFilesLocations": false,
			"chat.agentFilesLocations": false,
			"chat.agentSkillsLocations": false,
			"chat.hookFilesLocations": false,
			"chat.useAgentsMdFile": false,
			"chat.useNestedAgentsMdFiles": false,
			"chat.useClaudeMdFile": false,
			"chat.useAgentSkills": false,
			"chat.useHooks": false,
			"chat.useClaudeHooks": false,
			"github.copilot.chat.codeGeneration.useInstructionFiles": false,
			// The pod's shell profile (a login shell: /etc/profile and /etc/profile.d). Without a default, a browser on
			// another OS than the pod's (macOS, Windows, iOS) gets a generated profile of the shell alone, without -l.
			"terminal.integrated.defaultProfile.linux": "sh",
			// No modal at startup: the folder opens in Restricted Mode, with its banner (a folder from a URL may not have
			// its files yet; Install asks for trust).
			"security.workspace.trust.startupPrompt": "never",
			// Dark Modern, as VS Code on the desktop (VS Code for the Web defaults to a light theme): a default only, a theme
			// the user chose stays theirs.
			...(embed ? {} : { "workbench.colorTheme": "Dark Modern" }),
			...phoneConfigurationDefaults(),
			...extensions.configurationDefaults,
			...embed?.configurationDefaults,
			// The site's own (provision.ts: not Workspace Trust's).
			...provision?.settings,
			// A site's partition (attach.ts): the window's title says whose pod it is.
			...(attached?.partition ? { "window.title": "${dirty}${activeEditorShort}${separator}${rootName}${separator}" + new URL(attached.from).host + "${separator}${appName}" } : {}),
		},
		// The first colors, before the theme loads: the default theme's (an embed's ?theme= its own).
		initialColorTheme: { themeType: embed?.themeType ?? "dark" },
		// Read by the workbench's IWebCodeService (src/vs/workbench/services/webcode).
		webcode: workbenchPod ? { pod: workbenchPod, podId, workspaceRoot: opened, readOnlyTrees: serverFiles ? [serverFiles] : [], remoteEnvironment: { appRoot: SERVER_APP_ROOT }, openFromUrl: project, env: terminalEnv(), previewPage: new URL("preview.html", document.baseURI).href, storage: workbenchPod.then((p) => test?.podStorage ?? podStorage(p, executionHost)), constrainedDevice: constrainedDevice(), linux: LINUX, embed: embed && { files: embed.files.map((f) => opened + "/" + f), sidebar: embed.sidebar, terminal: embed.terminal, onPreview: (p: { port: number; url: string }) => embedSession.onPreview(p), ephemeral: !!embed.ephemeral }, ...(embed || attached ? {} : { pods: podsOf({ id: podId, pod: workbenchPod }) }) } : undefined,
	};
	workbench.create(document.body, options);
	void pod?.then(() => {
		if (toolsFailure) void workbench.window.showInformationMessage("The pod's tools (git, Python, search) could not be set up: " + toolsFailure + ". WebCode tries again in a minute or so; reload the page if they are still missing.");
	}, () => {});
	// The site's extensions, installed into the pod once the workbench is there (those it has already are left alone).
	if (provision?.extensions?.length && workbenchPod && remoteAuthority) void provideExtensions(workbench, provision.extensions, workbenchPod, remoteAuthority);
	// The embed's SDK drives the pod and the workbench from now on (embedChannel.ts).
	if (embed && workbenchPod) embedSession.attach({ pod: workbenchPod, folder: opened, executeCommand: (id, ...args) => workbench.commands.executeCommand(id, ...args) });
	// For tests (?e2e) and the console under vite dev: the workbench's commands, and its URI class.
	if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodeWorkbench?: unknown }).webcodeWorkbench = { commands: workbench.commands, URI: workbench.URI };
}

main().catch((e) => console.error("[webcode] the workbench failed to load", e));

/** Installs the site's extensions into the pod with the workbench's command (the gallery's, or a VSIX written into the pod). */
async function provideExtensions(workbench: WorkbenchModule, specs: NonNullable<NonNullable<typeof provision>["extensions"]>, pod: Promise<Pod>, authority: string): Promise<void> {
	try {
		// On a site's partition: none that runs in the browser, beside the site's pod (provision.ts, siteTabRefusal).
		const refuse = attached?.partition ? (e: (typeof specs)[number]) => siteTabExtension(e, location.origin + "/_gallery") : undefined;
		const { installed, failed } = await installExtensions(specs, await pod, (what, options) => workbench.commands.executeCommand(
			"workbench.extensions.installExtension",
			options.vsix ? workbench.URI.from({ scheme: "vscode-remote", authority, path: what }) : what,
			{ donotSync: true, ...(options.installPreReleaseVersion ? { installPreReleaseVersion: true } : {}) },
		), refuse);
		if (installed.length) console.info("[webcode] the site's extensions, installed: " + installed.join(", "));
		for (const f of failed) console.warn("[webcode] the site's extension " + f.what + " could not be installed: " + f.error);
		if (failed.length) void workbench.window.showInformationMessage("Extensions of the site could not be installed: " + failed.map((f) => f.what).join(", ") + ".");
	} catch (e) {
		console.warn("[webcode] the site's extensions:", e);
	}
}
