import { describe, expect, it } from 'vitest';
import { newestBuild, readBuilds, waitForBuild } from './wait-cloudflare.mjs';

// Issue 217: the release waits for the Cloudflare build of its commit. No network and no real waiting here.
const MINUTE = 60_000;
type Run = { id: number; name: string; app: { slug: string }; status: string; conclusion: string | null };
const build = (status: string, conclusion: string | null = null, id = 1, name = 'Workers Builds: stubstage', slug = 'cloudflare-workers-and-pages'): Run => ({ id, name, app: { slug }, status, conclusion });
const ok = build('completed', 'success');

/** Answers in order, the last one again and again; the clock moves only when the wait sleeps. */
function wait(...answers: (Run[] | Error)[]) {
  let time = 0;
  let reads = 0;
  const pauses: number[] = [];
  const done = waitForBuild({
    read: async () => {
      const answer = answers[Math.min(reads++, answers.length - 1)] ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    sleep: async (ms: number) => {
      pauses.push(ms);
      time += ms;
    },
    now: () => time,
    log: () => {},
  });
  return { done, pauses, reads: () => reads, time: () => time };
}

describe('wait for the Cloudflare build', () => {
  it('AC-6: polls every 30 seconds while the build is missing, queued or in progress', async () => {
    const run = wait([], [build('queued')], [build('in_progress')], [ok]);
    await run.done;
    expect(run.pauses).toEqual([30_000, 30_000, 30_000]);
  });
  it.each([
    ['missing', [] as Run[]],
    ['unfinished', [build('in_progress')]],
  ])('AC-6: fails after 30 minutes and says the build was %s', async (said, answer) => {
    const run = wait(answer);
    await expect(run.done).rejects.toThrow(said);
    expect(run.time()).toBe(30 * MINUTE);
    expect(run.reads()).toBe(61);
  });
  it.each(['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale', null])('AC-7: fails at once on conclusion %s and names it', async (conclusion) => {
    const run = wait([build('completed', conclusion)]);
    await expect(run.done).rejects.toThrow(`ended with "${conclusion}"`);
    expect(run.reads()).toBe(1);
  });
  it('AC-8: the newest matching check run decides', async () => {
    await expect(wait([build('completed', 'success', 2), build('completed', 'failure', 1)]).done).resolves.toBeUndefined();
    await expect(wait([build('completed', 'success', 1), build('completed', 'failure', 2)]).done).rejects.toThrow('failure');
    const retry = wait([build('completed', 'failure', 1), build('queued', null, 2)], [build('completed', 'success', 2)]);
    await expect(retry.done).resolves.toBeUndefined();
  });
  it('AC-8: ignores the same name from another app and another name from the Cloudflare app', () => {
    const others = [build('completed', 'success', 3, 'Workers Builds: stubstage', 'github-actions'), build('completed', 'success', 4, 'Workers Builds: other')];
    expect(newestBuild(others)).toBeUndefined();
    expect(newestBuild([...others, build('queued', null, 1)])?.id).toBe(1);
  });
  it('AC-9: retries after an API error', async () => {
    const run = wait(new Error('GitHub answered 502'), [ok]);
    await run.done;
    expect(run.reads()).toBe(2);
  });
  it('AC-9: errors share the limit and never count as success', async () => {
    const always = wait(new Error('GitHub answered 502'));
    await expect(always.done).rejects.toThrow('could not be read: GitHub answered 502');
    expect(always.time()).toBe(30 * MINUTE);
    await expect(wait([build('queued')], new Error('offline')).done).rejects.toThrow(/unfinished.*offline/);
    await expect(wait([], new Error('offline')).done).rejects.toThrow(/missing.*offline/);
  });
  it('AC-8, AC-9: reads all check runs of the exact commit, and any odd answer is an error', async () => {
    const asked: [string, RequestInit][] = [];
    const get = (body: string, status = 200) => async (url: string, init: RequestInit) => {
      asked.push([url, init]);
      return new Response(body, { status });
    };
    const options = { repo: 'o/r', sha: 'abc', token: 't' };
    expect(await readBuilds({ ...options, get: get(JSON.stringify({ check_runs: [ok] })) })).toEqual([ok]);
    expect(asked[0]?.[0]).toBe('https://api.github.com/repos/o/r/commits/abc/check-runs?check_name=Workers%20Builds%3A%20stubstage&filter=all&per_page=100');
    expect(asked[0]?.[1].headers).toMatchObject({ authorization: 'Bearer t' });
    expect(asked[0]?.[1].signal).toBeInstanceOf(AbortSignal);
    await expect(readBuilds({ ...options, get: get('{}', 403) })).rejects.toThrow('GitHub answered 403');
    await expect(readBuilds({ ...options, get: get('{}') })).rejects.toThrow('no list of check runs');
    await expect(readBuilds({ ...options, get: get('<html>') })).rejects.toThrow();
  });
});
