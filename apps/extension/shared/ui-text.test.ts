import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { findUiText } from './ui-text';

/** Strings in static HTML that cannot move into shared/text/en.ts. Key: path relative to apps/extension. */
const ALLOWLIST: Record<string, string> = {
  'entrypoints/popup/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
  'entrypoints/options/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
  'entrypoints/sidepanel/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
};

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
  'shared/manifest.ts': {
    'Decide what your API says next.': 'Manifest description: item 4 of issue 58 moves it to _locales',
  },
  'shared/no-eval.ts': {
    'new Function': 'Name of a code pattern the scanner reports: source syntax, not UI text',
  },
};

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
function files(dir: string, ext: RegExp, skip: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'testbed' || name === 'fixtures' || p === join(root, 'shared', 'text') ? [] : files(p, ext, skip);
    return ext.test(p) && !skip.test(p) ? [p] : [];
  });
}
const tsxFiles = (dir: string) => files(dir, /\.tsx$/, /\.test\.tsx$/);
/** Plain `.ts` files that make the UI: no tests, e2e, type files or fixtures. */
const tsFiles = (dir: string) => files(dir, /\.ts$/, /(\.(test|spec)\.ts|\.d\.ts|fixtures?\.ts|-fixtures\.ts)$/);

describe('no inline UI text (AC-5 guard)', () => {
  it('scope files use shared/text/en.ts', () => {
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
  it('static HTML titles are allowlisted', () => {
    const pages = readdirSync(join(root, 'entrypoints'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'testbed').map((d) => `entrypoints/${d.name}/index.html`);
    const found = pages.filter((p) => /<title>[^<]*\p{L}/u.test(readFileSync(join(root, p), 'utf8')) && !(p in ALLOWLIST));
    expect(found).toEqual([]);
    for (const p of Object.keys(ALLOWLIST)) expect(pages, p).toContain(p);
  });
  it('allowlists are small and have reasons', () => {
    expect(Object.keys(ALLOWLIST).length).toBeLessThanOrEqual(5);
    for (const r of Object.values(ALLOWLIST)) expect(r.length).toBeGreaterThan(10);
    const ts_ = Object.values(TS_ALLOWLIST).flatMap((texts) => Object.values(texts));
    expect(ts_.length).toBeLessThanOrEqual(10);
    for (const r of ts_) expect(r.length).toBeGreaterThan(10);
  });
});

describe('en.ts has no duplicate text (AC-4)', () => {
  it('each string literal is written once; others reference it', () => {
    const file = fileURLToPath(new URL('./text/en.ts', import.meta.url));
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const seen = new Map<string, number>();
    const dupes: string[] = [];
    const visit = (n: ts.Node) => {
      // Property names, literal types and comparisons are code, not text.
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !ts.isLiteralTypeNode(n.parent) && !(ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) && /\p{L}/u.test(n.text)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        if (seen.has(n.text)) dupes.push(`${JSON.stringify(n.text)}: lines ${seen.get(n.text)} and ${line}`);
        else seen.set(n.text, line);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(dupes).toEqual([]);
  });
});
