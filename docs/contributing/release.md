# Releasing WebCode

WebCode's version is its own (`0.1.0`), not VS Code's (the upstream release it is built on, `upstream.json`). It is
`webcodeVersion` in `product/product.json`, the one place it is written: the build puts it into `dist/manifest.json`
(`version`, with VS Code's as `vscodeVersion`), the About dialog (patch `webcode-version`) and the start page's
footer show it. `productService.version` stays VS Code's: extensions' `engines.vscode`, the gallery and the language
packs compare with it.

Branches: work goes to `develop` (pull requests); `main` is what was released; a release is a tag `v<version>` on
`main`. Production (code.webpod.top and *.webpodjs.com, [deploy/README.md](../../deploy/README.md)) is deployed from a tag,
by hand.

## Prepare (on develop)

1. `webcodeVersion` in `product/product.json` is the new version ([semver](https://semver.org): `0.2.0`, or
   `0.2.0-rc.1` for a pre-release, which the GitHub Release marks as one).
2. The release notes: `docs/release-notes/<version>.md` (English) and `docs/release-notes/<version>.zh-CN.md`: what
   is new, what was fixed, the known issues, and the versions (WebCode, VS Code, WebPod: `web/webpod.json`).
3. The known limitations in `README.md` and on the start page (`webcodeWelcome.ts`, with its translations in
   `i18n/`) say what is true of this version.
4. CI is green on `develop` (the smoke tests in Chromium and WebKit) and the release was tried on staging
   (`sh deploy/deploy.sh --env staging app`, with the cdn of the same build: deploy/README.md, "Deploy"), the
   embedding too: `node test/e2e/embed-example.mjs` (Chromium), and `--browser webkit --isolated`.

## Tag

Merge `develop` into `main` (a pull request from `develop` to `main`, merged with a merge commit), then tag the merge
on `main`:

```sh
git fetch origin
git checkout main && git pull --ff-only origin main
git tag -a v0.1.0 -m "WebCode 0.1.0"
git push origin v0.1.0
```

The tag's push runs the build workflow (`.github/workflows/build.yml`) on the tag: the build and its tests, as on
`develop`; it fails at its start when the tag is not `v` + `webcodeVersion` or the release notes are missing. The
build is not made again when a successful run of a push to `main` or `develop` built the same tree (the merge's run on
`main`, once it passed) and its `webcode-dist` is still kept (7 days): the tag takes that build, which its
`manifest.json` names by that run's commit, and the job summary links the run. Otherwise the tag is built. The tests run
on it either way. Push the tag once the merge's run on `main` passed, or the tag is built again. Once
the build passed, its `release` job makes the GitHub Release of the tag, titled "WebCode <version>", with the
English release notes (and a link to the Chinese ones) and two files:

- `webcode-<version>-dist.tar.gz`: the build's `dist/` (`web`, `exec`, `server`, `server-pack`,
  `manifest.json`), as CI's `webcode-dist` artifact;
- `SHA256SUMS`.

Run again (Re-run jobs), it uploads the files again to the Release it made. It deploys nothing.

A tag is not moved: a release that needs a fix is a new version (`0.1.1`), through `develop` and `main` again.
`main` is merged back into `develop` if anything was committed to it alone.

## Deploy

From the tag, with the Release's build, logged in with `npx wrangler login` or `CLOUDFLARE_API_TOKEN` (and
`CLOUDFLARE_ACCOUNT_ID`):

```sh
git checkout v0.1.0
gh release download v0.1.0 -p 'webcode-0.1.0-dist.tar.gz' -p SHA256SUMS
sha256sum -c SHA256SUMS
mkdir -p dist && tar -xzf webcode-0.1.0-dist.tar.gz -C dist
sh deploy/deploy.sh --env production        # the cdn (*.webpodjs.com), then the app (code.webpod.top)
```

