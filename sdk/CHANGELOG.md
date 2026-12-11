# Changelog

The versions of `@webpodjs/webcode-sdk`, and the WebCode each needs at `origin`.

## 0.1.0

The first version on npm, the SDK of WebCode 0.2.0 (its `/embed/sdk.js`). Needs WebCode 0.2.0 or later.

- `embed(element, options)`: the embed page in an iframe, and a VM to drive it: `vm.fs`, `vm.run`, `vm.onPreview`, `vm.diagnostics()`, `vm.editor.open`, `vm.destroy()`.
- `embedUrl(options)`: the embed page's URL, for a page that writes the iframe itself.
- `open(project)`: the project in WebCode in a tab of its own; a project of files through the handoff page.
