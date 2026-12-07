import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { ALLOWLIST, findUiText } from './ui-text';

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

const root = fileURLToPath(new URL('..', import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'testbed' ? [] : files(p);
    return /\.tsx$/.test(p) && !/\.test\.tsx$/.test(p) ? [p] : [];
  });
}

describe('no inline UI text (AC-5 guard)', () => {
  it('scope files use shared/text/en.ts', () => {
    const found = ['entrypoints', 'shared'].flatMap((d) => files(join(root, d))).flatMap((f) => {
      const rel = relative(root, f);
      if (rel in ALLOWLIST) return [];
      return findUiText(readFileSync(f, 'utf8'), f).map((x) => `${rel}:${x.line} ${x.kind} ${JSON.stringify(x.text)}`);
    });
    expect(found).toEqual([]);
  });
  it('static HTML titles are allowlisted', () => {
    const pages = readdirSync(join(root, 'entrypoints'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'testbed').map((d) => `entrypoints/${d.name}/index.html`);
    const found = pages.filter((p) => /<title>[^<]*\p{L}/u.test(readFileSync(join(root, p), 'utf8')) && !(p in ALLOWLIST));
    expect(found).toEqual([]);
    for (const p of Object.keys(ALLOWLIST)) expect(pages, p).toContain(p);
  });
  it('allowlist is small and has reasons', () => {
    expect(Object.keys(ALLOWLIST).length).toBeLessThanOrEqual(5);
    for (const r of Object.values(ALLOWLIST)) expect(r.length).toBeGreaterThan(10);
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
