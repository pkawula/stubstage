// Checks a release tag before anything is staged on npm (.github/workflows/release-npm.yml): node scripts/check-release.mjs npm-v0.2.0
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));

/** The tag is `npm-v` and the package version, which is plain X.Y.Z. */
export function checkVersion(tag, version) {
  if (tag !== `npm-v${version}`) throw new Error(`tag "${tag}" does not match the package version "${version}"`);
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error(`tag "${tag}" and package version "${version}": only plain X.Y.Z versions are released`);
}

/** The checked-out commit is in `main`. */
export function checkInMain(cwd = here) {
  const { status, stderr } = spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { cwd, encoding: 'utf8' });
  if (status === 1) throw new Error('the tagged commit is not in main');
  if (status !== 0) throw new Error(`cannot tell whether the tagged commit is in main: ${stderr}`);
}

/** The registry says "not found" for this version. Any other answer stops the release. */
export async function checkNotOnNpm(version, get = fetch) {
  const { status } = await get(`https://registry.npmjs.org/stubstage/${version}`).catch((e) => {
    throw new Error(`cannot reach the npm registry: ${e.message}`);
  });
  if (status === 200) throw new Error(`stubstage ${version} is already on npm`);
  if (status !== 404) throw new Error(`the npm registry answered ${status} for stubstage ${version}`);
}

export async function checkRelease(tag, { version, cwd = here, get = fetch }) {
  checkVersion(tag, version);
  checkInMain(cwd);
  await checkNotOnNpm(version, get);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2] ?? '';
  const { version } = JSON.parse(readFileSync(`${here}package.json`, 'utf8'));
  try {
    await checkRelease(tag, { version });
    console.log(`${tag}: in main, not on npm yet`);
  } catch (e) {
    console.error(`check-release: ${e.message}`);
    process.exit(1);
  }
}
