// The words of the extension. `locales/en.json` is the source and the fallback; `scripts/i18n.mjs` compiles every language to an AST
// (no ICU parser ships) and writes the typed wrapper `messages.generated.ts`. Code reads `text.group.key`, or `text.group.key({ name: value })`.
import { IntlMessageFormat } from 'intl-messageformat';
import enAst from './compiled/en.json' with { type: 'json' };
import { directionOf } from './language';
import type { Text } from './messages.generated';

export type { Text };
type Ast = Exclude<ConstructorParameters<typeof IntlMessageFormat>[0], string>;
/** A compiled language: message id (`group.key`) to its AST. */
export type Catalog = Record<string, Ast>;
type Values = Record<string, unknown>;

export interface I18n {
  /** Every message of the active language. A key the language lacks shows in English. Read it when you render. */
  readonly text: Text;
  /** The active language tag. */
  readonly language: string;
  /** Switches to a catalog that is already loaded. */
  switchTo(tag: string, catalog: Catalog): void;
  /** Loads a language through `loader`. If it fails or is not a catalog, English stays, with one `console.warn`. Never throws. */
  load(tag: string, loader: (tag: string) => Promise<unknown>): Promise<void>;
}

const isCatalog = (value: unknown): value is Catalog =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((ast) => Array.isArray(ast));

const FSI = '\u2068';
const PDI = '\u2069';
const isolated = new WeakMap<object, Set<string>>();

/** The names a message uses as a plain `{name}` (not in a select, plural, number, date or time): the ones a string value goes into as text. */
function plainNames(ast: Ast): Set<string> {
  let names = isolated.get(ast);
  if (names) return names;
  const plain = new Set<string>();
  const other = new Set<string>();
  const walk = (els: readonly { type: number; value?: unknown; options?: Record<string, { value: unknown }> }[]) => {
    for (const el of els) {
      if (el.type === 1) plain.add(el.value as string);
      else if (el.type >= 2 && el.type <= 6) {
        other.add(el.value as string);
        if (el.options) for (const o of Object.values(el.options)) walk(o.value as never);
      }
    }
  };
  walk(ast as never);
  names = new Set([...plain].filter((n) => !other.has(n)));
  isolated.set(ast, names);
  return names;
}

export function createI18n(fallback: Catalog): I18n {
  let tag = 'en';
  let catalog = fallback;
  const formatters = new Map<string, IntlMessageFormat>();

  const formatter = (lang: string, id: string, ast: Ast) => {
    const at = `${lang}\u0000${id}`;
    let f = formatters.get(at);
    if (!f) formatters.set(at, (f = new IntlMessageFormat(ast, lang)));
    return f;
  };
  const run = (lang: string, id: string, ast: Ast, values?: Values): string => {
    // In a right-to-left language a string argument (a file name, a URL) is isolated, so it keeps its own order inside the sentence.
    if (values && lang !== 'en' && directionOf(lang) === 'rtl') {
      const names = plainNames(ast);
      values = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' && names.has(k) ? `${FSI}${v}${PDI}` : v]));
    }
    const out = formatter(lang, id, ast).format(values);
    // An object value (an element) stays one: the message comes back as its parts, or as the element when it is the only part.
    if (Array.isArray(out) && out.every((part) => typeof part === 'string')) return out.join('');
    return typeof out === 'object' ? (out as unknown as string) : String(out);
  };
  function render(id: string, values?: Values): string {
    const own = catalog[id];
    if (catalog !== fallback && own) {
      try {
        return run(tag, id, own, values);
      } catch {
        // A broken message of this language: the English one below.
      }
    }
    const english = fallback[id];
    if (!english) return id;
    try {
      return run('en', id, english, values);
    } catch {
      return id;
    }
  }

  const root: Record<string, unknown> = {};
  for (const [id, ast] of Object.entries(fallback)) {
    const path = id.split('.');
    const leaf = path.pop() as string;
    let group = root;
    for (const part of path) group = (group[part] ??= {}) as Record<string, unknown>;
    if (ast.some((el) => el.type !== 0)) group[leaf] = (values?: Values) => render(id, values);
    else Object.defineProperty(group, leaf, { enumerable: true, get: () => render(id) });
  }

  const switchTo = (next: string, nextCatalog: Catalog) => {
    formatters.clear();
    tag = next;
    catalog = next === 'en' ? fallback : nextCatalog;
  };
  return {
    text: root as unknown as Text,
    get language() {
      return tag;
    },
    switchTo,
    async load(next, loader) {
      if (next === 'en') return switchTo('en', fallback);
      try {
        const loaded = await loader(next);
        if (!isCatalog(loaded)) throw new TypeError(next);
        switchTo(next, loaded);
      } catch (error) {
        switchTo('en', fallback);
        console.warn('i18n:load-failed', next, error);
      }
    },
  };
}

/** The extension's own words. English until a language is loaded (see `i18n.load`). */
export const i18n = createI18n(enAst as unknown as Catalog);
export const text = i18n.text;
