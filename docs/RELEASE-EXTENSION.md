# Release the extension

The workflow [`release-extension.yml`](../.github/workflows/release-extension.yml) tags a new version and drafts its GitHub release with the zip. Only the owner uploads to the Chrome Web Store and publishes the draft.

## Normal release

1. Run the browser tests locally, on the code you will release: `pnpm check`. CI does not run them: they need the private `stubstage-lab`.
2. Change `version` in `apps/extension/package.json` to a plain `X.Y.Z`. Merge to `main`. **This starts the release.** A version bump means a store release.
3. Wait for **Release extension** on GitHub. It runs lint, typecheck, the generated-messages diff and the unit tests, builds the zip, tags the commit `vX.Y.Z` and writes a draft GitHub release. Do not push the tag yourself: a version that has a tag is skipped.
4. On GitHub, open **Releases** and the draft. Download the zip and upload **that** file to the Chrome Web Store. Do not build a new one.
5. Edit the notes. They come from the commit titles since the last release (`feat`, `fix`, `perf`, and `!` for a breaking change) that touch the extension or core. Reverted changes stay in the list.
6. When the store shows the new version, publish the draft with **Set as the latest release** on. GitHub does not allow it on a draft, so tick it now.

To run only the checks, start **Release extension** by hand on another branch. On `main` it also releases the version when it has no tag. Its `check` job prints the notes as they are so far.

## When something goes wrong

| Problem | What to do |
|---|---|
| `check` failed for a temporary reason, such as a network error or a test that hit its time limit | Re-run the failed jobs on GitHub. |
| `check` failed because of the code | Nothing was tagged. Fix it on `main`, then start **Release extension** by hand on `main`. |
| The run skipped `release` | The `check` job says why: the version has a tag already, or the run is not on `main`. |
| `release` failed | Use **Re-run failed jobs**, not **Re-run all jobs**: once the tag exists, `check` skips `release`. It adds what is missing: the draft, or the zip. A draft that has the zip, and a published release, stay as they are. |
| `release` keeps failing because of the workflow itself | A re-run uses the old workflow. Fix it on `main`, delete the draft and the tag if they exist (below), then start **Release extension** by hand on `main`. |
| `release` says the tag is on another commit | Nothing was changed. If that tag is wrong, delete it and its draft (below), then start **Release extension** by hand on `main`. |
| The store rejects the version | Delete the draft release and the tag (below), so that the next notes include its changes. Fix it, and change the version to the next number in the same PR: without its tag, the old number would be released again. |

To delete the tag, after you deleted the draft on GitHub:

```bash
git push origin :refs/tags/vX.Y.Z
```
