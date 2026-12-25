// Numbers, sizes, durations, lists and dates through `Intl`, in the active language. No words live here: the words are messages in `locales/*.json`.
import { i18n as active, type I18n } from './text';

export type ListKind = 'conjunction' | 'disjunction' | 'unit';

/** The browser's languages, best first (the first is the browser's own locale). */
const browserLanguages = (): readonly string[] => (typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]);

export function createIntl(i18n: I18n, preferred: () => readonly string[] = browserLanguages) {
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
    /** "12:04:06": the time of day of a request, with seconds. */
    timeOfDay: (when: number): string => new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(when),
    /**
     * "Dec 8" or "8 Dec": the browser's own locale (`en-US`, `en-GB`) when its base language is the UI language, else the UI language.
     * Only dates follow the browser's region; numbers and lists stay on the UI language.
     */
    dayMonth: (when: Date): string => {
      const base = (tag: string) => tag.split('-')[0]!.toLowerCase();
      const own = preferred()[0];
      const locale = own && base(own) === base(i18n.language) ? own : i18n.language;
      return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(when);
    },
  };
}

export const { list, fileSize, clock, dayMonth, timeOfDay } = createIntl(active);
