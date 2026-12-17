import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLanguage, compileFile, compileFlat, flatten, languageTags, localesDir, PSEUDO as SCRIPT_PSEUDO, PSEUDO_TAGS as SCRIPT_PSEUDO_TAGS, pseudoMessages, shippedTags } from '../scripts/i18n.mjs';
import { badgeFor } from './tab-stats';
import { AUTO, directionOf, isMachine, languageName, languageOptions, languageService, PSEUDO, PSEUDO_LONG, PSEUDO_RTL, PSEUDO_TAGS, readStatuses, resolveLanguage, selectable, type LanguageDeps } from './text/language';
import { createI18n, i18n, text, type Catalog } from './text/text';

const fixtures = fileURLToPath(new URL('./text/fixtures/', import.meta.url));
const enFlat = flatten(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')));
const english = (): Catalog => compileFile(join(localesDir, 'en.json')) as unknown as Catalog;
const pseudo = (): Catalog => compileFlat(pseudoMessages(enFlat)) as unknown as Catalog;

afterEach(() => {
  vi.restoreAllMocks();
  i18n.switchTo('en', english());
});

describe('resolveLanguage (AC-1)', () => {
  const files = ['en', 'pl', 'pt', 'pt-BR', 'de'];
  it('a stored tag with a file wins over the browser', () => {
    expect(resolveLanguage('de', ['pl'], files)).toBe('de');
    expect(resolveLanguage('pt-BR', ['en'], files)).toBe('pt-BR');
    expect(resolveLanguage('PL', ['de'], files)).toBe('pl');
  });
  it('nothing stored, auto, broken, or a tag with no file: the first browser language that has a file', () => {
    for (const stored of [undefined, null, AUTO, 42, {}, '', 'xx', 'fr']) expect(resolveLanguage(stored, ['de-AT', 'pl'], files), String(stored)).toBe('de');
    expect(resolveLanguage('xx', ['fr', 'pl-PL', 'de'], files)).toBe('pl');
  });
  it('exact tag first, then base', () => {
    expect(resolveLanguage(undefined, ['pt-BR'], files)).toBe('pt-BR');
    expect(resolveLanguage(undefined, ['pt-PT'], files)).toBe('pt');
    expect(resolveLanguage(undefined, ['pt-BR'], ['en', 'pt'])).toBe('pt');
    expect(resolveLanguage(undefined, ['pl-PL'], files)).toBe('pl');
    expect(resolveLanguage(undefined, ['zh-Hant-TW'], ['en', 'zh-Hant'])).toBe('zh-Hant');
    expect(resolveLanguage(undefined, ['pt-br'], files)).toBe('pt-BR');
  });
  it('the first entry that has a file wins, even a base match of an earlier entry', () => {
    expect(resolveLanguage(undefined, ['pl-PL', 'de'], files)).toBe('pl');
    expect(resolveLanguage(undefined, ['fr', 'de'], files)).toBe('de');
  });
  it('no match: English', () => {
    expect(resolveLanguage(undefined, ['fr', 'ja'], files)).toBe('en');
    expect(resolveLanguage(undefined, [], files)).toBe('en');
    expect(resolveLanguage('pl', ['pl'], ['en'])).toBe('en');
  });
});

describe('the language list (AC-2, AC-3)', () => {
  it('the pseudo-locale counts as selectable only in dev and test builds', () => {
    expect(selectable(['en', PSEUDO, 'pl'], true)).toEqual(['en', 'pl', PSEUDO]);
    expect(selectable(['en', PSEUDO, 'pl'], false)).toEqual(['en', 'pl']);
  });
  it('(gh-58e2 AC-2) production offers English, then pl, de, es, ja in that order, whatever order the files come in; a language not listed follows', () => {
    expect(selectable(languageTags(localesDir), false)).toEqual(['en', 'pl', 'de', 'es', 'ja']);
    expect(selectable(['ja', 'es', 'de', 'pl', 'en'], false)).toEqual(['en', 'pl', 'de', 'es', 'ja']);
    expect(selectable(['en', 'xx', 'de', 'aa'], false)).toEqual(['en', 'de', 'xx', 'aa']);
  });
  it('(gh-58e2 AC-2) the picker labels: each language in its own name, de, es, ja and pl (until reviewed) carry the machine suffix', () => {
    const machine = (name: string) => `${name} (machine-translated)`;
    const all = ['en', 'de', 'es', 'ja', 'pl'];
    expect(languageOptions(all, { de: 'machine', es: 'machine', ja: 'machine', pl: 'machine' }, false, machine).map((o) => o.label)).toEqual(['English', 'polski (machine-translated)', 'Deutsch (machine-translated)', 'español (machine-translated)', '日本語 (machine-translated)']);
    expect(languageOptions(all, { de: 'machine', es: 'machine', ja: 'machine', pl: 'reviewed' }, false, machine)[1]).toEqual({ tag: 'pl', label: 'polski' });
  });
  it('only English alone shows no picker; a second file makes it appear', () => {
    expect(selectable(['en', 'pl'], false).length).toBeGreaterThan(1);
    expect(selectable(['en', PSEUDO], false).length).toBe(1);
  });
  it('names a language in its own name; the tag when the browser has none', () => {
    expect(languageName('en')).toBe('English');
    expect(languageName('pl')).toBe('polski');
    expect(languageName('de')).toBe('Deutsch');
    expect(languageName('not a tag')).toBe('not a tag');
    expect(languageName(PSEUDO).length).toBeGreaterThan(0);
  });
  it('the runtime and the build script name the pseudo-locales the same', () => {
    expect(PSEUDO).toBe(SCRIPT_PSEUDO);
    expect([...PSEUDO_TAGS]).toEqual([...SCRIPT_PSEUDO_TAGS]);
    expect(PSEUDO_TAGS).toEqual(['en-XA', 'en-XL', 'ar-XB']);
  });
  it('(gh-58d2 AC-2, AC-3) every pseudo-locale is selectable in dev and test builds, none in production', () => {
    const all = ['en', ...PSEUDO_TAGS, 'pl'];
    expect(selectable(all, true)).toEqual(['en', 'pl', ...PSEUDO_TAGS]);
    expect(selectable(all, false)).toEqual(['en', 'pl']);
    expect(selectable(['en', ...PSEUDO_TAGS], false).length).toBe(1);
  });
});

/** A language service over fakes: the stored choice, the files that exist, and the browser's languages. */
function rig({ stored, files: given, preferred, ...over }: Partial<Omit<LanguageDeps, 'preferred'>> & { stored?: unknown; files?: Record<string, unknown>; preferred?: string[] } = {}) {
  let watcher = () => {};
  const state = { stored, loads: [] as string[] };
  const files: Record<string, unknown> = given ?? { pl: compileFile(join(fixtures, 'pl.json')), de: compileFile(join(fixtures, 'de.json')), [PSEUDO]: pseudo() };
  const target = createI18n(english());
  const deps: LanguageDeps = {
    i18n: target,
    read: async () => state.stored,
    languages: async () => ['en', ...Object.keys(files)],
    load: async (tag) => {
      state.loads.push(tag);
      if (!(tag in files)) throw new Error('404');
      return files[tag];
    },
    preferred: () => preferred ?? ['en-US'],
    watch: (changed) => {
      watcher = changed;
      return () => {};
    },
    ...over,
  };
  const service = languageService(deps);
  return { service, target, state, change: async (stored: unknown) => { state.stored = stored; watcher(); await service.refresh(); } };
}

describe('the language service (AC-1, AC-4, AC-12)', () => {
  it('loads the stored language before it says it is ready', async () => {
    const r = rig({ stored: 'de' });
    expect(await r.service.start()).toBe('de');
    expect(r.target.language).toBe('de');
    expect(r.target.text.common.requests({ n: 2 })).toBe('2 Anfragen');
  });
  it('follows the browser when nothing is stored', async () => {
    const r = rig({ preferred: ['pl-PL'] });
    await r.service.start();
    expect(r.target.language).toBe('pl');
  });
  it('a stored change switches the language live and tells the listeners', async () => {
    const r = rig({ stored: 'de' });
    await r.service.start();
    const seen: string[] = [];
    r.service.subscribe(() => seen.push(r.target.language));
    await r.change('pl');
    expect(r.target.language).toBe('pl');
    await r.change(AUTO);
    expect(r.target.language).toBe('en');
    expect(seen.at(-1)).toBe('en');
    expect(seen).toContain('pl');
  });
  it('the last stored choice wins when changes come fast', async () => {
    const r = rig({ stored: 'de' });
    await r.service.start();
    r.state.stored = 'pl';
    const a = r.service.refresh();
    r.state.stored = 'de';
    const b = r.service.refresh();
    await Promise.all([a, b]);
    expect(r.target.language).toBe('de');
  });
  it('the list of languages is read once', async () => {
    const calls = vi.fn(async () => ['en', 'pl']);
    const r = rig({ languages: calls, stored: 'pl' });
    await r.service.start();
    await r.change('en');
    expect(calls).toHaveBeenCalledTimes(1);
  });
  it('a language whose asset fails to load: English, one warning, nothing throws, the picker choice still works (AC-12)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = rig({ stored: 'pl', files: {} , languages: async () => ['en', 'pl'] });
    await expect(r.service.start()).resolves.toBe('en');
    expect(r.target.text.common.save).toBe('Save');
    expect(warn).toHaveBeenCalledTimes(1);
    await expect(r.change('en')).resolves.toBeUndefined();
  });
  it('an asset that is not a catalog: English, one warning (AC-12)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = rig({ stored: 'pl', files: { pl: { 'common.save': 'Zapisz' } } });
    await r.service.start();
    expect(r.target.language).toBe('en');
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('a list of languages that cannot be read, or is not a list: English only', async () => {
    for (const languages of [async () => { throw new Error('x'); }, async () => 'pl' as unknown as string[], async () => []]) {
      const r = rig({ languages, stored: 'pl' });
      expect(await r.service.start()).toBe('en');
    }
  });
  it('a broken stored value is read as auto', async () => {
    const r = rig({ stored: { a: 1 }, preferred: ['de'] });
    await r.service.start();
    expect(r.target.language).toBe('de');
    const failing = rig({ read: async () => { throw new Error('storage'); }, preferred: ['de'] });
    await failing.service.start();
    expect(failing.target.language).toBe('de');
  });
  it('what auto would give, for the picker label', async () => {
    const r = rig({ stored: 'pl', preferred: ['de-AT'] });
    expect(await r.service.auto()).toBe('de');
  });
  it('tells the page which language it has (html lang)', async () => {
    const applied = vi.fn();
    const r = rig({ stored: 'de', applied });
    await r.service.start();
    expect(applied).toHaveBeenLastCalledWith('de');
  });
});

describe('the toolbar title follows the language (AC-7)', () => {
  const stats = { answered: 3, missed: 0, flag: false, docs: {}, retired: [] } as unknown as Parameters<typeof badgeFor>[0];
  it('badgeFor reads the language when it is called; the badge text stays', () => {
    const english_ = badgeFor(stats, false, '127.0.0.1');
    i18n.switchTo(PSEUDO, pseudo());
    const accented = badgeFor(stats, false, '127.0.0.1');
    expect(accented.text).toBe(english_.text);
    expect(accented.title).not.toBe(english_.title);
    expect(accented.title).toMatch(/[áéíóú]/);
    expect(badgeFor({ ...stats, missed: 2 }, false).text).toBe('!');
    i18n.switchTo('en', english());
    expect(badgeFor(stats, false, '127.0.0.1').title).toBe(english_.title);
  });
});

describe('the pseudo-locale (AC-8)', () => {
  const ps = pseudoMessages(enFlat);
  it('is valid ICU with the same placeholders as English, and nothing missing', () => {
    expect(checkLanguage(enFlat, ps)).toEqual({ problems: [], missing: 0 });
    expect(Object.keys(ps)).toEqual(Object.keys(enFlat));
  });
  it('accents the text and makes it about 30% longer', () => {
    expect(ps['popup.settings']).toMatch(/^Šéťťíñĝš~+$/);
    expect(ps['popup.openPanel']!.length).toBeGreaterThanOrEqual(Math.ceil('Open panel'.length * 1.3) - 1);
    expect(ps['popup.openPanel']).not.toBe(enFlat['popup.openPanel']);
    const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
    const total = (o: Record<string, string>) => Object.values(o).reduce((n, s) => n + s.length, 0);
    expect(total(ps) / total(enFlat)).toBeGreaterThan(1.2);
    expect(letters(ps['popup.settings']!)).toBeGreaterThan(0);
  });
  it('keeps placeholders, plural keywords and # untouched', () => {
    expect(ps['offsite.carry']).toContain('{to}');
    expect(ps['common.requests']).toMatch(/^\{n, plural, one \{.*\} other \{.*\}\}$/);
    const withPound = Object.entries(enFlat).find(([, m]) => m.includes('#'));
    if (withPound) expect(ps[withPound[0]]).toContain('#');
  });
  it('escapes braces, quotes and # that are text, so the message still means the same', () => {
    const odd = pseudoMessages({ a: "It''s '{'quoted'}' {n, plural, other {'#' of #}} done", b: '{n, number, ::group-off} items {d, date, short}' });
    expect(checkLanguage({ a: "It''s '{'quoted'}' {n, plural, other {'#' of #}} done", b: '{n, number, ::group-off} items {d, date, short}' }, odd).problems).toEqual([]);
    expect(odd.a).toContain("'#'");
    expect(odd.b).toContain('::group-off');
  });
  it('shows the right plural form with its number, and a real value for a placeholder', () => {
    const target = createI18n(english());
    target.switchTo(PSEUDO, pseudo());
    const one = target.text.common.requests({ n: 1 });
    const many = target.text.common.requests({ n: 5 });
    expect(one).toMatch(/^1 ŕéɋúéšť~+$/);
    expect(many).toMatch(/^5 ŕéɋúéšťš~+$/);
    expect(target.text.offsite.carry({ to: 'api.example.com' })).toContain('api.example.com');
  });
  it('is made at build and never ships in production', () => {
    expect(shippedTags(['en', PSEUDO, 'pl'], 'production')).toEqual(['en', 'pl']);
    expect(shippedTags(['en', ...SCRIPT_PSEUDO_TAGS, 'pl'], 'production')).toEqual(['en', 'pl']);
    expect(shippedTags(['en', ...SCRIPT_PSEUDO_TAGS], 'e2e')).toEqual(['en', ...SCRIPT_PSEUDO_TAGS]);
    expect(shippedTags(['en', PSEUDO, 'pl'], 'e2e')).toEqual(['en', PSEUDO, 'pl']);
    expect(shippedTags(['en', PSEUDO], 'development')).toEqual(['en', PSEUDO]);
    // the source folder has no pseudo file: it is not a language people translate
    expect(languageTags(localesDir)).not.toContain(PSEUDO);
  });
});

describe('the long-word pseudo-locale en-XL (gh-58d2 AC-1)', () => {
  const xl = pseudoMessages(enFlat, PSEUDO_LONG);
  it('is valid ICU with the same placeholders as English, and nothing missing', () => {
    expect(checkLanguage(enFlat, xl)).toEqual({ problems: [], missing: 0 });
    expect(Object.keys(xl)).toEqual(Object.keys(enFlat));
  });
  it('accents like en-XA and writes each word of 4+ letters twice, with no break', () => {
    expect(xl['popup.settings']).toBe('ŠéťťíñĝšŠéťťíñĝš');
    expect(xl['popup.openPanel']).toBe('Óƥéñ' + 'Óƥéñ' + ' ' + 'ƥáñéĺƥáñéĺ');
    expect(pseudoMessages({ a: 'Go to the ends of it' }, PSEUDO_LONG).a).toBe('Ĝó ťó ťĥé éñďšéñďš óƒ íť');
    expect(xl['popup.settings']).not.toMatch(/[\s~]/);
  });
  it('leaves arguments, plurals, # and quoting alone', () => {
    const src = { a: "It''s '{'quoted'}' {n, plural, one {# request} other {# requests}} for {host} {d, date, short}" };
    const out = pseudoMessages(src, PSEUDO_LONG).a!;
    expect(checkLanguage(src, { a: out }).problems).toEqual([]);
    expect(out).toContain('{host}');
    expect(out).toContain('{n, plural, one {# ŕéɋúéšťŕéɋúéšť} other {# ŕéɋúéšťšŕéɋúéšťš}}');
    expect(out).toContain("'{'");
  });
  it('does not change the en-XA transform', () => {
    expect(pseudoMessages(enFlat)).toEqual(pseudoMessages(enFlat, PSEUDO));
    expect(pseudoMessages(enFlat)['popup.settings']).toMatch(/^Šéťťíñĝš~+$/);
    expect(pseudoMessages({ a: 'Add {x}' }, 'en-XA').a).toBe('Áďď ~{x}');
  });
  it('rejects a tag that is not a pseudo-locale', () => {
    expect(() => pseudoMessages(enFlat, 'pl')).toThrow();
  });
});

describe('the right-to-left pseudo-locale ar-XB (gh-58d2 AC-2)', () => {
  const RLO = '\u202E';
  const PDF = '\u202C';
  const xb = pseudoMessages(enFlat, PSEUDO_RTL);
  it('is valid ICU with the same placeholders as English, and nothing missing', () => {
    expect(checkLanguage(enFlat, xb)).toEqual({ problems: [], missing: 0 });
    expect(Object.keys(xb)).toEqual(Object.keys(enFlat));
  });
  it('wraps each word of literal text in RLO...PDF', () => {
    expect(xb['popup.settings']).toBe(`${RLO}Settings${PDF}`);
    expect(xb['popup.openPanel']).toBe(`${RLO}Open${PDF} ${RLO}panel${PDF}`);
  });
  it('swaps the arrows and leaves arguments, plurals and # untouched', () => {
    const src = { a: '← Back to {name}', b: 'Next →', c: '{n, plural, one {# request} other {# requests}}' };
    const out = pseudoMessages(src, PSEUDO_RTL);
    expect(out.a).toBe(`→ ${RLO}Back${PDF} ${RLO}to${PDF} {name}`);
    expect(out.b).toBe(`${RLO}Next${PDF} ←`);
    expect(out.c).toBe(`{n, plural, one {# ${RLO}request${PDF}} other {# ${RLO}requests${PDF}}}`);
    expect(checkLanguage(src, out).problems).toEqual([]);
  });
});

describe('the direction of a language (gh-58d2 AC-6)', () => {
  it('right to left: the RTL base subtags and ar-XB', () => {
    for (const tag of ['ar-EG', 'ar', 'he', 'iw', 'fa-IR', 'ur', 'ps', 'yi', 'ckb', 'dv', 'sd', 'ug', 'arc', 'ar-XB', 'AR-xb', 'he_IL']) expect(directionOf(tag), tag).toBe('rtl');
  });
  it('left to right: everything else, including the other pseudo-locales and a broken tag', () => {
    for (const tag of ['en', 'pl', 'en-XA', 'en-XL', 'de', 'ja', 'xx', '', 'not a tag', 'en-US']) expect(directionOf(tag), tag).toBe('ltr');
    expect(directionOf(undefined as unknown as string)).toBe('ltr');
  });
  it('works without Intl.Locale#getTextInfo (Chrome 116)', () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    const saved = Object.getOwnPropertyDescriptor(proto, 'getTextInfo');
    const savedInfo = Object.getOwnPropertyDescriptor(proto, 'textInfo');
    delete proto.getTextInfo;
    delete proto.textInfo;
    try {
      expect(directionOf('ar-EG')).toBe('rtl');
      expect(directionOf('ar-XB')).toBe('rtl');
      expect(directionOf('pl')).toBe('ltr');
      expect(directionOf('en-XL')).toBe('ltr');
    } finally {
      if (saved) Object.defineProperty(proto, 'getTextInfo', saved);
      if (savedInfo) Object.defineProperty(proto, 'textInfo', savedInfo);
    }
  });
  it('asks Intl.Locale when it can: a right-to-left script outside the list', () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    const saved = Object.getOwnPropertyDescriptor(proto, 'getTextInfo');
    Object.defineProperty(proto, 'getTextInfo', { configurable: true, value: () => ({ direction: 'rtl' }) });
    try {
      expect(directionOf('zz')).toBe('rtl');
    } finally {
      if (saved) Object.defineProperty(proto, 'getTextInfo', saved);
      else delete proto.getTextInfo;
    }
  });
});

