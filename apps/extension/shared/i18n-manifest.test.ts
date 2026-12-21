import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkManifestTexts, chromeLocale, flatten, languageTags, localesDir, manifestMessages, writeChromeLocales } from '../scripts/i18n.mjs';
import { pageTitle } from './page-title';

const flat = (file: string) => flatten(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
const temp: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'stubstage-manifest-'));
  temp.push(d);
  return d;
};
afterAll(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A folder of language files: `{ tag: tree }`. */
const folder = (files: Record<string, unknown>) => {
  const dir = tempDir();
  for (const [tag, tree] of Object.entries(files)) writeFileSync(join(dir, `${tag}.json`), JSON.stringify(tree));
  return dir;
};
const messagesOf = (out: string, name: string) => JSON.parse(readFileSync(join(out, '_locales', name, 'messages.json'), 'utf8')) as Record<string, { message: string }>;
const manifestGroup = { manifest: { name: 'Stubstage', description: 'Zdecyduj, co twoje API odpowie.', actionTitle: 'Stubstage' } };

describe('58d AC-2: _locales/en is made from en.json', () => {
  it('has the same English as before, as plain Chrome messages', () => {
    const out = tempDir();
    expect(writeChromeLocales(localesDir, out).written).toEqual(['en', 'de', 'es', 'ja', 'pl']);
    expect(messagesOf(out, 'en')).toEqual({
      manifest_name: { message: 'Stubstage' },
      manifest_description: { message: 'Decide what your API says next. Mock fetch and XHR responses on the sites you choose, in order, slow or failing.' },
      manifest_actionTitle: { message: 'Stubstage' },
    });
  });
  it('(gh-58e2 AC-2) pl, de, es and ja each get their own folder with the product name, a description and the toolbar title', () => {
    const out = tempDir();
    writeChromeLocales(localesDir, out);
    for (const tag of ['pl', 'de', 'es', 'ja']) {
      const m = messagesOf(out, tag);
      expect(Object.keys(m).sort(), tag).toEqual(['manifest_actionTitle', 'manifest_description', 'manifest_name']);
      expect(m.manifest_name?.message, tag).toBe('Stubstage');
      expect(m.manifest_description?.message, tag).not.toBe('Decide what your API says next.');
    }
  });
  it('quotes of ICU are resolved, so the Chrome text is the text a person reads', () => {
    expect(manifestMessages({ 'manifest.description': "Don''t wait" })).toEqual({ manifest_description: { message: "Don't wait" } });
  });
});

describe('58d AC-3: a language file with manifest keys gets its _locales folder, with no code change', () => {
  it('pt-BR becomes pt_BR with its texts', () => {
    const dir = folder({ en: manifestGroup, 'pt-BR': manifestGroup });
    const out = tempDir();
    expect(writeChromeLocales(dir, out)).toEqual({ written: ['en', 'pt_BR'], skipped: [] });
    expect(messagesOf(out, 'pt_BR').manifest_description?.message).toBe('Zdecyduj, co twoje API odpowie.');
    expect(chromeLocale('pt-BR')).toBe('pt_BR');
    expect(chromeLocale('de')).toBe('de');
  });
  it('a tag Chrome does not support is skipped and reported; the pseudo-locale never gets a folder', () => {
    const dir = folder({ en: manifestGroup, xx: manifestGroup, 'en-XA': manifestGroup, 'en-XL': manifestGroup, 'ar-XB': manifestGroup });
    const out = tempDir();
    expect(writeChromeLocales(dir, out)).toEqual({ written: ['en'], skipped: ['xx'] });
    expect(existsSync(join(out, '_locales', 'xx'))).toBe(false);
    for (const f of ['en_XA', 'en_XL', 'ar_XB', 'ar']) expect(existsSync(join(out, '_locales', f))).toBe(false);
  });
  it('a language lacking a manifest key gets no entry for it; one without any manifest key gets no folder', () => {
    const dir = folder({ en: manifestGroup, de: { manifest: { description: 'Entscheide, was deine API als Nächstes sagt.' } }, fr: { common: { save: 'Enregistrer' } } });
    const out = tempDir();
    expect(writeChromeLocales(dir, out).written).toEqual(['en', 'de']);
    expect(Object.keys(messagesOf(out, 'de'))).toEqual(['manifest_description']);
    expect(existsSync(join(out, '_locales', 'fr'))).toBe(false);
  });
});

describe('58d AC-4: manifest texts in every language file', () => {
  it('every language in shared/text/locales passes (language and key named on failure)', () => {
    const found = languageTags(localesDir).flatMap((tag) => checkManifestTexts(flat(join(localesDir, `${tag}.json`))).map((p) => `${tag} ${p.key}: ${p.reason}`));
    expect(found).toEqual([]);
  });
  it('fails on ICU arguments, a long name or description, and a translated product name', () => {
    expect(checkManifestTexts({ 'manifest.description': 'Hello {name}' })).toMatchObject([{ key: 'manifest.description' }]);
    expect(checkManifestTexts({ 'manifest.description': '{n, plural, one {a} other {b}}' })).toHaveLength(1);
    expect(checkManifestTexts({ 'manifest.name': 'Stubstage', 'manifest.description': 'x'.repeat(132) })).toEqual([]);
    expect(checkManifestTexts({ 'manifest.description': 'x'.repeat(133) })).toMatchObject([{ key: 'manifest.description', reason: expect.stringContaining('132') }]);
    expect(checkManifestTexts({ 'manifest.name': 'Stubstage' + 'x'.repeat(67) }).map((p) => p.reason).join()).toContain('75');
    expect(checkManifestTexts({ 'manifest.name': 'Stubstäge' })).toMatchObject([{ key: 'manifest.name' }]);
    expect(checkManifestTexts({ 'common.save': 'Save {x}' })).toEqual([]);
  });
});

describe('58d AC-6: the page title is read from the language file', () => {
  it('popup and side panel show the product title, settings its own, others keep theirs', () => {
    expect(pageTitle('/popup.html')).toBe('Stubstage');
    expect(pageTitle('/sidepanel.html')).toBe('Stubstage');
    expect(pageTitle('/options.html')).toBe('Stubstage settings');
    expect(pageTitle('/testbed.html')).toBeUndefined();
  });
});
