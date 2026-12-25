# Release the `stubstage` package on npm

Only the owner can do these steps. CI never publishes: it **stages** a version, and the owner approves it on npm with 2FA. The workflow is [`release-npm.yml`](../.github/workflows/release-npm.yml).

The `npm stage` commands below need npm 11.15.0 or newer (`npm --version`). To update: `npm install --global npm@11.15.0`.

## 1. First publish (0.1.0, by hand)

Done on 25 December 2026. Kept as a record; go on with step 2.

npm needs one published version before it accepts a trusted publisher. Do **not** push a tag `npm-v0.1.0`.

**Before you start:** the agent guide ([#196](https://github.com/pkawula/stubstage/issues/196)) ships in 0.1.0, so it must be in `main`. A published version cannot be replaced.

1. On GitHub, open Actions, **Release npm**, **Run workflow** on `main`. The `check` job must pass and `stage` must be skipped.
2. Use a fresh clone of `main`, so that no local file gets into the package:

   ```bash
   git clone https://github.com/pkawula/stubstage.git "$HOME/stubstage-publish"
   cd "$HOME/stubstage-publish"
   pnpm install --frozen-lockfile
   pnpm --filter stubstage exec playwright install chromium
   ```

3. Run all checks and keep the tarball that was tested. Run it as one command: it removes an old tarball first and stops at the first failure. Go on only when it ends with `tested tarball:`.

   ```bash
   rm -rf "$HOME/stubstage-release" && pnpm check && pnpm check:pack "$HOME/stubstage-release"
   ```

4. Publish that file. npm asks for 2FA:

   ```bash
   npm login
   npm publish "$HOME/stubstage-release/stubstage-0.1.0.tgz" --access public
   ```

5. Check it. The version is `0.1.0`, the licence is `AGPL-3.0-only` and the repository is this one:

   ```bash
   npm view stubstage version license repository.url
   ```

   npm needs a few minutes. Until then it shows only a placeholder, version `0.0.0-stage`. Do not publish again. For 0.1.0 it took about 3 minutes.

6. Give the npm organization `stubstage` access to the package:

   ```bash
   npm access grant read-write stubstage:developers stubstage
   ```

7. Update the texts that say "not on npm yet": `README.md` (the `packages/stubstage` row) and `apps/website/src/content/docs/playwright.mdx` (second paragraph). `apps/website/src/docs.test.ts` checks for that text, so change it too.

## 2. Trusted publisher (once)

Done on 25 December 2026, for 0.2.0. Kept in case it must be set up again.

Do this only when the next version is merged to `main` and ready to go. A new trusted publisher expires after 2 days without a successful publish. npm's docs do not say whether staging alone counts, so **stage and approve within 2 days**.

On npmjs.com, open the package `stubstage`, **Settings**, **Trusted publisher**, **GitHub Actions**:

| Field | Value |
|---|---|
| Organization or user | `pkawula` |
| Repository | `stubstage` |
| Workflow filename | `release-npm.yml` |
| Environment name | leave empty |
| Allowed actions | only `npm stage publish` |

npm does not check these values when you save them. A typing mistake shows only when the workflow stages, so read them twice. Then go on with step 3 right away.

## 3. Normal release

1. Change `version` in `packages/stubstage/package.json` to a plain `X.Y.Z`. Merge to `main`. **This starts the release.**
2. Wait for **Release npm** on GitHub. It runs the checks, stages the tarball it tested, tags the commit `npm-vX.Y.Z` and writes a draft GitHub release. Do not push the tag yourself: a version that has a tag counts as staged and is skipped.
3. Check that the stage is yours. **Approve only a stage that comes from a run on `main`.** The last step of its `stage` job prints the version and the stage id. Both are the same on npm.
4. On npmjs.com, open **Staged Packages**, look at the files, then approve with 2FA. In a terminal: `npm stage list stubstage`, then `npm stage approve <stage-id>`. Reject a stage you do not know.
5. Check it: `npm view stubstage version`. npm can need a few minutes.
6. On GitHub, open **Releases** and the draft. Its notes come from the commit titles since the last release (`feat`, `fix`, `perf`, and `!` for a breaking change) that touch the package or core. Reverted changes stay in the list. Edit them, then publish. Make sure **Set as the latest release** is off: that is for the extension.

To run only the checks, start **Release npm** by hand on another branch. On `main` it also stages the version when that is new. Its `check` job prints the notes as they are so far.

## 4. When something goes wrong

| Problem | What to do |
|---|---|
| `check` failed for a temporary reason, such as a network error or a test that hit its time limit | Re-run the failed jobs on GitHub. |
| `check` failed because of the code | Nothing was staged. Fix it on `main`, then start **Release npm** by hand on `main`. |
| The run skipped `stage` | The `check` job says why: the version is on npm already, or it has a tag and was staged before. |
| `stage` failed, but the version is in `npm stage list stubstage` | npm took it before the job failed. Reject it, then re-run the failed jobs. |
| `tag` failed after `stage` | The version is staged. Re-run the failed jobs: that does not stage it again. |
| `stage` failed with a login error (`ENEEDAUTH`) | The trusted publisher is missing, wrong or expired. Compare it with the table in step 2, save it again, then re-run the failed jobs. |
| The staged version is bad | Reject it: **Staged Packages** on npmjs.com, or `npm stage reject <stage-id>`. Delete the draft release and the tag (below), so that the next notes include its changes. Change the version to the next number in the same PR as the fix: without its tag, the old number would be staged again. |
| Trusted publisher expired | Remove it on npmjs.com, add it again (step 2), then re-run the failed jobs. Approve within 2 days. |
| The version is already on npm | A published version cannot be replaced. Release the next version number. |

To stage the same version again after you rejected it, delete the draft release and the tag, then start **Release npm** by hand on `main`:

```bash
git push origin :refs/tags/npm-vX.Y.Z
```
