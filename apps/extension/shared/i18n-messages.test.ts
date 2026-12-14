import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileFile, localesDir, parseMessage } from '../scripts/i18n.mjs';
import * as compose from './text/compose';
import { createIntl } from './text/intl';
import { wordsOf, type Problem } from './problem-text';
import { createI18n, i18n, text, type Catalog } from './text/text';

const fixtures = fileURLToPath(new URL('./text/fixtures/', import.meta.url));
const fixture = (name: string) => join(fixtures, `${name}.json`);
const json = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
/** English as the runtime gets it: the compiled AST asset. */
const english = (): Catalog => compileFile(join(localesDir, 'en.json')) as unknown as Catalog;
const language = (name: string): Catalog => compileFile(fixture(name)) as unknown as Catalog;

afterEach(() => vi.restoreAllMocks());

// --- AC-1: English is byte-identical to the English of before the migration ---

type Row = { fn: string; args: unknown[]; out: unknown } | { key: string; out: unknown };
type Moved = { to?: string; mode: 'string' | 'named' | 'object' | 'compose' | 'array'; params?: string[]; compose?: string };
const rows = json<Row[]>(join(fixtures, 'en-snapshot.json'));
const moved = json<Record<string, Moved>>(join(fixtures, 'en-migration.json'));

const decode = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.$undef) return undefined;
    if (typeof o.$date === 'string') return new Date(o.$date);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]));
  }
  return v;
};
const at = (root: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], root);

/** What the new code gives for one old call: the message with named values, or the composing helper. */
function render(row: Row): unknown {
  const old = 'fn' in row ? row.fn : row.key;
  const args = 'fn' in row ? (row.args.map(decode) as unknown[]) : [];
  if (old.startsWith('problem.')) return wordsOf({ path: 'x', code: old.slice('problem.'.length), params: args[0] ?? {} } as unknown as Problem);
  if (old === 'importer.kinds') return compose.importKinds();
  if (old === 'importer.other') return compose.importOther();
  const to = moved[old];
  if (!to) throw new Error(`no new home for ${old}`);
  if (to.mode === 'compose') return (at(compose, to.compose as string) as (...a: unknown[]) => unknown)(...args);
  const target = at(text, to.to as string);
  if (to.mode === 'string') return target;
  const values = to.mode === 'object' ? args[0] : Object.fromEntries((to.params as string[]).map((p, i) => [p, args[i]]));
  return (target as (v: unknown) => unknown)(values);
}

