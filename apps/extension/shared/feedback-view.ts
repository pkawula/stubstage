import { recentEntries, type Environment, type Feature, type FeedbackWords } from '@stubstage/core/format';
import { readLog, type Stored } from './request-log';
import type { Area } from './tab-counters';
import { text } from './text/text';

// The feedback form (#59): the parts it can attach and the words of the issue text. The logic is in `@stubstage/core` (feedback.ts).

/** The words of the issue text in the active language; call it when the text is made. */
export function feedbackWords(): FeedbackWords {
  const w = text.feedback.issue;
  return {
    types: { ...text.feedback.types },
    type: text.feedback.type,
    topic: w.topic,
    feature: text.feedback.feature,
    message: text.stream.message,
    steps: w.steps,
    environment: w.environment,
    extension: w.extension,
    browser: w.browser,
    os: w.os,
    cut: w.cut,
    subject: (type, title) => w.subject({ type, title }),
  };
}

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

/** The name of a feature in the active language. Some are the words of the tab or page they name. */
export function featureName(f: Feature): string {
  const own: Record<Feature, string> = { ...text.feedback.features, import: text.panel.tabs.Import, ai: text.panel.tabs.AI, log: text.log.heading, settings: text.popup.settings };
  return own[f];
}

/** Extension version, browser with version, and OS, from the manifest version and the user agent. */
export function environmentOf(version: string, userAgent: string): Environment {
  const b = BROWSERS.map(([name, re]) => [name, re.exec(userAgent)?.[1]] as const).find(([, v]) => v !== undefined);
  const os = SYSTEMS.find(([, re]) => re.test(userAgent))?.[0];
  return { extension: version, browser: b ? `${b[0]} ${b[1]}` : text.feedback.unknown, os: os ?? text.feedback.unknown };
}
