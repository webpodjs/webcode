# WebCode SDK

Shows a project in [WebCode](https://code.webpod.top) on a page: an iframe of WebCode's embed page, driven over a `MessagePort` (its files, commands, previews, problems), or a project opened in WebCode in a tab of its own. One ES module, no dependencies, with its types.

```sh
npm install @webpodjs/webcode-sdk
```

```js
import { embed, open } from "@webpodjs/webcode-sdk";

const vm = await embed("demo", {
  project: { files: { "package.json": '{"scripts":{"start":"node index.js"}}', "index.js": "console.log('hello')" }, name: "demo" },
  openFile: "index.js",
  terminal: false,
});
await vm.fs.writeFile("index.js", "console.log('hello again')");
const run = vm.run("node", ["index.js"]);
for await (const text of run.output) console.log(text);
console.log("exit", await run.exit);
```

Without a bundler, WebCode serves the same module at `https://code.webpod.top/embed/sdk.js`, of the same version as its embed page:

```js
import { embed, open } from "https://code.webpod.top/embed/sdk.js";
```

See [Embedding WebCode](https://github.com/webpodjs/webcode/blob/main/docs/embedding.md) for the options, what an embed is, and what the embedding page needs (cross-origin isolation, outside Chromium).

## Versions

The package has its own version, apart from WebCode's: it changes when the SDK does. It talks to the embed page of the WebCode at `origin` (`https://code.webpod.top` by default, which is always WebCode's latest release; SDK 0.2.0 and earlier default to `https://webpod.top`, whose embed page stays WebCode's), and needs WebCode 0.2.0 or later there (0.3.0 for `ephemeral`, `linux` and `destroy({ deleteStorage })`; 0.5.0 for a pod of the page's: `embed(element, { pod })`, `openOnPod`; 0.6.0 for `openOnPod`'s `github`; 0.7.0 for the rest of what a site gives, `github`, `settings`, `profile`, `extensions`, and a site's partition for `openOnPod`). A WebCode release keeps the embed page answering the SDKs published before it; a version of the SDK that needs a newer embed page says so in [CHANGELOG.md](https://github.com/webpodjs/webcode/blob/main/sdk/CHANGELOG.md), with the WebCode version it needs.
