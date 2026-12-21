import * as v from 'valibot';
import type { MockFile } from './format';
import type { CueType, LogKind, LogPost, Who } from './log';
import { maskUrl } from './log';

/**
 * The request log as a file (issue 166): one shape, versioned, that the extension writes and the headless runner / CLI
 * (#161, #164) will write too. No headers, bodies or response data, and no internal keys. Addresses are as the log keeps
 * them (already masked).
 */
export const LOG_EXPORT_FORMAT = 'stubstage-log';
export const LOG_EXPORT_VERSION = 1;

const Text = v.string();
const Count = v.pipe(v.number(), v.integer(), v.minValue(0));

const EntrySchema = v.strictObject({
  /** When the request started: ISO 8601, UTC. */
  time: Text,
  method: Text,
  url: Text,
  kind: v.picklist(['fetch', 'xhr', 'eventsource', 'websocket']),
  who: v.picklist(['mock', 'real', 'missed', 'aborted']),
  /** The status of a mocked answer. A real response has none. */
  status: v.optional(v.number()),
  mock: v.optional(
    v.strictObject({ id: Text, name: v.optional(Text), cue: v.optional(v.number()), cueType: v.optional(v.picklist(['response', 'fault', 'real', 'stream'])) }),
  ),
  /**
   * The scene of the mock that answered, as saved when the log is exported (not when the request was made: the mock may
   * have moved to another scene, or been renamed, since).
   */
  scene: v.optional(v.strictObject({ id: Text, name: Text })),
  /** Why a request was missed. */
  reason: v.optional(Text),
  /** The origin of the frame that sent the request. */
  frame: v.optional(Text),
  notes: v.optional(v.array(Text)),
});

export const LogExportSchema = v.strictObject({
  format: v.literal(LOG_EXPORT_FORMAT),
  version: v.literal(LOG_EXPORT_VERSION),
  /** ISO 8601, UTC. */
  exportedAt: Text,
  source: v.strictObject({
    tool: v.picklist(['extension', 'cli']),
    version: Text,
    /** The address of the page (top frame), masked. */
    page: v.optional(Text),
  }),
  /** Requests seen in all, and how many of them are no longer in the log. */
  seen: Count,
  dropped: Count,
  /** The filter that chose the entries, `null` for none. Only the fields that were set. */
  filter: v.nullable(v.strictObject({ text: v.optional(Text), method: v.optional(Text), who: v.optional(v.picklist(['mock', 'real', 'missed', 'aborted'])) })),
  /** Oldest first. */
  entries: v.array(EntrySchema),
});

export type LogExport = v.InferOutput<typeof LogExportSchema>;
export type LogExportEntry = v.InferOutput<typeof EntrySchema>;

/** A log entry as the builder reads it: the page's fields and what the frame and notes add. Extra fields are ignored. */
export type LogExportInput = Omit<LogPost, 'n' | 'next'> & { origin?: string; notes?: readonly string[] };

export interface LogExportFilter {
  text: string;
  method: string;
  who: Who | '';
}

export interface LogExportOptions {
  /** The entries to include (already filtered), in any order. */
  entries: readonly LogExportInput[];
  /** The saved mocks and scenes, for the scene of each mocked entry. Missing: no scenes. */
  file?: Pick<MockFile, 'mocks' | 'scenes'> | undefined;
  /** The filter that was used, if any. */
  filter?: LogExportFilter | undefined;
  seen: number;
  dropped: number;
  now: number;
  source: { tool: 'extension' | 'cli'; version: string; page?: string | undefined };
}

/** Checks a value against the log export shape. */
export function parseLogExport(value: unknown) {
  return v.safeParse(LogExportSchema, value);
}

/** Builds the export of a log. Pure: the same input gives the same output. Entries are sorted oldest first (a tie keeps its order). */
export function buildLogExport({ entries, file, filter, seen, dropped, now, source }: LogExportOptions): LogExport {
  const sceneOf = (mockId: string) => {
    const sceneId = file?.mocks.find((m) => m.id === mockId)?.sceneId;
    const scene = sceneId === undefined ? undefined : file?.scenes.find((s) => s.id === sceneId);
    return scene ? { id: scene.id, name: scene.name } : undefined;
  };
  const sorted = entries.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => a.time - b.time || i - j);
  const set: { text?: string; method?: string; who?: Who } = {};
  if (filter?.text.trim()) set.text = filter.text;
  if (filter?.method) set.method = filter.method;
  if (filter?.who) set.who = filter.who;
  return {
    format: LOG_EXPORT_FORMAT,
    version: LOG_EXPORT_VERSION,
    exportedAt: new Date(now).toISOString(),
    source: { tool: source.tool, version: source.version, ...(source.page ? { page: maskUrl(source.page) } : {}) },
    seen,
    dropped,
    filter: Object.keys(set).length > 0 ? set : null,
    entries: sorted.map(([e]) => entryOf(e, sceneOf)),
  };
}

function entryOf(e: LogExportInput, sceneOf: (mockId: string) => { id: string; name: string } | undefined): LogExportEntry {
  const scene = e.who === 'mock' && e.mockId !== undefined ? sceneOf(e.mockId) : undefined;
  const kind: LogKind = e.kind;
  const cueType: CueType | undefined = e.cueType;
  return {
    time: new Date(e.time).toISOString(),
    method: e.method,
    url: e.url,
    kind,
    who: e.who,
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.mockId !== undefined
      ? { mock: { id: e.mockId, ...(e.mockName !== undefined ? { name: e.mockName } : {}), ...(e.cue !== undefined ? { cue: e.cue } : {}), ...(cueType !== undefined ? { cueType } : {}) } }
      : {}),
    ...(scene ? { scene } : {}),
    ...(e.reason !== undefined ? { reason: e.reason } : {}),
    ...(e.origin !== undefined ? { frame: e.origin } : {}),
    ...(e.notes && e.notes.length > 0 ? { notes: [...e.notes] } : {}),
  };
}
