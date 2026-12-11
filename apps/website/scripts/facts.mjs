// @ts-check
// Release-day recheck of the comparison pages (gh-40a AC-6): `pnpm --filter @stubstage/website facts`. Needs the network; manual, not in CI.
// Fetches every `source` and `searched` URL of src/content/compare/*.yaml, lists the ones that do not answer 200, then lists every
// claim with its URL so an agent can recheck each one on the page, set `checked` to that day and drop what fails.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

/** Hosts that forbid automated reads (D-20): never fetched, recheck by eye. */
export const SKIP_HOSTS = ['app.requestly.io'];

/** @param {string} url */
export const isSkipped = (url) => SKIP_HOSTS.includes(new URL(url).hostname);

/**
 * @param {{ tool?: string, rows?: { need: string, them: { text: string, source?: string, checked: string, searched?: string[] } }[] }} doc
 * @returns {{ tool: string, need: string, text: string, checked: string, urls: string[], searched: boolean }[]}
 */
export function collectClaims(doc) {
  return (doc.rows ?? []).map((r) => ({
    tool: doc.tool ?? '',
    need: r.need,
    text: r.them.text,
    checked: r.them.checked,
    urls: r.them.source ? [r.them.source] : (r.them.searched ?? []),
    searched: !r.them.source,
  }));
}

async function main() {
  const dir = fileURLToPath(new URL('../src/content/compare/', import.meta.url));
  const claims = readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => collectClaims(parse(readFileSync(`${dir}${f}`, 'utf8'))));
  const all = [...new Set(claims.flatMap((c) => c.urls))];
  const urls = all.filter((u) => !isSkipped(u));
  for (const u of all.filter(isSkipped)) console.log(`skipped (automation not allowed, check by eye): ${u}`);
  /** @type {string[]} */
  const bad = [];
  for (const url of urls) {
    try {
      const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (compatible; fact-check)' } });
      if (res.status !== 200) bad.push(`${res.status} ${url}`);
    } catch (err) {
      bad.push(`ERR ${url} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  console.log(`${urls.length} URLs fetched, ${bad.length} not 200${bad.length ? ':' : ''}`);
  for (const b of bad) console.log(`  ${b}`);
  console.log('\nClaims to recheck (tool | row | cell | checked | page):');
  for (const c of claims) console.log(`${c.tool} | ${c.need} | ${c.text}${c.searched ? ' (searched pages, nothing found)' : ''} | ${c.checked} | ${c.urls.join(' ')}`);
  process.exit(bad.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
