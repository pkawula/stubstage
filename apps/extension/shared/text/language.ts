// Which language the extension speaks, and how it gets there (gh-58c2). The files come from `scripts/i18n.mjs`; no code lists the languages.
import type { I18n } from './text';

/** The stored value that means "follow the browser". */
export const AUTO = 'auto';
/** The pseudo-locale (accented, longer English). It must equal `PSEUDO` of `scripts/i18n.mjs`; a test checks. */
export const PSEUDO = 'en-XA';
/** Long words (every word of 4+ letters twice). */
export const PSEUDO_LONG = 'en-XL';
/** Right to left (RLO/PDF per word, arrows swapped). */
export const PSEUDO_RTL = 'ar-XB';
/** Every pseudo-locale. It must equal `PSEUDO_TAGS` of `scripts/i18n.mjs`; a test checks. Dev and test builds only. */
export const PSEUDO_TAGS: readonly string[] = [PSEUDO, PSEUDO_LONG, PSEUDO_RTL];

/** Base subtags of the languages written right to left. */
export const RTL_LANGUAGES: readonly string[] = ['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'iw', 'ps', 'sd', 'ug', 'ur', 'yi'];

/** `rtl` when the language is written right to left: its base subtag is in the list, it is the RTL pseudo-locale, or `Intl.Locale` says so (when the browser can). Else `ltr`. */
export function directionOf(tag: string): 'rtl' | 'ltr' {
  if (typeof tag !== 'string') return 'ltr';
  if (tag.toLowerCase() === PSEUDO_RTL.toLowerCase()) return 'rtl';
  if (RTL_LANGUAGES.includes(tag.split(/[-_]/)[0]!.toLowerCase())) return 'rtl';
  try {
    const locale = new Intl.Locale(tag) as Intl.Locale & { getTextInfo?: () => { direction?: string }; textInfo?: { direction?: string } };
    const info = typeof locale.getTextInfo === 'function' ? locale.getTextInfo() : locale.textInfo;
    if (info?.direction === 'rtl') return 'rtl';
  } catch {
    // an unknown or broken tag is left to right
  }
  return 'ltr';
}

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

/** The order of the picker: English, then the translations in the order they were added. A language not listed comes after them, in the order of the files. */
export const LANGUAGE_ORDER: readonly string[] = ['en', 'pl', 'de', 'es', 'ja'];

/** The languages a person can pick, in the order of `LANGUAGE_ORDER`: every file, except the pseudo-locales outside dev and test builds. */
export function selectable(available: readonly string[], dev: boolean): string[] {
  const rank = (tag: string) => {
    const at = LANGUAGE_ORDER.indexOf(tag);
    return at === -1 ? LANGUAGE_ORDER.length : at;
  };
  return available.filter((tag) => dev || !PSEUDO_TAGS.includes(tag)).sort((a, b) => rank(a) - rank(b));
}

/** What a build says about a translation: written by a machine, or checked by a person. English and the pseudo-locales have none. */
export type LanguageStatus = 'machine' | 'reviewed';

/** The status map as read from the build (`i18n/status.json`): anything that is not `{ tag: 'machine' | 'reviewed' }` is dropped. */
export function readStatuses(raw: unknown): Record<string, LanguageStatus> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, LanguageStatus] => e[1] === 'machine' || e[1] === 'reviewed'));
}

/** True when the language is machine-translated: its picker option says so, and a note shows while it is active. `reviewed`, English and unknown tags: false. */
export const isMachine = (tag: string, statuses: Record<string, LanguageStatus>): boolean => statuses[tag] === 'machine';

/** The options of the picker, after "browser language": each language in its own name, `machine` ones with their label (`machineLabel` makes it from the name). */
export function languageOptions(available: readonly string[], statuses: Record<string, LanguageStatus>, dev: boolean, machineLabel: (name: string) => string): { tag: string; label: string }[] {
  return selectable(available, dev).map((tag) => ({ tag, label: isMachine(tag, statuses) ? machineLabel(languageName(tag)) : languageName(tag) }));
}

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
