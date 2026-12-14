import { recentEntries, type Environment, type FeedbackWords } from '@stubstage/core/format';
import { readLog, type Stored } from './request-log';
import type { Area } from './tab-counters';
import { en } from './text/en';

// The feedback form (#59): the parts it can attach and the words of the issue text. The logic is in `@stubstage/core` (feedback.ts).

export const feedbackWords: FeedbackWords = { ...en.feedback.issue, types: en.feedback.types };

export interface LogPart {
  /** False with no tab or an empty log: the part cannot be picked. */
  available: boolean;
  /** The stored entries as they are (addresses already masked), the last 50. */
  entries: Stored[];
}

/** The recent request log of a tab. */
export async function logPart(area: Pick<Area, 'get'>, tabId: number | undefined): Promise<LogPart> {
  if (tabId === undefined) return { available: false, entries: [] };
  try {
    const entries = recentEntries((await readLog(area, tabId)).entries);
    return { available: entries.length > 0, entries };
  } catch {
    return { available: false, entries: [] };
  }
}

const BROWSERS: [string, RegExp][] = [
  ['Edge', /Edg\/([\d.]+)/],
  ['Opera', /OPR\/([\d.]+)/],
  ['Firefox', /Firefox\/([\d.]+)/],
  ['Chrome', /Chrome\/([\d.]+)/],
];
const SYSTEMS: [string, RegExp][] = [
  ['ChromeOS', /CrOS/],
  ['Android', /Android/],
  ['iOS', /iPhone|iPad/],
  ['macOS', /Mac OS X|Macintosh/],
  ['Windows', /Windows/],
  ['Linux', /Linux/],
];

/** Extension version, browser with version, and OS, from the manifest version and the user agent. */
export function environmentOf(version: string, userAgent: string): Environment {
  const b = BROWSERS.map(([name, re]) => [name, re.exec(userAgent)?.[1]] as const).find(([, v]) => v !== undefined);
  const os = SYSTEMS.find(([, re]) => re.test(userAgent))?.[0];
  return { extension: version, browser: b ? `${b[0]} ${b[1]}` : en.feedback.unknown, os: os ?? en.feedback.unknown };
}
