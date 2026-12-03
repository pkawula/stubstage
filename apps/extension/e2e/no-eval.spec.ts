import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { findEval } from '../shared/no-eval';

// AC-24: the built output (core, validator, regex library) never uses global eval or new Function.
const scripts = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? scripts(p) : name.endsWith('.js') ? [p] : [];
  });

test('built extension has no eval or new Function', () => {
  const dir = fileURLToPath(new URL('../.output/chrome-mv3-e2e', import.meta.url));
  const files = scripts(dir);
  expect(files.some((f) => f.endsWith('page.js'))).toBe(true);
  const found = files.flatMap((f) => findEval(readFileSync(f, 'utf8')).map((x) => `${f}: ${x.kind} ${x.context}`));
  expect(found).toEqual([]);
});
