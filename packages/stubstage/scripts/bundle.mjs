// Bundles the page engine as one script, then the Node entries that carry it (the library as ESM and as CommonJS, and the command line), the Cypress entry, and lists the bundled packages.
// Everything is bundled, so the package needs nothing but the user's own Playwright or Cypress.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildNotices, installed, readExpected } from '../../../apps/extension/scripts/notices.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const common = { absWorkingDir: root, bundle: true, metafile: true, tsconfig: join(root, 'tsconfig.json'), legalComments: 'inline' };

/** Fails a build for the browser that asks for anything of Node or of Playwright. */
const browserOnly = {
  name: 'browser-only',
  setup: ({ onResolve }) =>
    onResolve({ filter: /^(node:|@playwright\/|playwright(-core)?(\/|$))/ }, ({ path, importer }) => ({ errors: [{ text: `${path} must not be in the Cypress entry (imported by ${importer})` }] })),
};

/** The options of the `stubstage/cypress` build. */
export const cypressBuild = (pageScript, version) => ({
  ...common,
  entryPoints: ['src/cypress.ts'],
  platform: 'browser',
  target: 'es2022',
  plugins: [browserOnly],
  define: { __PAGE_SCRIPT__: JSON.stringify(pageScript), __VERSION__: JSON.stringify(version) },
});

/** Writes the entries to `outdir`. Returns the files whose code is in them. */
export async function bundle(outdir) {
  const page = await build({ ...common, entryPoints: ['src/page.ts'], write: false, format: 'iife', platform: 'browser', target: 'es2022', minify: true });
  const results = [page];
  for (const [format, ext] of [['esm', 'mjs'], ['cjs', 'cjs']]) {
    results.push(
      await build({
        ...common,
        entryPoints: ['src/playwright.ts'],
        outfile: join(outdir, `playwright.${ext}`),
        format,
        platform: 'node',
        target: 'node22',
        define: { __PAGE_SCRIPT__: JSON.stringify(page.outputFiles[0].text), __VERSION__: JSON.stringify(version) },
      }),
    );
  }
  // Runs in the browser of Cypress, which brings its own `Cypress` and `cy`.
  for (const [format, ext] of [['esm', 'mjs'], ['cjs', 'cjs']]) {
    results.push(await build({ ...cypressBuild(page.outputFiles[0].text, version), outfile: join(outdir, `cypress.${ext}`), format }));
  }
  // esbuild adds its own helpers (`__export` and others) and does not list them.
  // The command line. It loads the user's Playwright itself, and only for `open`.
  results.push(
    await build({
      ...common,
      entryPoints: ['src/cli.ts'],
      outfile: join(outdir, 'cli.mjs'),
      format: 'esm',
      platform: 'node',
      target: 'node22',
      external: ['@playwright/test'],
      // Parts of the MCP SDK are CommonJS and load Node's own modules.
      banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
      define: { __PAGE_SCRIPT__: JSON.stringify(page.outputFiles[0].text), __VERSION__: JSON.stringify(version) },
    }),
  );
  const ids = new Set([join(installed('esbuild', root), 'package.json')]);
  for (const { metafile } of results)
    for (const { inputs } of Object.values(metafile.outputs)) for (const [file, { bytesInOutput }] of Object.entries(inputs)) if (bytesInOutput > 0) ids.add(resolve(root, file));
  return ids;
}

/** The text of THIRD_PARTY_NOTICES.txt. Throws when the packages differ from notices-data/expected-packages.json or a licence text is missing. */
export const packageNotices = (ids, expected = readExpected(join(root, 'scripts/notices-data'))) =>
  buildNotices(ids, { root, repo: join(root, '../..'), expected, fallbacks: [] });
