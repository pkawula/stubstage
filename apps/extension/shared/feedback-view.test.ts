import { describe, expect, it } from 'vitest';
import { MAX_LOG_ENTRIES } from '@stubstage/core/format';
import { environmentOf, feedbackWords as words, logPart } from './feedback-view';
import { logKey, type LogRecord, type Stored } from './request-log';
import { text } from './text/text';

const e = (n: number): Stored => ({ k: `d:${n}`, time: n, method: 'GET', url: `https://shop.test/api/${n}?token=***`, kind: 'fetch', who: 'real', origin: 'https://shop.test' });
const area = (tabId: number, rec: LogRecord | undefined) => ({
  get: async (key: string | string[] | null) => (rec && key === logKey(tabId) ? { [key]: rec } : {}),
});

describe('AC-9: the log part', () => {
  it('holds the stored entries of the tab as they are, the last 50', async () => {
    const entries = Array.from({ length: 70 }, (_, i) => e(i));
    const part = await logPart(area(7, { seen: 70, dropped: 0, entries }), 7);
    expect(part.entries).toHaveLength(MAX_LOG_ENTRIES);
    expect(part.entries[0]).toEqual(entries[20]);
    expect(part.entries.at(-1)).toEqual(entries[69]);
    expect(part.entries[0]!.url).toBe('https://shop.test/api/20?token=***');
    expect(part.available).toBe(true);
  });
  it('cannot be picked with no tab or an empty log, and says so', async () => {
    expect(await logPart(area(7, undefined), undefined)).toEqual({ available: false, entries: [] });
    expect(await logPart(area(7, { seen: 0, dropped: 0, entries: [] }), 7)).toEqual({ available: false, entries: [] });
    expect(await logPart(area(7, undefined), 7)).toEqual({ available: false, entries: [] });
    expect(text.feedback.noLog).toBe('No log entries for this tab');
  });
  it('a failed read gives an empty part', async () => {
    expect(await logPart({ get: () => Promise.reject(new Error('x')) }, 7)).toEqual({ available: false, entries: [] });
  });
});

describe('the environment part', () => {
  it('names the extension version, browser and version, and OS', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36';
    expect(environmentOf('1.2.3', mac)).toEqual({ extension: '1.2.3', browser: 'Chrome 131.0.6778.86', os: 'macOS' });
    const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70';
    expect(environmentOf('1', edge)).toEqual({ extension: '1', browser: 'Edge 131.0.2903.70', os: 'Windows' });
    const ff = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
    expect(environmentOf('1', ff)).toEqual({ extension: '1', browser: 'Firefox 133.0', os: 'Linux' });
    expect(environmentOf('1', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/131.0.0.0')).toMatchObject({ os: 'ChromeOS' });
    expect(environmentOf('1', 'something')).toEqual({ extension: '1', browser: text.feedback.unknown, os: text.feedback.unknown });
  });
});

describe('words for the issue text', () => {
  it('come from en.json', () => {
    const feedbackWords = words();
    expect(feedbackWords.types).toEqual({ bug: 'Bug report', feature: 'Feature request', feedback: 'Feedback' });
    expect(feedbackWords.cut).toBe('(cut: see attached file)');
    expect(feedbackWords.subject('Bug report', 'It broke')).toBe('Stubstage Bug report: It broke');
  });
});
