// The WebCode page: boots the pod and the web workbench in parallel.
//
// Query parameters: ?pod=<id> picks the pod (default "default"); ?pod=off opens the plain web
// workbench without a pod; ?folder=<path>, ?workspace=<path> or ?ew=true what it opens (workspace.ts); ?repo=<git
// repository> or ?template=<name> a project to clone or create, then open (openFromUrl.ts).
import type { Pod } from "@webpodjs/sdk";
import { bootPod } from "virtual:webpod";
import { createRemoteResourceProvider } from "./remoteResources";
import { contributeRemoteServicesBootOptions } from "./remoteServices";
import { SERVER_APP_ROOT, contributeBootOptions, createWebSocketFactory, terminalEnv } from "./server";
import { authOptions } from "./auth";
import { browserCommands, setUpBrowserIntegration } from "./browser";
import { extensionOptions } from "./extensions";
import { LANGUAGES, loadMessages } from "./languages";
import { serverTreeFiles } from "./serverFiles";
import { contributeToolsBootOptions } from "./tools";
import { contributeNetworkBootOptions } from "./network";
import { holdPod } from "./tabs";
import { phoneConfigurationDefaults, preventPageZoom } from "./phone";
import { createWorkspaceProvider } from "./workspace";
import { isFromUrl, openFromUrl, parseRepo, rememberFromUrl, urlWithFolder } from "./openFromUrl";
import type { ConstructionOptions, WorkbenchModule } from "./workbench";

const VSCODE = new URL(__WEBCODE_VSCODE_PATH__, document.baseURI).href;
const WORKSPACE_ROOT = "/workspace";

const params = new URL(location.href).searchParams;
const podParam = params.get("pod");
const podId = podParam && podParam !== "off" ? podParam : "default";

// Installing the app, the keyboard in full screen (browser.ts).
setUpBrowserIntegration();

// One tab per pod: wait until this tab has the pod before anything boots it.
const tab = podParam !== "off" ? await holdPod(podId) : undefined;

// ?repo= / ?template=: the project's folder is what the workbench opens; the page's URL becomes that folder's, so that a
// reload opens it as it is (the workbench clones or creates it: openFromUrl.ts).
const project = podParam !== "off" ? openFromUrl(params, WORKSPACE_ROOT) : undefined;
if (project) {
	rememberFromUrl(podId, project.dir);
	history.replaceState(history.state, "", urlWithFolder(new URL(location.href), project.folder));
	params.set("folder", project.folder);
}

// The service worker for the pod's extension resources, first: a first visit waits for it to take the page.
const remoteResourceProvider = podParam !== "off" ? createRemoteResourceProvider() : undefined;

// Source mode (vscode-sources.ts): the workbench from VS Code's transpiled sources, which load
// their own CSS and have no message bundle.
const sources = (globalThis as { __WEBCODE_SOURCES__?: { product: Record<string, unknown> } }).__WEBCODE_SOURCES__;

/** The workbench's scripts (index.html preloads them): from the page's start. */
async function loadWorkbench(): Promise<WorkbenchModule> {
	(globalThis as { _VSCODE_FILE_ROOT?: string })._VSCODE_FILE_ROOT = VSCODE + "out/";
	if (!sources) {
		loadCss(VSCODE + "out/vs/workbench/workbench.web.main.internal.css");
		await loadMessages(VSCODE);
	}
	return import(/* @vite-ignore */ VSCODE + "out/vs/workbench/workbench.web.main.internal.js");
}
const workbenchModule = loadWorkbench();

// A first visit downloads the workbench (5 MB) before the pod's assets (about 80 MB): on a slow network they would
// share its bandwidth, and the first screen would wait for them all. Afterwards most comes from the HTTP cache (also
// after an update, the pod's assets mostly) and the pod boots alongside the workbench.
const VISITED = "webcode.visited";
const firstVisit = !localStorage.getItem(VISITED);
void workbenchModule.then(() => localStorage.setItem(VISITED, "1"), () => {});