describe('English output is byte-identical to before the migration (AC-1)', () => {
  it('the snapshot covers every kind of message', () => {
    expect(rows.length).toBeGreaterThan(2000);
    expect(rows.filter((r) => 'fn' in r).length).toBeGreaterThan(1400);
    const fns = new Set(rows.flatMap((r) => ('fn' in r ? [r.fn] : [])));
    for (const f of ['popup.counts', 'offsite.importButton', 'check.failing', 'record.fullCalls', 'check.min', 'openapi.problems', 'ai.errors.limit', 'common.couldNotSave']) expect(fns.has(f), f).toBe(true);
  });
  it('every message of the snapshot renders to the same text', () => {
    const wrong: string[] = [];
    for (const row of rows) {
      let got: unknown;
      try {
        got = render(row);
      } catch (error) {
        got = `throws: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (JSON.stringify(got) !== JSON.stringify(row.out)) wrong.push(`${'fn' in row ? row.fn + JSON.stringify(row.args) : row.key}: ${JSON.stringify(got)} instead of ${JSON.stringify(row.out)}`);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(wrong).toHaveLength(0);
  });
  it('the zero cases keep their own words', () => {
    expect(text.popup.counts({ mocksOn: 0, answered: 3 })).toBe('No mocks on. 3 requests answered since the page loaded.');
    expect(text.check.problems({ n: 0 })).toBe('No problems left');
    expect(text.check.failing({ n: 0 })).toBe('All checked mocks match it.');
  });
});

// --- AC-5: plurals follow the language ---

describe('plurals (AC-5)', () => {
  it('Polish (test fixture) picks one, few, many, few for 1, 2, 5, 22', async () => {
    const pl = createI18n(english());
    await pl.load('pl', async () => language('pl'));
    expect(pl.language).toBe('pl');
    expect([1, 2, 5, 22].map((n) => pl.text.common.requests({ n }))).toEqual(['one 1', 'few 2', 'many 5', 'few 22']);
    expect(pl.text.common.save).toBe('Zapisz');
  });
  it('English picks one and other', () => {
    expect(text.common.requests({ n: 1 })).toBe('1 request');
    expect([0, 2, 5, 22].map((n) => text.common.requests({ n }))).toEqual(['0 requests', '2 requests', '5 requests', '22 requests']);
  });
});

// --- AC-6: numbers, sizes, durations, lists and dates through Intl ---

describe('Intl in the active language (AC-6)', () => {
  const german = async () => {
    const de = createI18n(english());
    await de.load('de', async () => language('de'));
    return de;
  };
  it('numbers, sizes, durations and lists follow the language (German test fixture)', async () => {
    const de = await german();
    const intl = createIntl(de);
    expect(de.text.har.progress({ done: 1240, total: 2000 })).toBe('1.240 von etwa 2.000');
    expect(intl.fileSize(48.2 * 1024 * 1024)).toBe('48,2 MB');
    expect(intl.fileSize(840)).toBe('840 B');
    expect(intl.fileSize(12 * 1024)).toBe('12 KB');
    expect(intl.list(['a', 'b', 'c'])).toBe('a, b und c');
    expect(intl.clock(42_000)).toBe('0:42');
    expect(intl.clock(725_000)).toBe('12:05');
  });
  it('relative time is a plural message with the number formatted by Intl', async () => {
    const de = await german();
    expect(de.text.check.updated({ unit: 'minute', n: 1240 })).toBe('vor 1.240 Minuten');
    expect(de.text.check.updated({ unit: 'hour', n: 1 })).toBe('vor 1 Stunde');
    expect(text.check.updated({ unit: 'minute', n: 5 })).toBe('Updated 5 minutes ago.');
    expect(compose.updated(0)).toBe('Updated just now.');
    expect(compose.updated(61)).toBe('Updated 1 hour ago.');
    expect(compose.updated(3000)).toBe('Updated 2 days ago.');
  });
  it('English keeps its sizes, durations, lists and the fixed date pattern', () => {
    const intl = createIntl(i18n);
    expect([840, 12 * 1024, 48.2 * 1024 * 1024].map(intl.fileSize)).toEqual(['840 B', '12 KB', '48.2 MB']);
    expect(intl.list(['a', 'b', 'c'])).toBe('a, b and c');
    expect(intl.list(['a', 'b', 'c'], 'disjunction')).toBe('a, b or c');
    expect(intl.list(['a', 'b', 'c'], 'unit')).toBe('a, b, c');
    expect(intl.clock(3_600_000)).toBe('60:00');
    expect(intl.dayMonth(new Date(2026, 11, 8, 12))).toBe('8 Dec');
  });
  it('the German date pattern stays en-GB in this release', async () => {
    const intl = createIntl(await german());
    expect(intl.dayMonth(new Date(2026, 11, 8, 12))).toBe('8 Dec');
  });
  it('the English-only helpers are gone', () => {
    expect(() => readFileSync(fileURLToPath(new URL('./text/en.ts', import.meta.url)))).toThrow();
    const sources = ['intl.ts', 'compose.ts', 'text.ts'].map((f) => readFileSync(fileURLToPath(new URL(`./text/${f}`, import.meta.url)), 'utf8')).join('\n');
    for (const gone of [/const plural\b/, /const count\b/, /const joinWords\b/, /toLocaleString\(/, /'KB'\s*:/]) expect(sources).not.toMatch(gone);
  });
});

// --- AC-7: fallback ---

describe('fallback (AC-7)', () => {
  it('a key a language lacks shows in English', async () => {
    const pl = createI18n(english());
    await pl.load('pl', async () => language('pl'));
    expect(pl.text.popup.settings).toBe('Ustawienia');
    expect(pl.text.common.cancel).toBe('Cancel');
    expect(pl.text.popup.useOn({ host: 'a.test' })).toBe('Use Stubstage on a.test?');
  });
  it('a language file that fails to load shows all English, with one warning and no crash', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const x = createI18n(english());
    await expect(x.load('pl', async () => Promise.reject(new Error('404')))).resolves.toBeUndefined();
    expect(x.language).toBe('en');
    expect(x.text.common.requests({ n: 2 })).toBe('2 requests');
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('a language file that does not parse (a loader that throws, or gives no catalog) shows English, with one warning', async () => {
    for (const bad of [async () => JSON.parse('{ not json') as unknown, async () => 'text' as unknown, async () => ({ 'common.save': 'Zapisz' }) as unknown, async () => null as unknown]) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const x = createI18n(english());
      await x.load('pl', bad);
      expect(x.language).toBe('en');
      expect(x.text.common.save).toBe('Save');
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    }
  });
  it('a message that throws while formatting shows the English message', async () => {
    const broken: Catalog = { 'common.requests': parseMessage('{unknown, plural, one {# x} other {# xs}}') as unknown as Catalog[string], 'common.save': parseMessage('Zapisz') as unknown as Catalog[string] };
    const x = createI18n(english());
    await x.load('pl', async () => broken);
    expect(x.language).toBe('pl');
    expect(x.text.common.requests({ n: 2 })).toBe('2 requests');
    expect(x.text.common.save).toBe('Zapisz');
  });
});

// --- AC-8: loading ---

describe('loading (AC-8)', () => {
  it('loads the active language and English only', async () => {
    const asked: string[] = [];
    const x = createI18n(english());
    const loader = async (tag: string) => {
      asked.push(tag);
      return language(tag === 'pl' ? 'pl' : 'de');
    };
    await x.load('pl', loader);
    expect(asked).toEqual(['pl']);
    await x.load('en', loader);
    expect(asked).toEqual(['pl']);
    expect(x.language).toBe('en');
    expect(x.text.common.requests({ n: 1 })).toBe('1 request');
  });
  it('the runtime holds no ICU parser (the build aliases it away; messages arrive compiled)', () => {
    const config = readFileSync(fileURLToPath(new URL('../wxt.config.ts', import.meta.url)), 'utf8');
    expect(config).toContain('no-parser');
    const runtime = readFileSync(fileURLToPath(new URL('./text/text.ts', import.meta.url)), 'utf8');
    expect(runtime).not.toMatch(/icu-messageformat-parser|parseMessage|\.parse\(/);
  });
});
