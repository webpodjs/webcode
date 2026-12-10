# WebCode SDK

Shows a project in WebCode on a page: an iframe of WebCode's embed page, driven over a `MessagePort` (its files, commands, previews, problems), or a project opened in WebCode in a tab of its own. No dependencies. WebCode serves the same module at `https://webpod.top/embed/sdk.js`.

```js
import { embed, open } from "https://webpod.top/embed/sdk.js";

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

See [docs/embedding.md](../docs/embedding.md) for the options, what an embed is, and what the embedding page needs (cross-origin isolation, outside Chromium).
