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
  const built = (dir: string) => existsSync(join(dir, 'i18n', 'languages.json'));
  it.skipIf(!built(production))('production: no en-XA asset, none in the list of languages, English is the only one', () => {
    expect(all(production).filter((f) => f.includes(PSEUDO))).toEqual([]);
    expect(JSON.parse(readFileSync(join(production, 'i18n', 'languages.json'), 'utf8'))).toEqual(['en']);
    expect(readdirSync(join(production, 'i18n')).sort()).toEqual(['languages.json']);
  });
  it.skipIf(!built(test))('the test build has the pseudo-locale asset and lists it', () => {
    expect(all(test)).toContain(`i18n/${PSEUDO}.json`);
    expect(JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8'))).toEqual(['en', PSEUDO]);
  });
  it.skipIf(!built(test))('every listed language has an asset (English is in the code)', () => {
    const listed = JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8')) as string[];
    for (const tag of listed.filter((t) => t !== 'en')) expect(existsSync(join(test, 'i18n', `${tag}.json`)), tag).toBe(true);
  });
});

describe('58d: manifest texts and _locales in the built output (AC-1, AC-2, AC-5)', () => {
  const dirs = [out('chrome-mv3'), out('chrome-mv3-e2e')];
  for (const dir of dirs)
    it.skipIf(!existsSync(join(dir, 'manifest.json')) || !existsSync(join(dir, '_locales')))(`${dir.split('/').pop()}: manifest.json uses _locales, which holds English and no pseudo-locale`, () => {
      const raw = readFileSync(join(dir, 'manifest.json'), 'utf8');
      const manifest = JSON.parse(raw) as { name: string; description: string; default_locale: string; action: { default_title: string } };
      expect([manifest.name, manifest.description, manifest.action.default_title, manifest.default_locale]).toEqual(['__MSG_manifest_name__', '__MSG_manifest_description__', '__MSG_manifest_actionTitle__', 'en']);
      expect(raw).not.toContain('Decide what your API says next');
      expect(readdirSync(join(dir, '_locales'))).toEqual(['en']);
      expect(JSON.parse(readFileSync(join(dir, '_locales', 'en', 'messages.json'), 'utf8'))).toMatchObject({ manifest_name: { message: 'Stubstage' }, manifest_description: { message: 'Decide what your API says next.' } });
      expect(all(join(dir, '_locales')).filter((f) => /xa/i.test(f))).toEqual([]);
    });
});
