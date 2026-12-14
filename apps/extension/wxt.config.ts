import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { defineConfig } from 'wxt';
import { manifestFor } from './shared/manifest';
import { compiledDir, shippedTags } from './scripts/i18n.mjs';

// Messages reach the runtime already compiled (scripts/i18n.mjs), so no ICU parser is bundled: `intl-messageformat` gets the parser without its parser.
const noParser = createRequire(createRequire(import.meta.url).resolve('intl-messageformat')).resolve('@formatjs/icu-messageformat-parser/no-parser.js');

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode, browser }) => manifestFor({ mode, browser }),
  hooks: {
    // The language files ship as `i18n/<tag>.json` (pages and the worker fetch them) with the list of languages. English is already in the code.
    // The pseudo-locale (en-XA) ships in dev and test builds only: a production build (and `wxt zip`) has neither its file nor its name.
    'build:publicAssets': (wxt, files) => {
      const tags = shippedTags(JSON.parse(readFileSync(join(compiledDir, 'languages.json'), 'utf8')) as string[], wxt.config.mode);
      const list = join(wxt.config.wxtDir, 'i18n', wxt.config.mode, 'languages.json');
      mkdirSync(join(list, '..'), { recursive: true });
      writeFileSync(list, JSON.stringify(tags));
      files.push({ absoluteSrc: list, relativeDest: 'i18n/languages.json' });
      for (const tag of tags) if (tag !== 'en') files.push({ absoluteSrc: join(compiledDir, `${tag}.json`), relativeDest: `i18n/${tag}.json` });
    },
    // The test bed page exists only in the test build.
    'entrypoints:resolved': (wxt, entrypoints) => {
      if (wxt.config.mode === 'e2e') return;
      const at = entrypoints.findIndex((e) => e.name === 'testbed');
      if (at !== -1) entrypoints.splice(at, 1);
    },
  },
  vite: () => ({ resolve: { alias: [{ find: /^@formatjs\/icu-messageformat-parser$/, replacement: noParser }] } }),
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
});
