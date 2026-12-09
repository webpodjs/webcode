# WebCode in the browser

## Installing it as an app

WebCode is an installable web app (`web/public/manifest.webmanifest`): its own window, without the browser's tabs and address bar, and the keyboard shortcuts the browser would otherwise take (below).

- Chrome, Edge: the install button in the address bar, or the command **WebCode: Install App** (Command Palette), which shows the browser's install dialog.
- Safari on macOS: File > Add to Dock. On iPhone and iPad: Share > Add to Home Screen.
- Firefox does not install web apps.

The app opens the same address as the page (`start_url` and `scope` are the page's folder). Launching it again goes to the window it has open (`launch_handler`), in keeping with one tab per pod. With `window-controls-overlay` (Chrome, Edge) the editor's title bar takes the window's.

## The keyboard

Browsers keep some shortcuts for themselves. In a browser tab:

| Shortcut | What the browser does | In WebCode instead |
|---|---|---|
| Ctrl/Cmd+N | new browser window | New File: Ctrl+Alt+N (macOS: Cmd+Alt+N; Windows: Ctrl+K N) |
| Ctrl/Cmd+Shift+N | new private window | New Window: Ctrl+Alt+Shift+N (Windows: Ctrl+K Shift+N) |
| Ctrl/Cmd+W | closes the tab (WebCode asks first, `window.confirmBeforeClose`) | close the editor with its tab's ×, or Ctrl+F4 on Windows |
| Ctrl/Cmd+T | new tab | Go to Symbol in Workspace from the Command Palette (`#` in Quick Open) |
| Ctrl+Tab | next browser tab | the editor list: Ctrl+K Ctrl+P (Show All Editors) |
| Ctrl/Cmd+1…9 | the tab of that number | not bound by default in a browser tab: bind them in Keyboard Shortcuts |

VS Code's web keybindings avoid these by default. They work as on the desktop:

- in the installed app's window: the workbench treats the keyboard as its own there;
- in full screen (F11, or View > Appearance > Full Screen): the page asks the browser for the keyboard (Keyboard Lock, Chrome and Edge), so that Ctrl/Cmd+W, T, N reach the editor. Esc held down leaves full screen.

The page also asks for the keyboard in the app's window; whether the browser grants it outside full screen depends on the browser.

## Checks

`test/e2e/app.mjs` checks, in Chromium, the web manifest, that the browser finds the page installable, the icons and the install command. What needs a person at the keyboard: that the shortcuts above reach the editor in full screen and in the app's window.
