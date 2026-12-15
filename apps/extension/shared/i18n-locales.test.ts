import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { args, checkLanguage, checkPlurals, compiledDir, compileAll, flatten, languageStatuses, languageTags, localesDir, messageType, parseMessage, readStatus, wrapperFile, wrapperSource } from '../scripts/i18n.mjs';

const fixtures = fileURLToPath(new URL('./text/fixtures/', import.meta.url));
const flat = (file: string) => flatten(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
const en = flat(join(localesDir, 'en.json'));
const temp: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'stubstage-locales-'));
  temp.push(d);
  return d;
};
afterAll(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));

// --- AC-3: the wrapper is made from en.json ---

describe('the typed wrapper is current (AC-3)', () => {
  it('messages.generated.ts is what en.json makes', () => {
    const fresh = wrapperSource(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')));
    expect(fresh === readFileSync(wrapperFile, 'utf8'), 'en.json changed but the wrapper did not: run `pnpm --filter @stubstage/extension i18n` and commit shared/text/messages.generated.ts').toBe(true);
  });
  it('a changed en.json makes a different wrapper (so the check above can fail)', () => {
    const tree = JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')) as { common: Record<string, string> };
    const changed = wrapperSource({ ...tree, common: { ...tree.common, brandNew: 'New {n, plural, one {#} other {#}}' } });
    expect(changed).not.toBe(readFileSync(wrapperFile, 'utf8'));
    expect(changed).toContain('brandNew: (params: { n: number }) => string;');
  });
});

// --- AC-2 (generator side): the types of the values ---

describe('value types of the wrapper (AC-2)', () => {
  const type = (message: string) => messageType(parseMessage(message));
  it('a message without values is a string, one with values a function of an object', () => {
    expect(type('Save')).toBe('string');
    expect(type('Hello {name}')).toBe('(params: { name: string | number }) => string');
  });
  it('plural and number take a number, select its options, date a Date', () => {
    expect(type('{n, plural, one {# a} other {# b}}')).toBe('(params: { n: number }) => string');
    expect(type('{n, number}')).toBe('(params: { n: number }) => string');
    expect(type('{n, number, ::.0}')).toBe('(params: { n: number }) => string');
    expect(type('{kind, select, a {x} b {y} other {z}}')).toBe('(params: { kind: "a" | "b" | "other" }) => string');
    expect(type('{on, select, true {x} other {y}}')).toBe('(params: { on: boolean }) => string');
    expect(type('{when, date, short}')).toBe('(params: { when: Date }) => string');
    expect(type('{when, time}')).toBe('(params: { when: Date }) => string');
  });
  it('the strongest use of a name wins, also inside branches', () => {
    expect(type('{n} and {n, number}')).toBe('(params: { n: number }) => string');
    expect(type('{n, plural, one {{n, number} x} other {# xs}} {m}')).toBe('(params: { n: number; m: string | number }) => string');
    expect(args(parseMessage('{k, select, a {{k}} other {z}}')).k?.kind).toBe('select');
  });
});

// --- AC-4: every language file is valid ---

/** Names the file and the key of every problem. */
const problemsOf = (file: string, lang: Record<string, string>, tag = file.replace(/\.json$/, '')) =>
  [...checkLanguage(en, lang).problems, ...checkPlurals(tag, lang)].map((p) => `${file}: ${p.key}: ${p.reason}`);

// --- gh-58e2 AC-1: pl, de, es and ja are complete ---

describe('pl, de, es and ja are shipped complete (gh-58e2 AC-1)', () => {
  it.each(['pl', 'de', 'es', 'ja'])('%s.json exists, misses no key of en.json, is valid, and keeps the product name', (tag) => {
    const lang = flat(join(localesDir, `${tag}.json`));
    expect(Object.keys(en).filter((k) => !(k in lang)), `${tag}: keys still missing`).toEqual([]);
    expect(problemsOf(`${tag}.json`, lang, tag)).toEqual([]);
    expect(lang['manifest.name']).toBe('Stubstage');
  });
});

describe('language files are valid (AC-4)', () => {
  const tags = languageTags(localesDir);
  it('English is there, and is a language of the folder', () => {
    expect(tags).toContain('en');
  });
  it.each(tags)('%s.json: valid ICU, only keys of en.json, the same arguments as English', (tag) => {
    const lang = flat(join(localesDir, `${tag}.json`));
    expect(problemsOf(`${tag}.json`, lang, tag)).toEqual([]);
    const { missing } = checkLanguage(en, lang);
    console.info(`${tag}.json: ${missing} of ${Object.keys(en).length} messages missing (they show in English)`);
  });
  it('the test fixtures pl and de are valid, and a missing key is not a failure', () => {
    for (const f of ['pl', 'de']) {
      const r = checkLanguage(en, flat(join(fixtures, `${f}.json`)));
      expect(r.problems, f).toEqual([]);
      expect(r.missing, f).toBeGreaterThan(1000);
    }
  });
  it('catches invalid ICU, naming file and key (self-test)', () => {
    const problems = problemsOf('broken-icu.json', flat(join(fixtures, 'broken-icu.json')));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^broken-icu\.json: common\.save: invalid ICU/);
    expect(problems[1]).toMatch(/^broken-icu\.json: common\.requests: invalid ICU/);
  });
  it('catches a key that is not in en.json (self-test)', () => {
    expect(problemsOf('broken-extra-key.json', flat(join(fixtures, 'broken-extra-key.json')))).toEqual(['broken-extra-key.json: common.notInEnglish: key is not in en.json']);
  });
  it('catches different argument names (self-test)', () => {
    const problems = problemsOf('broken-args.json', flat(join(fixtures, 'broken-args.json')));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^broken-args\.json: common\.requests: arguments differ from English: en has \[n:plural\], this has \[count:plural\]/);
    expect(problems[1]).toMatch(/^broken-args\.json: popup\.mocking: arguments differ from English: en has \[host:plain\], this has \[site:plain\]/);
  });
  it('catches a plural that lacks a category the language needs, naming file and key (58e AC-10, self-test)', () => {
    const lang = flat(join(fixtures, 'broken-plural.json'));
    expect(problemsOf('broken-plural.json', lang, 'pl')).toEqual([
      'broken-plural.json: common.requests: plural lacks few, many (pl needs one, few, many, other)',
    ]);
    // the same file is fine for English (one, other) and for a language with only `other`
    expect(problemsOf('broken-plural.json', lang, 'en')).toEqual([]);
    expect(problemsOf('broken-plural.json', lang, 'ja')).toEqual([]);
    // a nested plural and `other` alone for a language that needs more
    expect(checkPlurals('pl', { 'common.x': '{n, plural, other {a}}' }).map((p) => p.key)).toEqual(['common.x']);
    expect(checkPlurals('pl', { 'common.x': '{n, plural, =0 {none} other {some}}' })).toEqual([]); // exact values only: a choice of cases
    expect(checkPlurals('pl', { 'common.x': '{n, plural, =1 {x} other {# items}}' }).map((p) => p.key)).toEqual(['common.x']); // counted output: categories needed
    expect(checkPlurals('pl', { 'common.x': '{n, plural, =0 {none} one {a} other {some}}' }).map((p) => p.key)).toEqual(['common.x']);
    expect(checkPlurals('pl', { 'common.x': '{n, plural, one {a} few {b} many {c} other {d}}' })).toEqual([]);
    expect(checkPlurals('de', { 'common.x': '{n, plural, one {a} other {d}} {k, select, a {{n, plural, one {x} other {x}}} other {y}}' })).toEqual([]);
  });
  it('catches different argument kinds (self-test)', () => {
    const problems = problemsOf('broken-kind.json', flat(join(fixtures, 'broken-kind.json')));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/broken-kind\.json: common\.requests: arguments differ from English: en has \[n:plural\], this has \[n:plain\]/);
    expect(problems[1]).toMatch(/broken-kind\.json: common\.fileSize: arguments differ/);
  });
});

