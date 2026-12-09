import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

const BUILDS = ['chrome-mv3', 'chrome-mv3-e2e'];

for (const build of BUILDS) {
  test(`${build}: no eval or new Function`, () => {
    const dir = fileURLToPath(new URL(`../.output/${build}`, import.meta.url));
    expect(existsSync(dir), `${dir} is missing: run pnpm build and pnpm test:e2e`).toBe(true);
    const files = scripts(dir);
    expect(files.some((f) => f.endsWith('page.js'))).toBe(true);
    const found = files.flatMap((f) => findEval(readFileSync(f, 'utf8')).map((x) => `${f}: ${x.kind} ${x.context}`));
    expect(found).toEqual([]);
  });

  // AC-25, AC-26. The page script may be at most 205,000 bytes (the regex library is about 150,000 of it). The bridge runs on every
  // allowed page, so it stays small: no validator, loader or regex engine in it.
  test(`${build}: script sizes stay within the limits`, () => {
    const size = (name: string) => statSync(fileURLToPath(new URL(`../.output/${build}/content-scripts/${name}`, import.meta.url))).size;
    expect(size('page.js')).toBeLessThanOrEqual(205_000); // raised for recording capture, #22
    expect(size('bridge.js')).toBeLessThanOrEqual(15_000);
  });

  // #26 AC-18: the API file validator is in the side panel only; the page script and the bridge never carry it.
  test(`${build}: the validator is in the panel build, not in the page script or the bridge`, () => {
    const dir = fileURLToPath(new URL(`../.output/${build}`, import.meta.url));
    const MARK = 'Instance does not match any subschemas';
    const files = scripts(dir);
    const has = (f: string) => readFileSync(f, 'utf8').includes(MARK);
    // A chunk shared with the test build page (AiPreview) is named after it.
    expect(files.filter((f) => /[/\\]chunks[/\\](?:sidepanel|AiPreview)-/.test(f) || f.includes('sidepanel')).some(has)).toBe(true);
    for (const name of ['page.js', 'bridge.js']) expect(has(join(dir, 'content-scripts', name)), name).toBe(false);
  });

  // #27 AC-10: the sample generator is in the side panel build only.
  test(`${build}: the sample generator is in the panel build, not in the page script or the bridge`, () => {
    const dir = fileURLToPath(new URL(`../.output/${build}`, import.meta.url));
    const MARK = 'sample.stubstage.test';
    const files = scripts(dir);
    const has = (f: string) => readFileSync(f, 'utf8').includes(MARK);
    // A chunk shared with the test build page (AiPreview) is named after it.
    expect(files.filter((f) => /[/\\]chunks[/\\](?:sidepanel|AiPreview)-/.test(f) || f.includes('sidepanel')).some(has)).toBe(true);
    for (const name of ['page.js', 'bridge.js']) expect(has(join(dir, 'content-scripts', name)), name).toBe(false);
  });
  // #33: the AI payload builder and the left-out list are never in the page script or the bridge.
  test(`${build}: the AI payload builder is not in the page script or the bridge`, () => {
    const dir = fileURLToPath(new URL(`../.output/${build}`, import.meta.url));
    for (const name of ['page.js', 'bridge.js']) {
      const code = readFileSync(join(dir, 'content-scripts', name), 'utf8');
      for (const mark of ['{param}', 'stubstage:ai-left-out', 'stubstage:ai-pending']) expect(code.includes(mark), `${name} ${mark}`).toBe(false);
    }
  });
}

// #34 D-12: the scripted fake AI provider is in the test build only. The production build (background.js and every chunk) has none of its markers.
test('chrome-mv3: no fake AI provider in the production build', () => {
  const dir = fileURLToPath(new URL('../.output/chrome-mv3', import.meta.url));
  expect(existsSync(dir), `${dir} is missing: run pnpm build and pnpm test:e2e`).toBe(true);
  const files = scripts(dir);
  expect(files.some((f) => f.endsWith('background.js'))).toBe(true);
  const found = files.flatMap((f) => {
    const code = readFileSync(f, 'utf8');
    return ['testAiScript', 'testAiCalls', 'testAiAborted', 'scripted'].filter((m) => code.includes(m)).map((m) => `${f}: ${m}`);
  });
  expect(found).toEqual([]);
});
