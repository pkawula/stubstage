import type { MockDef, MockFile } from '@stubstage/core/format';
import { warnView, type WarnView } from './network-view';
import { buildLogExport, type LogExport, type Who } from '@stubstage/core';
import type { StoreResult } from './store';
import { type LogRecord, type Stored } from './request-log';
import { text as ui } from './text/text';
import { notMocked, summaryMock, whoText } from './text/compose';

/** The most rows the panel draws at once. */
export const MAX_ROWS = 200;

export interface LogFilter {
  text: string;
  /** '' for all. */
  method: string;
  /** '' for all. */
  who: Who | '';
}
export const NO_FILTER: LogFilter = { text: '', method: '', who: '' };

const text = (e: Stored) => `${e.method} ${e.url} ${e.mockName ?? ''} ${e.mockId ?? ''} ${e.reason ?? ''} ${e.origin} ${e.notes?.join(' ') ?? ''}`.toLowerCase();

/** Entries that fit the filter, newest first. */
export function filterEntries(entries: readonly Stored[], filter: LogFilter): Stored[] {
  const words = filter.text.trim().toLowerCase();
  const out: Stored[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (filter.method !== '' && e.method !== filter.method) continue;
    if (filter.who !== '' && e.who !== filter.who) continue;
    if (words !== '' && !text(e).includes(words)) continue;
    out.push(e);
  }
  return out;
}

export interface LogView {
  /** 'empty': nothing logged. 'filtered': entries exist but none fit. */
  state: 'empty' | 'filtered' | 'rows';
  /** At most `MAX_ROWS`, newest first. */
  rows: Stored[];
  /** How many entries fit the filter (more than `rows` when they were cut). */
  fit: number;
  /** Requests seen in all, and how many of them are no longer in the log. */
  seen: number;
  dropped: number;
  /** Missed requests in the log (not filtered). */
  missed: number;
  /** The methods in the log, and the picked one, for the filter. */
  methods: string[];
}

export function viewOf(record: LogRecord, filter: LogFilter): LogView {
  const fit = filterEntries(record.entries, filter);
  return {
    state: record.entries.length === 0 ? 'empty' : fit.length === 0 ? 'filtered' : 'rows',
    rows: fit.slice(0, MAX_ROWS),
    fit: fit.length,
    seen: record.seen,
    dropped: record.dropped,
    missed: record.entries.filter((e) => e.who === 'missed').length,
    // The picked one stays offered when no entry has it: without its option the box would show "Any method".
    methods: [...new Set([...record.entries.map((e) => e.method), ...(filter.method === '' ? [] : [filter.method])])].sort(),
  };
}

/** The address of a row: the path when it is on the page's own site, else all of it. */
export function shortUrl(url: string, pageUrl: string | undefined): string {
  try {
    const u = new URL(url);
    return pageUrl !== undefined && u.origin === new URL(pageUrl).origin ? url.slice(u.origin.length) || '/' : url;
  } catch {
    return url;
  }
}

/** Who answered, in one line for a row. */
export function answerOf(e: Stored): string {
  return e.who === 'mock' ? summaryMock(e.mockName ?? e.mockId, e.cue, e.status) : e.who === 'real' && e.mockId ? ui.log.summaryReal({ name: e.mockName ?? e.mockId }) : whoText(e.who);
}

/** The warning of a missed request, with the reason. */
export const warning = (e: Stored): string | undefined => (e.who === 'missed' ? notMocked(e.reason) : undefined);

/** The warning of an entry whose mock may send requests to another site (gh-55), as that mock is saved now. Claims nothing about the request. */
export function logWarning(e: Stored, file: MockFile | undefined, confirmed: readonly string[]): WarnView | undefined {
  const m = e.mockId === undefined ? undefined : file?.mocks.find((x) => x.id === e.mockId);
  return m ? warnView(m, confirmed) : undefined;
}

