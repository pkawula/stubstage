import type { ApiEndpoint, MockCheck, Problem } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { en } from './text/en';

// The kept API file (issue 26, `API_KEY`) as plain data: what is stored, the labels of the mock list and the card.
// Types only from `@stubstage/core/check`: the store (also in the worker) uses this file, and the validator must stay in the panel
// (`api-keep.ts` runs the checks).

/** The derived data over this size is not kept (D2). */
export const MAX_API_BYTES = 4 * 1024 * 1024;

/** A problem kept on purpose (D3): the mock, the status of its cue and the field. */
export interface Mark {
  mock: string;
  status: number;
  field: string;
}

/** What `stubstage:api` holds: derived schemas only, never the file text. */
export interface KeptApi {
  name: string;
  /** "OpenAPI 3.1", "Swagger 2.0". */
  format: string;
  /** When it was kept or replaced (ms since 1970). */
  updated: number;
  endpoints: ApiEndpoint[];
  /** Parts on other sites that were not loaded, so they are not checked. */
  notLoaded: number;
  marks: Mark[];
  /** Mocks the last replace made stop matching (the "Changed" chip). */
  newly: string[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isMark = (x: unknown): x is Mark => isObj(x) && typeof x.mock === 'string' && typeof x.status === 'number' && typeof x.field === 'string';
const isEndpoint = (x: unknown): x is ApiEndpoint => isObj(x) && typeof x.method === 'string' && typeof x.path === 'string' && Array.isArray(x.responses);

/** The stored value, or undefined when there is none or it cannot be used (then there is no API file). */
export function parseKept(value: unknown): KeptApi | undefined {
  if (!isObj(value) || typeof value.name !== 'string' || typeof value.updated !== 'number' || !Array.isArray(value.endpoints) || !value.endpoints.every(isEndpoint)) return undefined;
  return {
    name: value.name,
    format: typeof value.format === 'string' ? value.format : '',
    updated: value.updated,
    endpoints: value.endpoints,
    notLoaded: typeof value.notLoaded === 'number' ? value.notLoaded : 0,
    marks: Array.isArray(value.marks) ? value.marks.filter(isMark) : [],
    newly: Array.isArray(value.newly) ? value.newly.filter((x): x is string => typeof x === 'string') : [],
  };
}

/** Bytes of the stored value. */
export const keptSize = (kept: KeptApi): number => new TextEncoder().encode(JSON.stringify(kept)).length;

const statusOf = (mock: MockDef, cue: number): number => {
  const c = mock.sequence?.cues[cue];
  return c && c.type === 'response' ? c.status : 0;
};
/** The mark a problem would get. */
export const markOf = (mock: MockDef, p: Pick<Problem, 'cue' | 'field'>): Mark => ({ mock: mock.id, status: statusOf(mock, p.cue), field: p.field });
export const sameMark = (a: Mark, b: Mark): boolean => a.mock === b.mock && a.status === b.status && a.field === b.field;
export const isMarked = (marks: readonly Mark[], mock: MockDef, p: Pick<Problem, 'cue' | 'field'>): boolean => {
  const m = markOf(mock, p);
  return marks.some((x) => sameMark(x, m));
};
/** The problems that are not kept on purpose. */
export const openProblems = (mock: MockDef, check: MockCheck, marks: readonly Mark[]): Problem[] => check.problems.filter((p) => !isMarked(marks, mock, p));

/** The label of a mock row (AC-12): one at most. */
export type Verdict = 'bad' | 'purpose' | 'missing' | 'ok' | 'none';
export function verdictOf(mock: MockDef, check: MockCheck | undefined, marks: readonly Mark[]): Verdict {
  if (!check || check.state === 'not-checked') return 'none';
  if (check.state === 'not-in-api') return 'missing';
  if (check.problems.length === 0) return 'ok';
  return openProblems(mock, check, marks).length > 0 ? 'bad' : 'purpose';
}

/** Marks of mocks that still exist. */
export const pruneMarks = (marks: readonly Mark[], ids: ReadonlySet<string>): Mark[] => marks.filter((m) => ids.has(m.mock));

/** The API file card of the Mocks tab (AC-11). */
export interface CardView {
  title: string;
  /** "Updated 2 minutes ago. 2 mocks no longer match it." */
  line: string;
  /** Mocks the last replace made stop matching that still do not match. 0: no "Changed" chip. */
  changed: number;
  notLoaded?: string;
}
export function cardView(kept: KeptApi, mocks: readonly MockDef[], checks: ReadonlyMap<string, MockCheck>, now: number): CardView {
  const bad = new Set(mocks.filter((m) => verdictOf(m, checks.get(m.id), kept.marks) === 'bad').map((m) => m.id));
  const minutes = Math.max(0, Math.floor((now - kept.updated) / 60_000));
  return {
    title: en.check.cardTitle(kept.name),
    line: `${en.check.updated(minutes)} ${en.check.failing(bad.size)}`,
    changed: kept.newly.filter((id) => bad.has(id)).length,
    ...(kept.notLoaded > 0 ? { notLoaded: en.check.notLoaded(kept.notLoaded) } : {}),
  };
}
