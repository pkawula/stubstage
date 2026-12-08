import { canMerge, harCues, harToMockFile, readHar, type HarBody, type HarFile, type HarGroup, type HarRemoval } from '@stubstage/core/har';
import type { LoadError, MockFile } from '@stubstage/core/format';
import { en } from './text/en';

// The worker side of the HAR import (#23). The read file, with the originals of removed secrets (`call.restore`), stays here
// for the life of the worker. The panel only gets summaries and previews made from the cleaned calls; a `built` mock file
// is the one thing that holds kept originals, and only those the user ticked.

/** Panel → worker. */
export type HarIn =
  | { type: 'read'; file: Blob }
  | { type: 'preview'; id: number; group: string; keep: string[]; merge: boolean }
  | { type: 'build'; id: number; picked: string[]; keep: Record<string, string[]>; merge: string[]; sceneName: string };

export interface HarGroupSummary {
  id: string;
  method: string;
  path: string;
  /** Number of calls (1xx and 304 left out). */
  calls: number;
  /** Statuses of the answered calls, each once, low to high. */
  statuses: number[];
  /** Some call got no answer. */
  failed: boolean;
  removed: HarRemoval[];
  dropped: number;
}
export interface HarSummary {
  browser?: string;
  entries: number;
  skipped: number;
  dropped: number;
  groups: HarGroupSummary[];
}
/** One cue of the preview, made from the cleaned call it starts with. */
export interface HarCueRow {
  status: number;
  failed: boolean;
  /** The body is not in the file. */
  missing: boolean;
  /** A short one-line piece of the body, or empty. */
  snippet: string;
  statusText: string;
  repeat: number;
}
export interface HarPreview {
  cues: HarCueRow[];
  canMerge: boolean;
}

/** Worker → panel. */
export type HarOut =
  | { type: 'about'; browser?: string }
  | { type: 'progress'; done: number; total: number }
  | { type: 'read'; summary: HarSummary }
  | { type: 'failed'; errors: LoadError[] }
  | { type: 'preview'; id: number; preview: HarPreview }
  | { type: 'built'; id: number; file: MockFile };

const SNIPPET = 100;
const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string) => (s.length > SNIPPET ? `${s.slice(0, SNIPPET - 1)}…` : s);

/** A short one-line piece of a body: JSON as `"key": value, …` (no outer braces), text as it is, binary as nothing. */
export function snippetOf(body: HarBody | undefined): string {
  if (!body || 'base64' in body) return '';
  if ('text' in body) return cut(one(body.text));
  const json = one(JSON.stringify(body.json, null, 1) ?? '').replace(/([[{]) /g, '$1').replace(/ ([\]}])/g, '$1');
  return cut(json.startsWith('{') && json.endsWith('}') ? json.slice(1, -1) : json);
}

/** The browser that saved the file, from its first bytes (shown while the rest is read). Chrome writes `WebInspector`. */
export function sniffBrowser(head: string): string | undefined {
  const name = (key: string) => new RegExp(`"${key}"\\s*:\\s*\\{[^{}]*?"name"\\s*:\\s*"([^"\\\\]{1,60})"`).exec(head)?.[1];
  const creator = name('creator');
  return name('browser') ?? (creator === 'WebInspector' ? 'Chrome' : creator);
}

/** What the panel may see of a group: no calls, so no bodies, headers or originals. */
function summaryOf(g: HarGroup): HarGroupSummary {
  const statuses = [...new Set(g.calls.filter((c) => !c.failed).map((c) => c.status))].sort((a, b) => a - b);
  return { id: g.id, method: g.method, path: g.path, calls: g.calls.length, statuses, failed: g.calls.some((c) => c.failed), removed: g.removed.map((r) => ({ ...r })), dropped: g.dropped };
}

/** The rows: the cue split follows the kept items (they decide what is equal), the words come from the cleaned calls. */
function previewOf(g: HarGroup, keep: readonly string[], merge: boolean): HarPreview {
  const cues = harCues(g, { keep, merge });
  const rows: HarCueRow[] = [];
  let at = 0;
  for (const cue of cues) {
    const call = g.calls[at]!;
    const repeat = cue.repeat ?? 1;
    rows.push({ status: call.status, failed: call.failed, missing: call.bodyMissing || call.failed, snippet: call.failed ? '' : snippetOf(call.body), statusText: call.statusText, repeat });
    at += repeat;
  }
  return { cues: rows, canMerge: canMerge(g, keep) };
}

/** Handles the messages of one worker. `post` sends to the panel. */
export function createHarSession(post: (m: HarOut) => void) {
  let file: HarFile | undefined;
  return {
    /** Never rejects: a message that throws (the file can no longer be read, a bug) posts `failed`, so the next one still runs. */
    async handle(m: HarIn): Promise<void> {
      try {
        await run(m);
      } catch {
        file = undefined;
        post({ type: 'failed', errors: [{ path: '(file)', message: en.har.workerFailed }] });
      }
    },
  };

  async function run(m: HarIn): Promise<void> {
    if (m.type === 'read') {
      file = undefined;
      post({ type: 'about', browser: sniffBrowser(await m.file.slice(0, 64 * 1024).text()) });
      const r = readHar(await m.file.text(), { onProgress: (done, total) => post({ type: 'progress', done, total }) });
      if (!r.ok) return post({ type: 'failed', errors: r.errors });
      file = r.file;
      return post({ type: 'read', summary: { ...(r.file.browser ? { browser: r.file.browser } : {}), entries: r.file.entries, skipped: r.file.skipped, dropped: r.file.dropped, groups: r.file.groups.map(summaryOf) } });
    }
    if (!file) return;
    if (m.type === 'preview') {
      const g = file.groups.find((x) => x.id === m.group);
      if (g) post({ type: 'preview', id: m.id, preview: previewOf(g, m.keep, m.merge) });
      return;
    }
    // Kept items only for picked groups; the converter puts back nothing that is not keepable.
    const picked = new Set(m.picked);
    const keep = Object.fromEntries(Object.entries(m.keep).filter(([g]) => picked.has(g)));
    post({ type: 'built', id: m.id, file: harToMockFile(file, m.picked, { keep, merge: m.merge, sceneName: m.sceneName }) });
  }
}
