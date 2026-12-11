import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

describe('shared demo (gh-38 AC-13)', () => {
  const hero = read('./components/home/Hero.astro');
  const page = read('./pages/playground.astro');
  const demo = read('./components/OrderDemo.astro');
  it('uses one demo component, and the hero passes no edit props', () => {
    expect(hero).toMatch(/<OrderDemo \/>/);
    expect(hero).not.toMatch(/editable/);
    expect(page).toMatch(/<OrderDemo editable \/>/);
  });
  it('keeps cue data and pick logic out of the components and scripts', () => {
    for (const src of [hero, page, demo, read('./scripts/home.ts'), read('./scripts/playground.ts')]) {
      expect(src).not.toMatch(/Order is being prepared'|preparing|pickCue/);
    }
    expect(read('./lib/playground.ts')).not.toMatch(/Order is being prepared|preparing/);
  });
  it('never imports the validator or the file writer in the browser', () => {
    for (const src of [read('./lib/playground.ts'), read('./lib/demo.ts'), read('./scripts/playground.ts'), read('./scripts/home.ts')]) {
      // Type-only imports are erased; any other import of core must be `@stubstage/core/mock` (pickCue, no valibot).
      const values = [...src.matchAll(/^import (?!type\b)[^\n]*from '(@stubstage\/core[^']*)'/gm)].map((m) => m[1]);
      expect(values.filter((v) => v !== '@stubstage/core/mock')).toEqual([]);
    }
  });
});

describe('playground markup (gh-38 AC-4, AC-9, AC-10)', () => {
  const demo = read('./components/OrderDemo.astro');
  const page = read('./pages/playground.astro');
  it('gives each cue an Edit button labelled "Edit cue n" and a labelled form', () => {
    expect(demo).toContain('aria-label={`Edit cue ${c.n}`}');
    for (const label of ['Status', 'Body', 'Delay in ms']) expect(demo).toContain(`>${label}</label>`);
    expect(demo.match(/inputmode="numeric"/g)).toHaveLength(2);
  });
  it('hides every script-only control until the script runs', () => {
    expect(demo).toMatch(/class="edit" hidden data-js/);
    expect(page).toMatch(/class="then" hidden data-js/);
    expect(page).toMatch(/class="copy" hidden data-js/);
    expect(read('./scripts/playground.ts')).toContain("querySelectorAll<HTMLElement>('[data-js]')");
  });
  it('has a focusable labelled file box, a status region and the import note', () => {
    expect(page).toContain('tabindex="0"');
    expect(page).toContain('aria-label="Mock file"');
    expect(page).toContain('role="status"');
    expect(page).toContain("Import it in Stubstage's side panel, Import tab.");
    expect(demo).toContain('aria-live="polite"');
  });
  it('says Copied, or how to copy by hand', () => {
    const script = read('./scripts/playground.ts');
    expect(script).toContain("'Copied'");
    expect(script).toContain("'Copy failed. Select the text and copy it.'");
  });
  it('keeps nothing across reloads and makes no network call', () => {
    for (const src of [read('./scripts/playground.ts'), read('./lib/playground.ts')]) {
      expect(src).not.toMatch(/localStorage|sessionStorage|document\.cookie|fetch\(|XMLHttpRequest/);
    }
  });
});
