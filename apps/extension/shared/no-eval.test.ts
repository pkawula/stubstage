import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findEval } from './no-eval';

describe('findEval (AC-24 scanner)', () => {
  it('ignores methods named eval', () => {
    const ok = [
      'class A{eval(t,n){return 1}}',
      'class A{ static eval ( t ) { } }',
      'x.eval(t,n)',
      'this.subs[e].eval(t,n)',
      'var o={eval:function(){}}',
      'function f(){return a.prefilter.eval(e,n)}',
      'obj?.eval(1)',
      'myeval(1); evaluate(2); x_eval(3)',
    ];
    for (const code of ok) expect(findEval(code), code).toEqual([]);
  });
  it('catches global eval and the Function constructor', () => {
    for (const code of ['eval("1")', 'a=1;eval(x)', '(0,eval)("1")', 'var e=eval;e("1")', 'return eval(t)', 'if(x)eval (y)', 'foo(eval(x))', 'x=eval(a)+b']) {
      expect(findEval(code).map((f) => f.kind), code).toContain('eval');
    }
    expect(findEval('new Function("return 1")').map((f) => f.kind)).toEqual(['new Function']);
    expect(findEval('new  Function(a,b)')).toHaveLength(1);
    expect(findEval('Function("return this")()').map((f) => f.kind)).toEqual(['Function(']);
    expect(findEval('a=Function("x")').map((f) => f.kind)).toEqual(['Function(']);
  });
  it('does not mix up a call inside a method body with a definition', () => {
    expect(findEval('class A{eval(t){return eval(t)}}').map((f) => f.kind)).toEqual(['eval']);
  });
});

/** Built output (run `pnpm build` first). Skipped when there is none; the browser test run always scans it. */
function scripts(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? scripts(p) : name.endsWith('.js') ? [p] : [];
  });
}
describe('built extension has no eval or new Function', () => {
  for (const out of ['chrome-mv3', 'chrome-mv3-e2e']) {
    const dir = fileURLToPath(new URL(`../.output/${out}`, import.meta.url));
    it.skipIf(!existsSync(dir))(out, () => {
      const files = scripts(dir);
      expect(files.length).toBeGreaterThan(0);
      const found = files.flatMap((f) => findEval(readFileSync(f, 'utf8')).map((x) => `${f}: ${x.kind} ${x.context}`));
      expect(found).toEqual([]);
    });
  }
});

describe('built extension holds only English and no ICU parser (AC-8)', () => {
  for (const out of ['chrome-mv3', 'chrome-mv3-e2e']) {
    const dir = fileURLToPath(new URL(`../.output/${out}`, import.meta.url));
    it.skipIf(!existsSync(dir))(out, () => {
      const code = scripts(dir).map((f) => readFileSync(f, 'utf8'));
      // The parser names its errors (EXPECT_ARGUMENT_CLOSING_BRACE ...); messages arrive compiled, so none ships.
      expect(code.filter((c) => c.includes('EXPECT_ARGUMENT_CLOSING_BRACE'))).toHaveLength(0);
      // Only English is in the build: test-only fixtures (Polish, German, broken files) are not.
      for (const fixtureWord of ['Zapisz', 'Anfragen', 'Ustawienia']) expect(code.filter((c) => c.includes(fixtureWord)), fixtureWord).toHaveLength(0);
      expect(code.some((c) => c.includes('No mocks on'))).toBe(true);
    });
  }
});
