// Tells the release workflow (.github/workflows/release-npm.yml) whether there is a new version to stage on npm.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));

/** Only plain X.Y.Z versions are released. */
export function checkVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error(`package version "${version}": only plain X.Y.Z versions are released`);
}

/** The checked-out commit is in `main`. */
export function checkInMain(cwd = here) {
  const { status, stderr } = spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { cwd, encoding: 'utf8' });
  if (status === 1) throw new Error('the commit is not in main');
  if (status !== 0) throw new Error(`cannot tell whether the commit is in main: ${stderr}`);
}

/** Yes or no, only when the registry is clear about it. Any other answer stops the release. */
export async function isOnNpm(version, get = fetch) {
  const { status } = await get(`https://registry.npmjs.org/stubstage/${version}`).catch((e) => {
    throw new Error(`cannot reach the npm registry: ${e.message}`);
  });
  if (status !== 200 && status !== 404) throw new Error(`the npm registry answered ${status} for stubstage ${version}`);
  return status === 200;
}

export function hasTag(tag, cwd = here) {
  const { status, stderr } = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/tags/${tag}`], { cwd, encoding: 'utf8' });
  if (status !== 0 && status !== 1) throw new Error(`cannot tell whether the tag ${tag} exists: ${stderr}`);
  return status === 0;
}

/**
 * Whether this commit has a new version to stage. Only in `main`, and only when the version is neither on npm nor staged before:
 * the workflow makes the tag right after it staged a version.
 */
export async function checkRelease({ version, ref, cwd = here, get = fetch }) {
  checkVersion(version);
  const tag = `npm-v${version}`;
  if (ref !== 'refs/heads/main') return { release: false, tag, why: `${ref || 'this checkout'} is not main: checks only` };
  checkInMain(cwd);
  if (await isOnNpm(version, get)) return { release: false, tag, why: `stubstage ${version} is already on npm: checks only` };
  if (hasTag(tag, cwd)) return { release: false, tag, why: `the tag ${tag} exists, so ${version} was staged before: checks only` };
  return { release: true, tag, why: `stubstage ${version} is new: it will be staged` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(readFileSync(`${here}package.json`, 'utf8'));
  try {
    const { release, tag, why } = await checkRelease({ version, ref: process.env.GITHUB_REF });
    console.log(why);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `release=${release}\ntag=${tag}\n`);
  } catch (e) {
    console.error(`check-release: ${e.message}`);
    process.exit(1);
  }
}
