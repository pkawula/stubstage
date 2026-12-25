// Waits until Cloudflare has built and deployed this commit: node apps/website/scripts/wait-cloudflare.mjs
// Used by .github/workflows/release-website.yml. It only reads: the check runs of GITHUB_SHA, with GH_TOKEN.
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const NAME = 'Workers Builds: stubstage';
const APP = 'cloudflare-workers-and-pages';
const EVERY = 30_000;
const LIMIT = 30 * 60_000;

/** @typedef {{ id: number, name: string, app?: { slug: string }, status: string, conclusion: string | null }} CheckRun */

/**
 * All check runs of the commit with the build's name, also the ones that a retry replaced.
 * @param {{ repo?: string, sha?: string, token?: string, api?: string, get?: (url: string, init: RequestInit) => Promise<Response> }} options
 * @returns {Promise<CheckRun[]>}
 */
export async function readBuilds({ repo, sha, token, api = 'https://api.github.com', get = fetch }) {
  const response = await get(`${api}/repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(NAME)}&filter=all&per_page=100`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const { check_runs: runs } = await response.json();
  if (!Array.isArray(runs)) throw new Error('GitHub sent no list of check runs');
  return runs;
}

/**
 * The newest Cloudflare build among the check runs, or nothing.
 * @param {CheckRun[]} runs
 */
export function newestBuild(runs) {
  return runs.filter((run) => run.name === NAME && run.app?.slug === APP).sort((a, b) => b.id - a.id)[0];
}

/**
 * Returns when the newest build succeeded. Throws when it ended in another way, or did not end in time.
 * @param {{ read: () => Promise<CheckRun[]>, sleep?: (ms: number) => Promise<unknown>, now?: () => number, log?: (line: string) => void }} options
 */
export async function waitForBuild({ read, sleep = pause, now = Date.now, log = console.log }) {
  const end = now() + LIMIT;
  let state;
  for (;;) {
    let error;
    let build;
    try {
      build = newestBuild(await read());
      state = build ? 'unfinished' : 'missing';
    } catch (e) {
      error = e.message;
    }
    if (build?.status === 'completed') {
      if (build.conclusion !== 'success') throw new Error(`the Cloudflare build ended with "${build.conclusion}"`);
      log('the Cloudflare build succeeded');
      return;
    }
    const seen = error ? `cannot read the check runs: ${error}` : `the Cloudflare build is ${build?.status ?? 'missing'}`;
    const left = end - now();
    if (left <= 0) {
      const what = state ? `was ${state}` : 'could not be read';
      throw new Error(`the Cloudflare build "${NAME}" ${what}${error ? `: ${error}` : ''} after 30 minutes`);
    }
    log(seen);
    await sleep(Math.min(EVERY, left));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GH_TOKEN: token, GITHUB_API_URL: api } = process.env;
  try {
    await waitForBuild({ read: () => readBuilds({ repo, sha, token, api }) });
  } catch (e) {
    console.error(`wait-cloudflare: ${e.message}`);
    process.exit(1);
  }
}
