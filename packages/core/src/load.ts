import * as v from 'valibot';
import { FORMAT_VERSION, MockFileSchema, type MockFile } from './format';

export const MAX_ERRORS = 50;

export interface LoadError {
  /** Where the problem is, e.g. `mocks[2].sequence.cues[0].status`. `(file)` for the whole file. */
  path: string;
  /** Plain reason. */
  message: string;
}

export type LoadResult<T = MockFile> = { ok: true; file: T } | { ok: false; errors: LoadError[] };

/** A step turns data of version N into data of version N+1. Keyed by N. */
export type Migrations = Record<number, (data: unknown) => unknown>;

export interface LoadOptions {
  /** Defaults to the current format version. */
  currentVersion?: number;
  /** Defaults to the registered steps (none yet: v1 is the first version). */
  migrations?: Migrations;
  /** Schema for `currentVersion`. Defaults to the v1 schema. */
  schema?: v.GenericSchema<unknown, unknown>;
}

/** Registered migration steps. Empty until a version 2 exists. */
export const MIGRATIONS: Migrations = {};

const WHOLE = '(file)';

function fail(errors: LoadError[]): { ok: false; errors: LoadError[] } {
  return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
}

function pathOf(issue: v.BaseIssue<unknown>): string {
  let out = '';
  for (const item of issue.path ?? []) {
    out += typeof item.key === 'number' ? `[${item.key}]` : out ? `.${String(item.key)}` : String(item.key);
  }
  return out || WHOLE;
}

function reasonOf(issue: v.BaseIssue<unknown>): string {
  if (issue.expected === 'never' && issue.type !== 'check') return 'Unknown field';
  if (issue.type === 'object' && issue.received === 'undefined') return 'Missing required field';
  if (issue.kind === 'schema' && issue.received === 'undefined' && (issue.path?.length ?? 0) > 0) return 'Missing required field';
  return issue.message;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Checks that need the whole file: repeated ids and scenes that do not exist. Tolerant of a broken shape. */
function crossChecks(data: unknown): LoadError[] {
  const errors: LoadError[] = [];
  if (!isRecord(data)) return errors;
  const sceneIds = new Set<string>();
  const seen = (list: unknown, name: string, into?: Set<string>) => {
    if (!Array.isArray(list)) return;
    const ids = new Set<string>();
    list.forEach((item, i) => {
      const id = isRecord(item) ? item['id'] : undefined;
      if (typeof id !== 'string' || id === '') return;
      if (ids.has(id)) errors.push({ path: `${name}[${i}].id`, message: `Repeated id "${id}"` });
      ids.add(id);
      into?.add(id);
    });
  };
  seen(data['scenes'], 'scenes', sceneIds);
  seen(data['mocks'], 'mocks');
  if (Array.isArray(data['mocks'])) {
    data['mocks'].forEach((m, i) => {
      const sceneId = isRecord(m) ? m['sceneId'] : undefined;
      if (typeof sceneId === 'string' && sceneId !== '' && !sceneIds.has(sceneId)) {
        errors.push({ path: `mocks[${i}].sceneId`, message: `Scene "${sceneId}" does not exist` });
      }
    });
  }
  return errors;
}

function validate(data: unknown, schema: v.GenericSchema<unknown, unknown>): LoadResult<unknown> {
  const parsed = v.safeParse(schema, data);
  const errors: LoadError[] = [];
  if (!parsed.success) for (const issue of parsed.issues) errors.push({ path: pathOf(issue), message: reasonOf(issue) });
  errors.push(...crossChecks(data));
  if (errors.length > 0 || !parsed.success) return fail(errors);
  return { ok: true, file: parsed.output };
}

/** Loads a mock file (JSON text or parsed data). All or nothing: any problem refuses the whole file. Never throws. */
export function loadMockFile(input: unknown, options: LoadOptions = {}): LoadResult {
  const current = options.currentVersion ?? FORMAT_VERSION;
  const steps = options.migrations ?? MIGRATIONS;
  const schema = options.schema ?? MockFileSchema;

  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (e) {
      return fail([{ path: WHOLE, message: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` }]);
    }
  }
  if (!isRecord(data)) return fail([{ path: WHOLE, message: 'Must be a JSON object' }]);

  const version = data['version'];
  if (version === undefined) return fail([{ path: 'version', message: 'Missing version' }]);
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return fail([{ path: 'version', message: 'Version must be a whole number, 1 or higher' }]);
  }
  if (version > current) {
    return fail([
      {
        path: 'version',
        message: `This file is version ${version}, but this Stubstage reads up to version ${current}. Update Stubstage to open it.`,
      },
    ]);
  }

  if (version < current) {
    let work: unknown;
    try {
      work = structuredClone(data);
    } catch {
      return fail([{ path: WHOLE, message: 'File cannot be copied for migration' }]);
    }
    for (let from = version; from < current; from++) {
      const step = steps[from];
      if (!step) return fail([{ path: 'version', message: `No migration from version ${from} to ${from + 1}` }]);
      try {
        work = step(work);
      } catch (e) {
        return fail([{ path: 'version', message: `Migration from version ${from} to ${from + 1} failed: ${e instanceof Error ? e.message : String(e)}` }]);
      }
    }
    data = work;
  }

  const result = validate(data, schema);
  return result as LoadResult;
}
