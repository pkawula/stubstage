// Fetches, patches, installs and builds the pinned third-party test apps into .cache/real-apps/<name>/<sha>.
// `node prepare.mjs` prepares all, `node prepare.mjs <name>` one. A built folder is a cache hit; nothing runs.
// Built in <sha>.tmp and renamed at the end, so a failed or interrupted run never leaves a half-built "ready" folder.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const LOCK = join(HERE, 'apps.lock.json');
export const CACHE = join(HERE, '..', '..', '.cache', 'real-apps');
export const PLAIN_DIR = join(HERE, 'plain');
export const APP_NAMES = ['vue', 'angular', 'react', 'plain'];

const isStrings = (v) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s);

export function readLock(file = LOCK) {
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  const apps = lock.apps;
  if (!apps || typeof apps !== 'object') throw new Error(`${file}: "apps" must be an object`);
  for (const [name, a] of Object.entries(apps)) {
    const bad = (field, what) => new Error(`${file}: apps.${name}.${field} ${what}`);
    if (!APP_NAMES.includes(name) || name === 'plain') throw new Error(`${file}: apps.${name} is not a known app`);
    if (typeof a.repo !== 'string' || !/^https:\/\//.test(a.repo)) throw bad('repo', 'must be an https URL');
    if (typeof a.commit !== 'string' || !/^[0-9a-f]{40}$/.test(a.commit)) throw bad('commit', 'must be a 40-character hex sha');
    if (!isStrings(a.install)) throw bad('install', 'must be a command array');
    if (!isStrings(a.build)) throw bad('build', 'must be a command array');
    if (typeof a.outputDir !== 'string' || !a.outputDir) throw bad('outputDir', 'must be a string');
    if (typeof a.apiPatch !== 'string' || !a.apiPatch) throw bad('apiPatch', 'must describe the API-base patch');
    if (a.env !== undefined && (typeof a.env !== 'object' || Object.values(a.env).some((v) => typeof v !== 'string'))) throw bad('env', 'must map names to strings');
    if (a.patches !== undefined) {
      if (!Array.isArray(a.patches)) throw bad('patches', 'must be a list');
      a.patches.forEach((p, i) => {
        for (const k of ['file', 'find', 'reason']) if (typeof p[k] !== 'string' || !p[k]) throw bad(`patches[${i}].${k}`, 'must be a string');
        if (typeof p.replace !== 'string') throw bad(`patches[${i}].replace`, 'must be a string');
      });
    }
    if (a.scriptsException !== undefined && (typeof a.scriptsException !== 'string' || !a.scriptsException)) throw bad('scriptsException', 'must be a reason string');
  }
  return apps;
}

/** Final folder of a prepared third-party app (repo root; the build is in <dir>/<outputDir>). No side effects. */
export function appDir(name, apps = readLock(), cache = CACHE) {
  const a = apps[name];
  if (!a) throw new Error(`no lock entry for ${name}`);
  return join(cache, name, a.commit);
}

function runCommand(cmd, args, cwd, env) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: env ? { ...process.env, ...env } : process.env });
  if (r.error) throw new Error(`${cmd} ${args.join(' ')}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
}

function applyPatch(root, p) {
  const file = join(root, p.file);
  const text = readFileSync(file, 'utf8');
  const re = new RegExp(p.find, 'g');
  if (!re.test(text)) throw new Error(`patch for ${p.file} matched nothing`);
  writeFileSync(file, text.replace(new RegExp(p.find, 'g'), p.replace));
}

function buildApp(name, a, tmp) {
  mkdirSync(tmp, { recursive: true });
  runCommand('git', ['init', '-q'], tmp);
  runCommand('git', ['remote', 'add', 'origin', a.repo], tmp);
  runCommand('git', ['fetch', '-q', '--depth', '1', 'origin', a.commit], tmp);
  runCommand('git', ['checkout', '-q', 'FETCH_HEAD'], tmp);
  if (a.submodules) runCommand('git', ['submodule', 'update', '-q', '--init', '--depth', '1'], tmp);
  for (const p of a.patches ?? []) applyPatch(tmp, p);
  runCommand(a.install[0], a.install.slice(1), tmp);
  runCommand(a.build[0], a.build.slice(1), tmp, a.env);
  if (!existsSync(join(tmp, a.outputDir, 'index.html'))) throw new Error(`build produced no ${a.outputDir}/index.html`);
}

/** Prepares the named apps (default all). Returns one summary line per app. */
export function prepare(names = APP_NAMES, { lock = LOCK, cache = CACHE, log = console.log } = {}) {
  const unknown = names.find((n) => !APP_NAMES.includes(n));
  if (unknown) throw new Error(`unknown app "${unknown}" (valid: ${APP_NAMES.join(', ')})`);
  const apps = readLock(lock);
  for (const name of names) {
    if (name === 'plain') {
      log('plain  static (no build)');
      continue;
    }
    const a = apps[name];
    if (!a) throw new Error(`${lock}: no entry for ${name}`);
    const dir = join(cache, name, a.commit);
    const short = a.commit.slice(0, 7);
    if (existsSync(dir)) {
      log(`${name}  ${short}  cached`);
      continue;
    }
    const tmp = `${dir}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(dirname(tmp), { recursive: true });
    try {
      buildApp(name, a, tmp);
      renameSync(tmp, dir);
    } catch (e) {
      throw new Error(`${name}: ${e.message}`);
    }
    log(`${name}  ${short}  built`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepare(process.argv.length > 2 ? process.argv.slice(2) : APP_NAMES);
  } catch (e) {
    console.error(`real-apps: ${e.message}`);
    process.exit(1);
  }
}