`deploy.sh` builds the page again with production's addresses (it needs Node and `npm ci` in `web/`; the workbench
and the server are the Release's), stages the two sites, runs their tests and deploys the cdn first. It takes the workbench
from `dist/web/vscode/<commit>` when `lib/vscode-web` is another build's (an earlier deploy's), and it stops before
deploying anything unless the workbench, the server, the server pack and the frames are all of `dist/manifest.json`'s
commit: a page whose workbench is another build's cannot connect to its server. Or, without a
checkout: Actions, the build workflow, Run workflow from the tag (Use workflow from: Tags, `v0.1.0`) with
`deploy: production`, which takes the build of the same tree or builds the tag, as the tag's push does (above), and
deploys that build (the repository's `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` secrets).

Then check production: the start page's footer and Help > About show the version; open a template, run
`npm install` and `npm run dev`, open the preview; clone a repository. A site's tab on its pod, in its partition:
`WEBCODE_URL=https://code.webpod.top node test/e2e/site-tab.mjs` (staging's too: `https://staging.webpod.top`). The execution origin
(`webpodexec.top/webpod/v<WebPod version>/`) and the previews' (`*.webpodsandbox.top`) are WebPod's, versioned:
a release that moves to another WebPod version needs that version deployed there first.

## Staging

Every push to `develop` whose build passed its tests is deployed to staging (`staging.webpod.top`, its frames on
`*.webpodjs.com/stg/`: deploy/README.md, "Deploy") by the build workflow's `deploy-staging` job, from that build's
`webcode-dist` (`sh deploy/deploy.sh --env staging`). One deploy runs at a time; a newer push's waits for it. Run
workflow with `deploy: staging` deploys a branch's build there by hand. Production stays by hand, from a tag (above).

The job needs two secrets of the repository (Settings, Secrets and variables, Actions; or `gh secret set <name> -R
webpodjs/webcode`), or of its `staging` environment; without them it deploys nothing and leaves a warning:

- `CLOUDFLARE_API_TOKEN`: a token of WebCode's Cloudflare account (My Profile, API Tokens, Create Token, the "Edit
  Cloudflare Workers" template), its account resources that account and its zone resources the zones `webpod.top` and
  `webpodjs.com` (Workers Scripts: Edit on the account, Workers Routes: Edit on the zones). Staging's Worker is a Custom
  Domain of `webpod.top`: if attaching it fails for want of a permission, add DNS: Edit on `webpod.top`.
- `CLOUDFLARE_ACCOUNT_ID`: the account's id (Workers & Pages, on the right).

Run workflow with `deploy: production` uses the same secrets.

## The SDK on npm

The embedding SDK, `sdk/` ([embedding.md](../embedding.md), "The SDK"), is also the npm package `@webpodjs/webcode-sdk`. Its
version is its own, `version` in `sdk/package.json`, apart from WebCode's: it changes when the SDK does
([semver](https://semver.org); before 1.0, a change that breaks a page using it is a new minor version, `0.2.0`).
WebCode serves the SDK of its own commit at `/embed/sdk.js`, whatever the package's version.

Its users talk to a deployed WebCode, production's by default: a release of WebCode keeps its embed page answering the
SDKs published before it (the messages of `web/src/embedChannel.ts` and `handoff.ts`, with their `version`). A
version of the SDK that needs a newer embed page is published once that WebCode is in production, and
`sdk/CHANGELOG.md` says which version it needs.

To publish a version:

1. On `develop`: `version` in `sdk/package.json` (and `npm install` in `sdk/`, for its `package-lock.json`), and
   its entry in `sdk/CHANGELOG.md`. CI's "SDK tests and package" step packs it as it will be published.
2. Once it is on `main` (with a WebCode release, or a pull request from `develop` to `main` of its own), tag it:

   ```sh
   git checkout main && git pull --ff-only origin main
   git tag -a sdk-v0.1.0 -m "WebCode SDK 0.1.0"
   git push origin sdk-v0.1.0
   ```

   The tag does not start a build (the build workflow's tags are `v*`).
3. Actions, the Publish SDK workflow (`.github/workflows/publish-sdk.yml`), Run workflow from the tag (Use workflow
   from: Tags, `sdk-v0.1.0`): first without `publish` (a dry run: the tests, the package's files, `npm publish
   --dry-run`), then with it. It publishes only from the tag `sdk-v` + `sdk/package.json`'s version, a version npm does
   not have yet; one with a pre-release part (`0.2.0-rc.1`) under the dist-tag `next`, otherwise `latest`. The
   package is the run's `webcode-sdk` artifact too.

It publishes with npm trusted publishing (OIDC, npm 11.5.1 or later, with provenance), no token: the package has, in
its settings on npmjs.com (Settings, Trusted Publisher), a trusted publisher of GitHub Actions with the organization
`webpodjs`, the repository `webcode` and the workflow `publish-sdk.yml` (no environment). Its `repository.url` must
stay `github.com/webpodjs/webcode`. A package that is not on npm yet has no settings: if npmjs.com does not let the
`@webpodjs` organization add the trusted publisher before the first version, that version is published by hand by
one of the organization's owners (`npm login`), from the dry run's artifact:

```sh
gh run download <run id> -R webpodjs/webcode -n webcode-sdk
npm publish ./webpodjs-webcode-sdk-0.1.0.tgz --access public
```

then the trusted publisher is added, and the package's Publishing access set to "Require two-factor authentication and
disallow tokens": the next versions go through the workflow, with provenance.

## Roll back

A deploy replaces each site's files, and the app's page asks the cdn for the frames of its own commit: the app and the
cdn go back together, the cdn first.

- **To the previous release**: deploy its tag as above (`git checkout v<previous>`, its Release's build,
  `sh deploy/deploy.sh --env production`).
- **Faster, to the Workers' previous versions** (Cloudflare keeps them, their static assets with them):

  ```sh
  (cd deploy/cdn && npx wrangler deployments list --env production)   # the versions, to pick one
  (cd deploy/cdn && npx wrangler rollback --env production)            # the cdn's previous version, or <version-id>
  (cd deploy/app && npx wrangler rollback --env production)            # then the app's
  ```

A rollback does not touch the users' data: projects, settings and installed extensions are in their browsers' storage
and their pods. Tabs open on the rolled-back version lose their frames (webviews, the web extension host) until they
are reloaded. The GitHub Release stays; mark it as such in its notes if it should not be used.
