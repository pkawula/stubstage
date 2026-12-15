import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { defineConfig } from 'wxt';
import { manifestFor } from './shared/manifest';
import { compiledDir, languageStatuses, readStatus, shippedTags, writeChromeLocales, localesDir } from './scripts/i18n.mjs';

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
      // The status of each translation (`machine` until a person reviewed it), from `status.json` next to the language files; the picker labels `machine` ones.
      const statusFile = join(wxt.config.wxtDir, 'i18n', wxt.config.mode, 'status.json');
      writeFileSync(statusFile, JSON.stringify(languageStatuses(tags, readStatus(localesDir))));
      files.push({ absoluteSrc: statusFile, relativeDest: 'i18n/status.json' });
      // The manifest texts: `_locales/<folder>/messages.json` per language, made from the language files (never hand-edited, never a pseudo-locale).
      const chrome = join(wxt.config.wxtDir, 'i18n', wxt.config.mode, 'chrome');
      rmSync(chrome, { recursive: true, force: true });
      const { written, skipped } = writeChromeLocales(localesDir, chrome);
      for (const folder of written) files.push({ absoluteSrc: join(chrome, '_locales', folder, 'messages.json'), relativeDest: `_locales/${folder}/messages.json` });
      for (const tag of skipped) console.warn(`i18n: "${tag}" is not a language Chrome supports in _locales: no manifest texts for it (its pages still get the language)`);
      for (const tag of tags) if (tag !== 'en') files.push({ absoluteSrc: join(compiledDir, `${tag}.json`), relativeDest: `i18n/${tag}.json` });
    },
    // WXT copies the popup `<title>` over `action.default_title`; the manifest's own `__MSG_` value (manifestFor) wins.
    'build:manifestGenerated': (wxt, manifest) => {
      const own = manifestFor({ mode: wxt.config.mode, browser: wxt.config.browser }).action.default_title;
      const action = wxt.config.manifestVersion === 2 ? 'browser_action' : 'action';
      manifest[action] = { ...manifest[action], default_title: own };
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
