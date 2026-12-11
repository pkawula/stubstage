// @ts-check
// Runs after `astro build` (gh-39a AC-7): indexes dist/client with Pagefind and writes the search files to dist/client/pagefind.
// Only pages with a `data-pagefind-body` element are indexed (the docs `main`). Pagefind's own UI files are not kept: the docs have their own field.
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as pagefind from 'pagefind';

const site = fileURLToPath(new URL('../dist/client', import.meta.url));
const out = `${site}/pagefind`;

const { index, errors: createErrors } = await pagefind.createIndex({ forceLanguage: 'en' });
if (!index) throw new Error(`pagefind: ${createErrors.join('; ')}`);
const added = await index.addDirectory({ path: site });
if (added.errors.length) throw new Error(`pagefind: ${added.errors.join('; ')}`);
const written = await index.writeFiles({ outputPath: out });
if (written.errors.length) throw new Error(`pagefind: ${written.errors.join('; ')}`);
await pagefind.close();
for (const ui of ['pagefind-ui.js', 'pagefind-ui.css', 'pagefind-modular-ui.js', 'pagefind-modular-ui.css', 'pagefind-highlight.js', 'pagefind-component-ui.js', 'pagefind-component-ui.css']) rmSync(`${out}/${ui}`, { force: true });
console.log(`search index: ${added.page_count} pages in ${out}`);
