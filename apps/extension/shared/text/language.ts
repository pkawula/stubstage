// Which language the extension speaks, and how it gets there (gh-58c2). The files come from `scripts/i18n.mjs`; no code lists the languages.
import type { I18n } from './text';

/** The stored value that means "follow the browser". */
export const AUTO = 'auto';
/** The pseudo-locale (accented, longer English). It must equal `PSEUDO` of `scripts/i18n.mjs`; a test checks. */
export const PSEUDO = 'en-XA';

/** The file tag that matches `tag` ignoring case, else `undefined`. */
const fileFor = (tag: string, available: readonly string[]): string | undefined => available.find((a) => a.toLowerCase() === tag.toLowerCase());

/** `pt-BR` is tried as `pt-BR`, then `pt`; `zh-Hant-TW` as `zh-Hant-TW`, `zh-Hant`, `zh`. */
function fileForEntry(entry: string, available: readonly string[]): string | undefined {
  const parts = entry.split('-');
  for (let n = parts.length; n > 0; n--) {
    const found = fileFor(parts.slice(0, n).join('-'), available);
    if (found) return found;
  }
  return undefined;
}

/**
 * The language to use. A stored tag with a file wins. Otherwise (nothing stored, `auto`, broken, or a tag with no file) the first
 * browser language that has a file: exact tag, then its base. No match: English.
 */
export function resolveLanguage(stored: unknown, preferred: readonly string[], available: readonly string[]): string {
  if (typeof stored === 'string' && stored !== AUTO) {
    const own = fileFor(stored, available);
    if (own) return own;
  }
  for (const entry of preferred) {
    if (typeof entry !== 'string') continue;
    const found = fileForEntry(entry, available);
    if (found) return found;
  }
  return 'en';
}

/** The languages a person can pick: every file, except the pseudo-locale outside dev and test builds. */
export const selectable = (available: readonly string[], dev: boolean): string[] => available.filter((tag) => dev || tag !== PSEUDO);

/** A language in its own name (`polski`); the tag when the browser has no name for it. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames([tag], { type: 'language', fallback: 'none' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export interface LanguageDeps {
  i18n: I18n;
  /** The stored choice (`auto`, a tag, or anything). */
  read(): Promise<unknown>;
  /** The tags that have a file. */
  languages(): Promise<readonly string[]>;
  /** The compiled catalog of a tag. */
  load(tag: string): Promise<unknown>;
  /** The browser's languages, best first. */
  preferred(): readonly string[];
  /** Calls back when the stored choice may have changed. Returns the stop function. */
  watch(changed: () => void): () => void;
  /** The language is now `tag` (the page sets `<html lang>`). */
  applied?(tag: string): void;
}

/** Keeps the runtime in the language the user chose. One per page or worker. */
export function languageService(deps: LanguageDeps) {
  const listeners = new Set<() => void>();
  let chain: Promise<unknown> = Promise.resolve();
  let known: readonly string[] | undefined;

  const languages = async (): Promise<readonly string[]> => (known ??= await deps.languages().then((tags) => (Array.isArray(tags) && tags.length > 0 && tags.every((t) => typeof t === 'string') ? tags : ['en']), () => ['en']));

  const apply = async (): Promise<string> => {
    const [stored, tags] = await Promise.all([deps.read().catch(() => undefined), languages()]);
    const tag = resolveLanguage(stored, deps.preferred(), tags);
    if (tag !== deps.i18n.language) await deps.i18n.load(tag, deps.load);
    deps.applied?.(deps.i18n.language);
    return deps.i18n.language;
  };
  /** One change at a time, so the last stored choice is the one that stays. */
  const refresh = (): Promise<string> => {
    const run = chain.then(apply, apply);
    chain = run.then(() => listeners.forEach((l) => l()), () => undefined);
    return run;
  };

  let ready: Promise<string> | undefined;
  return {
    languages,
    /** The language as the page reads it: the browser's choice, or the stored one. Safe to call again. */
    start(): Promise<string> {
      if (!ready) {
        ready = refresh();
        deps.watch(() => void refresh());
      }
      return ready;
    },
    refresh,
    /** The language the text is in now. */
    get language() {
      return deps.i18n.language;
    },
    /** Calls `listener` after the language was applied (also when it did not change). */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** The language `auto` would give now. */
    auto: async () => resolveLanguage(undefined, deps.preferred(), await languages()),
  };
}
export type LanguageService = ReturnType<typeof languageService>;
