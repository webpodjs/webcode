# Phones and touch

VS Code's workbench has no layout for a phone: on an iPhone upright (about 390 px), the side bar and the editor area
each got a third of the width. WebCode adds:

| What | Where | When |
|---|---|---|
| Settings for a small screen: no gaps between the parts (`window.density.layout` `compact`), a narrower activity bar, one editor tab, no breadcrumbs or minimap, word wrap | `web/src/phone.ts` (configuration defaults: a user's settings still win) | a phone: the screen's shorter side under 600 px, the device's, so turning it changes nothing |
| The narrow layout: one part at a time. The side bar takes the editor area's place when it shows; opening a file (or the panel) brings the editor area back, and so does tapping the side bar's icon in the activity bar again. The panel and the secondary side bar start hidden. Quick input spans the window. | `contrib/webcode/browser/narrowLayout.ts` (context key `webcodeNarrowLayout`, class `webcode-narrow`), patch `side-bar-replaces-editor` | the main window narrower than 600 px, followed as it changes (turning a phone, resizing a window) |
| Larger touch targets: rows of the explorer, open editors, search, SCM, tree views and quick input 32 px instead of 22; the icon buttons of the title bar, the side bar's, panel's and editor's titles 26 px | patch `touch-row-height`, `contrib/webcode/browser/media/narrowLayout.css` | the primary pointer is a finger (`pointer: coarse`), decided when the page loads |
| The page does not zoom: Safari's pinch (`gesturestart`, `user-scalable=no` being ignored there); on Android the keyboard resizes the page (`interactive-widget=resizes-content`), so the workbench lays out above it | `web/src/phone.ts`, `web/index.html` | always |

On iOS the workbench already follows the visual viewport when the keyboard opens (VS Code's `getClientArea` and its
resize listener on `visualViewport`).

The smoke test checks the narrow layout on an emulated iPhone (`test/e2e/smoke.mjs`, `phone`).

## Where the pods are kept on iPhone and iPad

iOS's and iPadOS's WebKit, which every browser there uses, clears all the storage of a frame of another site when the
browser ends (Safari quit, or ended by the system). WebPod's execution origin is such a frame (`webpodexec.top`): the
pods would be gone at the next start. So on an iPhone or iPad (an iPhone, iPad or iPod in the user agent, or a Mac's
with a touch screen, as iPadOS gives by default) the page runs its pods in the execution origin on WebCode's own site,
`exec.webpod.top`, whose storage is first-party and is kept (`web/src/execOrigin.ts`; deploy/README.md, "The execution
origin on iPhone and iPad"). The cost: the pods' code (npm packages, extensions) is then on webpod.top's site, where it
could set cookies for it (WebCode uses none); the start page says so. A pod's files are in the storage of the execution
origin it runs in: pods made in a desktop browser's `webpodexec.top` are not those of an iPad's `exec.webpod.top`.

## Not checked on a device yet

Emulation (Playwright's iPhone and iPad profiles, Chromium and WebKit) shows the layout; these need a phone or the iOS
simulator in the foreground:

- the soft keyboard: the editor and the terminal lay out above it, the cursor stays in view, no page scroll is left
  behind when it closes;
- pinch and double tap: the page does not zoom; the editor's own touch scrolling and selection still work;
- tapping: the explorer's rows, the tabs' close buttons and the toolbars' buttons at their new sizes; long press for
  context menus;
- a hardware keyboard on an iPad: the shortcuts Safari keeps (Cmd+T, W, N, L, R, Q) and the ones that reach the
  workbench;
- turning the phone while the side bar is open.