// --- AC-8: one AST asset for each language; only English ships ---

describe('compiled assets (AC-8)', () => {
  it('each language compiles to its own AST file, with the list of languages', () => {
    const from = tempDir();
    const out = tempDir();
    cpSync(join(localesDir, 'en.json'), join(from, 'en.json'));
    cpSync(join(fixtures, 'pl.json'), join(from, 'pl.json'));
    cpSync(join(fixtures, 'de.json'), join(from, 'de.json'));
    expect(compileAll(from, out)).toEqual(['en', 'de', 'pl']);
    expect(readdirSync(out).sort()).toEqual(['de.json', 'en.json', 'languages.json', 'pl.json']);
    const pl = JSON.parse(readFileSync(join(out, 'pl.json'), 'utf8')) as Record<string, { type: number }[]>;
    expect(Object.keys(pl).sort()).toEqual(['common.requests', 'common.save', 'popup.settings']);
    expect(pl['common.requests']?.[0]?.type).toBe(6);
    expect(JSON.parse(readFileSync(join(out, 'languages.json'), 'utf8'))).toEqual(['en', 'de', 'pl']);
    // an asset of a language that is gone is removed
    rmSync(join(from, 'pl.json'));
    compileAll(from, out);
    expect(readdirSync(out).sort()).toEqual(['de.json', 'en.json', 'languages.json']);
  });
  it('the production folder holds English and the four translations: no fixture is among the languages', () => {
    expect(languageTags(localesDir)).toEqual(['en', 'de', 'es', 'ja', 'pl']);
    expect(readdirSync(localesDir).sort()).toEqual(['de.json', 'en.json', 'es.json', 'ja.json', 'pl.json', 'status.json']);
    expect(localesDir.includes('fixtures')).toBe(false);
    expect(existsSync(compiledDir)).toBe(true);
    expect(readdirSync(compiledDir).sort()).toEqual(['de.json', 'en.json', 'es.json', 'ja.json', 'languages.json', 'pl.json']);
    expect(JSON.parse(readFileSync(join(compiledDir, 'languages.json'), 'utf8'))).toEqual(['en', 'de', 'es', 'ja', 'pl']);
  });
  it('the compiled English holds every message of en.json', () => {
    const ast = JSON.parse(readFileSync(join(compiledDir, 'en.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(ast).sort()).toEqual(Object.keys(en).sort());
  });
});

// --- AC-10: a new language file is found with no code change ---

describe('the language list comes from the files (AC-10)', () => {
  it('a new xx.json is listed with no code change; only valid *.json files count', () => {
    const dir = tempDir();
    cpSync(join(localesDir, 'en.json'), join(dir, 'en.json'));
    expect(languageTags(dir)).toEqual(['en']);
    writeFileSync(join(dir, 'xx.json'), JSON.stringify({ common: { save: 'Xx' } }));
    expect(languageTags(dir)).toEqual(['en', 'xx']);
    writeFileSync(join(dir, 'not-json.json'), '{ nope');
    writeFileSync(join(dir, 'array.json'), '[]');
    writeFileSync(join(dir, 'numbers.json'), JSON.stringify({ common: { save: 5 } }));
    writeFileSync(join(dir, 'Readme.json'), '{}');
    writeFileSync(join(dir, 'yy.txt'), '{}');
    mkdirSync(join(dir, 'zz.json'));
    expect(languageTags(dir)).toEqual(['en', 'xx']);
    writeFileSync(join(dir, 'pt-BR.json'), JSON.stringify({ common: { save: 'Salvar' } }));
    expect(languageTags(dir)).toEqual(['en', 'pt-BR', 'xx']);
  });
});

// --- 58e AC-11: the status file ---

describe('the status file (58e AC-11)', () => {
  it('is next to the language files and is never a language', () => {
    const dir = tempDir();
    cpSync(join(localesDir, 'en.json'), join(dir, 'en.json'));
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ xx: 'machine' }));
    writeFileSync(join(dir, 'xx.json'), JSON.stringify({ common: { save: 'Xx' } }));
    expect(languageTags(dir)).toEqual(['en', 'xx']);
    expect(readStatus(dir)).toEqual({ xx: 'machine' });
    expect(languageTags(localesDir)).not.toContain('status');
  });
  it('each shipped translation carries its status; no entry counts as machine; English and pseudo-locales carry none', () => {
    expect(languageStatuses(['en', 'de', 'pl', 'xx', 'en-XA'], { pl: 'reviewed', xx: 'machine', junk: 'x' })).toEqual({ de: 'machine', pl: 'reviewed', xx: 'machine' });
    expect(languageStatuses(['en'], {})).toEqual({});
  });
  it('a missing, broken or wrongly shaped file gives no entries; unknown values are dropped', () => {
    const dir = tempDir();
    expect(readStatus(dir)).toEqual({});
    writeFileSync(join(dir, 'status.json'), '{ nope');
    expect(readStatus(dir)).toEqual({});
    writeFileSync(join(dir, 'status.json'), '[]');
    expect(readStatus(dir)).toEqual({});
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ pl: 'reviewed', de: 'done', es: 5 }));
    expect(readStatus(dir)).toEqual({ pl: 'reviewed' });
  });
  it('the committed status file is valid: every translation has a status (machine until a person reviewed it)', () => {
    const status = readStatus();
    expect(Object.keys(status).sort()).toEqual(['de', 'es', 'ja', 'pl']);
    expect(Object.values(status).every((v) => v === 'machine' || v === 'reviewed')).toBe(true);
    expect(Object.keys(languageStatuses(languageTags(localesDir), status)).sort()).toEqual(['de', 'es', 'ja', 'pl']);
  });
});
