import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { bundle, cypressBuild } from '../scripts/bundle.mjs';

// Issue 233: the `stubstage/cypress` entry as it is built and published.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const pkg = JSON.parse(read('package.json'));
const out = mkdtempSync(join(tmpdir(), 'stubstage-build-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('build', () => {
  it('#233 AC-11: writes ESM and CommonJS for the browser', async () => {
    await bundle(out);
    for (const file of ['cypress.mjs', 'cypress.cjs']) {
      const code = readFileSync(join(out, file), 'utf8');
      expect(code, file).toContain('Cypress.Commands.add("stubstage"');
      expect(code, file).not.toMatch(/(from\s*|require\(\s*|import\(\s*)["'](node:|@playwright|playwright)/);
    }
  }, 60_000);
  it('#233 AC-11: fails when something of Node or Playwright gets in', async () => {
    for (const name of ['node:fs', 'fs', '@playwright/test']) {
      const stdin = { contents: `import * as it from '${name}'; console.log(it);`, resolveDir: root };
      const options = { ...cypressBuild('', '0'), entryPoints: [], stdin, write: false, logLevel: 'silent' } as BuildOptions;
      await expect(build(options), name).rejects.toThrow(name);
    }
  });
});

describe('package', () => {
  it('#233 AC-12: the entry has types that need no Playwright, and those of Playwright need no Cypress', () => {
    expect(pkg.exports['./cypress']).toEqual({
      import: { types: './types/cypress.d.mts', default: './dist/cypress.mjs' },
      require: { types: './types/cypress.d.cts', default: './dist/cypress.cjs' },
    });
    expect(pkg.typesVersions['*'].cypress).toEqual(['./types/cypress.d.cts']);
    for (const file of ['types/cypress.d.cts', 'types/cypress.d.mts', 'types/log.d.cts']) expect(read(file), file).not.toContain('playwright');
    for (const file of ['types/playwright.d.cts', 'types/playwright.d.mts', 'types/log.d.cts']) expect(read(file), file).not.toContain('cypress');
  });
  it('#233 AC-13: Playwright and Cypress are optional peer dependencies', () => {
    expect(pkg.peerDependencies).toEqual({ '@playwright/test': '^1.66.0', cypress: '*' });
    expect(pkg.peerDependenciesMeta).toEqual({ '@playwright/test': { optional: true }, cypress: { optional: true } });
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg.devDependencies.cypress).toBe('16.7.0');
  });
  it('#233 AC-14: the install does not run the build script of Cypress', () => {
    expect(read('../../pnpm-workspace.yaml')).toMatch(/^ {2}cypress: false$/m);
  });
  it('#233 AC-17: the READMEs, the architecture notes and the description cover Cypress', () => {
    expect(pkg.description).toContain('Cypress');
    for (const part of ['cy.stubstage(', 'https://stubstage.com/docs/cypress']) expect(read('README.md'), part).toContain(part);
    expect(/^\| `packages\/stubstage` \|.*$/m.exec(read('../../README.md'))?.[0]).toContain('https://stubstage.com/docs/cypress');
    expect(read('../../docs/ARCHITECTURE.md')).toContain('stubstage/cypress');
  });
  it('#233 AC-15: CONTRIBUTING.md lists the Cypress tests as a manual check', () => {
    expect(read('../../CONTRIBUTING.md')).toContain('pnpm test:cypress');
  });
});