// The pod: it boots while the workbench loads (on a first visit, once it has).
let pod: Promise<Pod> | undefined;
if (podParam !== "off") {
	// ?podLog: all of WebPod's log (engine, FS and net Workers, host processes) on the console, not only warnings.
	const onLog = params.has("podLog") ? { onLog: (level: string, text: string) => console.info("[webpod " + level + "] " + text) } : {};
	const options = contributeNetworkBootOptions(contributeToolsBootOptions(contributeRemoteServicesBootOptions(contributeBootOptions({ image: "node-fast", id: podId, hostExec: { node: true, ...onLog }, ...onLog }))));
	pod = (firstVisit ? workbenchModule.catch(() => undefined) : Promise.resolve()).then(() => bootPod(options));
	// For tests (?e2e) and the console under vite dev.
	if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodePod?: Promise<Pod> }).webcodePod = pod;
	const booting = pod;
	tab?.onTakeover(async () => (await booting).dispose());
	pod.then(
		(p) => console.info("[webcode] pod " + podId + " ready", p),
		(e) => console.error("[webcode] pod " + podId + " failed to boot", e),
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
 * Whether the workbench's script came fast: from the HTTP cache, or at 16 Mbit/s or more (5 MB in 2.5 s). Browsers that
 * do not say (no resource timing, no transfer size) count as fast.
 */
function fastNetwork(): boolean {
	const e = performance.getEntriesByName(VSCODE + "out/vs/workbench/workbench.web.main.internal.js")[0] as PerformanceResourceTiming | undefined;
	if (!e || !e.transferSize) return true;
	const ms = e.responseEnd - e.responseStart;
	return ms <= 0 || (e.encodedBodySize * 8) / ms / 1000 >= 16;
}

async function main(): Promise<void> {
	const workbench = await workbenchModule;

	// On a slow network the server's tree (25 MB) downloads after the pod's assets: the workbench shows the files and
	// a terminal sooner, Node extensions come a little later. On a fast one (or from the cache) at once.
	const webSocketFactory = pod && createWebSocketFactory(pod, fastNetwork() ? Promise.resolve() : pod.then((p) => p.ready.guest));
	const remoteAuthority = webSocketFactory ? "webpod+" + podId : undefined;
	const extensions = extensionOptions();
	const workspaceProvider = remoteAuthority
		? createWorkspaceProvider(params, remoteAuthority, WORKSPACE_ROOT, workbench.URI)
		: { workspace: undefined, trusted: true, open: async () => false };
	// Terminals start in the folder the workbench opened.
	const opened = workspaceProvider.workspace && "folderUri" in workspaceProvider.workspace ? (workspaceProvider.workspace.folderUri as { path: string }).path : WORKSPACE_ROOT;
	const serverFiles = pod ? serverTreeFiles() : undefined;
	// A folder that came from a URL (openFromUrl.ts) is under Workspace Trust: Restricted Mode, without the startup
	// prompt (its files may not be there yet), until the user trusts it. Other folders as before: trusted.
	const trustRequired = remoteAuthority !== undefined && isFromUrl(podId, opened);
	// The project's folder exists before the workbench reads it (the workbench's pod is this one): it is filled in later.
	const workbenchPod = pod && project ? pod.then(async (p) => { await p.fs.mkdir(project.folder, { recursive: true }).catch(() => {}); return p; }) : pod;
	if (import.meta.env.DEV) (globalThis as { webcodeServerFiles?: unknown }).webcodeServerFiles = serverFiles;
	const options: ConstructionOptions = {
		commands: [
			...browserCommands((message) => void workbench.window.showInformationMessage(message)),
			// For the start page's repository field: whether ?repo= takes the text.
			{ id: "webcode.parseRepository", handler: (text: unknown) => typeof text === "string" && parseRepo(text) !== undefined },
		],
		...authOptions(workbench),
		webviewEndpoint: extensions.webviewEndpoint,
		webcodeExtensions: extensions.webcodeExtensions,
		// Read by the workbench's language services (src/vs/workbench/services/webcode/browser/webcodeLanguages.ts).
		webcodeLanguages: { languages: LANGUAGES },
		remoteAuthority,
		webSocketFactory,
		remoteResourceProvider: remoteAuthority ? await remoteResourceProvider : undefined,
		workspaceProvider,
		enableWorkspaceTrust: trustRequired,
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
			...(trustRequired ? { "security.workspace.trust.startupPrompt": "never" } : {}),
			...phoneConfigurationDefaults(),
			...extensions.configurationDefaults,
		},
		// Read by the workbench's IWebCodeService (src/vs/workbench/services/webcode).
		webcode: workbenchPod ? { pod: workbenchPod, podId, workspaceRoot: opened, readOnlyTrees: serverFiles ? [serverFiles] : [], remoteEnvironment: { appRoot: SERVER_APP_ROOT }, openFromUrl: project, env: terminalEnv() } : undefined,
	};
	workbench.create(document.body, options);
	// For tests (?e2e) and the console under vite dev: the workbench's commands, and its URI class.
	if (import.meta.env.DEV || params.has("e2e")) (globalThis as { webcodeWorkbench?: unknown }).webcodeWorkbench = { commands: workbench.commands, URI: workbench.URI };
}

main().catch((e) => console.error("[webcode] the workbench failed to load", e));
