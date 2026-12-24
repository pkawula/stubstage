# Release the `stubstage` package on npm

Only the owner can do these steps. CI never publishes: it **stages** a version, and the owner approves it on npm with 2FA. The workflow is [`release-npm.yml`](../.github/workflows/release-npm.yml).

## 1. First publish (0.1.0, by hand)

npm needs one published version before it accepts a trusted publisher. Do **not** push a tag `npm-v0.1.0`.

1. On GitHub, open Actions, **Release npm**, **Run workflow** on `main`. The `check` job must pass and `stage` must be skipped.
2. Start from a clean `main`. `git status --short` must print nothing:

   ```bash
   git switch main
   git pull --ff-only
   git status --short
   pnpm install --frozen-lockfile
   pnpm --filter stubstage exec playwright install chromium
   ```

3. Run all checks, then keep the tarball that was tested. The folder must be an absolute path:

   ```bash
   pnpm check
   pnpm check:pack "$HOME/stubstage-release"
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

6. Update the texts that say "not on npm yet": `README.md` (the `packages/stubstage` row) and `apps/website/src/content/docs/playwright.mdx` (second paragraph).

## 2. Trusted publisher (once)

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

1. Change `version` in `packages/stubstage/package.json` to a plain `X.Y.Z`, and the version in `packages/stubstage/src/package.test.ts`. Merge to `main`.
2. Tag the merged commit and push only the tag:

   ```bash
   git switch main
   git pull --ff-only
   git tag npm-vX.Y.Z
   git push origin npm-vX.Y.Z
   ```

3. Wait for **Release npm** on GitHub. It checks the tag, runs the checks, and stages the tarball it tested.
4. On npmjs.com, open **Staged Packages**. Check the version and the files, then approve with 2FA. In a terminal: `npm stage list stubstage`, then `npm stage approve <stage-id>`.
5. Check it: `npm view stubstage version`.

## 4. When something goes wrong

| Problem | What to do |
|---|---|
| `check` failed for a passing reason, such as a network error | Re-run the failed jobs on GitHub. |
| `check` failed because of the code | Nothing was staged. Fix it on `main`, delete the tag (below) and tag the new commit. |
| Tag on the wrong commit, or not the package version | The run stops before staging. Delete the tag and push the right one. If the wrong commit is in `main` and was staged, reject the stage first. |
| `stage` failed with a login error (`ENEEDAUTH`) | The trusted publisher is missing, wrong or expired. Compare it with the table in step 2, save it again, then re-run the failed jobs. |
| The staged version is bad | Reject it: **Staged Packages** on npmjs.com, or `npm stage reject <stage-id>`. Fix it on `main` and release the next version number. |
| Trusted publisher expired | Remove it on npmjs.com, add it again (step 2), then re-run the failed jobs. Approve within 2 days. |
| The version is already on npm | A published version cannot be replaced. Release the next version number. |

Delete a tag here and on GitHub:

```bash
git tag -d npm-vX.Y.Z
git push origin :refs/tags/npm-vX.Y.Z
```
