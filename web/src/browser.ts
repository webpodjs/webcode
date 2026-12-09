// The page as an app: installing it (a PWA: public/manifest.webmanifest) and the keyboard.
//
// Browsers keep some shortcuts for themselves (Ctrl/Cmd+W, T, N, Tab...). The workbench does not take them by
// default in a browser tab (VS Code's web keybindings avoid them), and takes them all in an installed app's window
// and in full screen. In full screen the page asks for the keyboard (Keyboard Lock), so that the browser lets the
// editor have those keys too; in an installed app's window it asks as well, where the browser allows it.

/** `beforeinstallprompt` (Chromium): kept to show the browser's install prompt on the command. */
interface InstallPrompt extends Event {
	prompt(): Promise<void>;
	readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface KeyboardLock {
	lock(keys?: string[]): Promise<void>;
	unlock(): void;
}

let installPrompt: InstallPrompt | undefined;

const keyboard = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;

function standalone(): boolean {
	return ["standalone", "window-controls-overlay", "fullscreen"].some((mode) => matchMedia("(display-mode: " + mode + ")").matches);
}

/** Asks for the keyboard when the page is in full screen or an app window; gives it back when not. */
function updateKeyboardLock(): void {
	if (!keyboard?.lock) return;
	if (document.fullscreenElement || standalone()) {
		keyboard.lock().catch(() => { /* not allowed here (an app window outside full screen, in some browsers) */ });
	} else {
		keyboard.unlock();
	}
}

/** Starts listening; call once, early. */
export function setUpBrowserIntegration(): void {
	addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		installPrompt = event as InstallPrompt;
	});
	addEventListener("appinstalled", () => (installPrompt = undefined));
	document.addEventListener("fullscreenchange", updateKeyboardLock);
	for (const mode of ["standalone", "window-controls-overlay"]) matchMedia("(display-mode: " + mode + ")").addEventListener("change", updateKeyboardLock);
	updateKeyboardLock();
}

/** How to install the app in this browser, when it does not offer a prompt. */
function installHint(): string {
	const ua = navigator.userAgent;
	if (/iPhone|iPad|iPod/.test(ua)) return "In Safari, tap Share, then Add to Home Screen.";
	if (/Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return "In Safari, choose File > Add to Dock.";
	if (/Firefox\//.test(ua)) return "Firefox does not install web apps; Chrome, Edge and Safari do.";
	return "Use the install button in the address bar, or the browser's menu: Install WebCode (Chrome), Apps > Install this site as an app (Edge).";
}

/** The workbench's commands for the app (IWorkbenchConstructionOptions.commands). */
export function browserCommands(notify: (message: string) => void): { id: string; label: string; handler: () => unknown }[] {
	return [
		{
			id: "webcode.installApp",
			label: "WebCode: Install App",
			handler: () => {
				if (standalone()) {
					notify("WebCode is running as an installed app.");
				} else if (installPrompt) {
					const prompt = installPrompt;
					installPrompt = undefined;
					// The browser's dialog; it answers in prompt.userChoice.
					void prompt.prompt().catch(() => { });
				} else {
					notify(installHint());
				}
			},
		},
	];
}
