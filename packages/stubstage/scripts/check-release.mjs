// Tells a release workflow whether there is a new version: node scripts/check-release.mjs [product]
// Without a product it is for npm (.github/workflows/release-npm.yml): is there a new version to stage?
// With one (products.mjs) it is for a release that only needs a new tag, such as release-extension.yml.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findProduct } from './products.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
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

/** Whether the tag, which must exist, is on the checked-out commit. */
function tagIsHere(tag, cwd) {
  const commitOf = (name) => {
    const { status, stdout, stderr } = spawnSync('git', ['rev-parse', '--verify', `${name}^{commit}`], { cwd, encoding: 'utf8' });
    if (status !== 0) throw new Error(`cannot read the commit of ${name}: ${stderr}`);
    return stdout.trim();
  };
  return commitOf(`refs/tags/${tag}`) === commitOf('HEAD');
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

/** Whether this commit has a new version of a product that is released by its tag alone. Only in `main`. */
export function checkTagRelease({ version, ref, cwd = here, product }) {
  const tag = `${product.tagPrefix}${version}`;
  if (ref !== 'refs/heads/main') return { release: false, tag, why: `${ref || 'this checkout'} is not main: checks only` };
  checkVersion(version);
  checkInMain(cwd);
  if (hasTag(tag, cwd)) {
    if (product.resume && tagIsHere(tag, cwd)) return { release: true, tag, why: `the tag ${tag} is on this commit: whatever is missing of the release will be made` };
    return { release: false, tag, why: `the tag ${tag} exists, so ${version} was released before: checks only` };
  }
  return { release: true, tag, why: `${version} is new: it will be released` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const name = process.argv[2];
    const product = findProduct(name);
    const { version } = JSON.parse(readFileSync(`${root}${product.versionFile}`, 'utf8'));
    const options = { version, ref: process.env.GITHUB_REF, product };
    const { release, tag, why } = !name || name === 'npm' ? await checkRelease(options) : checkTagRelease(options);
    console.log(why);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `release=${release}\ntag=${tag}\n`);
  } catch (e) {
    console.error(`check-release: ${e.message}`);
    process.exit(1);
  }
}
