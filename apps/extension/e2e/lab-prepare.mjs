// Makes sure the pinned stubstage-lab is cloned and built under .cache/, then prints what it found.
// `STUBSTAGE_LAB_DIR=<path>` uses that checkout instead of the pin (and builds it every run).
// Run by `pnpm test:e2e` before Playwright; `e2e/lab.spec.ts` reads the same folder with resolveLab().
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const LOCK = join(HERE, 'lab.lock.json');
export const CACHE = join(HERE, '..', '.cache', 'stubstage-lab');
export const INDEX_PATH = 'dist/client/lab/cases.json';

export function readLock(file = LOCK) {
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof lock.repo !== 'string' || !lock.repo) throw new Error(`${file}: "repo" must be a string`);
  if (typeof lock.commit !== 'string' || !/^[0-9a-f]{40}$/.test(lock.commit)) {
    throw new Error(`${file}: "commit" must be a 40-character hex sha`);
  }
  return { repo: lock.repo, commit: lock.commit };
}

/** Where the lab is: the override folder, or the cache folder of the pinned commit. No side effects. */
export function resolveLab(env = process.env, { lock = LOCK, cache = CACHE } = {}) {
  const override = env.STUBSTAGE_LAB_DIR;
  if (override) return { dir: resolve(override), pinned: false, repo: null, commit: null };
  const { repo, commit } = readLock(lock);
  return { dir: join(cache, commit), pinned: true, repo, commit };
}

/** The case index of a built lab. Throws with the reason when it is missing or not format 1. */
export function readIndex(dir) {
  const file = join(dir, INDEX_PATH);
  if (!existsSync(file)) throw new Error(`no case index at ${file} (the lab is not built)`);
  let index;
  try {
    index = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} is not JSON: ${e.message}`);
  }
  if (index?.format !== 1) throw new Error(`${file}: index format ${JSON.stringify(index?.format)} is not supported (this runner reads format 1)`);
  if (!Array.isArray(index.cases)) throw new Error(`${file}: "cases" is not a list`);
  return index;
}

function runCommand(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.error) throw new Error(`${cmd} ${args.join(' ')}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status}) in ${cwd}`);
}

function gitHead(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'unknown';
}

/**
 * Clones, installs and builds the lab when it is missing. `run(cmd, args, cwd)` throws on failure.
 * Returns the lab folder, its index and the line to print.
 */
export function prepareLab({ env = process.env, run = runCommand, log = console.log, paths = {} } = {}) {
  const lab = resolveLab(env, paths);
  const install = ['install', '--frozen-lockfile', '--ignore-workspace'];
  let sha;
  if (!lab.pinned) {
    if (!existsSync(lab.dir)) throw new Error(`STUBSTAGE_LAB_DIR ${lab.dir} does not exist`);
    log(`UNPINNED lab at ${lab.dir}`);
    if (!existsSync(join(lab.dir, 'node_modules'))) run('pnpm', install, lab.dir);
    run('pnpm', ['build'], lab.dir);
    sha = gitHead(lab.dir);
  } else {
    sha = lab.commit;
    if (!existsSync(lab.dir)) {
      // Built next to the final folder and renamed at the end, so a failed step leaves nothing that looks ready.
      const tmp = `${lab.dir}.tmp`;
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(dirname(tmp), { recursive: true });
      try {
        run('git', ['clone', '--', lab.repo, tmp], dirname(tmp));
        run('git', ['checkout', lab.commit], tmp);
        run('pnpm', install, tmp);
        run('pnpm', ['build'], tmp);
        readIndex(tmp);
        renameSync(tmp, lab.dir);
      } catch (e) {
        throw new Error(`preparing the lab at ${lab.commit} failed: ${e.message}`);
      }
    }
  }
  const index = readIndex(lab.dir);
  const manual = index.cases.filter((c) => c.e2e !== 'auto').length;
  const line = `lab ${sha.slice(0, 7)} v${index.labVersion}, ${index.cases.length} cases (${manual} manual)`;
  log(line);
  return { dir: lab.dir, index, line };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepareLab();
  } catch (e) {
    console.error(`lab-prepare: ${e.message}`);
    process.exit(1);
  }
}
