import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTopLevelTextReads, findUiText } from './ui-text';
import { flatten } from '../scripts/i18n.mjs';

/** Strings in static HTML that cannot move into shared/text/locales/en.json. Key: path relative to apps/extension. The `<title>` of a page is `Stubstage` and is set from the language file at start (shared/page-title.ts), so none is needed. */
const ALLOWLIST: Record<string, string> = {};

/** Prose in plain `.ts` files that is not UI text. Key: path relative to apps/extension, then the exact text. At most 10 entries. */
const TS_ALLOWLIST: Record<string, Record<string, string>> = {
  'entrypoints/background.ts': {
    'Run the browser built-in language model, which only windows can use.': 'Chrome offscreen.createDocument justification: read by the browser, not shown in the UI',
  },
  'shared/ai/anthropic.ts': {
    'Return the answer. Call this exactly once.': 'Tool description sent to the model: prompt text, stays English',
  },
  'shared/ai/chat.ts': {
    'Bearer ${}': 'HTTP Authorization header value: protocol syntax, not UI text',
  },
  'shared/no-eval.ts': {
    'new Function': 'Name of a code pattern the scanner reports: source syntax, not UI text',
  },
};

/** The letter-bearing `<title>` literals of static pages other than `Stubstage`. */
const findHtmlTitles = (pages: readonly (readonly [string, string])[]) =>
  pages.flatMap(([p, html]) => [...html.matchAll(/<title>([^<]*)<\/title>/g)].filter((m) => /\p{L}/u.test(m[1] ?? '') && m[1]?.trim() !== 'Stubstage').map((m) => `${p}: ${JSON.stringify(m[1])}`));

describe('findUiText (AC-5 self-test)', () => {
  it('catches JSX text nodes', () => {
    expect(findUiText('const a = <b>Hello world</b>;')).toMatchObject([{ kind: 'jsx-text', text: 'Hello world', line: 1 }]);
    expect(findUiText('const a = (\n<div>\n  <p>\n    Save\n  </p>\n</div>);')).toHaveLength(1);
  });
  it('catches string attributes', () => {
    for (const a of ['aria-label', 'title', 'placeholder', 'alt']) {
      expect(findUiText(`const a = <i ${a}="Close it" />;`), a).toMatchObject([{ kind: 'attribute', text: 'Close it' }]);
      expect(findUiText(`const a = <i ${a}={'Close it'} />;`), a).toHaveLength(1);
      expect(findUiText('const a = <i ' + a + '={`Close it`} />;'), a).toHaveLength(1);
    }
  });
  it('catches string literals as JSX children', () => {
    expect(findUiText(`const a = <b>{'Hello'}</b>;`)).toMatchObject([{ kind: 'jsx-string' }]);
  });
  it('catches string literals in ternary and logical JSX children', () => {
    expect(findUiText(`const a = <b>{x ? 'Yes' : 'No'}</b>;`)).toHaveLength(2);
    expect(findUiText(`const a = <b>{x && 'Yes'}</b>;`)).toHaveLength(1);
    expect(findUiText('const a = <b>{x ?? (y || `Maybe`)}</b>;')).toHaveLength(1);
    expect(findUiText(`const a = <b>{x ? t.yes : t.no}</b>;`)).toEqual([]);
  });
  it('ignores non-text', () => {
    const ok = [
      'const a = <b className="row big" id="x" data-testid="save" key="k">{t.save}</b>;',
      'const a = <b>:</b>;',
      'const a = <b>{" "}·{" "}</b>;',
      'const a = <b>  \n  </b>;',
      'const a = <b aria-label={t.close} title={t.x(1)} alt="" />;',
      'const a = <b type="button" href="https://x.y">{n}</b>;',
      'const a = <b>{count}</b>;',
      'const a = <b>{"—"}</b>;',
    ];
    for (const code of ok) expect(findUiText(code), code).toEqual([]);
  });
});