/** The details of an entry, as label and value pairs. Nothing the log does not keep. */
export function details(e: Stored): [string, string][] {
  const rows: [string, string][] = [
    [ui.log.detail.time, new Date(e.time).toISOString()],
    [ui.common.method, e.method],
    [ui.common.address, e.url],
    [ui.log.detail.frame, e.origin],
    [ui.log.detail.kind, e.kind === 'xhr' ? ui.log.detail.xhr : e.kind === 'eventsource' ? ui.common.eventSource : e.kind === 'websocket' ? ui.common.webSocket : ui.log.detail.fetch],
    [ui.common.answeredBy, whoText(e.who)],
  ];
  if (e.mockId !== undefined) rows.push([ui.common.mock, `${e.mockName ?? ''} (${e.mockId})`]);
  if (e.cue !== undefined) rows.push([ui.common.cue, `${e.cue}${e.cueType ? ` (${e.cueType})` : ''}`]);
  else if (e.cueType) rows.push([ui.common.cue, e.cueType]);
  if (e.status !== undefined) rows.push([ui.log.detail.mockedStatus, String(e.status)]);
  if (e.reason !== undefined) rows.push([ui.common.reason, e.reason]);
  for (const note of e.notes ?? []) rows.push([ui.log.detail.note, note]);
  return rows;
}

/**
 * The mock "Create mock" makes from an entry: switched off, that method, the exact host and path (no query), and one
 * cue of its kind: an empty 200 text answer, or for a WebSocket or EventSource a stream with no steps that stays open.
 * Undefined when the address cannot be read or does not fit the kind.
 */
export function mockFromEntry(e: Pick<Stored, 'kind' | 'method' | 'url'>, id: string): MockDef | undefined {
  let u: URL;
  try {
    u = new URL(e.url);
  } catch {
    return undefined;
  }
  if (!(e.kind === 'websocket' ? ['ws:', 'wss:'] : ['http:', 'https:']).includes(u.protocol)) return undefined;
  return {
    id,
    name: `${e.method} ${u.host}${u.pathname}`.slice(0, 120),
    enabled: false,
    match: { methods: [e.method], url: { type: 'exact', value: `${u.origin}${u.pathname}` } },
    sequence: {
      pick: 'order',
      cues: [e.kind === 'websocket' || e.kind === 'eventsource' ? { type: 'stream', kind: e.kind, steps: [], end: 'never' } : { type: 'response', status: 200, text: '' }],
    },
  };
}

/** What the panel shows after "Create mock": saved (switched off), or the errors. */
export async function createFromEntry(
  save: (mock: MockDef) => Promise<StoreResult<unknown>>,
  entry: Pick<Stored, 'kind' | 'method' | 'url'>,
  id: string,
): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  const mock = mockFromEntry(entry, id);
  if (!mock) return { ok: false, errors: [ui.log.cannotUseAddress] };
  const saved = await save(mock);
  if (saved.ok) return { ok: true, message: ui.log.created({ name: mock.name }) };
  const more = 'errors' in saved.error ? saved.error.errors.map((e) => `${e.path} ${e.message}`.trim()) : [];
  return { ok: false, errors: [saved.error.message, ...more] };
}

/**
 * The export of the log: every entry that fits the filter (not only the rows drawn), oldest first, as text with a
 * 2-space indent. `count` is how many entries it holds.
 */
export function logExport(
  record: Pick<LogRecord, 'seen' | 'dropped' | 'entries'>,
  filter: LogFilter,
  file: MockFile | undefined,
  source: { version: string; page?: string | undefined },
  now: number,
): { data: LogExport; text: string; count: number } {
  const fit = filterEntries(record.entries, filter).reverse();
  const data = buildLogExport({ entries: fit, file, filter, seen: record.seen, dropped: record.dropped, now, source: { tool: 'extension', ...source } });
  return { data, text: JSON.stringify(data, null, 2), count: data.entries.length };
}

/** `stubstage-log-YYYYMMDD-HHmmss.json`, in local time. */
export function logFileName(now: number): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `stubstage-log-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`;
}
