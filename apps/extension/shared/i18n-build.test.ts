import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { text } from './text/text';
import { languageStatuses, readStatus } from '../scripts/i18n.mjs';
import { languageOptions, PSEUDO_TAGS } from './text/language';

/** Built output (run `pnpm build` and the test build first). Skipped when there is none; the browser test run always builds both. */
const out = (name: string) => fileURLToPath(new URL(`../.output/${name}`, import.meta.url));
const all = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? all(join(dir, name)).map((f) => `${name}/${f}`) : [name]));

describe('the pseudo-locales are never shipped (AC-9, gh-58d2 AC-3)', () => {
  const production = out('chrome-mv3');
  const test = out('chrome-mv3-e2e');
  const built = (dir: string) => existsSync(join(dir, 'i18n', 'languages.json'));
  it.skipIf(!built(production))('production: no en-XA, en-XL or ar-XB asset, none in the list of languages, English is the only one, no _locales folder for them (gh-58d2 AC-3)', () => {
    for (const tag of PSEUDO_TAGS) expect(all(production).filter((f) => f.toLowerCase().includes(tag.toLowerCase().replace('-', '_')) || f.includes(tag)), tag).toEqual([]);
    expect(JSON.parse(readFileSync(join(production, 'i18n', 'languages.json'), 'utf8'))).toEqual(['en', 'de', 'es', 'ja', 'pl']);
    expect(readdirSync(join(production, 'i18n')).sort()).toEqual(['de.json', 'es.json', 'ja.json', 'languages.json', 'pl.json', 'status.json']);
    // every translation carries its status, the picker labels `machine` ones (58e AC-11, gh-58e2 AC-2)
    expect(JSON.parse(readFileSync(join(production, 'i18n', 'status.json'), 'utf8'))).toEqual(languageStatuses(['de', 'es', 'ja', 'pl'], readStatus()));
  });
  it.skipIf(!built(production))('(gh-58e2 AC-2) production picker: English, polski, Deutsch, español, 日本語 in that order, the machine ones labelled', () => {
    const tags = JSON.parse(readFileSync(join(production, 'i18n', 'languages.json'), 'utf8')) as string[];
    const statuses = JSON.parse(readFileSync(join(production, 'i18n', 'status.json'), 'utf8')) as Record<string, 'machine' | 'reviewed'>;
    const labels = languageOptions(tags, statuses, false, (name) => text.options.languageMachine({ name })).map((o) => o.label);
    const reviewed = (tag: string) => statuses[tag] === 'reviewed';
    expect(labels).toEqual(['English', reviewed('pl') ? 'polski' : 'polski (machine-translated)', 'Deutsch (machine-translated)', 'español (machine-translated)', '日本語 (machine-translated)']);
  });
  it.skipIf(!built(test))('the test build has every pseudo-locale asset and lists them with the four translations (and no _locales folder for the pseudo-locales)', () => {
    for (const tag of PSEUDO_TAGS) expect(all(test)).toContain(`i18n/${tag}.json`);
    expect([...JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8'))].sort()).toEqual(['en', 'de', 'es', 'ja', 'pl', ...PSEUDO_TAGS].sort());
  });
  it.skipIf(!built(test))('every listed language has an asset (English is in the code)', () => {
    const listed = JSON.parse(readFileSync(join(test, 'i18n', 'languages.json'), 'utf8')) as string[];
    for (const tag of listed.filter((t) => t !== 'en')) expect(existsSync(join(test, 'i18n', `${tag}.json`)), tag).toBe(true);
  });
});

describe('58d: manifest texts and _locales in the built output (AC-1, AC-2, AC-5)', () => {
  const dirs = [out('chrome-mv3'), out('chrome-mv3-e2e')];
  for (const dir of dirs)
    it.skipIf(!existsSync(join(dir, 'manifest.json')) || !existsSync(join(dir, '_locales')))(`${dir.split('/').pop()}: manifest.json uses _locales, which holds English, pl, de, es, ja and no pseudo-locale`, () => {
      const raw = readFileSync(join(dir, 'manifest.json'), 'utf8');
      const manifest = JSON.parse(raw) as { name: string; description: string; default_locale: string; action: { default_title: string } };
      expect([manifest.name, manifest.description, manifest.action.default_title, manifest.default_locale]).toEqual(['__MSG_manifest_name__', '__MSG_manifest_description__', '__MSG_manifest_actionTitle__', 'en']);
      expect(raw).not.toContain('Decide what your API says next');
      expect(readdirSync(join(dir, '_locales')).sort()).toEqual(['de', 'en', 'es', 'ja', 'pl']);
      expect(JSON.parse(readFileSync(join(dir, '_locales', 'en', 'messages.json'), 'utf8'))).toMatchObject({ manifest_name: { message: 'Stubstage' }, manifest_description: { message: 'Decide what your API says next. Mock fetch and XHR responses on the sites you choose, in order, slow or failing.' } });
      expect(all(join(dir, '_locales')).filter((f) => /x[abl]/i.test(f))).toEqual([]);
      for (const tag of ['pl', 'de', 'es', 'ja']) expect(JSON.parse(readFileSync(join(dir, '_locales', tag, 'messages.json'), 'utf8')), tag).toMatchObject({ manifest_name: { message: 'Stubstage' } });
    });
});
