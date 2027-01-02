# Releasing

Appwalk uses [release-please](https://github.com/googleapis/release-please) for versioning and [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) (OIDC) for publishing. There is no manual `npm version` or `npm publish` step.

## How a release happens

1. Every PR merged into `main` must have a title in [Conventional Commits](https://www.conventionalcommits.org/) form (`feat: ...`, `fix: ...`, `feat!: ...` for a breaking change). Only the squash-merge commit message (= the PR title) matters — commits inside the branch can be messy.
2. On every push to `main`, the `release-please` workflow opens or updates a single standing **Release PR** (`chore(main): release X.Y.Z`) that bumps `package.json`, `.release-please-manifest.json`, and `CHANGELOG.md` based on the commits since the last release. The workflow also assigns that PR to the maintainer.
3. When you're ready to ship what's in the Release PR:
   - Optionally curate `CHANGELOG.md` on that PR's branch for a cleaner entry (release-please's raw commit list is functional but verbose). Any manual edit is only safe if nothing else gets merged to `main` before you merge the Release PR — another push re-runs release-please and force-pushes the branch, wiping manual edits.
   - Merge the Release PR (squash). Repo rulesets require a review that, as sole maintainer, you can't give yourself — use the admin bypass option in the merge UI.
4. Merging creates tag `vX.Y.Z` and a GitHub Release. The tag push triggers `.github/workflows/release.yml`. Its job `publish` waits until you open the run on the Actions tab and choose **Review deployments**, tick `npm`, and **Approve and deploy**. It then typechecks, lints, builds, tests, packs, and publishes the packed file with `npm publish ./kubstack-appwalk-*.tgz --provenance --access public`. A plain `npm publish` is refused: it would list the bundled AI SDKs as dependencies again (see `scripts/bundled-packages.mjs`).
5. Publishing authenticates via OIDC trusted publishing configured on npmjs.com (package settings → Trusted Publisher → GitHub Actions, repo `kubstack/appwalk`, workflow `release.yml`, environment `npm`, "Allow npm publish" enabled) — no token involved.
6. After the package is on npm, the same workflow builds the [plugin](../docs/architecture.md#the-plugin) for exactly that version and pushes it to the branch `plugin`. Nobody edits that branch, and nothing else has a place there. It also attaches the same files to the GitHub Release as `appwalk-plugin.zip`, which people upload to ChatGPT. Until the job is done, the newest release has no such file. If only this job fails, run it again: the package is already out and stays as it is.

## Before a release

- `NPM_BROWSER_VERSION` in `src/chat/browser.ts` is the exact version of `@sparticuz/chromium` that the chat installs where no other browser starts. When [a newer one](https://www.npmjs.com/package/@sparticuz/chromium) is out, try it on Linux: with no other browser installed, a walk has to open a page and take a picture of it. Raise the version only then.
- The approval above comes from the [environment](https://github.com/kubstack/appwalk/settings/environments) `npm` of the repository, with the maintainer as its required reviewer. GitHub creates a missing environment by itself, without any reviewer, so it has to be there before the tag is.

The actions in `.github/workflows` are pinned to a commit, with the version in a comment. Dependabot raises both.

## The plugin directories

The plugin is submitted once to each directory, from an account that owns it. Its manifest links to https://appwalk.dev/privacy, which has to be live by then. After that:

- **Claude** follows the branch `plugin` and checks every new version by itself. The submission is on [claude.ai/directory/manage](https://claude.ai/directory/manage), with the repository `kubstack/appwalk`, no path, and the branch `plugin`. Until a new version passes, users keep the one before, which goes on working, because it runs its own version of the package.
- **ChatGPT** takes a ZIP of the same plugin for every version, uploaded by hand on [platform.openai.com/plugins](https://platform.openai.com/plugins): upload `appwalk-plugin.zip` from the [latest release](https://github.com/kubstack/appwalk/releases/latest) as it is.

To try the plugin before a release, build it for a package that already exists: `npm run build:plugin -- --package @kubstack/appwalk@0.9.0`, or `--package file:/path/to/kubstack-appwalk-0.9.0.tgz` for one made by `npm pack`. Then start `claude --plugin-dir dist-plugin`, or zip `dist-plugin` and upload it in Claude under **Plugins > Add > Upload plugin**.
