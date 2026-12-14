// Numbers, sizes, durations, lists and dates through `Intl`, in the active language. No words live here: the words are messages in `locales/*.json`.
import { i18n as active, type I18n } from './text';

export type ListKind = 'conjunction' | 'disjunction' | 'unit';

export function createIntl(i18n: I18n) {
  /** English lists read "a, b and c" (en-GB); the other languages use their own tag. */
  const listLocale = () => (i18n.language === 'en' ? 'en-GB' : i18n.language);
  return {
    /** "a, b and c" (`conjunction`), "a, b or c" (`disjunction`), "a, b, c" (`unit`). */
    list: (items: readonly string[], kind: ListKind = 'conjunction'): string => new Intl.ListFormat(listLocale(), { type: kind, style: 'long' }).format(items),
    /** "840 B", "12 KB", "48.2 MB": the unit is text of the message, the number is formatted by `Intl`. */
    fileSize: (bytes: number): string =>
      bytes < 1024
        ? i18n.text.common.fileSize({ unit: 'other', value: bytes })
        : bytes < 1024 * 1024
          ? i18n.text.common.fileSize({ unit: 'KB', value: Math.max(1, Math.round(bytes / 1024)) })
          : i18n.text.common.fileSize({ unit: 'MB', value: Number((bytes / 1024 / 1024).toFixed(1)) }),
    /** "0:42", "12:05" (m:ss). */
    clock: (ms: number): string => {
      const s = Math.max(0, Math.floor(ms / 1000));
      return i18n.text.common.clock({ minutes: Math.floor(s / 60), seconds: s % 60 });
    },
    /** "8 Dec": a fixed en-GB pattern in every language for now. */
    dayMonth: (when: Date): string => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(when),
  };
}

export const { list, fileSize, clock, dayMonth } = createIntl(active);
