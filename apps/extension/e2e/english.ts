import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { flatten, parseMessage, type IcuElement } from '../scripts/i18n.mjs';

// The English of `en.json` as patterns, to find English text that stays on a page after the language changed (gh-58c2 AC-5).

const en = flatten(JSON.parse(readFileSync(fileURLToPath(new URL('../shared/text/locales/en.json', import.meta.url)), 'utf8')) as Record<string, unknown>);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A regular expression source for what a message can render to in English: arguments match anything, a plural or select any of its branches. */
function pattern(ast: IcuElement[]): string {
  return ast
    .map((el) => {
      switch (el.type) {
        case 0:
          return escape(el.value ?? '');
        case 7:
          return '[\\d.,]+';
        case 5:
        case 6:
          return `(?:${Object.values(el.options ?? {}).map((o) => pattern(o.value)).join('|')})`;
        default:
          return '.+?';
      }
    })
    .join('');
}

const letters = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length;

/** The letters every rendering of a message has (the fewest over the branches of a plural or select). */
const fixedLetters = (ast: IcuElement[]): number =>
  ast.reduce((n, el) => n + (el.type === 0 ? letters(el.value ?? '') : el.type === 5 || el.type === 6 ? Math.min(...Object.values(el.options ?? {}).map((o) => fixedLetters(o.value))) : 0), 0);

/** Messages worth looking for: at least four letters of fixed English text (a message that is all values would match anything). */
export const ENGLISH: { key: string; test: RegExp }[] = Object.entries(en).flatMap(([key, message]) => {
  const ast = parseMessage(message) as IcuElement[];
  return fixedLetters(ast) < 4 ? [] : [{ key, test: new RegExp(`^${pattern(ast)}$`, 'u') }];
});

/** The keys of the messages whose English is `text` (the whole text). */
export const englishOf = (text: string): string[] => ENGLISH.filter((m) => m.test.test(text)).map((m) => m.key);

/** What a message (in any language) can render to, as an anchored pattern (used by `pnpm store:assets` to tell a translation that looks like English from English left behind). */
export const messagePattern = (message: string): RegExp => new RegExp(`^${pattern(parseMessage(message) as IcuElement[])}$`, 'u');
