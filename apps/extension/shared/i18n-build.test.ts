import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PSEUDO } from './text/language';

/** Built output (run `pnpm build` and the test build first). Skipped when there is none; the browser test run always builds both. */
const out = (name: string) => fileURLToPath(new URL(`../.output/${name}`, import.meta.url));
const all = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? all(join(dir, name)).map((f) => `${name}/${f}`) : [name]));

describe('the pseudo-locale is never shipped (AC-9)', () => {
  const production = out('chrome-mv3');
  const test = out('chrome-mv3-e2e');
  it.skipIf(!existsSync(production))('production: no en-XA asset, none in the list of languages, English is the only one', () => {
    expect(all(production).filter((f) => f.includes(PSEUDO))).toEqual([]);
    expect(JSON.parse(readFileSync(join(production, 'i18n', 'languages.json'), 'utf8'))).toEqual(['en']);
    expect(readdirSync(join(production, 'i18n')).sort()).toEqual(['languages.json']);
  });
  it.skipIf(!existsSync(test))('the test build has the pseudo-locale asset and lists it', () => {
    expect(all(test)).toContain(`i18n/${PSEUDO}.json`);
    expect(JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8'))).toEqual(['en', PSEUDO]);
  });
  it.skipIf(!existsSync(test))('every listed language has an asset (English is in the code)', () => {
    const listed = JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8')) as string[];
    for (const tag of listed.filter((t) => t !== 'en')) expect(existsSync(join(test, 'i18n', `${tag}.json`)), tag).toBe(true);
  });
});