describe('findUiText in plain .ts (AC-7 self-test)', () => {
  const ts_ = (code: string) => findUiText(code, 'x.ts');
  it('catches prose in strings and templates, with the line', () => {
    expect(ts_('const a = "Could not save";')).toEqual([{ line: 1, kind: 'text', text: 'Could not save' }]);
    expect(ts_("\n\nthrow new Error('Something went wrong');")).toMatchObject([{ line: 3, kind: 'text' }]);
    expect(ts_('const a = `Saved the file`;')).toHaveLength(1);
    expect(ts_('const a = `Saved ${n} files`;')).toEqual([{ line: 1, kind: 'text', text: 'Saved ${} files' }]);
    expect(ts_('const a = `${n} items`;')).toHaveLength(1);
    expect(ts_('const a = { label: "Try again" };')).toHaveLength(1);
    expect(ts_('const a = x ? "Yes please" : "No thanks";')).toHaveLength(2);
    expect(ts_('f(`ollama pull ${m}`);')).toHaveLength(1);
    expect(ts_('const a = `${x} and ${y.map((z) => "Nested words")}`;')).toHaveLength(2);
  });
  it('ignores comments, specifiers, property names, literal types and comparisons', () => {
    const ok = [
      '// Could not save the file\nconst a = 1;',
      '/** Could not save the file */\nconst a = 1;',
      "import x from 'some package/with space';",
      "import 'a b';",
      "export { y } from 'a b';",
      "export * from 'a b';",
      "const a = { 'two words': 1 };",
      'const a = { "two words"() {} };',
      "type T = 'two words' | 'more words';",
      "interface I { 'two words': string }",
      "if (kind === 'two words') {}",
      "if (kind !== 'two words') {}",
      "if ('two words' === kind) {}",
      "const a = 'Save';",
      'const a = `${a}${b}`;',
      'const a = `${a} ${b}`;',
      "const a = 'a-b/c_d';",
      "const a = '';",
      "const a = '12 34';",
    ];
    for (const code of ok) expect(ts_(code), code).toEqual([]);
  });
  it('tsx keeps the JSX rules', () => {
    expect(findUiText('const a = "Could not save";', 'x.tsx')).toEqual([]);
  });
});

const root = fileURLToPath(new URL('..', import.meta.url));
/** The only code the guard does not read: the language files (they are the text) and the wrapper made from them. The runtime, the Intl helpers and the composing code are read. */
const localesDir = join(root, 'shared', 'text', 'locales');
const wrapperFile = join(root, 'shared', 'text', 'messages.generated.ts');
function files(dir: string, ext: RegExp, skip: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'testbed' || name === 'fixtures' || p === localesDir ? [] : files(p, ext, skip);
    return ext.test(p) && !skip.test(p) && p !== wrapperFile ? [p] : [];
  });
}
const tsxFiles = (dir: string) => files(dir, /\.tsx$/, /\.test\.tsx$/);
/** Plain `.ts` files that make the UI: no tests, e2e, type files or fixtures. */
const tsFiles = (dir: string) => files(dir, /\.ts$/, /(\.(test|spec)\.ts|\.d\.ts|fixtures?\.ts|-fixtures\.ts)$/);

