// Phones: settings for a screen a few hundred pixels wide, and the page's zoom (the workbench's narrow layout follows the window itself,
// contrib/webcode/browser/narrowLayout.ts).

/** A phone: the screen's shorter side under 600 CSS px. The device's, not the window's: turning it changes nothing. */
export function isPhone(): boolean {
	return Math.min(screen.width, screen.height) < 600;
}

/** Default settings on a phone (a user's settings still win). */
export function phoneConfigurationDefaults(): Record<string, unknown> {
	if (!isPhone()) return {};
	return {
		// No gaps between the parts, and a narrower activity bar.
		"window.density.layout": "compact",
		"workbench.activityBar.compact": true,
		// One tab, no breadcrumbs, no minimap: the editor's width and height go to the text.
		"workbench.editor.showTabs": "single",
		"breadcrumbs.enabled": false,
		"editor.minimap.enabled": false,
		"editor.wordWrap": "on",
	};
}

/**
 * Safari zooms the page with two fingers whatever the viewport says (user-scalable=no is ignored since iOS 10): the
 * workbench would go off the screen. Its gesture events (Safari only) say a pinch begins.
 */
export function preventPageZoom(): void {
	document.addEventListener("gesturestart", (e) => e.preventDefault());
}