describe('string arguments in a right-to-left language (gh-58d2 AC-9)', () => {
  const FSI = '\u2068';
  const PDI = '\u2069';
  it('are isolated in a right-to-left language only; English and left-to-right pseudo-locales are untouched', () => {
    const target = createI18n(english());
    const back = () => target.text.har.back({ name: 'checkout.har' });
    expect(back()).toBe('‹ Back to checkout.har');
    target.switchTo(PSEUDO_RTL, compileFlat(pseudoMessages(enFlat, PSEUDO_RTL)) as unknown as Catalog);
    expect(back()).toContain(`${FSI}checkout.har${PDI}`);
    target.switchTo(PSEUDO_LONG, compileFlat(pseudoMessages(enFlat, PSEUDO_LONG)) as unknown as Catalog);
    expect(back()).not.toMatch(/[\u2066-\u2069]/);
  });
  it('select keys and numbers are not wrapped, so the message still resolves', () => {
    const target = createI18n(english());
    target.switchTo(PSEUDO_RTL, compileFlat(pseudoMessages(enFlat, PSEUDO_RTL)) as unknown as Catalog);
    expect(target.text.common.requests({ n: 2 })).toContain('2');
    expect(target.text.common.requests({ n: 2 })).not.toMatch(/[\u2066-\u2069]/);
    expect(target.text.common.fileSize({ unit: 'KB', value: 12 })).toContain('12');
    expect(target.text.common.fileSize({ unit: 'KB', value: 12 })).not.toMatch(/[\u2066-\u2069]/);
  });
});

// 58e AC-12: the picker says when a language is machine-translated (the fixture language xx stands for a shipped translation).
describe('machine-translated label (58e AC-12)', () => {
  const statuses = readStatuses({ xx: 'machine', yy: 'reviewed', zz: 'other' });
  it('reads the status map and drops anything else', () => {
    expect(statuses).toEqual({ xx: 'machine', yy: 'reviewed' });
    expect(readStatuses(null)).toEqual({});
    expect(readStatuses(['xx'])).toEqual({});
  });
  it('only a machine language is labelled: not reviewed, not English, not an unknown tag', () => {
    expect(isMachine('xx', statuses)).toBe(true);
    expect(isMachine('yy', statuses)).toBe(false);
    expect(isMachine('en', statuses)).toBe(false);
    expect(isMachine('qq', statuses)).toBe(false);
  });
  it('both texts are en.json messages: the option "<name> (machine-translated)" and a one-line note', () => {
    expect(text.options.languageMachine({ name: 'xx' })).toBe('xx (machine-translated)');
    expect(text.options.languageMachineNote).toBe('This language was machine-translated and has not been reviewed by a person yet.');
  });
});