describe('no inline UI text (AC-5 guard)', () => {
  it('scope files use shared/text', () => {
    const found = ['entrypoints', 'shared'].flatMap((d) => tsxFiles(join(root, d))).flatMap((f) => {
      const rel = relative(root, f);
      if (rel in ALLOWLIST) return [];
      return findUiText(readFileSync(f, 'utf8'), f).map((x) => `${rel}:${x.line} ${x.kind} ${JSON.stringify(x.text)}`);
    });
    expect(found).toEqual([]);
  });
  it('plain .ts files hold no prose that reads as UI text (AC-7, AC-8)', () => {
    const found = ['entrypoints', 'shared'].flatMap((d) => tsFiles(join(root, d))).flatMap((f) => {
      const rel = relative(root, f);
      return findUiText(readFileSync(f, 'utf8'), f)
        .filter((x) => !Object.hasOwn(TS_ALLOWLIST[rel] ?? {}, x.text))
        .map((x) => `${rel}:${x.line} ${x.kind} ${JSON.stringify(x.text)}`);
    });
    expect(found).toEqual([]);
  });
  it('every .ts allowlist entry still matches text in its file', () => {
    for (const [rel, texts] of Object.entries(TS_ALLOWLIST)) {
      const found = findUiText(readFileSync(join(root, rel), 'utf8'), join(root, rel)).map((x) => x.text);
      for (const t of Object.keys(texts)) expect(found, `${rel}: ${t}`).toContain(t);
    }
  });
  it('static HTML titles are only "Stubstage" (58d AC-8)', () => {
    const pages = readdirSync(join(root, 'entrypoints'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'testbed').map((d) => `entrypoints/${d.name}/index.html`);
    expect(pages.length).toBeGreaterThan(2);
    expect(findHtmlTitles(pages.map((p) => [p, readFileSync(join(root, p), 'utf8')] as const))).toEqual([]);
    expect(Object.keys(ALLOWLIST)).toEqual([]);
  });
  it('the title guard fails on a letter-bearing literal other than Stubstage (58d AC-8 self-test)', () => {
    expect(findHtmlTitles([['a.html', '<title>Stubstage settings</title>']])).toEqual(['a.html: "Stubstage settings"']);
    expect(findHtmlTitles([['a.html', '<title>Settings</title>']])).toHaveLength(1);
    expect(findHtmlTitles([['a.html', '<title>Stubstage</title>'], ['b.html', '<title>12</title>'], ['c.html', '<title></title>']])).toEqual([]);
  });
  it('allowlists are small and have reasons', () => {
    expect(Object.keys(ALLOWLIST).length).toBeLessThanOrEqual(5);
    for (const r of Object.values(ALLOWLIST)) expect(r.length).toBeGreaterThan(10);
    const ts_ = Object.values(TS_ALLOWLIST).flatMap((texts) => Object.values(texts));
    expect(ts_.length).toBeLessThanOrEqual(10);
    for (const r of ts_) expect(r.length).toBeGreaterThan(10);
  });
});

describe('en.json has no duplicate text (AC-4, AC-9)', () => {
  it('no two messages have the same value: shared words are one key used by several call sites', () => {
    const flat = flatten(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')));
    const byValue = new Map<string, string[]>();
    // The manifest group is Chrome's own namespace (`_locales`): its texts may repeat a word used in the UI.
    // check.typeWordsAs.* repeats check.typeWords.* on purpose: languages with cases (Polish) put the words in another case there.
    for (const [key, value] of Object.entries(flat).filter(([k]) => !k.startsWith('manifest.') && !k.startsWith('check.typeWordsAs.'))) byValue.set(value, [...(byValue.get(value) ?? []), key]);
    const dupes = [...byValue].filter(([, keys]) => keys.length > 1).map(([value, keys]) => `${JSON.stringify(value)}: ${keys.join(', ')}`);
    expect(dupes).toEqual([]);
  });
  it('the guard reads the runtime and the Intl helpers, and the allowlist has no entry for them', () => {
    const scanned = tsFiles(join(root, 'shared')).map((f) => relative(root, f));
    for (const f of ['shared/text/text.ts', 'shared/text/intl.ts', 'shared/text/compose.ts', 'shared/text/commands.ts']) expect(scanned, f).toContain(f);
    expect(scanned).not.toContain('shared/text/messages.generated.ts');
    expect(Object.keys(TS_ALLOWLIST).filter((k) => k.startsWith('shared/text/'))).toEqual([]);
  });
});

describe('no message read while a module loads (AC-6 guard)', () => {
  const leaves = new Set(Object.keys(flatten(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')))));
  const reads = (code: string) => findTopLevelTextReads(code, leaves, 'x.ts').map((r) => r.path);
  const head = "import { text } from './text/text';\n";

  it('fails on a leaf stored at the top level (string, call result, object, array, eager callback)', () => {
    expect(reads(head + 'const a = text.common.save;')).toEqual(['common.save']);
    expect(reads(head + 'export const a = text.common.requests({ n: 2 });')).toEqual(['common.requests']);
    expect(reads(head + 'const a = { label: text.common.save };')).toEqual(['common.save']);
    expect(reads(head + 'const a = [text.common.save, text.common.cancel];')).toEqual(['common.save', 'common.cancel']);
    expect(reads(head + "const a = ['x'].map((k) => text.editor.starts[k]);")).toEqual(['editor.starts[...]']);
    expect(reads(head + "const a = ['answer'].map((k) => text.common.save);")).toEqual(['common.save']);
    expect(reads(head + "import { text as ui } from './text/text';\nconst a = ui.common.save;".replace(head, ''))).toEqual(['common.save']);
  });
  it('sees a leaf read through a held group', () => {
    expect(reads(head + 'const t = text.ai;\nconst a = t.providers.openai;')).toEqual(['ai.providers.openai']);
    // alias of a held group is not tracked (documented limit): no false positive
    expect(reads(head + 'const t = text.ai.gen;\nconst u = t;\nconst a = u.label;')).toEqual([]);
  });
  it('allows a group reference and reads inside functions, classes and getters', () => {
    const ok = [
      'const t = text.ai;',
      'const t = text.ai.gen;',
      'const t: Group = text.problem;',
      'export const f = () => text.common.save;',
      'export function g() { return text.common.save; }',
      'const o = { get label() { return text.common.save; }, run() { return text.common.save; } };',
      'class A { label() { return text.common.save; } }',
      'const f = useMemo(() => text.common.save, []);',
      'type T = typeof text.common.save;',
      "const a = ['x'].map((k) => k);",
    ];
    for (const code of ok) expect(reads(head + code), code).toEqual([]);
  });
  it('ignores files that do not import the text', () => {
    expect(findTopLevelTextReads('const text = { common: { save: "x" } };\nconst a = text.common.save;', leaves)).toEqual([]);
  });
  it('the extension reads no message at the top level of a module', () => {
    const found = ['entrypoints', 'shared'].flatMap((d) => [...tsxFiles(join(root, d)), ...tsFiles(join(root, d))]).flatMap((f) =>
      findTopLevelTextReads(readFileSync(f, 'utf8'), leaves, f).map((r) => `${relative(root, f)}:${r.line} ${r.path}`),
    );
    expect(found).toEqual([]);
  });
});
