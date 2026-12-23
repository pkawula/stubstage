// Builds `dist/`: the page engine as one script, then the Node entry that carries it, as ESM and as CommonJS.
// Everything is bundled, so the package needs nothing but the user's own Playwright.
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { version } = JSON.parse(readFileSync(here('../package.json'), 'utf8'));
rmSync(here('../dist'), { recursive: true, force: true });

const page = await build({
  entryPoints: [here('../src/page.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  tsconfig: here('../tsconfig.json'),
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
});

for (const [format, ext] of [['esm', 'mjs'], ['cjs', 'cjs']]) {
  await build({
    entryPoints: [here('../src/playwright.ts')],
    outfile: here(`../dist/playwright.${ext}`),
    bundle: true,
    format,
    platform: 'node',
    tsconfig: here('../tsconfig.json'),
    target: 'node22',
    legalComments: 'inline',
    define: { __PAGE_SCRIPT__: JSON.stringify(page.outputFiles[0].text), __VERSION__: JSON.stringify(version) },
  });
}
