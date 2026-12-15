// The language service bound to the browser: storage, the packed language files, `navigator.languages`, `<html lang>` (gh-58c2).
import { LANG_KEY } from './keys';
import { pageTitle } from './page-title';
import { directionOf, languageService, readStatuses, type LanguageService, type LanguageStatus } from './text/language';
import { i18n, type Catalog } from './text/text';

/** A language asset of this extension (`i18n/<tag>.json`, packed by `wxt.config.ts`). Works in pages and in the worker (no dynamic `import()` there). */
const asset = async (name: string): Promise<unknown> => {
  const response = await fetch(browser.runtime.getURL(`/i18n/${name}.json` as never));
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.json();
};

/** The status of each shipped translation (`i18n/status.json`). A missing or broken file means no labels. */
export const getStatuses = (): Promise<Record<string, LanguageStatus>> => asset('status').then(readStatuses, () => ({}));

let one: LanguageService | undefined;

/** The one language service of this page or worker. `start()` loads the language; call it before the first render. */
export function getLanguage(): LanguageService {
  return (one ??= languageService({
    i18n,
    read: async () => (await browser.storage.local.get(LANG_KEY))[LANG_KEY],
    languages: () => asset('languages') as Promise<string[]>,
    load: (tag) => asset(tag) as Promise<Catalog>,
    preferred: () => (navigator.languages?.length ? navigator.languages : [navigator.language]),
    watch: (changed) => {
      const on = (changes: Record<string, unknown>, area: string) => area === 'local' && LANG_KEY in changes && changed();
      browser.storage.onChanged.addListener(on);
      return () => browser.storage.onChanged.removeListener(on);
    },
    applied: (tag) => {
      if (typeof document === 'undefined') return;
      document.documentElement.lang = tag;
      document.documentElement.dir = directionOf(tag);
      document.title = pageTitle(location.pathname) ?? document.title;
    },
  }));
}

/** Test and dev builds offer the pseudo-locales; the production build has no file for them. */
export const isDevBuild = import.meta.env.MODE !== 'production';
