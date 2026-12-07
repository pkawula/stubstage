import type { MockDef, MockFile } from '@stubstage/core/format';
import { warnView, type WarnView } from './network-view';
import type { Who } from '@stubstage/core';
import type { StoreResult } from './store';
import { MAX_ENTRIES, type LogRecord, type Stored } from './request-log';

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

export const EMPTY_TEXT = 'No requests yet';
export const FILTERED_TEXT = 'No requests fit the filter';

/** Who answered, as the panel says it. */
export const WHO_TEXT: Record<Who, string> = { mock: 'Mock', real: 'Real server', missed: 'Missed', aborted: 'Aborted' };

/** Shown with network changes and in the log help (issue 12). */
export const NETWORK_HELP = 'Stubstage cannot always see whether Chrome applied a redirect or header change.';

/** Written for the help text of the panel (issue 15). */
export const HELP: readonly string[] = [
  'Mocked requests do not show in DevTools Network: the page gets the answer without the network. This log is where you see them.',
  'The log keeps, for each request: time, method, address (without login details or fragment), frame, fetch or XHR, who answered, the mock and its cue, the status of a mocked answer, why a request was missed, and notes. It never keeps headers, bodies or response data. Real requests have no status.',
  'It lives only in the browser memory (session storage), for allowed sites. It survives a reload and goes on Clear, when the tab closes or when the browser closes. It is never saved to disk or sent anywhere.',
  'Query values are replaced by *** when the name contains token, key, secret, password, auth, code, session or sig. Secrets in the path, or under other names, are not hidden.',
  `Newest ${MAX_ENTRIES} entries of a tab are kept, and 5 MB in all tabs; the oldest go first. The panel draws at most ${MAX_ROWS} rows.`,
  NETWORK_HELP,
];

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
  /** The methods in the log, for the filter. */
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
    methods: [...new Set(record.entries.map((e) => e.method))].sort(),
  };
}

/** One line for a row. */
export function summary(e: Stored): string {
  const who = e.who === 'mock' ? `Mock "${e.mockName ?? e.mockId}"${e.cue ? `, cue ${e.cue}` : ''}${e.status ? `, ${e.status}` : ''}` : e.who === 'real' && e.mockId ? `Real server (mock "${e.mockName ?? e.mockId}" chosen)` : WHO_TEXT[e.who];
  return `${e.method} ${e.url}: ${who}`;
}

/** The warning of a missed request, with the reason. */
export const warning = (e: Stored): string | undefined => (e.who === 'missed' ? `Not mocked: ${e.reason ?? 'unknown reason'}` : undefined);

/** The warning of an entry whose mock may send requests to another site (gh-55), as that mock is saved now. Claims nothing about the request. */
export function logWarning(e: Stored, file: MockFile | undefined): WarnView | undefined {
  const m = e.mockId === undefined ? undefined : file?.mocks.find((x) => x.id === e.mockId);
  return m ? warnView(m, []) : undefined;
}

/** The details of an entry, as label and value pairs. Nothing the log does not keep. */
export function details(e: Stored): [string, string][] {
  const rows: [string, string][] = [
    ['Time', new Date(e.time).toISOString()],
    ['Method', e.method],
    ['Address', e.url],
    ['Frame', e.origin],
    ['Kind', e.kind === 'xhr' ? 'XHR' : e.kind === 'eventsource' ? 'EventSource' : e.kind === 'websocket' ? 'WebSocket' : 'fetch'],
    ['Answered by', WHO_TEXT[e.who]],
  ];
  if (e.mockId !== undefined) rows.push(['Mock', `${e.mockName ?? ''} (${e.mockId})`]);
  if (e.cue !== undefined) rows.push(['Cue', `${e.cue}${e.cueType ? ` (${e.cueType})` : ''}`]);
  else if (e.cueType) rows.push(['Cue', e.cueType]);
  if (e.status !== undefined) rows.push(['Mocked status', String(e.status)]);
  if (e.reason !== undefined) rows.push(['Reason', e.reason]);
  for (const note of e.notes ?? []) rows.push(['Note', note]);
  return rows;
}

/**
 * The mock "Create mock" makes from an entry: switched off, that method, the exact host and path (no query), and an
 * empty 200 text answer. Undefined when the address cannot be read.
 */
export function mockFromEntry(e: Pick<Stored, 'method' | 'url'>, id: string): MockDef | undefined {
  let u: URL;
  try {
    u = new URL(e.url);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  return {
    id,
    name: `${e.method} ${u.host}${u.pathname}`.slice(0, 120),
    enabled: false,
    match: { methods: [e.method], url: { type: 'exact', value: `${u.origin}${u.pathname}` } },
    sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: '' }] },
  };
}

/** What the panel shows after "Create mock": saved (switched off), or the errors. */
export async function createFromEntry(
  save: (mock: MockDef) => Promise<StoreResult<unknown>>,
  entry: Pick<Stored, 'method' | 'url'>,
  id: string,
): Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> {
  const mock = mockFromEntry(entry, id);
  if (!mock) return { ok: false, errors: ['The address of this request cannot be used for a mock'] };
  const saved = await save(mock);
  if (saved.ok) return { ok: true, message: `Mock "${mock.name}" created, switched off` };
  const more = 'errors' in saved.error ? saved.error.errors.map((e) => `${e.path} ${e.message}`.trim()) : [];
  return { ok: false, errors: [saved.error.message, ...more] };
}
