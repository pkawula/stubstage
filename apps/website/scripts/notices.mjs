// @ts-check
// Third-party licence notices of the site (gh-45b): dist/client/THIRD_PARTY_NOTICES.txt, made from what Astro's builds put there.
// The helpers are the extension's; the names that may appear are committed in notices-data/expected-packages.json.
// Known gap: pagefind's wasm is compiled from Rust crates whose licence texts its package does not include; only pagefind's own files are shipped.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNotices, createCollector, installed, NOTICES_FILE, readExpected } from '../../extension/scripts/notices.mjs';

/**
 * Packages our stylesheets pull in with `@import`: Vite inlines them, so they are not modules of their own.
 * Adds their `package.json` as an id, or the import itself when it cannot be found (the build then fails, naming it).
 */
function addImports(/** @type {string} */ file, /** @type {Set<string>} */ ids, seen = new Set()) {
  if (seen.has(file) || !existsSync(file)) return;
  seen.add(file);
  for (const [, spec = ''] of readFileSync(file, 'utf8').matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) {
    if (spec.startsWith('.')) addImports(resolve(dirname(file), spec), ids, seen);
    else if (!spec.startsWith('/') && !spec.includes('://')) {
      const dir = installed(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'), dirname(file));
      ids.add(dir ? join(dir, 'package.json') : spec);
    }
  }
}

/** @returns {import('astro').AstroIntegration} */
export function notices({ expected = readExpected(fileURLToPath(new URL('./notices-data', import.meta.url))) } = {}) {
  const collector = createCollector();
  let root = '';
  // Only the client's JS is served; prerender and ssr builds leave stylesheets and assets in dist/client.
  const stylesOnly = (/** @type {{ environment?: { name: string } }} */ context) => !!context.environment && context.environment.name !== 'client';
  const plugin = {
    name: 'stubstage:site-notices',
    // Modules are read here: later steps remove chunks (Astro inlines small scripts, Vite drops CSS-only chunks).
    /** @this {any} */
    renderChunk(/** @type {string} */ _code, /** @type {{ modules: Record<string, { renderedLength: number }> }} */ chunk) {
      collector.add({ chunk: { type: 'chunk', modules: chunk.modules } }, { stylesOnly: stylesOnly(this) });
      return null;
    },
    /** @this {any} */
    generateBundle(/** @type {unknown} */ _options, /** @type {import('../../extension/scripts/notices.mjs').Bundle} */ bundle) {
      collector.add(bundle, { stylesOnly: stylesOnly(this) });
    },
  };
  return {
    name: 'stubstage:notices',
    hooks: {
      'astro:config:setup': ({ command, config, updateConfig }) => {
        if (command !== 'build') return;
        root = fileURLToPath(config.root);
        updateConfig({ vite: { plugins: [plugin], worker: { plugins: () => [plugin] } } });
      },
      'astro:build:done': ({ dir }) => {
        const ids = new Set(collector.ids);
        for (const id of collector.ids) if (/\.(css|astro)(\?|$)/.test(id)) addImports(resolve(root, id.split('?')[0] ?? id), ids);
        // scripts/search-index.mjs writes pagefind's engine into dist/client after this build, so no bundle has it.
        ids.add(join(root, 'node_modules', 'pagefind', 'package.json'));
        writeFileSync(new URL(NOTICES_FILE, dir), buildNotices(ids, { root, repo: join(root, '..', '..'), expected, fallbacks: [] }));
      },
    },
  };
}
